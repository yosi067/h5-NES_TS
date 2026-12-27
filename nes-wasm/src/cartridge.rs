// ============================================================
// NES 卡帶模擬 - iNES 格式解析與記憶體管理
// ============================================================
// 負責解析 iNES 和 NES 2.0 格式的 ROM 檔案，
// 並管理 PRG ROM、CHR ROM/RAM 的存取。
//
// iNES 格式：
// - 16 位元組標頭
// - 可選的 512 位元組訓練器（Trainer）
// - PRG ROM 資料（16KB 為單位）
// - CHR ROM 資料（8KB 為單位，可能為 0）
//
// 參考：https://www.nesdev.org/wiki/INES
// ============================================================

use crate::ppu::MirrorMode;
use crate::mappers::*;
use serde::{Deserialize, Serialize};

fn is_supported_mapper(mapper_id: u8) -> bool {
    matches!(mapper_id, 0 | 1 | 2 | 3 | 4 | 7 | 11 | 15 | 16 | 23 | 66 | 71 | 113 | 202 | 225 | 227 | 245 | 253)
}

/// iNES 標頭結構
#[derive(Clone, Serialize, Deserialize)]
pub struct CartridgeHeader {
    /// PRG ROM 大小（16KB 為單位）
    pub prg_rom_banks: u8,
    /// CHR ROM 大小（8KB 為單位，0 表示使用 CHR RAM）
    pub chr_rom_banks: u8,
    /// Mapper 編號
    pub mapper_id: u8,
    /// 鏡像模式
    pub mirror_mode: MirrorMode,
    /// 是否有電池供電的 SRAM
    pub has_battery: bool,
    /// 是否有訓練器資料
    pub has_trainer: bool,
}

/// NES 卡帶
#[derive(Clone)]
pub struct Cartridge {
    /// 卡帶標頭資訊
    pub header: CartridgeHeader,
    /// PRG ROM 資料
    pub prg_rom: Vec<u8>,
    /// CHR ROM/RAM 資料
    pub chr_data: Vec<u8>,
    /// PRG RAM（8KB，可能有電池供電）
    pub prg_ram: Vec<u8>,
    /// 是否使用 CHR RAM
    pub chr_ram: bool,
    /// Mapper 實例
    pub mapper: Box<dyn MapperTrait>,
    /// 是否已載入 ROM
    pub loaded: bool,
    /// 背景畫面用哪一頁是由圖案 bank 的最高位決定，不是 MMC3 的 $A000（TxSROM 卡帶，編號 118）。
    /// 有的檔案把這種卡帶標成 4；標頭會寫進存檔、不能改，所以另外記在這裡。
    pub chr_selects_screen: bool,
    /// 寫到程式區（$8000 以上）就換圖案，看最高位元（聖謙 SA-0036，編號 149）。
    /// 台灣 16 張麻將的檔案標成 113，理由同上，另外記在這裡。
    pub prg_write_selects_chr: bool,
    prg_overlay_values: Vec<u8>,
    prg_overlay_mask: Vec<bool>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct PortableCartridgeState {
    header: CartridgeHeader,
    prg_ram: Vec<u8>,
    chr_ram: bool,
    pub(crate) mapper: MapperState,
    loaded: bool,
    prg_overlay_values: Vec<u8>,
    prg_overlay_mask: Vec<bool>,
}

impl Cartridge {
    /// 建立空的卡帶
    pub fn new() -> Self {
        Cartridge {
            header: CartridgeHeader {
                prg_rom_banks: 0,
                chr_rom_banks: 0,
                mapper_id: 0,
                mirror_mode: MirrorMode::Horizontal,
                has_battery: false,
                has_trainer: false,
            },
            prg_rom: Vec::new(),
            chr_data: Vec::new(),
            prg_ram: vec![0; 8192], // 8KB PRG RAM
            chr_ram: false,
            mapper: Box::new(Mapper0::new(1, 1)),
            loaded: false,
            chr_selects_screen: false,
            prg_write_selects_chr: false,
            prg_overlay_values: Vec::new(),
            prg_overlay_mask: Vec::new(),
        }
    }

    /// 載入 ROM 資料
    pub fn load_rom(&mut self, data: &[u8]) -> bool {
        // 檢查 iNES 標頭魔數 "NES\x1A"
        if data.len() < 16 || data[0] != 0x4E || data[1] != 0x45 ||
           data[2] != 0x53 || data[3] != 0x1A {
            return false;
        }

        // 解析標頭
        let prg_banks = data[4];
        let chr_banks = data[5];
        let flags6 = data[6];
        let flags7 = data[7];

        let is_nes2 = flags7 & 0x0C == 0x08;

        // The current mapper API uses 8-bit mapper IDs and iNES-sized bank counts.
        // NES 2.0 submapper 0 ROMs fitting those limits are otherwise identical here.
        if is_nes2 {
            let extended_mapper = data[8] & 0x0F;
            let submapper = data[8] >> 4;
            let extended_sizes = data[9];
            if extended_mapper != 0 || submapper != 0 || extended_sizes != 0 {
                return false;
            }
        }

        // Mapper 編號（低 4 位元在 flags6，高 4 位元在 flags7）
        let mapper_id = (flags7 & 0xF0) | (flags6 >> 4);
        if !is_supported_mapper(mapper_id) {
            return false;
        }

        // 鏡像模式
        let mirror_mode = if flags6 & 0x08 != 0 {
            MirrorMode::FourScreen
        } else if flags6 & 0x01 != 0 {
            MirrorMode::Vertical
        } else {
            MirrorMode::Horizontal
        };

        let has_battery = flags6 & 0x02 != 0;
        let has_trainer = flags6 & 0x04 != 0;

        self.header = CartridgeHeader {
            prg_rom_banks: prg_banks,
            chr_rom_banks: chr_banks,
            mapper_id,
            mirror_mode,
            has_battery,
            has_trainer,
        };

        // 計算資料偏移
        let mut offset = 16;
        if has_trainer {
            offset += 512; // 跳過訓練器
        }

        // 讀取 PRG ROM
        let prg_size = prg_banks as usize * 16384; // 16KB per bank
        if offset + prg_size > data.len() {
            return false;
        }
        self.prg_rom = data[offset..offset + prg_size].to_vec();
        self.prg_overlay_values = vec![0; prg_size];
        self.prg_overlay_mask = vec![false; prg_size];
        offset += prg_size;

        // 讀取 CHR ROM/RAM
        if chr_banks > 0 {
            let chr_size = chr_banks as usize * 8192; // 8KB per bank
            if offset + chr_size > data.len() {
                // 某些 ROM 的 CHR 資料可能不完整，用 0 填充
                self.chr_data = vec![0; chr_size];
                let available = data.len().saturating_sub(offset);
                if available > 0 {
                    self.chr_data[..available].copy_from_slice(&data[offset..offset + available]);
                }
            } else {
                self.chr_data = data[offset..offset + chr_size].to_vec();
            }
            self.chr_ram = false;
        } else {
            // 使用 CHR RAM（8KB）
            self.chr_data = vec![0; 8192];
            self.chr_ram = true;
        }

        // 重置 PRG RAM
        self.prg_ram = vec![0; 8192];

        // 建立 Mapper
        self.mapper = create_mapper(mapper_id, prg_banks, chr_banks);

        // Mapper 253 (Waixing VRC4) 需要額外的 CHR RAM 空間
        // 在 CHR ROM 末尾追加 8KB CHR RAM，用於動態 CHR bank 替換
        if mapper_id == 253 && !self.chr_ram {
            let chr_rom_size = self.chr_data.len();
            self.chr_data.resize(chr_rom_size + 8192, 0);
        }

        self.chr_selects_screen = false;
        self.prg_write_selects_chr = false;
        self.loaded = true;

        true
    }

    /// 重置卡帶
    pub fn reset(&mut self) {
        self.mapper.reset();
        self.update_screen_pages();
    }

    pub fn export_portable_state(&self) -> PortableCartridgeState {
        PortableCartridgeState {
            header: self.header.clone(),
            prg_ram: self.prg_ram.clone(),
            chr_ram: self.chr_ram,
            mapper: self.mapper.save_state(),
            loaded: self.loaded,
            prg_overlay_values: self.prg_overlay_values.clone(),
            prg_overlay_mask: self.prg_overlay_mask.clone(),
        }
    }

    pub fn import_portable_state(&mut self, state: PortableCartridgeState) -> bool {
        if !self.loaded || !state.loaded
            || state.header.prg_rom_banks != self.header.prg_rom_banks
            || state.header.chr_rom_banks != self.header.chr_rom_banks
            || state.header.mapper_id != self.header.mapper_id
            || state.header.has_battery != self.header.has_battery
            || state.header.has_trainer != self.header.has_trainer
            || state.chr_ram != self.chr_ram
            || state.prg_ram.len() != self.prg_ram.len()
            || state.prg_overlay_values.len() != self.prg_overlay_values.len()
            || state.prg_overlay_mask.len() != self.prg_overlay_mask.len() {
            return false;
        }

        let mut mapper = self.mapper.clone();
        if !mapper.restore_state(&state.mapper) {
            return false;
        }

        self.header = state.header;
        self.prg_ram = state.prg_ram;
        self.mapper = mapper;
        self.prg_overlay_values = state.prg_overlay_values;
        self.prg_overlay_mask = state.prg_overlay_mask;
        self.update_screen_pages();
        true
    }

    /// 依圖案 bank 決定四個背景畫面各用哪一頁（只有 `chr_selects_screen` 的卡帶）。
    pub fn update_screen_pages(&mut self) {
        if !self.chr_selects_screen { return; }
        let mut pages = 0;
        for screen in 0..4 {
            // bank 以 1KB 為單位，最高位（位元 7）就是位址的位元 17
            let chr = self.mapper.ppu_read(screen * 0x0400).unwrap_or(0);
            pages |= ((chr >> 17 & 1) as u8) << screen;
        }
        self.header.mirror_mode = MirrorMode::Pages(pages);
    }

    /// CPU 讀取
    pub fn cpu_read(&self, addr: u16) -> u8 {
        // PRG RAM ($6000-$7FFF) — 直接存取，不依賴 Mapper
        if addr >= 0x6000 && addr < 0x8000 {
            let index = (addr - 0x6000) as usize;
            return self.prg_ram.get(index).copied().unwrap_or(0);
        }

        if let Some(mapped) = self.mapper.cpu_read(addr) {
            if addr >= 0x8000 {
                // PRG ROM
                let index = mapped as usize % self.prg_rom.len().max(1);
                if self.prg_overlay_mask.get(index).copied().unwrap_or(false) {
                    return self.prg_overlay_values[index];
                }
                self.prg_rom.get(index).copied().unwrap_or(0)
            } else {
                0
            }
        } else {
            0
        }
    }

    /// CPU 寫入
    pub fn cpu_write(&mut self, addr: u16, data: u8) {
        if addr >= 0x6000 && addr < 0x8000 {
            // PRG RAM 寫入
            let index = (addr - 0x6000) as usize;
            if index < self.prg_ram.len() {
                self.prg_ram[index] = data;
            }
        }

        // 這種卡帶的程式晶片同時也在輸出，兩個值碰在一起，都是 1 才算 1
        let (addr, data) = if self.prg_write_selects_chr && addr >= 0x8000 {
            (0x4100, (data & self.cpu_read(addr)) >> 7)
        } else {
            (addr, data)
        };

        // 通知 Mapper（可能觸發 bank 切換等）
        if let Some(result) = self.mapper.cpu_write(addr, data) {
            if let Some(mode) = result.mirror_mode {
                self.header.mirror_mode = mode;
            }
        }
        self.update_screen_pages();
    }

    /// PPU 讀取（CHR ROM/RAM）
    pub fn ppu_read(&self, addr: u16) -> u8 {
        if let Some(mapped) = self.mapper.ppu_read(addr) {
            let index = mapped as usize % self.chr_data.len().max(1);
            self.chr_data.get(index).copied().unwrap_or(0)
        } else {
            0
        }
    }

    /// PPU 寫入（只有 CHR RAM 可寫）
    pub fn ppu_write(&mut self, addr: u16, data: u8) {
        if self.chr_ram {
            if let Some(mapped) = self.mapper.ppu_write(addr) {
                let index = mapped as usize;
                if index < self.chr_data.len() {
                    self.chr_data[index] = data;
                }
            }
        }
    }

    /// 通知 Mapper 掃描線計數（用於 MMC3 等）
    pub fn scanline(&mut self) {
        self.mapper.scanline();
    }

    /// 通知 Mapper CPU 週期計數
    pub fn cpu_clock(&mut self) {
        self.mapper.cpu_clock();
    }

    /// 檢查 Mapper IRQ
    pub fn check_irq(&mut self) -> bool {
        self.mapper.check_irq()
    }

    /// 取得目前的鏡像模式
    pub fn mirror_mode(&self) -> MirrorMode {
        self.header.mirror_mode
    }

    pub fn install_prg_overlays(&mut self, overlays: &[(usize, u8)]) {
        self.clear_prg_overlays();
        for &(offset, value) in overlays {
            if offset < self.prg_overlay_values.len() {
                self.prg_overlay_values[offset] = value;
                self.prg_overlay_mask[offset] = true;
            }
        }
    }

    /// 和外面的修改層對調（見 `Emulator::export_rewind_state`）。
    pub(crate) fn swap_overlays(&mut self, values: &mut Vec<u8>, mask: &mut Vec<bool>) {
        std::mem::swap(&mut self.prg_overlay_values, values);
        std::mem::swap(&mut self.prg_overlay_mask, mask);
    }

    pub fn clear_prg_overlays(&mut self) {
        self.prg_overlay_mask.fill(false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ines_rom(mapper_id: u8) -> Vec<u8> {
        let mut rom = vec![0; 16 + 16 * 1024 + 8 * 1024];
        rom[0..4].copy_from_slice(b"NES\x1A");
        rom[4] = 1;
        rom[5] = 1;
        rom[6] = (mapper_id & 0x0F) << 4;
        rom[7] = mapper_id & 0xF0;
        rom
    }

    #[test]
    fn accepts_implemented_mappers() {
        for mapper_id in [0, 1, 2, 3, 4, 7, 11, 15, 16, 23, 66, 71, 113, 202, 225, 227, 245, 253] {
            assert!(Cartridge::new().load_rom(&ines_rom(mapper_id)), "mapper {mapper_id}");
        }
    }

    #[test]
    fn accepts_supported_nes2_submapper_zero() {
        let mut nes2 = ines_rom(4);
        nes2[7] |= 0x08;
        nes2[15] = 1;

        assert!(Cartridge::new().load_rom(&nes2));
    }

    #[test]
    fn rejects_unknown_mapper_and_unsupported_nes2_extensions() {
        assert!(!Cartridge::new().load_rom(&ines_rom(5)));

        let mut nes2 = ines_rom(0);
        nes2[7] |= 0x08;
        nes2[8] = 0x10;
        assert!(!Cartridge::new().load_rom(&nes2));

        nes2[8] = 0;
        nes2[9] = 1;
        assert!(!Cartridge::new().load_rom(&nes2));
    }

    #[test]
    fn prg_overlay_changes_reads_without_mutating_rom() {
        let mut rom = ines_rom(0);
        rom[16] = 0x11;
        let mut cartridge = Cartridge::new();
        assert!(cartridge.load_rom(&rom));

        cartridge.install_prg_overlays(&[(0, 0x22)]);
        assert_eq!(cartridge.cpu_read(0x8000), 0x22);
        assert_eq!(cartridge.prg_rom[0], 0x11);

        cartridge.clear_prg_overlays();
        assert_eq!(cartridge.cpu_read(0x8000), 0x11);
    }

    #[test]
    fn writing_to_the_program_can_choose_the_pictures() {
        let mut rom = ines_rom(113);
        (rom[4], rom[5]) = (2, 2);
        rom.resize(16 + 32 * 1024 + 16 * 1024, 0);
        rom[16..18].copy_from_slice(&[0x57, 0xA8]);
        rom[16 + 32 * 1024 + 8 * 1024] = 0x99; // 第二組圖案的第一個位元組
        let mut cartridge = Cartridge::new();
        assert!(cartridge.load_rom(&rom));

        // 編號 113 的卡帶：寫到程式區沒有作用
        cartridge.cpu_write(0x8001, 0xA8);
        assert_eq!(cartridge.ppu_read(0), 0);

        cartridge.prg_write_selects_chr = true;
        cartridge.cpu_write(0x8001, 0xA8);
        assert_eq!(cartridge.ppu_read(0), 0x99);
        assert_eq!(cartridge.header.mirror_mode, MirrorMode::Horizontal);
        cartridge.cpu_write(0x8000, 0x57);
        assert_eq!(cartridge.ppu_read(0), 0);
        cartridge.cpu_write(0x8000, 0xFF); // 那個位置的程式最高位元是 0，寫 1 也沒用
        assert_eq!(cartridge.ppu_read(0), 0);
    }

    #[test]
    fn chr_bank_can_choose_the_screen_page() {
        let mut rom = ines_rom(4);
        rom[5] = 32; // 256KB 圖案，位元 17 才有作用
        rom.resize(16 + 16 * 1024 + 256 * 1024, 0);
        let mut cartridge = Cartridge::new();
        assert!(cartridge.load_rom(&rom));
        let mut set_bank = |cartridge: &mut Cartridge, bank: u8, value: u8| {
            cartridge.cpu_write(0x8000, bank);
            cartridge.cpu_write(0x8001, value);
        };

        // 一般的 MMC3：由 $A000 決定
        cartridge.cpu_write(0xA000, 1);
        set_bank(&mut cartridge, 0, 0x80);
        assert_eq!(cartridge.header.mirror_mode, MirrorMode::Horizontal);

        // 伊蘇國 3：前兩個畫面看第 0 組圖案的最高位，後兩個看第 1 組
        cartridge.chr_selects_screen = true;
        set_bank(&mut cartridge, 0, 0x80);
        set_bank(&mut cartridge, 1, 0x02);
        cartridge.cpu_write(0xA000, 0);
        assert_eq!(cartridge.header.mirror_mode, MirrorMode::Pages(0b0011));
        set_bank(&mut cartridge, 1, 0x82);
        assert_eq!(cartridge.header.mirror_mode, MirrorMode::Pages(0b1111));

        // 存檔裡沒有這個模式的舊檔，讀進來也要重新算一次
        let mut state = cartridge.export_portable_state();
        state.header.mirror_mode = MirrorMode::Horizontal;
        assert!(cartridge.import_portable_state(state));
        assert_eq!(cartridge.header.mirror_mode, MirrorMode::Pages(0b1111));
    }
}
