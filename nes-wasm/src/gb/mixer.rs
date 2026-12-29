// ============================================================
// 混音與取樣：把四個聲道「哪一刻變成多少」變成喇叭要的取樣
// ============================================================
// 聲道的輸出是方方正正的階梯，直接照取樣點去抓會多出不存在的雜音。
// 這裡把每一階換成事先算好、已經濾掉超高頻的平滑階梯再疊加，和真機經過類比電路後的樣子一樣。
// 疊加用整數做，階梯的總和一定剛好等於原來的高度，放多久都不會走音或偏移。
// ============================================================

use std::sync::OnceLock;

const CLOCK: f64 = 4_194_304.0;
const CAPACITY: usize = 8192;
/// 一階要影響幾個取樣
pub(super) const TAPS: usize = 32;
/// 兩個取樣之間再分幾格
const PHASES: usize = 128;
pub(super) const ONE: i32 = 1 << 15;
/// 四聲道全開、左右音量都最大是 960；和改寫前一樣大聲
const SCALE: f32 = 1.0 / (1920.0 * ONE as f32);
const PENDING: usize = 4096;

type Kernel = [[i16; TAPS]; PHASES];

/// 平滑階梯每一格的增量（sinc 低通乘 Kaiser 窗），每一列加起來剛好是 ONE
fn kernel() -> &'static Kernel {
    static TABLE: OnceLock<Box<Kernel>> = OnceLock::new();
    TABLE.get_or_init(|| {
        const CUTOFF: f64 = 0.44;
        const BETA: f64 = 6.0;
        let bessel = |x: f64| {
            let (mut sum, mut term) = (1.0, 1.0);
            for k in 1..30 {
                term *= (x / 2.0 / k as f64).powi(2);
                sum += term;
            }
            sum
        };
        let low_pass = |x: f64| {
            let w = 2.0 * x / TAPS as f64;
            let y = std::f64::consts::PI * 2.0 * CUTOFF * x;
            let window = if w.abs() < 1.0 { bessel(BETA * (1.0 - w * w).sqrt()) } else { 0.0 };
            window * if y.abs() < 1e-9 { 1.0 } else { y.sin() / y }
        };
        let mut table = Box::new([[0; TAPS]; PHASES]);
        for (p, row) in table.iter_mut().enumerate() {
            let exact: [f64; TAPS] = std::array::from_fn(|i| {
                let x = i as f64 + 1.0 - TAPS as f64 / 2.0 - (p as f64 + 0.5) / PHASES as f64;
                // 之後會一個一個取樣累加起來，所以要放整個取樣期間的平均；只取中間那一點，高音會偏大聲
                (0..8).map(|k| low_pass(x + (k as f64 - 3.5) / 8.0)).sum()
            });
            let scale = ONE as f64 / exact.iter().sum::<f64>();
            for (r, e) in row.iter_mut().zip(exact) {
                *r = (e * scale).round() as i16;
            }
            let rest = ONE - row.iter().map(|&v| v as i32).sum::<i32>();
            row[TAPS / 2] += rest as i16;
        }
        table
    })
}

#[derive(Clone)]
pub struct Mixer {
    kernel: &'static Kernel,
    /// 每個 T 前進幾個取樣（32 位元小數）
    pub(super) step: u64,
    /// 到 base 這個時間，下一個取樣已經走了多少
    pub(super) phase: u64,
    pub(super) base: u64,
    pub(super) levels: [i32; 4],
    /// 還沒輸出的增量，第 0 格是下一個取樣
    pub(super) pending: Vec<i32>,
    pub(super) sum: i32,
    /// 喇叭前面那顆電容
    pub(super) charge: f32,
    leak: f32,
    /// 有沒有任何一個 DAC 開著；全關時喇叭整個斷開，電容的電留著
    pub(super) connected: bool,
    pub(super) history: u32,
    pub(super) out: Vec<f32>,
    len: usize,
}

impl Mixer {
    pub fn new(now: u64) -> Self {
        let mut m = Mixer {
            kernel: kernel(),
            step: 0,
            phase: 0,
            base: now,
            levels: [0; 4],
            pending: vec![0; PENDING + TAPS],
            sum: 0,
            charge: 0.0,
            leak: 0.0,
            connected: false,
            history: 0,
            out: vec![0.0; CAPACITY],
            len: 0,
        };
        m.set_rate(now, 44100.0);
        m
    }

    /// 重新開機：取樣率不變；電位當成早就穩定了，不然一開始會「啵」一聲
    pub fn settle(&mut self, before: &Mixer) {
        self.step = before.step;
        self.leak = before.leak;
        self.pending.fill(0);
        self.sum = self.levels.iter().sum::<i32>() * ONE;
        self.charge = self.sum as f32 * SCALE;
        self.history = if self.connected { !0 } else { 0 };
    }

    pub fn set_rate(&mut self, now: u64, rate: f64) {
        if !(rate >= 1000.0 && rate <= 1_000_000.0) {
            return;
        }
        if self.step != 0 {
            self.flush(now);
        }
        self.step = (rate * 1024.0).round() as u64;
        self.leak = 0.999958f64.powf(CLOCK / rate) as f32;
    }

    fn position(&self, t: u64) -> u64 {
        self.phase + (t - self.base) * self.step
    }

    /// 接下來 from 到 to 之間會有變化：放不下就先把 from 以前的輸出掉。
    /// 四個聲道是一個一個算完整段的，所以不能算到一半才輸出。
    pub fn reserve(&mut self, from: u64, to: u64) {
        if (self.position(to) >> 32) as usize >= PENDING {
            self.flush(from);
        }
    }

    /// 聲道 ch 在 t 變成 level（t 要在 reserve 過的範圍裡）
    #[inline]
    pub fn set(&mut self, ch: usize, level: i32, t: u64) {
        let delta = level - self.levels[ch];
        if delta == 0 {
            return;
        }
        self.levels[ch] = level;
        let at = self.position(t);
        let row = &self.kernel[(at >> 25) as usize & (PHASES - 1)];
        let i = (at >> 32) as usize;
        for (p, &k) in self.pending[i..i + TAPS].iter_mut().zip(row) {
            *p += delta * k as i32;
        }
    }

    pub fn connect(&mut self, t: u64) {
        if !self.connected {
            self.flush(t);
            self.connected = true;
        }
    }

    /// 最後一個 DAC 也關了：喇叭馬上斷開。電位等斷開之後才歸零，不然會漏出半個階梯的爆音。
    pub fn disconnect(&mut self, t: u64) {
        if self.connected {
            self.flush(t);
            self.connected = false;
            let level: i32 = std::mem::take(&mut self.levels).iter().sum();
            self.pending[TAPS / 2] -= level * ONE;
        }
    }

    /// 把 t 以前的取樣算完放進輸出
    pub fn flush(&mut self, t: u64) {
        let at = self.position(t);
        let mut ready = (at >> 32) as usize;
        self.phase = at & 0xFFFF_FFFF;
        self.base = t;
        while ready > 0 {
            let n = ready.min(PENDING);
            self.emit(n);
            ready -= n;
        }
    }

    fn emit(&mut self, n: usize) {
        for i in 0..n {
            self.sum += self.pending[i];
            // 平滑階梯的中點晚了半個 TAPS，接上和斷開也跟著晚，才會對齊
            self.history = self.history << 1 | self.connected as u32;
            let mut v = 0.0;
            if self.history >> (TAPS / 2) & 1 != 0 {
                let level = self.sum as f32 * SCALE;
                v = level - self.charge;
                self.charge = level - v * self.leak;
            }
            if self.len < CAPACITY {
                self.out[self.len] = v.clamp(-1.0, 1.0);
                self.len += 1;
            }
        }
        // 最後一階最多再影響 TAPS 格，搬到最前面接著用
        let mut tail = [0; TAPS];
        tail.copy_from_slice(&self.pending[n..n + TAPS]);
        self.pending[..n + TAPS].fill(0);
        self.pending[..TAPS].copy_from_slice(&tail);
    }

    /// 時間停住（STOP）但聲音要照常往下送
    pub fn idle(&mut self, now: u64, cycles: u64) {
        self.flush(now);
        self.flush(now + cycles);
        self.base = now;
    }

    pub fn ptr(&self) -> *const f32 {
        self.out.as_ptr()
    }

    pub fn available(&self) -> usize {
        self.len
    }

    pub fn take(&mut self) -> usize {
        std::mem::take(&mut self.len)
    }
}
