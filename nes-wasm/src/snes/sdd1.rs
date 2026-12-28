// ============================================================
// S-DD1：星海遊俠卡帶裡的解壓縮晶片（快打旋風 Zero 2 也用它）
// ============================================================
// 圖和地圖都壓縮過才放得進 ROM。遊戲先告訴晶片是哪個傳輸通道，再照平常的方式開始搬；晶片在中間攔下來，
// 處理器搬到的就是解開之後的內容。
//
//   $4800        哪些通道可以解壓縮
//   $4801        這一次要解壓縮的通道，搬完自動關掉
//   $4804–$4807  $C0、$D0、$E0、$F0 區各接到 ROM 的第幾個 1 MB
//
// 壓縮的方法：一次一個位元，先照左邊和上面的點猜它是 0 還是 1，只存「連續猜對幾次」。
// 越常猜對，一串就押得越長，最長一個位元代表 128 個點。
//
// 暫存器和解壓縮的規則：https://problemkaputt.de/fullsnes.htm 的 S-DD1 一節。
// ============================================================

use serde::{Deserialize, Serialize};

use super::board::Place;
use super::cartridge::Cartridge;

/// $4800–$4807。整個照樣存進存檔，欄位不能改。
#[derive(Clone, Serialize, Deserialize)]
pub struct Sdd1 {
    pub(super) ports: [u8; 8],
}

impl Sdd1 {
    pub fn new() -> Self {
        Sdd1 { ports: [0, 0, 0, 0, 0, 1, 2, 3] }
    }

    pub fn read(&self, addr: u16) -> u8 {
        self.ports[addr as usize & 7]
    }

    /// 回傳哪幾個區換了 ROM
    pub fn write(&mut self, addr: u16, value: u8) -> Option<u8> {
        let port = addr as usize & 7;
        self.ports[port] = value;
        (port >= 4).then(|| 0xC0 | (port as u8 & 3) << 4)
    }

    /// 這個通道要解壓縮嗎？問過就關掉。
    pub fn take_channel(&mut self, channel: usize) -> bool {
        let on = self.ports[0] & self.ports[1] & 1 << channel != 0;
        self.ports[1] &= !(1 << channel);
        on
    }

    pub(super) fn place(&self, cart: &Cartridge, bank: u8, addr: u16) -> Place {
        let (wide, low, addr) = (bank as u32, addr < 0x8000, addr as u32);
        let saves = cart.sram_size > 0;
        match bank {
            0x70..=0x7F if low && saves => Place::SaveRam((wide & 0x0F) << 15 | addr),
            0xA0..=0xBF if low && saves => Place::SaveRam(addr - 0x6000),
            0xC0..=0xFF => cart.rom_place((self.ports[4 + (bank as usize >> 4 & 3)] as u32 & 7) << 20 | (wide & 0x0F) << 16 | addr),
            0x60..=0x7F => cart.rom_place((wide - 0x60) << 16 | addr),
            0x00..=0x3F | 0x80..=0xBF if !low => cart.rom_place((wide & 0x3F) << 15 | addr & 0x7FFF),
            _ => Place::Nothing,
        }
    }
}

/// 猜的把握分 33 級：一次押幾個（2 的幾次方）、整串猜對之後換到哪一級、猜錯之後換到哪一級
const CODE_SIZE: [u8; 33] = [0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 0, 1, 2, 3, 4, 5, 6, 7];
const AFTER_RUN: [u8; 33] = [25, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 24, 26, 27, 28, 29, 30, 31, 32, 24];
const AFTER_MISS: [u8; 33] = [25, 1, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 1, 2, 4, 8, 12, 16, 18, 22];

/// 從 ROM 的某個位置開始，一次解開一個位元組
pub struct Unpacker<'a> {
    rom: &'a [u8],
    at: usize,
    input: u16,
    /// input 裡還有幾個沒用到的位元
    left: i32,
    /// 幾層的圖；0 是一個位元組一個點
    planes: usize,
    plane: usize,
    row: u8,
    /// 猜的時候看上面哪幾個點、左邊哪幾個點
    above: u16,
    beside: u16,
    /// 每一層最近解出來的位元
    history: [u16; 8],
    /// 32 種周圍的情況，各自的把握和猜的值
    level: [u8; 32],
    guess: [u8; 32],
    /// 每種長度的一串還剩幾個；最高位元是 1 代表這串全部猜對
    run: [u8; 8],
}

impl<'a> Unpacker<'a> {
    pub fn new(rom: &'a [u8], start: usize) -> Self {
        let mut unpacker = Unpacker {
            rom, at: start, input: 0, left: 5, planes: 0, plane: 0, row: 0, above: 0, beside: 1,
            history: [0; 8], level: [0; 32], guess: [0; 32], run: [0; 8],
        };
        let header = unpacker.next_input();
        unpacker.planes = [2, 8, 4, 0][header as usize >> 6];
        (unpacker.above, unpacker.beside) = [(0x1C0, 1), (0x180, 1), (0x0C0, 1), (0x180, 3)][header as usize >> 4 & 3];
        unpacker.input = (header as u16) << 11 | (unpacker.next_input() as u16) << 3;
        unpacker
    }

    fn next_input(&mut self) -> u8 {
        let value = self.rom.get(self.at).copied().unwrap_or(0);
        self.at += 1;
        value
    }

    pub fn next(&mut self) -> u8 {
        if self.planes == 0 {
            return (0..8).fold(0, |byte, plane| byte | self.bit(plane) << plane);
        }
        let plane = self.plane;
        if plane & 1 == 0 {
            // 兩層是交錯存的，一起解開
            for _ in 0..8 {
                self.bit(plane);
                self.bit(plane + 1);
            }
            self.plane += 1;
        } else {
            self.plane -= 1;
            self.row += 1;
            if self.row == 8 {
                self.row = 0;
                self.plane = (self.plane + 2) & (self.planes - 1);
            }
        }
        self.history[plane] as u8
    }

    fn bit(&mut self, plane: usize) -> u8 {
        let history = self.history[plane];
        let context = (plane & 1) << 4 | (history & self.above) as usize >> 5 | (history & self.beside) as usize;
        let level = self.level[context] as usize;
        let size = CODE_SIZE[level] as usize;
        if self.run[size] & 0x7F == 0 {
            self.run[size] = self.next_run(size as u32);
        }
        self.run[size] = self.run[size].wrapping_sub(1);
        let mut bit = self.guess[context];
        if self.run[size] == 0 {
            self.level[context] = AFTER_MISS[level];
            bit ^= 1;
            if level < 2 {
                self.guess[context] = bit;
            }
        } else if self.run[size] == 0x80 {
            self.level[context] = AFTER_RUN[level];
        }
        self.history[plane] = history << 1 | bit as u16;
        bit
    }

    /// 下一串有多長。第一個位元是 0 代表整串都猜對，否則後面幾個位元是第幾個猜錯。
    fn next_run(&mut self, size: u32) -> u8 {
        if self.left == 0 {
            self.input |= self.next_input() as u16;
            self.left = 8;
        }
        self.input <<= 1;
        self.left -= 1;
        if self.input & 0x8000 == 0 {
            return 0x80u8.wrapping_add(1u8 << size);
        }
        let code = (self.input >> 8) as u8 & 0x7F | 0x7F >> size;
        self.input <<= size;
        self.left -= size as i32;
        if self.left < 0 {
            self.input |= (self.next_input() as u16) << -self.left;
            self.left += 8;
        }
        128 - (code.reverse_bits() >> 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 64 份亂數當作壓縮資料，16 種開頭都有。期望值是 Snes9x 解同樣內容的結果。
    #[test]
    fn unpacks_like_the_reference_for_every_kind_of_data() {
        let mut seed = 1u32;
        let mut random = move || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        let mut sum = 0x811C_9DC5u32;
        for kind in 0..64u8 {
            let mut packed: Vec<u8> = (0..4096).map(|_| random() as u8 & if kind >= 32 { random() as u8 } else { 0xFF }).collect();
            packed[0] = kind << 4 | packed[0] & 15;
            let mut unpacker = Unpacker::new(&packed, 0);
            for _ in 0..2048 {
                sum = (sum ^ unpacker.next() as u32).wrapping_mul(0x0100_0193);
            }
        }
        assert_eq!(sum, 0xDC6D_B88E);
    }

    #[test]
    fn only_the_chosen_channel_is_unpacked_and_only_once() {
        let mut chip = Sdd1::new();
        chip.write(0x4800, 0b0110);
        chip.write(0x4801, 0b1011);
        assert_eq!([0, 1, 1, 2].map(|channel| chip.take_channel(channel)), [false, true, false, false]);
        assert_eq!((chip.read(0x4800), chip.read(0x4801)), (0b0110, 0b1000));
    }

    #[test]
    fn four_windows_choose_their_own_megabyte() {
        let mut cart = Cartridge::new();
        (cart.rom, cart.sram_size) = (vec![0; 0x60_0000], 0x2000);
        let mut chip = Sdd1::new();
        assert_eq!(chip.write(0x4806, 5), Some(0xE0));
        assert_eq!(chip.write(0x4801, 0), None);
        let place = |bank, addr| match chip.place(&cart, bank, addr) {
            Place::Rom(at) => at as i64,
            Place::SaveRam(at) => -1 - at as i64,
            _ => i64::MIN,
        };
        assert_eq!([0xC1, 0xD1, 0xE1, 0xF1].map(|bank| place(bank, 0x2345)), [0x01_2345, 0x11_2345, 0x51_2345, 0x31_2345]);
        assert_eq!([place(0x02, 0x8123), place(0x82, 0x8123), place(0x72, 0x9000)], [0x01_0123, 0x01_0123, 0x12_9000]);
        assert_eq!([place(0x70, 0x0010), place(0xA0, 0x6010), place(0x00, 0x6010)], [-0x11, -0x11, i64::MIN]);
    }
}
