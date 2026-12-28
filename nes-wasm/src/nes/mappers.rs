// ============================================================
// FC 卡帶晶片（mapper）：哪一塊程式、哪一塊圖案放在哪裡
// ============================================================
// 處理器一次只看得到 32KB 的程式，畫面晶片一次只看得到 8KB 的圖案。大一點的遊戲靠卡帶上的
// 晶片隨時換一塊進來，有的還會數掃描線、多幾個聲道。
//
// 每種晶片只要回答兩件事：$8000 起四個 8KB 各放程式的第幾塊、$0000 起八個 1KB 各放圖案的第幾塊。
// 超過卡帶大小的編號會自己繞回來，所以不必檢查範圍。
//
// 存檔裡直接寫這些結構：已經有的欄位不能改順序，新的晶片只能加在 `Mapper` 的最後面。
//
// 資料出處：https://www.nesdev.org/wiki/Mapper
// ============================================================

use super::boards::{Discrete, J87, Multi235, N163, Sfc02, Vrc2a, Vrc3, Vrc6};
use super::sound::Sound;
use serde::{Deserialize, Serialize};
use std::array::from_fn;

/// 背景畫面的排法：四個畫面各用哪一頁。
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub enum MirrorMode {
    Horizontal,       // 上下兩頁
    #[default]
    Vertical,         // 左右兩頁
    SingleScreenLow,  // 都用第 0 頁
    SingleScreenHigh, // 都用第 1 頁
    FourScreen,       // 四頁都不一樣（卡帶自己多帶了記憶體）
    // 存檔裡記的是第幾個，新的只能加在最後面。
    Pages(u8),        // 四個畫面各自選第幾頁：位元 0-3 依序是 $2000、$2400、$2800、$2C00
}

/// 卡帶靠什麼數時間：畫面讀圖案的節奏（MMC3），或處理器的週期。
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Timer { None, A12, Cycles }

/// `cycles_until_irq`：不會通知。
pub const NO_IRQ: u64 = u64::MAX / 2;

/// 加在圖案編號上：這一格放的不是卡帶的圖案，是主機自己的背景畫面記憶體。
pub const SCREEN: u32 = 1 << 20;

pub trait Chip {
    /// $8000 起四個 8KB 各放程式的第幾塊。
    fn program_banks(&self) -> [u32; 4];

    /// $0000 起八個 1KB 各放圖案的第幾塊。
    fn pattern_banks(&self) -> [u32; 8] { from_fn(|slot| slot as u32) }

    /// 處理器寫入（位址一定不小於 `registers_from`）。要換背景畫面的排法時回傳新的。
    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode>;

    /// 寫到這個位址以上才會碰到晶片。
    fn registers_from(&self) -> u16 { 0x8000 }

    /// 讀 $4020-$5FFF 裡晶片自己的暫存器。
    fn read(&mut self, _addr: u16) -> Option<u8> { None }

    /// $6000-$7FFF 的記憶體現在能不能讀（`write` 是 true 時問能不能寫）。
    fn ram(&self, _addr: u16, _write: bool) -> bool { true }

    /// 圖案是 ROM 的卡帶裡，哪幾格其實是 RAM、可以寫。
    fn writable_patterns(&self) -> u8 { 0 }

    /// 四個背景畫面各放圖案的第幾塊；多數卡帶照 `MirrorMode` 用主機自己的記憶體。
    fn screen_banks(&self) -> Option<[u32; 4]> { None }

    /// 這張卡帶靠什麼數時間來通知處理器。
    fn timer(&self) -> Timer { Timer::None }

    /// 通知線現在拉著嗎。
    fn irq_line(&self) -> bool { false }

    /// 圖案位址線 A12 升起一次（低了夠久之後）。
    fn a12_rise(&mut self) {}

    /// 再升起幾次會通知處理器；0 表示照現在的設定不會。
    fn rises_until_irq(&self) -> u32 { 0 }

    /// 過了 `cycles` 個 CPU 週期。
    fn run_cycles(&mut self, _cycles: u64) {}

    /// 第幾個週期會通知處理器（1 是下一個）。
    fn cycles_until_irq(&self) -> u64 { NO_IRQ }

    /// 卡帶自己的聲道，算到 `cycle` 之前。
    fn run_sound(&mut self, _cycle: u64, _sound: &mut Sound) {}

    /// 讀檔之後：聲道從 `cycle` 接下去（存檔壞掉的話，時間可能差很遠），回傳現在的高度。
    fn resume(&mut self, _cycle: u64) -> i32 { 0 }
}

macro_rules! mappers {
    ($($name:ident),*) => {
        /// 現在插著的卡帶用的是哪一種晶片。
        #[derive(Clone, Serialize, Deserialize)]
        pub enum Mapper { $($name($name)),* }

        impl std::ops::Deref for Mapper {
            type Target = dyn Chip;
            fn deref(&self) -> &Self::Target { match self { $(Mapper::$name(chip) => chip),* } }
        }

        impl std::ops::DerefMut for Mapper {
            fn deref_mut(&mut self) -> &mut Self::Target { match self { $(Mapper::$name(chip) => chip),* } }
        }
    };
}

mappers!(
    Mapper0, Mapper1, Mapper2, Mapper3, Mapper4, Mapper7, Mapper11, Mapper15, Mapper16, Mapper23,
    Mapper66, Mapper71, Mapper113, Mapper202, Mapper225, Mapper227, Mapper245, Mapper253,
    // 2026 年 12 月加的
    Discrete, J87, Vrc2a, Vrc3, Vrc6, N163, Sfc02, Multi235
);

impl Mapper {
    /// 依編號建立剛開機的晶片；`prg` 是 16KB 有幾塊，`chr` 是 8KB 有幾塊（0 表示圖案是 RAM）。
    pub fn new(id: u8, prg: u8, chr: u8) -> Option<Mapper> {
        Some(match id {
            0 => Mapper::Mapper0(Mapper0 { prg, chr }),
            1 | 155 => Mapper::Mapper1(Mapper1::new(prg, chr)),
            2 => Mapper::Mapper2(Mapper2 { prg, bank: 0 }),
            3 => Mapper::Mapper3(Mapper3 { prg, chr, bank: 0 }),
            4 | 118 | 206 => Mapper::Mapper4(Mapper4::new(prg, chr)),
            7 => Mapper::Mapper7(Mapper7 { prg, bank: 0, mirror: MirrorMode::SingleScreenLow }),
            11 => Mapper::Mapper11(Mapper11 { prg, chr, prg_bank: 0, chr_bank: 0 }),
            15 => Mapper::Mapper15(Mapper15 { prg, address: 0, data: 0, mirror: MirrorMode::Vertical }),
            16 | 157 => Mapper::Mapper16(Mapper16::new(prg, chr)),
            19 => Mapper::N163(N163::new()),
            22 => Mapper::Vrc2a(Vrc2a::default()),
            23 => Mapper::Mapper23(Mapper23::new(prg, chr)),
            24 | 26 => Mapper::Vrc6(Vrc6::new(id == 26)),
            66 => Mapper::Mapper66(Mapper66 { prg, chr, prg_bank: 0, chr_bank: 0 }),
            70 | 152 => Mapper::Discrete(Discrete::new(id == 152)),
            71 => Mapper::Mapper71(Mapper71 { prg, bank: 0, mirror: MirrorMode::Horizontal }),
            73 => Mapper::Vrc3(Vrc3::default()),
            87 => Mapper::J87(J87::default()),
            113 | 149 => Mapper::Mapper113(Mapper113 { prg, chr, prg_bank: 0, chr_bank: 0, mirror: MirrorMode::Vertical }),
            115 => Mapper::Sfc02(Sfc02::new(prg, chr)),
            202 => Mapper::Mapper202(Mapper202 { prg, chr, prg_bank: 0, chr_bank: 0, whole: 0, mirror: MirrorMode::Vertical }),
            225 | 255 => Mapper::Mapper225(Mapper225 { prg, chr, prg_bank: 0, chr_bank: 0, half: 0, mirror: MirrorMode::Vertical }),
            227 => Mapper::Mapper227(Mapper227 { prg, chr, ..Mapper227::default() }),
            235 => Mapper::Multi235(Multi235::new(prg)),
            245 => Mapper::Mapper245(Mapper245 { prg, chr, ..Mapper245::default() }),
            253 => Mapper::Mapper253(Mapper253 { prg, chr, chr_rom_size: chr as u32 * 8192, ..Mapper253::default() }),
            _ => return None,
        })
    }

    /// 存檔裡的晶片和現在這張卡帶是同一種嗎。
    pub fn same_kind(&self, other: &Mapper) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
    }
}

/// $8000 和 $C000 各放一塊 16KB。
pub(super) fn halves(low: u32, high: u32) -> [u32; 4] { [low * 2, low * 2 + 1, high * 2, high * 2 + 1] }

/// 整個 32KB 一起換。
pub(super) fn whole(bank: u32) -> [u32; 4] { from_fn(|slot| bank * 4 + slot as u32) }

/// 圖案 8KB 一起換。
pub(super) fn pattern8(bank: u32) -> [u32; 8] { from_fn(|slot| bank * 8 + slot as u32) }

/// 多數晶片用兩個位元選背景畫面的排法，順序是這樣。
pub(super) fn mirror4(value: u8) -> MirrorMode {
    [MirrorMode::Vertical, MirrorMode::Horizontal, MirrorMode::SingleScreenLow, MirrorMode::SingleScreenHigh][value as usize & 3]
}

fn mirror2(horizontal: bool) -> MirrorMode { if horizontal { MirrorMode::Horizontal } else { MirrorMode::Vertical } }

// ------------------------------------------------------------
// 0：沒有晶片（超級瑪利歐兄弟、打磚塊……）
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper0 { prg: u8, chr: u8 }

impl Chip for Mapper0 {
    fn program_banks(&self) -> [u32; 4] { whole(0) }
    fn write(&mut self, _addr: u16, _data: u8) -> Option<MirrorMode> { None }
}

// ------------------------------------------------------------
// 1：MMC1（薩爾達傳說、太空戰士、勇者鬥惡龍 4……）；155（半熟英雄）的差別在 `Wiring`
// 一次只收一個位元，寫滿五次才算一個值
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper1 {
    prg: u8,
    chr: u8,
    pub(super) shift: u8,
    pub(super) control: u8,
    chr_bank0: u8,
    chr_bank1: u8,
    prg_bank: u8,
}

impl Mapper1 {
    fn new(prg: u8, chr: u8) -> Self {
        Mapper1 { prg, chr, shift: 0x10, control: 0x0C, chr_bank0: 0, chr_bank1: 0, prg_bank: 0 }
    }
}

impl Chip for Mapper1 {
    fn program_banks(&self) -> [u32; 4] {
        // 512KB 的卡帶（SUROM，勇者鬥惡龍 4）借用圖案暫存器的位元 4 選前半還是後半
        let half = if self.prg > 16 { (self.chr_bank0 & 0x10) as u32 } else { 0 };
        let bank = half | (self.prg_bank & 0x0F) as u32;
        match self.control >> 2 & 3 {
            0 | 1 => whole(bank >> 1),
            2 => halves(half, bank),
            _ => halves(bank, half | (self.prg as u32 - 1) & 0x0F),
        }
    }

    fn pattern_banks(&self) -> [u32; 8] {
        let (low, high) = if self.control & 0x10 == 0 { (self.chr_bank0 & 0x1E, self.chr_bank0 | 1) } else { (self.chr_bank0, self.chr_bank1) };
        from_fn(|slot| if slot < 4 { low } else { high } as u32 * 4 + (slot as u32 & 3))
    }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        if data & 0x80 != 0 {
            self.shift = 0x10;
            self.control |= 0x0C;
            return None;
        }
        let complete = self.shift & 1 != 0;
        self.shift = self.shift >> 1 | (data & 1) << 4;
        if !complete { return None; }
        let value = std::mem::replace(&mut self.shift, 0x10);
        match addr >> 13 & 3 {
            0 => self.control = value,
            1 => self.chr_bank0 = value,
            2 => self.chr_bank1 = value,
            _ => self.prg_bank = value,
        }
        Some([MirrorMode::SingleScreenLow, MirrorMode::SingleScreenHigh, MirrorMode::Vertical, MirrorMode::Horizontal][self.control as usize & 3])
    }

    fn ram(&self, _addr: u16, _write: bool) -> bool { self.prg_bank & 0x10 == 0 }
}

// ------------------------------------------------------------
// 2：UxROM，後半固定，前半可以換（洛克人、惡魔城……）
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper2 { prg: u8, bank: u8 }

impl Chip for Mapper2 {
    fn program_banks(&self) -> [u32; 4] { halves(self.bank as u32, self.prg as u32 - 1) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.bank = data & 0x0F;
        None
    }
}

// ------------------------------------------------------------
// 3：CNROM，只換圖案（冒險島、勇者鬥惡龍……）
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper3 { prg: u8, chr: u8, bank: u8 }

impl Chip for Mapper3 {
    fn program_banks(&self) -> [u32; 4] { whole(0) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.bank as u32) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.bank = data & 3;
        None
    }
}

// ------------------------------------------------------------
// 4：MMC3，會數掃描線（超級瑪利歐兄弟 3、洛克人 3……）
// 118（伊蘇國 3）和 206（家庭網球）是同一族，差別在 `Wiring`
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper4 {
    prg: u8,
    chr: u8,
    pub(super) banks: [u8; 8],
    select: u8,
    swap_program: bool,
    swap_pattern: bool,
    mirror: MirrorMode,
    pub(super) irq: Mmc3Irq,
}

/// 掃描線計數器：A12 每升起一次數一次，數到 0 就通知處理器。
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Mmc3Irq { pub counter: u8, pub latch: u8, pub enabled: bool, pub reload: bool, pub pending: bool }

impl Mmc3Irq {
    /// $C000-$FFFF 的四個暫存器。
    fn write(&mut self, addr: u16, data: u8) {
        match addr & 0xE001 {
            0xC000 => self.latch = data,
            0xC001 => self.reload = true,
            0xE000 => { self.enabled = false; self.pending = false; }
            0xE001 => self.enabled = true,
            _ => {}
        }
    }

    pub(super) fn rise(&mut self) {
        if self.counter == 0 || self.reload {
            self.counter = self.latch;
            self.reload = false;
        } else {
            self.counter -= 1;
        }
        self.pending |= self.counter == 0 && self.enabled;
    }

    pub(super) fn rises_until(&self) -> u32 {
        if !self.enabled { return 0; }
        1 + if self.reload || self.counter == 0 { self.latch } else { self.counter - 1 } as u32
    }
}

impl Mapper4 {
    pub(super) fn new(prg: u8, chr: u8) -> Self {
        // 剛開機時晶片裡的值每台不一樣，這裡照順序排好；「大工阿源」沒設定就先讀了
        Mapper4 {
            prg, chr, banks: [0, 2, 4, 5, 6, 7, 0, 1], select: 0, swap_program: false, swap_pattern: false,
            mirror: MirrorMode::Vertical, irq: Mmc3Irq::default(),
        }
    }
}

impl Chip for Mapper4 {
    fn program_banks(&self) -> [u32; 4] {
        let last = self.prg as u32 * 2 - 1;
        let (first, second) = ((self.banks[6] & 0x3F) as u32, (self.banks[7] & 0x3F) as u32);
        if self.swap_program { [last - 1, second, first, last] } else { [first, second, last - 1, last] }
    }

    fn pattern_banks(&self) -> [u32; 8] {
        let b = self.banks.map(|bank| bank as u32);
        let banks = [b[0] & 0xFE, b[0] | 1, b[1] & 0xFE, b[1] | 1, b[2], b[3], b[4], b[5]];
        from_fn(|slot| banks[if self.swap_pattern { slot ^ 4 } else { slot }])
    }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr & 0xE001 {
            0x8000 => {
                self.select = data & 7;
                self.swap_program = data & 0x40 != 0;
                self.swap_pattern = data & 0x80 != 0;
            }
            0x8001 => self.banks[self.select as usize & 7] = data,
            0xA000 => {
                self.mirror = mirror2(data & 1 != 0);
                return Some(self.mirror);
            }
            _ => self.irq.write(addr, data),
        }
        None
    }

    fn timer(&self) -> Timer { Timer::A12 }
    fn irq_line(&self) -> bool { self.irq.pending }
    fn a12_rise(&mut self) { self.irq.rise(); }
    fn rises_until_irq(&self) -> u32 { self.irq.rises_until() }
}

// ------------------------------------------------------------
// 7：AxROM，32KB 一起換，背景只有一頁
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper7 { prg: u8, bank: u8, mirror: MirrorMode }

impl Chip for Mapper7 {
    fn program_banks(&self) -> [u32; 4] { whole(self.bank as u32) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.bank = data & 7;
        self.mirror = mirror4(2 | data >> 4 & 1);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 11：Color Dreams
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper11 { prg: u8, chr: u8, prg_bank: u8, chr_bank: u8 }

impl Chip for Mapper11 {
    fn program_banks(&self) -> [u32; 4] { whole(self.prg_bank as u32) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.chr_bank as u32) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.prg_bank = data & 3;
        self.chr_bank = data >> 4;
        None
    }
}

// ------------------------------------------------------------
// 15：100 合 1
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper15 { prg: u8, address: u16, data: u8, mirror: MirrorMode }

impl Chip for Mapper15 {
    fn program_banks(&self) -> [u32; 4] {
        let bank = (self.data & 0x3F) as u32;
        match self.address & 3 {
            0 => from_fn(|slot| bank * 2 + slot as u32),
            1 => halves(bank, bank | 7),
            2 => [bank * 2 + (self.data >> 7) as u32; 4],
            _ => halves(bank, bank),
        }
    }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        self.address = addr;
        self.data = data;
        self.mirror = mirror2(data & 0x40 != 0);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 16：Bandai FCG／LZ93D50，數 CPU 週期（七龍珠系列）
// 157（幽遊白書 爆鬥暗黑武術會）是同一顆，圖案改用 RAM；EEPROM 在 `Wiring`
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper16 {
    prg: u8,
    chr: u8,
    chr_banks: [u8; 8],
    prg_bank: u8,
    /// 往下數，過了 0 就通知；-1 表示已經過了
    pub(super) counter: i32,
    pub(super) latch: u16,
    pub(super) enabled: bool,
    pub(super) pending: bool,
    mirror: MirrorMode,
}

impl Mapper16 {
    fn new(prg: u8, chr: u8) -> Self {
        Mapper16 {
            prg, chr, chr_banks: [0; 8], prg_bank: 0, counter: 0, latch: 0, enabled: false, pending: false,
            mirror: MirrorMode::Vertical,
        }
    }
}

impl Chip for Mapper16 {
    fn program_banks(&self) -> [u32; 4] { halves(self.prg_bank as u32, self.prg as u32 - 1) }

    fn pattern_banks(&self) -> [u32; 8] {
        if self.chr == 0 { return pattern8(0); }
        self.chr_banks.map(|bank| bank as u32)
    }

    fn registers_from(&self) -> u16 { 0x6000 }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr & 0x0F {
            register @ 0..=7 => self.chr_banks[register as usize] = data,
            8 => self.prg_bank = data & 0x0F,
            9 => {
                self.mirror = mirror4(data);
                return Some(self.mirror);
            }
            0x0A => {
                self.enabled = data & 1 != 0;
                self.counter = self.latch as i32;
                self.pending = false;
            }
            0x0B => self.latch = self.latch & 0xFF00 | data as u16,
            0x0C => self.latch = self.latch & 0x00FF | (data as u16) << 8,
            _ => {}
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.pending }

    fn cycles_until_irq(&self) -> u64 {
        if self.enabled { self.counter.max(0) as u64 + 1 } else { NO_IRQ }
    }

    fn run_cycles(&mut self, cycles: u64) {
        if !self.enabled { return; }
        self.counter = (self.counter as i64 - cycles as i64).max(-1) as i32;
        self.pending |= self.counter < 0;
    }
}

// ------------------------------------------------------------
// 23：Konami VRC2／VRC4（魂斗羅、月風魔傳、大盜五右衛門 2）
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper23 {
    prg: u8,
    chr: u8,
    prg_bank0: u8,
    prg_bank1: u8,
    chr_banks: [u8; 8],
    swap: u8,
    mirror: MirrorMode,
    irq: VrcIrq,
}

/// Konami VRC4、VRC6 的計時器：數 CPU 週期，或大約一條掃描線數一次。
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct VrcIrq {
    pub latch: u8,
    pub control: u8,
    pub counter: u8,
    pub prescaler: i16,
    pub enabled: bool,
    pub pending: bool,
}

impl VrcIrq {
    pub fn set_control(&mut self, data: u8) {
        self.control = data;
        self.enabled = data & 2 != 0;
        self.pending = false;
        if self.enabled {
            self.counter = self.latch;
            self.prescaler = 341;
        }
    }

    pub fn acknowledge(&mut self) {
        self.enabled = self.control & 1 != 0;
        self.pending = false;
    }

    pub fn cycles_until(&self) -> u64 {
        if !self.enabled { return NO_IRQ; }
        let clocks = 256 - self.counter as u64;
        if self.control & 4 != 0 { return clocks; }
        // 每個週期減 3，減到 0 以下就數一次再補 341
        (self.prescaler.max(1) as u64 + 341 * (clocks - 1)).div_ceil(3).max(1)
    }

    pub fn run(&mut self, cycles: u64) {
        if !self.enabled { return; }
        let mut clocks = cycles;
        if self.control & 4 == 0 {
            let left = self.prescaler as i64 - cycles as i64 * 3;
            clocks = if left > 0 { 0 } else { (-left / 341 + 1) as u64 };
            self.prescaler = (left + clocks as i64 * 341) as i16;
        }
        let room = 0xFF - self.counter as u64;
        if clocks <= room {
            self.counter += clocks as u8;
        } else {
            self.pending = true;
            self.counter = self.latch + ((clocks - room - 1) % (0x100 - self.latch as u64)) as u8;
        }
    }
}

/// 高低各 4 位元分兩次寫。
pub(super) fn set_nibble(value: &mut u8, high: bool, data: u8) {
    *value = if high { *value & 0x0F | data << 4 } else { *value & 0xF0 | data & 0x0F };
}

impl Mapper23 {
    fn new(prg: u8, chr: u8) -> Self {
        Mapper23 {
            prg, chr, prg_bank0: 0, prg_bank1: 0, chr_banks: [0; 8], swap: 0, mirror: MirrorMode::Vertical,
            irq: VrcIrq::default(),
        }
    }
}

impl Chip for Mapper23 {
    fn program_banks(&self) -> [u32; 4] {
        let last = self.prg as u32 * 2 - 1;
        let (first, second) = (self.prg_bank0 as u32, self.prg_bank1 as u32);
        if self.swap != 0 { [last - 1, second, first, last] } else { [first, second, last - 1, last] }
    }

    fn pattern_banks(&self) -> [u32; 8] { self.chr_banks.map(|bank| bank as u32) }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        // 兩條位址線接在哪裡每種卡帶不一樣，接 A0、A1 和接 A2、A3 的用起來不衝突
        let register = (addr | addr >> 2) & 3;
        match addr >> 12 {
            8 => self.prg_bank0 = data & 0x1F,
            9 if register < 2 => {
                self.mirror = mirror4(data);
                return Some(self.mirror);
            }
            9 => self.swap = data >> 1 & 1,
            0xA => self.prg_bank1 = data & 0x1F,
            page @ 0xB..=0xE => {
                let slot = (page - 0xB) * 2 + (register >> 1);
                set_nibble(&mut self.chr_banks[slot as usize], register & 1 != 0, data);
            }
            _ => match register {
                2 => self.irq.set_control(data),
                3 => self.irq.acknowledge(),
                high => set_nibble(&mut self.irq.latch, high != 0, data),
            },
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.irq.pending }
    fn cycles_until_irq(&self) -> u64 { self.irq.cycles_until() }
    fn run_cycles(&mut self, cycles: u64) { self.irq.run(cycles); }
}

// ------------------------------------------------------------
// 66：GxROM（小叮噹）
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper66 { prg: u8, chr: u8, prg_bank: u8, chr_bank: u8 }

impl Chip for Mapper66 {
    fn program_banks(&self) -> [u32; 4] { whole(self.prg_bank as u32) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.chr_bank as u32) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.chr_bank = data & 3;
        self.prg_bank = data >> 4 & 3;
        None
    }
}

// ------------------------------------------------------------
// 71：Camerica／Codemasters
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper71 { prg: u8, bank: u8, mirror: MirrorMode }

impl Chip for Mapper71 {
    fn program_banks(&self) -> [u32; 4] { halves(self.bank as u32, self.prg as u32 - 1) }
    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr >> 12 {
            9 => {
                self.mirror = mirror4(2 | data >> 4 & 1);
                return Some(self.mirror);
            }
            0xC.. => self.bank = data & 0x0F,
            _ => {}
        }
        None
    }
}

// ------------------------------------------------------------
// 113：NINA-03/06；149（台灣 16 張麻將）的差別在 `Wiring`
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper113 { prg: u8, chr: u8, prg_bank: u8, chr_bank: u8, mirror: MirrorMode }

impl Chip for Mapper113 {
    fn program_banks(&self) -> [u32; 4] { whole(self.prg_bank as u32) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.chr_bank as u32) }
    fn registers_from(&self) -> u16 { 0x4100 }
    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        if addr >= 0x6000 { return None; }
        self.prg_bank = data >> 3 & 7;
        self.chr_bank = data & 7 | data >> 3 & 8;
        self.mirror = mirror2(data & 0x80 == 0);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 202：150 合 1
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper202 { prg: u8, chr: u8, prg_bank: u8, chr_bank: u8, whole: u8, mirror: MirrorMode }

impl Chip for Mapper202 {
    fn program_banks(&self) -> [u32; 4] {
        let bank = self.prg_bank as u32;
        if self.whole != 0 { whole(bank >> 1) } else { halves(bank, bank) }
    }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.chr_bank as u32) }
    fn write(&mut self, addr: u16, _data: u8) -> Option<MirrorMode> {
        self.prg_bank = (addr >> 1) as u8 & 7;
        self.chr_bank = self.prg_bank;
        self.whole = (addr ^ addr >> 3) as u8 & 1;
        self.mirror = mirror2(addr & 1 != 0);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 225：52 合 1、64 合 1；255（110 合 1、115 合 1）是同一種
// ------------------------------------------------------------
#[derive(Clone, Serialize, Deserialize)]
pub struct Mapper225 { prg: u8, chr: u8, prg_bank: u16, chr_bank: u16, half: u8, mirror: MirrorMode }

impl Chip for Mapper225 {
    fn program_banks(&self) -> [u32; 4] {
        let bank = self.prg_bank as u32;
        if self.half != 0 { halves(bank, bank) } else { whole(bank >> 1) }
    }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.chr_bank as u32) }
    fn write(&mut self, addr: u16, _data: u8) -> Option<MirrorMode> {
        let high = (addr >> 14 & 1) << 6;
        self.chr_bank = addr & 0x3F | high;
        self.prg_bank = addr >> 6 & 0x3F | high;
        self.half = (addr >> 12) as u8 & 1;
        self.mirror = mirror2(addr & 0x2000 != 0);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 227：1200 合 1
// ------------------------------------------------------------
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Mapper227 {
    prg: u8,
    chr: u8,
    /// 32KB 一起換
    joined: bool,
    /// 後半跟著前半換；不然後半固定在第 0 塊或第 7 塊
    follow: bool,
    fixed_last: bool,
    inner: u8,
    outer: u8,
    mirror: MirrorMode,
}

impl Chip for Mapper227 {
    fn program_banks(&self) -> [u32; 4] {
        let outer = self.outer as u32 * 8;
        let bank = outer | self.inner as u32;
        match (self.follow, self.joined) {
            (true, true) => whole(bank >> 1),
            (true, false) => halves(bank, bank),
            _ => halves(bank, outer | if self.fixed_last { 7 } else { 0 }),
        }
    }

    fn write(&mut self, addr: u16, _data: u8) -> Option<MirrorMode> {
        self.joined = addr & 1 != 0;
        self.follow = addr & 0x80 != 0;
        self.fixed_last = addr & 0x200 != 0;
        self.inner = (addr >> 2) as u8 & 7;
        self.outer = (addr >> 5 & 3 | addr >> 6 & 4) as u8;
        self.mirror = mirror2(addr & 2 != 0);
        Some(self.mirror)
    }
}

// ------------------------------------------------------------
// 245：外星科技的 MMC3 變種
// ------------------------------------------------------------
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Mapper245 {
    prg: u8,
    chr: u8,
    banks: [u8; 8],
    select: u8,
    mirror: MirrorMode,
    irq: Mmc3Irq,
    high: u8,
}

impl Chip for Mapper245 {
    fn program_banks(&self) -> [u32; 4] {
        let last = self.prg as u32 * 2 - 1;
        let (first, second) = ((self.banks[6] | self.high) as u32, (self.banks[7] | self.high) as u32);
        if self.select & 0x40 != 0 { [last - 1, second, first, last] } else { [first, second, last - 1, last] }
    }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr & 0xE001 {
            0x8000 => self.select = data,
            0x8001 => {
                self.banks[self.select as usize & 7] = data;
                if self.select & 7 == 0 { self.high = (data & 2) << 5; }
            }
            0xA000 => {
                self.mirror = mirror2(data & 1 != 0);
                return Some(self.mirror);
            }
            _ => self.irq.write(addr, data),
        }
        None
    }

    fn timer(&self) -> Timer { Timer::A12 }
    fn irq_line(&self) -> bool { self.irq.pending }
    fn a12_rise(&mut self) { self.irq.rise(); }
    fn rises_until_irq(&self) -> u32 { self.irq.rises_until() }
}

// ------------------------------------------------------------
// 253：外星科技的 VRC4 變種，圖案 ROM 後面多 8KB RAM
// ------------------------------------------------------------
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Mapper253 {
    prg: u8,
    chr: u8,
    prg_bank0: u8,
    prg_bank1: u8,
    chr_low: [u8; 8],
    chr_high: [u8; 8],
    /// 鎖住時圖案一律用 ROM；沒鎖時編號 4、5 換成 RAM
    locked: bool,
    mirror: MirrorMode,
    chr_rom_size: u32,
    // 和 `VrcIrq` 一樣，只是存檔裡的順序不同
    latch: u8,
    control: u8,
    counter: u8,
    enabled: bool,
    pending: bool,
    prescaler: i16,
}

impl Mapper253 {
    fn irq(&self) -> VrcIrq {
        VrcIrq {
            latch: self.latch, control: self.control, counter: self.counter, prescaler: self.prescaler,
            enabled: self.enabled, pending: self.pending,
        }
    }

    fn change_irq(&mut self, change: impl FnOnce(&mut VrcIrq)) {
        let mut irq = self.irq();
        change(&mut irq);
        (self.latch, self.control, self.counter) = (irq.latch, irq.control, irq.counter);
        (self.prescaler, self.enabled, self.pending) = (irq.prescaler, irq.enabled, irq.pending);
    }

    fn is_ram(&self, slot: usize) -> bool { !self.locked && matches!(self.chr_low[slot], 4 | 5) }
}

impl Chip for Mapper253 {
    fn program_banks(&self) -> [u32; 4] {
        let last = self.prg as u32 * 2 - 1;
        [self.prg_bank0 as u32, self.prg_bank1 as u32, last - 1, last]
    }

    fn pattern_banks(&self) -> [u32; 8] {
        if self.chr == 0 { return pattern8(0); }
        from_fn(|slot| {
            let bank = self.chr_low[slot] as u32 | (self.chr_high[slot] as u32) << 8;
            let rom = self.chr as u32 * 8;
            if self.is_ram(slot) { rom + (bank & 1) * 4 + (slot as u32 & 3) } else { bank % rom }
        })
    }

    fn writable_patterns(&self) -> u8 { (0..8).fold(0, |bits, slot| bits | (self.is_ram(slot) as u8) << slot) }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr >> 12 {
            8 => self.prg_bank0 = data,
            0xA => self.prg_bank1 = data,
            9 => {
                self.mirror = mirror4(data);
                return Some(self.mirror);
            }
            page @ 0xB..=0xE => {
                let slot = ((page - 0xB) * 2 + (addr >> 3 & 1)) as usize;
                set_nibble(&mut self.chr_low[slot], addr & 4 != 0, data);
                if addr & 4 != 0 { self.chr_high[slot] = data >> 4; }
                match self.chr_low[0] {
                    0xC8 if slot == 0 => self.locked = false,
                    0x88 if slot == 0 => self.locked = true,
                    _ => {}
                }
            }
            _ => self.change_irq(|irq| match addr >> 2 & 3 {
                2 => irq.set_control(data),
                3 => irq.acknowledge(),
                high => set_nibble(&mut irq.latch, high != 0, data),
            }),
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.pending }
    fn cycles_until_irq(&self) -> u64 { self.irq().cycles_until() }
    fn run_cycles(&mut self, cycles: u64) { self.change_irq(|irq| irq.run(cycles)); }
}
