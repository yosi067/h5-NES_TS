// ============================================================
// FC 標準手把
// ============================================================
// 遊戲先寫 $4016 鎖住現在按著的鍵，再一次讀一個：A、B、選擇、開始、上、下、左、右。
// 鎖著不放的時候，讀到的一直是 A。八個都讀完之後是 1。
// ============================================================

use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Controller {
    /// 現在按著的鍵，照上面的順序一個一個位元。不進存檔：讀檔的人現在按著什麼就是什麼
    #[serde(skip)]
    pub(super) buttons: u8,
    pub(super) shift: u8,
    pub(super) strobe: bool,
}

impl Controller {
    pub fn set_button(&mut self, button: u8, pressed: bool) {
        if button > 7 { return; }
        self.buttons = self.buttons & !(1 << button) | (pressed as u8) << button;
    }

    pub fn write(&mut self, data: u8) {
        if self.strobe { self.shift = self.buttons; }
        self.strobe = data & 1 != 0;
    }

    pub fn read(&mut self) -> u8 {
        if self.strobe { return self.buttons & 1; }
        let value = self.shift & 1;
        self.shift = self.shift >> 1 | 0x80;
        value
    }
}
