// ============================================================
// Game Boy 聲音：兩個方波、波形、雜訊
// ============================================================
// 平常不動，等到有人讀寫聲音暫存器或一格結束才一口氣補到那個時間。
// 每次補到的都是 CPU 的 M-cycle 邊界，所以除了波形聲道（一個 M-cycle 走兩拍）以外，都用 M-cycle 數。
// 長度、包絡、掃頻的節拍來自 DIV 第 12 位元：變 0 是主節拍，變 1 是包絡的準備節拍。
// ============================================================

use super::mixer::Mixer;

const NR10: usize = 0x10;
const NR12: usize = 0x12;
const NR30: usize = 0x1A;
const NR42: usize = 0x21;
const NR43: usize = 0x22;
const NR44: usize = 0x23;
const NR50: usize = 0x24;
const NR51: usize = 0x25;

/// 每種音色 8 步，第 0 位元是第 0 步
const DUTY: [u8; 4] = [0b1000_0000, 0b1000_0001, 0b1110_0001, 0b0111_1110];
/// 讀回來時固定是 1 的位元（$FF10–$FF2F）
const READ_MASK: [u8; 32] = [
    0x80, 0x3F, 0x00, 0xFF, 0xBF, 0xFF, 0x3F, 0x00, 0xFF, 0xBF, 0x7F, 0xFF, 0x9F, 0xFF, 0xBF, 0xFF, //
    0xFF, 0x00, 0x00, 0xBF, 0x00, 0x00, 0x70, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
];

/// 包絡。音量到頂（底）之後要等下一次觸發才會再動。
#[derive(Clone, Copy, Default)]
pub(super) struct Envelope {
    pub volume: u8,
    pub timer: u8,
    pub clock: bool,
    pub ending: bool,
    pub locked: bool,
}

impl Envelope {
    fn trigger(&mut self, nrx2: u8) {
        self.clock = false;
        self.locked = false;
        self.volume = nrx2 >> 4;
        self.timer = nrx2 & 7;
    }

    fn set_clock(&mut self, high: bool, up: bool) {
        if self.clock == high {
            return;
        }
        self.clock = high;
        if high {
            self.ending = self.volume == if up { 15 } else { 0 };
        } else {
            self.locked |= self.ending;
        }
    }

    /// 準備節拍：數完了就把時脈拉高，下一個主節拍才真的改音量
    fn arm(&mut self, nrx2: u8) {
        if self.timer == 0 {
            self.timer = nrx2 & 7;
            self.set_clock(self.timer != 0, nrx2 & 8 != 0);
        }
    }

    /// 主節拍，回傳音量有沒有變
    fn tick(&mut self, nrx2: u8) -> bool {
        if !self.clock {
            return false;
        }
        self.set_clock(false, false);
        if self.locked || nrx2 & 7 == 0 {
            return false;
        }
        self.volume = if nrx2 & 8 != 0 { self.volume + 1 } else { self.volume.wrapping_sub(1) } & 15;
        true
    }

    /// 播放中改寫 NRx2 會直接動到音量（俗稱 zombie mode）；黑白機寫入時先當成 $FF 再變成新值
    fn rewrite(&mut self, old: u8, new: u8) {
        self.rewrite_step(old, 0xFF);
        self.rewrite_step(0xFF, new);
    }

    fn rewrite_step(&mut self, old: u8, new: u8) {
        if self.clock {
            self.timer = new & 7;
        }
        let mut tick = !self.locked && (new & 7 != 0 && old & 7 == 0 || new & 15 == 8 && old & 15 == 8);
        if (new ^ old) & 8 != 0 {
            if new & 8 == 0 {
                self.volume = 16 - self.volume;
            } else {
                self.volume = if old & 7 == 0 && !self.locked { 15 - self.volume } else { 14u8.wrapping_sub(self.volume) };
                tick = false;
            }
        }
        if tick {
            self.volume = if new & 8 != 0 { self.volume.wrapping_add(1) } else { self.volume.wrapping_sub(1) };
        } else if new & 7 == 0 {
            self.set_clock(false, false);
        }
        self.volume &= 15;
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Pulse {
    pub active: bool,
    /// 頻率計數器有沒有在走：長度到了只是不出聲，計數器會走到 DAC 關掉為止
    pub clocked: bool,
    pub frequency: u16,
    /// 還有幾個 M-cycle 走下一步
    pub timer: u16,
    pub phase: u8,
    /// 目前這一步是高是低。改音色要等下一步才生效。
    pub high: bool,
    /// 剛觸發，第一步還沒走完之前不出聲
    pub silent: bool,
    pub stepped: bool,
    /// 剛好在這個 M-cycle 重新載入，這時改頻率會立刻生效
    pub reloaded: bool,
    pub length: u16,
    pub length_on: bool,
    pub envelope: Envelope,
}

impl Pulse {
    fn period(&self) -> u16 {
        2048 - self.frequency
    }
    fn level(&self) -> u8 {
        if self.high { self.envelope.volume } else { 0 }
    }
    /// 21.8 kHz 以上，人耳聽不見
    fn inaudible(&self) -> bool {
        self.active && !self.silent && self.frequency >= 2042
    }
}

/// 聲道 1 的掃頻。新頻率算好後，過一小段時間還會多算一次來檢查有沒有超出範圍。
#[derive(Clone, Copy, Default)]
pub(super) struct Sweep {
    pub timer: u8,
    pub check: u8,
    pub check_delay: u8,
    pub addend: u16,
    pub shadow: u16,
    pub checked: u16,
    pub unshifted: bool,
    pub instant: bool,
    /// 剛觸發的那個 M-cycle，頻率還不能抄過來
    pub hold: bool,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Wave {
    pub active: bool,
    /// DAC 開著之後觸發過；長度到了計數器也還在走
    pub started: bool,
    pub frequency: u16,
    /// 還有幾拍（一個 M-cycle 兩拍）
    pub timer: u16,
    pub index: u8,
    /// 正在播的那個位元組；重新觸發時舊的會先播完
    pub byte: u8,
    /// 剛好在這一拍讀波形 RAM，只有這時 CPU 才碰得到
    pub fetched: bool,
    pub late_read: u8,
    pub length: u16,
    pub length_on: bool,
}

impl Wave {
    /// 和方波一樣，21.8 kHz 以上
    fn inaudible(&self) -> bool {
        self.active && self.frequency >= 2045
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Noise {
    pub active: bool,
    pub clocked: bool,
    pub background: bool,
    pub dac_was_off: bool,
    /// 還有幾個 M-cycle 讓計數器加 1
    pub timer: u8,
    pub counter: u16,
    pub lfsr: u16,
    pub feedback: bool,
    pub narrow: bool,
    pub stepped: bool,
    pub reloaded: bool,
    /// 開機後過了奇數個 M-cycle；奇數時觸發要再等 3 個
    pub odd: bool,
    pub delayed: u8,
    pub length: u16,
    pub length_on: bool,
    pub envelope: Envelope,
}

impl Noise {
    fn level(&self) -> u8 {
        if self.lfsr & 1 != 0 { self.envelope.volume } else { 0 }
    }

    /// 移一位。DMG 的回授值是在計數器變低時就先抓好的。
    fn shift(&mut self, bit: bool) {
        let top = if self.narrow { 0x4040 } else { 0x4000 };
        self.lfsr = self.lfsr >> 1 & !top | if bit { top } else { 0 };
    }

    fn tap(&self) -> bool {
        (self.lfsr ^ self.lfsr >> 1) & 1 == 0
    }
}

fn noise_period(nr43: u8) -> u8 {
    (2 * (nr43 & 7)).max(1)
}

#[derive(Clone)]
pub struct Apu {
    pub(super) on: bool,
    /// 寫進去的值，用低 6 位位址當索引；$30–$3F 是波形 RAM
    pub(super) regs: [u8; 0x40],
    /// 算到哪個時間
    pub(super) synced: u64,
    /// 主節拍數到第幾個（除以 8 的餘數）
    pub(super) sequence: u8,
    /// 開機時 DIV 那一位元是 1，第一個主節拍不算
    pub(super) skip: u8,
    pub(super) pulse: [Pulse; 2],
    pub(super) sweep: Sweep,
    pub(super) wave: Wave,
    pub(super) noise: Noise,
    /// 四個聲道現在的數位輸出（0–15）
    pub(super) out: [u8; 4],
    pub(super) mixer: Mixer,
}

impl Apu {
    /// 開機程式跑完後的樣子：叮咚聲的聲道 1 還開著，音量已經降到 0
    pub fn new(now: u64) -> Self {
        let mut a = Apu {
            on: true,
            regs: [0; 0x40],
            synced: now,
            sequence: 1,
            skip: 0,
            pulse: [Pulse::default(); 2],
            sweep: Sweep::default(),
            wave: Wave::default(),
            // 開機程式在第 57358 個 M-cycle 打開聲音，第 5860081 個走到 $0100，隔了奇數個
            noise: Noise { odd: true, ..Noise::default() },
            out: [0; 4],
            mixer: Mixer::new(now),
        };
        for (r, v) in [(0x11, 0x80), (0x12, 0xF3), (0x13, 0xC1), (0x14, 0x87), (0x24, 0x77), (0x25, 0xF3)] {
            a.regs[r] = v;
        }
        a.pulse[0] = Pulse {
            active: true,
            clocked: true,
            frequency: 0x7C1,
            timer: 6,
            phase: 2,
            length: 0x40,
            envelope: Envelope { locked: true, ..Envelope::default() },
            stepped: true,
            ..Pulse::default()
        };
        a.sweep.timer = 7;
        a.refresh(now);
        a
    }

    // ===== 類比端 =====

    pub(super) fn dac(&self, ch: usize) -> bool {
        match ch {
            2 => self.regs[NR30] & 0x80 != 0,
            3 => self.regs[NR42] & 0xF8 != 0,
            _ => self.regs[NR12 + ch * 5] & 0xF8 != 0,
        }
    }

    /// DAC 把 0–15 變成 +15–-15；DAC 關著是 0（和「開著但輸出 0」不同）
    pub(super) fn analog(&self, ch: usize) -> i32 {
        if !self.dac(ch) {
            return 0;
        }
        let (volume, pan) = (self.regs[NR50] as i32, self.regs[NR51]);
        let mut gain = 0;
        if pan >> ch & 1 != 0 {
            gain += (volume & 7) + 1;
        }
        if pan >> (ch + 4) & 1 != 0 {
            gain += (volume >> 4 & 7) + 1;
        }
        match self.average(ch) {
            Some((sum, steps)) => (15 * steps - 2 * sum) * gain / steps,
            None => (15 - 2 * self.out[ch] as i32) * gain,
        }
    }

    /// 聽不見的音（遊戲常把頻率設到最高當成靜音）喇叭只剩平均值。回傳一輪加起來是多少、一輪幾步。
    /// 照樣一階一階疊的話，時間的捨入誤差會湊成聽得見的哨音，也特別慢。
    fn average(&self, ch: usize) -> Option<(i32, i32)> {
        match ch {
            0 | 1 if self.pulse[ch].inaudible() => {
                let duty = DUTY[(self.regs[0x11 + ch * 5] >> 6) as usize];
                Some((self.pulse[ch].envelope.volume as i32 * duty.count_ones() as i32, 8))
            }
            2 if self.wave.inaudible() => {
                let shift = self.wave_shift();
                Some((self.regs[0x30..].iter().map(|b| ((b >> 4 >> shift) + ((b & 15) >> shift)) as i32).sum(), 32))
            }
            _ => None,
        }
    }

    #[inline]
    fn output(&mut self, ch: usize, v: u8, t: u64) {
        // DAC 關著的時候，最後那個值會留著
        if self.out[ch] != v && self.dac(ch) {
            self.out[ch] = v;
            self.mixer.set(ch, self.analog(ch), t);
        }
    }

    /// 平均值和 out 變了沒有無關：音量、音色、頻率、波形可能改過之後都要重算
    fn show_averages(&mut self, t: u64) {
        self.mixer.reserve(t, t);
        for ch in 0..3 {
            self.mixer.set(ch, self.analog(ch), t);
        }
    }

    /// DAC 或 NR50／NR51 變了，四個聲道的電位都重算
    fn refresh(&mut self, t: u64) {
        if !(0..4).any(|ch| self.dac(ch)) {
            return self.mixer.disconnect(t);
        }
        self.mixer.reserve(t, t);
        for ch in 0..4 {
            self.mixer.set(ch, self.analog(ch), t);
        }
        self.mixer.connect(t);
    }

    // ===== 時間 =====

    /// 補到 now。div_base 是 DIV 計數器歸零的時間。
    pub fn run(&mut self, now: u64, div_base: u64) {
        if !self.on {
            self.synced = now;
            return;
        }
        while self.synced < now {
            // 節拍發生在「讓 DIV 第 12 位翻面」的那個 M-cycle 開頭
            let edge = (((self.synced - div_base) >> 12) + 1) << 12;
            let at = div_base + edge - 4;
            if at >= now {
                self.advance(((now - self.synced) / 4) as u32);
                break;
            }
            self.advance(((at - self.synced) / 4) as u32);
            if edge & 0x1000 == 0 { self.clock(false) } else { self.arm_envelopes() }
            self.advance(1);
        }
    }

    fn advance(&mut self, cycles: u32) {
        if cycles == 0 {
            return;
        }
        let start = self.synced;
        self.mixer.reserve(start, start + cycles as u64 * 4);
        let mut left = cycles;
        while left > 0 {
            // 掃頻檢查可能在中間把聲道 1 關掉，所以在那裡切開
            let n = self.sweep_due().unwrap_or(left).min(left);
            self.run_pulse(0, n);
            self.synced += n as u64 * 4;
            self.run_sweep(n);
            left -= n;
        }
        let end = self.synced;
        self.synced = start;
        self.run_pulse(1, cycles);
        self.run_wave(cycles * 2);
        let mut left = cycles;
        if self.noise.delayed > 0 {
            if self.noise.delayed as u32 <= cycles {
                let n = self.noise.delayed as u32;
                self.noise.delayed = 0;
                self.run_noise(n);
                self.synced += n as u64 * 4;
                left -= n;
                self.write_nr44(self.regs[NR44] | 0x80);
            } else {
                self.noise.delayed -= cycles as u8;
            }
        }
        if left > 0 {
            self.run_noise(left);
        }
        self.synced = end;
    }

    fn run_pulse(&mut self, ch: usize, cycles: u32) {
        let start = self.synced;
        let p = &mut self.pulse[ch];
        if !p.clocked {
            return;
        }
        let mut left = cycles;
        let duty = DUTY[(self.regs[0x11 + ch * 5] >> 6) as usize];
        if left >= p.timer as u32 {
            let period = p.period() as u32;
            left -= p.timer as u32;
            p.timer = period as u16;
            p.stepped = true;
            p.silent = false;
            if !p.active || p.envelope.volume == 0 || p.inaudible() {
                // 聽不到，直接跳到最後一步
                let first = start + (cycles - left) as u64 * 4;
                let steps = 1 + left / period;
                left %= period;
                p.phase = (p.phase as u32 + steps) as u8 & 7;
                p.high = duty >> p.phase & 1 != 0;
                if p.active {
                    let level = p.level();
                    self.output(ch, level, first);
                    self.mixer.set(ch, self.analog(ch), first);
                }
            } else {
                loop {
                    let p = &mut self.pulse[ch];
                    p.phase = (p.phase + 1) & 7;
                    p.high = duty >> p.phase & 1 != 0;
                    let level = p.level();
                    self.output(ch, level, start + (cycles - left) as u64 * 4);
                    if left < period {
                        break;
                    }
                    left -= period;
                }
            }
        }
        let p = &mut self.pulse[ch];
        p.reloaded = left == 0;
        p.timer -= left as u16;
    }

    fn run_wave(&mut self, ticks: u32) {
        let start = self.synced;
        let period = 2048 - self.wave.frequency as u32;
        let shift = self.wave_shift();
        if self.wave.late_read > 0 {
            if self.wave.late_read as u32 <= ticks {
                self.wave.late_read = 0;
                if self.wave.active {
                    // 剛重新觸發，位址線上還是 NR34 的位址
                    self.wave.byte = self.regs[0x3E];
                    self.output(2, self.wave_level(shift), start);
                } else {
                    self.wave.byte = 0xFF;
                }
            } else {
                self.wave.late_read -= ticks as u8;
            }
        }
        self.wave.fetched = false;
        let mut left = ticks;
        if self.wave.active {
            while left > self.wave.timer as u32 {
                left -= self.wave.timer as u32 + 1;
                let t = start + (ticks - left) as u64 * 2;
                // 聽不見就直接跳到最後一步
                let skipped = if self.wave.inaudible() { left / period } else { 0 };
                left -= skipped * period;
                self.wave.timer = period as u16 - 1;
                self.wave.index = (self.wave.index as u32 + skipped + 1) as u8 & 31;
                self.wave.byte = self.regs[0x30 + (self.wave.index >> 1) as usize];
                self.output(2, self.wave_level(shift), t);
                self.wave.fetched = true;
            }
            if left > 0 {
                self.wave.fetched = false;
            }
            self.wave.timer -= left as u16;
        } else if self.wave.started && self.dac(2) {
            // 不出聲也還在數；匯流排沒人推，讀到的都是 $FF
            if left > self.wave.timer as u32 {
                left -= self.wave.timer as u32 + 1;
                let steps_left = left % period;
                if left >= period || steps_left > 0 {
                    self.wave.byte = 0xFF;
                }
                if steps_left == 0 {
                    self.wave.late_read = 1;
                }
                left = steps_left;
                self.wave.timer = period as u16 - 1;
            }
            self.wave.timer -= left as u16;
            if self.wave.timer == 0 {
                self.wave.late_read = 2;
            }
        }
    }

    fn wave_shift(&self) -> u8 {
        [4, 0, 1, 2][(self.regs[0x1C] >> 5 & 3) as usize]
    }

    fn wave_level(&self, shift: u8) -> u8 {
        (if self.wave.index & 1 != 0 { self.wave.byte & 15 } else { self.wave.byte >> 4 }) >> shift
    }

    fn run_noise(&mut self, cycles: u32) {
        let start = self.synced;
        let n = &mut self.noise;
        n.odd ^= cycles & 1 != 0;
        if !n.clocked && !n.background {
            return;
        }
        let nr43 = self.regs[NR43];
        let period = noise_period(nr43) as u32;
        if n.timer == 0 {
            n.timer = period as u8;
        }
        if cycles < n.timer as u32 {
            n.timer -= cycles as u8;
            n.reloaded = false;
            return;
        }
        let first = n.timer as u32;
        let steps = 1 + (cycles - first) / period;
        let rest = (cycles - first) % period;
        n.timer = (period - rest) as u8;
        n.reloaded = rest == 0;
        n.stepped = true;
        let bit = (nr43 >> 4) as u32;
        if n.active && bit < 14 {
            let mut done = 0;
            loop {
                // 直接跳到選到的那一位元下次翻面
                let n = &mut self.noise;
                let next = (1u32 << bit) - (n.counter as u32 & ((1 << bit) - 1));
                if done + next > steps {
                    n.counter = (n.counter + (steps - done) as u16) & 0x3FFF;
                    break;
                }
                done += next;
                n.counter = (n.counter + next as u16) & 0x3FFF;
                if n.counter >> bit & 1 != 0 {
                    let feedback = n.feedback;
                    n.shift(feedback);
                    let level = n.level();
                    self.output(3, level, start + (first + (done - 1) * period) as u64 * 4);
                } else {
                    n.feedback = n.tap();
                }
            }
        } else {
            n.counter = (n.counter as u32 + steps) as u16 & 0x3FFF;
        }
    }

    // ===== 節拍 =====

    /// DIV 第 12 位變 0：長度、掃頻、包絡
    pub fn clock(&mut self, by_div_write: bool) {
        if !self.on {
            return;
        }
        match self.skip {
            2 => {
                self.skip = 1;
                return;
            }
            1 => self.skip = 0,
            _ => self.sequence = (self.sequence + 1) & 7,
        }
        let t = self.synced;
        if self.sequence == 7 {
            let [first, second] = &mut self.pulse;
            for e in [&mut first.envelope, &mut second.envelope, &mut self.noise.envelope] {
                if !e.clock {
                    e.timer = e.timer.wrapping_sub(1) & 7;
                }
            }
        }
        for ch in 0..2 {
            let nrx2 = self.regs[NR12 + ch * 5];
            if self.pulse[ch].envelope.tick(nrx2) {
                self.show_pulse(ch);
            }
        }
        if self.noise.envelope.tick(self.regs[NR42]) && self.noise.active {
            self.output(3, self.noise.level(), t);
        }
        if self.sequence & 1 != 0 {
            for ch in 0..4 {
                let (length, on) = self.length(ch);
                if on && *length > 0 {
                    *length -= 1;
                    if *length == 0 {
                        self.stop(ch);
                    }
                }
            }
        }
        if self.sequence & 3 == 3 {
            self.sweep.timer = (self.sweep.timer + 1) & 7;
            self.sweep_frequency(by_div_write);
        }
        self.show_averages(t);
    }

    /// DIV 第 12 位變 1
    fn arm_envelopes(&mut self) {
        for ch in 0..2 {
            if self.pulse[ch].active {
                self.pulse[ch].envelope.arm(self.regs[NR12 + ch * 5]);
            }
        }
        if self.noise.active {
            self.noise.envelope.arm(self.regs[NR42]);
        }
    }

    fn length(&mut self, ch: usize) -> (&mut u16, bool) {
        match ch {
            2 => (&mut self.wave.length, self.wave.length_on),
            3 => (&mut self.noise.length, self.noise.length_on),
            _ => (&mut self.pulse[ch].length, self.pulse[ch].length_on),
        }
    }

    fn stop(&mut self, ch: usize) {
        match ch {
            2 => self.wave.active = false,
            3 => self.noise.active = false,
            _ => self.pulse[ch].active = false,
        }
        self.output(ch, 0, self.synced);
        self.mixer.set(ch, self.analog(ch), self.synced);
    }

    fn show_pulse(&mut self, ch: usize) {
        let p = &self.pulse[ch];
        if p.active && !p.silent {
            self.output(ch, p.level(), self.synced);
        }
    }

    // ===== 掃頻 =====

    /// 幾個 M-cycle 後要做檢查
    fn sweep_due(&self) -> Option<u32> {
        let s = &self.sweep;
        if s.check > 0 {
            // 位移量是 0 的時候停住不數
            (self.regs[NR10] & 7 != 0 || s.unshifted).then_some((s.check_delay + s.check) as u32)
        } else {
            (s.instant && s.check_delay > 0).then_some(s.check_delay as u32)
        }
    }

    fn run_sweep(&mut self, cycles: u32) {
        let due = self.sweep_due() == Some(cycles);
        let s = &mut self.sweep;
        s.hold = false;
        let wait = cycles.min(s.check_delay as u32);
        s.check_delay -= wait as u8;
        if s.check_delay == 0 {
            s.instant = false;
            if self.regs[NR10] & 7 != 0 || s.unshifted {
                s.check -= (cycles - wait).min(s.check as u32) as u8;
            }
        }
        if due {
            self.check_sweep();
        }
    }

    /// 照掃頻的公式再算一次，超出範圍就關掉聲道
    fn check_sweep(&mut self) {
        let down = self.regs[NR10] & 8 != 0;
        let s = &mut self.sweep;
        if !s.hold {
            s.shadow = self.pulse[0].frequency;
        }
        if down {
            s.addend ^= 0x7FF;
        }
        s.checked = s.addend;
        if !down && s.shadow + s.addend > 0x7FF {
            self.stop(0);
        }
    }

    fn sweep_frequency(&mut self, by_div_write: bool) {
        let nr10 = self.regs[NR10];
        if nr10 & 0x70 == 0 || self.sweep.timer != 7 {
            return;
        }
        let s = &mut self.sweep;
        let p = &mut self.pulse[0];
        if nr10 & 7 != 0 {
            p.frequency = (s.addend + s.shadow + (nr10 >> 3 & 1) as u16) & 0x7FF;
        }
        if !s.hold {
            s.addend = p.frequency >> (nr10 & 7);
        }
        s.check = nr10 & 7;
        s.check_delay = if by_div_write { 1 } else { 2 };
        s.unshifted = nr10 & 7 == 0;
        s.instant |= s.check == 0;
        s.timer = 7 - (nr10 >> 4 & 7);
    }

    // ===== 暫存器 =====

    /// 都要先 run 到存取的時間
    pub fn read(&self, a: u16) -> u8 {
        let r = (a & 0x3F) as usize;
        match r {
            0x26 => {
                let active = [self.pulse[0].active, self.pulse[1].active, self.wave.active, self.noise.active];
                0x70 | (self.on as u8) << 7 | active.iter().enumerate().fold(0, |v, (i, &on)| v | (on as u8) << i)
            }
            0x30.. => {
                if !self.wave.active {
                    self.regs[r]
                } else if self.wave.fetched {
                    self.regs[0x30 + (self.wave.index >> 1) as usize]
                } else {
                    0xFF
                }
            }
            _ => self.regs[r] | READ_MASK[r - 0x10],
        }
    }

    /// pc：下一個指令的位址，只影響關 DAC 那一刻殘留的波形
    pub fn write(&mut self, a: u16, v: u8, pc: u16, counter: u16) {
        self.write_register(a, v, pc, counter);
        self.show_averages(self.synced);
    }

    fn write_register(&mut self, a: u16, v: u8, pc: u16, counter: u16) {
        let r = (a & 0x3F) as usize;
        let t = self.synced;
        if r >= 0x30 {
            if !self.wave.active {
                self.regs[r] = v;
            } else if self.wave.fetched {
                self.regs[0x30 + (self.wave.index >> 1) as usize] = v;
            }
            return;
        }
        if r == 0x26 {
            return self.power(v & 0x80 != 0, counter);
        }
        // 關機時只有長度寫得進去（黑白機才有）
        let mut v = v;
        if !self.on {
            if !matches!(r, 0x11 | 0x16 | 0x1B | 0x20) {
                return;
            }
            v &= if r == 0x1B { 0xFF } else { 0x3F };
        }
        let old = self.regs[r];
        let ch = (r - 0x10) / 5;
        match r {
            0x10 => return self.write_nr10(v),
            0x11 | 0x16 => self.pulse[ch].length = 64 - (v & 0x3F) as u16,
            0x12 | 0x17 => {
                if v & 0xF8 == 0 {
                    self.pulse[ch].clocked = false;
                    self.pulse[ch].active = false;
                } else if self.pulse[ch].active {
                    self.pulse[ch].envelope.rewrite(old, v);
                    self.show_pulse(ch);
                }
                self.regs[r] = v;
                self.refresh(t);
            }
            0x13 | 0x18 => {
                let p = &mut self.pulse[ch];
                p.frequency = p.frequency & 0x700 | v as u16;
                if p.reloaded {
                    p.timer = p.period();
                }
            }
            0x14 | 0x19 => {
                self.write_pulse_control(ch, old, v);
                if v & 0x80 != 0 {
                    self.skip_step_now(ch, counter);
                }
            }
            0x1A => {
                if v & 0x80 == 0 {
                    self.wave.started = false;
                    if self.wave.active {
                        if self.wave.timer == 0 {
                            self.wave.byte = self.regs[0x30 + (pc & 15) as usize];
                        } else if self.wave.fetched {
                            self.wave.byte = self.regs[0x3A];
                        }
                    } else if self.wave.late_read > 0 {
                        // 正要讀的時候關掉：位址線上是 NR30 的位址
                        self.wave.byte = self.regs[0x3A];
                        self.wave.late_read = 0;
                    }
                    self.wave.active = false;
                }
                self.regs[r] = v;
                self.refresh(t);
            }
            0x1B => self.wave.length = 256 - v as u16,
            0x1C => {
                self.regs[r] = v;
                if self.wave.active {
                    self.output(2, self.wave_level(self.wave_shift()), t);
                }
            }
            0x1D => {
                self.wave.frequency = self.wave.frequency & 0x700 | v as u16;
                if self.wave.late_read == 1 {
                    self.wave.timer = 2047 - self.wave.frequency;
                }
            }
            0x1E => self.write_wave_control(v),
            0x20 => self.noise.length = 64 - (v & 0x3F) as u16,
            NR42 => {
                if v & 0xF8 == 0 {
                    if self.noise.active && self.regs[NR43] & 7 != 0 && self.noise.timer <= 1 {
                        self.noise.counter = (self.noise.counter + 1) & 0x3FFF;
                    }
                    self.noise.background = false;
                    self.noise.clocked = false;
                    self.noise.active = false;
                } else if self.noise.active {
                    self.noise.envelope.rewrite(old, v);
                    self.output(3, self.noise.level(), t);
                }
                self.regs[r] = v;
                self.refresh(t);
            }
            NR43 => return self.write_nr43(v),
            NR44 => {
                self.write_nr44(v);
                if v & 0x80 != 0 && self.noise.delayed == 0 {
                    self.skip_step_now(3, counter);
                }
            }
            NR50 | NR51 => {
                self.regs[r] = v;
                self.refresh(t);
            }
            _ => {}
        }
        self.regs[r] = v;
    }

    fn power(&mut self, on: bool, counter: u16) {
        if on == self.on {
            return;
        }
        self.on = on;
        let lengths = [self.pulse[0].length, self.pulse[1].length, self.wave.length, self.noise.length];
        self.pulse = [Pulse::default(); 2];
        self.sweep = Sweep::default();
        self.wave = Wave::default();
        self.noise = Noise::default();
        self.sequence = 0;
        self.skip = 0;
        // 黑白機的長度計數器不受電源影響
        self.pulse[0].length = lengths[0];
        self.pulse[1].length = lengths[1];
        self.wave.length = lengths[2];
        self.noise.length = lengths[3];
        if on {
            // 這個 M-cycle 結束時 DIV 那一位元是 1，第一次變 0 就不算節拍
            if counter.wrapping_add(4) & 0x1000 != 0 {
                self.skip = 2;
                self.sequence = 1;
            }
        } else {
            self.out = [0; 4];
            self.regs[0x10..0x26].fill(0);
            self.refresh(self.synced);
        }
    }

    fn write_nr10(&mut self, v: u8) {
        let s = &mut self.sweep;
        // 位移量是 0 而停住的檢查，被這次寫入推了一下
        if s.check > 0 && s.check_delay <= 1 && self.regs[NR10] & 7 == 0 {
            s.check -= 1;
            if s.check <= 1 {
                s.check = 0;
                self.check_sweep();
            }
        }
        self.regs[NR10] = v;
        // 曾經往下算過，改成往上就可能立刻超出範圍
        if v & 8 == 0 && self.sweep.shadow + self.sweep.checked + 1 > 0x7FF {
            self.stop(0);
        }
        self.sweep_frequency(false);
    }

    /// 寫 NRx4 的長度部分：節拍剛過一半時才打開長度，會先扣一次
    fn enable_length(&mut self, ch: usize, v: u8, full: u16) {
        let odd = self.sequence & 1 != 0;
        let (length, on) = self.length(ch);
        if v & 0x40 != 0 && !on && odd && *length > 0 {
            *length -= 1;
            if *length == 0 {
                if v & 0x80 != 0 {
                    *length = full - 1;
                } else {
                    self.stop(ch);
                }
            }
        }
        let on = v & 0x40 != 0;
        match ch {
            2 => self.wave.length_on = on,
            3 => self.noise.length_on = on,
            _ => self.pulse[ch].length_on = on,
        }
    }

    fn write_pulse_control(&mut self, ch: usize, old: u8, v: u8) {
        let nrx2 = self.regs[NR12 + ch * 5];
        let dac = nrx2 & 0xF8 != 0;
        let p = &mut self.pulse[ch];
        if v & 0x80 == 0 && p.active && old & 7 == 7 && v & 7 != 7 && p.stepped && p.timer == p.period() {
            // 剛走一步就把高位從 7 改小，那一步不算
            p.phase = p.phase.wrapping_sub(1) & 7;
            p.silent = false;
        }
        p.frequency = p.frequency & 0xFF | (v as u16 & 7) << 8;
        if p.reloaded {
            p.timer = p.period();
        }
        if v & 0x80 != 0 {
            let was_active = p.active;
            p.clocked = dac;
            p.stepped = false;
            p.timer = p.period() + if was_active { 1 } else { 2 };
            p.envelope.trigger(nrx2);
            if p.length == 0 {
                p.length = 64;
                p.length_on = false;
            }
            if was_active {
                // 音量立刻變，波形照舊走
                self.show_pulse(ch);
            } else if dac {
                p.active = true;
                p.silent = true;
                self.output(ch, 0, self.synced);
            }
            if ch == 0 {
                self.trigger_sweep(was_active);
            }
        }
        self.enable_length(ch, v, 64);
    }

    /// 觸發和主節拍撞在同一個 M-cycle：包絡和掃頻的計數是在節拍之後才重設，所以這一拍不能算進去
    fn skip_step_now(&mut self, ch: usize, counter: u16) {
        if counter & 0x1FFF != 0x1FFC || self.skip == 2 {
            return;
        }
        let next = if self.skip == 1 { self.sequence } else { (self.sequence + 1) & 7 };
        if next == 7 {
            let e = if ch == 3 { &mut self.noise.envelope } else { &mut self.pulse[ch].envelope };
            e.timer = (e.timer + 1) & 7;
        }
        if ch == 0 && next & 3 == 3 {
            self.sweep.timer = self.sweep.timer.wrapping_sub(1) & 7;
        }
    }

    fn trigger_sweep(&mut self, was_active: bool) {
        let nr10 = self.regs[NR10];
        let s = &mut self.sweep;
        s.instant = false;
        s.shadow = 0;
        s.checked = 0;
        s.addend = 0;
        if nr10 & 7 != 0 {
            s.check = nr10 & 7;
            s.check_delay = if was_active { 2 } else { 3 };
            s.unshifted = false;
            s.addend = self.pulse[0].frequency >> (nr10 & 7);
        }
        s.hold = true;
        s.timer = 7 - (nr10 >> 4 & 7);
    }

    fn write_wave_control(&mut self, v: u8) {
        self.wave.frequency = self.wave.frequency & 0xFF | (v as u16 & 7) << 8;
        if v & 0x80 != 0 {
            self.wave.started = true;
            let reading = self.wave.active && self.wave.timer == 0;
            if reading {
                self.corrupt_wave_ram();
            }
            self.wave.index = 0;
            if reading {
                self.wave.byte = self.regs[0x30];
            }
            if self.dac(2) {
                self.wave.active = true;
                self.output(2, self.wave_level(self.wave_shift()), self.synced);
            }
            self.wave.timer = 2047 - self.wave.frequency + 3;
            if self.wave.length == 0 {
                self.wave.length = 256;
                self.wave.length_on = false;
            }
        }
        self.enable_length(2, v, 256);
    }

    /// 黑白機的毛病：剛好在讀波形 RAM 的那一拍重新觸發，前 4 個位元組會被蓋掉
    fn corrupt_wave_ram(&mut self) {
        let at = 0x30 + (self.wave.index as usize + 1 >> 1 & 15);
        if at < 0x34 {
            self.regs[0x30] = self.regs[at];
            return;
        }
        let block = at & !3;
        let (a, b, c) = (self.regs[0x30], self.regs[block], self.regs[at]);
        self.regs[block] = a & b | a & c | b & c;
        self.regs.copy_within(block..block + 4, 0x30);
    }

    fn write_nr44(&mut self, v: u8) {
        if v & 0x80 != 0 {
            self.noise.envelope.clock = false;
            self.noise.envelope.locked = false;
            if self.noise.odd {
                self.noise.delayed = 3;
            } else {
                self.trigger_noise();
            }
        }
        self.enable_length(3, v, 64);
        self.regs[NR44] = v;
    }

    /// 觸發時計數器要重新對齊，要等多久和它之前的狀態有關（文件沒寫，數字是從 SameBoy 查來的）
    fn trigger_noise(&mut self) {
        let (nr42, nr43) = (self.regs[NR42], self.regs[NR43]);
        let dac = nr42 & 0xF8 != 0;
        let n = &mut self.noise;
        let was_off = std::mem::replace(&mut n.dac_was_off, !dac);
        let background = std::mem::replace(&mut n.background, true);
        n.clocked = dac;
        n.feedback = false;
        n.lfsr = 0;

        let mut divisor = nr43 & 7;
        let mut early = false;
        let mut step = false;
        if n.timer == 1 && n.active {
            if divisor == 0 {
                divisor = 8;
            } else if divisor == 1 {
                early = !n.stepped;
                let bit = 1u32 << (nr43 >> 4);
                let before = n.counter as u32 & bit;
                n.counter = (n.counter + 1) & 0x3FFF;
                step = before == 0 && n.counter as u32 & bit != 0;
            }
        }
        let mut timer = 3 + 2 * divisor as i32;
        if divisor > 1 || divisor == 1 && n.active && nr43 & 0xF0 == 0 {
            timer -= 2;
        }
        if divisor > 1 {
            timer += if dac { 0 } else { 2 };
        } else if background && !n.active {
            timer += if divisor == 1 { -2 } else if was_off { 14 } else { 0 };
        }
        if early {
            timer -= 2;
        }
        n.timer = timer.max(1) as u8;
        if step {
            let bit = n.tap();
            n.shift(bit);
        }
        n.envelope.trigger(nr42);
        n.stepped = false;
        if n.length == 0 {
            n.length = 64;
            n.length_on = false;
        }
        if dac {
            n.active = true;
            self.output(3, 0, self.synced);
        }
    }

    fn write_nr43(&mut self, v: u8) {
        let n = &mut self.noise;
        if n.reloaded {
            n.timer = noise_period(v) + if v & 7 == 0 { 0 } else if n.odd { 2 } else { 1 };
            // 選的位元剛好在計數器進位的那一刻換掉
            let edge = |c: u16| {
                let bit = |s: u8| c as u32 >> s & 1 != 0;
                (bit(self.regs[NR43] >> 4), bit(7), bit(v >> 4))
            };
            if edge(n.counter) == (false, true, true) && edge(n.counter.wrapping_sub(1) & 0x3FFF) == (true, true, false) {
                let bit = n.tap();
                n.shift(bit);
            }
        }
        // 黑白機寫入時先當成 $FF 再變成新值，兩次都可能多移一位
        self.select_noise(0xFF);
        self.select_noise(v);
        if self.noise.active {
            self.output(3, self.noise.level(), self.synced);
        }
    }

    fn select_noise(&mut self, v: u8) {
        let old = std::mem::replace(&mut self.regs[NR43], v);
        let n = &mut self.noise;
        n.narrow = v & 8 != 0;
        if (old ^ v) & 0xF0 == 0 {
            return;
        }
        let mut counter = n.counter;
        if n.reloaded {
            counter |= counter.wrapping_sub(1) & 0x3FFF;
        }
        // 選擇線不是同時變的，中間會短暫選到第三個位元
        let bit = |s: u8| counter as u32 >> s & 1 != 0;
        let (before, middle, after) = (bit(old >> 4), bit((old & 0x7F | v & 0x80) >> 4), bit(v >> 4));
        if before && !middle {
            n.feedback = n.tap();
        }
        if !before && after {
            let narrow = std::mem::replace(&mut n.narrow, true);
            let feedback = n.feedback;
            n.shift(feedback);
            n.narrow = narrow;
            if v & 0xF0 <= 0x20 && middle && counter & 8 == 0 {
                let bit = n.tap();
                n.shift(bit);
                let (top, below) = if narrow { (0x4040, 0x2020) } else { (0x4000, 0x2000) };
                n.lfsr = n.lfsr & !top | (n.lfsr & below) << 1;
            }
        } else if !before && !after && middle {
            let feedback = n.feedback;
            n.shift(feedback);
        } else if !before && !after && v & 0xF0 <= 0x20 && counter & 8 != 0 {
            let bit = n.tap();
            n.shift(bit);
        }
        if middle && !after {
            n.feedback = n.tap();
        }
    }
}
