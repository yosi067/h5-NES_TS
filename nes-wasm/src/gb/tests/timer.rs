// DIV、TIMA、序列埠、按鍵

use super::*;

const DIV: u16 = 0xFF04;
const TIMA: u16 = 0xFF05;
const TMA: u16 = 0xFF06;
const TAC: u16 = 0xFF07;
const SB: u16 = 0xFF01;
const SC: u16 = 0xFF02;

/// 剛寫過 DIV 的機器；t = 0 就是計數器歸零的那次寫入
struct Counter {
    e: GbEmulator,
    zero: u64,
}

impl Counter {
    fn new() -> Self {
        let mut e = machine(&[]);
        e.write(LCDC, 0);
        let zero = e.now;
        e.write(DIV, 0);
        e.iflag = 0;
        Counter { e, zero }
    }
    fn read(&mut self, t: u64, a: u16) -> u8 {
        assert!(self.zero + t >= self.e.now);
        self.e.now = self.zero + t;
        self.e.read(a)
    }
    fn write(&mut self, t: u64, a: u16, v: u8) {
        assert!(self.zero + t >= self.e.now);
        self.e.now = self.zero + t;
        self.e.write(a, v);
    }
}

#[test]
fn div_counts_every_256_dots_from_the_last_write() {
    let mut c = Counter::new();
    assert_eq!((c.read(252, DIV), c.read(256, DIV), c.read(508, DIV), c.read(512, DIV)), (0, 1, 1, 2));
    c.write(600, DIV, 0x77);
    assert_eq!((c.read(852, DIV), c.read(856, DIV)), (0, 1));
}

#[test]
fn tima_follows_the_selected_rate() {
    for (tac, period) in [(4, 1024), (5, 16), (6, 64), (7, 256)] {
        let mut c = Counter::new();
        c.write(4, TAC, tac);
        for n in 1..=5 {
            assert_eq!(c.read(n * period - 4, TIMA), n as u8 - 1, "TAC={tac}");
            assert_eq!(c.read(n * period, TIMA), n as u8, "TAC={tac}");
        }
    }
    let mut c = Counter::new();
    c.write(4, TAC, 1);
    assert_eq!(c.read(5000, TIMA), 0, "沒打開就不會數");
}

/// TIMA 在 t = 16 溢位的樣子
fn about_to_overflow() -> Counter {
    let mut c = Counter::new();
    c.write(4, TMA, 0x42);
    c.write(8, TIMA, 0xFF);
    c.write(12, TAC, 5);
    c
}

#[test]
fn overflow_reads_zero_for_one_machine_cycle_before_the_reload() {
    let mut c = about_to_overflow();
    assert_eq!(c.read(16, TIMA), 0);
    assert_eq!(c.read(20, TIMA), 0x42);
    let mut c = about_to_overflow();
    assert_eq!(c.read(16, IF), 0xE0, "中斷也晚一個 M-cycle");
    assert_eq!(c.read(20, IF), 0xE4);
}

#[test]
fn writes_around_the_reload_behave_like_hardware() {
    // 空檔裡寫 TIMA：不載入，也沒有中斷
    let mut c = about_to_overflow();
    c.write(16, TIMA, 0x10);
    assert_eq!((c.read(24, TIMA), c.read(28, IF)), (0x10, 0xE0));
    // 正在載入的那一刻寫 TIMA：沒有用
    let mut c = about_to_overflow();
    c.write(20, TIMA, 0x10);
    assert_eq!((c.read(24, TIMA), c.read(28, IF)), (0x42, 0xE4));
    // 正在載入的那一刻寫 TMA：新值直接進去；晚一步就等下一次
    for (t, want) in [(16, 0x10), (20, 0x10), (24, 0x42)] {
        let mut c = about_to_overflow();
        c.write(t, TMA, 0x10);
        assert_eq!(c.read(28, TIMA), want, "t={t}");
    }
}

#[test]
fn writing_div_or_tac_can_tick_tima() {
    // TIMA 看的是計數器某一位元從 1 變 0；TAC=4 看第 9 位（512）
    for (t, want) in [(508, 0), (512, 1)] {
        let mut c = Counter::new();
        c.write(4, TAC, 4);
        c.write(t, DIV, 0);
        assert_eq!(c.read(t + 4, TIMA), want, "寫 DIV，t={t}");
        let mut c = Counter::new();
        c.write(4, TAC, 4);
        c.write(t, TAC, 0);
        assert_eq!(c.read(t + 4, TIMA), want, "關掉計時器，t={t}");
    }
    // 換成另一個位元：原本 1、新的 0 才會多數一次（t=512+16 時第 9 位是 1、第 3 位是 0）
    let mut c = Counter::new();
    c.write(4, TAC, 4);
    c.write(528, TAC, 5);
    assert_eq!(c.read(532, TIMA), 1);
    let mut c = Counter::new();
    c.write(4, TAC, 4);
    c.write(520, TAC, 5);
    assert_eq!(c.read(524, TIMA), 0);
}

#[test]
fn a_long_wait_counts_every_overflow() {
    // 每 16 T 一次、從 $F0 重數：每 256 T 溢位一次。中間都沒有人看，最後一次補齊。
    let mut c = Counter::new();
    c.write(4, TMA, 0xF0);
    c.write(8, TIMA, 0xF0);
    c.write(12, TAC, 5);
    assert_eq!(c.read(256 * 1000 + 16 * 5, TIMA), 0xF5);
}

#[test]
fn serial_shifts_in_ones_and_interrupts_after_eight_bits() {
    // 時脈跟著 DIV：每 512 T 一位元，不是從寫入那一刻起算
    let mut c = Counter::new();
    c.write(100, SB, 0x00);
    c.write(104, SC, 0x81);
    assert_eq!(c.read(508, SB), 0x00);
    assert_eq!(c.read(512, SB), 0x01);
    assert_eq!(c.read(1024, SB), 0x03);
    assert_eq!((c.read(4088, SC), c.read(4092, IF)), (0xFF, 0xE0));
    assert_eq!((c.read(4096, IF), c.read(4100, SC), c.read(4104, SB)), (0xE8, 0x7F, 0xFF));
    // 時脈線正好是高的時候重寫 SC，線會先掉下來，馬上移一位；位元數也重新數
    let mut c = Counter::new();
    c.write(100, SB, 0x00);
    c.write(104, SC, 0x81);
    c.write(300, SC, 0x81);
    assert_eq!((c.read(304, SB), c.read(764, SB), c.read(768, SB)), (0x01, 0x01, 0x03));
    c.write(900, SB, 0x5A);
    assert_eq!(c.read(904, SB), 0x5A);
    // 等別人給時脈：沒有人接，永遠不會好
    let mut c = Counter::new();
    c.write(104, SC, 0x80);
    assert_eq!((c.read(50_000, SC), c.read(50_004, IF)), (0xFE, 0xE0));
}

#[test]
fn timer_interrupts_arrive_on_time_even_when_nobody_looks() {
    // 計時器中斷每 256 T 一次，中斷程式只把 B 加 1；CPU 停在 HALT
    let mut e = machine(&[(0x50, &[0x04, 0xD9]), (0x150, &[0x76, 0x18, 0xFD])]);
    e.write(LCDC, 0);
    e.write(TMA, 0xF0);
    e.write(TAC, 5);
    (e.pc, e.sp, e.ie, e.iflag, e.ime, e.alarm, e.regs) = (0x150, 0xDFF0, 4, 0, true, 0, [0; 8]);
    e.write(TIMA, 0xF0);
    let start = e.now;
    while e.now < start + 256 * 200 + 128 {
        e.run::<true>();
    }
    assert_eq!(e.regs[0], 200);
}

// ===== 按鍵 =====

const P1: u16 = 0xFF00;

/// 0 A、1 B、2 Select、3 Start、4 上、5 下、6 左、7 右
#[test]
fn every_button_shows_up_on_its_own_line() {
    let lines = [(0, 0x10, 0), (1, 0x10, 1), (2, 0x10, 2), (3, 0x10, 3), (7, 0x20, 0), (6, 0x20, 1), (4, 0x20, 2), (5, 0x20, 3)];
    for (button, select, bit) in lines {
        let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
        e.set_button(0, button, true);
        e.frame();
        e.write(P1, select);
        e.now += 64;
        assert_eq!(e.read(P1) & 0x0F, 0x0F & !(1 << bit), "按鍵 {button}");
        e.write(P1, select ^ 0x30);
        e.now += 64;
        assert_eq!(e.read(P1) & 0x0F, 0x0F, "按鍵 {button} 不能出現在另一排");
        e.write(P1, select);
        e.set_button(0, button, false);
        e.frame();
        assert_eq!(e.read(P1) & 0x0F, 0x0F);
    }
}

#[test]
fn a_second_pad_never_touches_the_buttons() {
    // 網站會把兩支手把的狀態都送過來（朋友觀戰、讀檔、倒帶之後）。GB 只有一組按鍵，
    // 第二支的「全部放開」不能把正在按的鍵清掉，按了也不能有反應。
    let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
    e.write(P1, 0x20);
    e.set_button(0, 7, true);
    let save = e.export_state_binary();
    for load in [false, true] {
        if load {
            assert!(e.import_state_binary(&save));
        }
        for button in 0..8 {
            e.set_button(1, button, false);
        }
        e.set_button(1, 6, true);
        e.set_button(2, 5, true);
        e.frame();
        assert_eq!(e.read(P1) & 0x0F, 0x0E, "只有第一支按著的右");
    }
}

#[test]
fn a_press_interrupts_only_when_its_row_is_selected() {
    for (select, want) in [(0x10, 0), (0x20, 0x10), (0x30, 0)] {
        let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
        e.write(P1, select);
        e.frame();
        e.iflag = 0;
        e.set_button(0, 7, true);
        e.frame();
        assert_eq!(e.read(IF) & 0x10, want, "選擇 {select:02X}");
    }
}

#[test]
fn deselecting_a_row_takes_a_moment() {
    // 放開選擇線要一點時間才會回到 1，太快讀會讀到上一排的鍵；遊戲都會多讀幾次
    let holding = |button: u8| {
        let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
        e.set_button(0, button, true);
        e.frame();
        e
    };
    let mut e = holding(7);
    e.write(P1, 0x20);
    e.now += 64;
    e.write(P1, 0x10);
    let first = e.read(P1);
    e.now += 32;
    assert_eq!((first & 15, e.read(P1) & 15), (0x0E, 0x0F));
    // 選到是馬上，放開的話方向鍵那條要 24 T，另一條 12 T
    for (button, row, wait) in [(7, 0x20, 24), (0, 0x10, 12)] {
        let seen = |t: u64| {
            let mut e = holding(button);
            e.write(P1, 0x30);
            e.now += 64;
            e.write(P1, row);
            let selected = e.read(P1) & 15;
            let start = e.now;
            e.write(P1, 0x30);
            e.now = start + t;
            (selected, e.read(P1) & 15)
        };
        assert_eq!([wait - 4, wait].map(seen), [(0x0E, 0x0E), (0x0E, 0x0F)], "{button}");
    }
    // 還沒穩定就又寫回去：最後一次寫的才算
    e.write(P1, 0x20);
    e.now += 64;
    e.write(P1, 0x30);
    e.now += 8;
    e.write(P1, 0x20);
    e.now += 64;
    assert_eq!(e.read(P1), 0xEE);
    // 兩條先後放開（第一條要 24 T、第二條 12 T）：都要等到比較晚的那個時間，也就是第一次寫入後 24 T
    let mut e = holding(0);
    e.write(P1, 0x00);
    e.now += 64;
    let start = e.now;
    e.write(P1, 0x10);
    e.now = start + 8;
    e.write(P1, 0x30);
    let lines = [20, 28].map(|t| {
        e.now = start + t;
        e.read(P1) & 15
    });
    assert_eq!(lines, [0x0E, 0x0F]);
}
