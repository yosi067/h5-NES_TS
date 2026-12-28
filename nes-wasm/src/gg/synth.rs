// ============================================================
// 把「什麼時候、音量變了多少」換成播放裝置的取樣
// ============================================================
// 聲音晶片的輸出是一階一階的方波，變化可以落在兩個取樣中間。直接每隔一段時間看一次的話，
// 高音會折回來變成雜音，所以每次變化都用一小段濾好高音的階梯接上去。
// 最後再慢慢把直流去掉，和真機喇叭前面的電容一樣。
// ============================================================

use serde::{Deserialize, Serialize};

const TAPS: usize = 32;
const PHASES: usize = 128;

/// 處理器時脈
const CLOCK: f64 = 3_579_545.0;
/// 直流去掉的速度：大約 12 毫秒剩三分之一
const SETTLE: f64 = 512.0 / 44_100.0;

/// 還沒輸出的部分。欄位和順序就是存檔格式，不能改。
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Pending {
    pub rate: f64,
    /// 這一格開頭是在第幾個取樣（只有小數）
    offset: f64,
    /// 已經算好、落在下一格的變化
    ahead: Vec<f32>,
    level: f32,
}

pub struct Synth {
    pub pending: Pending,
    /// 一個 T 是幾個取樣
    step: f64,
    leak: f32,
    /// PHASES + 1 組，每組 TAPS 個係數，加起來是 1
    kernel: Vec<f32>,
    work: Vec<f32>,
}

impl Synth {
    pub fn new(rate: f64) -> Self {
        let rate = if rate.is_finite() { rate.clamp(8_000.0, 384_000.0) } else { 44_100.0 };
        let half = TAPS as f64 / 2.0;
        // 先切得很細，每個取樣分成 PHASES 份
        let fine: Vec<f64> = (0..TAPS * PHASES).map(|index| {
            let x = (index as f64 + 0.5) / PHASES as f64 - half;
            // 只留到取樣率的 0.45 倍，剩下的一點點給濾波器收尾
            let angle = std::f64::consts::PI * x * 0.9;
            angle.sin() / angle * bessel(7.0 * (1.0 - (x / half).powi(2)).sqrt())
        }).collect();
        // 每個係數是一整個取樣寬的總和，不是中間那一點：係數最後會一個一個累加起來，
        // 只取一點的話，越高的音會被放得越大聲
        let mut kernel = vec![0f32; (PHASES + 1) * TAPS];
        for (phase, row) in kernel.chunks_exact_mut(TAPS).enumerate() {
            let part = |tap: usize| {
                let end = tap * PHASES + PHASES * 3 / 2 - phase;
                fine[end.saturating_sub(PHASES)..end.min(fine.len())].iter().sum::<f64>()
            };
            let sum: f64 = (0..TAPS).map(part).sum();
            row.iter_mut().enumerate().for_each(|(tap, value)| *value = (part(tap) / sum) as f32);
        }
        Synth {
            pending: Pending { rate, offset: 0.0, ahead: vec![0.0; TAPS + 1], level: 0.0 },
            step: rate / CLOCK,
            leak: (1.0 - (-1.0 / (SETTLE * rate)).exp()) as f32,
            kernel,
            // 一格的取樣，加上最後一個指令超出的一點點
            work: vec![0.0; (rate / 59.0) as usize + TAPS * 2],
        }
    }

    /// 時間 time（從這一格開頭算，T）音量變了 change
    #[inline(always)]
    pub fn add(&mut self, time: i32, change: f32) {
        let at = self.pending.offset + time as f64 * self.step;
        let index = at as usize;
        let phase = (at - index as f64) * PHASES as f64;
        let row = phase as usize;
        let mix = (phase - row as f64) as f32;
        let (low, high) = self.kernel[row * TAPS..][..TAPS * 2].split_at(TAPS);
        let Some(work) = self.work.get_mut(index..index + TAPS) else { return };
        for (out, (a, b)) in work.iter_mut().zip(low.iter().zip(high)) {
            *out += (a + (b - a) * mix) * change;
        }
    }

    /// 開始新的一格之前：把上一格留下來的放回去
    pub fn begin(&mut self) {
        self.work.fill(0.0);
        self.work[..TAPS + 1].copy_from_slice(&self.pending.ahead);
    }

    /// 一格結束，把取樣交出去
    pub fn finish(&mut self, length: i32, mut output: impl FnMut(f32)) {
        let end = self.pending.offset + length as f64 * self.step;
        let count = (end as usize).min(self.work.len() - TAPS - 1);
        for change in &self.work[..count] {
            self.pending.level += change;
            output(self.pending.level.clamp(-1.0, 1.0));
            self.pending.level -= self.pending.level * self.leak;
        }
        self.pending.offset = end - count as f64;
        self.pending.ahead.copy_from_slice(&self.work[count..][..TAPS + 1]);
    }

    /// 讀檔：取樣率一樣才接得上，不然從沒有聲音開始。音量正常不會超過 2；存檔被動過手腳、
    /// 裡面不是數字的話，會一直留著，之後整場都沒有聲音
    pub fn restore(&mut self, pending: Pending) {
        let possible = pending.ahead.iter().chain([&pending.level]).all(|v| v.abs() < 1000.0);
        if possible && pending.rate == self.pending.rate && pending.ahead.len() == TAPS + 1 && (0.0..1.0).contains(&pending.offset) {
            self.pending = pending;
        } else {
            self.pending = Pending { rate: self.pending.rate, offset: 0.0, ahead: vec![0.0; TAPS + 1], level: 0.0 };
        }
    }
}

/// 第一類修正貝索函數 I0，Kaiser 視窗要用
fn bessel(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..25 {
        term *= (x / (2.0 * k as f64)).powi(2);
        sum += term;
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gg::vdp::FRAME;

    /// 方波丟進去，量某個頻率有多大聲
    fn loudness(rate: f64, half_period: i32, frequency: f64) -> f64 {
        let mut synth = Synth::new(rate);
        let mut out = vec![];
        let (mut time, mut high) = (0, false);
        for _ in 0..40 {
            synth.begin();
            while time < FRAME {
                high = !high;
                synth.add(time, if high { 0.5 } else { -0.5 });
                time += half_period;
            }
            time -= FRAME;
            synth.finish(FRAME, |v| out.push(v as f64));
        }
        let out = &out[out.len() / 2..];
        let (mut re, mut im) = (0.0, 0.0);
        for (n, v) in out.iter().enumerate() {
            let angle = 2.0 * std::f64::consts::PI * frequency * n as f64 / rate;
            let window = 1.0 - (2.0 * std::f64::consts::PI * n as f64 / out.len() as f64).cos();
            re += v * window * angle.cos();
            im += v * window * angle.sin();
        }
        2.0 * (re * re + im * im).sqrt() / out.len() as f64
    }

    #[test]
    fn every_note_is_as_loud_as_it_should_be_and_nothing_folds_back() {
        // 高低差 0.5 的方波，基本音的振幅是它的 2/π
        let expected = 0.5 * 2.0 / std::f64::consts::PI;
        for rate in [44_100.0, 48_000.0] {
            for half in [2048, 256, 120] {
                let base = CLOCK / (2.0 * half as f64);
                let heard = loudness(rate, half, base);
                assert!((heard / expected - 1.0).abs() < 0.01, "{rate} {base:.0} Hz：{heard}");
            }
            // 7 kHz 方波的第 7 倍頻超出範圍，折回來的地方要幾乎聽不到
            let base = CLOCK / 512.0;
            assert!(loudness(rate, 256, (base * 7.0 - rate).abs()) < expected / 1000.0);
        }
    }

    #[test]
    fn a_save_with_an_impossible_level_starts_from_silence() {
        for bad in [f32::NAN, f32::INFINITY, -f32::MAX] {
            let mut synth = Synth::new(48_000.0);
            let quiet = synth.pending.clone();
            let mut ahead = quiet.ahead.clone();
            ahead[3] = bad;
            for pending in [Pending { level: bad, ..quiet.clone() }, Pending { ahead, ..quiet.clone() }] {
                synth.restore(pending);
                assert!(synth.pending == quiet, "{bad}");
            }
        }
    }

    #[test]
    fn a_steady_level_fades_away_and_the_length_is_right() {
        let mut synth = Synth::new(48_000.0);
        let mut out = vec![];
        for frame in 0..600 {
            synth.begin();
            if frame == 0 { synth.add(100, 0.5); }
            synth.finish(FRAME, |v| out.push(v));
        }
        let peak = out.iter().cloned().fold(0.0, f32::max);
        assert!((0.45..0.6).contains(&peak), "{peak}");
        assert!(out.last().unwrap().abs() < 1e-6);
        let expected = 600.0 * FRAME as f64 / CLOCK * 48_000.0;
        assert!((out.len() as f64 - expected).abs() <= 1.0);
    }
}
