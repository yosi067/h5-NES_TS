// ============================================================
// DIV、TIMA、序列埠
// ============================================================
// 硬體只有一個一直往上數的 16 位元計數器，TIMA、序列埠、聲音的節拍都是看它某一位元從 1 變 0。
// 這裡只記「計數器是 0 的時間」，其他都用減法算，沒人看就不用動。
// 時間單位是 T-cycle；CPU 每次存取相隔 4 T。
// ============================================================

/// 不會發生
pub(super) const NEVER: u64 = u64::MAX;
pub(super) const IRQ_TIMER: u8 = 4;
pub(super) const IRQ_SERIAL: u8 = 8;

#[derive(Clone)]
pub struct Timer {
    /// 計數器是 0 的時間
    pub(super) base: u64,
    pub(super) tima: u8,
    pub(super) tma: u8,
    pub(super) tac: u8,
    /// 算到哪個時間（含）
    pub(super) synced: u64,
    /// TIMA 溢位的時間：那 4 T 讀到 0，之後才載入 TMA 並發中斷
    pub(super) overflow: u64,
    /// 載入 TMA 的時間：同一刻寫 TIMA 沒有用，寫 TMA 會一起進去
    pub(super) reload: u64,
    pub(super) sb: u8,
    pub(super) sc: u8,
    /// 序列時脈：計數器第 7 位每次變 0 就翻面，翻成低的那次才移一位
    pub(super) serial_high: bool,
    pub(super) serial_bits: u8,
}

impl Timer {
    pub fn new(base: u64, now: u64) -> Self {
        Timer {
            base,
            tima: 0,
            tma: 0,
            tac: 0,
            synced: now,
            overflow: NEVER,
            reload: NEVER,
            sb: 0,
            sc: 0x7E,
            serial_high: false,
            serial_bits: 0,
        }
    }

    pub fn counter(&self, t: u64) -> u16 {
        (t - self.base) as u16
    }

    /// TIMA 每 2 的幾次方個 T 數一次
    fn shift(&self) -> u32 {
        [10, 4, 6, 8][(self.tac & 3) as usize]
    }

    fn enabled(&self) -> bool {
        self.tac & 4 != 0
    }

    /// 算到 t，回傳這段時間發出的中斷
    pub fn run(&mut self, t: u64) -> u8 {
        let mut irq = 0;
        if t <= self.synced {
            return irq;
        }
        let edges = ((t - self.base) >> 8) - ((self.synced - self.base) >> 8);
        irq |= self.serial_edges(edges);
        let mut from = self.synced;
        self.synced = t;
        loop {
            if self.overflow != NEVER {
                if self.overflow + 4 > t {
                    break;
                }
                self.reload = self.overflow + 4;
                self.overflow = NEVER;
                self.tima = self.tma;
                irq |= IRQ_TIMER;
            }
            if !self.enabled() {
                break;
            }
            let s = self.shift();
            let done = (from - self.base) >> s;
            let ticks = ((t - self.base) >> s) - done;
            let room = 256 - self.tima as u64;
            if ticks < room {
                self.tima += ticks as u8;
                break;
            }
            self.tima = 0;
            from = self.base + ((done + room) << s);
            self.overflow = from;
        }
        irq
    }

    fn tick(&mut self, t: u64) {
        self.tima = self.tima.wrapping_add(1);
        if self.tima == 0 {
            self.overflow = t;
        }
    }

    fn serial_edges(&mut self, mut edges: u64) -> u8 {
        let mut irq = 0;
        while edges > 0 {
            if self.sc & 0x81 != 0x81 {
                self.serial_high ^= edges & 1 != 0;
                break;
            }
            edges -= 1;
            self.serial_high = !self.serial_high;
            if !self.serial_high {
                // 沒有接對方，移進來的都是 1
                self.sb = self.sb << 1 | 1;
                self.serial_bits += 1;
                if self.serial_bits >= 8 {
                    self.serial_bits = 0;
                    self.sc &= 0x7F;
                    irq |= IRQ_SERIAL;
                }
            }
        }
        irq
    }

    /// 下一次發中斷的時間（只看 wanted 要的），存取時間比它大才看得到
    pub fn next_irq(&self, wanted: u8) -> u64 {
        let mut next = NEVER;
        if wanted & IRQ_TIMER != 0 {
            if self.overflow != NEVER {
                next = self.overflow + 3;
            } else if self.enabled() {
                let s = self.shift();
                let done = (self.synced - self.base) >> s;
                next = self.base + ((done + 256 - self.tima as u64) << s) + 3;
            }
        }
        if wanted & IRQ_SERIAL != 0 && self.sc & 0x81 == 0x81 {
            let left = 2 * (8 - self.serial_bits as u64) - self.serial_high as u64;
            next = next.min(self.base + ((((self.synced - self.base) >> 8) + left) << 8) - 1);
        }
        next
    }

    // 以下都要先 run(t)

    /// 寫 DIV：計數器歸零。原本是 1 的位元等於「變成 0」，會多推一下 TIMA 和序列埠。
    /// 回傳 (中斷, 聲音節拍那一位原本是不是 1)。
    pub fn write_div(&mut self, t: u64) -> (u8, bool) {
        let old = self.counter(t);
        if self.enabled() && old >> (self.shift() - 1) & 1 != 0 {
            self.tick(t);
        }
        let irq = if old & 0x80 != 0 { self.serial_edges(1) } else { 0 };
        self.base = t;
        (irq, old & 0x1000 != 0)
    }

    pub fn write_tima(&mut self, t: u64, v: u8) {
        if t == self.reload {
            return;
        }
        // 溢位後的那 4 T 內寫入，就不載入 TMA，也不發中斷
        self.overflow = NEVER;
        self.tima = v;
    }

    pub fn write_tma(&mut self, t: u64, v: u8) {
        self.tma = v;
        if t == self.reload {
            self.tima = v;
        }
    }

    pub fn write_tac(&mut self, t: u64, v: u8) {
        let counter = self.counter(t);
        let high = |tac: u8, shift: u32| tac & 4 != 0 && counter >> (shift - 1) & 1 != 0;
        let before = high(self.tac, self.shift());
        self.tac = v & 7;
        if before && !high(self.tac, self.shift()) {
            self.tick(t);
        }
    }

    pub fn write_sc(&mut self, v: u8) -> u8 {
        self.serial_bits = 0;
        let irq = if self.serial_high { self.serial_edges(1) } else { 0 };
        self.sc = v | 0x7E;
        irq
    }
}
