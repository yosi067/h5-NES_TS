// ============================================================
// FC 卡帶：遊戲檔的標頭、程式、圖案，和卡帶上的記憶體
// ============================================================
// 檔案開頭 16 個位元組是標頭，後面依序是 512 位元組的訓練程式（多半沒有）、程式、圖案。
// 圖案有幾塊寫 0，表示卡帶放的是 RAM，由程式自己畫圖案進去。
//
// 資料出處：https://www.nesdev.org/wiki/INES 、NES_2.0
// ============================================================

use super::boards::{crc32, identify, soldered, Wiring};
use super::mappers::{Mapper, MirrorMode, SCREEN};
use super::state::saved;
use std::ops::Range;

/// 標頭，照檔案寫的（查到寫錯也不改：以前的存檔拿它來核對）。
#[derive(Clone)]
pub struct CartridgeHeader {
    /// 程式有幾塊 16KB
    pub prg_rom_banks: u8,
    /// 圖案有幾塊 8KB，0 表示用 RAM
    pub chr_rom_banks: u8,
    pub mapper_id: u8,
    pub has_battery: bool,
    pub has_trainer: bool,
}

#[derive(Clone)]
pub struct Cartridge {
    pub header: CartridgeHeader,
    pub prg_rom: Vec<u8>,
    /// 圖案 ROM；用 RAM 的卡帶這裡是空白，內容在畫面晶片那邊
    pub chr_data: Vec<u8>,
    /// $6000-$7FFF 的 8KB，有電池的話關機也留著
    pub prg_ram: Vec<u8>,
    pub chr_ram: bool,
    pub mapper: Mapper,
    pub(crate) wiring: Wiring,
    /// 背景畫面現在的排法
    pub(crate) mirror: MirrorMode,
    pub loaded: bool,
    /// 查表後真正的晶片編號，和有沒有電池
    board: u8,
    battery: bool,
    /// 寫過 $6000-$7FFF 沒有。沒有電池又從來沒寫過的，多半是卡帶上根本沒放這塊記憶體
    pub(crate) ram_used: bool,
    /// 卡帶上焊好的背景排法，晶片還沒改之前用這個
    soldered: MirrorMode,

    prg_overlay_values: Vec<u8>,
    prg_overlay_mask: Vec<bool>,
    /// 處理器看到的程式（已換上修改層），和 $8000 起四個 8KB 各從哪裡開始
    view: Vec<u8>,
    windows: [usize; 4],
}

saved!(CartridgeState from Cartridge {
    mapper: Mapper, wiring: Wiring, mirror: MirrorMode, prg_ram: Vec<u8>, ram_used: bool,
});

impl Cartridge {
    pub fn new() -> Self {
        Cartridge {
            header: CartridgeHeader {
                prg_rom_banks: 0, chr_rom_banks: 0, mapper_id: 0, has_battery: false, has_trainer: false,
            },
            prg_rom: Vec::new(),
            chr_data: Vec::new(),
            prg_ram: vec![0; 0x2000],
            chr_ram: false,
            mapper: Mapper::new(0, 1, 1).unwrap(),
            wiring: Wiring::Plain,
            mirror: MirrorMode::Horizontal,
            loaded: false,
            board: 0,
            battery: false,
            ram_used: false,
            soldered: MirrorMode::Horizontal,
            prg_overlay_values: Vec::new(),
            prg_overlay_mask: Vec::new(),
            view: vec![0; 0x2000],
            windows: [0; 4],
        }
    }

    /// 讀進遊戲檔。看不懂、或晶片還沒做出來的，回傳 `false`。
    pub fn load_rom(&mut self, data: &[u8]) -> bool {
        if data.len() < 16 || data[..4] != *b"NES\x1A" { return false; }
        let (prg, chr, flags) = (data[4], data[5], data[6]);
        // 新格式的標頭：沒有用到新欄位的，讀法和舊的一樣
        if data[7] & 0x0C == 0x08 && (data[8] != 0 || data[9] != 0) { return false; }

        let from = 16 + if flags & 4 != 0 { 512 } else { 0 };
        let (program, pattern) = (prg as usize * 0x4000, chr as usize * 0x2000);
        if prg == 0 || data.len() < from + program { return false; }
        // 有的檔案圖案不完整，缺的當成 0；多出來的不看
        let end = data.len().min(from + program + pattern);
        let id = data[7] & 0xF0 | flags >> 4;
        let crc = crc32(&data[from..end]);
        let board = identify(crc, id, flags & 2 != 0);
        let Some(mapper) = Mapper::new(board.mapper, prg, chr) else { return false };

        self.soldered = soldered(crc, if flags & 8 != 0 { MirrorMode::FourScreen }
            else if flags & 1 != 0 { MirrorMode::Vertical }
            else { MirrorMode::Horizontal });
        self.header = CartridgeHeader {
            prg_rom_banks: prg,
            chr_rom_banks: chr,
            mapper_id: id,
            has_battery: flags & 2 != 0,
            has_trainer: flags & 4 != 0,
        };
        self.board = board.mapper;
        self.battery = board.battery;
        self.ram_used = board.battery || board.mapper == 73;
        self.wiring = Wiring::new(board);
        self.mirror = self.soldered;
        self.mapper = mapper;

        self.prg_rom = data[from..from + program].to_vec();
        self.prg_overlay_values = vec![0; program];
        self.prg_overlay_mask = vec![false; program];
        self.refresh_view();
        self.chr_ram = chr == 0;
        self.chr_data = data[from + program..end].to_vec();
        // 253 在 ROM 後面多 8KB 的 RAM；全用 RAM 的卡帶也是 8KB
        self.chr_data.resize(pattern + if chr == 0 || board.mapper == 253 { 0x2000 } else { 0 }, 0);
        self.prg_ram = vec![0; 0x2000];
        self.loaded = true;
        true
    }

    /// 重新開機：晶片回到一開始的樣子，$6000 的記憶體留著。
    pub fn reset(&mut self) {
        if !self.loaded { return; }
        self.mapper = Mapper::new(self.board, self.header.prg_rom_banks, self.header.chr_rom_banks).unwrap();
        self.mirror = self.soldered;
        match &mut self.wiring {
            Wiring::Latch(bit) => *bit = false,
            Wiring::Eeprom(eeprom) => *eeprom = Default::default(),
            _ => {}
        }
        self.update_windows();
    }

    /// 關機後還在的記憶體，沒有電池的卡帶是 `None`。
    pub fn battery(&self) -> Option<&[u8]> { self.battery.then_some(&self.prg_ram) }

    pub fn load_battery(&mut self, data: &[u8]) -> bool {
        if !self.battery || data.len() != self.prg_ram.len() { return false; }
        self.prg_ram.copy_from_slice(data);
        true
    }

    // ============================================================
    // 處理器看到的
    // ============================================================

    /// 處理器讀 $8000 以上。
    #[inline(always)]
    pub fn program(&self, address: u16) -> u8 {
        self.view[self.windows[(address >> 13 & 3) as usize] + (address & 0x1FFF) as usize]
    }

    /// `address` 現在放的是程式的第幾個位元組。
    pub fn program_offset(&self, address: u16) -> u32 {
        (self.windows[(address >> 13 & 3) as usize] + (address & 0x1FFF) as usize) as u32
    }

    /// 處理器讀 $6000-$7FFF；`open` 是匯流排上剩下的值，沒有接東西就讀到它。
    pub fn read_low(&self, address: u16, open: u8) -> u8 {
        match &self.wiring {
            Wiring::Latch(bit) if address < 0x7000 => open & 0xFE | *bit as u8,
            Wiring::Latch(_) => open,
            Wiring::Eeprom(eeprom) => open & 0xEF | (eeprom.output() as u8) << 4,
            _ if self.ram_used && self.ram_on(address, false) => self.prg_ram[address as usize & 0x1FFF],
            _ => open,
        }
    }

    pub fn write_low(&mut self, address: u16, data: u8) {
        match &mut self.wiring {
            Wiring::Latch(bit) => if address < 0x7000 { *bit = data & 1 != 0; },
            Wiring::Eeprom(_) => {}
            _ => if self.ram_on(address, true) {
                self.prg_ram[address as usize & 0x1FFF] = data;
                self.ram_used = true;
            },
        }
    }

    fn ram_on(&self, address: u16, write: bool) -> bool {
        matches!(self.wiring, Wiring::AlwaysOn) || self.mapper.ram(address, write)
    }

    /// 處理器寫晶片的暫存器。
    pub fn write_chip(&mut self, mut address: u16, mut data: u8) {
        match &mut self.wiring {
            // 這幾種卡帶的程式晶片同時也在輸出，兩個值碰在一起，都是 1 才算 1
            Wiring::ProgramPicksPattern if address >= 0x8000 => (address, data) = (0x4100, (data & self.program(address)) >> 7),
            Wiring::Namco118 if address >= 0xA000 => return,
            Wiring::Namco118 if address & 1 == 0 => data &= 7,
            Wiring::Latch(_) if address >> 12 == 9 => (address, data) = (0x9000, data & 1),
            Wiring::Eeprom(eeprom) if address & 0x800F == 0x800D => {
                eeprom.drive(data & 0x20 != 0, data & 0x40 != 0, &mut self.prg_ram);
                return;
            }
            // 這顆晶片在 $6000 沒有暫存器，那裡是 EEPROM
            Wiring::Eeprom(_) if address < 0x8000 => return,
            _ if matches!(self.mapper, Mapper::Discrete(_)) => data &= self.program(address),
            _ => {}
        }
        self.set_register(address, data);
    }

    /// 直接設定晶片，不管外面怎麼接線。
    pub(super) fn set_register(&mut self, address: u16, data: u8) {
        let fixed = self.soldered == MirrorMode::FourScreen || matches!(self.wiring, Wiring::ProgramPicksPattern);
        if let Some(mode) = self.mapper.write(address, data).filter(|_| !fixed) { self.mirror = mode; }
    }

    /// 晶片換過東西後，重新算處理器看到的四個 8KB 各從哪裡開始。
    pub(crate) fn update_windows(&mut self) {
        let blocks = self.view.len() / 0x2000;
        self.windows = self.mapper.program_banks().map(|bank| bank as usize % blocks * 0x2000);
        if let Wiring::ScreensFromPatterns = self.wiring {
            // 四個背景畫面各用哪一頁，看圖案編號的最高位
            let banks = self.mapper.pattern_banks();
            self.mirror = MirrorMode::Pages((0..4).fold(0, |pages, slot| pages | ((banks[slot] >> 7 & 1) as u8) << slot));
        }
    }

    // ============================================================
    // 畫面晶片看到的
    // ============================================================

    /// 圖案八格、背景畫面四格各放第幾塊（加了 `SCREEN` 的是主機自己的背景記憶體），
    /// 以及哪幾格圖案可以寫。
    pub(crate) fn picture_banks(&self) -> ([u32; 12], u8) {
        let mut banks = [0; 12];
        banks[..8].copy_from_slice(&self.mapper.pattern_banks());
        banks[8..].copy_from_slice(&self.mapper.screen_banks().unwrap_or_else(|| match self.mirror {
            MirrorMode::Horizontal => [0, 0, 1, 1],
            MirrorMode::Vertical => [0, 1, 0, 1],
            MirrorMode::SingleScreenLow => [0; 4],
            MirrorMode::SingleScreenHigh => [1; 4],
            MirrorMode::FourScreen => [0, 1, 2, 3],
            MirrorMode::Pages(pages) => [0, 1, 2, 3].map(|slot| pages as u32 >> slot & 1),
        }.map(|page| page | SCREEN)));
        (banks, if self.chr_ram { 0xFF } else { self.mapper.writable_patterns() })
    }

    // ============================================================
    // 修改層（翻譯）
    // ============================================================

    fn refresh_view(&mut self) {
        self.view.clear();
        self.view.extend_from_slice(&self.prg_rom);
        // 235 有空的插座，讀到的是匯流排上剩下的值，通常就是位址的高位元組
        if self.board == 235 { self.view.extend((0x8000..=0xFFFFu16).map(|address| (address >> 8) as u8)); }
        for (index, &on) in self.prg_overlay_mask.iter().enumerate() {
            if on { self.view[index] = self.prg_overlay_values[index]; }
        }
    }

    pub fn install_prg_overlays(&mut self, overlays: &[(usize, u8)]) {
        self.prg_overlay_mask.fill(false);
        for &(offset, value) in overlays {
            if offset < self.prg_overlay_values.len() {
                self.prg_overlay_values[offset] = value;
                self.prg_overlay_mask[offset] = true;
            }
        }
        self.refresh_view();
    }

    pub fn clear_prg_overlays(&mut self) { self.install_prg_overlays(&[]); }

    /// 存檔裡的卡帶和現在插著的是同一種嗎。
    pub(super) fn accepts(&self, state: &CartridgeState) -> bool {
        state.mapper.same_kind(&self.mapper) && state.prg_ram.len() == self.prg_ram.len()
            && std::mem::discriminant(&state.wiring) == std::mem::discriminant(&self.wiring)
    }

    /// 圖案裡可以寫、要跟著存檔走的是哪一段。
    pub(super) fn writable_patterns(&self) -> Range<usize> {
        let end = self.chr_data.len();
        if self.chr_ram { 0..end } else if self.board == 253 { end - 0x2000..end } else { 0..0 }
    }
}
