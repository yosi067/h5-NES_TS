// ============================================================
// 讀 Snes9x 的即時存檔
// ============================================================
// 2026 年 7 月到 12 月有六款遊戲是用 Snes9x 跑的，玩家那時候存的檔是它的格式。這裡把它換成我們的狀態，
// 從同一個時刻接著玩，畫面和聲音跟留在 Snes9x 裡繼續跑一樣。只讀，不寫。
//
// 檔案外面是 RetroArch 的殼（RASTATE），裡面從「#!s9xsnp:0012」開始，一段接一段：「名字:長度:」加內容。
// 每一段是 Snes9x 的變數照順序排，高位元組在前；聲音那一段是低位元組在前。
// 兩邊存檔的時機剛好相同，都是剛進入垂直空白的時候。
// ============================================================

use super::board::{Chip, Event, Registers, Timing};
use super::dma::DmaChannel;
use super::dsp1::{Dsp1, Phase};
use super::emulator::SnesEmulator;
use super::ppu::Ppu;
use super::rtc4513::{Rtc4513, Step};
use super::sa1::Sa1;
use super::sdsp::{Sdsp, Stage, Voice};
use super::spc7110::Spc7110;

const START: &[u8] = b"#!s9xsnp:0012\n";
/// Snes9x 用這個數字代表沒有計時器中斷
const NO_TIMER: i32 = 0x0FFF_FFFF;

/// 照順序讀。用不到的變數跳過去。
struct Fields<'a> {
    rest: &'a [u8],
    low_first: bool,
}

impl<'a> Fields<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.rest.split_at_checked(count)?;
        self.rest = rest;
        Some(taken)
    }

    fn number(&mut self, size: usize) -> Option<u64> {
        let bytes = self.take(size)?;
        let join = |all: u64, byte: &u8| all << 8 | *byte as u64;
        Some(if self.low_first { bytes.iter().rev().fold(0, join) } else { bytes.iter().fold(0, join) })
    }

    fn u8(&mut self) -> Option<u8> { self.number(1).map(|v| v as u8) }
    fn flag(&mut self) -> Option<bool> { self.number(1).map(|v| v != 0) }
    fn u16(&mut self) -> Option<u16> { self.number(2).map(|v| v as u16) }
    fn i16(&mut self) -> Option<i16> { self.number(2).map(|v| v as i16) }
    fn i32(&mut self) -> Option<i32> { self.number(4).map(|v| v as i32) }
    fn pair(&mut self) -> Option<[i32; 2]> { Some([self.i16()? as i32, self.i16()? as i32]) }
}

/// 每個暫存器最後寫入的值，位址和遊戲看到的一樣
struct Mirror<'a>(&'a [u8]);

impl Mirror<'_> {
    fn u8(&self, addr: u16) -> u8 { self.0[addr as usize] }
    fn u16(&self, addr: u16) -> u16 { u16::from_le_bytes([self.u8(addr), self.u8(addr + 1)]) }
}

struct Blocks<'a>(Vec<(&'a [u8], &'a [u8])>);

impl<'a> Blocks<'a> {
    fn new(file: &'a [u8]) -> Option<Self> {
        let at = file.windows(START.len()).take(64).position(|bytes| bytes == START)?;
        let mut rest = &file[at + START.len()..];
        let mut blocks = Vec::new();
        while let Some((head, after)) = rest.split_at_checked(11) {
            let length = std::str::from_utf8(&head[4..10]).ok().and_then(|digits| digits.parse().ok());
            let Some((content, after)) = length.filter(|_| head[3] == b':' && head[10] == b':').and_then(|n: usize| after.split_at_checked(n)) else { break };
            blocks.push((&head[..3], content));
            rest = after;
        }
        Some(Blocks(blocks))
    }

    fn get(&self, name: &str) -> Option<&'a [u8]> {
        self.0.iter().find(|(found, _)| *found == name.as_bytes()).map(|(_, content)| *content)
    }

    fn fields(&self, name: &str) -> Option<Fields<'a>> {
        Some(Fields { rest: self.get(name)?, low_first: false })
    }
}

impl SnesEmulator {
    /// 讀不成的話什麼都不會變
    pub fn import_snes9x_state(&mut self, file: &[u8]) -> bool {
        let Some(blocks) = Blocks::new(file) else { return false };
        let before = self.export_state_binary();
        self.reset();
        let loaded = self.read_blocks(&blocks).is_some();
        if loaded {
            self.board.after_loading();
        } else {
            self.import_state_binary(&before);
        }
        loaded
    }

    fn read_blocks(&mut self, blocks: &Blocks) -> Option<()> {
        let mirror = Mirror(blocks.get("FIL").filter(|bytes| bytes.len() == 0x8000)?);
        let waiting = self.read_time(blocks, &mirror)?;
        let SnesEmulator { cpu, board, .. } = self;

        let mut r = blocks.fields("REG")?;
        (cpu.pb, cpu.db) = (r.u8()?, r.u8()?);
        let flags = r.u16()?;
        (cpu.p, cpu.emulation) = (flags as u8, flags & 0x100 != 0);
        (cpu.a, cpu.dp, cpu.sp, cpu.x, cpu.y, cpu.pc) = (r.u16()?, r.u16()?, r.u16()?, r.u16()?, r.u16()?, r.u16()?);
        // Snes9x 等中斷的時候，是一直重做 WAI 這個指令
        (cpu.waiting, cpu.pc) = (waiting, cpu.pc.wrapping_add(waiting as u16));

        board.wram.copy_from_slice(blocks.get("RAM").filter(|bytes| bytes.len() == 0x2_0000)?);
        let used = board.cart.sram_size;
        board.cart.sram[..used].copy_from_slice(blocks.get("SRA")?.get(..used)?);
        board.ppu.vram.copy_from_slice(blocks.get("VRA").filter(|bytes| bytes.len() == 0x1_0000)?);

        let mut r = blocks.fields("PPU")?;
        let (wram_addr, hdma) = read_ppu(&mut board.ppu, &mut r, &mirror)?;
        board.regs = Registers {
            nmitimen: mirror.u8(0x4200),
            wrio: mirror.u8(0x4201),
            wrmpya: mirror.u8(0x4202),
            wrmpyb: mirror.u8(0x4203),
            wrdiv: mirror.u16(0x4204),
            wrdivb: mirror.u8(0x4206),
            htime: mirror.u16(0x4207) & 0x1FF,
            vtime: mirror.u16(0x4209) & 0x1FF,
            rddiv: mirror.u16(0x4214),
            rdmpy: mirror.u16(0x4216),
            fast_rom: mirror.u8(0x420D) & 1 != 0,
            wram_addr: wram_addr & 0x1_FFFF,
        };
        for (pad, addr) in [(&mut board.ctrl1, 0x4218), (&mut board.ctrl2, 0x421A)] {
            pad.auto_read_result = mirror.u16(addr);
            pad.finish_serial();
        }

        let mut r = blocks.fields("DMA")?;
        for channel in &mut board.dma.channels {
            *channel = read_channel(&mut r)?;
        }
        board.dma.hdma_enable = mirror.u8(0x420C);
        (board.dma.hdma_active, board.dma.hdma_ended) = hdma;

        self.read_sound(&mut Fields { rest: blocks.get("SND")?, low_first: true })?;

        let board = &mut self.board;
        if board.cx4.present {
            return None;
        }
        if board.dsp1.present {
            board.dsp1 = read_dsp1(&mut blocks.fields("DP1")?)?;
        }
        match &mut board.chip {
            Chip::None => {}
            Chip::Sa1(sa1) => read_sa1(sa1, blocks, &mirror)?,
            Chip::Sdd1(chip) => chip.ports.copy_from_slice(&mirror.0[0x4800..0x4808]),
            Chip::Spc7110(chip) => read_spc7110(chip, &board.cart.rom, blocks)?,
        }
        Some(())
    }

    /// 走到哪一條線的哪一個時脈。回傳處理器是不是在等中斷。
    fn read_time(&mut self, blocks: &Blocks, mirror: &Mirror) -> Option<bool> {
        let mut r = blocks.fields("CPU")?;
        let clock = r.i32()?;
        r.take(4)?;
        let line = r.i32()?;
        r.take(25)?;
        let (event, event_at) = (r.u8()?, r.i32()?);
        let (waiting, nmi_pending, irq_line) = (r.flag()?, r.flag()?, r.flag()?);

        let mut r = blocks.fields("TIM")?;
        r.take(4)?;
        let line_length = r.i32()?;
        r.take(4)?;
        let lines = r.i32()?;
        r.take(16)?;
        let (nmi_at, refresh_at) = (r.i32()?, r.i32()?);
        r.take(4)?;
        let field = r.flag()?;
        r.take(21)?;
        let irq_at = r.i32()?;

        let (event, event_at) = match event {
            // 每條線進入水平空白的時候，我們沒有事要做
            1 => (Event::Hdma, 1106),
            2 => (Event::Hdma, event_at),
            3 => (Event::EndLine, event_at),
            4 => (Event::StartHdma, event_at),
            5 => (Event::Draw, event_at),
            6 => (Event::Refresh, event_at),
            _ => return None,
        };
        if !(0..263).contains(&line) || !(262..=263).contains(&lines) || !(1360..=1364).contains(&line_length) || !(0..2000).contains(&clock) {
            return None;
        }
        self.board.time = Timing {
            clock, event, event_at, line_length, lines: lines as u16, refresh_at, sound_clock: clock,
            nmi_pending, nmi_at, nmi_late: false, nmi_flag: mirror.u8(0x4210) & 0x80 != 0,
            irq_line, irq_at: if irq_at >= NO_TIMER { i32::MAX } else { irq_at },
        };
        self.board.ppu.resume(line as u16, field);
        self.board.blanked = line as u16 > if mirror.u8(0x2133) & 4 != 0 { 239 } else { 224 };
        Some(waiting)
    }

    fn read_sound(&mut self, r: &mut Fields) -> Option<()> {
        let apu = &mut self.board.apu;
        apu.ram.copy_from_slice(r.take(0x1_0000)?);
        apu.ports_from_spc.copy_from_slice(&apu.ram[0xF4..0xF8]);
        // 處理器：Snes9x 會停在一個指令的中間，退回開頭重做
        let ahead = r.i32()?;
        let (opcode, step) = (r.i32()?, r.i32()?);
        let (pc, sp) = (r.i32()? as u16, r.i32()? as u8);
        (apu.a, apu.x, apu.y) = (r.i32()? as u8, r.i32()? as u8, r.i32()? as u8);
        apu.sp = sp;
        apu.psw = 0;
        for _ in 0..8 {
            apu.psw = apu.psw << 1 | (r.i32()? != 0) as u8;
        }
        apu.boot_rom = r.i32()? != 0;
        apu.dsp_addr = r.i32()? as u8;
        apu.spare = [r.i32()? as u8, r.i32()? as u8];
        let (bytes, clocks) = steps_done(opcode as u8, step as usize)?;
        apu.pc = pc.wrapping_sub(bytes);

        let mut phase = 0;
        for i in 0..3 {
            let timer = &mut apu.timers[i];
            timer.enabled = r.i32()? != 0;
            timer.target = r.i32()? as u8;
            let prescaler = r.i32()? as u8;
            (timer.ticks, timer.count) = (r.i32()? as u8, r.i32()? as u8 & 15);
            if i == 0 {
                phase = prescaler as u64 & 127;
            }
            // 退回去的那幾個時脈裡剛好數過一次的話，要還回去
            if timer.enabled && phase & if i == 2 { 15 } else { 127 } < clocks {
                if timer.ticks == 0 {
                    timer.count = timer.count.wrapping_sub(1) & 15;
                    timer.ticks = timer.target;
                }
                timer.ticks = timer.ticks.wrapping_sub(1);
            }
        }
        r.take(24)?;
        read_dsp(&mut apu.dsp, r)?;

        let (synced_at, fraction) = (r.i32()?, r.i32()?);
        let dsp_behind = r.i32()?;
        apu.ports_from_cpu.copy_from_slice(r.take(4)?);
        // 從哪個數字開始都可以，只要計時器的節拍對得上
        let now = (1 << 20) + phase;
        apu.clock = now - clocks;
        apu.now = now.wrapping_add_signed(-(ahead.clamp(-1000, 1000) as i64));
        apu.now_fraction = fraction as u32;
        apu.dsp_behind = dsp_behind - clocks as i32;
        self.board.time.sound_clock = synced_at;
        (0..328_125).contains(&fraction).then_some(())
    }
}

/// 音效處理器的指令，Snes9x 做到第幾步的時候，已經讀了幾個位元組、過了幾個時脈。
/// 只有這些搬資料的指令會分成好幾步。
fn steps_done(opcode: u8, step: usize) -> Option<(u16, u64)> {
    let steps: &[(u16, u64)] = match opcode {
        _ if step == 0 => return Some((0, 0)),
        0x7E | 0xE4 | 0xEB | 0xF8 => &[(2, 2)],
        0x8F => &[(3, 3), (3, 4)],
        0xAA | 0xE9 | 0xEC => &[(3, 3)],
        0xAF => &[(1, 3)],
        0xBA => &[(2, 2), (2, 4)],
        0xBF | 0xE6 => &[(1, 2)],
        0xC4 | 0xCB | 0xD8 => &[(2, 2), (2, 3)],
        0xC5 | 0xC9 | 0xCC => &[(2, 2), (3, 3), (3, 4)],
        0xC6 => &[(1, 2), (1, 3)],
        0xC7 => &[(2, 3), (2, 4), (2, 5), (2, 6)],
        0xCA => &[(3, 3), (3, 5)],
        0xD4 | 0xD9 | 0xDB => &[(2, 3), (2, 4)],
        0xD5 | 0xD6 => &[(3, 4), (3, 5)],
        0xD7 => &[(2, 2), (2, 3), (2, 5), (2, 6)],
        0xDA => &[(2, 2), (2, 3), (2, 4)],
        0xE5 => &[(2, 2), (3, 3)],
        0xE7 | 0xF7 => &[(2, 3), (2, 4), (2, 5)],
        0xF4 | 0xF9 | 0xFB => &[(2, 3)],
        0xF5 | 0xF6 => &[(3, 4)],
        0xFA => &[(2, 2), (2, 3), (3, 4)],
        _ => &[],
    };
    steps.get(step - 1).copied()
}

/// 音效晶片：兩邊都照真機的 32 個時脈做，連做到一半的值都一一對應
fn read_dsp(dsp: &mut Sdsp, r: &mut Fields) -> Option<()> {
    dsp.regs.copy_from_slice(r.take(128)?);
    for v in &mut dsp.voices {
        *v = Voice::NEW;
        for i in 0..12 {
            v.samples[i] = r.i16()?;
            v.samples[i + 12] = v.samples[i];
        }
        (v.position, v.block, v.envelope, v.next_envelope) = (r.u16()? as i32, r.u16()?, r.u16()? as i32, r.i16()? as i32);
        (v.write_at, v.offset, v.start_delay) = (r.u8()?, r.u8()?, r.u8()?);
        v.last_block = v.block;
        v.stage = match r.u8()? {
            0 => Stage::Release,
            1 => Stage::Attack,
            2 => Stage::Decay,
            _ => Stage::Sustain,
        };
        v.envx = r.u8()?;
        r.take(1)?;
    }
    for pair in &mut dsp.echo_history {
        *pair = [r.i16()?, r.i16()?];
    }
    dsp.echo_newest = 0;
    (dsp.second_sample, dsp.kon) = (r.flag()?, r.u8()?);
    (dsp.noise, dsp.counter) = (r.u16()? as i32, r.u16()? as i32);
    (dsp.echo_offset, dsp.echo_length, dsp.step) = (r.u16()?, r.u16()?, r.u8()?);
    (dsp.pending_kon, dsp.endx, dsp.envx, dsp.outx) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?);
    (dsp.pitch_mod, dsp.noise_on, dsp.echo_on, dsp.directory, dsp.koff) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?, r.u8()?);
    (dsp.next_block, dsp.adsr, dsp.header, dsp.byte) = (r.u16()?, r.u8()?, r.u8()?, r.u8()?);
    (dsp.source, dsp.echo_page, dsp.echo_flags) = (r.u8()?, r.u8()?, r.u8()?);
    (dsp.main_out, dsp.echo_out, dsp.echo_in) = (r.pair()?, r.pair()?, r.pair()?);
    (dsp.entry, dsp.pitch, dsp.output) = (r.u16()?, r.u16()? as i32, r.i16()? as i32);
    (dsp.echo_address, dsp.looped) = (r.u16()?, r.u8()?);
    dsp.echo_unplaced = false;
    r.take(129)?;
    dsp.is_sane().then_some(())
}

/// 回傳 $2181–$2183 的位址，以及正在動的、已經結束的 HDMA
fn read_ppu(ppu: &mut Ppu, r: &mut Fields, mirror: &Mirror) -> Option<(u32, (u8, u8))> {
    // 只看最後寫入什麼的暫存器，照寫一次
    for addr in [0x2101].into_iter().chain(0x2105..=0x210C).chain([0x2115, 0x211A]).chain(0x2123..=0x2131).chain([0x2133]) {
        ppu.write_register(addr, mirror.u8(addr));
    }
    r.take(2)?;
    ppu.vram_addr = r.u16()?;
    r.take(6)?;
    let wram_addr = r.i32()? as u32;
    for bg in 0..4 {
        r.take(2)?;
        (ppu.bg_hscroll[bg], ppu.bg_vscroll[bg]) = (r.u16()?, r.u16()?);
        r.take(5)?;
    }
    r.take(2)?;
    ppu.cgram_flipflop = r.flag()?;
    r.take(1)?;
    (ppu.cgram_addr, ppu.cgram_latch) = (r.u8()?, r.u8()?);
    for color in &mut ppu.cgram {
        *color = r.u16()? & 0x7FFF;
    }
    r.take(1408 + 8)?;
    let (oam_addr, reload) = (r.u16()?, r.u16()?);
    ppu.oam_priority = r.flag()?;
    ppu.oam_addr = (oam_addr & 0x1FF) << 1 | r.u8()? as u16 & 1;
    ppu.oam_addr_reload = (reload & 0x1FF) << 1;
    r.take(3)?;
    ppu.oam_latch = r.u16()? as u8;
    ppu.oam.copy_from_slice(r.take(544)?);
    r.take(12)?;
    (ppu.ophct_latch, ppu.opvct_latch, ppu.ophct, ppu.opvct) = (r.flag()?, r.flag()?, r.u16()?, r.u16()?);
    r.take(4)?;
    ppu.beam_latched = r.flag()?;
    r.take(3)?;
    (ppu.m7a, ppu.m7b, ppu.m7c, ppu.m7d) = (r.i16()?, r.i16()?, r.i16()?, r.i16()?);
    (ppu.m7x, ppu.m7y, ppu.m7hofs, ppu.m7vofs) = (r.i16()?, r.i16()?, r.i16()?, r.i16()?);
    for register in [&mut ppu.m7x, &mut ppu.m7y, &mut ppu.m7hofs, &mut ppu.m7vofs] {
        *register = *register << 3 >> 3;
    }
    r.take(47)?;
    ppu.force_blank = r.flag()?;
    (ppu.fixed_color_r, ppu.fixed_color_g, ppu.fixed_color_b) = (r.u8()? & 31, r.u8()? & 31, r.u8()? & 31);
    ppu.brightness = r.u8()? & 15;
    r.take(3)?;
    (ppu.scroll_latch, ppu.m7_latch) = (r.u8()?, r.u8()?);
    let hdma = (r.u8()?, r.u8()?);
    ppu.last_read = [r.u8()?, r.u8()?];
    ppu.vram_prefetch = r.u16()?;
    Some((wram_addr, hdma))
}

fn read_channel(r: &mut Fields) -> Option<DmaChannel> {
    let mut control = 0;
    for bit in [0x80, 0x40, 0x20, 0x08, 0x10] {
        control |= if r.flag()? { bit } else { 0 };
    }
    control |= r.u8()? & 7;
    let mut channel = DmaChannel {
        control, b_addr: r.u8()?, a_addr: r.u16()?, a_bank: r.u8()?, count: r.u16()?, hdma_bank: r.u8()?, hdma_addr: r.u16()?,
        hdma_line_counter: 0, spare: 0, hdma_do_transfer: false,
    };
    // Snes9x 的「重複」是最高位元反過來
    let (repeat, lines) = (r.flag()?, r.u8()?);
    channel.hdma_line_counter = lines & 0x7F | ((!repeat || lines == 128) as u8) << 7;
    (channel.spare, channel.hdma_do_transfer) = (r.u8()?, r.flag()?);
    Some(channel)
}

fn read_dsp1(r: &mut Fields) -> Option<Dsp1> {
    let mut chip = Dsp1::new();
    chip.present = true;
    let waiting = r.flag()?;
    r.take(1)?;
    chip.cmd = r.u8()?;
    r.take(4)?;
    let (received, left, sent) = (r.i32()? as usize, r.i32()?, r.i32()? as usize);
    let (parameters, output) = (r.take(512)?, r.take(512)?);
    let words = |bytes: &[u8]| std::array::from_fn(|i| i16::from_le_bytes([bytes[i * 2], bytes[i * 2 + 1]]));
    (chip.params, chip.output) = (words(parameters), words(output));
    (chip.n_params, chip.n_output) = Dsp1::cmd_io(chip.cmd);
    if !waiting {
        chip.phase = Phase::Params;
        (chip.p_idx, chip.wr_half) = ((received / 2).min(15), received & 1 != 0);
        chip.wr_lo = parameters[received.saturating_sub(1) & 511];
    } else if left > 0 {
        chip.phase = Phase::Output;
        (chip.o_idx, chip.rd_half) = (sent / 2, sent & 1 != 0);
    }
    for value in [
        &mut chip.centre_x, &mut chip.centre_y, &mut chip.voffset, &mut chip.vplane_c, &mut chip.vplane_e,
        &mut chip.sin_aas, &mut chip.cos_aas, &mut chip.sin_azs, &mut chip.cos_azs,
    ] {
        *value = r.i16()?;
    }
    r.take(2)?;
    for value in [
        &mut chip.cos_azs_clipped, &mut chip.sec_azs_c1, &mut chip.sec_azs_e1, &mut chip.sec_azs_c2, &mut chip.sec_azs_e2,
        &mut chip.nx, &mut chip.ny, &mut chip.nz, &mut chip.gx, &mut chip.gy, &mut chip.gz,
        &mut chip.c_les, &mut chip.e_les, &mut chip.g_les,
    ] {
        *value = r.i16()?;
    }
    // 三組矩陣是一列一列交錯存的
    for row in 0..3 {
        for matrix in &mut chip.matrices {
            for value in &mut matrix[row] {
                *value = r.i16()?;
            }
        }
    }
    // 後面是每個命令的參數和結果，要接著用的只有 $0A 算到第幾條線
    r.take(30 * 2)?;
    chip.raster_vs = r.i16()?;
    Some(chip)
}

fn read_sa1(sa1: &mut Sa1, blocks: &Blocks, mirror: &Mirror) -> Option<()> {
    let Sa1 { cpu, chip } = sa1;
    chip.iram.copy_from_slice(&mirror.0[0x3000..0x3800]);
    chip.ports.copy_from_slice(&mirror.0[0x2200..0x2260]);
    (chip.to_main, chip.to_sa1) = (mirror.u8(0x2300) & 0xA0, mirror.u8(0x2301) & 0xF0);
    chip.nmi_taken = mirror.u8(0x220B) & 0x10 != 0;

    let mut r = blocks.fields("SA1")?;
    r.take(12)?;
    let waiting = r.flag()?;
    chip.overflow = r.flag()?;
    let progress = r.u8()?;
    // 算過之後兩個輸入會清掉，暫存器的那一份還是寫入的值
    for port in [0x51, 0x53] {
        let factor = r.u16()?;
        chip.ports[port..port + 2].copy_from_slice(&factor.to_le_bytes());
    }
    r.take(4)?;
    chip.result = r.number(8)? as i64;
    r.take(1)?;
    chip.bit = r.u8()? & 15;
    // Snes9x 用同一個變數記兩種轉圖
    if chip.ports[0x30] & 0x10 != 0 { chip.converting = progress != 0 } else { chip.row = progress * 2 & 15 }
    // 計時器走到哪裡沒有接過來：Snes9x 的走得比真的快三倍，對不上
    chip.clock = r.i32()? / 3;

    let mut r = blocks.fields("SAR")?;
    (cpu.pb, cpu.db) = (r.u8()?, r.u8()?);
    let flags = r.u16()?;
    (cpu.p, cpu.emulation) = (flags as u8, flags & 0x100 != 0);
    (cpu.a, cpu.dp, cpu.sp, cpu.x, cpu.y, cpu.pc) = (r.u16()?, r.u16()?, r.u16()?, r.u16()?, r.u16()?, r.u16()?);
    (cpu.waiting, cpu.pc) = (waiting, cpu.pc.wrapping_add(waiting as u16));
    Some(())
}

fn read_spc7110(chip: &mut Spc7110, rom: &[u8], blocks: &Blocks) -> Option<()> {
    let mut r = blocks.fields("S71")?;
    r.low_first = true;
    chip.directory = r.number(3)? as u32;
    (chip.entry, chip.skip) = (r.u8()?, r.u16()?);
    (chip.spare[0], chip.spare[1], chip.length, chip.spare[2]) = (r.u8()?, r.u8()?, r.u16()?, r.u8()?);
    chip.unpacked = r.u8()? & 0x80 != 0;
    chip.pointer = r.number(3)? as u32;
    (chip.offset, chip.step, chip.mode, chip.pointer_set) = (r.u16()?, r.u16()?, r.u8()?, r.u8()?);
    chip.offset_set = r.u8()? & 1 | (r.u8()? & 1) << 1;
    chip.math.copy_from_slice(r.take(16)?);
    chip.layout.copy_from_slice(r.take(5)?);
    r.take(12)?;
    let clock_ready = r.take(3)?[2] & 0x80 != 0;
    r.low_first = false;
    let (state, mode, index) = (r.i32()?, r.i32()?, r.i32()?);
    if let Some(clock) = &mut chip.clock {
        *clock = Rtc4513::from_snes9x(blocks.get("CLK")?)?;
        let write = mode == 3;
        clock.step = match state {
            0 => Step::Off,
            1 => Step::Command,
            2 => Step::Start { write },
            _ => Step::Data { write },
        };
        (clock.index, clock.ready) = (index as u8 & 15, clock_ready);
    }
    r.take(4)?;
    let (input, recent) = (r.i32()? as u32, r.take(64)?);
    r.take(4)?;
    let (next, left) = (r.i32()? as usize, r.i32()? as usize);
    chip.resume_unpacking(rom, input, recent, next, left);
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::cpu::Bus;

    /// 五張自己寫的小卡帶：普通的、有 DSP-1 的、SA-1、S-DD1、SPC7110 加時鐘。下面的檔案是 Snes9x 跑同一張卡帶到
    /// 第 45 格存下來的（只留下重複的次數，見 unpack）。玩家手上的舊存檔就是這個格式，這些檔案不要重做。
    const CARTRIDGES: [(u8, u8, &[u8]); 5] = [
        (0x20, 0x02, include_bytes!("../../fixtures/snes9x-plain.bin")),
        (0x21, 0x05, include_bytes!("../../fixtures/snes9x-dsp1.bin")),
        (0x23, 0x35, include_bytes!("../../fixtures/snes9x-sa1.bin")),
        (0x32, 0x45, include_bytes!("../../fixtures/snes9x-sdd1.bin")),
        (0x3A, 0xF9, include_bytes!("../../fixtures/snes9x-spc7110.bin")),
    ];
    const FRAMES: u32 = 45;

    /// 開機的程式：照 $9000 的表寫暫存器，把 $A000 的 512 個位元組送給聲音處理器，再照 $9800 的表寫一次，然後一直加 $10
    const START_UP: [&[u8]; 6] = [
        &[0x78, 0x18, 0xFB, 0xC2, 0x10, 0xE2, 0x20, 0xA2, 0xFF, 0x1F, 0x9A, 0xA2, 0x00, 0x10, 0x20, 0x80, 0x80],
        // 等 $BBAA，說要放在 $0200
        &[0xAE, 0x40, 0x21, 0xE0, 0xAA, 0xBB, 0xD0, 0xF8, 0xA2, 0x00, 0x02, 0x8E, 0x42, 0x21, 0xA9, 0x01, 0x8D, 0x41, 0x21],
        &[0xA9, 0xCC, 0x8D, 0x40, 0x21, 0xCD, 0x40, 0x21, 0xD0, 0xFB, 0xA2, 0x00, 0x00],
        // 一個一個送，對方回同樣的號碼才送下一個
        &[0xBD, 0x00, 0xA0, 0x8D, 0x41, 0x21, 0x8A, 0x8D, 0x40, 0x21, 0xCD, 0x40, 0x21, 0xD0, 0xFB, 0xE8, 0xE0, 0x00, 0x02, 0xD0, 0xEB],
        &[0x9C, 0x41, 0x21, 0xA2, 0x00, 0x02, 0x8E, 0x42, 0x21, 0xA9, 0x02, 0x8D, 0x40, 0x21, 0xA2, 0x00, 0x18, 0x20, 0x80, 0x80],
        &[0xE6, 0x10, 0xAD, 0x40, 0x21, 0x85, 0x11, 0x80, 0xF7],
    ];
    /// $8080：從 $8000 加 X 的地方開始，每三個位元組是「寫到哪裡、寫什麼」，遇到 0 結束
    const WRITE_TABLE: &[u8] = &[0xBC, 0x00, 0x80, 0xF0, 0x0B, 0xBD, 0x02, 0x80, 0x99, 0x00, 0x00, 0xE8, 0xE8, 0xE8, 0x80, 0xF0, 0x60];
    /// $80C0：垂直空白中斷。每一格捲動、轉動、換一個顏色、寫幾個精靈
    const EACH_FRAME: &[u8] = &[
        0x48, 0xEE, 0x20, 0x00, 0xAD, 0x20, 0x00, 0x8D, 0x0D, 0x21, 0x9C, 0x0D, 0x21, 0x8D, 0x1B, 0x21, 0x8D, 0x21, 0x21,
        0x8D, 0x22, 0x21, 0x8D, 0x04, 0x21, 0x8D, 0x41, 0x21, 0xAD, 0x10, 0x42, 0x68, 0x40,
    ];
    /// 聲音的程式：照 $0240 的表設定音效晶片，開計時器，然後一直讀計時器、把加起來的結果給主處理器
    const SOUND: &[u8] = &[
        0xCD, 0x00, 0xF5, 0x40, 0x02, 0x68, 0xFF, 0xF0, 0x0B, 0xC4, 0xF2, 0x3D, 0xF5, 0x40, 0x02, 0xC4, 0xF3, 0x3D, 0x2F, 0xEE,
        0x8F, 0x21, 0xFA, 0x8F, 0x13, 0xFB, 0x8F, 0x05, 0xFC, 0x8F, 0x07, 0xF1,
        0xE4, 0xFD, 0x84, 0xFE, 0x84, 0xFF, 0x84, 0x20, 0xC4, 0x20, 0xC4, 0xF4, 0xBA, 0x20, 0xDA, 0x22, 0x2F, 0xEE,
    ];

    fn random() -> impl FnMut() -> u8 {
        let mut seed = 77u32;
        move || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            (seed >> 9) as u8
        }
    }

    /// 寫到哪裡、寫什麼：把 count 個位元組從 ROM 的 $00:from 傳輸到 $21 開頭的 to
    fn copy(mode: u8, to: u8, from: u16, count: u16) -> Vec<(u16, u8)> {
        let ([from, from_high], [count, count_high]) = (from.to_le_bytes(), count.to_le_bytes());
        vec![(0x4300, mode), (0x4301, to), (0x4302, from), (0x4303, from_high), (0x4304, 0), (0x4305, count), (0x4306, count_high), (0x420B, 1)]
    }

    fn cartridge(map: u8, kind: u8) -> Vec<u8> {
        let mut random = random();
        // 程式都在 $00 區的上半部：HiROM 的卡帶在檔案裡是第二個 32 KB
        let half = if matches!(map & 0x0F, 1 | 10) { 0x8000 } else { 0 };
        let mut rom = vec![0u8; if map == 0x3A { 0x20_0000 } else { 0x1_0000 }];
        let put = |rom: &mut [u8], at: usize, bytes: &[u8]| rom[half + at - 0x8000..][..bytes.len()].copy_from_slice(bytes);
        let table = |writes: &[(u16, u8)]| -> Vec<u8> { writes.iter().flat_map(|(addr, value)| [*addr as u8, (addr >> 8) as u8, *value]).collect() };

        put(&mut rom, 0x8000, &START_UP.concat());
        put(&mut rom, 0x8080, WRITE_TABLE);
        put(&mut rom, 0x80C0, EACH_FRAME);
        put(&mut rom, 0xB000, &(0..0x800).map(|_| random()).collect::<Vec<_>>());

        // 關著畫面：填畫面的三種記憶體，每個暫存器都給一個值
        let mut writes = vec![(0x2100, 0x8F), (0x2115, 0x80), (0x2116, 0x00), (0x2117, 0x20), (0x2121, 0), (0x2102, 0), (0x2103, 0)];
        writes.extend(copy(1, 0x18, 0xB000, 0x700));
        writes.extend(copy(0, 0x22, 0xB100, 0x200));
        writes.extend(copy(0, 0x04, 0xB300, 0x21D));
        writes.extend([(0x2101, 0x62), (0x2105, 0x09), (0x2106, 0x31), (0x210B, 0x22), (0x210C, 0x03)]);
        writes.extend([0x2107, 0x2108, 0x2109, 0x210A].map(|addr| (addr, 0x20 | random() & 0x0F)));
        writes.extend((0x210D..=0x2114).chain(0x211B..=0x2120).flat_map(|addr| [addr; 2]).map(|addr| (addr, random())));
        writes.extend((0x2123..=0x212B).chain(0x212E..=0x2131).map(|addr| (addr, random())));
        writes.extend([(0x212C, 0x17), (0x212D, 0x0B), (0x211A, 0x81), (0x2133, 0), (0x2132, 0x2B), (0x2132, 0x55), (0x2132, 0x9C)]);
        writes.extend([(0x2181, 0x34), (0x2182, 0x12), (0x2183, 1), (0x2180, 0x5A), (0x2115, 0x81), (0x2116, 0x45), (0x2117, 0x23)]);
        writes.extend([(0x4201, 0xC0), (0x4202, 13), (0x4203, 21), (0x4204, 0x39), (0x4205, 0x30), (0x4206, 7)]);
        writes.extend((0x4310..=0x431A).map(|addr| (addr, random())));
        put(&mut rom, 0x9000, &table(&writes));

        // 送完聲音程式以後：打開畫面、每條線換一次捲動位置，讓晶片做點事，開中斷
        let mut writes = vec![(0x4370, 0x02), (0x4371, 0x0F), (0x4372, 0x00), (0x4373, 0xB9), (0x4374, 0), (0x420C, 0x80), (0x2100, 0x0D)];
        writes.extend(match kind {
            // 問 DSP-1 一個問題，答案只讀一半
            0x05 => [0x02, 0x34, 0x12, 0x45, 0x23, 0x45, 0x03, 0x00, 0x01, 0x00, 0x02, 0x00, 0x10, 0x00, 0x20, 0x1C, 0x11, 0x22, 0x33].map(|byte| (0x6000, byte)).to_vec(),
            // SA-1 的程式放在 I-RAM $0020：一直乘、一直從 ROM 讀下幾個位元
            0x35 => {
                let program = [
                    0xA9, 0x05, 0x8D, 0x58, 0x22, 0xA9, 0xC0, 0x8D, 0x5B, 0x22,
                    0xE6, 0x10, 0xA5, 0x10, 0x8D, 0x51, 0x22, 0x8D, 0x53, 0x22, 0x9C, 0x54, 0x22, 0x8D, 0x58, 0x22, 0xAD, 0x06, 0x23, 0x85, 0x12, 0x80, 0xE9,
                ];
                let mut writes: Vec<(u16, u8)> = program.iter().enumerate().map(|(i, byte)| (0x3020 + i as u16, *byte)).collect();
                writes.extend([(0x2203, 0x20), (0x2204, 0x00), (0x2207, 0x34), (0x2221, 0x83), (0x2224, 1), (0x2200, 0x0B)]);
                writes
            }
            0x45 => vec![(0x4800, 0x12), (0x4801, 0x40), (0x4805, 3), (0x4807, 2)],
            // 開始解壓縮；直接讀資料；乘法；時鐘設定到一半
            0xF9 => vec![
                (0x4801, 0x40), (0x4804, 1), (0x4805, 9), (0x4806, 0), (0x4807, 0x31), (0x4808, 0x32), (0x4809, 0x50), (0x480B, 0x33),
                (0x4811, 0x21), (0x4812, 0x43), (0x4813, 0x05), (0x4818, 0x35), (0x4814, 0x77), (0x4815, 0x66), (0x4816, 0x03), (0x4817, 0x01),
                (0x4820, 0x34), (0x4821, 0x12), (0x4824, 0x78), (0x4825, 0x56), (0x4830, 0x80), (0x4832, 0),
                (0x4840, 0), (0x4840, 1), (0x4841, 3), (0x4841, 0), (0x4841, 7), (0x4841, 4),
            ],
            _ => vec![],
        });
        writes.extend([(0x4207, 0x60), (0x4208, 0), (0x4209, 0x70), (0x420A, 0), (0x4200, 0x81)]);
        put(&mut rom, 0x9800, &table(&writes));

        // 聲音：$0240 是音效晶片的設定，$0300 是音色的目錄，$0310 是亂數的波形
        put(&mut rom, 0xA000, SOUND);
        let mut settings = vec![(0x6C, 0x20), (0x0C, 0x5A), (0x1C, 0xB3), (0x2C, 0x33), (0x3C, 0xD9), (0x5D, 0x03), (0x6D, 0x40), (0x7D, 0x02), (0x0D, 0x47), (0x4D, 0x5A), (0x2D, 0x12), (0x3D, 0x84), (0x5C, 0x00)];
        for voice in 0..8 {
            settings.extend((0..8).map(|register| (voice << 4 | register, match register { 3 => random() & 0x1F, 4 => 0, 5 => random() | 0x80, _ => random() })));
        }
        settings.extend((0..8).map(|i| (i << 4 | 0x0F, random() >> 1)));
        let settings: Vec<u8> = settings.into_iter().chain([(0x4C, 0xF7)]).flat_map(|(register, value)| [register, value]).chain([0xFF]).collect();
        assert!(settings.len() <= 0xC0);
        put(&mut rom, 0xA040, &settings);
        put(&mut rom, 0xA100, &[0x10, 0x03, 0x22, 0x03]);
        for block in 0..26 {
            let mut wave: [u8; 9] = std::array::from_fn(|_| random());
            wave[0] = wave[0] & 0xBC | if block % 6 == 5 { 3 } else { 0 };
            put(&mut rom, 0xA110 + block * 9, &wave);
        }
        // $B900：HDMA 每 5 條線換一次
        let lines: Vec<u8> = (0..44).flat_map(|_| [5, random(), random() & 3]).chain([0]).collect();
        put(&mut rom, 0xB900, &lines);

        if map == 0x3A {
            // 目錄的第一項：四色的圖，從 $001000 開始
            rom[0x10_0044..0x10_0048].copy_from_slice(&[1, 0, 0x10, 0]);
            for at in 0x10_1000..0x10_3000 { rom[at] = random(); }
        }
        put(&mut rom, 0xFFC0, b"H5 EMU SAVE TEST     ");
        put(&mut rom, 0xFFD5, &[map, kind, if map == 0x3A { 11 } else { 7 }, 3, 0, 0, 0, 0xFF, 0xFF]);
        put(&mut rom, 0xFFEA, &[0xC0, 0x80]);
        put(&mut rom, 0xFFFC, &[0x00, 0x80]);
        rom
    }

    fn load(map: u8, kind: u8) -> SnesEmulator {
        let mut emulator = SnesEmulator::new();
        assert!(emulator.load_rom(&cartridge(map, kind)));
        emulator.board.cart.sram.fill(0);
        emulator.set_time(1_000_000_000);
        // 剛開機的時候，記憶體裡是什麼不一定。這是 Snes9x 的樣子。
        if let Chip::Sa1(sa1) = &mut emulator.board.chip {
            for (at, byte) in sa1.chip.iram.iter_mut().enumerate() { *byte = 0x30 + (at >> 8) as u8; }
        }
        emulator
    }

    /// 檔案裡一段一段：有幾個照抄（兩個位元組）、內容、接下來重複哪個值、重複幾次（四個位元組）
    fn unpack(mut packed: &[u8]) -> Vec<u8> {
        let mut out = b"RASTATE\x01MEM \0\0\0\0".to_vec();
        while let Some((count, rest)) = packed.split_first_chunk::<2>() {
            let (literal, rest) = rest.split_at(u16::from_le_bytes(*count) as usize);
            out.extend_from_slice(literal);
            let (value, rest) = rest.split_first().unwrap();
            let (times, rest) = rest.split_first_chunk::<4>().unwrap();
            out.resize(out.len() + u32::from_le_bytes(*times) as usize, *value);
            packed = rest;
        }
        out
    }

    /// 跑 count 格，記下看得到、聽得到的，還有每一塊記憶體
    fn look(emulator: &mut SnesEmulator, count: usize) -> Vec<Vec<u8>> {
        (0..count).map(|_| {
            emulator.frame();
            let sound: Vec<u8> = emulator.board.apu.audio_buffer.iter().flat_map(|sample| sample.to_le_bytes()).collect();
            emulator.consume_audio_samples();
            let picture = unsafe { std::slice::from_raw_parts(emulator.get_frame_buffer_ptr(), emulator.get_frame_buffer_len()) };
            [picture, &sound, &emulator.board.wram[..], &emulator.board.apu.ram[..], &emulator.board.ppu.vram[..]].concat()
        }).collect()
    }

    /// 用同一張卡帶產生上面那些檔案的時候才要跑：H5_CARTRIDGES=<資料夾> cargo test write_the_cartridges -- --ignored
    #[test]
    #[ignore = "把五張小卡帶寫成檔案，給 Snes9x 跑"]
    fn write_the_cartridges() {
        let folder = std::path::PathBuf::from(std::env::var("H5_CARTRIDGES").unwrap());
        for (map, kind, _) in CARTRIDGES { std::fs::write(folder.join(format!("{kind:02X}.snes")), cartridge(map, kind)).unwrap(); }
    }

    #[test]
    fn a_snes9x_save_continues_as_if_it_had_always_been_played_here() {
        for (map, kind, file) in CARTRIDGES {
            let (mut played, mut read) = (load(map, kind), load(map, kind));
            look(&mut played, FRAMES as usize);
            assert!(read.import_snes9x_state(&unpack(file)), "{kind:02X}");
            for emulator in [&mut played, &mut read] {
                // Snes9x 沒有存這一秒走了多少，也沒有存換成 48 kHz 換到哪裡
                emulator.set_time(1_000_000_000);
                emulator.set_audio_sample_rate(48_000.0);
            }
            // 這幾樣 Snes9x 沒有存，或是意思不同
            for emulator in [&mut played, &mut read] {
                if let Chip::Sa1(sa1) = &mut emulator.board.chip { sa1.chip.forget_the_unsaved(); }
            }
            assert!(bincode::serialize(&read.board.chip).unwrap() == bincode::serialize(&played.board.chip).unwrap(), "晶片 {kind:02X}");
            for (frame, (a, b)) in look(&mut read, 20).into_iter().zip(look(&mut played, 20)).enumerate() {
                let first = a.iter().zip(&b).position(|(a, b)| a != b);
                assert!(a == b, "{kind:02X} 接著跑的第 {frame} 格，第 {first:?} 個位元組不同");
            }
        }
    }

    #[test]
    fn a_damaged_file_changes_nothing() {
        let (map, kind, file) = CARTRIDGES[2];
        let mut playing = load(map, kind);
        look(&mut playing, 5);
        let before = playing.export_state_binary();
        let good = unpack(file);
        // 少了後半、沒有 SA-1 那一段、別的卡帶的、不是存檔
        let without = [&good[..], b""].concat().windows(4).position(|name| name == b"SA1:").map(|at| [&good[..at], b"XXX", &good[at + 3..]].concat()).unwrap();
        for bytes in [&good[..good.len() / 2], &without, &unpack(CARTRIDGES[0].2), b"RASTATE", b""] {
            assert!(!playing.import_snes9x_state(bytes));
            assert!(playing.export_state_binary() == before);
        }
        let _ = playing.board.read(0);
    }
}
