// ============================================================
// SNES 卡帶解析器 - SMC/SFC 格式
// ============================================================
// 支援 HiROM ($21) 與 LoROM ($20) 映射
// 自動偵測 SMC 512-byte 標頭
// 解析 $FFB0-$FFDF 區域的遊戲資訊
// ============================================================

use super::board::Place;

/// ROM 映射模式
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum MapMode {
    LoROM,   // Mode $20
    HiROM,   // Mode $21
    ExHiROM, // Mode $25/$35
    SA1,     // Mode $23
    SDD1,    // Mode $32
    SPC7110, // Mode $3A
}

/// SPC7110 的遊戲測試過晶片之後，會在存檔的最後面寫這句
const SELF_TEST_PASSED: &[u8] = b"SPC7110 CHECK OK";

/// 卡帶裡的輔助晶片。DSP-1 和 CX4 另外用 has_dsp1、has_cx4 記。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ChipKind {
    None,
    Sa1,
    Sdd1,
    /// 只有天外魔境 ZERO 多一個時鐘
    Spc7110 { clock: bool },
}

/// SNES 卡帶
pub struct Cartridge {
    /// ROM 資料 (去除 SMC 標頭)
    pub rom: Vec<u8>,
    /// SRAM (電池備份)
    pub sram: Vec<u8>,
    /// 映射模式
    pub map_mode: MapMode,
    /// ROM 大小 (bytes)
    pub rom_size: usize,
    /// SRAM 大小 (bytes)
    pub sram_size: usize,
    /// 遊戲名稱 (ASCII)
    pub title: String,
    /// 標頭說可以用快的速度讀。真正的開關是遊戲寫的 $420D，這裡只給沒記錄開關的舊存檔參考。
    pub fast_rom: bool,
    /// ROM 和 SRAM 都小的 LoROM 卡帶，$70–$7D 區整個都是 SRAM；大一點的只有下半
    pub(super) save_ram_fills_bank: bool,
    /// 是否包含 DSP-1 協處理器
    pub has_dsp1: bool,
    /// 是否包含 CX4 協處理器 (Mega Man X2/X3)
    pub has_cx4: bool,
    pub chip: ChipKind,
    /// 是否已載入
    pub loaded: bool,
}

impl Cartridge {
    pub fn new() -> Self {
        Cartridge {
            rom: Vec::new(),
            sram: vec![0; 0x8000], // 預設 32KB SRAM
            map_mode: MapMode::HiROM,
            rom_size: 0,
            sram_size: 0x8000,
            title: String::new(),
            fast_rom: false,
            save_ram_fills_bank: false,
            has_dsp1: false,
            has_cx4: false,
            chip: ChipKind::None,
            loaded: false,
        }
    }

    /// 載入 ROM 資料
    pub fn load(&mut self, data: &[u8]) -> bool {
        if data.len() < 0x8000 {
            return false;
        }

        // 偵測並移除 SMC 512-byte 標頭
        let offset = if data.len() % 0x400 == 0x200 { 0x200 } else { 0 };
        let rom_data = &data[offset..];

        if rom_data.len() < 0x8000 {
            return false;
        }

        self.rom = rom_data.to_vec();
        self.rom_size = self.rom.len();
        // 記憶體是一次接 4 KB，不滿的補齊
        self.rom.resize(self.rom_size.next_multiple_of(0x1000), 0xFF);

        // 嘗試偵測映射模式
        self.detect_map_mode();

        // 解析標頭
        self.parse_header();

        self.loaded = true;
        true
    }

    /// 偵測 ROM 映射模式
    fn detect_map_mode(&mut self) {
        // 嘗試 HiROM 標頭位置 ($FFD5)
        let hirom_score = self.score_header(0xFFD5);
        // ExHiROM 的原始標頭通常位於 ROM offset $40FFD5
        let exhirom_score = self.score_header(0x40FFD5);
        // 嘗試 LoROM 標頭位置 ($7FD5)
        let lorom_score = self.score_header(0x7FD5);

        if exhirom_score > hirom_score && exhirom_score > lorom_score {
            self.map_mode = MapMode::ExHiROM;
        } else if hirom_score > lorom_score {
            let mode = self.rom.get(0xFFD5).copied().unwrap_or(0) & 0x0F;
            if mode == 0x05 && self.rom.len() > 0x400000 {
                self.map_mode = MapMode::ExHiROM;
            } else if mode == 0x0A && matches!(self.rom[0xFFD6], 0xF5 | 0xF9) {
                self.map_mode = MapMode::SPC7110;
            } else {
                self.map_mode = MapMode::HiROM;
            }
        } else {
            let mode = self.rom.get(0x7FD5).copied().unwrap_or(0) & 0x0F;
            if mode == 0x03 && self.rom[0x7FD6] >> 4 == 3 {
                self.map_mode = MapMode::SA1;
            } else if mode == 0x02 && matches!(self.rom[0x7FD6], 0x43 | 0x45) {
                self.map_mode = MapMode::SDD1;
            } else {
                self.map_mode = MapMode::LoROM;
            }
        }
    }

    /// 對標頭位置進行評分（越高越可能是正確的映射模式）
    fn score_header(&self, map_mode_addr: usize) -> i32 {
        if map_mode_addr >= self.rom.len() || map_mode_addr < 5 {
            return -100;
        }

        let mut score: i32 = 0;
        let base = map_mode_addr - 5; // 回到標頭起始 ($FFD0 or $7FD0)

        // 檢查 ROM 大小是否合理
        if base + 0x1F < self.rom.len() {
            let map_byte = self.rom[map_mode_addr];
            let rom_type = self.rom[base + 6]; // ROM type
            let rom_size_byte = self.rom[base + 7];
            let sram_size_byte = self.rom[base + 8];

            // 映射模式位元檢查
            let mode = map_byte & 0x0F;
            if map_mode_addr > 0x8000 {
                // HiROM 預期 mode $21 或 $25 (ExHiROM)，SPC7110 是 $3A
                if mode == 0x01 || mode == 0x05 || mode == 0x0A && matches!(rom_type, 0xF5 | 0xF9) {
                    score += 10;
                }
            } else {
                // LoROM 預期 mode $20 或 $23，S-DD1 是 $32
                if mode == 0x00 || mode == 0x03 || mode == 0x02 && matches!(rom_type, 0x43 | 0x45) {
                    score += 10;
                }
            }

            // ROM 大小合理性（8 = 256KB, 12 = 4MB, 13 = 8MB）
            if rom_size_byte >= 7 && rom_size_byte <= 13 {
                score += 5;
            }

            // SRAM 大小合理性
            if sram_size_byte <= 8 {
                score += 3;
            }

            // ROM type 合理性
            if rom_type <= 0x06 || rom_type == 0xF3 {
                score += 3;
            }

            // 補碼驗證
            if base + 0x1F < self.rom.len() && base + 0x1E < self.rom.len() {
                let checksum = (self.rom[base + 0x0F] as u16) << 8 | self.rom[base + 0x0E] as u16;
                let complement = (self.rom[base + 0x0D] as u16) << 8 | self.rom[base + 0x0C] as u16;
                if checksum ^ complement == 0xFFFF {
                    score += 20;
                }
            }

            // 標題字元合理性 (offset $FFC0-$FFD4 / $7FC0-$7FD4)
            let title_base = map_mode_addr - 0x15;
            if title_base + 20 < self.rom.len() {
                let mut valid_chars = 0;
                for i in 0..21 {
                    let c = self.rom[title_base + i];
                    if (c >= 0x20 && c <= 0x7E) || (c >= 0x80) {
                        valid_chars += 1;
                    }
                }
                score += valid_chars;
            }
        }

        score
    }

    /// 解析 ROM 標頭
    fn parse_header(&mut self) {
        let header_base = match self.map_mode {
            MapMode::HiROM | MapMode::SPC7110 => 0xFFC0,
            MapMode::ExHiROM => 0x40FFC0,
            MapMode::LoROM | MapMode::SA1 | MapMode::SDD1 => 0x7FC0,
        };

        if header_base + 0x20 > self.rom.len() {
            return;
        }

        // 讀取遊戲名稱 ($FFC0-$FFD4, 21 bytes)
        let mut title_bytes = Vec::new();
        for i in 0..21 {
            let c = self.rom[header_base + i];
            if c >= 0x20 && c <= 0x7E {
                title_bytes.push(c);
            }
        }
        self.title = String::from_utf8_lossy(&title_bytes).trim().to_string();

        // 映射模式 ($FFD5)
        let map_byte = self.rom[header_base + 0x15];
        self.fast_rom = map_byte & 0x10 != 0;

        // 協處理器偵測 ($FFD6)
        let rom_type = self.rom[header_base + 0x16];
        let map_mode_low = map_byte & 0x0F;
        self.chip = match self.map_mode {
            MapMode::SA1 => ChipKind::Sa1,
            MapMode::SDD1 => ChipKind::Sdd1,
            MapMode::SPC7110 => ChipKind::Spc7110 { clock: rom_type == 0xF9 },
            _ => ChipKind::None,
        };
        // ROM type $03-$05 = ROM+Coprocessor 組合
        // 排除 SA-1 (mode $23) 和 SuperFX (type $13+)
        if (rom_type >= 0x03 && rom_type <= 0x05) && (map_mode_low == 0x00 || map_mode_low == 0x01) {
            self.has_dsp1 = true;
        }

        // CX4 偵測: ROM type $F3 + Extended Header ChipType $10
        // 或者單純 ROM type $F3 配合 LoROM 模式
        if rom_type == 0xF3 && map_mode_low == 0x00 {
            self.has_cx4 = true;
            self.has_dsp1 = false; // CX4 和 DSP1 互斥
        }
        // 額外透過 Extended Header ($FFB0 區域) 確認 CX4
        let ext_header_base = header_base.wrapping_sub(0x10);
        if self.chip == ChipKind::None && ext_header_base + 0x0F < self.rom.len() {
            let chip_type = self.rom[ext_header_base + 0x0F]; // $FFBF/$7FBF
            if chip_type == 0x10 {
                self.has_cx4 = true;
                self.has_dsp1 = false;
            }
        }

        // ROM 大小 ($FFD7): 2^N KB。不改變 rom_size，保留實際大小
        let rom_size_byte = self.rom[header_base + 0x17];

        // SRAM 大小 ($FFD8): 2^N KB (0 = 無)
        let sram_size_byte = self.rom[header_base + 0x18];
        self.save_ram_fills_bank = rom_size_byte <= 11 && sram_size_byte <= 5;
        if sram_size_byte > 0 && sram_size_byte <= 8 {
            self.sram_size = 1024 << sram_size_byte;
        } else {
            self.sram_size = 0;
        }
        // 存檔的格式一直是最少 32 KB，用不到的後面留著 0
        self.sram = vec![0; self.sram_size.max(0x8000)];
        // 天外魔境 ZERO 第一次開機會先叫玩家測試晶片，測完要按兩次重設才開始。這裡當作測過了。
        if matches!(self.chip, ChipKind::Spc7110 { .. }) && self.sram_size > 0 {
            let used = &mut self.sram[..self.sram_size];
            used.fill(0xFF);
            used[self.sram_size - SELF_TEST_PASSED.len()..].copy_from_slice(SELF_TEST_PASSED);
        }
    }

    /// 這個位址接到 ROM 的哪裡
    pub(super) fn rom_page(&self, bank: u8, addr: u16) -> Place {
        self.rom_place(self.map_rom_offset(bank, addr) as u32)
    }

    /// ROM 的第幾個位元組；超過大小的地方會照接線重複
    pub(super) fn rom_place(&self, offset: u32) -> Place {
        match self.rom.len() {
            0 => Place::Nothing,
            size if (offset as usize) < size => Place::Rom(offset),
            size => Place::Rom(Self::mirror_rom_offset(offset as usize, size) as u32),
        }
    }

    pub(super) fn mirror_rom_offset(mut offset: usize, mut rom_size: usize) -> usize {
        let mut base = 0;
        let mut mirror_size = 1usize << (usize::BITS - 1);

        while offset >= rom_size {
            while offset & mirror_size == 0 {
                mirror_size >>= 1;
            }
            offset -= mirror_size;
            if rom_size > mirror_size {
                rom_size -= mirror_size;
                base += mirror_size;
            }
            mirror_size >>= 1;
        }
        base + offset
    }

    /// 計算 ROM 偏移量
    fn map_rom_offset(&self, bank: u8, addr: u16) -> usize {
        match self.map_mode {
            MapMode::HiROM | MapMode::SPC7110 => {
                // HiROM: 直接映射
                // Banks $C0-$FF / $40-$7D: 全 64KB
                // Banks $00-$3F / $80-$BF: $8000-$FFFF
                let mapped_bank = (bank & 0x3F) as usize;
                (mapped_bank << 16) | (addr as usize)
            }
            MapMode::ExHiROM => {
                let mapped_bank = (bank & 0x3F) as usize;
                let half = if bank & 0x80 == 0 { 0x400000 } else { 0 };
                half | (mapped_bank << 16) | addr as usize
            }
            // 有 SA-1 的卡帶由晶片自己排，見 sa1.rs
            MapMode::LoROM | MapMode::SDD1 | MapMode::SA1 => {
                // LoROM: 每 bank 只用 $8000-$FFFF
                let mapped_bank = (bank & 0x7F) as usize;
                (mapped_bank << 15) | ((addr & 0x7FFF) as usize)
            }
        }
    }

    /// SRAM 照自己的大小重複。有些遊戲靠這點檢查是不是盜版卡；沒有 SRAM 的卡帶那裡什麼都沒有（sram_size 是 0）。
    pub(super) fn sram_index(&self, addr: u32) -> usize {
        addr as usize & (self.sram_size - 1)
    }

    /// 重置
    pub fn reset(&mut self) {
        // SRAM 保留（電池備份），只重置內部狀態
    }
}

#[cfg(test)]
mod tests {
    use super::{Cartridge, MapMode};

    #[test]
    fn mirrors_non_power_of_two_rom_like_snes_address_decoding() {
        let size = 0x180000;

        assert_eq!(Cartridge::mirror_rom_offset(0x17FFFF, size), 0x17FFFF);
        assert_eq!(Cartridge::mirror_rom_offset(0x180000, size), 0x100000);
        assert_eq!(Cartridge::mirror_rom_offset(0x200000, size), 0x000000);
        assert_eq!(Cartridge::mirror_rom_offset(0x280000, size), 0x080000);
        assert_eq!(Cartridge::mirror_rom_offset(0x300000, size), 0x100000);
    }

    #[test]
    fn maps_exhirom_banks_to_both_rom_halves() {
        let mut cartridge = Cartridge::new();
        cartridge.map_mode = MapMode::ExHiROM;

        assert_eq!(cartridge.map_rom_offset(0x00, 0x8000), 0x408000);
        assert_eq!(cartridge.map_rom_offset(0x40, 0x0000), 0x400000);
        assert_eq!(cartridge.map_rom_offset(0x80, 0x8000), 0x008000);
        assert_eq!(cartridge.map_rom_offset(0xC0, 0x0000), 0x000000);
    }

    fn cartridge_with(title: &str, sram_size_byte: u8) -> Cartridge {
        let mut cartridge = Cartridge::new();
        cartridge.map_mode = MapMode::LoROM;
        cartridge.rom = vec![0; 0x8000];
        cartridge.rom[0x7FC0..0x7FC0 + title.len()].copy_from_slice(title.as_bytes());
        cartridge.rom[0x7FD8] = sram_size_byte;
        cartridge.parse_header();
        cartridge
    }

    #[test]
    fn save_memory_repeats_by_its_own_size() {
        let cartridge = cartridge_with("DONKEY KONG COUNTRY", 1); // 2 KB
        assert_eq!((cartridge.sram_index(0x0800), cartridge.sram_index(0x07FF)), (0, 0x07FF));
        assert_eq!(cartridge.sram.len(), 0x8000, "存檔的格式一直是最少 32 KB");
        assert_eq!(cartridge_with("ROCKMAN X", 0).sram_size, 0);
    }
}
