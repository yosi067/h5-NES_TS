// ============================================================
// 超任的聲音：SPC700 處理器（spc700.rs）＋ S-DSP（sdsp.rs）
// ============================================================
// 兩顆晶片有自己的時鐘和 64 KB 記憶體，只透過四個通訊埠和主處理器說話
// （主處理器的 $2140–$2143 就是 SPC700 的 $F4–$F7）。
//
// 主處理器先走、聲音在後面追。追的時候只做「在目前時間之前一定做得完」的整個指令，
// 主處理器寫進通訊埠的值則連同時間一起排隊，所以兩邊看到的先後順序和真機一樣。
// ============================================================

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

use super::sdsp::{Sdsp, SoundRam};
use super::spc700::LONGEST;

/// 聲音的時脈和主時脈的比例。真機兩個石英振盪器各自獨立，實際量到的取樣率大約是每秒 32040 組。
const RATIO_UP: u64 = 15_664;
const RATIO_DOWN: u64 = 328_125;
/// S-DSP 每秒產生幾組取樣
pub const NATIVE_RATE: f64 = 32_040.0;

/// 開機程式：固定燒在音效處理器裡，負責把遊戲的音效程式收進來
const BOOT_ROM: [u8; 64] = [
    0xCD, 0xEF, 0xBD, 0xE8, 0x00, 0xC6, 0x1D, 0xD0,
    0xFC, 0x8F, 0xAA, 0xF4, 0x8F, 0xBB, 0xF5, 0x78,
    0xCC, 0xF4, 0xD0, 0xFB, 0x2F, 0x19, 0xEB, 0xF4,
    0xD0, 0xFC, 0x7E, 0xF4, 0xD0, 0x0B, 0xE4, 0xF5,
    0xCB, 0xF4, 0xD7, 0x00, 0xFC, 0xD0, 0xF3, 0xAB,
    0x01, 0x10, 0xEF, 0x7E, 0xF4, 0x10, 0xEB, 0xBA,
    0xF6, 0xDA, 0x00, 0xBA, 0xF4, 0xC4, 0xF4, 0xDD,
    0x5D, 0xD0, 0xDB, 0x1F, 0x00, 0x00, 0xC0, 0xFF,
];

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
pub struct Timer {
    pub(crate) enabled: bool,
    /// 數到多少算一次；0 代表 256
    pub(crate) target: u8,
    pub(crate) ticks: u8,
    /// 遊戲讀得到的計數（4 位元），讀了就歸零
    pub(crate) count: u8,
}

impl Timer {
    #[inline(always)]
    fn tick(&mut self) {
        if self.enabled {
            self.ticks = self.ticks.wrapping_add(1);
            if self.ticks == self.target {
                self.ticks = 0;
                self.count = (self.count + 1) & 15;
            }
        }
    }

    fn switch(&mut self, on: bool) {
        if on && !self.enabled {
            self.ticks = 0;
            self.count = 0;
        }
        self.enabled = on;
    }
}

/// 主處理器寫進通訊埠的一個值，和它發生的時間
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct PortWrite {
    pub(crate) time: u64,
    pub(crate) port: u8,
    pub(crate) value: u8,
}

/// 存檔用：聲音做到哪一個時脈。64 KB 記憶體和處理器的暫存器另外存在前面。
/// 欄位和順序就是檔案格式，不能改（包括 Sdsp、Timer 和 PortWrite）。
#[derive(Serialize, Deserialize)]
pub(super) struct SoundState {
    dsp: Sdsp,
    dsp_behind: i32,
    halted: bool,
    boot_rom: bool,
    spare: [u8; 2],
    timers: [Timer; 3],
    port_queue: VecDeque<PortWrite>,
    clock: u64,
    now: u64,
    now_fraction: u32,
}

impl SoundState {
    pub fn is_sane(&self) -> bool {
        self.dsp.is_sane() && (-100..100_000).contains(&self.dsp_behind) && self.now.saturating_sub(self.clock) < 100_000
    }
}

pub struct Apu {
    // === SPC700 ===
    pub a: u8,
    pub x: u8,
    pub y: u8,
    pub sp: u8,
    pub pc: u16,
    pub psw: u8, // NVPBHIZC
    pub(crate) halted: bool,
    pub ram: Box<SoundRam>,

    // === 輸入輸出 $F0–$FF ===
    pub(crate) boot_rom: bool,
    pub dsp_addr: u8,
    pub ports_from_cpu: [u8; 4],
    pub ports_from_spc: [u8; 4],
    pub(crate) spare: [u8; 2],
    pub(crate) timers: [Timer; 3],
    pub(crate) port_queue: VecDeque<PortWrite>,

    // === 時間 ===
    /// SPC700 已經走了幾個時脈
    pub clock: u64,
    /// 主處理器現在走到聲音的第幾個時脈，以及還沒湊滿一個時脈的部分
    pub now: u64,
    pub(crate) now_fraction: u32,

    // === S-DSP ===
    pub dsp: Sdsp,
    /// S-DSP 落後 SPC700 幾個時脈，要讀寫它的時候才補上。讀了 Snes9x 的存檔之後可能反過來，超前幾個。
    pub(super) dsp_behind: i32,
    /// 剛算好、還沒換成輸出取樣率的聲音
    pub native: Vec<i16>,

    pub audio_buffer: Vec<f32>,
    resampler: Resampler,

    /// 測試用：匯流排上每個動作的時間、位址、值、是不是寫入
    #[cfg(test)]
    pub(super) bus_log: Vec<(u64, u16, u8, bool)>,
}

impl Apu {
    pub fn new() -> Self {
        let mut apu = Apu {
            a: 0, x: 0, y: 0, sp: 0xEF, pc: 0xFFC0, psw: 0x02, halted: false,
            ram: vec![0u8; 0x10000].into_boxed_slice().try_into().unwrap(),
            boot_rom: true, dsp_addr: 0,
            ports_from_cpu: [0; 4], ports_from_spc: [0; 4], spare: [0; 2],
            timers: [Timer::default(); 3], port_queue: VecDeque::new(),
            clock: 0, now: 0, now_fraction: 0,
            dsp: Sdsp::new(), dsp_behind: 0,
            native: Vec::with_capacity(2048),
            audio_buffer: Vec::with_capacity(4096),
            resampler: Resampler::new(44_100.0),
            #[cfg(test)]
            bus_log: Vec::new(),
        };
        apu.reset();
        apu
    }

    pub fn reset(&mut self) {
        (self.a, self.x, self.y, self.sp, self.pc, self.psw) = (0, 0, 0, 0xEF, 0xFFC0, 0x02);
        self.halted = false;
        self.ram.fill(0);
        self.boot_rom = true;
        self.dsp_addr = 0;
        self.ports_from_cpu = [0; 4];
        self.ports_from_spc = [0; 4];
        self.spare = [0; 2];
        self.timers = [Timer::default(); 3];
        self.port_queue.clear();
        (self.clock, self.now, self.now_fraction) = (0, 0, 0);
        let muted = self.dsp.muted;
        self.dsp = Sdsp::new();
        self.dsp.muted = muted;
        self.dsp_behind = 0;
        self.native.clear();
        self.audio_buffer.clear();
        self.resampler.clear();
    }

    pub fn set_sample_rate(&mut self, rate: f64) {
        self.resampler = Resampler::new(rate);
    }

    // === 主處理器這一側 ===

    /// 主處理器又走了幾個主時脈
    #[inline]
    pub fn advance(&mut self, master_clocks: u32) {
        let total = master_clocks as u64 * RATIO_UP + self.now_fraction as u64;
        self.now += total / RATIO_DOWN;
        self.now_fraction = (total % RATIO_DOWN) as u32;
    }

    pub fn cpu_read_port(&mut self, port: u8) -> u8 {
        self.catch_up();
        // 做到一半的 MOVW dp,YA：低位元組已經寫出去了，高位元組還沒
        if self.now == self.clock + 4 && !self.halted && self.opcode(self.pc) == 0xDA {
            let to = (self.psw as u16 & 0x20) << 3 | self.opcode(self.pc.wrapping_add(1)) as u16;
            if to == 0xF4 + (port & 3) as u16 {
                return self.a;
            }
        }
        self.ports_from_spc[(port & 3) as usize]
    }

    pub fn cpu_write_port(&mut self, port: u8, value: u8) {
        self.catch_up();
        self.port_queue.push_back(PortWrite { time: self.now, port: port & 3, value });
    }

    /// 下一個指令在主處理器現在的時間之前一定做得完
    #[inline(always)]
    pub fn ready(&self) -> bool {
        !self.halted && self.clock + LONGEST[self.opcode(self.pc) as usize] as u64 <= self.now
    }

    /// 追到主處理器現在的時間。做不完的那個指令留到下次。
    pub fn catch_up(&mut self) {
        while self.ready() {
            self.step();
        }
        if self.halted {
            while self.clock < self.now {
                self.idle();
            }
        }
        self.receive(self.clock + 1);
    }

    /// $F1 的值（存檔用）
    pub(crate) fn control(&self) -> u8 {
        self.timers.iter().enumerate().fold((self.boot_rom as u8) << 7, |all, (i, t)| all | (t.enabled as u8) << i)
    }

    /// 讀了存檔：兩邊的時鐘都從這裡接著走
    pub(crate) fn resume_at(&mut self, clock: u64, control: u8) {
        (self.clock, self.now, self.now_fraction) = (clock, clock, 0);
        self.boot_rom = control & 0x80 != 0;
        self.halted = false;
        self.port_queue.clear();
        self.dsp_behind = 0;
        self.native.clear();
        // 還不知道音效晶片的設定：迴音區塊放在 0 的話就先不寫，免得蓋掉音效程式自己的變數
        self.dsp.echo_unplaced = self.dsp.read(super::sdsp::ESA as u8) == 0;
    }

    pub(super) fn state(&self) -> SoundState {
        SoundState {
            dsp: self.dsp.clone(), dsp_behind: self.dsp_behind,
            halted: self.halted, boot_rom: self.boot_rom, spare: self.spare, timers: self.timers, port_queue: self.port_queue.clone(),
            clock: self.clock, now: self.now, now_fraction: self.now_fraction,
        }
    }

    pub(super) fn restore(&mut self, state: SoundState) {
        let muted = self.dsp.muted;
        (self.dsp, self.dsp_behind) = (state.dsp, state.dsp_behind);
        self.dsp.muted = muted;
        (self.halted, self.boot_rom, self.spare, self.timers, self.port_queue) = (state.halted, state.boot_rom, state.spare, state.timers, state.port_queue);
        (self.clock, self.now, self.now_fraction) = (state.clock, state.now, state.now_fraction);
        self.native.clear();
    }

    /// 一條掃描線或一格畫面結束：把聲音算出來
    pub fn finish(&mut self) {
        self.finish_native();
        self.resampler.push(&self.native, &mut self.audio_buffer);
        self.native.clear();
    }

    /// 只算到晶片原本的取樣率，留在 native 裡（比對用）
    pub fn finish_native(&mut self) {
        self.catch_up();
        self.sync_dsp();
    }

    /// 把 time 之前寫進來的值放到通訊埠上
    #[inline(always)]
    fn receive(&mut self, time: u64) {
        while let Some(&write) = self.port_queue.front() {
            if write.time >= time {
                break;
            }
            self.ports_from_cpu[write.port as usize] = write.value;
            self.port_queue.pop_front();
        }
    }

    /// 偷看下一個指令，不影響任何狀態
    #[inline(always)]
    pub fn opcode(&self, at: u16) -> u8 {
        if at >= 0xFFC0 && self.boot_rom { BOOT_ROM[at as usize & 63] } else { self.ram[at as usize] }
    }

    // === SPC700 這一側的匯流排：每個動作一個時脈 ===

    #[inline(always)]
    pub(super) fn idle(&mut self) {
        self.clock += 1;
        self.dsp_behind += 1;
        if self.clock & 15 == 0 {
            self.timers[2].tick();
            if self.clock & 127 == 0 {
                self.timers[0].tick();
                self.timers[1].tick();
            }
        }
    }

    pub(super) fn idles(&mut self, count: u32) {
        for _ in 0..count {
            self.idle();
        }
    }

    #[inline(always)]
    pub(super) fn rd(&mut self, addr: u16) -> u8 {
        self.idle();
        if addr & 0xFFF0 == 0x00F0 {
            return self.read_io(addr);
        }
        let value = self.opcode(addr);
        #[cfg(test)]
        self.bus_log.push((self.clock, addr, value, false));
        value
    }

    #[inline(always)]
    pub(super) fn wr(&mut self, addr: u16, value: u8) {
        self.idle();
        if addr & 0xFFF0 == 0x00F0 {
            self.write_io(addr, value);
        }
        #[cfg(test)]
        self.bus_log.push((self.clock, addr, value, true));
        // 音效晶片也在讀這塊記憶體：先讓它做到現在，才不會提早看到新的值。不管寫哪裡，底下的記憶體都會跟著變。
        self.sync_dsp();
        self.ram[addr as usize] = value;
    }

    fn read_io(&mut self, addr: u16) -> u8 {
        match addr & 15 {
            0x2 => self.dsp_addr,
            0x3 => {
                self.sync_dsp();
                self.dsp.read(self.dsp_addr)
            }
            port @ 0x4..=0x7 => {
                self.receive(self.clock);
                self.ports_from_cpu[port as usize - 4]
            }
            at @ 0x8..=0x9 => self.spare[at as usize - 8],
            at @ 0xD..=0xF => std::mem::take(&mut self.timers[at as usize - 0xD].count),
            _ => 0,
        }
    }

    fn write_io(&mut self, addr: u16, value: u8) {
        match addr & 15 {
            0x1 => {
                self.boot_rom = value & 0x80 != 0;
                self.receive(self.clock);
                if value & 0x10 != 0 { self.ports_from_cpu[0..2].fill(0); }
                if value & 0x20 != 0 { self.ports_from_cpu[2..4].fill(0); }
                for (i, timer) in self.timers.iter_mut().enumerate() {
                    timer.switch(value >> i & 1 != 0);
                }
            }
            0x2 => self.dsp_addr = value,
            // 位址最高位是 1 的時候只能讀
            0x3 if self.dsp_addr & 0x80 == 0 => {
                self.sync_dsp();
                self.dsp.write(self.dsp_addr, value);
            }
            port @ 0x4..=0x7 => self.ports_from_spc[port as usize - 4] = value,
            at @ 0x8..=0x9 => self.spare[at as usize - 8] = value,
            at @ 0xA..=0xC => self.timers[at as usize - 0xA].target = value,
            _ => {}
        }
    }

    #[inline]
    fn sync_dsp(&mut self) {
        if self.dsp_behind > 0 {
            self.dsp.run(std::mem::take(&mut self.dsp_behind) as u32, &mut self.ram, &mut self.native);
        }
    }

    // === 音頻介面 ===

    pub fn get_audio_buffer_ptr(&self) -> *const f32 {
        self.audio_buffer.as_ptr()
    }

    pub fn get_audio_buffer_len(&self) -> usize {
        self.audio_buffer.len()
    }

    pub fn consume_audio_samples(&mut self) -> usize {
        let len = self.audio_buffer.len();
        self.audio_buffer.clear();
        len
    }
}

/// 把每秒 32040 組的聲音換成播放裝置的取樣率。
/// 用一段夠長的低通濾波器內插：高音不會變悶，也不會多出原本沒有的雜音。
struct Resampler {
    /// 每輸出一組，要在原本的聲音裡前進多少
    step: f64,
    position: f64,
    history: Vec<[f32; 2]>,
    /// 濾波器：PHASES + 1 組，每組 TAPS 個係數
    kernel: Vec<f32>,
}

const TAPS: usize = 32;
const PHASES: usize = 256;

impl Resampler {
    fn new(rate: f64) -> Self {
        // 輸出比原本慢的時候，要先濾掉裝不下的高音
        let cutoff = (rate / NATIVE_RATE).min(1.0);
        let mut kernel = vec![0f32; (PHASES + 1) * TAPS];
        let half = TAPS as f64 / 2.0;
        for phase in 0..=PHASES {
            let row = &mut kernel[phase * TAPS..][..TAPS];
            let mut sum = 0.0;
            for (tap, value) in row.iter_mut().enumerate() {
                let x = tap as f64 - (half - 1.0) - phase as f64 / PHASES as f64;
                let angle = std::f64::consts::PI * x * cutoff;
                let sinc = if angle.abs() < 1e-9 { 1.0 } else { angle.sin() / angle };
                let edge = 1.0 - (x / half).powi(2);
                let window = if edge > 0.0 { bessel(7.0 * edge.sqrt()) } else { 0.0 };
                *value = (sinc * window) as f32;
                sum += *value as f64;
            }
            row.iter_mut().for_each(|v| *v = (*v as f64 / sum) as f32);
        }
        let mut resampler = Resampler { step: NATIVE_RATE / rate, position: 0.0, history: Vec::with_capacity(2048), kernel };
        resampler.clear();
        resampler
    }

    fn clear(&mut self) {
        self.position = 0.0;
        self.history.clear();
        self.history.resize(TAPS - 1, [0.0; 2]);
    }

    fn push(&mut self, input: &[i16], out: &mut Vec<f32>) {
        self.history.extend(input.chunks_exact(2).map(|s| [s[0] as f32 / 32768.0, s[1] as f32 / 32768.0]));
        while self.position as usize + TAPS <= self.history.len() {
            let at = self.position as usize;
            let phase = (self.position - at as f64) * PHASES as f64;
            let row = phase as usize;
            let mix = (phase - row as f64) as f32;
            let (low, high) = self.kernel[row * TAPS..][..TAPS * 2].split_at(TAPS);
            let mut sum = [0f32; 2];
            for (sample, (a, b)) in self.history[at..at + TAPS].iter().zip(low.iter().zip(high)) {
                let k = a + (b - a) * mix;
                sum[0] += sample[0] * k;
                sum[1] += sample[1] * k;
            }
            out.extend_from_slice(&sum);
            self.position += self.step;
        }
        let used = (self.position as usize).min(self.history.len());
        self.history.drain(..used);
        self.position -= used as f64;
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

    fn write_dsp(apu: &mut Apu, register: u8, value: u8) {
        apu.wr(0xF2, register);
        apu.wr(0xF3, value);
    }

    fn read_dsp(apu: &mut Apu, register: u8) -> u8 {
        apu.wr(0xF2, register);
        apu.rd(0xF3)
    }

    #[test]
    fn sound_settings_read_back_what_the_game_wrote() {
        let mut apu = Apu::new();
        assert_eq!(read_dsp(&mut apu, 0x6C), 0xE0);
        for register in [0x0C, 0x0D, 0x0F, 0x2D, 0x4D, 0x5D, 0x6D, 0x7D, 0x7F, 0x15, 0x1A] {
            write_dsp(&mut apu, register, 0x0B);
            assert_eq!(read_dsp(&mut apu, register), 0x0B, "暫存器 {register:02X}");
        }
        // 播完的聲道：寫什麼都是清掉
        write_dsp(&mut apu, 0x7C, 0xFF);
        assert_eq!(read_dsp(&mut apu, 0x7C), 0);
    }

    #[test]
    fn a_value_written_by_the_main_processor_appears_at_the_right_moment() {
        let mut apu = Apu::new();
        apu.boot_rom = false;
        apu.pc = 0x200;
        // MOV A,$F4 三個時脈，讀的是第三個
        apu.ram[0x200..0x204].copy_from_slice(&[0xE4, 0xF4, 0xE4, 0xF4]);
        apu.now = 2;
        apu.cpu_write_port(0, 0x55);
        apu.now = 6;
        apu.cpu_write_port(0, 0x66);
        assert_eq!(apu.a, 0x55, "第 3 個時脈看得到第 2 個時脈寫的值，看不到第 6 個的");
    }

    #[test]
    fn resampler_keeps_the_level_and_the_channels() {
        let mut resampler = Resampler::new(48_000.0);
        let input: Vec<i16> = (0..2000).flat_map(|_| [16384, -8192]).collect();
        let mut out = vec![];
        resampler.push(&input, &mut out);
        let frames = out.len() / 2;
        assert!((2920..=3000).contains(&frames), "{frames}");
        for frame in out.chunks(2).skip(100) {
            assert!((frame[0] - 0.5).abs() < 1e-3 && (frame[1] + 0.25).abs() < 1e-3, "{frame:?}");
        }
    }
}
