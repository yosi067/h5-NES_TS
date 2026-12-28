// ============================================================
// FC 聲音輸出：把每個週期的音量變化變成喇叭要的取樣
// ============================================================
// 聲道一秒可以變一百多萬次，喇叭一秒只要四萬多個取樣。直接挑幾個出來會有雜音，
// 所以每次音量一變，就在輸出上疊一個「磨圓的台階」：聽得到的部分不變，太尖的高音不會折回來。
//
// 混音照 NESdev 的公式（https://www.nesdev.org/wiki/APU_Mixer）：
// 方波兩個一組，三角波、雜訊、取樣一組，各自有非線性的加法。
// 濾波和音量維持原本網站上聽到的樣子：18.4kHz 以上濾掉，再去掉很低的低頻。
// ============================================================

pub const CPU_CLOCK: f64 = 1_789_772.727_272_727;
pub const BUFFER_SIZE: usize = 8192;

const TAPS: usize = 32;
const PHASES: usize = 512;
/// 一格約 29,781 個週期，DMA 可能多跑幾百個
const CYCLES: usize = 1 << 16;
const FRACTION: u32 = 40;
/// 公式算出來是 0 到 1；這個倍數讓大小聲和以前一樣
const LOUDNESS: f64 = 1.342_4;
/// 三角波、雜訊、取樣聲道每一級各有多重（以取樣的一級是 125 來算）
pub const TRIANGLE: i32 = 344;
pub const NOISE: i32 = 231;
pub const SAMPLE: i32 = 125;
/// 主機的方波從沒聲音到最大聲（15 級）平均每一級多高，卡帶的聲道拿來當單位
pub const PULSE_STEP: f32 = (LOUDNESS * 95.52 / (8128.0 / 15.0 + 100.0) / 15.0) as f32;

#[derive(Clone)]
pub struct Sound {
    rate: f64,
    /// 一個 CPU 週期等於幾個輸出取樣（小數點後 40 位元）
    step: u64,
    kernel: Vec<[f32; TAPS]>,
    pulse_table: [f32; 32],

    /// 這一格第 0 個週期是哪一個
    start: u64,
    /// 第 0 個週期落在輸出的哪裡
    position: u64,
    pulse: Vec<i16>,
    other: Vec<i16>,
    /// 卡帶自己的聲道；`extra_unit` 是它的 1 等於多大聲
    extra: Vec<i32>,
    pub extra_unit: f32,
    dirty: Vec<u64>,
    pulse_sum: i32,
    other_sum: i32,
    extra_sum: i32,
    level: f32,

    /// 還沒加總的台階
    steps: Vec<f32>,
    sum: f64,
    low: f64,
    lower: f64,
    settled: bool,

    pub buffer: Vec<f32>,
    pub filled: usize,
}

/// 濾波器的形狀：通過 15kHz 以下，22kHz 以上壓到聽不見。
fn kernel(rate: f64) -> Vec<[f32; TAPS]> {
    let cutoff = (18_400.0 / rate).min(0.42);
    let beta = 6.8;
    let bessel = |x: f64| {
        let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
        while term > sum * 1e-9 {
            term *= (x / 2.0 / k) * (x / 2.0 / k);
            sum += term;
            k += 1.0;
        }
        sum
    };
    let top = bessel(beta);
    (0..PHASES).map(|phase| {
        // 事件發生在兩個取樣中間的哪裡
        let offset = (phase as f64 + 0.5) / PHASES as f64;
        let mut taps = [0.0; TAPS];
        for (index, tap) in taps.iter_mut().enumerate() {
            let x = index as f64 - (TAPS / 2 - 1) as f64 - offset;
            let edge = x / (TAPS / 2) as f64;
            if edge.abs() >= 1.0 { continue; }
            let angle = std::f64::consts::PI * 2.0 * cutoff * x;
            let sinc = if angle.abs() < 1e-9 { 1.0 } else { angle.sin() / angle };
            *tap = 2.0 * cutoff * sinc * bessel(beta * (1.0 - edge * edge).sqrt()) / top;
        }
        // 每一個台階走到底都要剛好到，不然久了會飄掉
        let total: f64 = taps.iter().sum();
        taps.map(|tap: f64| (tap / total) as f32)
    }).collect()
}

impl Sound {
    pub fn new() -> Self {
        let mut pulse_table = [0.0; 32];
        for (n, value) in pulse_table.iter_mut().enumerate().skip(1) {
            *value = (LOUDNESS * 95.52 / (8128.0 / n as f64 + 100.0)) as f32;
        }
        let mut sound = Sound {
            rate: 0.0,
            step: 0,
            kernel: Vec::new(),
            pulse_table,
            start: 0,
            position: 0,
            pulse: vec![0; CYCLES],
            other: vec![0; CYCLES],
            extra: Vec::new(),
            extra_unit: 0.0,
            dirty: vec![0; CYCLES / 64],
            pulse_sum: 0,
            other_sum: 0,
            extra_sum: 0,
            level: 0.0,
            steps: Vec::new(),
            sum: 0.0,
            low: 0.0,
            lower: 0.0,
            settled: false,
            buffer: vec![0.0; BUFFER_SIZE],
            filled: 0,
        };
        sound.set_rate(44_100.0);
        sound
    }

    pub fn rate(&self) -> f64 { self.rate }

    pub fn set_rate(&mut self, rate: f64) {
        if !(8_000.0..=192_000.0).contains(&rate) || rate == self.rate { return; }
        self.rate = rate;
        self.step = (rate / CPU_CLOCK * (1u64 << FRACTION) as f64).round() as u64;
        self.kernel = kernel(rate);
        self.position = 0;
        self.steps = vec![0.0; (CYCLES as f64 * rate / CPU_CLOCK) as usize + TAPS + 2];
        self.filled = 0;
        self.settled = false;
    }

    /// 重新開始：從 `cycle` 這個週期算起，各聲道都是 0。
    pub fn restart(&mut self, cycle: u64) {
        self.start = cycle;
        self.position = 0;
        self.pulse.fill(0);
        self.other.fill(0);
        self.extra.fill(0);
        self.dirty.fill(0);
        self.steps.fill(0.0);
        self.pulse_sum = 0;
        self.other_sum = 0;
        self.extra_sum = 0;
        self.level = 0.0;
        self.sum = 0.0;
        self.low = 0.0;
        self.lower = 0.0;
        self.settled = false;
        self.filled = 0;
    }

    /// 讀檔後把時間接到 `cycle`，聲音從 `sums`（三組聲道的總和）接下去，不會「啪」一聲。
    pub fn resume(&mut self, cycle: u64, sums: [i32; 3]) {
        self.restart(cycle);
        [self.pulse_sum, self.other_sum, self.extra_sum] = sums;
        self.level = self.mix();
        self.sum = self.level as f64;
    }

    fn index(&self, cycle: u64) -> usize { cycle.saturating_sub(self.start).min(CYCLES as u64 - 1) as usize }

    #[inline(always)]
    pub fn change_pulse(&mut self, cycle: u64, by: i32) {
        let index = self.index(cycle);
        self.pulse[index] += by as i16;
        self.dirty[index >> 6] |= 1 << (index & 63);
    }

    #[inline(always)]
    pub fn change_other(&mut self, cycle: u64, by: i32) {
        let index = self.index(cycle);
        self.other[index] += by as i16;
        self.dirty[index >> 6] |= 1 << (index & 63);
    }

    /// 卡帶自己的聲道，直接加上去。
    pub fn change_extra(&mut self, cycle: u64, by: i32) {
        if self.extra.is_empty() { self.extra.resize(CYCLES, 0); }
        let index = self.index(cycle);
        self.extra[index] += by;
        self.dirty[index >> 6] |= 1 << (index & 63);
    }

    fn mix(&self) -> f32 {
        let other = self.other_sum as f32;
        self.pulse_table[self.pulse_sum.clamp(0, 31) as usize]
            + (LOUDNESS * 159.79) as f32 * other / ((22_638 * SAMPLE) as f32 + 100.0 * other)
            + self.extra_sum as f32 * self.extra_unit
    }

    /// 這一格到 `cycle` 為止，把取樣算出來放進緩衝。
    pub fn finish(&mut self, cycle: u64) {
        let cycles = self.index(cycle);
        for word in 0..=(cycles >> 6).min(CYCLES / 64 - 1) {
            let mut bits = std::mem::take(&mut self.dirty[word]);
            while bits != 0 {
                let index = word << 6 | bits.trailing_zeros() as usize;
                bits &= bits - 1;
                if index >= cycles {
                    // 下一格的開頭
                    self.dirty[word] |= 1 << (index & 63);
                    continue;
                }
                self.pulse_sum += std::mem::take(&mut self.pulse[index]) as i32;
                self.other_sum += std::mem::take(&mut self.other[index]) as i32;
                if !self.extra.is_empty() { self.extra_sum += std::mem::take(&mut self.extra[index]); }
                let level = self.mix();
                if level == self.level { continue; }
                let change = level - self.level;
                self.level = level;
                let at = self.position + index as u64 * self.step;
                let kernel = &self.kernel[(at >> (FRACTION - 9)) as usize & (PHASES - 1)];
                let from = (at >> FRACTION) as usize;
                for (step, tap) in self.steps[from..from + TAPS].iter_mut().zip(kernel) { *step += change * tap; }
            }
        }
        // 還沒算到的變化留給下一格
        self.move_rest(cycles);

        let end = self.position + cycles as u64 * self.step;
        let ready = (end >> FRACTION) as usize;
        let fast = 94.0 / self.rate;
        let slow = 24.0 / self.rate;
        for index in 0..ready {
            self.sum += self.steps[index] as f64;
            if !self.settled {
                // 一開機的固定高度不是聲音，直接當作已經濾掉
                self.settled = true;
                self.low = self.sum;
            }
            self.low += (self.sum - self.low) * fast;
            self.lower += (self.sum - self.low - self.lower) * slow;
            let sample = (self.low + self.lower - self.sum).clamp(-1.0, 1.0);
            if let Some(slot) = self.buffer.get_mut(self.filled) {
                *slot = sample as f32;
                self.filled += 1;
            }
        }
        self.steps.copy_within(ready..ready + TAPS + 1, 0);
        self.steps[TAPS + 1..ready + TAPS + 1].fill(0.0);
        self.position = end - ((ready as u64) << FRACTION);
        self.start += cycles as u64;
    }

    fn move_rest(&mut self, cycles: usize) {
        for word in (cycles >> 6)..CYCLES / 64 {
            let mut bits = std::mem::take(&mut self.dirty[word]);
            while bits != 0 {
                let index = word << 6 | bits.trailing_zeros() as usize;
                bits &= bits - 1;
                let to = index - cycles;
                let (pulse, other) = (std::mem::take(&mut self.pulse[index]), std::mem::take(&mut self.other[index]));
                self.pulse[to] += pulse;
                self.other[to] += other;
                if !self.extra.is_empty() {
                    let extra = std::mem::take(&mut self.extra[index]);
                    self.extra[to] += extra;
                }
                self.dirty[to >> 6] |= 1 << (to & 63);
            }
        }
    }

    pub fn take(&mut self) -> usize { std::mem::take(&mut self.filled) }
}
