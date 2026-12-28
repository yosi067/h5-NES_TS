// ============================================================
// SPC7110：天外魔境 ZERO 卡帶裡的解壓縮晶片（桃太郎電鐵 HAPPY、超級強力聯盟 4 也用它）
// ============================================================
// ROM 的前 1 MB 是程式，後面全是資料，資料大多壓縮過。晶片做四件事：
//
//   $4800–$480C  解壓縮。寫 $4806 開始，之後每讀一次 $4800（或 $50 區）就給下一個位元組
//   $4810–$481A  直接讀資料 ROM 的任何一個位元組，讀完自動往前
//   $4820–$482F  16×16 乘法、32÷16 除法
//   $4830–$4834  存檔能不能寫；$D0、$E0、$F0 區各接到資料 ROM 的第幾個 1 MB
//   $4840–$4842  時鐘（只有天外魔境 ZERO 有，在 rtc4513.rs）
//
// 壓縮的方法是算術編碼：每個位元先照周圍的點猜，猜得越準、佔的位置越少。圖的部分不是存顏色編號，
// 是存「左邊、上面、左上那幾個點最近用過的顏色」裡的第幾個。
//
// 暫存器和解壓縮的規則：https://problemkaputt.de/fullsnes.htm 的 SPC7110 一節。
// ============================================================

use serde::{Deserialize, Serialize};

use super::board::Place;
use super::cartridge::Cartridge;
use super::rtc4513::Rtc4513;

const MEGABYTE: u32 = 0x10_0000;

/// 整個照樣存進存檔，欄位不能改（包括 Unpacker 和 Rtc4513）
#[derive(Clone, Serialize, Deserialize)]
pub struct Spc7110 {
    /// $4801–$4803、$4804：壓縮資料的目錄在哪裡、要第幾項
    pub(super) directory: u32,
    pub(super) entry: u8,
    /// $4805/$4806：前面要跳過幾個（單位隨壓縮法不同）
    pub(super) skip: u16,
    /// $4809/$480A：每讀一個位元組就減 1
    pub(super) length: u16,
    /// $4807、$4808、$480B：沒有作用，但寫什麼就讀到什麼
    pub(super) spare: [u8; 3],
    pub(super) unpacked: bool,
    unpacker: Unpacker,

    /// $4811–$4813、$4814/$4815、$4816/$4817、$4818
    pub(super) pointer: u32,
    pub(super) offset: u16,
    pub(super) step: u16,
    pub(super) mode: u8,
    /// $4811–$4813 都寫過，才讀得到東西
    pub(super) pointer_set: u8,
    /// 換了模式之後，$4814、$4815 是不是都寫過
    pub(super) offset_set: u8,

    /// $4820–$482F
    pub(super) math: [u8; 16],
    /// $4830–$4834
    pub(super) layout: [u8; 5],
    pub clock: Option<Rtc4513>,
}

impl Spc7110 {
    pub fn new(clock: bool) -> Self {
        Spc7110 {
            directory: 0, entry: 0, skip: 0, length: 0, spare: [0; 3], unpacked: false, unpacker: Unpacker::idle(),
            pointer: 0, offset: 0, step: 0, mode: 0, pointer_set: 0, offset_set: 0,
            math: [0; 16], layout: [0, 0, 1, 2, 0], clock: clock.then(Rtc4513::new),
        }
    }

    pub fn saves_locked(&self) -> bool {
        self.layout[0] & 0x80 == 0
    }

    /// 資料 ROM 的位址換成整個 ROM 的位置
    fn data_at(rom: &[u8], addr: u32) -> u32 {
        // 7 MB 的是後來加過內容的，最後 1 MB 接在 $40 區，不算資料
        let size = rom.len() as u32 - if rom.len() as u32 > 5 * MEGABYTE { 2 * MEGABYTE } else { MEGABYTE };
        MEGABYTE + addr % size.max(1)
    }

    fn data(rom: &[u8], addr: u32) -> u8 {
        rom.get(Self::data_at(rom, addr) as usize).copied().unwrap_or(0)
    }

    pub(super) fn place(&self, cart: &Cartridge, bank: u8, addr: u16) -> Place {
        let (inner, addr) = ((bank as u32 & 0x0F) << 16, addr as u32);
        match bank {
            0x00 | 0x30 if addr < 0x8000 && cart.sram_size > 0 => Place::SaveRam(addr - 0x6000),
            0x00..=0x0F | 0x80..=0x8F if addr >= 0x8000 => cart.rom_place(inner | addr),
            0xC0..=0xCF => cart.rom_place(inner | addr),
            0xD0..=0xFF => {
                let window = self.layout[(bank as usize >> 4) - 0x0C] as u32 & 7;
                Place::Rom(Self::data_at(&cart.rom, window * MEGABYTE) + (inner | addr))
            }
            0x40..=0x4F if cart.rom.len() as u32 > 6 * MEGABYTE => cart.rom_place(6 * MEGABYTE + (inner | addr)),
            0x50 => Place::Unpacked,
            _ => Place::Nothing,
        }
    }

    // === $4800–$4842 ===

    pub fn read(&mut self, addr: u16, rom: &[u8]) -> Option<u8> {
        let byte = |value: u32, first: u16| (value >> ((addr - first) * 8)) as u8;
        Some(match addr {
            0x4800 => {
                self.length = self.length.wrapping_sub(1);
                self.unpacker.next(rom)
            }
            0x4801..=0x4803 => byte(self.directory, 0x4801),
            0x4804 => self.entry,
            0x4805 | 0x4806 => byte(self.skip as u32, 0x4805),
            0x4807 | 0x4808 => self.spare[addr as usize - 0x4807],
            0x4809 | 0x480A => byte(self.length as u32, 0x4809),
            0x480B => self.spare[2],
            0x480C => (std::mem::take(&mut self.unpacked) as u8) << 7,

            0x4810 | 0x481A if self.pointer_set != 7 => 0,
            0x4810 => {
                let value = Self::data(rom, if self.mode & 2 != 0 { self.pointer.wrapping_add(self.wide_offset()) } else { self.pointer });
                let step = match self.mode & 5 {
                    1 => self.step as u32,
                    5 => self.step as i16 as u32,
                    _ => 1,
                };
                if self.mode & 0x10 != 0 {
                    self.offset = self.offset.wrapping_add(step as u16);
                } else {
                    self.move_pointer(step);
                }
                value
            }
            0x4811..=0x4813 => byte(self.pointer, 0x4811),
            0x4814 | 0x4815 => byte(self.offset as u32, 0x4814),
            0x4816 | 0x4817 => byte(self.step as u32, 0x4816),
            0x4818 => self.mode,
            0x481A => {
                let value = Self::data(rom, self.pointer.wrapping_add(self.wide_offset()));
                if self.mode & 0x60 == 0x60 {
                    self.move_pointer(self.wide_offset());
                }
                value
            }

            // 算完的旗標讀過就清掉
            0x482F => std::mem::take(&mut self.math[15]),
            0x4820..=0x482E => self.math[addr as usize & 15],
            0x4830..=0x4834 => self.layout[addr as usize - 0x4830],
            0x4840..=0x4842 => self.clock.as_mut()?.read(addr),
            _ => return None,
        })
    }

    /// 回傳哪一個區換了 ROM
    pub fn write(&mut self, addr: u16, value: u8, rom: &[u8]) -> Option<u8> {
        let set = |old: u32, first: u16| {
            let shift = (addr - first) * 8;
            old & !(0xFF << shift) | (value as u32) << shift
        };
        match addr {
            0x4801..=0x4803 => self.directory = set(self.directory, 0x4801),
            0x4804 => self.entry = value,
            0x4805 | 0x4806 => {
                self.skip = set(self.skip as u32, 0x4805) as u16;
                if addr == 0x4806 {
                    self.start_unpacking(rom);
                }
            }
            0x4807 | 0x4808 => self.spare[addr as usize - 0x4807] = value,
            0x4809 | 0x480A => self.length = set(self.length as u32, 0x4809) as u16,
            0x480B => self.spare[2] = value,

            0x4811..=0x4813 => {
                self.pointer = set(self.pointer, 0x4811);
                self.pointer_set |= 1 << (addr - 0x4811);
            }
            0x4814 | 0x4815 => {
                self.offset = set(self.offset as u32, 0x4814) as u16;
                self.offset_set |= 1 << (addr - 0x4814);
                if self.offset_set == 3 {
                    match self.mode & 0x72 {
                        0x22 => self.move_pointer(if self.mode & 8 != 0 { self.offset as i8 as u32 } else { self.offset as u32 & 0xFF }),
                        0x42 => self.move_pointer(self.wide_offset()),
                        _ => {}
                    }
                }
            }
            0x4816 | 0x4817 => self.step = set(self.step as u32, 0x4816) as u16,
            0x4818 if self.pointer_set == 7 => (self.mode, self.offset_set) = (value, 0),

            0x4820..=0x4827 => {
                self.math[addr as usize & 15] = value;
                match addr {
                    0x4825 => self.multiply(),
                    0x4827 => self.divide(),
                    _ => {}
                }
            }
            0x482E => {
                self.math[..14].fill(0);
                self.math[14] = value;
            }
            0x4830..=0x4834 => {
                self.layout[addr as usize - 0x4830] = value;
                return matches!(addr, 0x4831..=0x4833).then(|| 0xD0 + ((addr as u8 & 3) - 1) * 0x10);
            }
            0x4840..=0x4842 => if let Some(clock) = &mut self.clock { clock.write(addr, value) },
            _ => {}
        }
        None
    }

    fn wide_offset(&self) -> u32 {
        if self.mode & 8 != 0 { self.offset as i16 as u32 } else { self.offset as u32 }
    }

    fn move_pointer(&mut self, by: u32) {
        self.pointer = self.pointer.wrapping_add(by) & 0xFF_FFFF;
    }

    // === 乘除法。$482E 的最低位元決定有沒有正負號 ===

    fn word(&self, at: usize) -> u16 {
        u16::from_le_bytes([self.math[at], self.math[at + 1]])
    }

    fn finish_math(&mut self, result: u32) {
        self.math[8..12].copy_from_slice(&result.to_le_bytes());
        self.math[15] = 0x80;
    }

    fn multiply(&mut self) {
        let (a, b) = (self.word(0), self.word(4));
        self.finish_math(if self.math[14] & 1 != 0 { (a as i16 as i32 * b as i16 as i32) as u32 } else { a as u32 * b as u32 });
    }

    /// 除以 0：商是 0，餘數是被除數的低 16 位元
    fn divide(&mut self) {
        let (number, by) = ((self.word(2) as u32) << 16 | self.word(0) as u32, self.word(6));
        let (result, rest) = match by {
            0 => (0, number),
            _ if self.math[14] & 1 != 0 => {
                let (number, by) = (number as i32, by as i16 as i32);
                (number.wrapping_div(by) as u32, number.wrapping_rem(by) as u32)
            }
            _ => (number / by as u32, number % by as u32),
        };
        self.math[12..14].copy_from_slice(&(rest as u16).to_le_bytes());
        self.finish_math(result);
    }

    // === 解壓縮 ===

    fn start_unpacking(&mut self, rom: &[u8]) {
        self.unpacker = self.packed(rom);
        for _ in 0..(self.skip as u32) << self.unpacker.mode.min(2) {
            self.unpacker.next(rom);
        }
        self.unpacked = true;
    }

    /// 目錄的每一項是 4 個位元組：壓縮法，然後是壓縮資料的位址（高位在前）
    fn packed(&self, rom: &[u8]) -> Unpacker {
        let at = self.directory.wrapping_add(self.entry as u32 * 4);
        let [mode, high, middle, low] = [0, 1, 2, 3].map(|i| Self::data(rom, at.wrapping_add(i)));
        Unpacker::new(rom, mode, u32::from_be_bytes([0, high, middle, low]))
    }

    /// Snes9x 的存檔沒有寫解到第幾個，只有：讀到壓縮資料的哪裡（input）；最後解出來的 64 個位元組，
    /// 繞著圈放（recent），下一個要放在第 next 格，還有 left 個沒被遊戲拿走。重解一次，找回那個地方。
    pub(super) fn resume_unpacking(&mut self, rom: &[u8], input: u32, recent: &[u8], next: usize, left: usize) {
        let mut unpacker = self.packed(rom);
        let mut ring = [0; 64];
        // 最多跳過 256 KB 再給 64 KB
        for count in 0..0x5_0000usize {
            let known = count.min(64);
            // 對方一用完就先讀下一個位元組，我們要用才讀
            let read = unpacker.at + (unpacker.left == 0) as u32;
            if count % 64 == next && read == input && ring[..known] == recent[..known] {
                self.unpacker = self.packed(rom);
                for _ in left..count {
                    self.unpacker.next(rom);
                }
                return;
            }
            ring[count % 64] = unpacker.next(rom);
        }
    }

    /// 傳輸從 $4800 或 $50 區搬資料：一次拿 count 個
    pub fn take(&mut self, count: usize, rom: &[u8]) -> Vec<u8> {
        self.length = self.length.wrapping_sub(count as u16);
        (0..count).map(|_| self.unpacker.next(rom)).collect()
    }
}

/// 猜的把握分 53 級：猜錯佔多少位置、猜錯之後換到哪一級、猜對之後換到哪一級
const CHANCE: [u8; 53] = [
    90, 37, 17, 8, 3, 1, 90, 63, 44, 32, 23, 17, 12, 9, 7, 5, 4, 3, 2, 90, 72, 58, 46, 38, 31, 25, 21,
    17, 14, 11, 9, 8, 7, 5, 4, 4, 3, 2, 2, 88, 77, 67, 59, 52, 46, 41, 37, 86, 79, 71, 65, 60, 55,
];
const AFTER_MISS: [u8; 53] = [
    1, 6, 8, 10, 12, 15, 7, 19, 21, 22, 23, 25, 26, 28, 29, 31, 32, 34, 35, 20, 39, 40, 42, 44, 45, 46, 25,
    26, 26, 27, 28, 29, 30, 31, 33, 33, 34, 35, 36, 39, 47, 48, 49, 50, 51, 44, 45, 47, 47, 48, 49, 50, 51,
];
const AFTER_HIT: [u8; 53] = [
    1, 2, 3, 4, 5, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 5, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 5, 40, 41, 42, 43, 44, 45, 46, 24, 48, 49, 50, 51, 52, 43,
];
/// 16 色的第四個位元用哪一種情況
const LAST_BIT: [usize; 15] = [0, 0, 0, 15, 17, 19, 21, 23, 25, 25, 25, 25, 25, 27, 29];

/// 欄位就是存檔格式，不能改
#[derive(Clone, Serialize, Deserialize)]
struct Unpacker {
    /// 0 一般資料、1 四色的圖、2 十六色的圖，其他是沒在解
    mode: u8,
    /// 下一個壓縮過的位元組在資料 ROM 的哪裡
    at: u32,
    value: u16,
    /// value 裡還有幾個沒用到的位元
    left: u8,
    range: u8,
    /// 32 種周圍的情況，各自的把握和猜的值
    level: [u8; 32],
    guess: [u8; 32],
    /// 最近用過的顏色，越近的越前面
    colors: [u8; 16],
    /// 最近解出來的點
    dots: u32,
    above_left: u8,
    /// 這張 8×8 的圖吐出第幾個位元組，以及先解好、等一下才輪到的
    index: u8,
    waiting: [u8; 17],
}

impl Unpacker {
    fn idle() -> Self {
        Unpacker {
            mode: 0xFF, at: 0, value: 0, left: 0, range: 255, level: [0; 32], guess: [0; 32],
            colors: std::array::from_fn(|i| i as u8), dots: 0, above_left: 0, index: 0, waiting: [0; 17],
        }
    }

    fn new(rom: &[u8], mode: u8, start: u32) -> Self {
        let mut unpacker = Unpacker { mode, at: start, ..Self::idle() };
        unpacker.value = (unpacker.input(rom) as u16) << 8;
        unpacker
    }

    fn input(&mut self, rom: &[u8]) -> u8 {
        let value = Spc7110::data(rom, self.at);
        self.at = self.at.wrapping_add(1);
        value
    }

    fn next(&mut self, rom: &[u8]) -> u8 {
        match self.mode {
            0 => self.next_byte(rom),
            1 => self.next_of_picture::<2>(rom),
            2 => self.next_of_picture::<4>(rom),
            _ => 0,
        }
    }

    /// 一個位元組分兩半，每一半的四個位元各看前面解出來的幾個位元
    fn next_byte(&mut self, rom: &[u8]) -> u8 {
        for half in [0, 15] {
            let mut code = 0;
            for before in [0, 1, 3, 7] {
                code = self.bit(rom, half + before + code as usize, code);
            }
            self.dots = self.dots << 4 | (self.dots >> 12 ^ code as u32) & 15;
        }
        self.dots as u8
    }

    /// 圖是一排一排解開的。四色的每排兩層，剛好照順序吐出去；十六色的第三、四層要等前兩層的八排都吐完。
    fn next_of_picture<const DEPTH: u32>(&mut self, rom: &[u8]) -> u8 {
        let index = self.index as usize;
        self.index = (self.index + 1) % (DEPTH as u8 * 8);
        if index >= 16 {
            return self.waiting[index - 16];
        }
        if index & 1 == 1 {
            return self.waiting[16];
        }
        for _ in 0..8 {
            self.dot::<DEPTH>(rom);
        }
        // 每個點的位元拆到各層去，最左邊的點在最高位元
        let layer = |bit: u32| (0..8).fold(0, |row, x| row | ((self.dots >> (x * DEPTH + bit)) as u8 & 1) << x);
        let (first, second) = (layer(DEPTH - 1), layer(DEPTH - 2));
        if DEPTH == 4 {
            (self.waiting[index], self.waiting[index + 1]) = (layer(1), layer(0));
        }
        self.waiting[16] = second;
        first
    }

    /// 解一個點。先看左邊、上面、左上三個點像不像，再解出它是「最近用過的顏色」裡的第幾個。
    fn dot<const DEPTH: u32>(&mut self, rom: &[u8]) {
        let mask = (1 << DEPTH) - 1;
        // 四色的圖看的是再左邊一個點
        let left = (self.dots >> if DEPTH == 2 { 2 } else { 0 } & mask) as u8;
        let above = (self.dots >> (7 * DEPTH) & mask) as u8;
        let corner = std::mem::replace(&mut self.above_left, above);
        let around = match (left == above, above == corner, left == corner) {
            (true, true, _) => 0,
            (true, ..) => 1,
            (_, true, _) => 2,
            (.., true) => 3,
            _ => 4,
        };
        let which = if DEPTH == 2 {
            let first = self.bit(rom, around, 0);
            self.bit(rom, around * 2 + 5 + first as usize, first)
        } else {
            let first = self.bit(rom, 0, 0);
            let second = self.bit(rom, 1 + first as usize, first);
            let case = if first == 1 { second as usize + 11 } else { around + 3 + second as usize * 5 };
            let third = self.bit(rom, case, second);
            self.bit(rom, LAST_BIT[case] + (third as usize & 1), third)
        };
        let to_front = |colors: &mut [u8; 16], color: u8| {
            let at = colors.iter().position(|c| *c == color).unwrap_or(0);
            colors[..=at].rotate_right(1);
        };
        to_front(&mut self.colors, left);
        let mut order = self.colors;
        for color in [corner, above, left] {
            to_front(&mut order, color);
        }
        self.dots = self.dots << DEPTH | order[which as usize] as u32;
    }

    /// 解一個位元，接在 code 後面。which 是現在屬於哪一種情況。
    fn bit(&mut self, rom: &[u8], which: usize, code: u8) -> u8 {
        let level = self.level[which] as usize;
        let mut code = code << 1 ^ self.guess[which];
        self.range -= CHANCE[level];
        if (self.value >> 8) as u8 > self.range {
            self.value -= (self.range as u16 + 1) << 8;
            self.range = CHANCE[level] - 1;
            if self.range > 79 {
                self.guess[which] ^= 1;
            }
            code ^= 1;
            self.level[which] = AFTER_MISS[level];
        } else if self.range <= 126 {
            self.level[which] = AFTER_HIT[level];
        }
        while self.range <= 126 {
            if self.left == 0 {
                self.value |= self.input(rom) as u16;
                self.left = 8;
            }
            self.range = self.range << 1 | 1;
            self.value <<= 1;
            self.left -= 1;
        }
        code
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT: &[u8; 64] = b"Test123.ABCDABCDAAAAAAAAaaaabbbbccccdddd7654321076543210.Test123";
    /// 上面那段文字用三種方法壓縮的結果（規格文件附的例子）
    const PACKED: [&str; 3] = [
        "68 91 36 15 F8 BF 42 35 2F 67 3D B7 AA 05 B4 F7 70 7A 26 20 EA 58 2C 09 61 00 C5 00 8C 6F FF D1 42 9D EE 7F 72 87 DF D6 5F 92 65 00 00",
        "4B F6 80 1E 3A 4C 42 6C DA 16 0F C6 44 ED 64 10 77 AF 50 00 05 C0 01 27 22 B0 83 51 05 32 4A 1E 74 93 08 76 07 E5 32 12 B4 99 9E 55 A3 F8 00",
        "13 B3 27 A6 F4 5C D8 ED 6C 6D F8 76 80 A7 87 20 39 4B 37 1A CC 3F E4 3D BE 65 2D 89 7E 0B 0A D3 46 D5 0C 1F D3 81 F3 AD DD E8 5C C0 BD 62 AA CB F8 B5 38 00",
    ];

    /// 程式 1 MB，資料 1 MB：目錄在開頭，三份壓縮資料放在 $000100、$000200、$000300
    fn cartridge() -> Vec<u8> {
        let mut rom = vec![0u8; 0x20_0000];
        for (mode, packed) in PACKED.iter().enumerate() {
            rom[0x10_0000 + mode * 4..][..4].copy_from_slice(&[mode as u8, 0, mode as u8 + 1, 0]);
            for (i, byte) in packed.split(' ').enumerate() {
                rom[0x10_0100 + mode * 0x100 + i] = u8::from_str_radix(byte, 16).unwrap();
            }
        }
        rom
    }

    fn send(chip: &mut Spc7110, rom: &[u8], writes: &[(u16, u8)]) {
        for (addr, value) in writes { chip.write(*addr, *value, rom); }
    }

    #[test]
    fn unpacks_the_examples_from_the_documentation() {
        let rom = cartridge();
        for mode in 0..3u8 {
            let mut chip = Spc7110::new(false);
            send(&mut chip, &rom, &[(0x4804, mode), (0x4809, 64), (0x4806, 0)]);
            assert_eq!((chip.read(0x480C, &rom), chip.read(0x480C, &rom)), (Some(0x80), Some(0)));
            let text: Vec<u8> = (0..64).map(|_| chip.read(0x4800, &rom).unwrap()).collect();
            assert_eq!(String::from_utf8_lossy(&text), String::from_utf8_lossy(TEXT), "壓縮法 {mode}");
            assert_eq!(chip.read(0x4809, &rom), Some(0));

            // 從中間開始：單位是 1、2、4 個位元組。存檔再讀回來也要接得上。
            send(&mut chip, &rom, &[(0x4805, 5), (0x4806, 0)]);
            chip.read(0x4800, &rom);
            let mut chip: Spc7110 = bincode::deserialize(&bincode::serialize(&chip).unwrap()).unwrap();
            assert_eq!(chip.take(8, &rom), TEXT[(5 << mode) + 1..][..8]);
        }
    }

    #[test]
    fn reads_any_byte_of_the_data() {
        let mut rom = vec![0u8; 0x20_0000];
        for (i, byte) in rom[0x10_0000..].iter_mut().enumerate() { *byte = (i ^ i >> 8) as u8; }
        let mut chip = Spc7110::new(false);
        let at = |i: usize| Some((i ^ i >> 8) as u8);
        send(&mut chip, &rom, &[(0x4811, 0x34), (0x4812, 0x12)]);
        assert_eq!(chip.read(0x4810, &rom), Some(0), "位址還沒寫完");
        chip.write(0x4813, 0, &rom);
        assert_eq!([(); 3].map(|_| chip.read(0x4810, &rom)), [at(0x1234), at(0x1235), at(0x1236)]);

        // 一次跳 -2 個
        send(&mut chip, &rom, &[(0x4818, 5), (0x4816, 0xFE), (0x4817, 0xFF)]);
        assert_eq!([(); 2].map(|_| chip.read(0x4810, &rom)), [at(0x1237), at(0x1235)]);
        assert_eq!([0x4811, 0x4812, 0x4813].map(|a| chip.read(a, &rom)), [Some(0x33), Some(0x12), Some(0)]);

        // 加上另外一個位移再讀
        send(&mut chip, &rom, &[(0x4814, 0x10), (0x4815, 0)]);
        assert_eq!(chip.read(0x481A, &rom), at(0x1243));
    }

    #[test]
    fn multiplies_and_divides_with_and_without_signs() {
        let mut chip = Spc7110::new(false);
        let mut go = |signed: u8, number: u32, by: u16, start: u16| {
            chip.write(0x482E, signed, &[]);
            for (i, byte) in number.to_le_bytes().into_iter().enumerate() { chip.write(0x4820 + i as u16, byte, &[]); }
            for (i, byte) in by.to_le_bytes().into_iter().enumerate() { chip.write(start + i as u16, byte, &[]); }
            assert_eq!((chip.read(0x482F, &[]), chip.read(0x482F, &[])), (Some(0x80), Some(0)));
            let mut word = |at: u16| chip.read(at, &[]).unwrap() as u32 | (chip.read(at + 1, &[]).unwrap() as u32) << 8;
            (word(0x4828) | word(0x482A) << 16, word(0x482C))
        };
        assert_eq!(go(0, 0xFFFF, 0xFFFF, 0x4824).0, 0xFFFE_0001);
        assert_eq!(go(1, 0xFFFF, 2, 0x4824).0, -2i32 as u32);
        assert_eq!(go(0, 1_000_003, 10, 0x4826), (100_000, 3));
        assert_eq!(go(1, -100_003i32 as u32, 10, 0x4826), (-10_000i32 as u32, 0xFFFD));
        assert_eq!(go(0, 0x1234_5678, 0, 0x4826), (0, 0x5678));
        assert_eq!(go(1, 0x8000_0000, 0xFFFF, 0x4826).1, 0);
    }
}
