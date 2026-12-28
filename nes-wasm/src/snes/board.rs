// ============================================================
// 超任的主機板：記憶體怎麼排、時間怎麼走、誰在什麼時候做事
// ============================================================
// 時間以主時脈（每秒 21,477,272 下）計算，記在「這條掃描線走到第幾下」。處理器每碰一次記憶體就往前走
// 6、8 或 12 下，走到下面這些位置就停下來把該做的事做完，順序因此和真機一樣：
//
//      20  第 0 條線：HDMA 從頭讀表格
//     512  把這條線畫出來（真機是一點一點畫；Snes9x 也取中間這個位置）
//  534/538 記憶體重新整理，處理器停 40 下
//    1106  HDMA 搬資料給下一條線
//    1364  換下一條線。進入垂直空白的那條線（225 或 240）就是一格畫面的結束
//
// 這些位置和中斷的時間都跟 Snes9x 一個指令一個指令比對過。
// ============================================================

use serde::{Deserialize, Serialize};

use super::apu::Apu;
use super::cartridge::{Cartridge, ChipKind, MapMode};
use super::controller::Controller;
use super::cpu::Bus;
use super::cx4::Cx4;
use super::dma::DmaController;
use super::dsp1::Dsp1;
use super::ppu::Ppu;
use super::sa1::{Outside, Sa1};
use super::sdd1::{self, Sdd1};
use super::spc7110::Spc7110;

/// 一條掃描線有幾個主時脈，一格畫面有幾條線
const LINE: i32 = 1364;
const LINES: u16 = 262;
/// 沒有開交錯顯示的時候，每兩格的第 240 條線會少 4 下
const SHORT_LINE: u16 = 240;
const HBLANK: i32 = 1096;
const REFRESH: i32 = 40;

const FAST: u8 = 6;
const SLOW: u8 = 8;

const NEVER: i32 = i32::MAX;

/// 位址每 4 KB 一頁，這一頁接到哪裡
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Place {
    Rom(u32),
    Wram(u32),
    /// $2000–$5FFF
    Registers,
    SaveRam(u32),
    Dsp1,
    Cx4,
    /// SPC7110 的 $50 區：每讀一次就給下一個解壓縮好的位元組
    Unpacked,
    /// 沒有接東西：讀到匯流排上殘留的值
    Nothing,
}

/// 會自己決定記憶體怎麼排的輔助晶片，一張卡帶最多一顆。整個照樣存進存檔，順序和每顆晶片的欄位都不能改。
#[derive(Serialize, Deserialize)]
pub enum Chip {
    None,
    Sa1(Box<Sa1>),
    Sdd1(Sdd1),
    Spc7110(Box<Spc7110>),
}

#[derive(Clone, Copy)]
struct Page {
    place: Place,
    clocks: u8,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(super) enum Event { StartHdma, Draw, Refresh, Hdma, EndLine }

/// 時間和中斷。整個照樣存進存檔，欄位不能改（見 save.rs）。
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Timing {
    /// 這條線走到第幾個主時脈
    pub clock: i32,
    pub event: Event,
    pub event_at: i32,
    pub line_length: i32,
    pub lines: u16,
    pub refresh_at: i32,
    /// 聲音那邊追到第幾個主時脈
    pub sound_clock: i32,

    pub nmi_pending: bool,
    pub nmi_at: i32,
    /// 在垂直空白中才打開 NMI：下一個指令之後才發生
    pub nmi_late: bool,
    /// $4210 的最高位元
    pub nmi_flag: bool,

    /// 計時器中斷一直拉著，到遊戲讀 $4211 為止
    pub irq_line: bool,
    pub irq_at: i32,
}

impl Timing {
    /// 開機：Reset 之後處理器先忙了 182 下
    pub fn new() -> Self {
        Timing {
            clock: 182, event: Event::Draw, event_at: 512, line_length: LINE, lines: LINES, refresh_at: 538, sound_clock: 0,
            nmi_pending: false, nmi_at: 0, nmi_late: false, nmi_flag: false, irq_line: false, irq_at: NEVER,
        }
    }
}

/// $4200–$420D、$4214–$4217 和 $2181–$2183。整個照樣存進存檔，欄位不能改。
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Registers {
    pub nmitimen: u8,
    pub wrio: u8,
    pub wrmpya: u8,
    pub wrmpyb: u8,
    pub wrdiv: u16,
    pub wrdivb: u8,
    pub htime: u16,
    pub vtime: u16,
    pub rddiv: u16,
    pub rdmpy: u16,
    /// $420D：$80 區以後的卡帶用快的速度讀
    pub fast_rom: bool,
    pub wram_addr: u32,
}

impl Registers {
    fn new() -> Self {
        Registers {
            nmitimen: 0, wrio: 0xFF, wrmpya: 0xFF, wrmpyb: 0, wrdiv: 0xFFFF, wrdivb: 0,
            htime: 0x1FF, vtime: 0x1FF, rddiv: 0, rdmpy: 0, fast_rom: false, wram_addr: 0,
        }
    }
}

pub struct Board {
    pub ppu: Ppu,
    pub apu: Apu,
    pub cart: Cartridge,
    pub ctrl1: Controller,
    pub ctrl2: Controller,
    pub dma: DmaController,
    pub dsp1: Dsp1,
    pub cx4: Cx4,
    pub chip: Chip,
    /// 128 KB 主記憶體
    pub wram: Box<[u8; 0x20000]>,
    pages: Box<[Page; 0x1000]>,

    pub(super) regs: Registers,
    pub(super) time: Timing,
    /// 匯流排上最後的值
    pub(super) open_bus: u8,
    /// 進入垂直空白：這一格畫面好了
    pub(super) frame_done: bool,
    /// 這一格已經進過垂直空白
    pub(super) blanked: bool,
}

impl Board {
    pub fn new() -> Self {
        Board {
            ppu: Ppu::new(),
            apu: Apu::new(),
            cart: Cartridge::new(),
            ctrl1: Controller::new(),
            ctrl2: Controller::new(),
            dma: DmaController::new(),
            dsp1: Dsp1::new(),
            cx4: Cx4::new(),
            chip: Chip::None,
            wram: vec![0x55u8; 0x20000].into_boxed_slice().try_into().unwrap(),
            pages: vec![Page { place: Place::Nothing, clocks: SLOW }; 0x1000].into_boxed_slice().try_into().ok().unwrap(),
            regs: Registers::new(),
            time: Timing::new(),
            open_bus: 0,
            frame_done: false,
            blanked: false,
        }
    }

    pub fn reset(&mut self) {
        self.cart.reset();
        self.ppu.reset();
        self.apu.reset();
        self.dma = DmaController::new();
        self.dsp1.reset();
        self.cx4.reset();
        self.dsp1.present = self.cart.has_dsp1;
        self.cx4.present = self.cart.has_cx4;
        self.chip = match self.cart.chip {
            ChipKind::None => Chip::None,
            ChipKind::Sa1 => Chip::Sa1(Box::new(Sa1::new())),
            ChipKind::Sdd1 => Chip::Sdd1(Sdd1::new()),
            ChipKind::Spc7110 { clock } => Chip::Spc7110(Box::new(Spc7110::new(clock))),
        };
        // 真機開機時記憶體的內容不固定，這裡和 Snes9x 一樣填 $55
        self.wram.fill(0x55);
        self.regs = Registers::new();
        self.time = Timing::new();
        self.open_bus = 0;
        (self.frame_done, self.blanked) = (false, false);
        self.lay_out_memory();
    }

    /// 讀了存檔：速度和記憶體的排法可能不一樣了
    pub(super) fn after_loading(&mut self) {
        self.frame_done = false;
        self.lay_out_memory();
    }

    // === 記憶體怎麼排 ===

    pub(super) fn lay_out_memory(&mut self) {
        self.lay_out(0..0x1000);
        self.set_speeds();
    }

    /// 晶片的暫存器可以把另一段記憶體接過來，那幾頁要重排
    fn lay_out(&mut self, pages: impl Iterator<Item = usize>) {
        for index in pages {
            let (bank, addr) = ((index >> 4) as u8, (index as u16 & 15) << 12);
            let system = bank & 0x40 == 0;
            let place = match addr {
                _ if matches!(bank, 0x7E | 0x7F) => Place::Wram((bank as u32 & 1) << 16 | addr as u32),
                0x0000..=0x1FFF if system => Place::Wram(addr as u32),
                0x2000..=0x5FFF if system => Place::Registers,
                _ => self.cartridge_page(bank, addr),
            };
            self.pages[index].place = place;
        }
    }

    fn cartridge_page(&self, bank: u8, addr: u16) -> Place {
        match &self.chip {
            Chip::Sa1(sa1) => return sa1.chip.place(&self.cart, bank, addr),
            Chip::Sdd1(chip) => return chip.place(&self.cart, bank, addr),
            Chip::Spc7110(chip) => return chip.place(&self.cart, bank, addr),
            Chip::None => {}
        }
        let low = bank & 0x7F;
        let hirom = matches!(self.cart.map_mode, MapMode::HiROM | MapMode::ExHiROM);
        let has_sram = self.cart.sram_size > 0;
        if low < 0x40 && addr < 0x8000 {
            // $6000–$7FFF
            return match () {
                _ if self.cx4.present => Place::Cx4,
                _ if hirom && self.dsp1.present && low < 0x20 => Place::Dsp1,
                _ if hirom && has_sram && low >= 0x20 => Place::SaveRam((low as u32 & 0x1F) << 13 | (addr as u32 - 0x6000)),
                _ => Place::Nothing,
            };
        }
        if !hirom {
            if has_sram && low >= 0x70 && (addr < 0x8000 || self.cart.save_ram_fills_bank) {
                return Place::SaveRam((bank as u32 & 0x0F) << 15 | (addr as u32 & 0x7FFF));
            }
            let at_dsp1 = if self.cart.rom.len() > 0x10_0000 { matches!(low, 0x60..=0x6F) && addr < 0x8000 } else { matches!(low, 0x20..=0x3F) };
            if self.dsp1.present && at_dsp1 {
                return Place::Dsp1;
            }
        }
        self.cart.rom_page(bank, addr)
    }

    /// 每一頁要花多少時間。$80 區以後的卡帶，遊戲寫 $420D 可以切換快慢。
    fn set_speeds(&mut self) {
        for (index, page) in self.pages.iter_mut().enumerate() {
            let (bank, addr) = (index >> 4, index & 15);
            page.clocks = match addr {
                2..=5 if bank & 0x40 == 0 => FAST,
                0..=7 if bank & 0x40 == 0 => SLOW,
                _ if bank >= 0x80 && self.regs.fast_rom => FAST,
                _ => SLOW,
            };
        }
    }

    pub(super) fn is_wram(addr: u32) -> bool {
        matches!(addr >> 16, 0x7E | 0x7F) || addr & 0x40_E000 == 0
    }

    /// DSP-1 有資料和狀態兩個埠，從哪個位址分開看卡帶怎麼接
    fn is_dsp1_data(&self, addr: u16) -> bool {
        match addr {
            0x0000..=0x5FFF => addr < 0x4000,
            0x6000..=0x7FFF if self.cart.map_mode == MapMode::HiROM => addr < 0x7000,
            0x6000..=0x7FFF => false,
            _ => addr < 0xC000,
        }
    }

    fn read_place(&mut self, place: Place, addr: u32) -> u8 {
        let offset = addr & 0xFFF;
        match place {
            Place::Rom(at) => self.cart.rom[(at + offset) as usize],
            Place::Wram(at) => self.wram[(at + offset) as usize],
            Place::Registers => self.read_register(addr as u16),
            Place::SaveRam(at) => self.cart.sram[self.cart.sram_index(at + offset)],
            Place::Dsp1 => if self.is_dsp1_data(addr as u16) { self.dsp1.read_dr() } else { self.dsp1.read_sr() },
            Place::Cx4 => self.cx4.read(addr as u16 & 0x1FFF),
            Place::Unpacked => self.read_chip(0x4800),
            Place::Nothing => self.open_bus,
        }
    }

    fn write_place(&mut self, place: Place, addr: u32, value: u8) {
        let offset = addr & 0xFFF;
        match place {
            Place::Wram(at) => self.wram[(at + offset) as usize] = value,
            Place::Registers => self.write_register(addr as u16, value),
            Place::SaveRam(_) if matches!(&self.chip, Chip::Spc7110(chip) if chip.saves_locked()) => {}
            Place::SaveRam(at) => {
                let at = self.cart.sram_index(at + offset);
                self.cart.sram[at] = value;
            }
            Place::Dsp1 => if self.is_dsp1_data(addr as u16) { self.dsp1.write_dr(value) },
            Place::Cx4 => self.cx4.write(addr as u16 & 0x1FFF, value, &self.cart.rom),
            Place::Rom(_) | Place::Unpacked | Place::Nothing => {}
        }
    }

    fn place(&self, addr: u32) -> Place {
        self.pages[(addr >> 12) as usize & 0xFFF].place
    }

    /// 除錯和比對用：第幾條線、這條線走到第幾個主時脈
    pub fn beam(&self) -> (u16, i32) {
        (self.ppu.line, self.time.clock)
    }

    /// 除錯用：看一眼，不花時間、不影響任何東西。暫存器看不到，回傳 0。
    pub fn peek(&self, addr: u32) -> u8 {
        let offset = addr & 0xFFF;
        match self.place(addr) {
            Place::Rom(at) => self.cart.rom[(at + offset) as usize],
            Place::Wram(at) => self.wram[(at + offset) as usize],
            Place::SaveRam(at) => self.cart.sram[self.cart.sram_index(at + offset)],
            _ => 0,
        }
    }

    // === 傳輸（dma.rs）用的兩側 ===

    /// 記憶體這一側碰不到 $2100–$21FF 和處理器自己的暫存器
    fn reachable(&self, addr: u32) -> bool {
        self.place(addr) != Place::Registers || !matches!(addr as u16, 0x2100..=0x21FF | 0x4000..=0x41FF | 0x4200..=0x421F | 0x4300..=0x437F)
    }

    pub(super) fn read_a(&mut self, addr: u32) -> u8 {
        if self.reachable(addr) { self.read_place(self.place(addr), addr) } else { self.open_bus }
    }

    pub(super) fn write_a(&mut self, addr: u32, value: u8) {
        if self.reachable(addr) { self.write_place(self.place(addr), addr, value) }
    }

    /// 暫存器這一側：$2100–$21FF
    pub(super) fn read_b(&mut self, addr: u8) -> u8 {
        match addr {
            0x37 => {
                if self.regs.wrio & 0x80 != 0 {
                    self.latch_beam();
                }
                self.open_bus
            }
            0x00..=0x3F => self.ppu.read_register(0x2100 | addr as u16, self.open_bus),
            0x40..=0x7F => {
                self.sync_sound();
                self.apu.cpu_read_port(addr & 3)
            }
            0x80 => {
                let at = self.next_wram_addr();
                self.wram[at]
            }
            _ => self.open_bus,
        }
    }

    pub(super) fn write_b(&mut self, addr: u8, value: u8) {
        let at = &mut self.regs.wram_addr;
        match addr {
            0x00..=0x3F => self.ppu.write_register(0x2100 | addr as u16, value),
            0x40..=0x7F => {
                self.sync_sound();
                self.apu.cpu_write_port(addr & 3, value);
            }
            0x80 => {
                let at = self.next_wram_addr();
                self.wram[at] = value;
            }
            0x81 => *at = *at & 0x1_FF00 | value as u32,
            0x82 => *at = *at & 0x1_00FF | (value as u32) << 8,
            0x83 => *at = *at & 0x0_FFFF | (value as u32 & 1) << 16,
            _ => {}
        }
    }

    fn next_wram_addr(&mut self) -> usize {
        let at = self.regs.wram_addr & 0x1_FFFF;
        self.regs.wram_addr = (at + 1) & 0x1_FFFF;
        at as usize
    }

    // === $2000–$5FFF ===

    fn read_register(&mut self, addr: u16) -> u8 {
        let regs = &self.regs;
        match addr {
            0x2100..=0x21FF => self.read_b(addr as u8),
            // 自己讀手把：最低位元是按鈕，$4017 的位元 2–4 永遠是 1，其餘是殘留的值
            0x4016 => self.open_bus & 0xFC | self.ctrl1.read_serial(),
            0x4017 => self.open_bus & 0xE0 | 0x1C | self.ctrl2.read_serial(),
            // 最低 4 位元是處理器的版本
            0x4210 => (std::mem::take(&mut self.time.nmi_flag) as u8) << 7 | self.open_bus & 0x70 | 2,
            0x4211 => {
                self.check_timer();
                (std::mem::take(&mut self.time.irq_line) as u8) << 7 | self.open_bus & 0x7F
            }
            0x4212 => {
                let visible = self.ppu.visible_lines();
                let line = self.ppu.line;
                let vblank = line > visible;
                let hblank = !(4..HBLANK).contains(&self.time.clock);
                let reading_pads = vblank && line <= visible + 3;
                (vblank as u8) << 7 | (hblank as u8) << 6 | self.open_bus & 0x3E | reading_pads as u8
            }
            0x4213 => regs.wrio,
            0x4214 => regs.rddiv as u8,
            0x4215 => (regs.rddiv >> 8) as u8,
            0x4216 => regs.rdmpy as u8,
            0x4217 => (regs.rdmpy >> 8) as u8,
            0x4218 => self.ctrl1.auto_read_result as u8,
            0x4219 => (self.ctrl1.auto_read_result >> 8) as u8,
            0x421A => self.ctrl2.auto_read_result as u8,
            0x421B => (self.ctrl2.auto_read_result >> 8) as u8,
            0x421C..=0x421F => 0,
            0x4300..=0x437F => self.dma.read_register(addr, self.open_bus),
            0x2200..=0x23FF | 0x3000..=0x37FF | 0x4800..=0x4842 => self.read_chip(addr),
            _ => self.open_bus,
        }
    }

    /// 輔助晶片的暫存器
    fn read_chip(&mut self, addr: u16) -> u8 {
        match &mut self.chip {
            Chip::Sa1(sa1) => sa1.chip.read(addr, &Outside::new(&mut self.cart)),
            Chip::Sdd1(chip) if matches!(addr, 0x4800..=0x4807) => Some(chip.read(addr)),
            Chip::Spc7110(chip) => chip.read(addr, &self.cart.rom),
            _ => None,
        }
        .unwrap_or(self.open_bus)
    }

    fn write_chip(&mut self, addr: u16, value: u8) {
        let moved = match &mut self.chip {
            Chip::Sa1(sa1) => {
                sa1.write(addr, value, &mut Outside::new(&mut self.cart));
                match addr {
                    0x2220..=0x2223 => self.lay_out(0..0x1000),
                    // 只換了 $6000–$7FFF
                    0x2224 => self.lay_out((0..0x1000).filter(|page| page & 0x40E == 6)),
                    _ => {}
                }
                None
            }
            Chip::Sdd1(chip) if matches!(addr, 0x4800..=0x4807) => chip.write(addr, value),
            Chip::Spc7110(chip) => chip.write(addr, value, &self.cart.rom),
            _ => None,
        };
        // 一次換 1 MB，就是 16 區
        if let Some(bank) = moved.map(usize::from) {
            self.lay_out(bank << 4..(bank + 16) << 4);
        }
    }

    /// SA-1 和主處理器同時在跑：主處理器每做完一個指令，就讓它跟上
    #[inline(always)]
    pub(super) fn run_chip(&mut self) {
        if let Chip::Sa1(sa1) = &mut self.chip {
            sa1.run(self.time.clock, &mut Outside::new(&mut self.cart));
        }
    }

    /// 傳輸搬的如果是壓縮過的資料，回傳解開之後的全部內容
    pub(super) fn unpack_for_dma(&mut self, channel: usize) -> Option<Vec<u8>> {
        let c = &self.dma.channels[channel];
        let count = if c.count == 0 { 0x1_0000 } else { c.count as usize };
        let from = (c.a_bank as u32) << 16 | c.a_addr as u32;
        let place = self.place(from);
        match &mut self.chip {
            Chip::Sa1(sa1) if matches!(c.a_bank, 0x40..=0x4F) => sa1.chip.convert_for_dma(from, count, &Outside::new(&mut self.cart)),
            Chip::Sdd1(chip) => match (chip.take_channel(channel), place) {
                (true, Place::Rom(at)) => {
                    let mut unpacker = sdd1::Unpacker::new(&self.cart.rom, (at + (from & 0xFFF)) as usize);
                    Some((0..count).map(|_| unpacker.next()).collect())
                }
                _ => None,
            },
            Chip::Spc7110(chip) if place == Place::Unpacked || from & 0x40_FFFF == 0x4800 => Some(chip.take(count, &self.cart.rom)),
            _ => None,
        }
    }

    fn write_register(&mut self, addr: u16, val: u8) {
        let regs = &mut self.regs;
        match addr {
            0x2100..=0x21FF => self.write_b(addr as u8, val),
            // 同時接到兩支手把
            0x4016 => {
                self.ctrl1.write_strobe(val & 1 != 0);
                self.ctrl2.write_strobe(val & 1 != 0);
            }
            0x4200 => self.set_interrupts(val),
            0x4201 => {
                // 光槍的那條線由高變低，也會記下畫面現在畫到哪裡
                if std::mem::replace(&mut regs.wrio, val) & !val & 0x80 != 0 {
                    self.latch_beam();
                }
            }
            0x4202 => regs.wrmpya = val,
            0x4203 => {
                regs.wrmpyb = val;
                regs.rdmpy = regs.wrmpya as u16 * val as u16;
            }
            0x4204 => regs.wrdiv = regs.wrdiv & 0xFF00 | val as u16,
            0x4205 => regs.wrdiv = regs.wrdiv & 0x00FF | (val as u16) << 8,
            0x4206 => {
                regs.wrdivb = val;
                // 除以 0 的時候，商是 $FFFF，餘數是原來的數
                regs.rddiv = regs.wrdiv.checked_div(val as u16).unwrap_or(0xFFFF);
                regs.rdmpy = regs.wrdiv.checked_rem(val as u16).unwrap_or(regs.wrdiv);
            }
            0x4207 => self.set_timer(self.regs.htime & 0x100 | val as u16, self.regs.vtime),
            0x4208 => self.set_timer(self.regs.htime & 0x0FF | (val as u16 & 1) << 8, self.regs.vtime),
            0x4209 => self.set_timer(self.regs.htime, self.regs.vtime & 0x100 | val as u16),
            0x420A => self.set_timer(self.regs.htime, self.regs.vtime & 0x0FF | (val as u16 & 1) << 8),
            0x420B => self.run_dma(val),
            0x420C => self.dma.enable_hdma(val),
            0x420D => {
                let fast = val & 1 != 0;
                if std::mem::replace(&mut regs.fast_rom, fast) != fast {
                    self.set_speeds();
                }
            }
            0x4300..=0x437F => self.dma.write_register(addr, val),
            0x2200..=0x22FF | 0x3000..=0x37FF | 0x4800..=0x4842 => self.write_chip(addr, val),
            _ => {}
        }
    }

    // === 中斷 ===

    fn set_interrupts(&mut self, val: u8) {
        let old = std::mem::replace(&mut self.regs.nmitimen, val);
        let turned_on = val & !old;
        if val & 0x30 == 0 {
            self.time.irq_line = false;
        }
        if (old ^ val) & 0x30 != 0 {
            self.schedule_timer(old & 0x30 == 0 || val & 0x30 == 0);
        }
        // 垂直空白還沒過、$4210 也還沒讀過：現在打開也會馬上發生
        if turned_on & 0x80 != 0 && self.time.nmi_flag && self.ppu.line > self.ppu.visible_lines() {
            self.time.nmi_late = true;
        }
    }

    fn set_timer(&mut self, htime: u16, vtime: u16) {
        let line_changed = std::mem::replace(&mut self.regs.vtime, vtime) != vtime;
        let dot_changed = std::mem::replace(&mut self.regs.htime, htime) != htime;
        if line_changed || dot_changed {
            self.schedule_timer(line_changed);
        }
    }

    fn interlaced(&self) -> bool {
        self.ppu.setini & 1 != 0
    }

    /// 算出下一次計時器中斷。now 是剛打開、或剛換了要等的線：如果就是現在這條線，馬上發生。
    pub(super) fn schedule_timer(&mut self, now: bool) {
        let (by_dot, by_line) = (self.regs.nmitimen & 0x10 != 0, self.regs.nmitimen & 0x20 != 0);
        let (dot, line) = (self.regs.htime as i32, self.regs.vtime);
        let start = if dot == 0 { 10 } else { dot * 4 + 14 };
        // 第 323、327 點各長 2 個主時脈，只有短的那條線沒有
        let stretch = (dot > 322) as i32 * 2 + (dot > 326) as i32 * 2;
        let short = |line: u16, field: bool| line == SHORT_LINE && field && !self.interlaced();
        let field = self.ppu.field;
        self.time.irq_at = if !by_dot && !by_line || by_line && line >= self.time.lines + self.interlaced() as u16 {
            NEVER
        } else if !by_line {
            let missed = self.time.clock > start + stretch - 14;
            let on = self.ppu.line + missed as u16;
            start + if short(on, field) { 0 } else { stretch } + if missed { self.time.line_length } else { 0 }
        } else if !by_dot {
            if now && line == self.ppu.line { self.time.clock + 10 } else { self.clocks_until(line, 10) }
        } else {
            let at = self.clocks_until(line, start + stretch);
            let next_field = line < self.ppu.line || line == self.ppu.line && at > self.time.line_length;
            if short(line, field != next_field) { at - stretch } else { at }
        };
    }

    /// 從這條線的開頭算起，畫面下一次走到 line 的第 at 個主時脈是什麼時候
    fn clocks_until(&self, line: u16, at: i32) -> i32 {
        let now = self.ppu.line;
        let cut = |field: bool| if field && !self.interlaced() { 4 } else { 0 };
        if line > now || line == now && at > self.time.clock {
            let crosses = now <= SHORT_LINE && line > SHORT_LINE;
            return (line - now) as i32 * LINE + at - if crosses { cut(self.ppu.field) } else { 0 };
        }
        let mut clocks = (self.time.lines - now + line) as i32 * LINE + at;
        if now <= SHORT_LINE { clocks -= cut(self.ppu.field); }
        if line > SHORT_LINE { clocks -= cut(!self.ppu.field); }
        clocks
    }

    fn check_timer(&mut self) {
        if self.time.clock >= self.time.irq_at {
            self.schedule_timer(false);
            self.time.irq_line = true;
        }
    }

    pub(super) fn irq_ready(&mut self) -> bool {
        self.check_timer();
        self.time.irq_line || matches!(&self.chip, Chip::Sa1(sa1) if sa1.chip.irq_to_main())
    }

    pub(super) fn nmi_ready(&self) -> bool {
        self.time.nmi_pending && self.time.clock >= self.time.nmi_at
    }

    /// DMA 期間來的 NMI，搬完之後處理器還會先做一兩個指令
    pub(super) fn delay_nmi_after_dma(&mut self) {
        if self.time.nmi_pending {
            self.time.nmi_at = self.time.clock + 24;
        }
    }

    fn latch_beam(&mut self) {
        let mut clock = self.time.clock;
        if self.time.line_length == LINE {
            clock -= (self.time.clock >= 1292) as i32 * 2 + (self.time.clock >= 1310) as i32 * 2;
        }
        self.ppu.latch_beam((clock / 4) as u16);
    }

    // === 時間 ===

    #[inline(always)]
    pub(super) fn tick(&mut self, clocks: i32) {
        self.time.clock += clocks;
        if self.time.clock >= self.time.event_at {
            self.run_events();
        }
    }

    #[inline(never)]
    fn run_events(&mut self) {
        while self.time.clock >= self.time.event_at {
            match self.time.event {
                Event::StartHdma => {
                    self.plan(Event::Draw, 512);
                    if self.ppu.line == 0 {
                        self.start_hdma();
                    }
                }
                Event::Draw => {
                    self.plan(Event::Refresh, self.time.refresh_at);
                    self.ppu.render_line();
                }
                Event::Refresh => {
                    self.plan(Event::Hdma, 1106);
                    self.time.clock += REFRESH;
                }
                Event::Hdma => {
                    self.plan(Event::EndLine, self.time.line_length);
                    if self.dma.hdma_active != 0 && self.ppu.line <= self.ppu.visible_lines() {
                        self.run_hdma();
                    }
                }
                Event::EndLine => {
                    self.end_line();
                    self.plan(Event::StartHdma, 20);
                }
            }
        }
    }

    fn plan(&mut self, event: Event, at: i32) {
        (self.time.event, self.time.event_at) = (event, at);
    }

    fn end_line(&mut self) {
        self.sync_sound();
        self.apu.finish();

        match &mut self.chip {
            Chip::Sa1(sa1) => sa1.chip.clock -= self.time.line_length,
            Chip::Spc7110(chip) => chip.clock.iter_mut().for_each(|clock| clock.tick(self.time.line_length)),
            _ => {}
        }

        let time = &mut self.time;
        time.clock -= time.line_length;
        time.sound_clock -= time.line_length;
        time.nmi_at -= time.line_length;
        if time.irq_at != NEVER {
            time.irq_at -= time.line_length;
        }

        let interlaced = self.interlaced();
        let mut line = self.ppu.line + 1;
        if line >= self.time.lines {
            line = 0;
            // 交錯顯示的兩場輪流是 263、262 條線
            self.time.lines = LINES + (interlaced && self.ppu.field) as u16;
            self.ppu.field = !self.ppu.field;
            self.time.nmi_flag = false;
            // 遊戲在中途改了畫面高度，有可能整格都沒進垂直空白：這樣也算一格
            if !self.blanked {
                self.frame_done = true;
                self.ppu.finish_picture();
            }
            self.blanked = false;
        }
        let short = line == SHORT_LINE && self.ppu.field && !interlaced;
        self.time.line_length = if short { LINE - 4 } else { LINE };
        if !short {
            self.time.refresh_at = 534 + 538 - self.time.refresh_at;
        }

        self.ppu.start_line(line);
        let visible = self.ppu.visible_lines();
        if line == visible + 1 {
            self.enter_vblank();
        }
        if line == visible + 3 && self.regs.nmitimen & 1 != 0 {
            self.ctrl1.auto_read();
            self.ctrl2.auto_read();
        }
    }

    fn enter_vblank(&mut self) {
        (self.frame_done, self.blanked) = (true, true);
        self.ppu.finish_picture();
        self.dma.hdma_active = 0;
        if !self.ppu.force_blank {
            self.ppu.reload_oam_addr();
        }
        self.time.nmi_flag = true;
        if self.regs.nmitimen & 0x80 != 0 {
            (self.time.nmi_pending, self.time.nmi_at) = (true, 12);
        }
    }

    /// 告訴聲音那邊現在幾點
    fn sync_sound(&mut self) {
        self.apu.advance((self.time.clock - self.time.sound_clock) as u32);
        self.time.sound_clock = self.time.clock;
    }
}

impl Bus for Board {
    #[inline]
    fn read(&mut self, addr: u32) -> u8 {
        let page = self.pages[(addr >> 12) as usize & 0xFFF];
        let value = match page.place {
            Place::Rom(at) => self.cart.rom[(at + (addr & 0xFFF)) as usize],
            Place::Wram(at) => self.wram[(at + (addr & 0xFFF)) as usize & 0x1_FFFF],
            _ => self.read_other(page.place, addr),
        };
        self.open_bus = value;
        self.tick(page.clocks as i32);
        value
    }

    #[inline]
    fn write(&mut self, addr: u32, value: u8) {
        let page = self.pages[(addr >> 12) as usize & 0xFFF];
        self.open_bus = value;
        match page.place {
            Place::Wram(at) => self.wram[(at + (addr & 0xFFF)) as usize & 0x1_FFFF] = value,
            _ => self.write_other(page.place, addr, value),
        }
        self.tick(page.clocks as i32);
    }

    #[inline]
    fn idle(&mut self) {
        self.tick(FAST as i32);
    }

    /// SA-1 可以叫主處理器的中斷改跳去別的地方；要花的時間一樣
    fn vector(&mut self, at: u32) -> u16 {
        let usual = u16::from_le_bytes([self.read(at), self.read(at + 1)]);
        let Chip::Sa1(sa1) = &self.chip else { return usual };
        let to = sa1.chip.main_vector(at as u16).unwrap_or(usual);
        self.open_bus = (to >> 8) as u8;
        to
    }
}

impl Board {
    #[inline(never)]
    fn read_other(&mut self, place: Place, addr: u32) -> u8 {
        let value = self.read_place(place, addr);
        self.wait_for_pads(place, addr);
        value
    }

    #[inline(never)]
    fn write_other(&mut self, place: Place, addr: u32, value: u8) {
        self.write_place(place, addr, value);
        self.wait_for_pads(place, addr);
    }

    /// 手把的 $4000–$41FF 特別慢，一次要 12 下
    fn wait_for_pads(&mut self, place: Place, addr: u32) {
        if place == Place::Registers && addr & 0xFE00 == 0x4000 {
            self.tick(FAST as i32);
        }
    }
}
