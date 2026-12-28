// ============================================================
// SA-1：瑪利歐 RPG 卡帶裡的第二顆處理器
// ============================================================
// 和主處理器一樣是 65C816，每秒 1,073 萬下，是主處理器的三、四倍快。兩顆同時跑：主處理器管畫面和聲音，
// SA-1 算戰鬥、座標和解壓縮。它們看得到同一份 ROM、2 KB 的小記憶體（I-RAM）和存檔用的大記憶體（BW-RAM），
// 用中斷加上 4 個位元的小紙條互相通知。晶片裡還附了幾樣工具：
//
//   $2200–$220F  兩顆處理器互相控制、互相通知
//   $2210–$2215  計時器
//   $2220–$2225  $C0、$D0、$E0、$F0 區和 $6000–$7FFF 各接到哪裡
//   $2230–$2239  搬記憶體；把一個位元組一個點的圖轉成畫面晶片要的格式
//   $2250–$2254  乘法、除法、連續相乘再加總
//   $2258–$225B  從 ROM 的任何一個位元開始讀
//   $2300–$230E  讀狀態和上面這些工具的結果
//
// 時間和 Snes9x 一樣算：主處理器每做完一個指令，SA-1 就跟上到同一個時刻。SA-1 每個時脈是 2 個主時脈，
// 讀一次 1 個時脈，讀 BW-RAM 是 2 個，寫入不另外算；搬記憶體和轉圖都馬上做完。
//
// 暫存器的意思：https://problemkaputt.de/fullsnes.htm 的 SA-1 一節。
// ============================================================

use serde::{Deserialize, Serialize};

use super::board::Place;
use super::cartridge::Cartridge;
use super::cpu::{flags, Bus, Cpu65816, Interrupt};

const CLOCK: i32 = 2;
const IRAM: usize = 0x800;
/// 跳回四個位元組之前
const BACK: u8 = 0xFC;

/// 通知的種類：在 $2301（給 SA-1）和 $2300（給主處理器）是同樣的位元
const MESSAGE: u8 = 0x80;
const TIMER: u8 = 0x40;
const TRANSFER: u8 = 0x20;
const NMI: u8 = 0x10;

/// SA-1 用得到、但不是它自己的記憶體
pub struct Outside<'a> {
    rom: &'a [u8],
    ram: &'a mut [u8],
}

impl<'a> Outside<'a> {
    pub fn new(cart: &'a mut Cartridge) -> Self {
        Outside { rom: &cart.rom, ram: &mut cart.sram[..cart.sram_size] }
    }

    /// ROM 和 BW-RAM 都照自己的大小重複
    fn read_rom(&self, at: u32) -> u8 {
        match self.rom.get(at as usize) {
            Some(value) => *value,
            None if self.rom.is_empty() => 0,
            None => self.rom[Cartridge::mirror_rom_offset(at as usize, self.rom.len())],
        }
    }
    fn ram_at(&self, at: u32) -> usize {
        at as usize & self.ram.len().wrapping_sub(1)
    }
    fn read_ram(&self, at: u32) -> Option<u8> {
        self.ram.get(self.ram_at(at)).copied()
    }
    fn write_ram(&mut self, at: u32, value: u8) {
        let at = self.ram_at(at);
        if let Some(byte) = self.ram.get_mut(at) {
            *byte = value;
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct Sa1 {
    pub cpu: Cpu65816,
    pub chip: Chip,
}

/// 整個照樣存進存檔，欄位不能改
#[derive(Clone, Serialize, Deserialize)]
pub struct Chip {
    #[serde(with = "as_slice")]
    pub iram: Box<[u8; IRAM]>,
    /// $2200–$225F 最後寫入的值
    #[serde(with = "as_slice")]
    pub(super) ports: Box<[u8; 0x60]>,
    /// 走到這條掃描線的第幾個主時脈
    pub clock: i32,
    open_bus: u8,

    /// 還沒處理的通知：給 SA-1 的、給主處理器的
    pub(super) to_sa1: u8,
    pub(super) to_main: u8,
    /// 這一次的 NMI 已經處理過了
    pub(super) nmi_taken: bool,

    /// 計時器走到第幾個主時脈，和最近一次讀到的位置
    pub(super) timer: i32,
    timer_read: (u16, u16),

    /// 乘除法的結果
    pub(super) result: i64,
    pub(super) overflow: bool,

    /// 主處理器傳輸 BW-RAM 的時候順便轉圖；另一種轉圖做到第幾列
    pub(super) converting: bool,
    pub(super) row: u8,

    /// 任意位元讀到 $2259–$225B 的位址之後第幾個位元，滿 16 個就把位址往前推
    pub(super) bit: u8,
}

/// serde 只收 32 個以內的陣列
mod as_slice {
    use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer, const N: usize>(data: &[u8; N], to: S) -> Result<S::Ok, S::Error> {
        data.as_slice().serialize(to)
    }
    pub fn deserialize<'de, D: Deserializer<'de>, const N: usize>(from: D) -> Result<Box<[u8; N]>, D::Error> {
        Vec::<u8>::deserialize(from)?.into_boxed_slice().try_into().map_err(|_| D::Error::custom("長度不對"))
    }
}

impl Sa1 {
    pub fn new() -> Self {
        Sa1 { cpu: Cpu65816::new(), chip: Chip::new() }
    }

    /// 跟上主處理器：跑到這條掃描線的第 until 個主時脈
    pub fn run(&mut self, until: i32, outside: &mut Outside) {
        let Sa1 { cpu, chip } = self;
        let before = chip.clock;
        let mut bus = Side { chip, outside };
        if bus.chip.ports[0] & 0x60 == 0 {
            Self::take_interrupt(cpu, &mut bus);
            bus.skip_waiting(cpu, until);
        }
        while bus.chip.clock < until {
            if bus.chip.ports[0] & 0x60 != 0 {
                // 被主處理器按住（重設或暫停），時間照樣過去
                bus.chip.clock = until;
            } else if cpu.waiting || cpu.stopped {
                bus.chip.clock += 3 * CLOCK;
            } else {
                cpu.instruction(&mut bus);
                cpu.settle_mask();
                if cpu.waiting {
                    bus.idle();
                }
            }
        }
        let passed = bus.chip.clock - before;
        bus.chip.run_timer(passed);
    }

    fn take_interrupt(cpu: &mut Cpu65816, bus: &mut Side) {
        let raised = bus.chip.to_sa1 & bus.chip.ports[0x0A];
        if raised & 0xF0 == 0 {
            return;
        }
        // 就算不理中斷，WAI 也會醒
        cpu.waiting = false;
        if raised & NMI != 0 && !bus.chip.nmi_taken {
            bus.chip.nmi_taken = true;
            cpu.interrupt(bus, Interrupt::Nmi);
        } else if raised & !NMI != 0 && cpu.p & flags::IRQ_DIS == 0 {
            cpu.interrupt(bus, Interrupt::Irq);
        }
    }

    /// 主處理器寫 $2200–$22FF 和 I-RAM
    pub fn write(&mut self, addr: u16, value: u8, outside: &mut Outside) {
        if addr >= 0x3000 {
            return self.chip.write_iram(addr, value);
        }
        if !for_main(addr) {
            return;
        }
        let released = addr == 0x2200 && self.chip.ports[0] & 0x20 != 0 && value & 0x20 == 0;
        self.chip.write(addr, value, outside);
        if released {
            self.cpu = Cpu65816 { pc: self.chip.word(0x03), ..Cpu65816::new() };
        }
    }
}

/// 每個暫存器只有一邊寫得進去，搬記憶體的 $2231–$2237 兩邊都可以
fn for_main(addr: u16) -> bool {
    matches!(addr, 0x2200..=0x2208 | 0x2220..=0x2224 | 0x2226 | 0x2228 | 0x2229 | 0x2231..=0x2237)
}

fn for_sa1(addr: u16) -> bool {
    matches!(addr, 0x2231..=0x2237) || !for_main(addr)
}

impl Chip {
    fn new() -> Self {
        let mut ports = Box::new([0u8; 0x60]);
        ports[0] = 0x20;
        ports[0x20..0x24].copy_from_slice(&[0, 1, 2, 3]);
        ports[0x28] = 0xFF;
        Chip {
            iram: Box::new([0; IRAM]), ports, clock: 0, open_bus: 0, to_sa1: 0, to_main: 0, nmi_taken: false,
            timer: 0, timer_read: (0, 0), result: 0, overflow: false, converting: false, row: 0, bit: 0,
        }
    }

    #[cfg(test)]
    pub(super) fn forget_the_unsaved(&mut self) {
        (self.open_bus, self.timer, self.ports[0x28]) = (0, 0, 0);
    }

    fn word(&self, port: usize) -> u16 {
        u16::from_le_bytes([self.ports[port], self.ports[port + 1]])
    }

    fn long(&self, port: usize) -> u32 {
        u32::from_le_bytes([self.ports[port], self.ports[port + 1], self.ports[port + 2], 0])
    }

    // === 記憶體怎麼排 ===

    /// ROM 分成四個 1 MB 的窗口。$8000 以上的那一半，要窗口的最高位元是 1 才會跟著換。
    fn rom_offset(&self, bank: u8, addr: u16) -> u32 {
        if bank >= 0xC0 {
            let window = self.ports[0x20 + (bank as usize >> 4 & 3)];
            return (window as u32 & 7) << 20 | (bank as u32 & 0x0F) << 16 | addr as u32;
        }
        let which = bank >> 5 & 1 | bank >> 6 & 2;
        let window = self.ports[0x20 + which as usize];
        let block = if window & 0x80 != 0 { window & 7 } else { which };
        (block as u32) << 20 | (bank as u32 & 0x1F) << 15 | addr as u32 & 0x7FFF
    }

    /// 主處理器這一側
    pub(super) fn place(&self, cart: &Cartridge, bank: u8, addr: u16) -> Place {
        match bank {
            0x40..=0x4F if cart.sram_size > 0 => Place::SaveRam((bank as u32 & 0x0F) << 16 | addr as u32),
            0xC0..=0xFF => cart.rom_place(self.rom_offset(bank, addr)),
            0x40..=0x7F => Place::Nothing,
            _ if addr >= 0x8000 => cart.rom_place(self.rom_offset(bank, addr)),
            _ if cart.sram_size > 0 => Place::SaveRam((self.ports[0x24] as u32 & 0x1F) << 13 | (addr as u32 & 0x1FFF)),
            _ => Place::Nothing,
        }
    }

    /// 主處理器的中斷向量可以換成 SA-1 給的
    pub fn main_vector(&self, at: u16) -> Option<u16> {
        match at {
            0xFFEA | 0xFFFA if self.ports[9] & 0x10 != 0 => Some(self.word(0x0C)),
            0xFFEE | 0xFFFE if self.ports[9] & 0x40 != 0 => Some(self.word(0x0E)),
            _ => None,
        }
    }

    pub fn irq_to_main(&self) -> bool {
        self.to_main & self.ports[1] & (MESSAGE | TRANSFER) != 0
    }

    fn write_iram(&mut self, addr: u16, value: u8) {
        self.iram[addr as usize & (IRAM - 1)] = value;
    }

    // === $2300–$230E ===

    pub fn read(&mut self, addr: u16, outside: &Outside) -> Option<u8> {
        Some(match addr {
            0x3000.. => self.iram[addr as usize & (IRAM - 1)],
            0x2300 => self.ports[9] & 0x5F | self.to_main,
            0x2301 => self.ports[0] & 0x0F | self.to_sa1,
            0x2302 => {
                let width = self.timer_size().0;
                self.timer_read = ((self.timer % width / 4) as u16, (self.timer / width) as u16);
                self.timer_read.0 as u8
            }
            0x2303 => (self.timer_read.0 >> 8) as u8,
            0x2304 => self.timer_read.1 as u8,
            0x2305 => (self.timer_read.1 >> 8) as u8,
            0x2306..=0x230A => (self.result >> ((addr - 0x2306) * 8)) as u8,
            0x230B => (self.overflow as u8) << 7,
            0x230C => self.bits(outside) as u8,
            0x230D => {
                let value = (self.bits(outside) >> 8) as u8;
                if self.ports[0x58] & 0x80 != 0 {
                    self.next_bits();
                }
                value
            }
            // 晶片的版本
            0x230E => 0x23,
            _ => return None,
        })
    }

    // === $2200–$225F ===

    fn write(&mut self, addr: u16, value: u8, outside: &mut Outside) {
        let Some(port) = (addr as usize).checked_sub(0x2200).filter(|port| *port < 0x60) else { return };
        self.ports[port] = value;
        match addr {
            0x2200 => self.to_sa1 |= value & (MESSAGE | NMI),
            0x2202 => self.to_main &= !value,
            0x2209 => self.to_main |= value & MESSAGE,
            0x220A | 0x220B => {
                if addr == 0x220B {
                    self.to_sa1 &= !(value & 0xF0);
                }
                if self.to_sa1 & self.ports[0x0A] & NMI == 0 {
                    self.nmi_taken = false;
                }
            }
            0x2211 => self.timer = 0,

            0x2230 if value & 0x80 == 0 => self.row = 0,
            0x2231 if value & 0x80 != 0 => self.converting = false,
            0x2236 => match self.ports[0x30] {
                control if control & 0xA4 == 0x80 => self.transfer(outside),
                control if control & 0xB0 == 0xB0 => {
                    self.converting = true;
                    self.to_main |= TRANSFER;
                }
                _ => {}
            },
            0x2237 if self.ports[0x30] & 0xA4 == 0x84 => self.transfer(outside),
            0x2247 | 0x224F if self.ports[0x30] & 0xB0 == 0xA0 => self.convert_row(addr == 0x224F),

            0x2250 => if value & 2 != 0 { self.result = 0 },
            0x2254 => self.calculate(),
            0x2258 => self.next_bits(),
            0x225B => self.bit = 0,
            _ => {}
        }
    }

    // === 計時器 ===

    /// 一條線幾個主時脈、一共幾條線。最高位元是 1 就不照電視的樣子，單純數到 512×512。
    fn timer_size(&self) -> (i32, i32) {
        if self.ports[0x10] & 0x80 != 0 { (2048, 512) } else { (1364, 262) }
    }

    fn run_timer(&mut self, clocks: i32) {
        let (width, height) = self.timer_size();
        let whole = width * height;
        let (by_dot, by_line) = (self.ports[0x10] & 1 != 0, self.ports[0x10] & 2 != 0);
        if by_dot || by_line {
            let dot = if by_dot { (self.word(0x12) as i32 & 0x1FF) * 4 } else { 0 };
            let line = if by_line { self.word(0x14) as i32 & 0x1FF } else { 0 };
            let period = if by_line { whole } else { width };
            // 離下一次還有多遠；剛好在這一點上，就是下一輪
            let ahead = (line * width + dot - self.timer - 1).rem_euclid(period) + 1;
            if dot < width && line < height && ahead <= clocks {
                self.to_sa1 |= TIMER;
            }
        }
        self.timer = (self.timer + clocks) % whole;
    }

    // === 搬記憶體 ===

    fn transfer(&mut self, outside: &mut Outside) {
        let (from, to, length) = (self.long(0x32), self.long(0x35), self.word(0x38) as u32);
        let control = self.ports[0x30];
        for i in 0..length {
            let value = match control & 3 {
                0 => {
                    let at = from + i;
                    Some(outside.read_rom(self.rom_offset((at >> 16) as u8, at as u16)))
                }
                1 => outside.read_ram(from + i),
                _ => Some(self.iram[(from + i) as usize & (IRAM - 1)]),
            }
            .unwrap_or(0);
            if control & 4 != 0 {
                outside.write_ram(to + i, value);
            } else {
                self.iram[(to + i) as usize & (IRAM - 1)] = value;
            }
        }
        self.to_sa1 |= TRANSFER;
    }

    // === 轉圖：一個點一個點排的圖，變成一層一層排的 8×8 小圖 ===

    /// 每個點幾個位元
    fn depth(&self) -> usize {
        [8, 4, 2, 2][self.ports[0x31] as usize & 3]
    }

    /// 八個點拆成一層一層，第 n 層放在小圖的哪裡
    fn split(dots: [u8; 8], depth: usize) -> impl Iterator<Item = (usize, u8)> {
        (0..depth).map(move |layer| {
            let row = dots.iter().fold(0, |row, dot| row << 1 | dot >> layer & 1);
            ((layer & 6) << 3 | layer & 1, row)
        })
    }

    /// SA-1 把點寫進 $2240–$224F，每寫滿八個就轉好一列放進 I-RAM。兩張小圖輪流用。
    fn convert_row(&mut self, second: bool) {
        let depth = self.depth();
        let from = 0x40 + second as usize * 8;
        let dots = std::array::from_fn(|x| self.ports[from + x]);
        let start = self.word(0x35) as usize & !(depth * 16 - 1);
        let row = self.row as usize;
        for (at, value) in Self::split(dots, depth) {
            self.iram[(start + (row >> 3) * depth * 8 + (row & 7) * 2 + at) & (IRAM - 1)] = value;
        }
        self.row = (self.row + 1) & 15;
    }

    /// 主處理器從 BW-RAM 傳輸到畫面記憶體，內容換成轉好的小圖
    pub fn convert_for_dma(&self, from: u32, count: usize, outside: &Outside) -> Option<Vec<u8>> {
        if !self.converting {
            return None;
        }
        let depth = self.depth();
        let (tile, wide) = (depth * 8, 1usize << (self.ports[0x31] >> 2 & 7).min(5));
        let first = from as usize & 0x0F_FFFF;
        let mut out = Vec::with_capacity(count + tile);
        for n in 0..(first % tile + count).div_ceil(tile) {
            let n = first / tile + n;
            let corner = n / wide * wide * tile + n % wide * depth;
            let mut picture = [0u8; 64];
            for y in 0..8 {
                let line = corner + y * wide * depth;
                let packed = (0..depth).fold(0u64, |all, i| all | (outside.read_ram((line + i) as u32).unwrap_or(0) as u64) << (i * 8));
                // 最左邊的點在最低位元
                let dots = std::array::from_fn(|x| (packed >> (x * depth)) as u8);
                for (at, value) in Self::split(dots, depth) {
                    picture[y * 2 + at] = value;
                }
            }
            out.extend_from_slice(&picture[..tile]);
        }
        out.drain(..first % tile);
        out.truncate(count);
        Some(out)
    }

    // === 乘除法 ===

    /// 被除數有正負號，除數沒有；餘數一定是正的
    fn calculate(&mut self) {
        let (a, b) = (self.word(0x51) as i16 as i64, self.word(0x53));
        match self.ports[0x50] & 3 {
            0 => self.result = a * b as i16 as i64,
            1 => {
                self.result = match b as i64 {
                    0 => 0,
                    b => a.rem_euclid(b) << 16 | a.div_euclid(b) & 0xFFFF,
                };
                self.ports[0x51..0x53].fill(0);
            }
            _ => {
                let sum = self.result + a * b as i16 as i64;
                self.overflow = !(0..1 << 40).contains(&sum);
                self.result = sum & ((1 << 40) - 1);
            }
        }
        self.ports[0x53..0x55].fill(0);
    }

    // === 從任何一個位元開始讀 ===

    fn bits(&self, outside: &Outside) -> u16 {
        let bytes = [0, 1, 2, 3].map(|i| {
            let at = self.long(0x59) + i;
            outside.read_rom(self.rom_offset((at >> 16) as u8, at as u16))
        });
        (u32::from_le_bytes(bytes) >> self.bit) as u16
    }

    fn next_bits(&mut self) {
        let count = match self.ports[0x58] & 15 { 0 => 16, count => count };
        self.bit += count;
        if self.bit >= 16 {
            self.bit -= 16;
            let next = self.long(0x59) + 2;
            self.ports[0x59..0x5C].copy_from_slice(&next.to_le_bytes()[..3]);
        }
    }
}

/// SA-1 自己看到的記憶體
struct Side<'a, 'b, 'c> {
    chip: &'a mut Chip,
    outside: &'b mut Outside<'c>,
}

impl Side<'_, '_, '_> {
    /// SA-1 常常在原地等主處理器：反覆讀 I-RAM 裡的一個數字，還不是想要的就跳回去再讀（LDA $nn、BEQ 或 BNE）。
    /// 瑪利歐 RPG 的 SA-1 有八成的指令都是這兩個。跟上主處理器的這一小段時間裡，沒有別人改得到那個數字，
    /// 所以不用一圈一圈跑，直接算出時間到的時候停在哪裡，結果和真的跑完全一樣。
    fn skip_waiting(&mut self, cpu: &mut Cpu65816, until: i32) {
        // 停在 LDA，或是已經讀了、正要跳回去
        let (top, jumping) = match self.code(cpu.pb, cpu.pc) {
            Some([0xA5, ..]) => (cpu.pc, false),
            Some([0xF0 | 0xD0, BACK, ..]) => (cpu.pc.wrapping_sub(2), true),
            _ => return,
        };
        let Some([0xA5, offset, how @ (0xF0 | 0xD0), BACK]) = self.code(cpu.pb, top) else { return };
        let at = cpu.dp.wrapping_add(offset as u16);
        if cpu.emulation || cpu.waiting || cpu.stopped || !matches!(at, 0x0000..=0x07FE | 0x3000..=0x37FE) {
            return;
        }
        let again = |zero: bool| zero == (how == 0xF0);
        let wide = cpu.p & flags::MEM8 == 0;
        let load = (3 + wide as i32 + (cpu.dp & 0xFF != 0) as i32) * CLOCK;
        let jump = 3 * CLOCK;

        if jumping {
            if self.chip.clock >= until || !again(cpu.p & flags::ZERO != 0) {
                return;
            }
            self.chip.clock += jump;
            (cpu.pc, self.chip.open_bus) = (top, BACK);
        }
        let low = self.chip.iram[at as usize & (IRAM - 1)];
        let high = if wide { self.chip.iram[at as usize + 1 & (IRAM - 1)] } else { 0 };
        let left = until - self.chip.clock;
        if left <= 0 || !again(low | high == 0) {
            return;
        }
        // 整圈的一次跳過，剩下的不到一圈：一定會讀，時間還沒到才跳
        self.chip.clock += (left - 1) / (load + jump) * (load + jump) + load;
        cpu.load_a(u16::from_le_bytes([low, high]));
        (cpu.pc, self.chip.open_bus) = (top + 2, if wide { high } else { low });
        if self.chip.clock < until {
            self.chip.clock += jump;
            (cpu.pc, self.chip.open_bus) = (top, BACK);
        }
    }

    /// ROM 裡從這裡開始的四個位元組
    fn code(&self, bank: u8, pc: u16) -> Option<[u8; 4]> {
        if pc > 0xFFFC || bank < 0xC0 && (bank & 0x40 != 0 || pc < 0x8000) {
            return None;
        }
        let at = self.chip.rom_offset(bank, pc) as usize;
        self.outside.rom.get(at..at + 4)?.try_into().ok()
    }

    /// BW-RAM 換成一個位址一個點的樣子：在第幾個位元組、從第幾個位元開始、遮罩
    fn dot(&self, at: u32) -> (u32, u32, u8) {
        if self.chip.ports[0x3F] & 0x80 != 0 { (at >> 2, (at & 3) * 2, 3) } else { (at >> 1, (at & 1) * 4, 15) }
    }

    fn read_dot(&self, at: u32) -> Option<u8> {
        let (at, shift, mask) = self.dot(at);
        Some(self.outside.read_ram(at)? >> shift & mask)
    }

    fn write_dot(&mut self, at: u32, value: u8) {
        let (at, shift, mask) = self.dot(at);
        if let Some(old) = self.outside.read_ram(at) {
            self.outside.write_ram(at, old & !(mask << shift) | (value & mask) << shift);
        }
    }

    /// $6000–$7FFF 接到第幾個 8 KB，以及是不是一個位址一個點
    fn window(&self, addr: u16) -> (u32, bool) {
        let (port, inner) = (self.chip.ports[0x25] as u32, addr as u32 & 0x1FFF);
        if port & 0x80 != 0 { ((port & 0x7F) << 13 | inner, true) } else { ((port & 0x1F) << 13 | inner, false) }
    }
}

impl Bus for Side<'_, '_, '_> {
    #[inline]
    fn read(&mut self, addr: u32) -> u8 {
        let (bank, low) = ((addr >> 16) as u8, addr as u16);
        let mut clocks = CLOCK;
        let value = match (bank, low) {
            (0xC0..=0xFF, _) | (0x00..=0x3F | 0x80..=0xBF, 0x8000..) => Some(self.outside.read_rom(self.chip.rom_offset(bank, low))),
            (0x40..=0x7F, _) => {
                clocks = 2 * CLOCK;
                match bank {
                    0x40..=0x4F => self.outside.read_ram(addr & 0x0F_FFFF),
                    0x60..=0x6F => self.read_dot(addr & 0x0F_FFFF),
                    _ => None,
                }
            }
            (_, 0x0000..=0x07FF | 0x3000..=0x37FF) => Some(self.chip.iram[low as usize & (IRAM - 1)]),
            (_, 0x6000..) => {
                clocks = 2 * CLOCK;
                let (at, dots) = self.window(low);
                if dots { self.read_dot(at) } else { self.outside.read_ram(at) }
            }
            (_, 0x2200..=0x23FF) => self.chip.read(low, self.outside),
            _ => None,
        };
        self.chip.clock += clocks;
        self.chip.open_bus = value.unwrap_or(self.chip.open_bus);
        self.chip.open_bus
    }

    #[inline]
    fn write(&mut self, addr: u32, value: u8) {
        let (bank, low) = ((addr >> 16) as u8, addr as u16);
        self.chip.open_bus = value;
        match (bank, low) {
            (0xC0..=0xFF, _) | (0x00..=0x3F | 0x80..=0xBF, 0x8000..) => {}
            (0x40..=0x4F, _) => self.outside.write_ram(addr & 0x0F_FFFF, value),
            (0x60..=0x6F, _) => self.write_dot(addr & 0x0F_FFFF, value),
            (0x40..=0x7F, _) => {}
            (_, 0x0000..=0x07FF | 0x3000..=0x37FF) => self.chip.write_iram(low, value),
            (_, 0x6000..) => match self.window(low) {
                (at, true) => self.write_dot(at, value),
                (at, false) => self.outside.write_ram(at, value),
            },
            (_, 0x2200..=0x225F) if for_sa1(low) => self.chip.write(low, value, self.outside),
            _ => {}
        }
    }

    #[inline]
    fn idle(&mut self) {
        self.chip.clock += CLOCK;
    }

    /// 中斷一定跳去主處理器設定的位址
    fn vector(&mut self, at: u32) -> u16 {
        self.chip.clock += 2 * CLOCK;
        match at {
            0xFFEA | 0xFFFA => self.chip.word(0x05),
            0xFFEE | 0xFFFE => self.chip.word(0x07),
            _ => {
                let at = self.chip.rom_offset(0, at as u16);
                u16::from_le_bytes([self.outside.read_rom(at), self.outside.read_rom(at + 1)])
            }
        }
    }

    fn jumped_far(&mut self) {
        self.idle();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 一張 SA-1 的卡帶：4 MB 的 ROM、128 KB 的 BW-RAM，SA-1 還被按著沒開始跑
    struct Card {
        sa1: Sa1,
        rom: Vec<u8>,
        ram: Vec<u8>,
    }

    impl Card {
        fn new() -> Self {
            let rom = (0..0x40_0000).map(|at| (at ^ at >> 8 ^ (at >> 20) * 0x31) as u8).collect();
            Card { sa1: Sa1::new(), rom, ram: vec![0; 0x2_0000] }
        }

        /// 主處理器寫
        fn main(&mut self, writes: &[(u16, u8)]) {
            for (addr, value) in writes {
                self.sa1.write(*addr, *value, &mut Outside { rom: &self.rom, ram: &mut self.ram });
            }
        }

        fn side<T>(&mut self, act: impl FnOnce(&mut Side) -> T) -> T {
            act(&mut Side { chip: &mut self.sa1.chip, outside: &mut Outside { rom: &self.rom, ram: &mut self.ram } })
        }

        /// SA-1 自己寫
        fn own(&mut self, writes: &[(u32, u8)]) {
            self.side(|side| for (addr, value) in writes { side.write(*addr, *value) });
        }

        /// SA-1 自己讀 count 個位元組，低位在前。測試在外面看一眼，不算時間。
        fn read(&mut self, addr: u32, count: u32) -> u64 {
            let clock = self.sa1.chip.clock;
            let value = self.side(|side| (0..count).fold(0, |all, i| all | (side.read(addr + i) as u64) << (i * 8)));
            self.sa1.chip.clock = clock;
            value
        }

        fn run(&mut self, until: i32) {
            self.sa1.run(until, &mut Outside { rom: &self.rom, ram: &mut self.ram });
        }
    }

    #[test]
    fn both_processors_run_together_and_leave_each_other_messages() {
        let mut card = Card::new();
        let program = [
            0xA9, 0x80, 0x8D, 0x0A, 0x22, 0x58, // LDA #$80 / STA $220A 收通知 / CLI
            0xCB, 0x80, 0xFD, // loop: WAI / BRA loop
        ];
        let answer = [
            0xAD, 0x01, 0x23, 0x29, 0x0F, 0x8D, 0x00, 0x30, // 紙條寫什麼，抄到 $3000
            0xA9, 0x80, 0x8D, 0x0B, 0x22, 0xA9, 0x85, 0x8D, 0x09, 0x22, 0x40, // 收到了／回一張 5／RTI
        ];
        for (start, code) in [(0x3010, &program[..]), (0x3030, &answer[..])] {
            for (i, byte) in code.iter().enumerate() { card.main(&[(start + i as u16, *byte)]); }
        }
        card.main(&[(0x2201, 0x80), (0x2203, 0x10), (0x2204, 0x30), (0x2207, 0x30), (0x2208, 0x30)]);
        card.run(500);
        assert_eq!((card.sa1.cpu.waiting, card.sa1.chip.clock), (false, 500), "還被按著，只有時間過去");

        card.main(&[(0x2200, 0)]);
        card.run(1000);
        assert!(card.sa1.cpu.waiting && !card.sa1.chip.irq_to_main());
        assert!((1000..1010).contains(&card.sa1.chip.clock));

        card.main(&[(0x2200, 0x87)]);
        card.run(1200);
        assert_eq!(card.sa1.chip.iram[0], 7);
        assert_eq!(card.read(0x2300, 1), 0x85);
        assert!(card.sa1.chip.irq_to_main() && card.sa1.cpu.waiting);
        card.main(&[(0x2202, 0x80)]);
        assert!(!card.sa1.chip.irq_to_main());
        assert_eq!(card.read(0x2300, 1), 0x05, "收下通知，紙條還在");
    }

    /// 等待是直接算出來的，要和真的一圈一圈跑分不出來。只有寫在 ROM 裡的才用算的，
    /// 所以同一個程式放進 I-RAM 就是真的跑，兩邊每一步都要一樣。
    #[test]
    fn skipping_a_wait_ends_up_where_running_it_would() {
        const WAITED: u8 = 0x20;
        for (how, wide, dp) in [0xF0u8, 0xD0].into_iter().flat_map(|how| [(how, false, 0x3000u16), (how, true, 0x3000), (how, false, 0x0001), (how, true, 0x3001)]) {
            let again = if how == 0xF0 { 0x64 } else { 0xE6 };
            let program = [
                0x18, 0xFB, 0xF4, dp as u8, (dp >> 8) as u8, 0x2B, // CLC／XCE／PEA／PLD
                0xA9, 0x80, 0x8D, 0x0A, 0x22, 0x58, // LDA #$80／STA $220A 收通知／CLI
                if wide { 0xC2 } else { 0xE2 }, 0x20, // REP 或 SEP #$20
                0xA5, WAITED, how, BACK, // 等
                0xE6, 0x40, again, WAITED, 0x80, 0xF6, // 等到了幾次／STZ 或 INC 讓自己再等／BRA
            ];
            let answer = [0x48, 0x08, 0xE2, 0x20, 0xA9, 0x80, 0x8D, 0x0B, 0x22, 0x28, 0x68, 0xEE, 0x48, 0x30, 0x40]; // 收下通知／INC $3048／RTI
            let mut cards = [0x8100u16, 0x3100].map(|start| {
                let mut card = Card::new();
                card.rom[0x100..][..program.len()].copy_from_slice(&program);
                card.sa1.chip.iram[0x100..][..program.len()].copy_from_slice(&program);
                card.sa1.chip.iram[0x180..][..answer.len()].copy_from_slice(&answer);
                card.main(&[(0x2201, 0x80), (0x2203, start as u8), (0x2204, (start >> 8) as u8), (0x2207, 0x80), (0x2208, 0x31), (0x2200, 0)]);
                (card, start)
            });
            let waited = 0x3000 | (dp + WAITED as u16) & 0x7FF;
            let (mut until, mut seed, mut jumps) = (0, 1u32, 0);
            for step in 0..3000 {
                seed = seed.wrapping_mul(0x41C6_4E6D).wrapping_add(0x3039);
                let dice = seed >> 16;
                until += 1 + (dice & 63) as i32;
                let state = cards.each_mut().map(|(card, start)| {
                    if dice >> 6 & 7 == 0 { card.main(&[(waited + (dice >> 9 & 1) as u16, (dice >> 10 & 3) as u8 * 0x55)]); }
                    if dice >> 12 & 15 == 0 { card.main(&[(0x2200, 0x80)]); }
                    if step % 40 == 39 { card.sa1.chip.clock -= 1364; }
                    card.run(until - if step % 40 == 39 { 1364 } else { 0 });
                    let Sa1 { cpu, chip } = &card.sa1;
                    let pc = if cpu.pc >> 8 == *start >> 8 && (cpu.pc as u8) < 0x40 { cpu.pc - *start } else { cpu.pc };
                    (pc, cpu.a, cpu.p, cpu.sp, chip.clock, chip.open_bus, chip.timer, chip.to_sa1, chip.iram[..0x100].to_vec())
                });
                if step % 40 == 39 { until -= 1364; }
                assert_eq!(state[0], state[1], "{how:02X} {} 位元 DP={dp:04X} 第 {step} 步", if wide { 16 } else { 8 });

                // 真的有跳過，而且跳過之後沒有剩下要跑的
                let Card { sa1: Sa1 { cpu, chip }, rom, ram } = &mut cards[0].0;
                if cpu.pc == 0x810E && chip.to_sa1 == 0 && (chip.iram[waited as usize & 0x7FF] | if wide { chip.iram[waited as usize + 1 & 0x7FF] } else { 0 } == 0) == (how == 0xF0) {
                    let (mut cpu, mut chip) = (Cpu65816 { mask_next: None, ..*cpu }, chip.clone());
                    let far = chip.clock + 100_000;
                    Side { chip: &mut chip, outside: &mut Outside { rom, ram } }.skip_waiting(&mut cpu, far);
                    assert!((far..far + 12).contains(&chip.clock));
                    jumps += 1;
                }
            }
            let [woken, answered] = [dp as usize + 0x40, 0x48].map(|at| cards[0].0.sa1.chip.iram[at & 0x7FF]);
            assert!(jumps > 100 && woken > 0 && answered > 0, "{jumps} {woken} {answered}");
        }
    }

    #[test]
    fn each_side_only_reaches_its_own_registers() {
        let mut card = Card::new();
        card.main(&[(0x2209, 0x85), (0x2225, 3), (0x2224, 4)]);
        card.own(&[(0x2200, 0x00), (0x2224, 7), (0x2225, 6)]);
        let ports = &card.sa1.chip.ports;
        assert_eq!((ports[0x00], ports[0x09], ports[0x24], ports[0x25]), (0x20, 0, 4, 6));
        assert_eq!(card.sa1.chip.to_main, 0);
    }

    #[test]
    fn sa1_can_replace_the_main_processors_interrupt_vectors() {
        let mut card = Card::new();
        card.own(&[(0x220C, 0x34), (0x220D, 0x12), (0x220E, 0x78), (0x220F, 0x56), (0x2209, 0x10)]);
        assert_eq!([0xFFEA, 0xFFEE, 0xFFFC].map(|at| card.sa1.chip.main_vector(at)), [Some(0x1234), None, None]);
        card.own(&[(0x2209, 0x40)]);
        assert_eq!([0xFFFA, 0xFFFE].map(|at| card.sa1.chip.main_vector(at)), [None, Some(0x5678)]);
    }

    #[test]
    fn windows_choose_which_megabyte_and_which_save_memory() {
        let mut card = Card::new();
        let mut cart = Cartridge::new();
        (cart.rom, cart.sram_size) = (card.rom.clone(), card.ram.len());
        let places = |chip: &Chip, at: &[u32]| -> Vec<u32> {
            at.iter().map(|at| match chip.place(&cart, (at >> 16) as u8, *at as u16) {
                Place::Rom(at) => at,
                Place::SaveRam(at) => 0x8000_0000 | at,
                _ => u32::MAX,
            }).collect()
        };
        // 分成 $8000 一塊的（$00、$20、$80、$A0）和整塊的（$C0、$D0、$E0、$F0），一開始都是照順序
        let halves = [0x01_8123, 0x21_8123, 0x81_8123, 0xA1_8123];
        let whole = [0xC1_8123, 0xD1_8123, 0xE1_8123, 0xF1_8123];
        assert_eq!(places(&card.sa1.chip, &halves), [0x00_8123, 0x10_8123, 0x20_8123, 0x30_8123]);
        assert_eq!(places(&card.sa1.chip, &whole), [0x01_8123, 0x11_8123, 0x21_8123, 0x31_8123]);
        // 最高位元是 1，$8000 一塊的才跟著換
        card.main(&[(0x2220, 0x83), (0x2221, 0x02)]);
        assert_eq!(places(&card.sa1.chip, &halves), [0x30_8123, 0x10_8123, 0x20_8123, 0x30_8123]);
        assert_eq!(places(&card.sa1.chip, &whole), [0x31_8123, 0x21_8123, 0x21_8123, 0x31_8123]);
        assert_eq!(card.read(0x01_8123, 1), card.rom[0x30_8123] as u64, "SA-1 看到的 ROM 也一樣");

        card.main(&[(0x2224, 2)]);
        assert_eq!(places(&card.sa1.chip, &[0x00_6010, 0x80_7FFF, 0x41_2345, 0x50_0000]), [0x8000_4010, 0x8000_5FFF, 0x8001_2345, u32::MAX]);
        card.ram[0x6010] = 0x77;
        card.own(&[(0x2225, 3)]);
        assert_eq!((card.read(0x6010, 1), card.read(0x40_6010, 1)), (0x77, 0x77));
    }

    #[test]
    fn save_memory_can_be_seen_one_dot_per_address() {
        let mut card = Card::new();
        card.own(&[(0x60_0005, 0xFA), (0x60_0004, 0x03)]);
        assert_eq!((card.ram[2], card.read(0x60_0004, 2)), (0xA3, 0x0A03));
        // 兩個位元一個點
        card.own(&[(0x223F, 0x80), (0x60_0016, 0xFE)]);
        assert_eq!((card.ram[5], card.read(0x60_0016, 1)), (0x20, 2));
        // $6000 的窗口也可以這樣看
        card.own(&[(0x223F, 0), (0x2225, 0x81), (0x6003, 0x0C)]);
        assert_eq!(card.ram[0x1001], 0xC0);
    }

    #[test]
    fn multiplies_divides_and_adds_up() {
        let mut card = Card::new();
        let mut go = |how: u8, a: i16, b: u16| {
            let ([a, a_high], [b, b_high]) = (a.to_le_bytes(), b.to_le_bytes());
            card.own(&[(0x2250, how), (0x2251, a), (0x2252, a_high), (0x2253, b), (0x2254, b_high)]);
            (card.read(0x2306, 4) as u32, card.read(0x230A, 1), card.read(0x230B, 1))
        };
        assert_eq!(go(0, -300, 200).0 as i32, -60_000);
        assert_eq!(go(0, -300, -200i16 as u16).0, 60_000);
        // 商在低 16 位元，餘數在高 16 位元
        assert_eq!(go(1, 1000, 7).0, 6 << 16 | 142);
        assert_eq!(go(1, -7, 2).0, 1 << 16 | -4i16 as u16 as u32);
        assert_eq!(go(1, 5, 0xFFFF).0, 5 << 16);
        assert_eq!(go(1, 1234, 0).0, 0);
        // 寫 $2250 的時候歸零，之後一直加；一共 40 個位元
        go(2, 0, 0);
        let mut card = Card::new();
        card.own(&[(0x2250, 2)]);
        let mut add = |times: usize| {
            for _ in 0..times { card.own(&[(0x2251, 0xFF), (0x2252, 0x7F), (0x2253, 0xFF), (0x2254, 0x7F)]); }
            (card.read(0x2306, 5), card.read(0x230B, 1))
        };
        assert_eq!(add(1), (0x3FFF_0001, 0));
        assert_eq!(add(1023), (0xFF_FC00_0400, 0));
        assert_eq!(add(1), (0x00_3BFF_0401, 0x80));
    }

    #[test]
    fn reads_from_any_bit_of_the_rom() {
        let mut card = Card::new();
        card.rom[..4].copy_from_slice(&[0xA5, 0x3C, 0xFF, 0x00]);
        card.own(&[(0x2259, 0x00), (0x225A, 0x80), (0x225B, 0x00)]);
        assert_eq!(card.read(0x230C, 2), 0x3CA5);
        card.own(&[(0x2258, 4)]);
        assert_eq!([(); 2].map(|_| card.read(0x230C, 2)), [0xF3CA; 2], "往前 4 個位元，讀了不會動");
        // 往前 3 個，而且每次讀過都自動再往前
        card.own(&[(0x2258, 0x83)]);
        assert_eq!([(); 2].map(|_| card.read(0x230C, 2)), [0xFE79, 0x3FCF]);
        // 0 代表 16 個
        card.own(&[(0x225B, 0x00), (0x2258, 0)]);
        assert_eq!(card.read(0x230C, 2), 0x00FF);
    }

    #[test]
    fn copies_between_the_three_memories() {
        let mut card = Card::new();
        // ROM $C1:2345 開始 20 個 → I-RAM $0100，寫 $2236 就開始
        card.own(&[(0x2230, 0x80), (0x2238, 20), (0x2239, 0), (0x2232, 0x45), (0x2233, 0x23), (0x2234, 0xC1), (0x2235, 0x00), (0x2236, 0x01)]);
        assert_eq!(card.sa1.chip.iram[0x100..0x115], [&card.rom[0x1_2345..][..20], &[0]].concat());
        assert_eq!(card.read(0x2301, 1), 0x20, "做完會通知 SA-1");
        card.own(&[(0x220B, 0x20)]);
        assert_eq!(card.read(0x2301, 1), 0);
        // I-RAM $0100 → BW-RAM $1:0200，寫 $2237 才開始
        card.own(&[(0x2230, 0x86), (0x2232, 0x00), (0x2233, 0x01), (0x2234, 0), (0x2235, 0x00), (0x2236, 0x02)]);
        assert_eq!(card.ram[0x1_0200], 0);
        card.own(&[(0x2237, 0x01)]);
        assert_eq!(card.ram[0x1_0200..0x1_0214], card.rom[0x1_2345..][..20]);
        // BW-RAM → I-RAM
        card.own(&[(0x2230, 0x81), (0x2232, 0x02), (0x2233, 0x02), (0x2234, 0x01), (0x2235, 0x00), (0x2236, 0x04)]);
        assert_eq!(card.sa1.chip.iram[0x400..0x412], card.rom[0x1_2347..][..18]);
    }

    /// 64 個點拆成畫面晶片的格式，照定義一個點一個點放
    fn tile(dots: &[u8; 64], depth: usize) -> Vec<u8> {
        let mut out = vec![0; depth * 8];
        for (at, dot) in dots.iter().enumerate() {
            for layer in 0..depth {
                out[layer / 2 * 16 + at / 8 * 2 + layer % 2] |= (dot >> layer & 1) << (7 - at % 8);
            }
        }
        out
    }

    fn picture(seed: usize, depth: usize) -> [u8; 64] {
        std::array::from_fn(|i| ((i * 37 + seed * 101 + (i >> 3) * seed) % (1 << depth)) as u8)
    }

    #[test]
    fn dots_written_by_sa1_become_tiles() {
        for (depth, how) in [(8, 0), (4, 1), (2, 2)] {
            let mut card = Card::new();
            card.own(&[(0x2230, 0xA0), (0x2231, how), (0x2235, 0x07), (0x2236, 0x02)]);
            // 連續四張。兩張小圖的位置輪流用，所以要在下一輪之前讀走。
            for pair in 0..2 {
                let dots = [picture(pair * 2, depth), picture(pair * 2 + 1, depth)];
                for (at, dot) in dots.concat().iter().enumerate() { card.own(&[(0x2240 + at as u32 % 16, *dot)]); }
                let expected = [tile(&dots[0], depth), tile(&dots[1], depth)].concat();
                assert_eq!(card.sa1.chip.iram[0x200..][..depth * 16], expected, "{depth} 層，第 {pair} 對");
            }
        }
    }

    #[test]
    fn the_main_transfer_turns_a_bitmap_into_tiles() {
        for (depth, how) in [(8, 0), (4, 1), (2, 2)] {
            // 一排 4 張小圖，兩排
            let mut card = Card::new();
            let tiles: Vec<[u8; 64]> = (0..8).map(|n| picture(n, depth)).collect();
            for (n, dots) in tiles.iter().enumerate() {
                for (i, dot) in dots.iter().enumerate() {
                    let at = (n / 4 * 8 + i / 8) * 32 + n % 4 * 8 + i % 8;
                    card.ram[0x4000 + at * depth / 8] |= dot << (at * depth % 8);
                }
            }
            let outside = |card: &mut Card, from: u32, count: usize| {
                let Card { sa1, rom, ram } = card;
                sa1.chip.convert_for_dma(from, count, &Outside { rom, ram })
            };
            assert_eq!(outside(&mut card, 0x4000, 16), None, "沒有說要轉就照原樣搬");
            card.own(&[(0x2230, 0xB0), (0x2231, 2 << 2 | how), (0x2232, 0x00), (0x2233, 0x40), (0x2234, 0), (0x2235, 0), (0x2236, 0)]);
            assert_eq!(card.read(0x2300, 1), 0x20, "準備好了，通知主處理器來搬");
            let expected: Vec<u8> = tiles.iter().flat_map(|dots| tile(dots, depth)).collect();
            assert_eq!(outside(&mut card, 0x4000, expected.len()).unwrap(), expected, "{depth} 層");
            assert_eq!(outside(&mut card, 0x4000 + depth as u32 * 8 + 5, 100).unwrap(), expected[depth * 8 + 5..][..100], "從中間開始");
            card.main(&[(0x2231, 0x80)]);
            assert_eq!(outside(&mut card, 0x4000, 16), None);
        }
    }

    #[test]
    fn the_timer_calls_at_the_chosen_line_and_dot() {
        let mut card = Card::new();
        card.own(&[(0x2212, 100), (0x2213, 0), (0x2214, 2), (0x2215, 0), (0x2210, 3), (0x2211, 0)]);
        let raised = |card: &mut Card, until: i32| { card.run(until); card.read(0x2301, 1) & 0x40 != 0 };
        let at = 2 * 1364 + 100 * 4;
        assert_eq!([at - 1, at].map(|until| raised(&mut card, until)), [false, true]);
        assert_eq!((card.read(0x2302, 2), card.read(0x2304, 2)), (100, 2));
        // 收下之後，要再過一整張畫面才有下一次
        card.own(&[(0x220B, 0x40)]);
        let next = at + 262 * 1364;
        assert_eq!([next - 1, next].map(|until| raised(&mut card, until)), [false, true]);

        // 只看點的位置：每條線一次
        card.own(&[(0x2210, 1), (0x2211, 0), (0x220B, 0x40)]);
        let start = card.sa1.chip.clock;
        assert_eq!([399, 400].map(|passed| raised(&mut card, start + passed)), [false, true]);
        card.own(&[(0x220B, 0x40)]);
        assert_eq!([1364 + 399, 1364 + 400].map(|passed| raised(&mut card, start + passed)), [false, true]);
    }
}
