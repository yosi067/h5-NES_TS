// ============================================================
// SNES 控制器 - 12 鍵手把模擬
// ============================================================
// B, Y, Select, Start, Up, Down, Left, Right, A, X, L, R
// 遊戲有兩種讀法：主機自動讀好放在 $4218-$421F，或是自己從 $4016/$4017 一顆一顆讀。
// ============================================================

/// SNES 控制器按鈕定義
/// 按鈕在 16-bit 暫存器中的位元位置
pub mod buttons {
    pub const B: u16      = 1 << 15;  // bit 15
    pub const Y: u16      = 1 << 14;  // bit 14
    pub const SELECT: u16 = 1 << 13;  // bit 13
    pub const START: u16  = 1 << 12;  // bit 12
    pub const UP: u16     = 1 << 11;  // bit 11
    pub const DOWN: u16   = 1 << 10;  // bit 10
    pub const LEFT: u16   = 1 << 9;   // bit 9
    pub const RIGHT: u16  = 1 << 8;   // bit 8
    pub const A: u16      = 1 << 7;   // bit 7
    pub const X: u16      = 1 << 6;   // bit 6
    pub const L: u16      = 1 << 5;   // bit 5
    pub const R: u16      = 1 << 4;   // bit 4
}

pub struct Controller {
    /// 當前按鈕狀態 (16-bit, 按下=1)
    pub state: u16,
    /// 自動讀取結果 (latched)
    pub auto_read_result: u16,
    // $4016/$4017 一顆一顆讀的進度
    pub(crate) strobe: bool,
    pub(crate) shift: u16,
}

impl Controller {
    pub fn new() -> Self {
        Controller {
            state: 0,
            auto_read_result: 0,
            strobe: false,
            shift: 0xFFFF,
        }
    }

    /// 設定按鈕狀態
    /// button: 0=B, 1=Y, 2=Select, 3=Start, 4=Up, 5=Down, 6=Left, 7=Right,
    ///         8=A, 9=X, 10=L, 11=R
    pub fn set_button(&mut self, button: u8, pressed: bool) {
        let mask = match button {
            0  => buttons::B,
            1  => buttons::Y,
            2  => buttons::SELECT,
            3  => buttons::START,
            4  => buttons::UP,
            5  => buttons::DOWN,
            6  => buttons::LEFT,
            7  => buttons::RIGHT,
            8  => buttons::A,
            9  => buttons::X,
            10 => buttons::L,
            11 => buttons::R,
            _  => return,
        };
        if pressed {
            self.state |= mask;
        } else {
            self.state &= !mask;
        }
    }

    /// 遊戲看到的按鈕。真的方向鍵是一整塊，不可能左右或上下同時按到，有些遊戲遇到會出錯；
    /// 鍵盤按得出來，所以同時按的時候算右、算下（和 Snes9x 一樣）。
    fn pressed(&self) -> u16 {
        let mut on = self.state;
        if on & buttons::RIGHT != 0 { on &= !buttons::LEFT; }
        if on & buttons::DOWN != 0 { on &= !buttons::UP; }
        on
    }

    /// 執行自動讀取（VBlank 期間由硬體觸發）
    pub fn auto_read(&mut self) {
        self.auto_read_result = self.pressed();
        self.shift = 0xFFFF;
    }

    /// 寫 $4016 位元 0：放開的那一刻鎖定目前的按鈕，接著就能一顆一顆讀。
    pub fn write_strobe(&mut self, on: bool) {
        if on || self.strobe {
            self.shift = self.pressed();
        }
        self.strobe = on;
    }

    /// 讀 $4016/$4017 位元 0：依 B、Y、Select… 的順序每次一顆，16 顆讀完之後都是 1。
    /// 勇者鬥惡龍 3、6 就是看自動讀取之後是不是 1，來判斷有沒有接手把。
    pub fn read_serial(&mut self) -> u8 {
        if self.strobe {
            return (self.pressed() >> 15) as u8;
        }
        let bit = (self.shift >> 15) as u8;
        self.shift = (self.shift << 1) | 1;
        bit
    }

    /// 讀進沒有記錄進度的舊存檔之後：當作都讀完了。
    pub fn finish_serial(&mut self) {
        self.strobe = false;
        self.shift = 0xFFFF;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opposite_directions_never_reach_the_game_together() {
        let mut pad = Controller::new();
        (4..=7).for_each(|direction| pad.set_button(direction, true));
        pad.auto_read();
        assert_eq!(pad.auto_read_result, buttons::DOWN | buttons::RIGHT);
        pad.set_button(7, false);
        pad.auto_read();
        assert_eq!(pad.auto_read_result, buttons::DOWN | buttons::LEFT, "放開右邊，還按著的左邊就回來");
    }

    #[test]
    fn serial_reads_go_button_by_button_then_stay_one() {
        let mut pad = Controller::new();
        pad.set_button(0, true); // B
        pad.set_button(8, true); // A
        pad.write_strobe(true);
        pad.write_strobe(false);

        let bits: Vec<u8> = (0..18).map(|_| pad.read_serial()).collect();

        assert_eq!(bits, [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 1]);
    }

    #[test]
    fn auto_read_leaves_a_connected_pad_reading_one() {
        // 勇者鬥惡龍 3、6 讀到 0 會當作沒接手把，按什麼都沒反應
        let mut pad = Controller::new();
        pad.write_strobe(true);
        pad.write_strobe(false);
        pad.auto_read();

        assert_eq!(pad.read_serial(), 1);
    }
}
