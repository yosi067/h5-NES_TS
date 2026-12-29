// 聲音：長度、掃頻、包絡、波形 RAM、雜訊、混音

use super::*;
use crate::gb::mixer::TAPS;

const DIV: u16 = 0xFF04;
const NR10: u16 = 0xFF10;
const NR13: u16 = 0xFF13;
const NR43: u16 = 0xFF22;
const NR50: u16 = 0xFF24;
const NR51: u16 = 0xFF25;
const NR52: u16 = 0xFF26;
const WAVE: u16 = 0xFF30;
/// 節拍每 8192 T 一次。第 1、3、5… 次數長度，第 3、7… 次掃頻，第 8、16… 次包絡。
const STEP: u64 = 8192;
/// 長度計數器從多少開始數
const FULL: [u16; 4] = [64, 64, 256, 64];

/// DIV 剛歸零、聲音剛打開的機器，時間從那一刻算起
struct Sound {
    e: GbEmulator,
    start: u64,
}

impl Sound {
    fn new() -> Self {
        let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
        e.write(NR52, 0);
        let start = e.now;
        for (a, v) in [(DIV, 0), (NR52, 0x80), (NR50, 0x77), (NR51, 0xFF)] {
            e.write(a, v);
        }
        Sound { e, start }
    }

    fn at(&mut self, t: u64) -> &mut GbEmulator {
        assert!(self.start + t >= self.e.now && t % 4 == 0);
        self.e.now = self.start + t;
        &mut self.e
    }

    fn write(&mut self, t: u64, a: u16, v: u8) {
        self.at(t).write(a, v);
    }

    /// 聲道 ch 的第 n 個暫存器
    fn put(&mut self, t: u64, ch: usize, n: u16, v: u8) {
        self.write(t, NR10 + ch as u16 * 5 + n, v);
    }

    /// 打開 DAC（音量最大）
    fn dac(&mut self, t: u64, ch: usize) {
        if ch == 2 { self.put(t, ch, 0, 0x80) } else { self.put(t, ch, 2, 0xF0) }
    }

    fn playing(&mut self, t: u64, ch: usize) -> bool {
        self.at(t).read(NR52) >> ch & 1 != 0
    }

    fn length(&self, ch: usize) -> u16 {
        let a = &self.e.apu;
        [a.pulse[0].length, a.pulse[1].length, a.wave.length, a.noise.length][ch]
    }

    fn volume(&mut self, t: u64, ch: usize) -> u8 {
        self.at(t).read(NR52);
        let a = &self.e.apu;
        [a.pulse[0].envelope, a.pulse[1].envelope, a.noise.envelope][ch.min(2)].volume
    }

    fn frequency(&mut self, t: u64) -> u16 {
        self.at(t).read(NR52);
        self.e.apu.pulse[0].frequency
    }

    /// 聲道現在的數位輸出
    fn out(&mut self, t: u64, ch: usize) -> u8 {
        self.at(t).read(NR52);
        self.e.apu.out[ch]
    }
}

// ===== 暫存器 =====

/// 從 $FF10 開始，每個暫存器讀起來一定是 1 的位元
const MASK: [u8; 0x20] = [
    0x80, 0x3F, 0x00, 0xFF, 0xBF, 0xFF, 0x3F, 0x00, 0xFF, 0xBF, 0x7F, 0xFF, 0x9F, 0xFF, 0xBF, 0xFF, //
    0xFF, 0x00, 0x00, 0xBF, 0x00, 0x00, 0x70, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
];

#[test]
fn registers_read_back_with_the_documented_bits_set() {
    let mut s = Sound::new();
    for v in [0x00, 0xFF, 0x55, 0xAA] {
        for r in (0..0x16).chain(0x17..0x30) {
            // 不觸發，也不打開長度
            let v = if matches!(r, 4 | 9 | 14 | 19) { v & 0x3F } else { v };
            s.e.write(NR10 + r, v);
            let want = if r < 0x20 { v | MASK[r as usize] } else { v };
            assert_eq!(s.e.read(NR10 + r), want, "FF{:02X} 寫 {v:02X}", 0x10 + r);
        }
    }
}

#[test]
fn switching_the_sound_off_clears_and_locks_the_registers() {
    let mut s = Sound::new();
    for ch in 0..4 {
        s.dac(100 + ch as u64 * 8, ch);
        s.put(104 + ch as u64 * 8, ch, 4, 0x80);
    }
    s.write(200, WAVE + 3, 0x9C);
    assert_eq!(s.at(204).read(NR52), 0xFF);
    s.write(208, NR52, 0);
    assert_eq!(s.at(212).read(NR52), 0x70);
    // 全部歸零，也寫不進去。只有波形 RAM 照常；黑白機的長度計數器也還寫得進去
    for r in 0..0x16 {
        s.write(300 + r * 4, NR10 + r as u16, if r % 5 == 1 { 0xC0 | 60 } else { 0xFF });
    }
    s.write(400, WAVE + 4, 0x12);
    s.write(404, NR52, 0x80);
    let seen: Vec<u8> = (0..0x16).map(|r| s.e.read(NR10 + r)).collect();
    assert_eq!(seen, MASK[..0x16], "都還是 0");
    assert_eq!((s.e.read(NR52), s.e.read(WAVE + 4)), (0xF0, 0x12), "重新打開不會自己出聲");
    assert_eq!([0, 1, 2, 3].map(|ch| s.length(ch)), [4, 4, 256 - 0xFC, 4]);
}

#[test]
fn a_channel_needs_its_dac() {
    for ch in 0..4 {
        let mut s = Sound::new();
        s.put(100, ch, 4, 0x80);
        assert!(!s.playing(104, ch), "DAC 關著，觸發也沒用");
        s.dac(108, ch);
        assert!(!s.playing(112, ch));
        s.put(116, ch, 4, 0x80);
        assert!(s.playing(140, ch));
        if ch == 2 { s.put(200, 2, 0, 0) } else { s.put(200, ch, 2, 0x07) }
        assert!(!s.playing(204, ch));
        s.dac(208, ch);
        assert!(!s.playing(212, ch), "再打開 DAC 也要重新觸發");
    }
}

// ===== 長度 =====

#[test]
fn length_counters_stop_each_channel() {
    for ch in 0..4 {
        let mut s = Sound::new();
        s.dac(100, ch);
        s.put(104, ch, 1, (FULL[ch] - 3) as u8);
        s.put(108, ch, 4, 0xC0);
        // 剩 3，在第 1、3、5 個節拍各扣一次
        assert!(s.playing(STEP * 5 - 4, ch));
        assert!(!s.playing(STEP * 5, ch));
        // 觸發會把數完的計數器裝滿
        s.put(STEP * 6, ch, 4, 0x80);
        assert!(s.playing(STEP * 6 + 40, ch));
        assert_eq!(s.length(ch), FULL[ch]);
        assert!(s.playing(STEP * 200, ch), "沒打開長度就不會停");
    }
}

#[test]
fn enabling_length_in_the_second_half_counts_once_more() {
    for ch in 0..4 {
        for (time, stops) in [(1000, false), (STEP + 1000, true), (STEP * 2 + 1000, false)] {
            let mut s = Sound::new();
            s.dac(100, ch);
            s.put(104, ch, 1, (FULL[ch] - 1) as u8);
            s.put(108, ch, 4, 0x80);
            s.put(time, ch, 4, 0x40);
            assert_eq!(s.playing(time + 4, ch), !stops, "{ch} {time}");
            // 已經開著就不會再多扣
            s.put(time + 8, ch, 4, 0x40);
            assert_eq!(s.length(ch), if stops { 0 } else { 1 });
            // 觸發時裝滿，也會立刻少一
            s.put(time + 12, ch, 4, 0);
            s.put(time + 16, ch, 1, (FULL[ch] - 1) as u8);
            s.put(time + 20, ch, 4, 0xC0);
            assert_eq!(s.length(ch), if stops { FULL[ch] - 1 } else { 1 });
        }
    }
}

#[test]
fn writing_div_can_push_the_sequencer() {
    // DIV 第 12 位元從 1 變 0 就是一個節拍，寫 DIV 也算
    for (time, stops) in [(4000, false), (4200, true)] {
        let mut s = Sound::new();
        s.dac(100, 1);
        s.put(104, 1, 1, 63);
        s.put(108, 1, 4, 0xC0);
        s.write(time, DIV, 0);
        assert_eq!(s.playing(time + 4, 1), !stops, "{time}");
    }
}

#[test]
fn switching_the_sound_on_can_skip_a_step() {
    // 打開聲音的那個 M-cycle 結束時 DIV 那一位元還是 1，接下來的第一個節拍就不算；剛好在這時變成 0 的照算。
    // 長度剩 2：在節拍的後半觸發會先扣一次，之後隔一個節拍扣一次
    for (time, left, stop) in [(5000, 1, 2), (STEP - 8, 1, 2), (STEP - 4, 1, 3), (STEP, 2, 4)] {
        let mut s = Sound::new();
        s.write(4100, NR52, 0);
        s.write(time, NR52, 0x80);
        s.dac(time + 4, 1);
        s.put(time + 8, 1, 1, 62);
        s.put(time + 12, 1, 4, 0xC0);
        assert_eq!(s.length(1), left, "{time}");
        assert!(s.playing(STEP * stop - 4, 1), "{time}");
        assert!(!s.playing(STEP * stop, 1), "{time}");
    }
}

// ===== 掃頻 =====

/// 聲道 1：頻率、掃頻設定，t = 100 觸發
fn sweeping(nr10: u8, frequency: u16) -> Sound {
    let mut s = Sound::new();
    s.dac(80, 0);
    s.write(84, NR10, nr10);
    s.write(88, NR13, frequency as u8);
    s.put(100, 0, 4, 0x80 | (frequency >> 8) as u8);
    s
}

#[test]
fn sweep_moves_the_frequency_128_times_a_second() {
    let mut s = sweeping(0x11, 0x200);
    for (step, f) in [(3, 0x200), (7, 0x300), (11, 0x480)] {
        assert_eq!(s.frequency(STEP * step - 4), f);
    }
    assert_eq!(s.frequency(STEP * 11 + 100), 0x6C0);
    // 再加一次會超過 $7FF，所以算完就停，不用等下一個節拍
    assert!(!s.playing(STEP * 11 + 104, 0));
    let mut s = sweeping(0x29, 0x400);
    // 往下、每 2 個節拍一次
    for (step, f) in [(7, 0x400), (15, 0x200), (23, 0x100)] {
        assert_eq!(s.frequency(STEP * step - 4), f);
    }
    assert!(s.playing(STEP * 23, 0));
}

#[test]
fn sweep_checks_for_overflow_even_when_it_changes_nothing() {
    // 位移不是 0：觸發完就先檢查一次，週期是 0 也一樣
    assert!(!sweeping(0x01, 0x600).playing(140, 0));
    assert!(sweeping(0x01, 0x500).playing(140, 0));
    let mut s = sweeping(0x01, 0x500);
    assert_eq!(s.frequency(STEP * 9), 0x500, "週期是 0 就不會動");
    // 位移是 0：等到節拍才檢查，頻率加自己；不會寫回去
    let mut s = sweeping(0x10, 0x400);
    assert!(s.playing(STEP * 3 - 4, 0));
    assert!(!s.playing(STEP * 3 + 100, 0));
    let mut s = sweeping(0x10, 0x3FF);
    assert!(s.playing(STEP * 9, 0));
    assert_eq!(s.frequency(STEP * 9 + 4), 0x3FF);
}

#[test]
fn leaving_downward_sweep_after_using_it_stops_the_channel() {
    let mut s = sweeping(0x19, 0x400);
    s.write(200, NR10, 0x11);
    assert!(!s.playing(204, 0));
    // 還沒算過就沒事
    let mut s = sweeping(0x18, 0x400);
    s.write(200, NR10, 0x11);
    assert!(s.playing(204, 0));
}

#[test]
fn the_overflow_check_comes_a_few_cycles_later() {
    // 等 1 個 M-cycle，再加上位移量那麼多個；寫 DIV 造成的節拍從寫入那一刻算起，剛觸發的多等 2 個
    let stops = |s: &mut Sound, from: u64| (from..).step_by(4).find(|&t| !s.playing(t, 0)).unwrap() - from;
    for shift in 1..8u8 {
        let wait = 4 + 4 * shift as u64;
        assert_eq!(stops(&mut sweeping(shift, 0x7FF), 104), wait + 4, "剛觸發，位移 {shift}");
        // 第一次加完還沒超過，再加一次才超過
        let frequency = (0..0x7FF).rev().find(|f| f + (f >> shift) <= 0x7FF).unwrap();
        assert_eq!(stops(&mut sweeping(0x10 | shift, frequency), STEP * 3), wait, "節拍，位移 {shift}");
        let mut s = sweeping(0x10 | shift, frequency);
        s.write(STEP * 3 - 1000, DIV, 0);
        assert_eq!(stops(&mut s, STEP * 3 - 996), wait - 4, "寫 DIV，位移 {shift}");
    }
}

// ===== 包絡 =====

/// 音量在第幾個節拍變成多少
fn volumes(ch: usize, nrx2: u8, trigger: u64, steps: std::ops::Range<u64>) -> Vec<(u64, u8)> {
    let mut s = Sound::new();
    s.put(80, ch, 2, nrx2);
    s.put(trigger, ch, 4, 0x80);
    let mut last = nrx2 >> 4;
    let mut changes = Vec::new();
    for step in steps {
        assert_eq!(s.volume(STEP * step - 4, ch), last);
        let now = s.volume(STEP * step, ch);
        if now != last {
            changes.push((step, now));
        }
        last = now;
    }
    changes
}

#[test]
fn envelopes_change_the_volume_64_times_a_second() {
    for ch in [0, 1, 3] {
        assert_eq!(volumes(ch, 0x23, 100, 1..200), [(24, 1), (48, 0)], "往下，到 0 為止");
        assert_eq!(volumes(ch, 0xDA, 100, 1..200), [(16, 14), (32, 15)], "往上，到 15 為止");
        assert_eq!(volumes(ch, 0x80, 100, 1..200), [], "週期是 0 就不動");
    }
}

#[test]
fn a_trigger_in_the_same_cycle_as_a_step_starts_after_it() {
    // 聖劍傳說會剛好在節拍那一刻觸發。計數是在節拍之後才重設，所以那一拍不算。
    for ch in [0, 1] {
        assert_eq!(volumes(ch, 0xF1, STEP * 7 - 8, 8..17), [(8, 14), (16, 13)]);
        assert_eq!(volumes(ch, 0xF1, STEP * 7 - 4, 8..17), [(16, 14)]);
        assert_eq!(volumes(ch, 0xF1, STEP * 7, 8..17), [(16, 14)]);
    }
    let moved = |trigger: u64| {
        let mut s = Sound::new();
        s.dac(80, 0);
        s.write(84, NR10, 0x11);
        s.put(trigger, 0, 4, 0x82);
        s.frequency(STEP * 5)
    };
    assert_eq!([STEP * 3 - 64, STEP * 3 - 4].map(moved), [0x300, 0x200], "掃頻也一樣");
    // 沒有觸發的寫入（第 7 位元是 0）不影響節拍
    for ch in [0, 1, 3] {
        let mut s = Sound::new();
        s.put(80, ch, 2, 0xF1);
        s.put(100, ch, 4, 0x80);
        s.put(STEP * 7 - 4, ch, 4, 0);
        assert_eq!(s.volume(STEP * 8, ch), 14, "聲道 {ch}");
    }
}

#[test]
fn rewriting_the_envelope_changes_the_volume_at_once() {
    let after = |first: u8, writes: &[u8]| {
        let mut s = Sound::new();
        s.put(80, 1, 2, first);
        s.put(84, 1, 4, 0x80);
        for (i, &v) in writes.iter().enumerate() {
            s.put(100 + i as u64 * 4, 1, 2, v);
        }
        s.volume(200, 1)
    };
    // 週期 0：加 1。遊戲靠這個慢慢調音量，不用重新觸發。
    assert_eq!(after(0x58, &[0x08]), 6);
    assert_eq!(after(0xE8, &[0x08, 0x08, 0x08]), 1, "只有 4 個位元，15 之後是 0");
    // 往下、週期不是 0：加 2
    assert_eq!(after(0x51, &[0x51]), 7);
    // 換方向：16 減掉現在的音量
    assert_eq!(after(0x58, &[0x50]), 16 - 6);
    assert_eq!(after(0x59, &[0x51]), 16 - 5);
    // 節拍已經準備好了，這時週期改成 0 再改回來，那一拍就不算
    let counts = |writes: &[u8]| {
        let mut s = Sound::new();
        s.put(80, 1, 2, 0x81);
        s.put(84, 1, 4, 0x80);
        for (i, &v) in writes.iter().enumerate() {
            s.put(STEP * 8 - 100 + i as u64 * 4, 1, 2, v);
        }
        s.volume(STEP * 8 - 4, 1) != s.volume(STEP * 8, 1)
    };
    assert_eq!([&[][..], &[0x81], &[0x80, 0x81]].map(counts), [true, true, false]);
}

#[test]
fn a_volume_below_zero_wraps_to_fifteen() {
    // 熱鬥格鬥拳王 '96 的雜訊聲道：節拍已經準備好要減 1，才把音量改成 0
    let mut s = Sound::new();
    s.put(80, 3, 2, 0xE1);
    s.put(100, 3, 4, 0x80);
    s.put(STEP * 8 - 100, 3, 2, 0xE1);
    assert_eq!(s.volume(STEP * 8 - 4, 3), 0);
    assert_eq!(s.volume(STEP * 8, 3), 15);
}

// ===== 方波 =====

#[test]
fn pulses_follow_the_four_duties() {
    for (duty, pattern) in [(0, 0b0000_0001), (1, 0b1000_0001), (2, 0b1000_0111), (3, 0b0111_1110u8)] {
        for ch in 0..2 {
            let mut s = Sound::new();
            s.dac(80, ch);
            s.put(84, ch, 1, duty << 6);
            // 一步 4 × (2048 - $7F0) = 64 T；第一次觸發的第一步多等 2 個 M-cycle
            s.put(88, ch, 3, 0xF0);
            s.put(100, ch, 4, 0x87);
            for step in 0..40u64 {
                let high = s.out(100 + 8 + 64 * step + 32, ch) != 0;
                assert_eq!(high, step > 0 && pattern >> (7 - step % 8) & 1 != 0, "音色 {duty} 第 {step} 步");
            }
        }
    }
}

#[test]
fn a_new_frequency_waits_for_the_current_step() {
    let mut s = Sound::new();
    s.dac(80, 1);
    s.put(84, 1, 1, 0x80);
    s.put(88, 1, 3, 0x00);
    // 一步 4 × 256 T
    s.put(100, 1, 4, 0x87);
    s.put(500, 1, 3, 0xF0);
    let steps = |s: &mut Sound, t: u64| {
        s.out(t, 1);
        s.e.apu.pulse[1].phase
    };
    // 第一次觸發的第一步多等 2 個 M-cycle：100 + 8 + 1024
    assert_eq!(steps(&mut s, 1128), 0);
    assert_eq!(steps(&mut s, 1132), 1);
    assert_eq!(steps(&mut s, 1132 + 60), 1);
    assert_eq!(steps(&mut s, 1132 + 64), 2);
}

#[test]
fn lowering_the_frequency_right_after_a_step_takes_it_back() {
    // 高位從 7 改小，剛好碰到換步的那個 M-cycle：那一步不算。t 是寫入的時間，第一步在 1132（算法同上）
    let phase = |t: u64, first: u8, second: u8| {
        let mut s = Sound::new();
        s.dac(80, 1);
        s.put(88, 1, 3, 0x00);
        s.put(100, 1, 4, 0x80 | first);
        s.put(t, 1, 4, second);
        s.out(t + 4, 1);
        s.e.apu.pulse[1].phase
    };
    assert_eq!([1124, 1132, 1136].map(|t| phase(t, 7, 6)), [0, 0, 1]);
    assert_eq!([(7, 0), (7, 7)].map(|(a, b)| phase(1132, a, b)), [0, 1]);
    // 原本就不是 7（$600：每步 2048 T）
    assert_eq!(phase(2156, 6, 5), 1);
}

// ===== 波形 =====

/// 波形 RAM 裝好 00 11 22…，t = 200 用頻率 $7F9 觸發：第 20 T 讀第一次，之後每 14 T 讀一次
fn wave() -> Sound {
    let mut s = Sound::new();
    for i in 0..16 {
        s.write(100 + i as u64 * 4, WAVE + i, i as u8 * 0x11);
    }
    s.dac(180, 2);
    s.put(184, 2, 2, 0x20);
    s.put(188, 2, 3, 0xF9);
    s.put(200, 2, 4, 0x87);
    s
}

/// 觸發後第 t 個 T 剛好讀到第幾個位元組
fn fetched(t: u64) -> Option<u64> {
    (t >= 20 && (t - 20) % 14 == 0).then(|| ((t - 20) / 14 + 1) / 2 % 16)
}

#[test]
fn wave_ram_is_only_visible_at_the_moment_it_is_read() {
    let mut s = wave();
    for t in (4..1000).step_by(4) {
        let want = fetched(t).map_or(0xFF, |i| i as u8 * 0x11);
        assert_eq!(s.at(200 + t).read(WAVE + 9), want, "第 {t} T");
    }
    // 寫也是寫到正在讀的那一格，其他時候沒有用
    let mut s = wave();
    s.write(200 + 44, WAVE + 9, 0xAB);
    let (t, i) = (200..).step_by(4).find_map(|t| Some((t, fetched(t)?))).unwrap();
    s.write(200 + t, WAVE + 9, 0xCD);
    s.put(200 + t + 4, 2, 0, 0);
    let ram: Vec<u8> = (0..16).map(|i| s.e.read(WAVE + i)).collect();
    let want: Vec<u8> = (0..16).map(|n| if n == i { 0xCD } else { n as u8 * 0x11 }).collect();
    assert_eq!(ram, want);
}

#[test]
fn retriggering_while_reading_corrupts_the_first_bytes() {
    // 觸發比讀早 2 T 就會撞到
    let mut hits = 0;
    for t in (20..460).step_by(4) {
        let mut s = wave();
        s.put(200 + t, 2, 4, 0x87);
        s.put(200 + t + 4, 2, 0, 0);
        let first: [u8; 4] = std::array::from_fn(|i| s.e.read(WAVE + i as u16));
        let block = |i: u64| -> [u8; 4] { std::array::from_fn(|n| (i as u8 & 12 | n as u8) * 0x11) };
        match fetched(t + 2) {
            Some(i @ 0..=3) => assert_eq!(first, [i as u8 * 0x11, 0x11, 0x22, 0x33]),
            Some(i) if i % 4 == 0 => assert_eq!(first, block(i)),
            Some(i) => assert_eq!(first[1..], block(i)[1..]),
            None => assert_eq!(first, [0, 0x11, 0x22, 0x33]),
        }
        hits += fetched(t + 2).is_some_and(|i| i > 0) as u32;
    }
    assert!(hits > 10);
}

#[test]
fn the_first_wave_sample_comes_from_the_old_buffer() {
    let mut s = Sound::new();
    for i in 0..16 {
        s.write(100 + i as u64 * 4, WAVE + i, 0x5A);
    }
    s.dac(180, 2);
    s.put(184, 2, 2, 0x20);
    s.put(188, 2, 3, 0xF9);
    s.put(200, 2, 4, 0x87);
    // 打開聲音後緩衝是空的，所以第一個 5 聽不到，直接從後半個位元組開始
    assert_eq!([204, 216, 220, 236].map(|t| s.out(t, 2)), [0, 0, 0xA, 5]);
    // 音量是右移幾位
    for (nr32, want) in [(0x00, 0), (0x20, 5), (0x40, 2), (0x60, 1)] {
        s.put(s.e.now - s.start, 2, 2, nr32);
        s.put(s.e.now - s.start, 2, 4, 0x87);
        assert_eq!(s.e.apu.out[2], want, "NR32 = {nr32:02X}，先播上次留下來的");
    }
}

#[test]
fn switching_the_wave_dac_off_leaves_what_was_on_the_bus() {
    // 長度到了之後計數器還在走；正要讀的那一刻關掉 DAC，讀到的是 NR30 位址對到的第 10 格。
    // 熱鬥格鬥拳王 '96 會踩到：下一次觸發的第一個取樣就是它。
    let heard: Vec<u8> = (0..56).step_by(4).map(|t| {
        let mut s = wave();
        s.put(300, 2, 1, 0xFF);
        s.put(304, 2, 4, 0x47);
        assert!(!s.playing(STEP + 4, 2));
        s.put(STEP + 100 + t, 2, 0, 0);
        s.put(STEP + 200, 2, 0, 0x80);
        s.put(STEP + 204, 2, 4, 0x87);
        s.e.apu.out[2]
    }).collect();
    // 停掉之後沒有人推匯流排，其他時候都是 $F
    assert!(heard.iter().all(|v| matches!(v, 0xA | 0xF)), "{heard:X?}");
    let hits = heard.iter().filter(|v| **v == 0xA).count();
    assert_eq!(hits, 4, "每 14 T 有 4 T：{heard:X?}");
}

// ===== 雜訊 =====

#[test]
fn noise_follows_the_documented_shift_register() {
    for (nr43, count) in [(0x00, 33000), (0x08, 400)] {
        let mut s = Sound::new();
        s.dac(80, 3);
        s.write(84, NR43, nr43);
        s.put(100, 3, 4, 0x80);
        // 找到第一次移位，之後每 8 T 移一次
        let first = (104..).step_by(4).find(|&t| {
            s.out(t, 3);
            s.e.apu.noise.lfsr != 0
        }).unwrap();
        let mut x = 0x7FFFu16;
        let mut out = s.e.apu.out[3];
        for i in 1..count {
            let bit = (x ^ x >> 1) & 1;
            x = x >> 1 | bit << 14;
            if nr43 & 8 != 0 {
                x = x & !0x40 | bit << 6;
            }
            assert_eq!(out != 0, x & 1 == 0, "第 {i} 次");
            out = s.out(first + i * 8, 3);
        }
    }
}

#[test]
fn noise_speed_is_a_divisor_and_a_shift() {
    for shift in [0, 1, 3, 9, 13] {
        for divisor in 0..8u8 {
            let mut s = Sound::new();
            s.dac(80, 3);
            s.write(84, NR43, shift << 4 | divisor);
            s.put(100, 3, 4, 0x80);
            let period = if divisor == 0 { 8 } else { divisor as u64 * 16 } << shift;
            // 一開始每次都會移進一個 1，所以看得出移了幾次
            let count = |s: &mut Sound, t: u64| {
                s.out(t, 3);
                s.e.apu.noise.lfsr.count_ones()
            };
            let mut t = 104;
            while count(&mut s, t) == 0 {
                t += 4;
            }
            for n in 1..6 {
                assert_eq!(count(&mut s, t + period * n - 4), n as u32, "{shift} {divisor}");
                assert_eq!(count(&mut s, t + period * n), n as u32 + 1, "{shift} {divisor}");
            }
        }
    }
    // 位移 14、15 選不到任何位元，不會動
    let mut s = Sound::new();
    s.dac(80, 3);
    s.write(84, NR43, 0xE0);
    s.put(100, 3, 4, 0x80);
    s.out(STEP * 1000, 3);
    assert_eq!(s.e.apu.noise.lfsr, 0);
}

#[test]
fn noise_starts_on_a_clock_that_runs_since_power_on() {
    // 觸發要配合一個每 2 個 M-cycle 走一次的時脈：剛好錯開的會晚 3 個 M-cycle。剛開機時對到哪一邊也要對。
    let first = |mut e: GbEmulator, t: u64| {
        let start = e.now;
        e.write(NR10 + 0x11, 0xF0);
        e.now = start + t;
        e.write(NR10 + 0x13, 0x80);
        while e.apu.noise.lfsr == 0 {
            e.read(NR52);
        }
        e.now - start - t
    };
    for t in (100..132).step_by(8) {
        for (t, wait) in [(t, 24), (t + 4, 36)] {
            assert_eq!(first(machine(&[(0x150, &[0x18, 0xFE])]), t), wait, "剛開機 {t}");
            assert_eq!(first(Sound::new().e, t), wait, "重新打開聲音 {t}");
        }
    }
}

// ===== 落後補跑 =====

#[test]
fn catching_up_late_equals_keeping_up() {
    for seed in 0..60 {
        let run = |eager: bool| {
            let mut random = Random(seed * 77 + 5);
            let mut s = Sound::new();
            let (mut t, mut seen) = (100, Vec::new());
            for _ in 0..600 {
                // 有時候擠在一起，有時候隔很久
                t += 4 * match random.below(4) {
                    0 => 1,
                    1 => random.below(12) as u64 + 1,
                    2 => random.below(700) as u64 + 1,
                    _ => random.below(9000) as u64 + 1,
                };
                if eager {
                    while s.e.now < s.start + t {
                        s.e.apu.run(s.e.now, s.e.timer.base);
                        s.e.now += 4;
                    }
                }
                let ch = random.below(4) as usize;
                match random.below(10) {
                    0 | 1 => s.put(t, ch, 4, random.pick(&[0x80, 0x87, 0xC0, 0xC7, 0x47, 0x07, 0x85])),
                    2 => s.put(t, ch, 2, random.pick(&[0xF1, 0x0F, 0x08, 0x20, 0x81, 0x99, 0, random.0 as u8])),
                    3 => s.write(t, WAVE + random.below(16) as u16, random.0 as u8),
                    4 if random.chance(20) => s.write(t, DIV, 0),
                    5 if random.chance(10) => {
                        s.write(t, NR52, 0);
                        s.write(t + 4, NR52, 0x80);
                        s.write(t + 8, NR51, 0xFF);
                        s.write(t + 12, NR50, 0x77);
                        t += 12;
                    }
                    // 高到聽不見的音走另一條路，剛好在界線兩邊的也要試
                    6 => s.put(t, ch, 3, random.pick(&[0xFF, 0xFE, 0xFD, 0xFC, 0xFA, 0xF9])),
                    7 => {
                        let v = random.byte();
                        s.write(t, NR10 + random.below(0x16) as u16, v);
                    }
                    _ => seen.push(s.at(t).read(NR10 + random.below(0x30) as u16)),
                }
            }
            let now = s.e.now + 40000;
            s.e.now = now;
            s.e.apu.run(now, s.e.timer.base);
            s.e.apu.mixer.flush(now);
            let m = &s.e.apu.mixer;
            (seen, m.out[..m.available()].to_vec())
        };
        let ((seen, sound), (seen2, sound2)) = (run(false), run(true));
        assert!(seen == seen2, "第 {seed} 組：讀到的值不同");
        assert!(!sound.is_empty() && sound == sound2, "第 {seed} 組：聲音不同");
    }
}

#[test]
fn rare_sound_timings_stay_as_they_passed_the_hardware_tests() {
    // 聲音的特例很多（雜訊觸發要等多久、剛好碰到波形 RAM、改頻率碰到換步…），上面只直接測了常見的。
    // 這裡亂改暫存器，把四個聲道每個 M-cycle 的輸出和讀到的值壓成一個數字，記下「硬體測試全過的那一版」的結果。
    // 改了規則它就會變：先重跑 game-boy-test-roms 的 gambatte、blargg，確定沒有退步，再更新。
    let mut hash = 0xCBF2_9CE4_8422_2325u64;
    let mut note = |v: u8| hash = (hash ^ v as u64).wrapping_mul(0x100_0000_01B3);
    for seed in 0..80 {
        let mut random = Random(seed * 31 + 7);
        let mut s = Sound::new();
        let mut t = 100;
        for _ in 0..500 {
            let gap = match random.below(40) {
                0 => 2048 * (1 + random.below(8)),
                1..=9 => 1 + random.below(60),
                _ => 1 + random.below(8),
            } as u64;
            t += 4 * gap;
            while gap < 100 && s.e.now + 4 < s.start + t {
                s.e.now += 4;
                s.e.apu.run(s.e.now, s.e.timer.base);
                s.e.apu.out.map(&mut note);
            }
            let (ch, v) = (random.below(4) as usize, random.byte());
            // 大多用很高的頻率，才常常碰上換步的那一刻
            let high = |random: &mut Random, bits: u8| if random.chance(66) { bits } else { 0 };
            match random.below(20) {
                0..=4 => s.put(t, ch, 4, v | high(&mut random, 0x80) | high(&mut random, 7)),
                5 | 6 => s.put(t, ch, 3, if ch == 3 { v & 0x3F } else { v | high(&mut random, 0xF0) }),
                7..=9 => s.put(t, ch, 2, v | high(&mut random, 0x10)),
                10 if ch % 2 == 0 => s.put(t, ch, 0, if ch == 0 || random.chance(20) { v } else { 0x80 }),
                10 | 11 => s.put(t, ch, 1, v | high(&mut random, 0x3C)),
                12 => s.write(t, NR43, v),
                13 => s.write(t, WAVE + v as u16 % 16, v),
                14 | 15 => note(s.at(t).read(WAVE + v as u16 % 16)),
                16 => s.write(t, DIV, 0),
                17 if v < 20 => {
                    s.write(t, NR52, 0);
                    s.write(t + 4, NR52, 0x80);
                    s.write(t + 8, NR51, 0xFF);
                    t += 8;
                }
                _ => note(s.at(t).read(NR52)),
            }
        }
    }
    assert_eq!(hash, 0x8BF5_2A68_50A5_6B55, "現在是 {hash:#X}");
}

// ===== 混音 =====

/// 跑幾格，回傳所有取樣
fn listen(e: &mut GbEmulator, frames: usize) -> Vec<f32> {
    let mut all = Vec::new();
    for _ in 0..frames {
        e.frame();
        let m = &e.apu.mixer;
        all.extend_from_slice(&m.out[..m.available()]);
        e.consume_audio_samples();
    }
    all
}

/// 指定的聲道用最大音量放 512 Hz 的方波（雜訊就是雜訊）
fn loud(channels: &[usize]) -> Sound {
    let mut s = Sound::new();
    for i in 0..16 {
        s.e.write(WAVE + i, if i < 8 { 0xFF } else { 0 });
    }
    for &ch in channels {
        let t = s.e.now - s.start;
        s.dac(t, ch);
        s.put(t + 4, ch, if ch == 2 { 2 } else { 1 }, [0x80, 0x80, 0x20, 0][ch]);
        s.put(t + 8, ch, 3, [0x00, 0x00, 0x80, 0x55][ch]);
        s.put(t + 12, ch, 4, if ch == 3 { 0x80 } else { 0x87 });
    }
    s
}

#[test]
fn loudness_stays_the_same() {
    // 和改寫前一樣大聲：一個聲道開到最大是 ±0.125 的方波
    let rms = |channels: &[usize]| {
        let sound = listen(&mut loud(channels).e, 90);
        let sound = &sound[sound.len() / 2..];
        (sound.iter().map(|v| v * v).sum::<f32>() / sound.len() as f32).sqrt()
    };
    for (channels, want) in [(&[0][..], 0.125), (&[1], 0.125), (&[2], 0.125), (&[0, 1], 0.25)] {
        let got = rms(channels);
        assert!((got / want - 1.0).abs() < 0.03, "聲道 {channels:?}：{got}，應該是 {want}");
    }
    // 四個聲道、左右音量都最大，DAC 的輸出是 ±960，換算出來是 ±0.5
    let mut s = loud(&[0, 1, 2, 3]);
    let t = s.e.now - s.start;
    s.playing(t + 40, 0);
    s.e.apu.out = [0; 4];
    assert_eq!((0..4).map(|ch| s.e.apu.analog(ch)).sum::<i32>(), 960);
    s.write(t + 44, NR50, 0x30);
    s.write(t + 48, NR51, 0x21);
    s.e.apu.out = [15; 4];
    assert_eq!([0, 1, 2, 3].map(|ch| s.e.apu.analog(ch)), [-15, -60, 0, 0], "左右各看各的音量");
}

#[test]
fn high_notes_are_as_loud_as_low_ones_and_do_not_fold_back() {
    let sound = |frequency: u16| {
        let mut s = Sound::new();
        s.dac(100, 0);
        s.put(104, 0, 1, 0x80);
        s.put(108, 0, 3, frequency as u8);
        s.put(112, 0, 4, 0x80 | (frequency >> 8) as u8);
        listen(&mut s.e, 90).split_off(44100)
    };
    // 某個頻率有多大聲（正弦波的振幅）
    let level = |sound: &[f32], hz: f64| {
        let (mut re, mut im) = (0.0, 0.0);
        for (i, &v) in sound.iter().enumerate() {
            let window = 1.0 - (std::f64::consts::TAU * i as f64 / sound.len() as f64).cos();
            let (sin, cos) = (std::f64::consts::TAU * hz * i as f64 / 44100.0).sin_cos();
            re += v as f64 * window * cos;
            im += v as f64 * window * sin;
        }
        re.hypot(im) / sound.len() as f64 * 2.0
    };
    // ±0.125 的方波，基音是 4/π 倍
    let want = 0.5 / std::f64::consts::PI;
    for period in [128, 16, 10] {
        let hz = 131072.0 / period as f64;
        let got = level(&sound(2048 - period), hz);
        assert!((got / want - 1.0).abs() < 0.01, "{hz} Hz 是 {got}，應該是 {want}");
    }
    // 8192 Hz 的方波裡有 40960 Hz，超過取樣率的一半；沒濾掉的話會變成 3140 Hz 的雜音
    let high = sound(2048 - 16);
    for n in [3.0, 5.0, 7.0, 9.0, 11.0f64] {
        let hz = (n * 8192.0 + 22050.0) % 44100.0 - 22050.0;
        let got = level(&high, hz.abs());
        assert!(got < want * 0.0002, "第 {n} 倍頻變成 {} Hz，還有 {got}", hz.abs());
    }
}

#[test]
fn notes_above_hearing_leave_only_their_average() {
    // 遊戲常把頻率設到最高當成靜音。照樣一階一階疊的話，時間的捨入誤差會湊成 8.7 kHz 的哨音
    for (ch, frequency, average) in [(0, 0x7FF, 3.75), (1, 0x7FA, 3.75), (2, 0x7FF, 7.0), (2, 0x7FD, 7.0)] {
        let mut s = Sound::new();
        (0..16).for_each(|i| s.write(60 + i * 4, WAVE + i as u16, 0xA4));
        s.dac(200, ch);
        // 音色 25%；波形 10、4 輪流，音量 100%
        s.put(204, ch, 1, 0x40);
        if ch == 2 {
            s.put(208, ch, 2, 0x20);
        }
        s.put(212, ch, 3, frequency as u8);
        s.put(216, ch, 4, 0x87);
        let sound = listen(&mut s.e, 90);
        assert_eq!(s.e.apu.mixer.levels[ch], ((15.0 - 2.0 * average) * 16.0) as i32, "聲道 {}", ch + 1);
        let loudest = sound[44100..].iter().fold(0f32, |m, v| m.max(v.abs()));
        assert!(loudest < 0.00001, "聲道 {} 還有 {loudest}", ch + 1);
        // 音量、音色一改，平均值馬上跟著變；停下來就回到輸出 0 的電位
        let level = |s: &mut Sound, a: u16, v: u8| {
            s.e.write(a, v);
            s.e.apu.mixer.levels[ch]
        };
        if ch == 2 {
            assert_eq!(level(&mut s, 0xFF1C, 0x40), (15 - 5 - 2) * 16);
            assert_eq!(level(&mut s, 0xFF1D, 0xFC), (15 - 2 * s.e.apu.out[2] as i32) * 16, "聽得見了");
        } else {
            let first = NR10 + ch as u16 * 5;
            assert_eq!(level(&mut s, first + 1, 0x80), 0);
            assert_eq!(level(&mut s, first + 3, 0xF9), (15 - 2 * s.e.apu.out[ch] as i32) * 16, "聽得見了");
        }
    }
    // 包絡在兩步中間改了音量也要馬上跟上：存檔只記狀態，讀進來時電位是重算的
    let mut s = Sound::new();
    for (a, v) in [(NR10 + 2, 0xF1), (NR13, 0xFA), (NR13 + 1, 0x87)] {
        s.e.write(a, v);
    }
    for n in 1..130 {
        s.out(STEP * n, 0);
        assert_eq!(s.e.apu.mixer.levels[0], s.e.apu.analog(0), "第 {n} 拍");
    }
    // 掃頻檢查超出範圍，在兩次讀寫中間停掉聲道
    let mut s = Sound::new();
    for (a, v) in [(NR10, 0x17), (NR10 + 1, 0x80), (NR10 + 2, 0xF0), (NR13, 0xFF), (NR13 + 1, 0x87)] {
        s.e.write(a, v);
    }
    let levels = [16, 100].map(|wait| {
        s.e.now += wait;
        s.e.read(NR52);
        s.e.apu.mixer.levels[0]
    });
    assert_eq!(levels, [0, 15 * 16]);
}

#[test]
fn the_speaker_rests_at_zero() {
    // 開機時聲道 1 的 DAC 開著：不能「啵」一聲
    let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
    assert!(listen(&mut e, 60).iter().all(|v| v.abs() < 0.001));
    // DAC 打開是一個階梯，電容會把它慢慢拉回 0
    let mut s = Sound::new();
    s.dac(100, 0);
    s.dac(104, 1);
    let sound = listen(&mut s.e, 120);
    assert!(sound.iter().any(|v| v.abs() > 0.1));
    assert!(sound[sound.len() - 100..].iter().all(|v| v.abs() < 0.001));
    // 關掉一個也是階梯；最後一個關掉時喇叭馬上斷開，反而沒有聲音
    s.e.write(0xFF12, 0);
    assert!(listen(&mut s.e, 120).iter().any(|v| v.abs() > 0.1));
    s.e.write(0xFF17, 0);
    assert!(listen(&mut s.e, 3).iter().all(|v| v.abs() < 0.001));
    // 斷開時電容的電留著：同一個 DAC 再打開，很快就回到 0，不用再等一次
    s.e.write(0xFF17, 0xF0);
    assert!(listen(&mut s.e, 1)[TAPS + 8..].iter().all(|v| v.abs() < 0.005));
    // 正在響的時候全部關掉，喇叭斷開
    let mut s = loud(&[0, 1]);
    listen(&mut s.e, 3);
    s.e.write(NR52, 0);
    listen(&mut s.e, 1);
    assert!(listen(&mut s.e, 1).iter().all(|v| *v == 0.0));
}

#[test]
fn switching_the_sound_off_cuts_it_at_once() {
    let mut s = loud(&[0]);
    listen(&mut s.e, 3);
    // 剛翻面：接下來 40 個取樣本來都是平的
    let before = s.e.apu.out[0];
    while s.e.apu.out[0] == before {
        s.e.now += 4;
        s.e.apu.run(s.e.now, s.e.timer.base);
    }
    let mut on = s.e.clone();
    s.e.write(NR52, 0);
    let (off, on) = (listen(&mut s.e, 1), listen(&mut on, 1));
    let cut = off.iter().zip(&on).position(|(a, b)| a != b).unwrap();
    assert!(on[cut].abs() > 0.05, "斷開之前和沒關一樣");
    assert!(off[cut..].iter().all(|v| *v == 0.0), "斷開之後就沒有聲音");
}

#[test]
fn the_number_of_samples_matches_the_rate() {
    for rate in [22050.0, 44100.0, 48000.0, 192000.0] {
        let mut e = loud(&[0, 3]).e;
        e.set_audio_sample_rate(rate);
        e.consume_audio_samples();
        let before = e.now;
        let count = listen(&mut e, 200).len();
        let want = (e.now - before) as f64 * rate / 4_194_304.0;
        assert!((count as f64 - want).abs() < 2.0, "{rate}：{count} 個，應該是 {want}");
    }
}

#[test]
fn sound_nobody_takes_is_dropped_safely() {
    let mut e = loud(&[0, 1, 2, 3]).e;
    e.set_audio_sample_rate(192000.0);
    for _ in 0..30 {
        e.frame();
    }
    let full = e.get_audio_buffer_len();
    assert!(full >= 8192);
    assert_eq!(e.consume_audio_samples(), full);
    assert_eq!(e.get_audio_buffer_len(), 0);
    // 亂給的取樣率不理它
    for rate in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        e.set_audio_sample_rate(rate);
    }
    e.frame();
    assert!((3000..3500).contains(&e.get_audio_buffer_len()));
}
