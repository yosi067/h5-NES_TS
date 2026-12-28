// ============================================================
// FC 音源（2A03 裡的五個聲道和「格計數器」）
// ============================================================
// 不必每個週期都算：平常只記得「算到哪裡了」（`at`），有人讀寫暫存器、
// 格計數器走到下一步、或一格結束時，才一口氣把中間補起來。
//
// 資料出處：https://www.nesdev.org/wiki/APU 、APU_Frame_Counter、APU_DMC、APU_Length_Counter
// ============================================================

use super::sound::{self, Sound};
use super::state::saved;
use serde::{Deserialize, Serialize};

pub(crate) const LENGTHS: [u8; 32] = [
    10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
    12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];
/// 方波的形狀；晶片是倒著讀的，所以順序是 0、7、6……
const DUTIES: [u8; 4] = [0b1000_0000, 0b1100_0000, 0b1111_0000, 0b0011_1111];
pub(crate) const NOISE_PERIODS: [u16; 16] = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
pub(crate) const DMC_PERIODS: [u16; 16] = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];

pub const NEVER: u64 = u64::MAX;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Envelope {
    pub start: bool,
    pub divider: u8,
    pub decay: u8,
    /// 暫存器的低 6 位元：循環、固定音量、音量
    pub control: u8,
}

impl Envelope {
    fn clock(&mut self) {
        if self.start {
            self.start = false;
            self.decay = 15;
            self.divider = self.control & 15;
        } else if self.divider > 0 {
            self.divider -= 1;
        } else {
            self.divider = self.control & 15;
            if self.decay > 0 {
                self.decay -= 1;
            } else if self.control & 0x20 != 0 {
                self.decay = 15;
            }
        }
    }

    fn volume(&self) -> u8 { if self.control & 0x10 != 0 { self.control & 15 } else { self.decay } }
}

/// 長度計數器：數完就沒聲音。
#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Length {
    pub enabled: bool,
    pub halt: bool,
    pub count: u8,
    /// 剛剛那一次計數之前是不是還沒數完（同一個週期重新設定時要看）
    pub was_running: bool,
}

impl Length {
    fn clock(&mut self) {
        self.was_running = self.count > 0;
        if self.count > 0 && !self.halt { self.count -= 1; }
    }

    fn load(&mut self, value: u8, clocked_now: bool) {
        if self.enabled && !(clocked_now && self.was_running) { self.count = LENGTHS[value as usize >> 3]; }
    }

    fn enable(&mut self, on: bool) {
        self.enabled = on;
        if !on { self.count = 0; }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Pulse {
    pub duty: u8,
    pub phase: u8,
    pub period: u16,
    pub next: u64,
    pub envelope: Envelope,
    pub length: Length,
    pub sweep: u8,
    pub sweep_divider: u8,
    pub sweep_reload: bool,
    pub level: u8,
}

impl Pulse {
    fn target(&self, second: bool) -> i32 {
        let period = self.period as i32;
        let change = period >> (self.sweep & 7);
        if self.sweep & 8 == 0 { return period + change; }
        // 兩個方波減法接的線不一樣，第一個會多減 1
        period - change - !second as i32
    }

    fn silent(&self, second: bool) -> bool {
        self.length.count == 0 || self.period < 8 || self.target(second) > 0x7FF
    }

    fn clock_sweep(&mut self, second: bool) {
        if self.sweep_divider == 0 && self.sweep & 0x80 != 0 && self.sweep & 7 != 0
            && self.period >= 8 && self.target(second) <= 0x7FF {
            self.period = self.target(second).max(0) as u16;
        }
        if self.sweep_divider == 0 || self.sweep_reload {
            self.sweep_divider = self.sweep >> 4 & 7;
            self.sweep_reload = false;
        } else {
            self.sweep_divider -= 1;
        }
    }

    pub fn output(&self, second: bool) -> u8 {
        if self.silent(second) || DUTIES[self.duty as usize] >> self.phase & 1 == 0 { 0 } else { self.envelope.volume() }
    }

    fn update(&mut self, second: bool, cycle: u64, sound: &mut Sound) {
        let level = self.output(second);
        if level != self.level {
            sound.change_pulse(cycle, level as i32 - self.level as i32);
            self.level = level;
        }
    }

    fn run(&mut self, second: bool, to: u64, sound: &mut Sound) {
        let length = (self.period as u64 + 1) * 2;
        if self.silent(second) || self.envelope.volume() == 0 {
            // 沒聲音時只要知道走到第幾步
            if self.next < to {
                let steps = (to - self.next).div_ceil(length);
                self.phase = self.phase.wrapping_sub(steps as u8) & 7;
                self.next += steps * length;
            }
            return;
        }
        while self.next < to {
            self.phase = self.phase.wrapping_sub(1) & 7;
            self.update(second, self.next, sound);
            self.next += length;
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Triangle {
    pub step: u8,
    pub period: u16,
    pub next: u64,
    pub length: Length,
    pub control: u8,
    pub linear: u8,
    pub linear_reload: bool,
    pub level: u8,
}

impl Triangle {
    pub fn shape(&self) -> u8 { if self.step < 16 { 15 - self.step } else { self.step - 16 } }

    fn clock_linear(&mut self) {
        if self.linear_reload {
            self.linear = self.control & 0x7F;
        } else if self.linear > 0 {
            self.linear -= 1;
        }
        if self.control & 0x80 == 0 { self.linear_reload = false; }
    }

    /// `level` 是輸出的兩倍，這樣停在 7 和 8 中間也能表示。
    fn change(&mut self, level: u8, cycle: u64, sound: &mut Sound) {
        if level != self.level {
            sound.change_other(cycle, (level as i32 - self.level as i32) * (sound::TRIANGLE / 2));
            self.level = level;
        }
    }

    fn run(&mut self, to: u64, sound: &mut Sound) {
        if self.next >= to { return; }
        let length = self.period as u64 + 1;
        let steps = (to - self.next).div_ceil(length);
        if self.length.count == 0 || self.linear == 0 {
            self.next += steps * length;
        } else if self.period < 2 {
            // 快到聽不見，喇叭只會停在中間的高度
            self.step = (self.step as u64 + steps) as u8 & 31;
            self.change(15, self.next, sound);
            self.next += steps * length;
        } else {
            while self.next < to {
                self.step = (self.step + 1) & 31;
                self.change(self.shape() * 2, self.next, sound);
                self.next += length;
            }
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct Noise {
    pub shift: u16,
    pub short: bool,
    pub period: u16,
    pub next: u64,
    pub envelope: Envelope,
    pub length: Length,
    pub level: u8,
}

impl Noise {
    fn update(&mut self, cycle: u64, sound: &mut Sound) {
        let level = if self.length.count == 0 || self.shift & 1 != 0 { 0 } else { self.envelope.volume() };
        if level != self.level {
            sound.change_other(cycle, (level as i32 - self.level as i32) * sound::NOISE);
            self.level = level;
        }
    }

    fn run(&mut self, to: u64, sound: &mut Sound) {
        let tap = if self.short { 6 } else { 1 };
        let silent = self.length.count == 0 || self.envelope.volume() == 0;
        while self.next < to {
            self.shift = self.shift >> 1 | ((self.shift ^ self.shift >> tap) & 1) << 14;
            if !silent { self.update(self.next, sound); }
            self.next += self.period as u64;
        }
    }
}

/// 取樣聲道：從卡帶一個位元組一個位元組搬進來，每個位元讓音量加或減 2。
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Dmc {
    pub control: u8,
    pub period: u16,
    pub next: u64,
    pub level: u8,
    pub shift: u8,
    pub bits: u8,
    pub silent: bool,
    pub buffer: Option<u8>,
    pub start: u8,
    pub size: u8,
    pub address: u16,
    pub last_address: u16,
    pub left: u16,
    /// 什麼時候要跟處理器借時間搬下一個位元組
    pub request: u64,
    /// 剛停掉就碰上要搬的時間：只會擋處理器一個週期，不會真的搬
    pub abort: u64,
    /// 什麼時候停的
    pub stopped_at: u64,
    /// 打開之後，最早什麼時候可以搬
    pub ready_at: u64,
    pub irq_at: u64,
}

impl Dmc {
    pub fn new() -> Self {
        Dmc {
            control: 0, period: 428, next: 428, level: 0, shift: 0, bits: 8, silent: true, buffer: None,
            start: 0, size: 0, address: 0xC000, last_address: 0xC000, left: 0, request: NEVER, abort: NEVER, stopped_at: NEVER, ready_at: 0, irq_at: NEVER,
        }
    }

    fn restart(&mut self) {
        self.address = 0xC000 | (self.start as u16) << 6;
        self.left = (self.size as u16) << 4 | 1;
    }

    /// 緩衝裡的位元組什麼時候會被拿走。
    fn empty_at(&self) -> u64 { self.next + (self.bits as u64 - 1) * self.period as u64 }

    fn run(&mut self, to: u64, sound: &mut Sound) {
        while self.next < to {
            if !self.silent {
                let level = if self.shift & 1 != 0 { self.level + 2 } else { self.level.wrapping_sub(2) };
                if level <= 127 {
                    sound.change_other(self.next, (level as i32 - self.level as i32) * sound::SAMPLE);
                    self.level = level;
                }
                self.shift >>= 1;
            }
            self.bits -= 1;
            if self.bits == 0 {
                self.bits = 8;
                match self.buffer.take() {
                    Some(value) => {
                        self.silent = false;
                        self.shift = value;
                        if self.left > 0 {
                            if self.request == NEVER { self.request = self.ready_at.max(self.next + 1); }
                        } else if self.stopped_at == self.next {
                            // 最後一個位元組一到就被拿走，晶片會再搬一次同一個
                            self.request = self.next + 1;
                            self.address = self.last_address;
                        } else if self.stopped_at != NEVER && self.stopped_at + 2 >= self.next {
                            self.abort = self.next + 1;
                        }
                    }
                    None => self.silent = true,
                }
            }
            self.next += self.period as u64;
        }
    }
}

#[derive(Clone)]
pub struct Apu {
    pub sound: Sound,
    /// 這個週期之前的都算完了
    at: u64,
    pub(crate) pulse: [Pulse; 2],
    pub(crate) triangle: Triangle,
    pub(crate) noise: Noise,
    pub(crate) dmc: Dmc,

    pub(crate) five_step: bool,
    pub(crate) no_irq: bool,
    /// 格計數器的 0 是哪個週期
    pub(crate) origin: u64,
    /// 下一步是第幾步
    pub(crate) stage: u8,
    /// 寫進 $4017 之後，要到這個週期才換模式、重新數起
    pub(crate) reset_at: u64,
    pub(crate) next_five: bool,
    /// 格計數器的通知旗標
    pub(crate) flag: bool,
    /// 通知線從哪個週期開始拉著
    pub(crate) irq_at: u64,
    /// $4015 被讀過，到這個週期就把通知清掉
    irq_clear: u64,
    /// 上一次「半格」是在哪個週期
    half_at: u64,
}

saved!(ApuState from Apu {
    at: u64, pulse: [Pulse; 2], triangle: Triangle, noise: Noise, dmc: Dmc,
    five_step: bool, no_irq: bool, origin: u64, stage: u8, reset_at: u64, next_five: bool,
    flag: bool, irq_at: u64, irq_clear: u64, half_at: u64,
});

impl ApuState {
    /// `near` 看一個時間是不是就在附近。
    pub(super) fn sane(&self, near: impl Fn(u64) -> bool) -> bool {
        let stages: &[_] = if self.five_step { &FIVE } else { &FOUR };
        // 等著要做的事如果排在過去，`run_to` 會永遠等不到
        let waiting = near(self.at) && near(self.origin) && self.reset_at >= self.at && self.irq_clear >= self.at
            && stages.get(self.stage as usize).is_some_and(|stage| self.origin + stage.0 >= self.at);
        let dmc = &self.dmc;
        waiting
            && self.pulse.iter().all(|pulse| near(pulse.next) && pulse.duty < 4 && pulse.phase < 8 && pulse.level < 16)
            && near(self.triangle.next) && self.triangle.step < 32 && self.triangle.level <= 30
            && near(self.noise.next) && self.noise.period >= 4 && self.noise.level < 16
            && near(dmc.next) && DMC_PERIODS.contains(&dmc.period) && (1..=8).contains(&dmc.bits) && dmc.level < 128
            && [dmc.request, dmc.abort, dmc.stopped_at, dmc.ready_at].iter().all(|&at| at == NEVER || at < self.at + (1 << 20))
    }
}

/// 四步模式每一步的時間：1/4 格、1/2 格、要不要通知處理器。
const FOUR: [(u64, bool, bool, bool); 6] = [
    (7457, true, false, false),
    (14913, true, true, false),
    (22371, true, false, false),
    (29828, false, false, true),
    (29829, true, true, true),
    (29830, false, false, true),
];
const FIVE: [(u64, bool, bool, bool); 5] = [
    (7457, true, false, false),
    (14913, true, true, false),
    (22371, true, false, false),
    (37281, true, true, false),
    (37282, false, false, false),
];

impl Apu {
    pub fn new() -> Self {
        let mut apu = Apu {
            sound: Sound::new(),
            at: 0,
            pulse: Default::default(),
            triangle: Triangle::default(),
            noise: Noise { shift: 1, period: 4, ..Noise::default() },
            dmc: Dmc::new(),
            five_step: false,
            no_irq: false,
            origin: 0,
            stage: 0,
            reset_at: NEVER,
            next_five: false,
            flag: false,
            irq_at: NEVER,
            irq_clear: NEVER,
            half_at: NEVER,
        };
        apu.power(0);
        apu
    }

    /// 開機或重置，時間從 `cycle` 開始。
    pub fn power(&mut self, cycle: u64) {
        let rate = self.sound.rate();
        self.sound.restart(cycle);
        self.sound.set_rate(rate);
        self.at = cycle;
        self.pulse = Default::default();
        self.pulse[0].next = cycle;
        self.pulse[1].next = cycle;
        self.triangle = Triangle { next: cycle, ..Triangle::default() };
        self.noise = Noise { shift: 1, period: 4, next: cycle, ..Noise::default() };
        self.dmc = Dmc { next: cycle + 428, ..Dmc::new() };
        self.five_step = false;
        self.no_irq = false;
        self.origin = cycle;
        self.stage = 0;
        self.reset_at = NEVER;
        self.flag = false;
        self.irq_at = NEVER;
        self.irq_clear = NEVER;
        self.half_at = NEVER;
        // 三角波一開始停在最高點
        self.triangle.change(30, cycle, &mut self.sound);
    }

    /// 讀檔之後：聲音從各聲道現在的高度接下去。`extra` 是卡帶自己的聲道。
    pub(super) fn resume(&mut self, cycle: u64, extra: i32) {
        let pulse = self.pulse[0].level + self.pulse[1].level;
        let other = self.triangle.level as i32 * (sound::TRIANGLE / 2)
            + self.noise.level as i32 * sound::NOISE + self.dmc.level as i32 * sound::SAMPLE;
        self.sound.resume(cycle, [pulse as i32, other, extra]);
    }

    /// 把格計數器放到已經數了 `passed` 個週期的地方。
    pub(super) fn place_frame_counter(&mut self, now: u64, five_step: bool, no_irq: bool, passed: u64) {
        self.five_step = five_step;
        self.no_irq = no_irq;
        let stages = self.stages();
        let done = stages.iter().filter(|stage| stage.0 <= passed).count();
        (self.stage, self.origin) = if done < stages.len() { (done as u8, now - passed) } else { (0, now) };
    }

    fn stages(&self) -> &'static [(u64, bool, bool, bool)] { if self.five_step { &FIVE } else { &FOUR } }

    fn next_stage(&self) -> u64 { self.origin + self.stages()[self.stage as usize].0 }

    /// 如果沒有人再動它，格計數器下次通知處理器是什麼時候（寧可早一點）。
    pub fn next_irq(&self) -> u64 {
        if self.no_irq { return NEVER; }
        let now = if self.five_step { NEVER } else { self.origin + FOUR[self.stage.max(3) as usize].0 };
        if self.reset_at == NEVER { return now; }
        // 快要重新數起了
        if now <= self.reset_at { return now; }
        if self.next_five { NEVER } else { self.reset_at + FOUR[3].0 }
    }

    /// 通知線從哪個週期開始拉著。
    pub fn irq_at(&self) -> u64 { self.irq_at.min(self.dmc.irq_at) }

    /// 讀過 $4015 之後，線要到這個週期才放掉。
    pub fn irq_clear(&self) -> u64 { self.irq_clear }

    /// 取樣聲道下次要借處理器的時間。
    pub fn next_dma(&self) -> u64 {
        let dmc = &self.dmc;
        let known = dmc.request.min(dmc.abort);
        if known != NEVER { return known; }
        if dmc.buffer.is_none() { return NEVER; }
        let empty = dmc.empty_at();
        if dmc.left > 0 { return dmc.ready_at.max(empty + 1); }
        if dmc.stopped_at != NEVER && dmc.stopped_at + 2 >= empty { empty + 1 } else { NEVER }
    }

    /// 只擋一個週期、不會真的搬的那一種。
    pub fn take_abort(&mut self) -> Option<u64> {
        let at = std::mem::replace(&mut self.dmc.abort, NEVER);
        (at != NEVER).then_some(at)
    }

    pub fn dmc_address(&self) -> u16 { self.dmc.address }

    /// 算到 `cycle` 之前為止。
    pub fn run_to(&mut self, cycle: u64) {
        while self.at < cycle {
            let stage = self.next_stage();
            let end = cycle.min(stage).min(self.reset_at).min(self.irq_clear).max(self.at);
            for (index, pulse) in self.pulse.iter_mut().enumerate() { pulse.run(index == 1, end, &mut self.sound); }
            self.triangle.run(end, &mut self.sound);
            self.noise.run(end, &mut self.sound);
            self.dmc.run(end, &mut self.sound);
            self.at = end;
            if end == cycle { return; }
            if end == self.irq_clear {
                self.irq_clear = NEVER;
                self.flag = false;
                self.irq_at = NEVER;
            }
            if end == stage && stage < self.reset_at {
                let (length, quarter, half, irq) = self.stages()[self.stage as usize];
                if irq {
                    // 連續三個週期都會設定，剛讀過也沒用。關掉通知時旗標還是會亮兩個週期
                    self.irq_clear = NEVER;
                    self.flag = !self.no_irq || self.stage != 5;
                    if !self.no_irq && self.irq_at == NEVER { self.irq_at = end + 1; }
                }
                self.clock_units(quarter, half, end);
                self.stage += 1;
                if self.stage as usize == self.stages().len() {
                    self.stage = 0;
                    self.origin += length;
                }
            } else if end == self.reset_at {
                self.reset_at = NEVER;
                self.five_step = self.next_five;
                self.origin = end;
                self.stage = 0;
                // 五步模式一寫進去就先走一次，除非剛剛才走過
                if self.five_step { self.clock_units(true, self.half_at != end, end); }
            }
        }
    }

    fn clock_units(&mut self, quarter: bool, half: bool, cycle: u64) {
        if quarter {
            for pulse in &mut self.pulse { pulse.envelope.clock(); }
            self.noise.envelope.clock();
            self.triangle.clock_linear();
        }
        if half {
            self.half_at = cycle;
            for (index, pulse) in self.pulse.iter_mut().enumerate() {
                pulse.length.clock();
                pulse.clock_sweep(index == 1);
            }
            self.triangle.length.clock();
            self.noise.length.clock();
        }
        if quarter || half { self.refresh(cycle); }
    }

    fn refresh(&mut self, cycle: u64) {
        for (index, pulse) in self.pulse.iter_mut().enumerate() { pulse.update(index == 1, cycle, &mut self.sound); }
        self.noise.update(cycle, &mut self.sound);
    }

    /// 處理器在 `cycle` 這個週期寫入 $4000-$4017。
    pub fn write(&mut self, register: u16, value: u8, cycle: u64) {
        if register == 0x4010 {
            // 計時器剛好在這個週期重新數的話，用的是新的長度
            self.run_to(cycle);
            self.dmc.period = DMC_PERIODS[value as usize & 15];
        }
        self.run_to(cycle + 1);
        let clocked = self.half_at == cycle;
        match register {
            0x4000..=0x4007 => {
                let pulse = &mut self.pulse[(register >> 2 & 1) as usize];
                match register & 3 {
                    0 => {
                        pulse.duty = value >> 6;
                        pulse.envelope.control = value & 0x3F;
                        pulse.length.halt = value & 0x20 != 0;
                    }
                    1 => { pulse.sweep = value; pulse.sweep_reload = true; }
                    2 => pulse.period = pulse.period & 0x0700 | value as u16,
                    _ => {
                        pulse.period = pulse.period & 0x00FF | (value as u16 & 7) << 8;
                        pulse.phase = 0;
                        pulse.envelope.start = true;
                        pulse.length.load(value, clocked);
                    }
                }
            }
            0x4008 => {
                self.triangle.control = value;
                self.triangle.length.halt = value & 0x80 != 0;
            }
            0x400A => self.triangle.period = self.triangle.period & 0x0700 | value as u16,
            0x400B => {
                self.triangle.period = self.triangle.period & 0x00FF | (value as u16 & 7) << 8;
                self.triangle.linear_reload = true;
                self.triangle.length.load(value, clocked);
            }
            0x400C => {
                self.noise.envelope.control = value & 0x3F;
                self.noise.length.halt = value & 0x20 != 0;
            }
            0x400E => {
                self.noise.short = value & 0x80 != 0;
                self.noise.period = NOISE_PERIODS[value as usize & 15];
            }
            0x400F => {
                self.noise.envelope.start = true;
                self.noise.length.load(value, clocked);
            }
            0x4010 => {
                self.dmc.control = value;
                if value & 0x80 == 0 { self.dmc.irq_at = NEVER; }
            }
            0x4011 => {
                let level = value & 0x7F;
                self.sound.change_other(cycle + 1, (level as i32 - self.dmc.level as i32) * sound::SAMPLE);
                self.dmc.level = level;
            }
            0x4012 => self.dmc.start = value,
            0x4013 => self.dmc.size = value,
            0x4015 => self.enable(value, cycle),
            0x4017 => {
                self.next_five = value & 0x80 != 0;
                self.no_irq = value & 0x40 != 0;
                if self.no_irq {
                    self.flag = false;
                    self.irq_at = NEVER;
                }
                // 從第幾個週期重新數起，看寫的時候是 APU 週期的前半還是後半
                self.reset_at = cycle + if cycle & 1 == 0 { 3 } else { 2 };
            }
            _ => {}
        }
        self.refresh(cycle + 1);
    }

    fn enable(&mut self, value: u8, cycle: u64) {
        self.pulse[0].length.enable(value & 1 != 0);
        self.pulse[1].length.enable(value & 2 != 0);
        self.triangle.length.enable(value & 4 != 0);
        self.noise.length.enable(value & 8 != 0);
        self.dmc.irq_at = NEVER;
        if value & 0x10 == 0 {
            if self.dmc.left > 0 { self.dmc.stopped_at = cycle; }
            self.dmc.left = 0;
        } else if self.dmc.left == 0 {
            self.dmc.restart();
            self.dmc.ready_at = cycle + if cycle & 1 == 0 { 4 } else { 3 };
            if self.dmc.buffer.is_none() && self.dmc.request == NEVER { self.dmc.request = self.dmc.ready_at; }
        }
    }

    /// 處理器在 `cycle` 這個週期讀 $4015（第 5 位元沒有接，由外面補）。
    pub fn read_status(&mut self, cycle: u64) -> u8 {
        // 讀到的是上一個週期結束時的樣子
        self.run_to(cycle);
        let value = (self.pulse[0].length.count > 0) as u8
            | ((self.pulse[1].length.count > 0) as u8) << 1
            | ((self.triangle.length.count > 0) as u8) << 2
            | ((self.noise.length.count > 0) as u8) << 3
            | ((self.dmc.left > 0) as u8) << 4
            | (self.flag as u8) << 6
            | ((self.dmc.irq_at != NEVER) as u8) << 7;
        // 要等到下一個可以讀的週期開始才真的清掉
        if self.flag { self.irq_clear = cycle | 1; }
        value
    }

    /// 搬來的位元組到了（在 `cycle` 這個週期讀到）。
    pub fn dmc_byte(&mut self, value: u8, cycle: u64) {
        self.run_to(cycle);
        let dmc = &mut self.dmc;
        dmc.request = NEVER;
        dmc.buffer = Some(value);
        // 多搬的那一次：位址和長度都不動
        if dmc.left == 0 { return; }
        let from = dmc.address;
        dmc.address = if from == 0xFFFF { 0x8000 } else { from + 1 };
        dmc.left -= 1;
        if dmc.left > 0 { return; }
        if dmc.control & 0x40 != 0 { return dmc.restart(); }
        dmc.stopped_at = cycle;
        dmc.last_address = from;
        if dmc.control & 0x80 != 0 { dmc.irq_at = cycle + 1; }
    }

    pub fn finish_frame(&mut self, cycle: u64) {
        self.run_to(cycle);
        self.sound.finish(cycle);
    }
}
