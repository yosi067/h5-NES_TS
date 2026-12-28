// ============================================================
// 手把、機種代碼和 Game Gear 的連線埠
// ============================================================

use serde::{Deserialize, Serialize};

/// 外面送進來的按鍵：0 = 鍵 1、1 = 鍵 2、3 = Start（Master System 的暫停）、4–7 = 上下左右
const BUTTON_1: u8 = 0x01;
const BUTTON_2: u8 = 0x02;
pub const START: u8 = 0x08;

/// 欄位和順序就是存檔格式，不能改
#[derive(Clone, Serialize, Deserialize)]
pub struct Joypad {
    /// 兩支手把按著的鍵；Game Gear 只有第一支。不進存檔，讀檔的人現在按著什麼就是什麼
    #[serde(skip)]
    pub buttons: [u8; 2],
    /// Game Gear 的埠 $00–$06：Start 和地區、連線用的暫存器、立體聲
    link: [u8; 7],
    /// 埠 $3F：TH、TR 接腳的方向和電位。遊戲靠它認地區，也用來鎖定水平計數器
    pins: u8,
    /// Master System 的埠 $3E：第 2 位元是 1 的時候手把晶片關掉（遊戲找 FM 音源時會這樣做）
    pub memory_control: u8,
    /// 上一格就按著暫停，要放開再按才算下一次
    pub pause_held: bool,
}

impl Joypad {
    /// japan：這台是不是日本機，有些遊戲會照這個換語言
    pub fn new(japan: bool) -> Self {
        let mode = if japan { 0x80 } else { 0xC0 };
        Joypad { buttons: [0; 2], link: [mode, 0x00, 0xFF, 0x00, 0xFF, 0x00, 0xFF], pins: 0xFF, memory_control: 0xA8, pause_held: false }
    }

    pub fn japan(&self) -> bool { self.link[0] & 0x40 == 0 }

    /// 換成另一個狀態，但手上按著的鍵不變
    pub fn restore(&mut self, state: Joypad) { *self = Joypad { buttons: self.buttons, ..state }; }

    pub fn read_link(&self, port: u8) -> u8 {
        match port {
            0 => self.link[0] & if self.buttons[0] & START != 0 { 0x7F } else { 0xFF },
            // 沒接連線的電纜：設成輸入的接腳讀到 1，設成輸出的讀到自己寫的值
            1 => (self.link[1] & !(self.link[2] & 0x7F)) | (self.link[2] & 0x7F),
            2..=5 => self.link[port as usize],
            _ => 0xFF,
        }
    }

    pub fn write_link(&mut self, port: u8, value: u8) {
        match port {
            1..=3 | 6 => self.link[port as usize] = value,
            // 低 3 位元是連線的狀態，只能讀
            5 => self.link[5] = value & 0xF8,
            _ => {}
        }
    }

    /// 埠 $3F。回傳 TH 是不是從低變高
    pub fn write_pins(&mut self, value: u8) -> bool {
        let rising = !self.pins & value & 0xA0 != 0;
        // 日本的 Master System 讀不回自己送出去的電位，遊戲就是靠這個認地區
        self.pins = if self.japan() { value & 0x0F } else { value };
        rising
    }

    /// 埠 $DC（low = true）、$DD；按著是 0
    pub fn read(&self, low: bool) -> u8 {
        let lines = self.buttons.map(|b| !((b >> 4) | (b & BUTTON_1) << 4 | (b & BUTTON_2) << 4));
        // 設成輸出的接腳讀到的是自己送出去的電位
        let output = |direction: u8, level: u8, bit: u8, from: u8| {
            if self.pins & direction != 0 { from & bit } else if self.pins & level != 0 { bit } else { 0 }
        };
        if low {
            (lines[0] & 0x1F) | output(0x01, 0x10, 0x20, lines[0]) | (lines[1] & 0x03) << 6
        } else {
            (lines[1] >> 2 & 0x07) | output(0x04, 0x40, 0x08, lines[1] >> 2) | 0x30
                | output(0x02, 0x20, 0x40, 0xFF) | output(0x08, 0x80, 0x80, 0xFF)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_pads_and_the_region_pins_read_like_the_real_ports() {
        let mut pad = Joypad::new(false);
        assert_eq!((pad.read(true), pad.read(false)), (0xFF, 0xFF));
        pad.buttons = [0x10 | BUTTON_1, 0x80 | BUTTON_2];
        // 一號：上、鍵 1；二號：右、鍵 2
        assert_eq!((pad.read(true), pad.read(false)), (0xEE, 0xF5));
        // 遊戲把兩支的 TH 設成輸出，送低電位、再送高電位：日本以外的主機讀到的就是自己送的，日本機都是低
        for (japan, high) in [(false, 0xFF), (true, 0x3F)] {
            let mut pad = Joypad::new(japan);
            assert!(!pad.write_pins(0x55));
            assert_eq!(pad.read(false), 0x3F);
            assert!(pad.write_pins(0xF5));
            assert_eq!(pad.read(false), high);
        }
    }

    #[test]
    fn start_and_the_link_registers() {
        assert_eq!(Joypad::new(true).read_link(0), 0x80);
        let mut pad = Joypad::new(false);
        assert_eq!(pad.read_link(0), 0xC0);
        pad.buttons[0] = START;
        assert_eq!(pad.read_link(0), 0x40);
        assert_eq!([1, 2, 3, 4, 5, 6].map(|p| pad.read_link(p)), [0x7F, 0xFF, 0x00, 0xFF, 0x00, 0xFF]);
        pad.write_link(1, 0xA5);
        pad.write_link(2, 0x0F);
        pad.write_link(5, 0xFF);
        assert_eq!([1, 2, 5].map(|p| pad.read_link(p)), [0xAF, 0x0F, 0xF8]);
    }
}
