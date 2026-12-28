// ============================================================
// RTC-4513：天外魔境 ZERO 卡帶裡的時鐘
// ============================================================
// 遊戲照現實的日期和時間發生事情：節日、祭典、店家幾點開門。卡帶裡有電池，關機的時候它也繼續走。
//
//   $4840  1 開始和時鐘說話，0 講完了
//   $4841  依序寫：$3（要設定）或 $C（要讀），從第幾格開始，然後一格一格的資料
//   $4842  最高位元：這一格好了
//
//   第幾格  0 1 秒｜2 3 分｜4 5 時｜6 7 日｜8 9 月｜10 11 年｜12 星期｜13 14 15 設定
//
// 每格 4 個位元。玩的時候照遊戲裡的時間走，不看電腦的時鐘，這樣兩個人連線、倒帶之後才會每次都一樣。
// 現在是幾點，由網頁在打開遊戲和讀存檔的時候告訴它。
//
// 每一格的意思：https://problemkaputt.de/fullsnes.htm 的 SPC7110 with RTC-4513 一節。
// ============================================================

use serde::{Deserialize, Serialize};

/// 一秒有幾個主時脈
const SECOND: u32 = 21_477_272;
const DAY: i64 = 86_400;

/// 和存檔記憶體放在一起的時候用這幾個字認
const MARK: &[u8; 8] = b"RTC-4513";
pub const BATTERY_SIZE: usize = 32;

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub(super) enum Step { Off, Command, Start { write: bool }, Data { write: bool } }

/// 整個照樣存進存檔，欄位不能改
#[derive(Clone, Serialize, Deserialize)]
pub struct Rtc4513 {
    digits: [u8; 16],
    /// 這些數字是 1970 年起第幾秒的時候的；0 代表還沒有人說過現在幾點
    now: i64,
    /// 這一秒走了幾個主時脈
    clocks: u32,
    /// 遊戲正在和時鐘說話的時候，數字先不動，過了幾秒記在這裡
    waiting: i64,
    pub(super) step: Step,
    pub(super) index: u8,
    pub(super) ready: bool,
}

impl Rtc4513 {
    /// 還沒設定過：停在 2000 年 1 月 1 日，等遊戲請玩家設定
    pub fn new() -> Self {
        Rtc4513 {
            digits: [0, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 15, 6],
            now: 0, clocks: 0, waiting: 0, step: Step::Off, index: 0, ready: false,
        }
    }

    pub fn read(&mut self, addr: u16) -> u8 {
        match addr {
            0x4841 if !matches!(self.step, Step::Off | Step::Command) => {
                self.ready = true;
                self.digits[self.next_index()]
            }
            0x4842 => (std::mem::take(&mut self.ready) as u8) << 7,
            0x4840 => (self.step != Step::Off) as u8,
            _ => 0,
        }
    }

    pub fn write(&mut self, addr: u16, value: u8) {
        match (addr, self.step) {
            (0x4840, _) if value & 1 == 0 => {
                self.step = Step::Off;
                let waited = std::mem::take(&mut self.waiting);
                self.pass(waited);
            }
            (0x4840, _) => (self.step, self.ready) = (Step::Command, true),
            (0x4841, Step::Command) => {
                if let 0x3 | 0xC = value {
                    (self.step, self.index, self.ready) = (Step::Start { write: value == 0x3 }, 0, true);
                }
            }
            (0x4841, Step::Start { write }) => (self.step, self.index, self.ready) = (Step::Data { write }, value & 15, true),
            (0x4841, Step::Data { write: true }) => {
                self.ready = true;
                let index = self.next_index();
                self.set(index, value & 15);
            }
            _ => {}
        }
    }

    fn next_index(&mut self) -> usize {
        let index = self.index;
        self.index = (index + 1) & 15;
        index as usize
    }

    fn set(&mut self, index: usize, value: u8) {
        let second = self.digits[1] * 10 + self.digits[0];
        match index {
            // 對時到整分：30 秒以上算下一分鐘
            13 if value & 8 != 0 => {
                self.digits[..2].fill(0);
                self.pass(if second >= 30 { 60 } else { 0 });
            }
            // 重新開始數秒
            15 if value & 1 != 0 => self.digits[..2].fill(0),
            _ => {}
        }
        self.digits[index] = value;
    }

    /// 每條掃描線呼叫一次
    pub fn tick(&mut self, clocks: i32) {
        self.clocks += clocks as u32;
        if self.clocks >= SECOND {
            self.clocks -= SECOND;
            self.go_to(self.now + 1);
        }
    }

    /// 網頁說現在是幾點：時鐘追上這段時間
    pub fn set_time(&mut self, now: i64) {
        if self.now == 0 {
            // 第一次知道時間，不知道過了多久
            self.now = now;
        }
        self.clocks = 0;
        self.go_to(now);
    }

    fn go_to(&mut self, now: i64) {
        let passed = now - self.now;
        self.now = now;
        if self.step == Step::Off { self.pass(passed) } else { self.waiting += passed }
    }

    /// 過了幾秒；電腦的時間往回調的話會是負的
    fn pass(&mut self, seconds: i64) {
        // 第 13 格位元 0 是暫停，第 15 格位元 0、1 是停止
        if seconds == 0 || self.digits[13] & 1 != 0 || self.digits[15] & 3 != 0 {
            return;
        }
        let two = |at: usize| (self.digits[at + 1] * 10 + self.digits[at]) as i64;
        let year = two(10) + if two(10) >= 90 { 1900 } else { 2000 };
        let today = days_since_1970(year, two(8).clamp(1, 12), two(6).clamp(1, 31));
        let total = today * DAY + two(4) * 3600 + two(2) * 60 + two(0) + seconds;
        let (date, time) = (total.div_euclid(DAY), total.rem_euclid(DAY));
        let (year, month, day) = date_of(date);
        for (at, value) in [(0, time % 60), (2, time / 60 % 60), (4, time / 3600), (6, day), (8, month), (10, year.rem_euclid(100))] {
            (self.digits[at], self.digits[at + 1]) = ((value % 10) as u8, (value / 10) as u8);
        }
        self.digits[12] = (self.digits[12] as i64 + date - today).rem_euclid(7) as u8;
    }

    // === 關機之後也要記得：和卡帶的存檔放在一起 ===

    /// 換算成今天零點的樣子再存。時鐘照常走的話一整天存出來都一樣，
    /// 網頁才不會把「又過了幾秒」當成新的進度，一直往雲端送。
    pub fn battery(&self) -> [u8; BATTERY_SIZE] {
        let mut midnight = self.clone();
        let today = self.now.rem_euclid(DAY);
        midnight.pass(self.waiting - today);
        let mut out = [0; BATTERY_SIZE];
        out[..8].copy_from_slice(MARK);
        out[8..24].copy_from_slice(&midnight.digits);
        out[24..].copy_from_slice(&(self.now - today).to_le_bytes());
        out
    }

    /// Snes9x 存的時鐘：16 格數字，加上那是什麼時候的
    pub fn from_snes9x(saved: &[u8]) -> Option<Self> {
        let saved: &[u8; 20] = saved.try_into().ok()?;
        let now = u32::from_le_bytes(saved[16..].try_into().unwrap()) as i64;
        Some(Rtc4513 { digits: std::array::from_fn(|i| saved[i] & 15), now, ..Self::new() })
    }

    pub fn load_battery(&mut self, saved: &[u8]) {
        if saved.len() == BATTERY_SIZE && saved.starts_with(MARK) {
            self.digits = std::array::from_fn(|i| saved[8 + i] & 15);
            self.now = i64::from_le_bytes(saved[24..].try_into().unwrap());
        }
    }
}

/// 西元年月日是 1970 年 1 月 1 日之後的第幾天。一年從三月算起，閏日就固定在最後面。
fn days_since_1970(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let day_of_year = (153 * ((month + 9) % 12) + 2) / 5 + day - 1;
    year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400) + day_of_year - 719_468
}

fn date_of(days: i64) -> (i64, i64, i64) {
    let days = days + 719_468;
    // 400 年剛好是 146,097 天；先估一個年份，再往回對
    let mut year = (days * 400).div_euclid(146_097);
    let start = |year: i64| year * 365 + year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400);
    while start(year) > days { year -= 1; }
    while start(year + 1) <= days { year += 1; }
    let day_of_year = days - start(year);
    let month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    (if month <= 2 { year + 1 } else { year }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn send(clock: &mut Rtc4513, bytes: &[u8]) {
        clock.write(0x4840, 0);
        clock.write(0x4840, 1);
        for byte in bytes { clock.write(0x4841, *byte); }
    }

    /// 讀出來的 13 格，從星期、年往秒排
    fn show(clock: &mut Rtc4513) -> String {
        send(clock, &[0x0C, 0]);
        let mut digits: Vec<String> = (0..13).map(|_| clock.read(0x4841).to_string()).collect();
        clock.write(0x4840, 0);
        digits.reverse();
        digits.concat()
    }

    /// 96 年 12 月 31 日 23:59:58，星期二
    fn set() -> Rtc4513 {
        let mut clock = Rtc4513::new();
        clock.set_time(1_000_000_000);
        send(&mut clock, &[3, 0, 8, 5, 9, 5, 3, 2, 1, 3, 2, 1, 6, 9, 2, 2, 0, 4]);
        clock.write(0x4840, 0);
        clock
    }

    fn seconds(clock: &mut Rtc4513, count: u32) {
        for _ in 0..(count as u64 * SECOND as u64).div_ceil(1364) { clock.tick(1364); }
    }

    #[test]
    fn keeps_time_while_playing_and_while_the_console_is_off() {
        let mut clock = set();
        assert_eq!(show(&mut clock), "2961231235958");
        seconds(&mut clock, 3);
        assert_eq!(show(&mut clock), "3970101000001");

        // 關機一個半月，1997 年二月只有 28 天
        let mut saved = Rtc4513::new();
        saved.load_battery(&clock.battery());
        saved.set_time(1_000_000_003 + 58 * DAY + 3600);
        assert_eq!(show(&mut saved), "5970228010001");
        saved.set_time(1_000_000_003 + 59 * DAY);
        assert_eq!(show(&mut saved), "6970301000001");
        // 電腦的時間往回調
        saved.set_time(1_000_000_003);
        assert_eq!(show(&mut saved), "3970101000001");
    }

    /// 存檔只有在遊戲調了時鐘、或換了一天的時候才會變
    #[test]
    fn the_battery_changes_only_when_something_happened() {
        let mut clock = set();
        let saved = clock.battery();
        seconds(&mut clock, 100);
        assert_eq!(clock.battery(), saved);
        // 正在和時鐘說話的時候存檔，等著要加上去的那幾秒也要算
        send(&mut clock, &[0x0C, 0]);
        seconds(&mut clock, 5);
        assert_eq!(clock.battery(), saved);
        clock.write(0x4840, 0);
        clock.set_time(1_000_000_000 + DAY);
        assert_ne!(clock.battery(), saved);
        let mut later = Rtc4513::new();
        later.load_battery(&saved);
        later.set_time(1_000_000_000 + DAY);
        assert_eq!((later.battery(), show(&mut later)), (clock.battery(), show(&mut clock)));

        send(&mut clock, &[3, 4, 7]);
        clock.write(0x4840, 0);
        assert_ne!(clock.battery(), later.battery(), "玩家調過時間");
        // 還沒設定的時鐘停著，放幾天都一樣
        let mut still = Rtc4513::new();
        still.set_time(1_000_000_000);
        let digits = still.battery()[8..24].to_vec();
        still.set_time(1_000_000_000 + 40 * DAY);
        assert_eq!(still.battery()[8..24], digits);
    }

    #[test]
    fn stands_still_until_set_and_while_the_game_is_talking_to_it() {
        let mut clock = Rtc4513::new();
        clock.set_time(1_000_000_000);
        clock.set_time(1_000_500_000);
        assert_eq!(show(&mut clock), "0000101000000");

        let mut clock = set();
        send(&mut clock, &[0x0C, 0]);
        assert_eq!(clock.read(0x4841), 8);
        seconds(&mut clock, 5);
        assert_eq!([(); 3].map(|_| clock.read(0x4841)), [5, 9, 5], "講到一半數字不會變");
        assert_eq!(show(&mut clock), "3970101000003");
    }

    #[test]
    fn leap_days_exist_only_in_leap_years() {
        for (year, month, day) in [(1996, 2, 29), (2000, 2, 29), (2023, 3, 1), (2089, 12, 31), (1990, 1, 1)] {
            assert_eq!(date_of(days_since_1970(year, month, day)), (year, month, day));
        }
        assert_eq!(days_since_1970(1970, 1, 1), 0);
        assert_eq!(days_since_1970(2000, 3, 1) - days_since_1970(2000, 2, 28), 2);
        assert_eq!(days_since_1970(2023, 3, 1) - days_since_1970(2023, 2, 28), 1);
        for day in 7_000..45_000 {
            let (year, month, date) = date_of(day);
            assert_eq!(days_since_1970(year, month, date), day);
        }
    }
}
