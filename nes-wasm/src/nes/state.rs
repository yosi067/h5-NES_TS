// ============================================================
// FC 存檔：把整台機器寫成一串位元組，再照樣放回去
// ============================================================
// 只在一格結束時存，所以處理器一定剛做完一條指令。
// 不存的有：遊戲檔和翻譯修改層（載入遊戲時就有了）、畫面（下一格就會重畫）、
// 聲音濾波器走到哪裡（從目前的音量接下去就好）、手上按著的鍵，以及算得出來的東西。
//
// 內容是 8 個字的記號，後面接 bincode 寫的 `State`。欄位不能增減或換順序，
// 要改就換一個記號，舊的照樣要讀得懂。2026 年 12 月以前的存檔由 `old_state.rs` 換過來。
// ============================================================

use super::apu::ApuState;
use super::cartridge::CartridgeState;
use super::old_state::OldState;
use super::ppu::PpuState;
use super::{Emulator, MachineState};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};

/// 存成文字時的開頭；網站靠它認出 FC 的存檔。
const PREFIX: &str = "NES-SAVE-1:";
const MARK: &[u8; 8] = b"NES-FC-2";
/// 舊存檔約 54 萬字，再長的一定不是。
const LONGEST: usize = 8_000_000;

/// 列出存檔要記的欄位，產生存檔用的結構，和拿出來、放回去的兩個方法。
macro_rules! saved {
    ($name:ident from $owner:ident { $($(#[$with:meta])* $field:ident: $type:ty,)* }) => {
        #[derive(Clone, serde::Serialize, serde::Deserialize)]
        pub(crate) struct $name { $($(#[$with])* pub $field: $type,)* }

        impl $owner {
            pub(crate) fn fields(&self) -> $name { $name { $($field: self.$field.clone(),)* } }
            pub(crate) fn set_fields(&mut self, saved: $name) { $(self.$field = saved.$field;)* }
        }
    };
}
pub(super) use saved;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct State {
    rom_sha256: String,
    machine: MachineState,
    ppu: PpuState,
    /// 四頁背景畫面
    screens: Vec<u8>,
    /// 圖案裡可以寫的那一塊（多數卡帶沒有）
    patterns: Vec<u8>,
    apu: ApuState,
    cartridge: CartridgeState,
}

impl State {
    /// 存檔可能壞掉或被改過；超出範圍的值會讓機器停不下來，先擋掉。
    fn sane(&self) -> bool {
        let now = self.machine.cycle;
        let near = |time: u64| time.abs_diff(now) < 1 << 20;
        // 剛開機讀完起點是第 9 個週期，不會更早；其他晶片只會落後處理器，不會跑到前面
        (9..1 << 60).contains(&now)
            && self.ppu.clock <= now * 3 && self.apu.at <= now && self.machine.mapper_at <= now
            && near(self.ppu.clock / 3) && self.ppu.sane() && self.apu.sane(near)
    }
}

impl Emulator {
    pub(super) fn state(&self) -> State {
        State {
            rom_sha256: self.game.sha256.clone(),
            machine: self.fields(),
            ppu: self.ppu.fields(),
            screens: self.ppu.nametable().to_vec(),
            patterns: self.ppu.chr()[self.cartridge.writable_patterns()].to_vec(),
            apu: self.apu.fields(),
            cartridge: self.cartridge.fields(),
        }
    }

    /// 放回存檔裡的樣子。不是這款遊戲的、或內容不對的，什麼都不動就回傳 `false`。
    pub(super) fn restore(&mut self, state: State) -> bool {
        let patterns = self.cartridge.writable_patterns();
        if !self.cartridge.loaded || state.rom_sha256 != self.game.sha256 || !state.sane()
            || !self.cartridge.accepts(&state.cartridge)
            || state.screens.len() != self.ppu.nametable().len() || state.patterns.len() != patterns.len() {
            return false;
        }
        let held = [self.ctrl1.buttons, self.ctrl2.buttons];
        self.set_fields(state.machine);
        [self.ctrl1.buttons, self.ctrl2.buttons] = held;
        self.cartridge.set_fields(state.cartridge);
        self.ppu.set_fields(state.ppu);
        self.apu.set_fields(state.apu);

        self.cartridge.update_windows();
        let (banks, writable) = self.cartridge.picture_banks();
        self.ppu.set_windows(self.ppu.windows(&banks), writable);
        self.ppu.nametable_mut().copy_from_slice(&state.screens);
        self.ppu.restore_chr(patterns.start, &state.patterns);
        self.ppu.resume();
        let extra = self.cartridge.mapper.resume(self.cycle);
        self.apu.resume(self.cycle, extra);
        self.resume();
        true
    }

    // ============================================================
    // 倒帶、連線
    // ============================================================

    pub fn export_rewind_state(&self) -> Vec<u8> {
        if !self.cartridge.loaded { return Vec::new(); }
        let mut bytes = MARK.to_vec();
        // 只有寫不進記憶體才會失敗
        if bincode::serialize_into(&mut bytes, &self.state()).is_err() { bytes.clear(); }
        bytes
    }

    /// 還原後要再跑一格，看到的畫面才會跟上。
    pub fn import_rewind_state(&mut self, bytes: &[u8]) -> bool {
        bytes.strip_prefix(MARK).and_then(|bytes| bincode::deserialize(bytes).ok())
            .is_some_and(|state| self.restore(state))
    }

    // ============================================================
    // 玩家的存檔
    // ============================================================

    pub fn export_persistent_save_state(&self) -> String {
        let bytes = self.export_rewind_state();
        if bytes.is_empty() { String::new() } else { format!("{PREFIX}{}", BASE64.encode(bytes)) }
    }

    pub fn import_persistent_save_state(&mut self, text: &str) -> bool {
        if text.len() > LONGEST || !self.cartridge.loaded { return false; }
        let Some(Ok(bytes)) = text.strip_prefix(PREFIX).map(|text| BASE64.decode(text)) else { return false };
        if bytes.starts_with(MARK) {
            if !self.import_rewind_state(&bytes) { return false; }
            self.show_next_picture();
            return true;
        }
        bincode::deserialize::<OldState>(&bytes).is_ok_and(|old| old.apply(self))
    }

    /// 存檔裡沒有畫面：先往前跑一格，留下那張畫面，再回到存檔的那一刻。
    pub(super) fn show_next_picture(&mut self) {
        let state = self.state();
        self.frame_with(&mut |_| false);
        self.restore(state);
    }
}
