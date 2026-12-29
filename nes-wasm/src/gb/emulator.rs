// ============================================================
// Game Boy 模擬器：主迴圈、中斷、對外介面
// ============================================================
// CPU 一路往前跑，其他硬體都落後著，等到有人讀寫它、或它該發中斷時才補上。
// alarm 是「最早可能有事」的時間；沒過這個時間，指令之間什麼都不用檢查。
// now 是 CPU 下一次存取的時間（T-cycle，一定是 4 的倍數）。
// ============================================================

use super::apu::Apu;
use super::bus::IRQ_JOYPAD;
use super::cartridge::Cartridge;
use super::joypad::Joypad;
use super::ppu::{Ppu, FRAME};
use super::timer::Timer;

const WIDTH: usize = 160;
const HEIGHT: usize = 144;
/// 四階綠色，由亮到暗
const COLORS: [[u8; 4]; 4] = [[0xE0, 0xF8, 0xD0, 255], [0x88, 0xC0, 0x70, 255], [0x34, 0x68, 0x56, 255], [0x08, 0x18, 0x20, 255]];
/// 時間從這裡開始算，讓「多久以前」不會減到負的
const EPOCH: u64 = 1 << 32;
/// 開機程式交棒時，DIV 計數器已經數到這裡
const BOOT_DIV: u64 = 0xABCC;

#[derive(Clone, Copy, PartialEq, Debug)]
#[repr(u8)]
pub(super) enum Mode {
    Run,
    /// HALT 的第一個 M-cycle，這時來的中斷要下一個 M-cycle 才看得到
    HaltStart,
    Halt,
    Stop,
    Locked,
}

impl Mode {
    pub fn from_u8(v: u8) -> Option<Mode> {
        [Mode::Run, Mode::HaltStart, Mode::Halt, Mode::Stop, Mode::Locked].get(v as usize).copied()
    }
}

/// 處理完事情之後，迴圈該做什麼
enum Next {
    Run(u8),
    Again,
    FrameEnd,
}

#[derive(Clone)]
pub struct GbEmulator {
    pub cartridge: Cartridge,
    pub(super) ppu: Ppu,
    pub(super) apu: Apu,
    pub(super) timer: Timer,
    pub(super) joypad: Joypad,
    pub(super) wram: Box<[u8; 0x2000]>,
    pub(super) hram: [u8; 0x7F],
    pub(super) ie: u8,
    pub(super) iflag: u8,

    pub(super) regs: [u8; 8],
    pub(super) sp: u16,
    pub(super) pc: u16,
    pub(super) ime: bool,
    /// 剛執行 EI，下一個指令之前還不能中斷
    pub(super) ei_guard: bool,
    /// HALT 的毛病：下一個指令讀完，PC 不會前進
    pub(super) halt_bug: bool,
    pub(super) mode: Mode,

    pub(super) now: u64,
    pub(super) alarm: u64,
    pub(super) dma_end: u64,
    /// 上一格結束的時間。螢幕關著就沒有 VBlank，照這個時間往後數一格。
    pub(super) frame_end: u64,

    pub(super) frame_buffer: Box<[u8]>,
    /// 4 點一組：低位元 4 個、高位元 4 個 → RGBA
    colors: Box<[[u8; 16]; 256]>,
}

impl GbEmulator {
    pub fn new() -> Self {
        let colors = std::array::from_fn(|i| {
            let mut px = [0; 16];
            for (x, out) in px.chunks_exact_mut(4).enumerate() {
                out.copy_from_slice(&COLORS[i >> (3 - x) & 1 | (i >> (7 - x) & 1) << 1]);
            }
            px
        });
        let mut e = GbEmulator {
            cartridge: Cartridge::new(),
            ppu: Ppu::new(EPOCH),
            apu: Apu::new(EPOCH),
            timer: Timer::new(EPOCH - BOOT_DIV, EPOCH),
            joypad: Joypad::new(),
            wram: Box::new([0; 0x2000]),
            hram: [0; 0x7F],
            ie: 0,
            iflag: 0,
            regs: [0; 8],
            sp: 0,
            pc: 0,
            ime: false,
            ei_guard: false,
            halt_bug: false,
            mode: Mode::Run,
            now: EPOCH,
            alarm: 0,
            dma_end: 0,
            frame_end: EPOCH,
            frame_buffer: vec![0; WIDTH * HEIGHT * 4].into(),
            colors: Box::new(colors),
        };
        e.reset();
        e
    }

    pub fn load_rom(&mut self, data: &[u8]) -> bool {
        if !self.cartridge.load(data) {
            return false;
        }
        self.reset();
        true
    }

    /// 重新開機，直接到開機程式跑完的樣子。卡帶裡的 RAM 和時鐘留著。
    pub fn reset(&mut self) {
        self.now = EPOCH;
        self.ppu = Ppu::new(EPOCH);
        self.draw_logo();
        let mut apu = Apu::new(EPOCH);
        apu.mixer.settle(&self.apu.mixer);
        self.apu = apu;
        self.timer = Timer::new(EPOCH - BOOT_DIV, EPOCH);
        self.joypad.reset();
        self.wram.fill(0);
        self.hram.fill(0);
        self.ie = 0;
        self.iflag = 1;
        // 旗標是開機程式檢查標頭時留下來的
        let flags = if self.cartridge.rom(0x14D) == 0 { 0x80 } else { 0xB0 };
        self.regs = [0x00, 0x13, 0x00, 0xD8, 0x01, 0x4D, flags, 0x01];
        self.sp = 0xFFFE;
        self.pc = 0x100;
        self.ime = false;
        self.ei_guard = false;
        self.halt_bug = false;
        self.mode = Mode::Run;
        self.alarm = 0;
        self.dma_end = 0;
        self.frame_end = EPOCH;
        self.cartridge.reset(EPOCH);
        self.blank();
    }

    /// 開機程式把卡帶標頭裡的商標放大兩倍畫在 VRAM，有些遊戲會接著用
    fn draw_logo(&mut self) {
        let vram = &mut self.ppu.vram;
        for i in 0..96u16 {
            let bits = self.cartridge.rom(0x104 + i / 2) >> if i & 1 == 0 { 4 } else { 0 };
            let row = (0..4).fold(0, |v, b| v | (bits >> b & 1) * 3 << (b * 2));
            let at = 0x10 + i as usize * 4;
            vram[at] = row;
            vram[at + 2] = row;
        }
        for (i, row) in [0x3C, 0x42, 0xB9, 0xA5, 0xB9, 0xA5, 0x42, 0x3C].into_iter().enumerate() {
            vram[0x190 + i * 2] = row;
        }
        for i in 0..12 {
            vram[0x1904 + i] = 1 + i as u8;
            vram[0x1924 + i] = 13 + i as u8;
        }
        vram[0x1910] = 0x19;
    }

    pub fn frame(&mut self) {
        self.alarm = 0;
        if self.joypad.connect() {
            self.iflag |= IRQ_JOYPAD;
        }
        if self.mode == Mode::Stop {
            self.wait_stopped();
        }
        if self.mode != Mode::Stop {
            self.run::<false>();
        }
        self.apu.run(self.now, self.timer.base);
        self.apu.mixer.flush(self.now);
    }

    /// 一直跑到一格結束；ONE：只走一步（給測試用）
    pub(super) fn run<const ONE: bool>(&mut self) {
        loop {
            let op = if self.now > self.alarm {
                match self.attend() {
                    Next::Run(op) => op,
                    Next::Again if ONE => return,
                    Next::Again => continue,
                    Next::FrameEnd => return,
                }
            } else {
                self.fetch()
            };
            self.execute(op);
            if ONE {
                return;
            }
        }
    }

    /// 指令和指令之間，可能有中斷要處理或一格結束了
    #[inline(never)]
    fn attend(&mut self) -> Next {
        self.sync(self.now);
        if self.end_frame() {
            return Next::FrameEnd;
        }
        match self.mode {
            Mode::Run => {}
            Mode::HaltStart => {
                self.mode = Mode::Halt;
                self.now += 4;
                return Next::Again;
            }
            Mode::Halt => {
                self.wait_halted();
                return Next::Again;
            }
            Mode::Locked => {
                self.skip_to(self.next_frame_end() + 1);
                return Next::Again;
            }
            Mode::Stop => return Next::FrameEnd,
        }
        let guard = std::mem::take(&mut self.ei_guard);
        if self.ime && !guard && self.ie & self.iflag != 0 {
            self.dispatch();
            return Next::Again;
        }
        self.alarm = if guard { 0 } else { self.next_event(if self.ime { self.ie } else { 0 }) };
        if std::mem::take(&mut self.halt_bug) {
            return Next::Run(self.read(self.pc));
        }
        Next::Run(self.fetch())
    }

    fn next_frame_end(&self) -> u64 {
        self.ppu.next_irq(false).min(self.frame_end + FRAME)
    }

    /// 最早可能發生的事：wanted 裡的中斷，或一格結束
    pub(super) fn next_event(&self, wanted: u8) -> u64 {
        let mut next = self.ppu.next_irq(wanted & 2 != 0).min(self.frame_end + FRAME);
        next = next.min(self.timer.next_irq(wanted));
        if wanted & IRQ_JOYPAD != 0 {
            next = next.min(self.joypad.settle);
        }
        next
    }

    pub(super) fn end_frame(&mut self) -> bool {
        let shown = self.ppu.finished.take();
        if shown.is_none() && self.now <= self.frame_end + FRAME {
            return false;
        }
        self.frame_end = shown.unwrap_or(self.frame_end + FRAME);
        // 剛開螢幕的第一格，液晶還來不及顯示
        if shown.is_some() && !std::mem::take(&mut self.ppu.first_frame) {
            self.ppu.show(&mut self.frame_buffer, &self.colors);
        } else {
            self.blank();
        }
        true
    }

    fn blank(&mut self) {
        for px in self.frame_buffer.chunks_exact_mut(4) {
            px.copy_from_slice(&COLORS[0]);
        }
    }

    /// 直接跳到 t 之後（含）的第一個 M-cycle，至少走一個
    fn skip_to(&mut self, t: u64) {
        self.now += t.saturating_sub(self.now).div_ceil(4).max(1) * 4;
    }

    // ===== 中斷、HALT、STOP =====

    /// 5 個 M-cycle。推 PC 的時候還可能改到 IE、IF，所以要跳去哪裡是最後才決定的。
    fn dispatch(&mut self) {
        self.read(self.pc);
        self.touch(self.pc.wrapping_add(1));
        self.touch(self.sp);
        self.now += 8;
        let [high, low] = self.pc.to_be_bytes();
        self.sp = self.sp.wrapping_sub(1);
        self.write(self.sp, high);
        let mut pending = self.ie;
        self.sp = self.sp.wrapping_sub(1);
        let t = self.now;
        self.sync(t);
        pending &= self.iflag;
        self.write(self.sp, low);
        self.pc = 0;
        if pending != 0 {
            // 選好之後才清掉，中間又來一次同樣的中斷會一起不見
            let line = pending.trailing_zeros();
            self.sync(t + 2);
            self.iflag &= !(1 << line);
            self.pc = 0x40 + line as u16 * 8;
        }
        self.ime = false;
    }

    pub(super) fn halt(&mut self) {
        self.alarm = 0;
        self.sync(self.now);
        if self.ie & self.iflag == 0 {
            self.mode = Mode::HaltStart;
            self.pause_dma();
        } else if self.ime {
            // 中斷處理完會回到 HALT 自己
            self.ei_guard = false;
            self.pc = self.pc.wrapping_sub(1);
        } else {
            self.halt_bug = true;
        }
    }

    /// now 是停住的一個 M-cycle 的開頭；中斷在這個 M-cycle 前半段來的才算數
    fn wait_halted(&mut self) {
        self.sync(self.now + 2);
        if self.ie & self.iflag != 0 {
            self.mode = Mode::Run;
            self.now += 4;
            self.resume_dma();
        } else if self.ppu.finished.is_some() {
            self.now += 4;
        } else {
            self.skip_to(self.next_event(self.ie) - 1);
        }
    }

    pub(super) fn stop(&mut self) {
        self.alarm = 0;
        self.sync(self.now);
        let pending = self.ie & self.iflag != 0;
        self.read(self.pc);
        if self.joypad.lines != 0x0F {
            // 有按鍵按著就不會停，變成 HALT
            if !pending {
                self.pc = self.pc.wrapping_add(1);
                self.mode = Mode::HaltStart;
                self.pause_dma();
            }
            return;
        }
        if !pending {
            self.pc = self.pc.wrapping_add(1);
        }
        self.apu.run(self.now, self.timer.base);
        self.iflag |= self.timer.run(self.now);
        let (irq, high) = self.timer.write_div(self.now);
        self.iflag |= irq;
        if high {
            self.apu.clock(true);
        }
        self.mode = Mode::Stop;
    }

    /// STOP：整台的時脈都停了，只有按鍵叫得醒。畫面全白，聲音維持原來的電位。
    fn wait_stopped(&mut self) {
        if self.joypad.lines != 0x0F {
            self.mode = Mode::Run;
            self.now += 8;
            return;
        }
        self.apu.mixer.idle(self.now, FRAME);
        self.cartridge.pass_time(FRAME);
        self.blank();
    }

    // ===== 對外介面 =====

    pub fn get_frame_buffer_ptr(&self) -> *const u8 {
        self.frame_buffer.as_ptr()
    }

    pub fn get_frame_buffer_len(&self) -> usize {
        self.frame_buffer.len()
    }

    pub fn screen_width(&self) -> u32 {
        WIDTH as u32
    }

    pub fn screen_height(&self) -> u32 {
        HEIGHT as u32
    }

    pub fn set_button(&mut self, controller: u8, button: u8, pressed: bool) {
        if controller == 0 && button < 8 {
            self.joypad.set_button(button, pressed);
        }
    }

    pub fn set_audio_sample_rate(&mut self, rate: f64) {
        self.apu.run(self.now, self.timer.base);
        self.apu.mixer.set_rate(self.now, rate);
    }

    pub fn get_audio_buffer_ptr(&self) -> *const f32 {
        self.apu.mixer.ptr()
    }

    pub fn get_audio_buffer_len(&self) -> usize {
        self.apu.mixer.available()
    }

    pub fn consume_audio_samples(&mut self) -> usize {
        self.apu.mixer.take()
    }
}
