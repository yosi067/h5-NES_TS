// ============================================================
// Game Boy 卡帶：換頁晶片（MBC）與卡帶裡的時鐘
// ============================================================
// 支援：沒有 MBC、MBC1（含多合一）、MBC2、MBC3（含時鐘、MBC30）、MBC5、HuC1、MMM01。
// 其他晶片在載入時就拒絕，免得遊戲跑到一半才壞掉。
// ============================================================

use std::rc::Rc;

/// 一秒有幾個 T-cycle
pub(super) const SECOND: u64 = 4_194_304;
const LOGO: std::ops::Range<usize> = 0x104..0x134;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mapper {
    None,
    Mbc1,
    /// 多合一卡：晶片一樣，但接線只用到低 4 位元的頁碼
    Mbc1Multi,
    Mbc2,
    Mbc3,
    Mbc5,
    HuC1,
    Mmm01,
}

/// MBC3 的時鐘。照遊戲裡的時間走，所以連線、倒帶、讀檔都對得起來。
#[derive(Clone, Default)]
pub(super) struct Clock {
    /// 秒、分、時、日（低 8 位）、日（高位）＋停止＋溢位
    pub live: [u8; 5],
    pub latched: [u8; 5],
    /// 這一秒已經過了幾個 T
    pub fraction: u64,
    /// 算到哪個時間
    pub synced: u64,
}

impl Clock {
    pub const MASK: [u8; 5] = [0x3F, 0x3F, 0x1F, 0xFF, 0xC1];
    const HALT: u8 = 0x40;
    const CARRY: u8 = 0x80;

    pub fn run(&mut self, now: u64) {
        let passed = now - self.synced;
        self.synced = now;
        if self.live[4] & Self::HALT != 0 {
            return;
        }
        self.fraction += passed;
        while self.fraction >= SECOND {
            self.fraction -= SECOND;
            self.tick();
        }
    }

    /// 只在「剛好等於上限」時進位；遊戲寫了超出範圍的值，會一路數到位元用完才歸零。
    fn tick(&mut self) {
        for (i, limit) in [60, 60, 24].into_iter().enumerate() {
            self.live[i] = (self.live[i] + 1) & Self::MASK[i];
            if self.live[i] != limit {
                return;
            }
            self.live[i] = 0;
        }
        let day = (self.live[3] as u16 | (self.live[4] as u16 & 1) << 8) + 1;
        self.live[3] = day as u8;
        self.live[4] = self.live[4] & !1 | (day >> 8) as u8 & 1;
        if day == 0x200 {
            self.live[4] |= Self::CARRY;
        }
    }
}

/// MMM01 的登錄值。選好遊戲、鎖住之後，選單設定的那幾位就不能再改。
#[derive(Clone, Copy, Default)]
pub(super) struct Mmm01 {
    pub locked: bool,
    pub multiplex: bool,
    pub mode_fixed: bool,
    pub rom_mid: u8,
    pub rom_high: u8,
    pub ram_high: u8,
    pub rom_mask: u8,
    pub ram_mask: u8,
}

#[derive(Clone)]
pub struct Cartridge {
    /// 補成 2 的次方大小，頁碼直接遮罩就不會超出範圍
    rom: Rc<[u8]>,
    pub ram: Vec<u8>,
    pub has_battery: bool,
    mapper: Mapper,
    /// MBC30：ROM 8 位元頁碼、RAM 8 頁
    wide: bool,
    rumble: bool,
    pub(super) ram_enabled: bool,
    pub(super) rom_bank: u16,
    pub(super) ram_bank: u8,
    pub(super) banking_mode: u8,
    pub(super) mmm01: Mmm01,
    pub(super) clock: Option<Clock>,
    /// $0000、$4000 兩個視窗在 ROM 裡的起點
    windows: [usize; 2],
    ram_base: usize,
}

impl Cartridge {
    pub fn new() -> Self {
        Cartridge {
            rom: vec![0xFF; 0x8000].into(),
            ram: Vec::new(),
            has_battery: false,
            mapper: Mapper::None,
            wide: false,
            rumble: false,
            ram_enabled: false,
            rom_bank: 1,
            ram_bank: 0,
            banking_mode: 0,
            mmm01: Mmm01::default(),
            clock: None,
            windows: [0, 0x4000],
            ram_base: 0,
        }
    }

    pub fn load(&mut self, data: &[u8]) -> bool {
        if data.len() < 0x150 {
            return false;
        }
        // MMM01 的開機選單在最後 32 KB，那裡也有一份標頭
        let menu = (data.len() > 0x8000).then(|| data.len() - 0x8000);
        let menu = menu.filter(|&m| data[m..][LOGO] == data[LOGO] && matches!(data[m + 0x147], 0x0B..=0x0D | 0x11));
        let mut kind = data[0x147];
        if let Some(m) = menu {
            kind = if data[m + 0x147] == 0x11 { 0x0B } else { data[m + 0x147] };
        } else if kind == 0 && data.len() > 0x8000 {
            // 標頭說沒有 MBC，檔案卻放不進 32 KB：當成 MBC3
            kind = 0x11;
        }
        let mapper = match kind {
            0x00 | 0x08 | 0x09 => Mapper::None,
            0x01..=0x03 => {
                if data.len() >= 0x44000 && data[0x40000..][LOGO] == data[LOGO] { Mapper::Mbc1Multi } else { Mapper::Mbc1 }
            }
            0x05 | 0x06 => Mapper::Mbc2,
            0x0B..=0x0D => Mapper::Mmm01,
            0x0F..=0x13 => Mapper::Mbc3,
            0x19..=0x1E => Mapper::Mbc5,
            0xFF => Mapper::HuC1,
            _ => return false,
        };

        let mut rom = data.to_vec();
        rom.resize(data.len().next_power_of_two().max(0x8000), 0xFF);
        let ram_size = match (mapper, data[menu.unwrap_or(0) + 0x149]) {
            (Mapper::Mbc2, _) => 512,
            (_, 1) => 0x800,
            (_, 2) => 0x2000,
            (_, 3) => 0x8000,
            (_, 4) => 0x20000,
            (_, 5) => 0x10000,
            _ => 0,
        };
        *self = Cartridge {
            rom: rom.into(),
            ram: vec![0; ram_size],
            has_battery: matches!(kind, 0x03 | 0x06 | 0x09 | 0x0D | 0x0F | 0x10 | 0x13 | 0x1B | 0x1E | 0xFF),
            mapper,
            wide: mapper == Mapper::Mbc3 && (data.len() > 0x20_0000 || ram_size > 0x8000),
            rumble: matches!(kind, 0x1C..=0x1E),
            clock: matches!(kind, 0x0F | 0x10).then(Clock::default),
            ..Self::new()
        };
        self.remap();
        true
    }

    /// 重新開機：換頁回到初始值，RAM 和時鐘靠電池留著
    pub fn reset(&mut self, now: u64) {
        self.ram_enabled = false;
        self.rom_bank = 1;
        self.ram_bank = 0;
        self.banking_mode = 0;
        self.mmm01 = Mmm01::default();
        if let Some(clock) = &mut self.clock {
            clock.synced = now;
        }
        self.remap();
    }

    /// 主機的時脈停住（STOP）時，時鐘靠自己的石英繼續走
    pub(super) fn pass_time(&mut self, cycles: u64) {
        if let Some(clock) = &mut self.clock {
            let synced = clock.synced;
            clock.run(synced + cycles);
            clock.synced = synced;
        }
    }

    #[inline(always)]
    pub fn rom(&self, a: u16) -> u8 {
        self.rom[self.windows[(a >> 14) as usize & 1] + (a & 0x3FFF) as usize]
    }

    /// None：沒有東西回應，匯流排上留著前一個值
    pub fn read_ram(&self, a: u16) -> Option<u8> {
        let enabled = self.ram_enabled || matches!(self.mapper, Mapper::None | Mapper::HuC1);
        if !enabled {
            return None;
        }
        match self.mapper {
            // 紅外線模式：沒有對方，一直是「沒看到光」
            Mapper::HuC1 if self.banking_mode != 0 => return Some(0xC0),
            Mapper::Mbc3 if self.ram_bank & 8 != 0 && self.clock.is_some() => {
                let register = (self.ram_bank & 7) as usize;
                return self.clock.as_ref().and_then(|c| Some(c.latched.get(register)? & Clock::MASK[register]));
            }
            _ => {}
        }
        if self.ram.is_empty() {
            return None;
        }
        if self.missing_ram_page() {
            return Some(0xFF);
        }
        let v = self.ram[self.ram_index(a)];
        Some(if self.mapper == Mapper::Mbc2 { v | 0xF0 } else { v })
    }

    pub fn write_ram(&mut self, a: u16, v: u8, now: u64) {
        if !(self.ram_enabled || matches!(self.mapper, Mapper::None | Mapper::HuC1)) || self.mapper == Mapper::HuC1 && self.banking_mode != 0 {
            return;
        }
        if self.mapper == Mapper::Mbc3 && self.ram_bank & 8 != 0 {
            if let Some(clock) = &mut self.clock {
                clock.run(now);
                let register = (self.ram_bank & 7) as usize;
                if register == 0 {
                    clock.fraction = 0;
                }
                if let Some(r) = clock.live.get_mut(register) {
                    *r = v & Clock::MASK[register];
                }
                return;
            }
        }
        if self.ram.is_empty() || self.missing_ram_page() {
            return;
        }
        let i = self.ram_index(a);
        self.ram[i] = if self.mapper == Mapper::Mbc2 { v & 0x0F } else { v };
    }

    /// 有時鐘的 MBC3 只接 4 頁 RAM，選到後面是空的
    fn missing_ram_page(&self) -> bool {
        self.mapper == Mapper::Mbc3 && !self.wide && self.clock.is_some() && self.ram_bank & 7 > 3
    }

    fn ram_index(&self, a: u16) -> usize {
        // 不到 8 KB 的 RAM 在視窗裡重複出現；大小一定是 2 的次方
        (self.ram_base + (a & 0x1FFF) as usize) & (self.ram.len() - 1)
    }

    /// 寫 $0000–$7FFF：換頁
    pub fn write_rom(&mut self, a: u16, v: u8, now: u64) {
        let area = a >> 13;
        match self.mapper {
            Mapper::None => return,
            Mapper::Mbc1 | Mapper::Mbc1Multi => match area {
                0 => self.ram_enabled = v & 0x0F == 0x0A,
                1 => self.rom_bank = (v & 0x1F).max(1) as u16,
                2 => self.ram_bank = v & 3,
                _ => self.banking_mode = v & 1,
            },
            Mapper::Mbc2 => match (area, a & 0x100) {
                (0 | 1, 0) => self.ram_enabled = v & 0x0F == 0x0A,
                (0 | 1, _) => self.rom_bank = (v & 0x0F).max(1) as u16,
                _ => return,
            },
            Mapper::Mbc3 => match area {
                0 => self.ram_enabled = v & 0x0F == 0x0A,
                1 => self.rom_bank = (if self.wide { v } else { v & 0x7F }).max(1) as u16,
                2 => self.ram_bank = v & 0x0F,
                _ => {
                    if let Some(clock) = &mut self.clock {
                        clock.run(now);
                        clock.latched = clock.live;
                    }
                    return;
                }
            },
            Mapper::Mbc5 => match a >> 12 {
                // MBC5 八個位元都要對
                0 | 1 => self.ram_enabled = v == 0x0A,
                2 => self.rom_bank = self.rom_bank & 0x100 | v as u16,
                3 => self.rom_bank = self.rom_bank & 0xFF | (v as u16 & 1) << 8,
                // 有震動馬達的卡，第 3 位接馬達
                4 | 5 => self.ram_bank = v & if self.rumble { 7 } else { 15 },
                _ => return,
            },
            Mapper::HuC1 => match area {
                0 => self.banking_mode = (v & 0x0F == 0x0E) as u8,
                1 => self.rom_bank = v as u16 & 0x3F,
                2 => self.ram_bank = v & 3,
                _ => return,
            },
            Mapper::Mmm01 => self.write_mmm01(area, v),
        }
        self.remap();
    }

    /// 遮罩裡是 1 的位元用來選遊戲，不管鎖住了沒都寫不進去
    fn write_mmm01(&mut self, area: u16, v: u8) {
        let m = &mut self.mmm01;
        match area {
            0 => {
                self.ram_enabled = v & 0x0F == 0x0A;
                if !m.locked {
                    m.ram_mask = v >> 4 & 3;
                    m.locked = v & 0x40 != 0;
                }
            }
            1 => {
                let mask = m.rom_mask << 1;
                self.rom_bank = (self.rom_bank as u8 & mask | v & !mask & 0x1F) as u16;
                if !m.locked {
                    m.rom_mid = v >> 5 & 3;
                }
            }
            2 => {
                self.ram_bank = self.ram_bank & m.ram_mask | v & !m.ram_mask & 3;
                if !m.locked {
                    m.ram_high = v >> 2 & 3;
                    m.rom_high = v >> 4 & 3;
                    m.mode_fixed = v & 0x40 != 0;
                }
            }
            _ => {
                if !m.mode_fixed {
                    self.banking_mode = v & 1;
                }
                if !m.locked {
                    m.rom_mask = v >> 2 & 0x0F;
                    m.multiplex = v & 0x40 != 0;
                }
            }
        }
    }

    /// 登錄值 → 兩個 ROM 視窗、RAM 視窗的位置
    pub(super) fn remap(&mut self) {
        let (bank, page, upper) = (self.rom_bank as usize, self.ram_bank as usize, self.banking_mode != 0);
        let (low, high, ram) = match self.mapper {
            Mapper::None => (0, 1, 0),
            Mapper::Mbc1 => (if upper { page << 5 } else { 0 }, bank | page << 5, if upper { page } else { 0 }),
            Mapper::Mbc1Multi => (if upper { page << 4 } else { 0 }, bank & 0x0F | page << 4, if upper { page } else { 0 }),
            Mapper::Mbc2 => (0, bank, 0),
            Mapper::Mbc3 => (0, bank, page & if self.wide { 7 } else { 3 }),
            Mapper::Mbc5 | Mapper::HuC1 => (0, bank, page),
            // 開機時看到的是最後 32 KB 的選單
            Mapper::Mmm01 if !self.mmm01.locked => (usize::MAX - 1, usize::MAX, 0),
            Mapper::Mmm01 => {
                let m = &self.mmm01;
                let mask = (m.rom_mask as usize) << 1;
                // 模式 0 只看遮罩鎖住的位元，等於鎖在這個遊戲的第 0 頁
                let first = if upper { page } else { page & m.ram_mask as usize };
                let mid = m.rom_mid as usize;
                // multiplex：ROM 的中間兩位和 RAM 頁碼對調，遊戲就能用到 2 MB
                let (low, high, ram) = if m.multiplex { (first, page, mid) } else { (mid, mid, first) };
                let bank = if bank & !mask == 0 { bank | 1 } else { bank };
                let top = (m.rom_high as usize) << 7;
                (bank & mask | low << 5 | top, bank | high << 5 | top, ram | (m.ram_high as usize) << 2)
            }
        };
        let banks = self.rom.len() / 0x4000 - 1;
        self.windows = [(low & banks) * 0x4000, (high & banks) * 0x4000];
        self.ram_base = ram * 0x2000;
    }

    pub(super) fn is_mbc3(&self) -> bool {
        self.mapper == Mapper::Mbc3
    }
}
