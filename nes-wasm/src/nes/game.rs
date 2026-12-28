// ============================================================
// FC 遊戲專屬的部分：翻譯修改層、數值調整、翻譯要看的地方，和同一次遊玩裡的快速存讀
// ============================================================
// 只有認得的遊戲才會動到，靠整個檔案的 SHA-256 認。
// 觀察和調整都掛在「某一條指令之前」：先看位址，再看那裡放的是不是原本那一塊程式，
// 換到別的程式區或被修改過就不會動。
// ============================================================

use super::ct2_tuning::Ct2Tuning;
use super::game_profile::{sha256_hex, ByteOverlay, MemorySpace, NesGameProfile, WriteTiming};
use super::state::State;
use super::text_observer::TextObserver;
use super::zombie_tuning::{self, ZombieTuning};
use super::Emulator;

/// 快速存讀的代號開頭。前面還有一段十六進位的記憶體內容，給檢查用的工具看。
const TOKEN_MARK: &str = "#NES-TEMP-2:";
const QUICK_SLOTS: usize = 16;

/// 只在這一次遊玩裡有效的存檔，網頁那邊只拿到代號。
struct QuickState {
    /// 沒有欄位的是一般匯出，只留最近幾份
    slot: Option<u32>,
    token: String,
    state: State,
    picture: Vec<u8>,
}

#[derive(Default)]
pub(crate) struct Game {
    pub sha256: String,
    pub text_observer: TextObserver,
    profile: Option<NesGameProfile>,
    pub(super) ct2: Ct2Tuning,
    pub(super) zombie: ZombieTuning,
    quick: Vec<QuickState>,
    quick_count: u64,
}

impl Game {
    pub fn of(rom: &[u8], mapper: u8) -> Self {
        let sha256 = sha256_hex(rom);
        Game {
            ct2: Ct2Tuning::for_rom(&sha256, mapper),
            zombie: ZombieTuning::for_rom(&sha256, mapper),
            sha256,
            ..Game::default()
        }
    }

    /// 要不要每條指令都看一眼。
    pub fn watching(&self) -> bool {
        self.text_observer.enabled || self.ct2.level.is_some() || self.zombie.enabled || self.zombie.money_enabled
    }
}

impl Emulator {
    // ============================================================
    // 翻譯修改層
    // ============================================================

    pub fn load_game_profile(&mut self, json: &str) -> Result<(), String> {
        let profile = NesGameProfile::parse(json)?;
        if !self.cartridge.loaded {
            return Err("load a NES ROM before loading its profile".to_string());
        }
        if !profile.matches_sha256(&self.game.sha256) {
            return Err("profile SHA-256 does not match the loaded ROM".to_string());
        }
        let mapper = self.cartridge.header.mapper_id;
        if profile.game.mapper != mapper {
            return Err(format!("profile mapper {} does not match ROM mapper {mapper}", profile.game.mapper));
        }

        let program = originals("PRG", &profile.prg_read_overlays, &self.cartridge.prg_rom)?;
        let patterns = originals("CHR", &profile.chr_read_overlays, &self.cartridge.chr_data)?;
        let pages = profile.chr_overlay_pages.iter()
            .map(|page| Ok((page.guard.address, page.guard.value, page.guard.require_active_table,
                originals("CHR", &page.overlays, &self.cartridge.chr_data)?)))
            .collect::<Result<Vec<_>, String>>()?;
        self.cartridge.install_prg_overlays(&program);
        self.ppu.install_chr_overlays(&patterns);
        self.ppu.install_conditional_chr_overlay_pages(pages);
        self.game.profile = Some(profile);
        self.game.quick.clear();
        self.reset();
        Ok(())
    }

    pub fn clear_game_profile(&mut self) {
        self.game.profile = None;
        self.game.quick.clear();
        self.cartridge.clear_prg_overlays();
        self.ppu.clear_chr_overlays();
    }

    pub fn active_game_profile_id(&self) -> &str {
        self.game.profile.as_ref().map_or("", |profile| profile.id.as_str())
    }

    /// 修改層裡要直接寫進記憶體的值。
    pub(super) fn write_profile_values(&mut self, timing: WriteTiming) {
        let Some(profile) = &self.game.profile else { return };
        for write in profile.memory_writes.iter().filter(|write| write.apply == timing) {
            match write.space {
                MemorySpace::CpuRam => self.bus.ram[write.address as usize] = write.value,
                MemorySpace::PrgRam => {
                    self.cartridge.prg_ram[write.address as usize - 0x6000] = write.value;
                    self.cartridge.ram_used = true;
                }
            }
        }
    }

    // ============================================================
    // 數值調整
    // ============================================================

    /// 馬上生效，不會重新開機，也不影響存檔；重新載入遊戲才回到預設。
    pub fn set_game_profile_tuning(&mut self, json: &str) -> Result<(), String> {
        if self.game.zombie.supported { self.game.zombie.update(json) } else { self.game.ct2.update(json) }
    }

    pub fn game_profile_tuning(&self) -> String {
        if self.game.zombie.supported { self.game.zombie.status() } else { self.game.ct2.status() }
    }

    // ============================================================
    // 每條指令之前看一眼
    // ============================================================

    /// `address` 現在放的是程式的第幾個位元組（不在程式區就沒有）。
    fn source(&self, address: u16) -> Option<u32> {
        (address >= 0x8000).then(|| self.cartridge.program_offset(address))
    }

    fn word(&self, at: usize) -> u16 { u16::from_le_bytes([self.bus.ram[at], self.bus.ram[at + 1]]) }

    /// 回傳 `true` 表示這條指令已經替它做完了。
    pub(super) fn watch(&mut self) -> bool {
        let pc = self.cpu.pc;
        if self.game.text_observer.enabled {
            match pc {
                0xE93D if self.source(pc) == Some(0x3E93D) =>
                    self.game.text_observer.push(6, self.cpu.a as u32, self.cpu.x as u32, 0),
                0x84E9 | 0x84F3 | 0x88B1 => self.watch_ct2_story(),
                0x8017 | 0x8218 | 0x8358 | 0x864B | 0x8663 | 0x8668 => self.watch_ct2_cloud(),
                0x8A79 | 0x8D7B => self.watch_ct2_menu(),
                _ => {}
            }
        }
        match pc {
            0x8101 | 0x8118 | 0xABB6 => self.read_ct2_level(),
            0x9462 | 0x9469 => self.start_zombie_hunter(),
            _ => false,
        }
    }

    /// 「足球小將 2」算能力和顯示等級時，大空翼的等級換成設定的值。
    /// 遊戲自己記的等級完全不動，所以存檔裡一直是真的等級。
    fn read_ct2_level(&mut self) -> bool {
        let pc = self.cpu.pc;
        let expected = match pc { 0x8101 => 0x38101, 0x8118 => 0x38118, _ => 0x02BB6 };
        // LDA ($34),Y
        if self.game.ct2.level.is_none() || self.source(pc) != Some(expected) || self.cpu.y != 3
            || [self.cartridge.program(pc), self.cartridge.program(pc + 1)] != [0xB1, 0x34] { return false; }
        let address = self.word(0x34).wrapping_add(3);
        let Some(level) = self.game.ct2.level_read(&self.bus.ram, address) else { return false };
        for address in [pc, pc + 1, 0x34, 0x35, address] { self.rd(address); }
        self.cpu.pc += 2;
        self.cpu.load_a(level);
        true
    }

    /// 「ZombieHunter」開新遊戲時的等級和錢。只換掉那一次的初始值，之後照遊戲自己的規則增減。
    fn start_zombie_hunter(&mut self) -> bool {
        let pc = self.cpu.pc;
        let (source, code) = (self.source(pc), [self.cartridge.program(pc), self.cartridge.program(pc + 1)]);
        if self.game.zombie.initial_money_instruction(pc, source, code[0], code[1]) {
            self.bus.ram[0xC8..0xCC].copy_from_slice(&[99, 99, 99, 0]);
        }
        if !self.game.zombie.initial_instruction(pc, source, code[0], code[1]) { return false; }
        self.rd(pc);
        self.rd(pc + 1);
        self.cpu.pc += 2;
        self.cpu.load_a(zombie_tuning::MAX_LEVEL);
        true
    }

    // ============================================================
    // 翻譯要看的地方
    // ============================================================

    pub fn enable_text_observer(&mut self, enabled: bool) -> bool {
        let active = self.game.text_observer.configure(enabled, &self.game.sha256);
        // 「ZombieHunter」只看畫面上每一點的字從哪來，不看程式走到哪裡
        let provenance = active || enabled && self.game.sha256 == zombie_tuning::ORIGINAL_SHA;
        self.ppu.set_text_provenance(provenance);
        provenance
    }

    /// 「ZombieHunter」選單正在排的字；其他遊戲是空的。
    pub fn zombie_menu_source(&self) -> Vec<u8> {
        if self.game.zombie.supported { self.bus.ram[0x600..0x680].to_vec() } else { Vec::new() }
    }

    /// 一個字準備寫到背景的第 `cell` 格：記下字從哪來，以及寫進去之後上下兩格各是第幾次寫入。
    fn push_glyph(&mut self, kind: u32, source: u32, address: u16, value: u8) {
        let cell = self.ppu.text_nametable_index(address);
        self.game.text_observer.push(kind, source, cell as u32, value as u32);
        self.game.text_observer.push(4, self.ppu.text_next_write_generation(cell), cell as u32,
            self.ppu.text_next_write_generation(cell + 32));
    }

    /// 劇情畫面的字和控制碼。
    fn watch_ct2_story(&mut self) {
        let pc = self.cpu.pc;
        if self.source(pc) != Some((pc - 0x8000) as u32) { return; }
        if pc == 0x88B1 {
            // 等玩家按鍵之後才會走到這裡清掉整段字
            return self.game.text_observer.push(5, 0, 0, 0);
        }
        let pointer = self.word(0x4D);
        let Some(source) = self.source(pointer).filter(|source| (0x6000..0xC000).contains(source)) else { return };
        let value = self.cartridge.program(pointer);
        if pc == 0x84F3 {
            // A 是字，X、Y 是背景位址
            let address = u16::from_be_bytes([self.cpu.x, self.cpu.y]);
            if value != self.cpu.a || value >= 0xD8
                || !(0x2000..0x2FC0).contains(&address) || address & 0x3FF >= 0x3C0 { return; }
            self.push_glyph(1, source, address, value);
        } else if value >= 0xE8 {
            self.game.text_observer.push(2, source, 0, value as u32);
        }
    }

    /// 比賽中對話框的字，一次排一整列。
    fn watch_ct2_cloud(&mut self) {
        let pc = self.cpu.pc;
        if self.source(pc) != Some(0x30000 + (pc - 0x8000) as u32) { return; }
        if matches!(pc, 0x8017 | 0x8218) { return self.game.text_observer.push(5, 0, 0, 0); }
        // 球員名字後面的「くん」直接寫在指令裡，其他的從字串表讀
        let address = if matches!(pc, 0x8663 | 0x8668) { pc - 1 } else {
            self.word(if pc == 0x8358 { 0x5F } else { 0x30 }).wrapping_add(self.cpu.y as u16)
        };
        let column = self.bus.ram[0x3B];
        self.queue_glyph(address, 0x4A6, column);
    }

    /// 選單的字；`$3C` 是 1 的那一趟排濁點，另一趟排字本身，只看前面那一趟。
    fn watch_ct2_menu(&mut self) {
        let pc = self.cpu.pc;
        if self.source(pc) != Some(0x30000 + (pc - 0x8000) as u32) || self.bus.ram[0x3C] != 1 { return; }
        let address = self.word(0x30).wrapping_add(self.cpu.y as u16);
        if !self.source(address).is_some_and(|source| (0x3F509..0x40000).contains(&source)) { return; }
        // $3A 是這一列在佇列裡的開頭，$3D 是排到第幾個字
        let queue = self.bus.ram[0x3A];
        let Some(column) = self.bus.ram[0x3D].checked_sub(queue) else { return };
        self.queue_glyph(address, 0x4A6 + queue as usize, column);
    }

    /// `address` 讀到的字正要排進 `queue` 指的那一列的第 `column` 格。
    fn queue_glyph(&mut self, address: u16, queue: usize, column: u8) {
        let Some(source) = self.source(address) else { return };
        let value = self.cpu.a;
        if value >= 0xE0 || self.cartridge.program(address) != value { return; }
        let target = self.word(queue).wrapping_add(column as u16);
        if !(0x2000..0x2FC0).contains(&target) || target & 0x3FF >= 0x3A0 { return; }
        self.push_glyph(3, source, target, value);
    }

    // ============================================================
    // 同一次遊玩裡的快速存讀
    // ============================================================

    pub fn export_save_state(&mut self) -> String { self.keep_quick_state(None) }

    pub fn export_save_state_for_slot(&mut self, slot: u32) -> String {
        if slot as usize >= QUICK_SLOTS { return String::new(); }
        self.keep_quick_state(Some(slot))
    }

    fn keep_quick_state(&mut self, slot: Option<u32>) -> String {
        if !self.cartridge.loaded { return String::new(); }
        let memory = self.memory_report().iter().map(|byte| format!("{byte:02x}")).collect::<String>();
        let token = format!("{memory}{TOKEN_MARK}{}:{}:{}", self.game.sha256, self.game.quick_count, self.cycle);
        self.game.quick_count += 1;
        let kept = QuickState { slot, token: token.clone(), state: self.state(), picture: self.ppu.frame_buffer.clone() };
        let quick = &mut self.game.quick;
        if slot.is_some() {
            quick.retain(|state| state.slot != slot);
        } else if quick.iter().filter(|state| state.slot.is_none()).count() == QUICK_SLOTS {
            let oldest = quick.iter().position(|state| state.slot.is_none()).unwrap();
            quick.remove(oldest);
        }
        quick.push(kept);
        token
    }

    /// 認不得的代號（別的遊戲、已經被蓋掉的）不會動到任何東西。
    pub fn import_save_state(&mut self, token: &str) -> bool {
        let Some(kept) = self.game.quick.iter().find(|state| state.token == token) else { return false };
        let (state, picture) = (kept.state.clone(), kept.picture.clone());
        self.game.text_observer.reset();
        if !self.restore(state) { return false; }
        self.ppu.frame_buffer = picture;
        true
    }

    /// 處理器、畫面和記憶體的內容，排法固定（檢查用的工具照這個讀）。
    fn memory_report(&self) -> Vec<u8> {
        let (cpu, ppu) = (&self.cpu, &self.ppu);
        let mut report = b"NESW\x01".to_vec();
        report.extend([cpu.a, cpu.x, cpu.y, cpu.sp, cpu.status]);
        report.extend(cpu.pc.to_le_bytes());
        report.extend(&self.bus.ram);
        report.extend([ppu.ctrl, ppu.mask, ppu.status, ppu.oam_addr]);
        report.extend(ppu.v.to_le_bytes());
        report.extend(ppu.t.to_le_bytes());
        report.extend([ppu.fine_x, ppu.write_latch as u8, ppu.data_buffer]);
        report.extend(&ppu.nametable()[..2048]);
        report.extend(&ppu.palette);
        report.extend(&ppu.oam);
        report.extend(&self.cartridge.prg_ram);
        report
    }

    pub fn debug_state(&self) -> String {
        format!("NES PC={:04X} SP={:02X} P={:02X} PPU=({}, {}) CTRL={:02X} MASK={:02X} STATUS={:02X}",
            self.cpu.pc, self.cpu.sp, self.cpu.status,
            self.ppu.line, self.ppu.dot, self.ppu.ctrl, self.ppu.mask, self.ppu.status)
    }
}

/// 修改層要換的位元組；原本的內容不對就不能用。
fn originals(kind: &str, overlays: &[ByteOverlay], original: &[u8]) -> Result<Vec<(usize, u8)>, String> {
    overlays.iter().map(|overlay| {
        let found = *original.get(overlay.offset as usize)
            .ok_or_else(|| format!("{kind} overlay {} offset is outside the ROM", overlay.id))?;
        if found != overlay.expected_original {
            return Err(format!("{kind} overlay {} expected {:#04X} at {:#X}, found {found:#04X}",
                overlay.id, overlay.expected_original, overlay.offset));
        }
        Ok((overlay.offset as usize, overlay.value))
    }).collect()
}
