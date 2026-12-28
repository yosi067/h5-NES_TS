// ============================================================
// FCEUmm 的即時存檔
// ============================================================
// 2026 年 7 月到 12 月，自己的核心還不會的 16 款遊戲是用 FCEUmm 跑的，玩家留下的存檔是它的格式。
// 這裡換成 `State`；看不懂或缺東西的一律不收，機器維持原樣。
//
// 檔案的排法（照真的存檔量出來的；數字都是低位在前）：
//   「RASTATE」、1，後面一塊接一塊：4 個字的名字、長度、內容（補滿 8 的倍數）。要的是「MEM 」那塊
//   「FCS」、0xFF、總長度、版本、四個 0，後面一段接一段：種類、長度、欄位。16 是卡帶，其他是主機
//   欄位：4 個字的名字、長度、內容
//
// 存的時刻和我們一樣，都是畫面剛畫完、第 240 條線的開頭。那時處理器多跑了一點點（`ICou`，
// 16 是畫面的一點），聲音和卡帶則還有幾個週期沒算（`ICoa`）。
// ============================================================

use super::apu::{Dmc, Envelope, Length, Noise, Pulse, Triangle, DMC_PERIODS, NEVER, NOISE_PERIODS};
use super::boards::{Eeprom, Wiring};
use super::cartridge::Cartridge;
use super::cpu::{Cpu, B, U};
use super::mappers::{Mapper, MirrorMode, Mmc3Irq, VrcIrq};
use super::Emulator;

/// 切下最前面的 `count` 個位元組；不夠長就是 `None`。
fn take<'a>(data: &mut &'a [u8], count: usize) -> Option<&'a [u8]> {
    let (head, rest) = data.split_at_checked(count)?;
    *data = rest;
    Some(head)
}

fn take_size(data: &mut &[u8]) -> Option<usize> {
    Some(u32::from_le_bytes(take(data, 4)?.try_into().ok()?) as usize)
}

/// 一群有名字的欄位。
#[derive(Default)]
struct Fields<'a>(Vec<(&'a [u8], &'a [u8])>);

impl<'a> Fields<'a> {
    /// 第 `nth` 個叫這個名字的。
    fn nth(&self, name: &str, nth: usize) -> Option<&'a [u8]> {
        self.0.iter().filter(|field| field.0 == name.as_bytes()).nth(nth).map(|field| field.1)
    }

    fn bytes<const N: usize>(&self, name: &str) -> Option<[u8; N]> { self.nth(name, 0)?.try_into().ok() }
    fn byte(&self, name: &str) -> Option<u8> { Some(self.bytes::<1>(name)?[0]) }
    fn flag(&self, name: &str) -> Option<bool> { Some(self.byte(name)? != 0) }
    fn word(&self, name: &str) -> Option<u16> { Some(u16::from_le_bytes(self.bytes(name)?)) }
    fn long(&self, name: &str) -> Option<i32> { Some(i32::from_le_bytes(self.bytes(name)?)) }
}

struct Save<'a> { console: Fields<'a>, board: Fields<'a> }

impl<'a> Save<'a> {
    fn read(mut file: &'a [u8]) -> Option<Self> {
        if take(&mut file, 8)? != b"RASTATE\x01" { return None; }
        let mut memory = loop {
            let (name, size) = (take(&mut file, 4)?, take_size(&mut file)?);
            let data = take(&mut file, size)?;
            if name == b"MEM " { break data; }
            take(&mut file, size.wrapping_neg() & 7)?;
        };
        if take(&mut memory, 4)? != b"FCS\xFF" { return None; }
        let size = take_size(&mut memory)?;
        take(&mut memory, 8)?;
        let mut sections = take(&mut memory, size)?;

        let mut save = Save { console: Fields::default(), board: Fields::default() };
        while !sections.is_empty() {
            let (kind, size) = (take(&mut sections, 1)?[0], take_size(&mut sections)?);
            let mut section = take(&mut sections, size)?;
            let fields = if kind == 16 { &mut save.board } else { &mut save.console };
            while !section.is_empty() {
                let (name, size) = (take(&mut section, 4)?, take_size(&mut section)?);
                let end = name.iter().position(|&letter| letter == 0).unwrap_or(4);
                fields.0.push((&name[..end], take(&mut section, size)?));
            }
        }
        Some(save)
    }

    fn apply(&self, nes: &mut Emulator) -> Option<()> {
        let console = &self.console;
        // 它的四頁背景存在別的欄位，沒有見過真的樣本
        if nes.cartridge.mirror == MirrorMode::FourScreen { return None; }

        // 沒有對應的都是剛開機的樣子
        nes.reset();
        let now = 1 << 17;
        let ahead = u64::try_from(-console.long("ICou")? / 16).ok().filter(|&dots| dots < 1 << 13)?;
        let behind = u64::try_from(console.long("ICoa")?).ok().filter(|&cycles| cycles < 1 << 12)?;
        nes.cycle = now;
        nes.cpu = Cpu {
            a: console.byte("A")?, x: console.byte("X")?, y: console.byte("Y")?, sp: console.byte("S")?,
            pc: console.word("PC")?, status: console.byte("P")? & !B | U,
        };
        nes.bus.ram = console.bytes("RAM")?;
        nes.bus.open = console.byte("DB")?;

        let (read, held, strobe) = (console.bytes::<2>("JYRB")?, console.bytes::<4>("JOYS")?, console.byte("LSTS")?);
        for (port, pad) in [&mut nes.ctrl1, &mut nes.ctrl2].into_iter().enumerate() {
            // 讀完 8 個鍵之後都是 1
            pad.shift = ((held[port] as u16 | 0xFF00) >> read[port].min(8)) as u8;
            pad.strobe = strobe & 1 != 0;
        }

        self.restore_ppu(nes, now * 3 - ahead)?;
        self.restore_apu(nes, now - behind)?;
        self.restore_board(&mut nes.cartridge, console.long("IQLB")? & 1 != 0)?;
        nes.mapper_at = now - behind;
        if nes.cartridge.mapper.irq_line() { nes.mapper_irq_at = now; }
        let state = nes.state();
        nes.restore(state).then_some(())
    }

    fn restore_ppu(&self, nes: &mut Emulator, clock: u64) -> Option<()> {
        let console = &self.console;
        let ppu = &mut nes.ppu;
        // 狀態暫存器本來就不能寫，寫進去只會留在晶片的匯流排上
        ppu.write(0x2002, console.byte("PGEN")?, clock);
        let [ctrl, mask, status, oam_addr] = console.bytes("PPUR")?;
        (ppu.ctrl, ppu.mask, ppu.status, ppu.oam_addr) = (ctrl, mask, status & 0x60, oam_addr);
        (ppu.v, ppu.t) = (console.word("RADD")? & 0x7FFF, console.word("TADD")? & 0x7FFF);
        (ppu.fine_x, ppu.write_latch) = (console.byte("XOFF")? & 7, console.flag("VTGL")?);
        ppu.data_buffer = console.byte("VBUF")?;
        ppu.palette = console.bytes::<32>("PRAM")?.map(|color| color & 0x3F);
        ppu.oam = console.bytes("SPRA")?;
        (ppu.line, ppu.dot, ppu.odd_frame, ppu.clock) = (240, 0, console.flag("KOOK")?, clock);
        ppu.nametable_mut()[..2048].copy_from_slice(&console.bytes::<2048>("NTAR")?);
        if nes.cartridge.chr_ram { ppu.restore_chr(0, &self.board.bytes::<0x2000>("CHRR")?); }
        Some(())
    }

    fn restore_apu(&self, nes: &mut Emulator, at: u64) -> Option<()> {
        let console = &self.console;
        let registers: [u8; 16] = console.bytes("PSG")?;
        let enabled = console.byte("ENCH")?;
        // 它把計數器都多記 1，數到 1 就是該動的時候
        let envelope = |channel: usize, names: [&str; 2]| Some(Envelope {
            start: false,
            divider: console.byte(names[0])?.saturating_sub(1),
            decay: console.byte(names[1])? & 15,
            control: registers[channel * 4] & 0x3F,
        });
        let length = |channel: usize, name: &str, halt: u8| Some(Length {
            enabled: enabled >> channel & 1 != 0,
            halt: registers[channel * 4] & halt != 0,
            count: u8::try_from(console.long(name)?).ok()?,
            ..Length::default()
        });

        let sweep = console.bytes::<2>("SWCT")?;
        let apu = &mut nes.apu;
        apu.power(at);
        for (index, names) in [["CRF1", "E0D1", "E0DV", "LEN0"], ["CRF2", "E1D1", "E1DV", "LEN1"]].into_iter().enumerate() {
            let mut pulse = Pulse {
                duty: registers[index * 4] >> 6,
                period: console.long(names[0])? as u16 & 0x7FF,
                next: at,
                envelope: envelope(index, [names[1], names[2]])?,
                length: length(index, names[3], 0x20)?,
                sweep: registers[index * 4 + 1],
                sweep_divider: sweep[index].saturating_sub(1),
                ..Pulse::default()
            };
            pulse.level = pulse.output(index == 1);
            apu.pulse[index] = pulse;
        }
        apu.triangle = Triangle {
            step: console.long("TRIS")? as u8 & 31,
            period: registers[10] as u16 | (registers[11] as u16 & 7) << 8,
            next: at,
            length: length(2, "LEN2", 0x80)?,
            control: registers[8],
            linear: console.byte("TRIC")? & 0x7F,
            linear_reload: console.flag("TRIM")?,
            level: 0,
        };
        apu.triangle.level = apu.triangle.shape() * 2;
        apu.noise = Noise {
            // 它往另一個方向移，左右剛好相反
            shift: (console.word("NREG")? << 1).reverse_bits().max(1),
            short: registers[14] & 0x80 != 0,
            period: NOISE_PERIODS[registers[14] as usize & 15],
            next: at,
            envelope: envelope(3, ["E2D1", "E2DV"])?,
            length: length(3, "LEN3", 0x20)?,
            level: 0,
        };

        let control = console.byte("5FMT")?;
        let address = console.long("5ADD")? as u16 | 0x8000;
        let last_address = address.wrapping_sub(1) | 0x8000;
        let left = u16::try_from(console.long("5SIZ")?).ok()?;
        // 搬來還沒用的那個位元組沒有存，從卡帶再讀一次
        let buffer = console.flag("5VDM")?.then(|| nes.cartridge.program(last_address));
        let notice = console.byte("SIRQ")?;
        apu.dmc = Dmc {
            control,
            period: DMC_PERIODS[control as usize & 15],
            next: at + console.long("5ACC")?.clamp(1, 428) as u64,
            level: console.byte("RWDA")? & 0x7F,
            shift: console.byte("5SHF")?,
            bits: 8 - (console.byte("5BIT")? & 7),
            silent: !console.flag("5VSP")?,
            buffer,
            start: console.byte("5ADL")?,
            size: console.byte("5SZL")?,
            address,
            last_address,
            left,
            request: if left > 0 && buffer.is_none() { at } else { NEVER },
            ready_at: at,
            irq_at: if notice & 0x80 != 0 { at } else { NEVER },
            ..Dmc::new()
        };

        // `FHCN` 是離下一步還有多久，1 個週期 48；`FCNT` 是下一步是哪一步，兩種模式差一
        let mode = console.byte("IQFM")?;
        let five_step = mode & 2 != 0;
        let steps: [i32; 4] = if five_step { [37281, 7457, 14913, 22371] } else { [7457, 14913, 22371, 29829] };
        let passed = steps[console.byte("FCNT")? as usize & 3] - console.long("FHCN")? / 48;
        apu.place_frame_counter(at, five_step, mode & 1 != 0, u64::try_from(passed).unwrap_or(0));
        if notice & 0x40 != 0 { (apu.flag, apu.irq_at) = (true, at); }
        Some(())
    }

    /// 卡帶：照遊戲寫過的值把暫存器再寫一次，數到哪裡另外放回去。
    fn restore_board(&self, cartridge: &mut Cartridge, pending: bool) -> Option<()> {
        let board = &self.board;
        let mut writes: Vec<(u16, u8)> = Vec::new();
        match &mut cartridge.mapper {
            Mapper::Mapper0(_) => {}
            Mapper::Mapper1(_) => {
                // 一次只收一個位元，寫五次才算數；最後補上寫到一半的
                for (register, value) in (4..).zip(board.bytes::<4>("DREG")?) {
                    writes.extend((0..5).map(|bit| (register << 13, value >> bit & 1)));
                }
                let (value, count) = (board.byte("BFFR")?, board.byte("BFRS")?);
                writes.extend((0..count.min(4)).map(|bit| (0x8000, value >> bit & 1)));
            }
            Mapper::Mapper2(_) | Mapper::Discrete(_) => writes.push((0x8000, board.byte("LATC")?)),
            Mapper::J87(_) => writes.push((0x6000, board.byte("LATC")?)),
            Mapper::Mapper113(_) if matches!(cartridge.wiring, Wiring::ProgramPicksPattern) => {
                writes.push((0x4100, board.byte("LATC")? >> 7));
            }
            Mapper::Mapper4(_) if matches!(cartridge.wiring, Wiring::Namco118) => {
                for (register, bank) in (0..).zip(board.bytes::<8>("DREG")?) {
                    // 前兩個一次換 2KB，它記的是第幾個 2KB
                    writes.extend([(0x8000, register), (0x8001, if register < 2 { bank << 1 } else { bank })]);
                }
                writes.push((0x8000, board.byte("CMD")?));
            }
            Mapper::Mapper4(chip) => chip.irq = mmc3(board, pending, &mut writes)?,
            Mapper::Sfc02(chip) => {
                let [mode, outer, _] = board.bytes("EXPR")?;
                writes.extend([(0x6000, mode), (0x6001, outer)]);
                chip.inner.irq = mmc3(board, pending, &mut writes)?;
            }
            Mapper::Vrc2a(chip) => {
                let [low, high] = board.bytes("PREG")?;
                writes.extend([(0x8000, low), (0xA000, high), (0x9000, board.byte("MIRR")?)]);
                for (slot, bank) in chip.patterns.iter_mut().enumerate() { *bank = board.word(&format!("CRH{slot}"))? as u8; }
            }
            Mapper::Vrc3(chip) => {
                let enabled = board.flag("IRQA")?;
                chip.bank = board.byte("PREG")?;
                (chip.latch, chip.counter) = (board.word("IRQR")?, board.word("IRQC")?);
                chip.control = board.flag("IRQX")? as u8 | (enabled as u8) << 1 | (board.flag("IRQM")? as u8) << 2;
                (chip.enabled, chip.pending) = (enabled, pending);
            }
            Mapper::Vrc6(chip) => {
                let wire = |address: u16| if chip.swapped { address & !3 | address >> 1 & 1 | address << 1 & 2 } else { address };
                let ([low, high], voices, saw) = (board.bytes("PRG")?, board.bytes::<8>("PSG1")?, board.bytes::<4>("PSG2")?);
                // 圖案的排法它不分，一律當成 1KB 一塊；$6000 的記憶體也一直開著
                writes.extend([(0x8000, low), (0xC000, high), (wire(0xB003), 0xA0 | (board.byte("MIRR")? & 3) << 2)]);
                for (slot, bank) in (0..).zip(board.bytes::<8>("CHR")?) { writes.push((wire(0xD000 + (slot >> 2 << 12) + (slot & 3)), bank)); }
                for register in 0..3 {
                    let at = register as usize;
                    writes.extend([
                        (wire(0x9000 + register), voices[at]), (wire(0xA000 + register), voices[4 + at]), (wire(0xB000 + register), saw[at]),
                    ]);
                }
                let enabled = board.flag("IRQA")?;
                chip.irq = VrcIrq {
                    latch: board.byte("IRQL")?,
                    control: board.flag("IRQD")? as u8 | (enabled as u8) << 1,
                    counter: board.long("IRQC")? as u8,
                    prescaler: 341 - board.long("CYCC")?.clamp(0, 340) as i16,
                    enabled,
                    pending,
                };
            }
            Mapper::N163(chip) => {
                let [low, middle, high] = board.bytes::<3>("PRG")?.map(|bank| bank & 0x3F);
                // $E000 和 $F800 的欄位名稱和內容對調了
                chip.program = [low | board.byte("GORK")? & 0xC0, middle | board.byte("DOPO")? & 0xC0, high];
                chip.port = board.byte("GORF")?;
                chip.banks[..8].copy_from_slice(&board.bytes::<8>("CHR")?);
                chip.banks[8..].copy_from_slice(&board.bytes::<4>("NTA")?);
                chip.memory = board.bytes("IRAM")?;
                let counter = board.word("IRQC")? & 0x7FFF;
                chip.counter = if pending { 0xFFFF } else { counter | (board.flag("IRQA")? as u16) << 15 };
                chip.pending = pending;
            }
            Mapper::Mapper16(chip) => {
                for register in 0..10 { writes.push((0x8000 | register, board.byte(&format!("REG{register}"))?)); }
                (chip.latch, chip.counter) = (board.word("IRQL")?, board.word("IRQC")? as i32);
                (chip.enabled, chip.pending) = (board.flag("IRQA")?, pending);
            }
            Mapper::Mapper225(_) => {
                let (prg, chr) = (board.byte("PRG")? as u16, board.byte("CHR")? as u16);
                writes.push((0x8000 | (prg >> 6 & 1) << 14 | (board.byte("MIRR")? as u16 & 1) << 13
                    | (board.byte("MODE")? as u16 & 1) << 12 | (prg & 0x3F) << 6 | chr & 0x3F, 0));
            }
            Mapper::Multi235(chip) => {
                chip.adjacent = true;
                writes.push((0x8000 | board.word("CREG")?, 0));
            }
            _ => return None,
        }
        for (address, value) in writes { cartridge.set_register(address, value); }

        if let Wiring::Eeprom(eeprom) = &mut cartridge.wiring {
            // 前半是另一顆 128 位元組的晶片，這款遊戲沒有
            cartridge.prg_ram[..256].copy_from_slice(&board.bytes::<512>("DATA")?[256..]);
            *eeprom = serial_memory(board, &mut cartridge.prg_ram)?;
        } else if let Some(memory) = board.bytes::<0x2000>("WRAM") {
            cartridge.ram_used |= memory.iter().any(|&byte| byte != 0);
            cartridge.prg_ram = memory.to_vec();
        }
        Some(())
    }
}

/// MMC3 的欄位。
fn mmc3(board: &Fields, pending: bool, writes: &mut Vec<(u16, u8)>) -> Option<Mmc3Irq> {
    for (register, bank) in (0..).zip(board.bytes::<8>("REGS")?) { writes.extend([(0x8000, register), (0x8001, bank)]); }
    writes.extend([(0x8000, board.byte("CMD")?), (0xA000, board.byte("A000")?)]);
    Some(Mmc3Irq {
        counter: board.byte("IRQC")?, latch: board.byte("IRQL")?, enabled: board.flag("IRQA")?,
        reload: board.flag("IRQR")?, pending,
    })
}

/// 24C02 可能正傳到一半：把這次傳過的重傳一遍，停在同一個位元。
/// 它在時脈升起時就算收到一個位元，一個位元組的第 9 個（「收到」）則算在下一個位元組的開頭。
fn serial_memory(board: &Fields, memory: &mut [u8]) -> Option<Eeprom> {
    // 前面還有一組同名的欄位，是另一顆晶片的
    let field = |name| Some(*board.nth(name, 1)?.first()?);
    let (stage, device, mut word) = (field("STAT")?, field("ADDR")? << 1, field("WORD")?);
    let (byte, bits) = (field("LATC")?, field("BITC")?);
    let (clock, data) = (field("SCL")? != 0, field("SDA")? != 0);
    // 一個位元組剛收完、時脈還沒放下時，它已經寫進去、往下一格走了；我們要等時脈放下才寫，所以退回來。
    // 資料線上不是位址的最後一個位元，就知道剛收完的是資料、不是位址
    let written = stage == 4 && bits == 8 && clock && data != (word & 1 != 0);
    if written { word = word.wrapping_sub(1); }

    let mut eeprom = Eeprom::default();
    let mut send = |start: bool, value: u8, bits: u8| {
        if start {
            for (clock, data) in [(false, true), (true, true), (true, false)] { eeprom.drive(clock, data, memory); }
        }
        for bit in 0..bits {
            let data = value << bit & 0x80 != 0;
            eeprom.drive(false, data, memory);
            eeprom.drive(true, data, memory);
        }
    };
    // 只收到前幾個位元的值，靠左放好
    let part = |value: u8, bits: u8| ((value as u16) << (8 - bits)) as u8;
    // 輪到晶片說話時，處理器那邊的線放著不動
    let idle = if data { 0xFF } else { 0 };
    // 讀寫到哪個位址先告訴它；重新開始之後也還記得
    send(true, 0xA0, 8);
    send(false, idle, 1);
    send(false, word, 8);
    match stage {
        1 => send(true, part(device >> 1, bits.min(7)), bits.min(7)),
        2 => {
            send(true, device, 8);
            if bits > 8 {
                let known = (bits - 9).min(7);
                send(false, idle, 1);
                send(false, part(word, known), known);
            }
        }
        3 => {
            send(false, idle, 1);
            send(true, device | 1, 8);
            if bits < 8 { send(false, idle, 1 + bits); }
        }
        4 if bits < 8 || written => {
            send(false, idle, 1);
            send(false, part(byte, bits), bits);
        }
        4 => {}
        // 沒有在傳：時脈高的時候資料往上就是結束
        _ => for (clock, data) in [(false, false), (true, false), (true, true), (false, data)] {
            eeprom.drive(clock, data, memory);
        },
    }
    eeprom.drive(clock, data, memory);
    Some(eeprom)
}

impl Emulator {
    /// 讀 FCEUmm 的即時存檔。讀不成的話什麼都不會變。
    pub fn import_fceumm_state(&mut self, file: &[u8]) -> bool {
        if !self.cartridge.loaded { return false; }
        let before = self.state();
        if Save::read(file).and_then(|save| save.apply(self)).is_none() {
            self.restore(before);
            return false;
        }
        self.show_next_picture();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{boot, cart, pack, unpack, Random};
    use super::*;

    // ============================================================
    // 自己拼的小卡帶：同一支程式，配上每一種晶片
    // ============================================================
    // 每格把 $10 加 1，拿它換晶片的暫存器、捲動畫面、換背景色，再把四個 8KB 各是第幾塊抄進 RAM；
    // 晶片通知一次，$12 就加 1。`fceumm.bin` 是這些卡帶在網站當時用的 FCEUmm 上跑幾十格之後存的檔。

    /// 一次寫入：位址；計數加多少、右移幾位、留哪些位元、補哪些位元。
    /// 右移寫 `ADDRESS` 的，算出來的是位址的低位元組（有的晶片看的是寫到哪裡，不是寫什麼）。
    type Write = (u16, u8, u8, u8, u8);
    const ADDRESS: u8 = 0x80;

    struct Chip { id: u8, prg: u8, chr: u8, start: Vec<Write>, frame: Vec<Write>, notified: Vec<Write> }

    /// 固定的值。
    fn set(address: u16, value: u8) -> Write { (address, 0, 0, 0, value) }

    /// MMC1 一次收一個位元。
    fn serial(register: u16, add: u8, keep: u8, fixed: u8) -> Vec<Write> {
        (0..5).map(|bit| (register, add, bit, keep >> bit & 1, fixed >> bit & 1)).collect()
    }

    fn chips() -> Vec<Chip> {
        let plain = |id, prg, chr, frame: Vec<Write>| Chip { id, prg, chr, start: vec![], frame, notified: vec![] };
        let memory = (0x6010, 9, 0, 0xFF, 0);
        // 有一個值故意隔一格才寫完
        let mmc1 = |id, chr, disabled: u8| {
            let split = serial(0xA000, 5, 31, 0);
            let frame = [&split[3..], &serial(0x8000, 0, 0x13, 0x0C), &serial(0xC000, 11, 31, 0), &serial(0xE000, 1, 7, disabled), &[memory], &split[..3]].concat();
            Chip { id, prg: 8, chr, start: split[..3].to_vec(), frame, notified: vec![] }
        };
        // 八個暫存器輪流寫；`fixed` 是和第幾個一起寫進 $8000 的。第 2 個先選好，下一格才寫
        let banks = |fixed: u8, keep: u8, first: u8| [2, 0, 1, 3, 4, 5, 6, 7].into_iter().flat_map(move |r| {
            // 前兩個一次換 2KB，最低的位元沒有用
            let keep = match r { 0 | 1 => keep & !1, 2..=5 => keep, _ => 15 };
            [set(0x8000, fixed | r), (0x8001, r * 5, 0, keep, if r == 0 { first } else { 0 })]
        }).skip(1).chain([set(0x8000, fixed | 2)]);
        let mmc3 = |id, chr, fixed, first, extra: Vec<Write>| Chip {
            id, prg: 16, chr,
            // 每 100 條線通知一次；FCEUmm 一格少數一條，所以每格都重新數
            start: vec![set(0xC000, 99), set(0xE001, 0)],
            frame: banks(fixed, 0x7F, first).chain([(0xA000, 1, 1, 1, 0), set(0xC001, 0)]).chain(extra).collect(),
            notified: vec![set(0xE000, 0), set(0xE001, 0)],
        };
        let vrc6 = |id: u8| {
            let wire = move |address: u16| if id == 26 { address & !3 | address >> 1 & 1 | address << 1 & 2 } else { address };
            let voices = [(0x9000, 0x7F), (0x9001, 0x40), (0x9002, 0x81), (0xB000, 9), (0xB001, 0x20), (0xB002, 0x82)];
            // 24 的卡帶沒有放記憶體
            let extra = if id == 26 { vec![memory] } else { vec![] };
            Chip {
                id, prg: 16, chr: 16,
                // 計時器晚一點開，存檔時才會剛好數到一條線的中間
                start: voices.into_iter().chain([(0xF000, 156), (0xF001, 0), (0xF001, 3)]).map(|(address, value)| set(wire(address), value)).collect(),
                frame: (0..8u16).map(|r| (wire(0xD000 + (r >> 2 << 12) + (r & 3)), r as u8 * 9, 0, 0x7F, 0))
                    .chain([(0x8000, 1, 0, 15, 0), (0xC000, 3, 0, 31, 0), (wire(0xB003), 6, 0, 0x0C, 0xA0)]).chain(extra).collect(),
                notified: vec![set(wire(0xF002), 0)],
            }
        };
        // 週期數到 11400 左右就通知；16 每格都換 1KB 一塊的圖案，157 的圖案是 RAM，不能換
        let bandai = |id, chr| Chip {
            id, prg: 16, chr,
            start: vec![set(0x800B, 0x88), set(0x800C, 0x2C), set(0x800A, 1)],
            frame: (0..if id == 16 { 8 } else { 0 }).map(|r| (0x8000 | r, r as u8 * 9, 0, 0x7F, 0)).chain([(0x8008, 2, 0, 15, 0), (0x8009, 1, 1, 3, 0)]).collect(),
            notified: vec![set(0x800A, 1)],
        };
        let n163 = Chip {
            id: 19, prg: 16, chr: 16,
            start: [set(0xF800, 0x80)].into_iter().chain((0..8).map(|i| set(0x4800, i * 0x1F)))
                .chain([set(0xF800, 0xF8)]).chain([0x40, 0, 2, 0, 0xF0, 0, 0, 0x0F].map(|value| set(0x4800, value)))
                .chain([set(0x5000, 0x77), set(0x5800, 0xD5)]).collect(),
            frame: (0..8u16).map(|r| (0x8000 + r * 0x800, r as u8 * 9, 0, 0x7F, 0))
                .chain((0..4u16).map(|r| (0xC000 + r * 0x800, 0, r as u8, 1, 0xE0)))
                .chain([(0xE000, 1, 0, 15, 0), (0xE800, 4, 0, 15, 0xC0), (0xF000, 7, 0, 15, 0), set(0xF800, 0x40), memory]).collect(),
            notified: vec![set(0x5800, 0), set(0x5000, 0x77), set(0x5800, 0xD5)],
        };
        let vrc3 = Chip {
            id: 73, prg: 8, chr: 0,
            start: vec![set(0x8000, 8), set(0x9000, 7), set(0xA000, 3), set(0xB000, 13), set(0xC000, 3)],
            frame: vec![(0xF000, 1, 0, 7, 0), memory],
            notified: vec![set(0xD000, 0)],
        };
        let vrc2 = (0..8u16).flat_map(|r| {
            let (register, add) = (0xB000 + (r >> 1 << 12) + (r & 1), r as u8 * 9);
            [(register, add, 0, 15, 0), (register | 2, add, 4, 15, 0)]
        });
        // 程式區裡 $FF10 一定是 $FF，寫在那裡才不會被程式的內容蓋掉
        vec![
            plain(0, 2, 1, vec![memory]),
            mmc1(1, 16, 0),
            mmc1(155, 0, 16),
            plain(2, 8, 0, vec![(0xFF10, 1, 0, 7, 0)]),
            plain(70, 8, 16, vec![(0xFF10, 1, 0, 0x7F, 0)]),
            plain(152, 8, 16, vec![(0xFF10, 1, 0, 0x7F, 0x80)]),
            plain(87, 2, 4, vec![(0x6000, 1, 0, 3, 0)]),
            plain(149, 2, 2, vec![set(0xFF10, 0x80)]),
            plain(206, 8, 8, banks(0, 0x3F, 0).collect()),
            mmc3(4, 32, 0xC0, 0, vec![memory]),
            mmc3(118, 16, 0, 0x80, vec![memory]),
            mmc3(115, 64, 0x80, 0, vec![(0x6000, 2, 0, 15, 0xA0), (0x6001, 1, 1, 1, 0)]),
            plain(22, 16, 16, vrc2.chain([(0x8000, 1, 0, 15, 0), (0xA000, 3, 0, 15, 0), (0x9000, 1, 1, 1, 0)]).collect()),
            vrc3,
            vrc6(24),
            vrc6(26),
            n163,
            bandai(16, 16),
            bandai(157, 0),
            plain(225, 64, 64, vec![(0x9A00, 0, ADDRESS, 0xFF, 0)]),
            plain(255, 128, 128, vec![(0xFA00, 0, ADDRESS, 0xFF, 0)]),
            plain(235, 128, 0, vec![(0xA900, 0, ADDRESS, 0x1F, 0)]),
        ]
    }

    /// 程式放在每一塊 8KB 的同一個地方，怎麼換都還在；執行的是 $E000 那一份。
    fn cartridge(chip: &Chip) -> Vec<u8> {
        let sound = [
            (0x4017, 0x40), (0x4015, 0x0F), (0x4000, 0x81), (0x4001, 0x9A), (0x4002, 0xFF), (0x4003, 0x09), (0x4004, 0x43), (0x4008, 0x20), (0x400A, 0x55),
            (0x400B, 0x08), (0x400C, 0x23), (0x400E, 0x85), (0x400F, 0x10), (0x4010, 0x4E), (0x4011, 0x22), (0x4013, 0x08), (0x4015, 0x1F),
        ].map(|(address, value)| set(address, value));
        let pitch = [(0x4006, 3, 0, 0xFF, 0), (0x4007, 0, 3, 7, 8)];
        let end = [set(0, 0)];
        let lists = [&sound[..], &chip.start, &end, &pitch, &chip.frame, &end, &chip.notified, &end].concat();
        let frame = (sound.len() + chip.start.len() + 1) as u8;
        let notified = frame + (pitch.len() + chip.frame.len() + 1) as u8;
        assert!(lists.len() <= 64);

        let start = [
            0x78, 0xD8, 0xA2, 0xFF, 0x9A, 0xE8, 0x8E, 0x00, 0x20, 0x8E, 0x01, 0x20, // SEI、CLD、堆疊、關畫面
            0x2C, 0x02, 0x20, 0x10, 0xFB, 0x2C, 0x02, 0x20, 0x10, 0xFB, 0x8A, // 等兩次 VBlank
            0x95, 0x00, 0x9D, 0x00, 0x01, 0x9D, 0x00, 0x02, 0x9D, 0x00, 0x03, 0x9D, 0x00, 0x04, // 清 RAM
            0x9D, 0x00, 0x05, 0x9D, 0x00, 0x06, 0x9D, 0x00, 0x07, 0xE8, 0xD0, 0xE6,
            0xA0, 0x00, 0x20, 0x80, 0xE2, 0xA0, frame, 0x20, 0x80, 0xE2, // 聲音和晶片
            0xA9, 0x00, 0x8D, 0x06, 0x20, 0x8D, 0x06, 0x20, 0xA2, 0x20, 0xA0, 0x00, // 清圖案（是 RAM 才寫得進去）
            0x8D, 0x07, 0x20, 0xC8, 0xD0, 0xFA, 0xCA, 0xD0, 0xF7,
            0x8A, 0x9D, 0x00, 0x02, 0x9D, 0x01, 0x02, 0x9D, 0x03, 0x02, 0xE8, 0xE8, 0xE8, 0xE8, 0xD0, 0xF0, // 64 個精靈
            0xA9, 0x02, 0x8D, 0x14, 0x40,
            0xA9, 0x20, 0x8D, 0x06, 0x20, 0xA9, 0x00, 0x8D, 0x06, 0x20, 0xA2, 0x40, // 背景：一排一種圖案
            0xA0, 0x20, 0x8D, 0x07, 0x20, 0x88, 0xD0, 0xFA, 0x18, 0x69, 0x41, 0xCA, 0xD0, 0xF2,
            0xA9, 0x3F, 0x8D, 0x06, 0x20, 0xA9, 0x00, 0x8D, 0x06, 0x20, 0xA2, 0x20, 0x8E, 0x07, 0x20, 0xCA, 0xD0, 0xFA, // 顏色
            0x58, 0xA2, 0x5C, 0xA0, 0xA7, 0xA9, 0x88, 0x8D, 0x00, 0x20, // CLI，打開 VBlank 通知，然後原地等
        ];
        let push = [0x48, 0x8A, 0x48, 0x98, 0x48, 0xA5, 0x00, 0x48, 0xA5, 0x01, 0x48];
        let pull = [0x68, 0x85, 0x01, 0x68, 0x85, 0x00, 0x68, 0xA8, 0x68, 0xAA, 0x68, 0x40];
        let vblank = [
            0xE6, 0x10, 0x2C, 0x02, 0x20,
            0xA9, 0x3F, 0x8D, 0x06, 0x20, 0xA9, 0x00, 0x8D, 0x06, 0x20, 0xA5, 0x10, 0x8D, 0x07, 0x20, // 背景色
            0xA5, 0x10, 0x29, 0x1F, 0x8D, 0x06, 0x20, 0xA5, 0x10, 0x0A, 0x0A, 0x0A, 0x8D, 0x06, 0x20, // 圖案
            0xA2, 0x08, 0xA5, 0x10, 0x8D, 0x07, 0x20, 0xCA, 0xD0, 0xFA,
            0xA5, 0x10, 0x0A, 0x8D, 0x05, 0x20, 0xA5, 0x10, 0x8D, 0x05, 0x20, // 捲動
            0xA9, 0x88, 0x8D, 0x00, 0x20, 0xA9, 0x1E, 0x8D, 0x01, 0x20,
            0xA9, 0x01, 0x8D, 0x16, 0x40, 0x4A, 0x8D, 0x16, 0x40, 0xAD, 0x16, 0x40, 0xAD, 0x16, 0x40, 0xAD, 0x16, 0x40, // 手把讀 3 個鍵
            0xA0, frame, 0x20, 0x80, 0xE2,
            0xAD, 0x00, 0x9F, 0x85, 0x20, 0xAD, 0x00, 0xBF, 0x85, 0x21, 0xAD, 0x00, 0xDF, 0x85, 0x22, 0xAD, 0x00, 0xFF, 0x85, 0x23,
        ];
        // 從第 Y 筆開始照著 $E400 的表寫，寫到位址的高位元組是 0 為止
        let run = [
            0xB9, 0x00, 0xE4, 0x85, 0x00, 0xB9, 0x40, 0xE4, 0xF0, 0x2F, 0x85, 0x01, 0xA5, 0x10, 0x18, 0x79, 0x80, 0xE4,
            0xBE, 0xC0, 0xE4, 0x30, 0x12, 0xF0, 0x04, 0x4A, 0xCA, 0xD0, 0xFC,
            0x39, 0x00, 0xE5, 0x19, 0x40, 0xE5, 0x81, 0x00, 0xC8, 0x4C, 0x80, 0xE2,
            0x39, 0x00, 0xE5, 0x19, 0x40, 0xE5, 0x85, 0x00, 0xA2, 0x00, 0x81, 0x00, 0xC8, 0x4C, 0x80, 0xE2, 0x60,
        ];

        let mut block = vec![0xEA; 0x2000];
        let mut place = |at: usize, parts: &[&[u8]]| {
            let bytes = parts.concat();
            block[at..at + bytes.len()].copy_from_slice(&bytes);
            at + bytes.len()
        };
        let wait = 0xE000 + start.len() as u16;
        assert!(place(0, &[&start, &[0x4C], &wait.to_le_bytes()]) <= 0x100);
        assert!(place(0x100, &[&push, &vblank, &pull]) <= 0x200);
        place(0x200, &[&push, &[0xE6, 0x12, 0xA0, notified, 0x20, 0x80, 0xE2], &pull]);
        place(0x280, &[&run]);
        for (index, &(address, add, shift, keep, fixed)) in lists.iter().enumerate() {
            for (column, byte) in [address as u8, (address >> 8) as u8, add, shift, keep, fixed].into_iter().enumerate() {
                place(0x400 + column * 0x40 + index, &[&[byte]]);
            }
        }
        place(0x1F10, &[&[0xFF]]);
        place(0x1FFA, &[&[0x00, 0xE1, 0x00, 0xE0, 0x00, 0xE2]]);

        let mut rom = cart(chip.id, chip.prg, chip.chr, &[]);
        let (program, pattern) = rom[16..].split_at_mut(chip.prg as usize * 0x4000);
        for (index, bank) in program.chunks_mut(0x2000).enumerate() {
            bank.copy_from_slice(&block);
            bank[0x1F00] = index as u8;
        }
        for (index, byte) in pattern.iter_mut().enumerate() { *byte = ((index >> 10) * 29 + (index >> 3) * 7) as u8; }
        rom[6] |= if matches!(chip.id, 1 | 155) { 2 } else { chip.prg >> 1 & 1 };
        rom
    }

    /// 樣本：一份接一份，前面是壓過之後的長度。除了第一份，其他都只記和第一份不同的地方。
    fn samples() -> Vec<Vec<u8>> {
        let mut packed = &include_bytes!("../../fixtures/fceumm.bin")[..];
        let mut files: Vec<Vec<u8>> = Vec::new();
        while let Some(size) = take_size(&mut packed) {
            let mut file = unpack(take(&mut packed, size).unwrap());
            if let Some(first) = files.first() { file.iter_mut().zip(first).for_each(|(byte, other)| *byte ^= other); }
            files.push(file);
        }
        files
    }

    /// 晶片的暫存器。正在數的、聲音轉到哪裡都拿掉。
    fn registers(nes: &Emulator) -> Vec<u8> {
        let mut mapper = nes.cartridge.mapper.clone();
        match &mut mapper {
            Mapper::Mapper4(chip) => chip.irq.counter = 0,
            Mapper::Sfc02(chip) => chip.inner.irq.counter = 0,
            Mapper::Vrc3(chip) => chip.counter = 0,
            Mapper::Vrc6(chip) => { (chip.irq.counter, chip.irq.prescaler) = (0, 0); chip.forget_sound(); }
            Mapper::N163(chip) => { chip.counter = 0; chip.forget_sound(); }
            Mapper::Mapper16(chip) => chip.counter = 0,
            _ => {}
        }
        bincode::serialize(&mapper).unwrap()
    }

    /// 看得到、聽得到、程式讀得到的。一格一格往前跑時會自己動的（雜音跳到哪裡、取樣送到第幾個位元）不算。
    fn look(nes: &mut Emulator) -> [String; 5] {
        let (cpu, ppu, apu) = (&nes.cpu, &nes.ppu, &nes.apu);
        let envelope = |envelope: &Envelope| (envelope.divider, envelope.decay, envelope.control);
        let length = |length: &Length| (length.enabled, length.halt, length.count);
        let pulse = |pulse: &Pulse| (pulse.duty, pulse.period, envelope(&pulse.envelope), length(&pulse.length), pulse.sweep, pulse.sweep_divider);
        let (triangle, noise, dmc) = (&apu.triangle, &apu.noise, &apu.dmc);
        [
            format!("處理器 {:?}", (cpu.a, cpu.x, cpu.y, cpu.sp, cpu.pc, cpu.status, nes.bus.open, nes.ctrl1.shift, nes.ctrl1.strobe)),
            format!("畫面 {:?}", (ppu.ctrl, ppu.mask, ppu.status, ppu.oam_addr, ppu.t, ppu.fine_x, ppu.write_latch, ppu.data_buffer, ppu.odd_frame)),
            format!("卡帶 {:?}", (nes.cartridge.mirror, nes.cartridge.picture_banks(), [0x8000, 0xA000, 0xC000, 0xE000].map(|at| nes.cartridge.program_offset(at)), nes.cartridge.read_low(0x6010, 0), registers(nes))),
            format!("方波、三角波 {:?}", (pulse(&apu.pulse[0]), pulse(&apu.pulse[1]), triangle.period, length(&triangle.length), triangle.control, triangle.linear, triangle.linear_reload)),
            format!("雜音、取樣 {:?}", (noise.short, noise.period, envelope(&noise.envelope), length(&noise.length), dmc.control, dmc.start, dmc.size, dmc.address + dmc.left, dmc.silent)),
        ]
    }

    #[test]
    fn a_fceumm_save_continues_as_if_it_had_always_been_played_here() {
        let (chips, samples) = (chips(), samples());
        assert_eq!(chips.len(), samples.len());
        for (chip, sample) in chips.iter().zip(samples) {
            let (id, rom) = (chip.id, cartridge(chip));
            let (mut played, mut read) = (boot(&rom), boot(&rom));
            // 這張小卡帶照 FCEUmm 的插法寫的
            if let Mapper::Multi235(board) = &mut played.cartridge.mapper { board.adjacent = true; }
            assert!(read.import_fceumm_state(&sample), "編號 {id}");
            let shown = read.ppu.frame_buffer.clone();
            for _ in 0..200 {
                if played.bus.ram[0x10] == read.bus.ram[0x10] { break; }
                played.frame();
                played.consume_audio_samples();
            }
            assert!(read.bus.ram[0x10] > 40, "編號 {id}：要真的跑過一陣子");
            for (played, read) in look(&mut played).into_iter().zip(look(&mut read)) { assert_eq!(played, read, "編號 {id}"); }
            assert!(played.ppu.nametable() == read.ppu.nametable() && played.ppu.chr() == read.ppu.chr() && played.ppu.oam == read.ppu.oam && played.cartridge.prg_ram == read.cartridge.prg_ram, "編號 {id}");

            // 還有幾條線、幾個週期會通知，取樣還有幾個位元組：都一直在數，兩邊開機的時刻又差一點點
            let left = |nes: &Emulator| {
                let chip = &nes.cartridge.mapper;
                let cycles = if chip.cycles_until_irq() > 1 << 20 { 0 } else { (nes.mapper_at + chip.cycles_until_irq()) as i64 - nes.cycle as i64 };
                [chip.rises_until_irq() as i64, cycles, nes.apu.dmc.left as i64]
            };
            let (here, there) = (left(&played), left(&read));
            assert_eq!(chip.notified.is_empty(), here[0] + here[1] == 0, "編號 {id}：沒在數就等於沒測到");
            // 19 每次重新數，FCEUmm 都早了 12 個週期左右，一百多次加起來
            for (index, allowed) in [1, if id == 19 { 2000 } else { 20 }, 1].into_iter().enumerate() {
                assert!((here[index] - there[index]).abs() <= allowed, "編號 {id}：{here:?} {there:?}");
            }

            // 進中斷時用到的地方不比（$00、$01、堆疊）：早幾個週期或晚幾個週期進去，留下的東西就不同
            let counts = |address: usize| address > 1 && address >> 8 != 1 && !(id == 19 && address == 0x12);
            for frame in 0..20 {
                for nes in [&mut played, &mut read] {
                    nes.frame();
                    nes.consume_audio_samples();
                }
                let different: Vec<usize> = (0..0x800).filter(|&at| counts(at) && played.bus.ram[at] != read.bus.ram[at]).collect();
                assert!(different.is_empty(), "編號 {id} 第 {frame} 格的記憶體：{different:03X?}");
                assert!(played.ppu.frame_buffer == read.ppu.frame_buffer, "編號 {id} 第 {frame} 格的畫面");
                assert!(frame > 0 || read.ppu.frame_buffer == shown, "編號 {id}：讀完馬上看得到接下來的畫面");
            }
        }
    }

    /// 平常剛好是 0、或一直在變的欄位：換成認得出來的數字，看放到哪裡。
    #[test]
    fn values_that_are_rarely_seen_land_in_the_right_place() {
        let (chips, samples) = (chips(), samples());
        let read = |id: u8, name: &str, value: &[u8]| {
            let at = chips.iter().position(|chip| chip.id == id).unwrap();
            let mut file = samples[at].clone();
            let mut start = name.as_bytes().to_vec();
            start.resize(4, 0);
            start.extend((value.len() as u32).to_le_bytes());
            let field = file.windows(8).position(|bytes| bytes == start).unwrap() + 8;
            file[field..field + value.len()].copy_from_slice(value);
            let mut nes = boot(&cartridge(&chips[at]));
            assert!(nes.import_fceumm_state(&file), "{name}");
            nes
        };
        assert_eq!(read(0, "TRIS", &[13, 0, 0, 0]).apu.triangle.step, 13);
        assert_eq!(read(0, "RWDA", &[77]).apu.dmc.level, 77);
        for (notice, seen) in [(0, 0), (0x40, 0x40), (0x80, 0x80)] {
            let mut nes = read(0, "SIRQ", &[notice]);
            assert_eq!(nes.apu.read_status(nes.cycle) & 0xC0, seen);
        }
        // 前面 256 個位元組是另一顆晶片的
        let both: Vec<u8> = (0..512).map(|at| if at < 256 { 0xEE } else { at as u8 ^ 0x5A }).collect();
        assert_eq!(read(157, "DATA", &both).cartridge.prg_ram[..256], both[256..]);
    }

    /// 遊戲正在把進度寫進 24C02 的時候存的檔。每一步 FCEUmm 記了什麼在 `fceumm-eeprom.bin`：
    /// 七個欄位，和它的記憶體裡 $12、$13 那兩個位元組。
    #[test]
    fn a_transfer_can_be_picked_up_at_any_step() {
        const NAMES: [&str; 7] = ["STAT", "ADDR", "WORD", "LATC", "BITC", "SCL", "SDA"];
        // 每一步：時脈、資料兩條線，和遊戲這時候會不會去看晶片放了什麼。從 $12 寫兩個位元組，再從頭讀回來
        let start = vec![(false, true, false), (true, true, false), (true, false, false), (false, false, false)];
        let stop = vec![(false, false, false), (true, false, false), (true, true, false)];
        let bits = |byte: u8, last: bool, sending: bool| (0..9).flat_map(|bit| {
            let data = if bit < 8 { byte << bit & 0x80 != 0 } else { last };
            [(false, data, false), (true, data, (bit == 8) == sending)]
        }).collect::<Vec<_>>();
        let (send, receive) = (|byte| bits(byte, true, true), |last| bits(0xFF, last, false));
        let steps = [
            start.clone(), send(0xA0), send(0x12), send(0x5A), send(0xC3), stop.clone(),
            start.clone(), send(0xA0), send(0x12), start, send(0xA1), receive(false), receive(true), stop,
        ].concat();
        let rows = include_bytes!("../../fixtures/fceumm-eeprom.bin").chunks(9);
        assert_eq!(rows.len(), steps.len());

        let run = |eeprom: &mut Eeprom, memory: &mut [u8; 256], from: usize| -> Vec<bool> {
            steps[from..].iter().map(|&(clock, data, asked)| { eeprom.drive(clock, data, memory); asked && eeprom.output() }).collect()
        };
        let mut finished = [0xEE; 256];
        let whole = run(&mut Eeprom::default(), &mut finished, 0);
        assert_eq!(finished[0x11..0x15], [0xEE, 0x5A, 0xC3, 0xEE]);
        for (index, row) in rows.enumerate() {
            // 前面那一組是另一顆晶片的，不能拿來用
            let fields = NAMES.iter().map(|name| (name.as_bytes(), &[0xEE][..])).chain(NAMES.iter().zip(row.chunks(1)).map(|(name, value)| (name.as_bytes(), value)));
            let mut memory = [0xEE; 256];
            memory[0x12..0x14].copy_from_slice(&row[7..]);
            let mut eeprom = serial_memory(&Fields(fields.collect()), &mut memory).unwrap();
            assert_eq!(run(&mut eeprom, &mut memory, index + 1), whole[index + 1..], "第 {index} 步存的");
            assert_eq!(memory, finished, "第 {index} 步存的");
        }
    }

    #[test]
    fn files_that_do_not_fit_change_nothing() {
        let (chips, samples) = (chips(), samples());
        let sample = |id: u8| &samples[chips.iter().position(|chip| chip.id == id).unwrap()][..];
        let mut nes = boot(&cartridge(chips.iter().find(|chip| chip.id == 24).unwrap()));
        for _ in 0..9 { nes.frame(); }
        let before = nes.export_persistent_save_state();
        let good = sample(24);
        // 少了後半、別種卡帶的、沒有卡帶那一段、不是存檔
        let renamed = |name: &[u8]| { let mut file = good.to_vec(); let at = file.windows(4).position(|bytes| bytes == name).unwrap(); file[at] = b'?'; file };
        for file in [&good[..good.len() / 2], sample(0), sample(19), sample(4), &renamed(b"PSG1"), &renamed(b"RADD"), &renamed(b"FCS\xFF"), b"RASTATE\x01", b"#!s9xsnp:0012\n", b""] {
            assert!(!nes.import_fceumm_state(file));
            assert!(nes.export_persistent_save_state() == before);
        }
        assert!(nes.import_fceumm_state(good));
        assert!(!Emulator::new().import_fceumm_state(good), "還沒有載入遊戲");
    }

    /// 壞掉的檔案最多是讀不進去或畫面亂掉，不能當掉，也不能停不下來。
    #[test]
    fn damaged_files_never_crash_or_hang() {
        let mut random = Random(0xFCE_0001);
        for (chip, sample) in chips().iter().zip(samples()) {
            let mut nes = boot(&cartridge(chip));
            for _ in 0..60 {
                let mut broken = sample.clone();
                for _ in 0..1 + random.below(6) {
                    let at = random.below(broken.len() as u64) as usize;
                    broken[at] = match random.below(3) { 0 => 0xFF, 1 => 0, _ => random.byte() };
                }
                if nes.import_fceumm_state(&broken) { nes.frame(); }
                nes.consume_audio_samples();
            }
        }
    }

    /// 做樣本用：先把小卡帶寫成檔案，拿到網站那一版 FCEUmm 跑，存的檔取名 `<編號>.state` 放回同一個資料夾，再跑一次。
    #[test]
    #[ignore = "樣本只在第一次做的時候寫"]
    fn write_the_fceumm_samples() {
        let folder = std::path::PathBuf::from(std::env::var("FC_CARTRIDGES").expect("用 FC_CARTRIDGES 指定一個資料夾"));
        let (mut first, mut out) = (Vec::new(), Vec::new());
        for chip in chips() {
            std::fs::write(folder.join(format!("{}.nes", chip.id)), cartridge(&chip)).unwrap();
            let Ok(mut file) = std::fs::read(folder.join(format!("{}.state", chip.id))) else { continue };
            if first.is_empty() { first = file.clone(); } else { file.iter_mut().zip(&first).for_each(|(byte, other)| *byte ^= other); }
            let packed = pack(&file);
            out.extend((packed.len() as u32).to_le_bytes());
            out.extend(packed);
        }
        std::fs::write(folder.join("fceumm.bin"), out).unwrap();
    }
}
