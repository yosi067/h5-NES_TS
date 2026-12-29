// ============================================================
// 按鍵（$FF00）
// ============================================================
// 位元 4 = 0 選方向鍵、位元 5 = 0 選 A/B/Select/Start；低 4 位元 0 = 按下。
// 外面給的編號（和 FC 相同）：0 A、1 B、2 Select、3 Start、4 上、5 下、6 左、7 右
// ============================================================

use super::timer::NEVER;

#[derive(Clone)]
pub struct Joypad {
    /// 玩家現在按著的鍵。一格開始才接上去：連線和倒帶時，同樣的存檔配同樣的按鍵，結果就一定一樣。
    held: u8,
    pub(super) buttons: u8,
    /// 寫進去的選擇位元（0x30）
    pub(super) select: u8,
    /// 線路上實際有效的選擇：放開選擇線要一點時間，這段時間兩排都算選到
    pub(super) wired: u8,
    pub(super) settle: u64,
    /// 低 4 位元現在的電位
    pub(super) lines: u8,
}

impl Joypad {
    pub fn new() -> Self {
        Joypad { held: 0, buttons: 0, select: 0, wired: 0, settle: NEVER, lines: 0x0F }
    }

    pub fn read(&self) -> u8 {
        0xC0 | self.select | self.lines
    }

    /// 重算電位，任何一條從 1 變 0 就回傳 true（要發中斷）
    fn update(&mut self) -> bool {
        let mut low = 0;
        if self.wired & 0x20 == 0 {
            low |= self.buttons & 0x0F;
        }
        if self.wired & 0x10 == 0 {
            let (up, down, left, right) = (self.buttons >> 4 & 1, self.buttons >> 5 & 1, self.buttons >> 6 & 1, self.buttons >> 7);
            low |= right | left << 1 | up << 2 | down << 3;
        }
        let before = self.lines;
        self.lines = !low & 0x0F;
        before & !self.lines != 0
    }

    pub fn set_button(&mut self, button: u8, pressed: bool) {
        let bit = 1 << (button & 7);
        if pressed { self.held |= bit } else { self.held &= !bit }
    }

    /// 一格的開頭：接上玩家現在按著的鍵
    pub fn connect(&mut self) -> bool {
        self.buttons = self.held;
        self.update()
    }

    /// 重新開機：按著的鍵還是按著
    pub fn reset(&mut self) {
        *self = Joypad { held: self.held, ..Self::new() };
        self.connect();
    }

    /// 算到 t（存取時間比 settle 大才看得到）
    pub fn run(&mut self, t: u64) -> bool {
        if t <= self.settle {
            return false;
        }
        self.settle = NEVER;
        self.wired = self.select;
        self.update()
    }

    pub fn write(&mut self, t: u64, v: u8) -> bool {
        let new = v & 0x30;
        if new == self.select {
            return false;
        }
        let rising = new & !self.select;
        let delay = if rising & 0x10 != 0 { 24 } else if rising != 0 { 12 } else { 0 };
        // 前一次還沒穩定就又寫，等兩次裡比較晚的
        let pending = if self.settle == NEVER { 0 } else { self.settle + 1 - t };
        let wait = pending.max(delay);
        self.wired = if wait > 0 { new & self.select } else { new };
        self.select = new;
        self.settle = if wait > 0 { t + wait - 1 } else { NEVER };
        self.update()
    }
}
