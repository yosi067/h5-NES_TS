// ============================================================
// 超任模擬器：把處理器和主機板接起來，一次跑一格畫面
// ============================================================
// 65C816 在 cpu.rs，記憶體、時間和中斷在 board.rs，傳輸在 dma.rs，畫面在 ppu.rs／picture.rs，
// 聲音在 apu.rs／spc700.rs／sdsp.rs，存檔在 save.rs。
//
// 一格從「進入垂直空白」跑到下一次進入垂直空白。這時整張畫面剛好畫完，遊戲接著就會讀手把，
// 所以外面設定按鍵、跑一格、顯示畫面，按鍵的延遲是最短的。
// ============================================================

use super::board::{Board, Chip};
use super::cpu::{flags, Bus, Cpu65816, Interrupt};
use super::rtc4513::{self, Rtc4513};

pub struct SnesEmulator {
    pub cpu: Cpu65816,
    pub board: Board,
    pub(super) frame_count: u32,
}

impl SnesEmulator {
    pub fn new() -> Self {
        SnesEmulator { cpu: Cpu65816::new(), board: Board::new(), frame_count: 0 }
    }

    pub fn load_rom(&mut self, data: &[u8]) -> bool {
        let loaded = self.board.cart.load(data);
        if loaded {
            self.reset();
        }
        loaded
    }

    pub fn reset(&mut self) {
        self.board.reset();
        self.cpu = Cpu65816::new();
        self.frame_count = 0;
        self.cpu.pc = u16::from_le_bytes([self.board.read(0xFFFC), self.board.read(0xFFFD)]);
    }

    // === 執行 ===

    pub fn frame(&mut self) {
        self.frame_count = self.frame_count.wrapping_add(1);
        while self.begin() {
            self.step();
        }
    }

    /// 做一個指令。begin() 回傳 true 之後才能叫。
    #[inline(always)]
    pub fn step(&mut self) {
        self.cpu.instruction(&mut self.board);
        self.board.run_chip();
    }

    /// 處理中斷和等待，直到輪到下一個指令。回傳 false 代表這一格跑完了。
    pub fn begin(&mut self) -> bool {
        let SnesEmulator { cpu, board, .. } = self;
        loop {
            if board.nmi_ready() {
                board.time.nmi_pending = false;
                if std::mem::take(&mut cpu.waiting) {
                    board.tick(14);
                }
                Self::settle(cpu, board);
                cpu.interrupt(board, Interrupt::Nmi);
            }
            if board.irq_ready() {
                // 遊戲關掉中斷的時候，計時器還是叫得醒 WAI，只是不會跳去處理
                if std::mem::take(&mut cpu.waiting) {
                    board.tick(18);
                }
                if cpu.p & flags::IRQ_DIS == 0 {
                    Self::settle(cpu, board);
                    cpu.interrupt(board, Interrupt::Irq);
                }
            }
            Self::settle(cpu, board);
            if std::mem::take(&mut board.frame_done) {
                return false;
            }
            if !cpu.waiting && !cpu.stopped {
                return true;
            }
            board.idle();
            board.run_chip();
        }
    }

    /// 上一個指令最後一刻才改的東西，到這裡才生效
    fn settle(cpu: &mut Cpu65816, board: &mut Board) {
        if std::mem::take(&mut board.time.nmi_late) {
            (board.time.nmi_pending, board.time.nmi_at) = (true, board.time.clock + 6);
        }
        cpu.settle_mask();
    }

    // === 給網頁用的 ===

    pub fn set_button(&mut self, controller: u8, button: u8, pressed: bool) {
        match controller {
            0 => self.board.ctrl1.set_button(button, pressed),
            1 => self.board.ctrl2.set_button(button, pressed),
            _ => {}
        }
    }

    // === 卡帶裡靠電池記住的東西 ===

    fn clock(&mut self) -> Option<&mut Rtc4513> {
        match &mut self.board.chip {
            Chip::Spc7110(chip) => chip.clock.as_mut(),
            _ => None,
        }
    }

    /// 遊戲裡的存檔；沒有的卡帶是空的。有時鐘的卡帶，時鐘放在最後 32 個位元組，那裡遊戲用不到。
    pub fn battery(&self) -> Vec<u8> {
        if self.board.cart.sram_size == 0 {
            return Vec::new();
        }
        let mut saved = self.board.cart.sram.clone();
        if let Chip::Spc7110(chip) = &self.board.chip {
            if let Some(clock) = &chip.clock {
                let at = saved.len() - rtc4513::BATTERY_SIZE;
                saved[at..].copy_from_slice(&clock.battery());
            }
        }
        saved
    }

    pub fn load_battery(&mut self, saved: &[u8]) -> bool {
        let sram = &mut self.board.cart.sram;
        if saved.len() != sram.len() {
            return false;
        }
        sram.copy_from_slice(saved);
        let at = saved.len() - rtc4513::BATTERY_SIZE;
        if let Some(clock) = self.clock() {
            clock.load_battery(&saved[at..]);
            self.board.cart.sram[at..].fill(0);
        }
        true
    }

    /// 告訴卡帶裡的時鐘現在是 1970 年起的第幾秒。沒有時鐘的遊戲什麼都不會發生。
    pub fn set_time(&mut self, now: i64) {
        if let Some(clock) = self.clock() {
            clock.set_time(now);
        }
    }

    pub fn set_audio_sample_rate(&mut self, rate: f64) {
        self.board.apu.set_sample_rate(rate);
    }

    /// 畫面的寬和高。平常 256×224；文字特別細的畫面寬 512，交錯顯示的高 448。
    pub fn screen_size(&self) -> (usize, usize) {
        self.board.ppu.screen_size()
    }

    pub fn get_frame_buffer_ptr(&self) -> *const u8 {
        self.board.ppu.framebuffer().as_ptr()
    }

    pub fn get_frame_buffer_len(&self) -> usize {
        self.board.ppu.framebuffer().len()
    }

    pub fn get_audio_buffer_ptr(&self) -> *const f32 {
        self.board.apu.get_audio_buffer_ptr()
    }

    pub fn get_audio_buffer_len(&self) -> usize {
        self.board.apu.get_audio_buffer_len()
    }

    pub fn consume_audio_samples(&mut self) -> usize {
        self.board.apu.consume_audio_samples()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::board::Event;

    /// 把程式放在主記憶體 $0200 跑一格
    fn run(program: &[u8], setup: impl Fn(&mut SnesEmulator)) -> SnesEmulator {
        let mut emulator = SnesEmulator::new();
        emulator.reset();
        emulator.board.wram[0x0200..0x0200 + program.len()].copy_from_slice(program);
        emulator.cpu.pc = 0x0200;
        setup(&mut emulator);
        emulator.frame();
        emulator
    }

    #[test]
    fn memory_is_slow_or_fast_depending_on_where_it_is() {
        let mut emulator = SnesEmulator::new();
        emulator.reset();
        let mut clocks = |addr: u32| {
            let before = emulator.board.time.clock;
            emulator.board.read(addr);
            emulator.board.time.clock - before
        };
        assert_eq!([0x00_0000, 0x00_2100, 0x00_4016, 0x00_4212, 0x7E_0000, 0x80_8000].map(&mut clocks), [8, 6, 12, 6, 8, 8]);
        emulator.board.write(0x420D, 1);
        let before = emulator.board.time.clock;
        emulator.board.read(0x80_8000);
        assert_eq!(emulator.board.time.clock - before, 6);
    }

    #[test]
    fn serial_pads_are_read_through_the_bus() {
        let mut emulator = SnesEmulator::new();
        emulator.reset();
        emulator.set_button(1, 0, true); // 二號手把的 B
        emulator.board.write(0x4016, 1);
        emulator.board.write(0x4016, 0);

        assert_eq!(emulator.board.read(0x4016) & 0x03, 0);
        assert_eq!(emulator.board.read(0x4017) & 0x1F, 0x1D); // 位元 2–4 永遠是 1
        assert_eq!(emulator.board.read(0x4017) & 0x1F, 0x1C);
    }

    #[test]
    fn hdma_runs_before_the_cpu_writes_in_hblank() {
        // HDMA 每條線都把調色盤位址設成 0，跟雷霆任務一樣。
        // 遊戲等 HBlank，把位址改成 5，連寫三個顏色；寫不完，會跨到下一條線。
        let program = [
            0xAD, 0x12, 0x42, 0x29, 0x40, 0xF0, 0xF9, // wait: LDA $4212 / AND #$40 / BEQ wait
            0xA9, 0x05, 0x8D, 0x21, 0x21, 0xA2, 0x06, // LDA #5 / STA $2121 / LDX #6
            0x8D, 0x22, 0x21, 0xCA, 0xD0, 0xFA, 0xDB, // loop: STA $2122 / DEX / BNE loop / STP
        ];
        let emulator = run(&program, |emulator| {
            let board = &mut emulator.board;
            // 從第 0 條線的開頭開始，HDMA 在那裡準備
            (board.time.clock, board.time.event, board.time.event_at) = (0, Event::StartHdma, 20);
            board.wram[0x1000] = 0xFF;
            for (addr, value) in [(0x4300, 0), (0x4301, 0x21), (0x4302, 0x00), (0x4303, 0x10), (0x4304, 0x7E), (0x420C, 1)] {
                board.write(addr, value);
            }
        });

        assert!(emulator.cpu.stopped);
        // 第一次是在 HDMA 之後才寫的，所以三個顏色都在 5 以後，沒有被插隊
        assert_eq!(emulator.board.ppu.cgram[0..9], [0, 0, 0, 0, 0, 0x0505, 0x0505, 0x0505, 0]);
    }

    #[test]
    fn a_frame_ends_when_vblank_starts() {
        // NOP / 跳回去
        let mut emulator = run(&[0xEA, 0x80, 0xFD], |_| {});
        assert_eq!(emulator.board.ppu.line, 225);
        emulator.frame();
        assert_eq!(emulator.board.ppu.line, 225);
    }

    #[test]
    fn a_transfer_longer_than_a_frame_does_not_draw_over_the_finished_picture() {
        // 畫到第 100 條線時關掉畫面、一口氣搬 48 KB：要花將近 300 條線的時間，會做到下一格的中間
        let program = [
            0xAD, 0x3F, 0x21, 0xAD, 0x37, 0x21, 0xAD, 0x3D, 0x21, // wait: LDA $213F / LDA $2137 / LDA $213D
            0xC9, 0x64, 0xD0, 0xF3, // CMP #100 / BNE wait
            0xA9, 0x80, 0x8D, 0x00, 0x21, 0xA9, 0x01, 0x8D, 0x0B, 0x42, 0xDB, // 關畫面 / 開始搬 / STP
        ];
        let emulator = run(&program, |emulator| {
            let board = &mut emulator.board;
            (board.time.clock, board.time.event, board.time.event_at) = (0, Event::StartHdma, 20);
            for (addr, value) in [(0x2100, 0x0F), (0x2122, 0xFF), (0x2122, 0x7F), (0x4300, 1), (0x4301, 0x18), (0x4304, 0x7E), (0x4305, 0), (0x4306, 0xC0)] {
                board.write(addr, value);
            }
        });
        let row = |y: usize| emulator.board.ppu.framebuffer()[y * 1024];
        assert_eq!((row(0), row(90), row(150)), (0xFF, 0xFF, 0));
    }

    #[test]
    fn vblank_interrupts_happen_once_and_the_flag_clears_when_read() {
        // 主程式：LDA #$80 / STA $4200 / 等在原地；中斷程式：INC $10 / LDA $4210 / STA $11 / LDA $4210 / STA $12 / RTI
        let mut emulator = SnesEmulator::new();
        let mut rom = vec![0xFFu8; 0x8000];
        rom[..7].copy_from_slice(&[0xA9, 0x80, 0x8D, 0x00, 0x42, 0x80, 0xFE]);
        rom[0x100..0x10D].copy_from_slice(&[0xE6, 0x10, 0xAD, 0x10, 0x42, 0x85, 0x11, 0xAD, 0x10, 0x42, 0x85, 0x12, 0x40]);
        rom[0x7FD5] = 0x20;
        rom[0x7FFA..0x7FFE].copy_from_slice(&[0x00, 0x81, 0x00, 0x80]);
        assert!(emulator.load_rom(&rom));
        emulator.board.wram[0x10] = 0;
        for _ in 0..5 { emulator.frame(); }

        assert_eq!(emulator.board.wram[0x10], 4);
        assert_eq!((emulator.board.wram[0x11] & 0x80, emulator.board.wram[0x12] & 0x80), (0x80, 0));
    }
}
