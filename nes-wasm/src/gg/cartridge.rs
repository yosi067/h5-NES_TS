// ============================================================
// 卡帶：遊戲內容、換頁和電池記憶體
// ============================================================
// 處理器只看得到 48 KB 的卡帶，大一點的遊戲要靠卡帶上的換頁電路輪流露出不同的部分：
//   Sega         寫 $FFFC–$FFFF。最前面 1 KB 固定，換頁時中斷程式才不會不見
//   Codemasters  寫 $0000、$4000、$8000
//   韓國製       寫 $A000，只換最後 16 KB
// 換好的結果存成一張「每 1 KB 對應到哪裡」的表，讀的時候查表就好。
// ============================================================

const PAGE: usize = 0x4000;
/// 表裡的記號：這 1 KB 是電池記憶體，不是遊戲內容
const BATTERY: u32 = 1 << 31;
/// 表裡的記號：這 1 KB 沒有接東西，讀到 $FF
const NOTHING: u32 = 1 << 30;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum MapperType {
    /// 48 KB 以下，直接接上去
    None,
    Sega,
    Codemasters,
    Korean,
}

pub struct Cartridge {
    pub rom: Vec<u8>,
    /// 電池記憶體，固定 32 KB（電池存檔的格式）
    pub ram: Vec<u8>,
    pub mapper: MapperType,
    /// 三個 16 KB 視窗的頁碼，照遊戲寫的原樣存
    pub page: [u8; 3],
    /// $FFFC：電池記憶體的開關
    pub ram_control: u8,
    /// 0000–BFFF 每 1 KB 一格
    map: [u32; 48],
}

impl Cartridge {
    pub fn new() -> Self {
        let mut cart = Cartridge {
            // 全新的電池記憶體裡沒有 0，有些遊戲看到 0 會以為是存檔
            rom: vec![0xFF; PAGE], ram: vec![0xFF; 0x8000], mapper: MapperType::None,
            page: [0, 1, 2], ram_control: 0, map: [0; 48],
        };
        cart.remap();
        cart
    }

    pub fn load(&mut self, data: &[u8]) -> bool {
        // 有些檔案前面多了 512 個位元組，是當年的拷貝機加的
        let data = if data.len() % PAGE == 512 { &data[512..] } else { data };
        if data.is_empty() {
            return false;
        }
        self.rom = data.to_vec();
        super::ninku::restore_kana(&mut self.rom);
        self.mapper = Self::detect(data);
        // 小的遊戲以 1 KB 為單位，大的補滿整頁
        let unit = if self.mapper == MapperType::None { 0x400 } else { PAGE };
        self.rom.resize(data.len().div_ceil(unit) * unit, 0xFF);
        self.reset();
        true
    }

    pub fn reset(&mut self) {
        self.page = if self.mapper == MapperType::Codemasters { [0, 1, 0] } else { [0, 1, 2] };
        self.ram_control = 0;
        self.remap();
    }

    fn detect(rom: &[u8]) -> MapperType {
        if rom.len() <= 0xC000 {
            return MapperType::None;
        }
        // Codemasters 的卡帶在 $7FE6 寫了整個遊戲的總和，後面接著它的補數
        let word = |at: usize| u16::from_le_bytes([rom[at], rom[at + 1]]);
        if word(0x7FE6) != 0 && word(0x7FE6).wrapping_add(word(0x7FE8)) == 0 {
            return MapperType::Codemasters;
        }
        // 數一數遊戲用哪個位址換頁：LD ($xxxx),A
        let writes = |addr: u16| {
            let [low, high] = addr.to_le_bytes();
            rom.windows(3).filter(|w| *w == [0x32, low, high]).count()
        };
        if writes(0xA000) > 1 && writes(0xFFFD) + writes(0xFFFE) + writes(0xFFFF) == 0 {
            return MapperType::Korean;
        }
        MapperType::Sega
    }

    /// 標頭寫著日本版的遊戲就放在日本機上。沒有標頭的也是，外銷的主機開機時會檢查，不肯執行
    pub fn made_for_japan(&self) -> bool {
        let header = [0x7FF0, 0x3FF0, 0x1FF0].iter().filter_map(|&at| self.rom.get(at..at + 16)).find(|h| h.starts_with(b"TMR SEGA"));
        header.is_none_or(|h| matches!(h[15] >> 4, 3 | 5))
    }

    // === 換頁 ===

    pub fn remap(&mut self) {
        if self.mapper == MapperType::None {
            // 前 32 KB 不夠大會重複；後 16 KB 是遊戲超過 32 KB 的部分，沒超過就空著
            let size = self.rom.len() / 0x400;
            for (index, entry) in self.map.iter_mut().enumerate() {
                *entry = match size.checked_sub(32) {
                    _ if index < 32 => (index % size * 0x400) as u32,
                    None | Some(0) => NOTHING,
                    Some(rest) => ((32 + (index - 32) % rest) * 0x400) as u32,
                };
            }
            return;
        }
        let pages = self.rom.len() / PAGE;
        // Sega 的電路可以把頁碼整個往後推 8、16、24 頁
        let skip = if self.mapper == MapperType::Sega { (4 - (self.ram_control as usize & 3)) % 4 * 8 } else { 0 };
        for (index, entry) in self.map.iter_mut().enumerate() {
            let page = (self.page[index / 16] as usize % pages + skip) % pages;
            *entry = (page * PAGE + index % 16 * 0x400) as u32;
        }
        match self.mapper {
            MapperType::Sega => {
                self.map[0] = 0;
                if self.ram_control & 0x08 != 0 {
                    let bank = (self.ram_control as u32 & 0x04) << 12;
                    for index in 0..16 {
                        self.map[32 + index] = BATTERY | bank | index as u32 * 0x400;
                    }
                }
            }
            MapperType::Codemasters if self.page[1] & 0x80 != 0 => {
                // 有電池的那幾款，後面 8 KB 換成記憶體
                for index in 8..16 {
                    self.map[32 + index] = BATTERY | index as u32 * 0x400;
                }
            }
            _ => {}
        }
    }

    /// $C000 以後是不是也換成電池記憶體
    #[inline(always)]
    pub fn covers_ram(&self) -> bool { self.ram_control & 0x10 != 0 && self.mapper == MapperType::Sega }

    /// $0000–$BFFF
    #[inline(always)]
    pub fn read(&self, addr: u16) -> u8 {
        let entry = self.map[(addr >> 10) as usize];
        let low = (addr & 0x3FF) as usize;
        match entry & (BATTERY | NOTHING) {
            0 => self.rom[entry as usize + low],
            BATTERY => self.ram[(entry & 0x7FFF) as usize + low],
            _ => 0xFF,
        }
    }

    /// $0000–$BFFF
    pub fn write(&mut self, addr: u16, value: u8) {
        let entry = self.map[(addr >> 10) as usize];
        if entry & BATTERY != 0 {
            self.ram[(entry & 0x7FFF) as usize + (addr & 0x3FF) as usize] = value;
        } else {
            match (self.mapper, addr) {
                (MapperType::Codemasters, 0x0000 | 0x4000 | 0x8000) => self.page[(addr >> 14) as usize] = value,
                (MapperType::Korean, 0xA000) => self.page[2] = value,
                _ => return,
            }
            self.remap();
        }
    }

    /// $FFFC–$FFFF
    pub fn write_control(&mut self, addr: u16, value: u8) {
        if self.mapper == MapperType::Sega {
            match addr & 3 {
                0 => self.ram_control = value,
                n => self.page[n as usize - 1] = value,
            }
            self.remap();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 每 1 KB 的第一個位元組寫著自己是第幾 KB
    fn rom(size: usize) -> Vec<u8> {
        let mut rom = vec![0; size];
        rom.chunks_mut(0x400).enumerate().for_each(|(n, chunk)| chunk[0] = n as u8);
        rom
    }

    fn loaded(rom: &[u8]) -> Cartridge {
        let mut cart = Cartridge::new();
        assert!(cart.load(rom));
        cart
    }

    #[test]
    fn sega_pages_keep_the_first_kilobyte() {
        let mut cart = loaded(&rom(0x20000));
        assert_eq!([0, 0x400, 0x4000, 0x8000].map(|a| cart.read(a)), [0, 1, 16, 32]);
        cart.write_control(0xFFFD, 3);
        cart.write_control(0xFFFF, 9); // 只有 8 頁，9 就是 1
        assert_eq!([0, 0x400, 0x4000, 0x8000].map(|a| cart.read(a)), [0, 49, 16, 16]);
        // 頁碼可以整個往後推：1、2、3 代表推 24、16、8 頁。這個遊戲有 16 頁，超過就繞回來
        let mut cart = loaded(&rom(0x40000));
        for (control, first) in [(0, 16), (1, 144), (2, 16), (3, 144)] {
            cart.write_control(0xFFFC, control);
            assert_eq!(cart.read(0x4000), first, "{control}");
        }
    }

    #[test]
    fn battery_memory_has_two_halves() {
        let mut cart = loaded(&rom(0x20000));
        cart.write(0x8000, 0x11); // 還沒打開，寫不進去
        cart.write_control(0xFFFC, 0x08);
        cart.write(0x8000, 0x22);
        cart.write_control(0xFFFC, 0x0C);
        cart.write(0xBFFF, 0x33);
        assert_eq!((cart.ram[0], cart.ram[0x7FFF], cart.read(0x8000)), (0x22, 0x33, 0xFF));
        cart.write_control(0xFFFC, 0);
        assert_eq!(cart.read(0x8000), 32);
    }

    #[test]
    fn small_games_repeat_and_ignore_the_page_registers() {
        let seen = |size| {
            let mut cart = loaded(&rom(size));
            cart.write_control(0xFFFF, 0);
            [0x3C00, 0x4000, 0x7C00, 0x8000, 0xA000, 0xBC00].map(|a| cart.read(a))
        };
        assert_eq!(seen(0x4000), [15, 0, 15, 0xFF, 0xFF, 0xFF]);
        assert_eq!(seen(0x8000), [15, 16, 31, 0xFF, 0xFF, 0xFF]);
        assert_eq!(seen(0x9400), [15, 16, 31, 32, 35, 32]); // 只多 5 KB
        assert_eq!(seen(0xC000), [15, 16, 31, 32, 40, 47]);
    }

    #[test]
    fn codemasters_games_are_recognised_by_their_checksum() {
        let mut data = rom(0x20000);
        assert_eq!(loaded(&data).mapper, MapperType::Sega);
        data[0x7FE6..0x7FEA].copy_from_slice(&[0x34, 0x12, 0xCC, 0xED]);
        let mut cart = loaded(&data);
        assert_eq!((cart.mapper, cart.read(0x8000)), (MapperType::Codemasters, 0));
        cart.write(0x0000, 2);
        cart.write(0x8000, 5);
        assert_eq!([0, 0x4000, 0x8000].map(|a| cart.read(a)), [32, 16, 80]);
        // 第 7 位元打開後面 8 KB 的記憶體
        cart.write(0x4000, 0x81);
        cart.write(0xA000, 0x5A);
        assert_eq!((cart.read(0xA000), cart.read(0x8000), cart.read(0x4000)), (0x5A, 80, 16));
    }

    #[test]
    fn the_header_decides_which_console_the_game_is_put_in() {
        let mut data = rom(0x20000);
        assert!(loaded(&data).made_for_japan());
        for (region, japan) in [(3, true), (4, false), (5, true), (6, false), (7, false)] {
            data[0x7FF0..0x7FF8].copy_from_slice(b"TMR SEGA");
            data[0x7FFF] = region << 4 | 0x0F;
            assert_eq!(loaded(&data).made_for_japan(), japan, "{region}");
        }
    }

    #[test]
    fn korean_games_are_recognised_by_where_they_write() {
        let mut data = rom(0x20000);
        for at in [0x100, 0x200] {
            data[at..at + 3].copy_from_slice(&[0x32, 0x00, 0xA0]);
        }
        let mut cart = loaded(&data);
        assert_eq!(cart.mapper, MapperType::Korean);
        cart.write(0xA000, 7);
        assert_eq!([0, 0x4000, 0x8000].map(|a| cart.read(a)), [0, 16, 112]);
    }
}
