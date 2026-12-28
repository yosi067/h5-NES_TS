// ============================================================
// 超任的即時存檔
// ============================================================
// 檔案分四段，一段接一段：
//   1. 固定順序的欄位，從第一版就沒變過。
//   2. TAIL：2026-12-26 補上的聲音、手把等資料，照舊的結構存（見 old_sound.rs）。
//   3. EXCT：2026-12-27 核心重寫之後，每個晶片做到哪一個時脈的完整狀態。
//   4. CHIP：2026-12-28 加的，只有 SA-1、S-DD1、SPC7110 的卡帶才有。沒有這一段，這些遊戲接不下去。
//
// 前兩段的格式一個位元組都不能改，以前的存檔才讀得到；舊版核心讀到自己認識的地方就停，所以新存檔
// 它也打得開。以後要多存東西，請在最後面再接一段。
// 舊存檔是在第 0 條掃描線開始的時候存的；新的在進入垂直空白的時候存，第三段會記住確實的位置。
// ============================================================

use serde::{Deserialize, Serialize};

use super::apu::SoundState;
use super::board::{Chip, Event, Registers, Timing};
use super::controller::Controller;
use super::dma::DmaController;
use super::dsp1::Dsp1;
use super::emulator::SnesEmulator;
use super::old_sound::OldDsp;

const TAIL_MAGIC: &[u8; 4] = b"TAIL";
const EXACT_MAGIC: &[u8; 4] = b"EXCT";
const CHIP_MAGIC: &[u8; 4] = b"CHIP";

/// 欄位和順序就是檔案格式，不能改
#[derive(Serialize, Deserialize)]
struct StateTail {
    dsp: OldDsp,
    dsp_sample_counter: f64,
    timer_enabled_prev: [bool; 3],
    apu_master_remainder: u64,
    cpu_cycles: u32,
    fast_rom: bool,
    /// 兩支手把：自動讀取的結果、是否正在鎖定、還沒讀出去的按鈕
    pads: [(u16, bool, u16); 2],
    /// 畫面位置計數器：水平、垂直，以及各自是否已讀過低位元組
    beam: (u16, u16, bool, bool),
    /// CX4 的記憶體，只有洛克人 X2、X3 有
    cx4_ram: Vec<u8>,
}

/// 欄位和順序就是檔案格式，不能改（包括 Timing、Registers、DmaController 和 SoundState）
#[derive(Serialize, Deserialize)]
struct Exact {
    time: Timing,
    registers: Registers,
    dma: DmaController,
    sound: SoundState,
    /// 處理器下一個指令才生效的中斷旗標
    mask_next: Option<bool>,
    /// 畫面：第幾條線、哪一場、這一格是不是已經進過垂直空白
    place: (u16, bool, bool),
    /// $2106，還剩幾條線、格子裡的第幾條
    mosaic: (u8, u8, u8),
    last_read: [u8; 2],
    /// 位置計數器有沒有新的值、精靈太多的兩個旗標
    flags: [bool; 3],
    /// 只有用到這顆晶片的遊戲才有
    dsp1: Option<Dsp1>,
}

/// 存檔壞掉的話，寧可用前兩段接著玩，也不要讀進奇怪的狀態
fn checksum(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811C_9DC5, |sum, byte| (sum ^ *byte as u32).wrapping_mul(0x0100_0193))
}

/// 照順序讀固定欄位
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        if count > self.0.len() {
            return None;
        }
        let (bytes, rest) = self.0.split_at(count);
        self.0 = rest;
        Some(bytes)
    }
    fn array<const N: usize>(&mut self) -> Option<[u8; N]> { self.bytes(N)?.try_into().ok() }
    fn u8(&mut self) -> Option<u8> { self.array::<1>().map(|b| b[0]) }
    fn flag(&mut self) -> Option<bool> { self.u8().map(|b| b != 0) }
    fn u16(&mut self) -> Option<u16> { self.array().map(u16::from_le_bytes) }
    fn i16(&mut self) -> Option<i16> { self.array().map(i16::from_le_bytes) }
    fn u32(&mut self) -> Option<u32> { self.array().map(u32::from_le_bytes) }
    fn u64(&mut self) -> Option<u64> { self.array().map(u64::from_le_bytes) }

    /// 有名字、長度和檢查碼的一段
    fn section(&mut self, name: &[u8; 4]) -> Option<&'a [u8]> {
        let magic = self.bytes(4)?;
        let (length, sum) = (self.u32()? as usize, self.u32()?);
        let bytes = self.bytes(length)?;
        (magic == name && sum == checksum(bytes)).then_some(bytes)
    }
}

fn put_section(out: &mut Vec<u8>, name: &[u8; 4], content: &impl Serialize) {
    let bytes = bincode::serialize(content).unwrap_or_default();
    out.extend_from_slice(name);
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&checksum(&bytes).to_le_bytes());
    out.extend(bytes);
}

impl SnesEmulator {
    pub fn export_save_state(&self) -> String {
        Self::encode_base64(&self.export_state_binary())
    }

    pub fn import_save_state(&mut self, data: &str) -> bool {
        Self::decode_base64(data.trim()).is_some_and(|bytes| self.import_state_binary(&bytes))
    }

    pub fn export_state_binary(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(320 * 1024);
        self.write_fields(&mut out);
        out.extend_from_slice(TAIL_MAGIC);
        out.extend(bincode::serialize(&self.tail()).unwrap_or_default());
        put_section(&mut out, EXACT_MAGIC, &self.exact());
        if self.has_chip() {
            put_section(&mut out, CHIP_MAGIC, &self.board.chip);
        }
        out
    }

    pub fn import_state_binary(&mut self, bytes: &[u8]) -> bool {
        // 有輔助晶片的遊戲，存檔少了晶片那一段就接不下去。讀不成要回到原來的樣子，不能弄壞正在玩的。
        let before = self.has_chip().then(|| self.export_state_binary());
        let loaded = self.read_state(bytes);
        if let (false, Some(before)) = (loaded, before) {
            self.read_state(&before);
        }
        loaded
    }

    fn has_chip(&self) -> bool {
        !matches!(self.board.chip, Chip::None)
    }

    fn read_state(&mut self, bytes: &[u8]) -> bool {
        let mut reader = Reader(bytes);
        if self.read_fields(&mut reader).is_none() {
            return false;
        }
        // 沒有第二段的舊存檔：手把當作讀完了，速度照卡帶的標示
        self.board.ctrl1.finish_serial();
        self.board.ctrl2.finish_serial();
        self.board.regs.fast_rom = self.board.cart.fast_rom;
        self.resume_at_first_line();

        let mut chip = None;
        if let Some(rest) = reader.0.strip_prefix(TAIL_MAGIC) {
            // 第二段的長度不固定（CX4 才有記憶體），解開之後才知道第三段從哪裡開始
            let mut rest = std::io::Cursor::new(rest);
            if let Ok(tail) = bincode::deserialize_from::<_, StateTail>(&mut rest) {
                self.restore_tail(tail);
                let mut rest = Reader(&rest.get_ref()[rest.position() as usize..]);
                chip = self.restore_exact(&mut rest).and_then(|()| self.restore_chip(&mut rest));
            }
        }
        self.board.after_loading();
        chip.is_some() || !self.has_chip()
    }

    // === 第一段 ===

    fn write_fields(&self, out: &mut Vec<u8>) {
        macro_rules! put { ($($value:expr),* $(,)?) => {{ $(out.extend_from_slice(&$value.to_le_bytes());)* }} }
        macro_rules! flag { ($($value:expr),* $(,)?) => {{ $(out.push($value as u8);)* }} }
        let (cpu, board) = (&self.cpu, &self.board);
        let (regs, time, ppu, apu) = (&board.regs, &board.time, &board.ppu, &board.apu);
        let vblank = ppu.line > ppu.visible_lines();

        out.extend_from_slice(b"SNES");
        out.push(1);

        put!(cpu.a, cpu.x, cpu.y, cpu.sp, cpu.dp, cpu.db, cpu.pb, cpu.p, cpu.pc);
        flag!(cpu.emulation, time.nmi_pending, time.irq_line, cpu.waiting, cpu.stopped);

        put!(regs.nmitimen, regs.wrio, regs.wrmpya, regs.wrmpyb, regs.wrdiv, regs.wrdivb, regs.htime, regs.vtime);
        put!((time.nmi_flag as u8) << 7, (time.irq_line as u8) << 7, (vblank as u8) << 7, regs.rddiv, regs.rdmpy);
        flag!(false);
        put!(regs.wram_addr, board.open_bus);
        flag!(time.irq_line);
        put!(self.frame_count);

        out.extend_from_slice(&board.wram[..]);
        put!(board.cart.sram.len() as u32);
        out.extend_from_slice(&board.cart.sram);

        out.extend_from_slice(&ppu.vram[..]);
        out.extend_from_slice(&ppu.oam);
        ppu.cgram.iter().for_each(|color| put!(color));
        put!(ppu.vram_addr, ppu.vram_increment, ppu.vram_mapping);
        flag!(ppu.vram_incmode);
        put!(ppu.vram_prefetch, ppu.oam_addr, ppu.oam_addr_reload, ppu.oam_latch);
        flag!(ppu.oam_priority);
        put!(ppu.cgram_addr, ppu.cgram_latch);
        flag!(ppu.cgram_flipflop);
        put!(ppu.bg_mode);
        flag!(ppu.bg3_priority);
        for bg in 0..4 {
            put!(ppu.bg_tilemap_addr[bg], ppu.bg_tilemap_size[bg], ppu.bg_chr_addr[bg]);
            flag!(ppu.bg_tile_size[bg]);
            put!(ppu.bg_hscroll[bg], ppu.bg_vscroll[bg]);
        }
        put!(ppu.scroll_latch, ppu.scroll_latch2);
        put!(ppu.m7a, ppu.m7b, ppu.m7c, ppu.m7d, ppu.m7hofs, ppu.m7vofs, ppu.m7x, ppu.m7y, ppu.m7_latch);
        put!(0u8, 0u8, (ppu.m7b >> 8) as u8, ppu.m7sel);
        out.extend_from_slice(&ppu.wh);
        put!(ppu.w12sel, ppu.w34sel, ppu.wobjsel, ppu.wbglog, ppu.wobjlog);
        put!(ppu.tm, ppu.ts, ppu.tmw, ppu.tsw, ppu.cgwsel, ppu.cgadsub);
        put!(ppu.fixed_color_r, ppu.fixed_color_g, ppu.fixed_color_b, ppu.brightness);
        flag!(ppu.force_blank);
        put!(ppu.obj_size, ppu.obj_base, ppu.obj_name_select, ppu.setini, ppu.line);
        flag!(false, regs.nmitimen & 0x80 != 0, vblank);

        put!(apu.a, apu.x, apu.y, apu.sp, apu.pc, apu.psw);
        out.extend_from_slice(&apu.ram[..]);
        out.extend_from_slice(&apu.ports_from_cpu);
        out.extend_from_slice(&apu.ports_from_spc);
        apu.timers.iter().for_each(|timer| put!(timer.target));
        apu.timers.iter().for_each(|timer| put!(timer.count));
        apu.timers.iter().for_each(|timer| put!(timer.ticks as u16));
        apu.timers.iter().for_each(|timer| flag!(timer.enabled));
        put!(apu.dsp_addr, apu.control(), 0u32, apu.clock);

        put!(0u8, board.dma.hdma_enable);
        for (i, c) in board.dma.channels.iter().enumerate() {
            put!(c.control, c.b_addr, c.a_addr, c.a_bank, c.count, c.hdma_bank, c.hdma_addr, c.hdma_line_counter, c.count);
            flag!(c.hdma_do_transfer, board.dma.hdma_active >> i & 1 == 0);
        }
    }

    fn read_fields(&mut self, r: &mut Reader) -> Option<()> {
        let (cpu, board) = (&mut self.cpu, &mut self.board);
        if r.bytes(4)? != b"SNES" || r.u8()? != 1 {
            return None;
        }
        (cpu.a, cpu.x, cpu.y, cpu.sp, cpu.dp) = (r.u16()?, r.u16()?, r.u16()?, r.u16()?, r.u16()?);
        (cpu.db, cpu.pb, cpu.p, cpu.pc) = (r.u8()?, r.u8()?, r.u8()?, r.u16()?);
        cpu.emulation = r.flag()?;
        let nmi_pending = r.flag()?;
        r.flag()?;
        (cpu.waiting, cpu.stopped, cpu.mask_next) = (r.flag()?, r.flag()?, None);

        let regs = &mut board.regs;
        (regs.nmitimen, regs.wrio, regs.wrmpya, regs.wrmpyb) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?);
        (regs.wrdiv, regs.wrdivb, regs.htime, regs.vtime) = (r.u16()?, r.u8()?, r.u16()?, r.u16()?);
        let (nmi_flag, irq_line) = (r.u8()? & 0x80 != 0, r.u8()? & 0x80 != 0);
        board.time = Timing { nmi_pending, nmi_flag, irq_line, ..Timing::new() };
        r.u8()?;
        (regs.rddiv, regs.rdmpy) = (r.u16()?, r.u16()?);
        r.flag()?;
        (regs.wram_addr, board.open_bus) = (r.u32()?, r.u8()?);
        r.flag()?;
        self.frame_count = r.u32()?;

        board.wram.copy_from_slice(r.bytes(0x2_0000)?);
        let sram = r.u32()? as usize;
        if sram <= r.0.len() {
            let saved = r.bytes(sram)?;
            if let Some(ours) = board.cart.sram.get_mut(..sram) {
                ours.copy_from_slice(saved);
            }
        }

        let ppu = &mut board.ppu;
        ppu.vram.copy_from_slice(r.bytes(0x1_0000)?);
        ppu.oam.copy_from_slice(r.bytes(544)?);
        for color in ppu.cgram.iter_mut() {
            *color = r.u16()? & 0x7FFF;
        }
        (ppu.vram_addr, ppu.vram_increment, ppu.vram_mapping, ppu.vram_incmode) = (r.u16()?, r.u16()?, r.u8()? & 3, r.flag()?);
        (ppu.vram_prefetch, ppu.oam_addr, ppu.oam_addr_reload) = (r.u16()?, r.u16()? & 0x3FF, r.u16()? & 0x3FE);
        (ppu.oam_latch, ppu.oam_priority) = (r.u8()?, r.flag()?);
        (ppu.cgram_addr, ppu.cgram_latch, ppu.cgram_flipflop) = (r.u8()?, r.u8()?, r.flag()?);
        (ppu.bg_mode, ppu.bg3_priority) = (r.u8()? & 7, r.flag()?);
        for bg in 0..4 {
            (ppu.bg_tilemap_addr[bg], ppu.bg_tilemap_size[bg], ppu.bg_chr_addr[bg]) = (r.u16()?, r.u8()? & 3, r.u16()?);
            (ppu.bg_tile_size[bg], ppu.bg_hscroll[bg], ppu.bg_vscroll[bg]) = (r.flag()?, r.u16()?, r.u16()?);
        }
        (ppu.scroll_latch, ppu.scroll_latch2) = (r.u8()?, r.u8()?);
        (ppu.m7a, ppu.m7b, ppu.m7c, ppu.m7d) = (r.i16()?, r.i16()?, r.i16()?, r.i16()?);
        // 這四個只有 13 位元，舊核心有兩個沒有補滿正負號
        for register in [&mut ppu.m7hofs, &mut ppu.m7vofs, &mut ppu.m7x, &mut ppu.m7y] {
            *register = r.i16()? << 3 >> 3;
        }
        ppu.m7_latch = r.u8()?;
        r.bytes(3)?;
        ppu.m7sel = r.u8()?;
        ppu.wh = r.array()?;
        (ppu.w12sel, ppu.w34sel, ppu.wobjsel, ppu.wbglog, ppu.wobjlog) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?, r.u8()?);
        (ppu.tm, ppu.ts, ppu.tmw, ppu.tsw, ppu.cgwsel, ppu.cgadsub) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?, r.u8()?, r.u8()?);
        (ppu.fixed_color_r, ppu.fixed_color_g, ppu.fixed_color_b) = (r.u8()? & 31, r.u8()? & 31, r.u8()? & 31);
        (ppu.brightness, ppu.force_blank) = (r.u8()? & 15, r.flag()?);
        (ppu.obj_size, ppu.obj_base, ppu.obj_name_select, ppu.setini) = (r.u8()? & 7, r.u16()?, r.u16()?, r.u8()?);
        // 掃描線和三個旗標：舊核心固定停在同一個地方，不用看
        r.bytes(5)?;

        let apu = &mut board.apu;
        (apu.a, apu.x, apu.y, apu.sp, apu.pc, apu.psw) = (r.u8()?, r.u8()?, r.u8()?, r.u8()?, r.u16()?, r.u8()?);
        apu.ram.copy_from_slice(r.bytes(0x1_0000)?);
        (apu.ports_from_cpu, apu.ports_from_spc) = (r.array()?, r.array()?);
        for timer in &mut apu.timers { timer.target = r.u8()?; }
        for timer in &mut apu.timers { timer.count = r.u8()? & 15; }
        for timer in &mut apu.timers { timer.ticks = r.u16()? as u8; }
        for timer in &mut apu.timers { timer.enabled = r.flag()?; }
        let (dsp_addr, control) = (r.u8()?, r.u8()?);
        r.u32()?;
        let clock = r.u64()?;
        apu.dsp_addr = dsp_addr;
        apu.resume_at(clock, control);

        r.u8()?;
        board.dma = DmaController::new();
        board.dma.hdma_enable = r.u8()?;
        for c in &mut board.dma.channels {
            (c.control, c.b_addr, c.a_addr, c.a_bank) = (r.u8()?, r.u8()?, r.u16()?, r.u8()?);
            (c.count, c.hdma_bank, c.hdma_addr, c.hdma_line_counter) = (r.u16()?, r.u8()?, r.u16()?, r.u8()?);
            r.bytes(4)?;
        }
        Some(())
    }

    /// 舊存檔停在第 0 條線的開頭
    fn resume_at_first_line(&mut self) {
        let time = &mut self.board.time;
        (time.clock, time.event, time.event_at) = (0, Event::StartHdma, 20);
        self.board.blanked = false;
        self.board.ppu.resume(0, false);
        self.board.schedule_timer(false);
    }

    // === 第二段 ===

    fn tail(&self) -> StateTail {
        let pad = |c: &Controller| (c.auto_read_result, c.strobe, c.shift);
        let Self { board, .. } = self;
        StateTail {
            dsp: OldDsp::from_new(&board.apu.dsp),
            dsp_sample_counter: board.apu.dsp.step as f64,
            timer_enabled_prev: std::array::from_fn(|i| board.apu.timers[i].enabled),
            apu_master_remainder: 0,
            cpu_cycles: 0,
            fast_rom: board.regs.fast_rom,
            pads: [pad(&board.ctrl1), pad(&board.ctrl2)],
            beam: (board.ppu.ophct, board.ppu.opvct, board.ppu.ophct_latch, board.ppu.opvct_latch),
            cx4_ram: if board.cx4.present { board.cx4.ram.to_vec() } else { Vec::new() },
        }
    }

    fn restore_tail(&mut self, tail: StateTail) {
        let board = &mut self.board;
        if tail.dsp.is_sane() {
            let muted = board.apu.dsp.muted;
            board.apu.dsp = tail.dsp.to_new(&board.apu.ram);
            board.apu.dsp.muted = muted;
        }
        // 舊核心把還沒花完的時間記在這裡
        board.time.clock = tail.cpu_cycles.min(1000) as i32;
        board.regs.fast_rom = tail.fast_rom;
        for (pad, saved) in [&mut board.ctrl1, &mut board.ctrl2].into_iter().zip(tail.pads) {
            (pad.auto_read_result, pad.strobe, pad.shift) = saved;
        }
        (board.ppu.ophct, board.ppu.opvct, board.ppu.ophct_latch, board.ppu.opvct_latch) = tail.beam;
        if tail.cx4_ram.len() == board.cx4.ram.len() {
            board.cx4.ram.copy_from_slice(&tail.cx4_ram);
        }
        board.schedule_timer(false);
    }

    // === 第三段 ===

    fn exact(&self) -> Exact {
        let Self { board, cpu, .. } = self;
        let ppu = &board.ppu;
        Exact {
            time: board.time.clone(),
            registers: board.regs.clone(),
            dma: board.dma.clone(),
            sound: board.apu.state(),
            mask_next: cpu.mask_next,
            place: (ppu.line, ppu.field, board.blanked),
            mosaic: (ppu.mosaic, ppu.mosaic_left, ppu.mosaic_row),
            last_read: ppu.last_read,
            flags: [ppu.beam_latched, ppu.too_many_sprites, ppu.too_many_tiles],
            dsp1: board.dsp1.present.then(|| board.dsp1.clone()),
        }
    }

    fn restore_exact(&mut self, r: &mut Reader) -> Option<()> {
        let exact: Exact = bincode::deserialize(r.section(EXACT_MAGIC)?).ok()?;
        if !exact.sound.is_sane() || exact.place.0 >= 263 {
            return None;
        }
        let Self { board, cpu, .. } = self;
        (board.time, board.regs, board.dma) = (exact.time, exact.registers, exact.dma);
        board.apu.restore(exact.sound);
        cpu.mask_next = exact.mask_next;
        let (line, field, blanked) = exact.place;
        board.blanked = blanked;
        let ppu = &mut board.ppu;
        ppu.resume(line, field);
        (ppu.mosaic, ppu.mosaic_left, ppu.mosaic_row) = exact.mosaic;
        ppu.last_read = exact.last_read;
        [ppu.beam_latched, ppu.too_many_sprites, ppu.too_many_tiles] = exact.flags;
        if let (true, Some(chip)) = (board.dsp1.present, exact.dsp1) {
            board.dsp1 = chip;
        }
        Some(())
    }

    // === 第四段 ===

    fn restore_chip(&mut self, r: &mut Reader) -> Option<()> {
        let chip: Chip = bincode::deserialize(r.section(CHIP_MAGIC)?).ok()?;
        let same = std::mem::discriminant(&chip) == std::mem::discriminant(&self.board.chip);
        same.then(|| self.board.chip = chip)
    }

    // === 文字格式 ===

    pub fn encode_base64(data: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
        for chunk in data.chunks(3) {
            let bits = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
            for i in 0..4 {
                out.push(if i <= chunk.len() { TABLE[(bits >> (18 - i * 6) & 63) as usize] as char } else { '=' });
            }
        }
        out
    }

    pub fn decode_base64(data: &str) -> Option<Vec<u8>> {
        let value = |c: u8| match c {
            b'A'..=b'Z' => Some(c - b'A'),
            b'a'..=b'z' => Some(c - b'a' + 26),
            b'0'..=b'9' => Some(c - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        };
        let bytes = data.as_bytes();
        if bytes.len() % 4 != 0 {
            return None;
        }
        let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
        for four in bytes.chunks(4) {
            let padding = four.iter().rev().take_while(|c| **c == b'=').count();
            if padding > 2 {
                return None;
            }
            let mut bits = 0u32;
            for (i, c) in four.iter().enumerate() {
                bits = bits << 6 | if i >= 4 - padding { 0 } else { value(*c)? as u32 };
            }
            out.extend_from_slice(&bits.to_be_bytes()[1..4 - padding]);
        }
        Some(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::cpu::Bus;

    /// 跑了一陣子的樣子：各部分都不是一開始的值
    fn used() -> SnesEmulator {
        let mut emulator = SnesEmulator::new();
        let mut rom = vec![0xEAu8; 0x8000];
        // 開垂直空白中斷、啟動聲音計時器；主程式一直跳回原地，中斷程式一直加
        rom[..7].copy_from_slice(&[0xA9, 0x81, 0x8D, 0x00, 0x42, 0x80, 0xFE]);
        rom[0x100..0x103].copy_from_slice(&[0xE6, 0x10, 0x40]);
        rom[0x7FD5] = 0x20;
        rom[0x7FFA..0x7FFE].copy_from_slice(&[0x00, 0x81, 0x00, 0x80]);
        assert!(emulator.load_rom(&rom));
        emulator.set_button(0, 3, true);
        let dsp = &mut emulator.board.apu.dsp;
        for (register, value) in [(0x6C, 0x20), (0x0C, 0x7F), (0x35, 0x8F), (0x36, 0xE0), (0x30, 0x40), (0x33, 0x10), (0x4C, 0x08)] {
            dsp.write(register, value);
        }
        for _ in 0..3 { emulator.frame(); }
        emulator.board.ppu.opvct = 200;
        emulator.board.ctrl2.shift = 0x00FF;
        emulator
    }

    /// 某一段從哪裡開始
    fn section(state: &[u8], magic: &[u8; 4]) -> usize {
        state.windows(4).rposition(|four| four == magic).unwrap()
    }

    #[test]
    fn a_loaded_state_continues_exactly_like_the_original() {
        let mut one = used();
        let state = one.export_state_binary();
        let mut other = SnesEmulator::new();
        assert!(other.load_rom(&one.board.cart.rom.clone()));
        other.set_button(0, 3, true);

        assert!(other.import_state_binary(&state));
        assert!(other.export_state_binary() == state, "讀進去再存出來要一模一樣");

        for _ in 0..5 {
            one.frame();
            other.frame();
        }
        assert!(other.export_state_binary() == one.export_state_binary(), "接著跑也要一模一樣");
    }

    #[test]
    fn the_3d_chip_keeps_its_camera_and_unread_answers() {
        let mut one = used();
        one.board.dsp1.present = true;
        // 設好鏡頭，問地面的縮放，讀到一半
        for byte in [0x02, 0x34, 0x12, 0x45, 0x23, 0x45, 0x03, 0x00, 0x01, 0x00, 0x02, 0x00, 0x10, 0x00, 0x20] { one.board.dsp1.write_dr(byte); }
        for _ in 0..8 { one.board.dsp1.read_dr(); }
        for byte in [0x0A, 0x28, 0x00] { one.board.dsp1.write_dr(byte); }
        for _ in 0..3 { one.board.dsp1.read_dr(); }

        let state = one.export_state_binary();
        let mut other = SnesEmulator::new();
        assert!(other.load_rom(&one.board.cart.rom.clone()));
        other.board.dsp1.present = true;
        assert!(other.import_state_binary(&state));
        let rest = |emulator: &mut SnesEmulator| (0..40).map(|_| emulator.board.dsp1.read_dr()).collect::<Vec<_>>();
        assert_eq!(rest(&mut other), rest(&mut one));

        // 卡帶裡沒有這顆晶片，就不理會存檔裡的
        let mut without = SnesEmulator::new();
        assert!(without.load_rom(&one.board.cart.rom.clone()));
        assert!(without.import_state_binary(&state));
        assert!(!without.board.dsp1.present);
    }

    #[test]
    fn file_layout_is_frozen() {
        // 這些數字變了，代表存進去的欄位變了，已經存好的檔案就讀不回來。
        // 要多存東西請在最後面另外接一段，不要改前面的結構。
        let state = used().export_state_binary();
        let (tail, exact) = (section(&state, TAIL_MAGIC), section(&state, EXACT_MAGIC));
        assert_eq!((tail, exact - tail, state.len() - exact), (296_305, 865, 1048));
    }

    /// 有輔助晶片的四種卡帶，各跑了一陣子，晶片裡面也都不是一開始的值
    fn used_with_chips() -> [SnesEmulator; 4] {
        [(0x23, 0x35), (0x32, 0x45), (0x3A, 0xF5), (0x3A, 0xF9)].map(|(map, kind)| {
            let half = if map == 0x3A { 0x8000 } else { 0 };
            let mut rom: Vec<u8> = (0..0x20_0000u32).map(|at| (at ^ at >> 7) as u8).collect();
            // 主程式一直跳回原地
            rom[half..half + 2].copy_from_slice(&[0x80, 0xFE]);
            rom[half + 0x7FB0..half + 0x8000].fill(0);
            rom[half + 0x7FC0..half + 0x7FD5].fill(b' ');
            rom[half + 0x7FD5..half + 0x7FD9].copy_from_slice(&[map, kind, 11, 3]);
            rom[half + 0x7FDC..half + 0x7FDE].fill(0xFF);
            rom[half + 0x7FFC..half + 0x7FFE].copy_from_slice(&[0x00, 0x80]);
            let mut emulator = SnesEmulator::new();
            assert!(emulator.load_rom(&rom));
            let writes: &[(u32, u8)] = match kind {
                // SA-1 自己一直把 I-RAM $0010 加 1；另外選了 ROM 的窗口
                0x35 => &[(0x3020, 0xE6), (0x3021, 0x10), (0x3022, 0x80), (0x3023, 0xFC), (0x2203, 0x20), (0x2204, 0x30), (0x2221, 0x83), (0x2200, 0x02)],
                0x45 => &[(0x4800, 3), (0x4801, 1), (0x4805, 0), (0x4807, 1)],
                // 解壓縮到一半；順便設時鐘
                _ => &[(0x4801, 0x40), (0x4804, 1), (0x4806, 0), (0x4811, 0x33), (0x4831, 0), (0x4840, 1), (0x4841, 3), (0x4841, 0), (0x4841, 7)],
            };
            for (addr, value) in writes { emulator.board.write(*addr, *value); }
            for _ in 0..3 { emulator.frame(); }
            if map == 0x3A { for _ in 0..7 { emulator.board.read(0x4800); } }
            emulator
        })
    }

    #[test]
    fn chips_continue_exactly_like_the_original() {
        let sizes = used_with_chips().map(|mut one| {
            let state = one.export_state_binary();
            let mut other = SnesEmulator::new();
            assert!(other.load_rom(&one.board.cart.rom.clone()));
            assert!(other.import_state_binary(&state));
            assert!(other.export_state_binary() == state, "讀進去再存出來要一模一樣");
            // 解壓縮、換過的 ROM 窗口也要接得上
            let look = |emulator: &mut SnesEmulator| {
                let mut seen: Vec<u8> = (0..50).map(|_| emulator.board.read(0x4800)).collect();
                seen.extend([0xD0_1234, 0xE0_1234, 0xF0_1234, 0x20_9234, 0x00_3010].map(|at| emulator.board.read(at)));
                emulator.frame();
                seen
            };
            for _ in 0..5 { assert_eq!(look(&mut other), look(&mut one)); }
            assert!(other.export_state_binary() == one.export_state_binary(), "接著跑也要一模一樣");
            state.len() - section(&state, CHIP_MAGIC)
        });
        // 和上面的 file_layout_is_frozen 一樣：這些數字變了，存好的檔案就讀不回來
        assert_eq!(sizes, [2223, 24, 174, 217]);
    }

    #[test]
    fn a_state_without_its_chip_is_refused_and_the_game_goes_on() {
        for mut playing in used_with_chips() {
            let state = playing.export_state_binary();
            playing.frame();
            playing.frame();
            let before = playing.export_state_binary();
            let (exact, chip) = (section(&state, EXACT_MAGIC), section(&state, CHIP_MAGIC));
            let mut damaged = state.clone();
            damaged[chip + 14] ^= 1;
            // 別的晶片的、少了晶片那一段的、壞掉的、只有一點點的
            let other = [used_with_chips()[(playing.board.cart.rom[0x7FD6] == 0x35) as usize].export_state_binary()];
            for bytes in [&other[0], &state[..chip], &state[..exact], &damaged, &state[..100]] {
                assert!(!playing.import_state_binary(bytes));
                assert!(playing.export_state_binary() == before, "讀不成，正在玩的要照舊");
            }
            assert!(playing.import_state_binary(&state));
        }
    }

    #[test]
    fn older_and_damaged_states_still_load() {
        let state = used().export_state_binary();
        let (tail, exact) = (section(&state, TAIL_MAGIC), section(&state, EXACT_MAGIC));
        let mut damaged = state.clone();
        damaged[exact + 40] ^= 1;

        // 第三段沒有或壞掉：用前兩段，聲音和手把都還在
        for bytes in [&state[..exact], &state[..state.len() - 20], &damaged] {
            let mut other = SnesEmulator::new();
            assert!(other.import_state_binary(bytes));
            assert_eq!(other.board.ctrl2.shift, 0x00FF);
            assert_eq!(other.board.ppu.line, 0);
        }
        // 只有第一段：手把當作讀完了
        for bytes in [&state[..tail], &state[..exact - 20], &state[..tail + 2]] {
            let mut other = SnesEmulator::new();
            assert!(other.import_state_binary(bytes));
            assert_eq!(other.board.ctrl2.read_serial(), 1);
        }
        assert!(!SnesEmulator::new().import_state_binary(&state[..tail - 1]));
    }

    #[test]
    fn text_format_round_trips() {
        for length in 0..5 {
            let bytes: Vec<u8> = (0..length).map(|i| 250 + i).collect();
            assert_eq!(SnesEmulator::decode_base64(&SnesEmulator::encode_base64(&bytes)), Some(bytes));
        }
        assert_eq!(SnesEmulator::decode_base64("ab!d"), None);
    }
}
