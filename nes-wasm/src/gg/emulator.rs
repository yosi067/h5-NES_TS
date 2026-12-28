// ============================================================
// Game Gear / Master System 模擬器：把處理器和其他晶片接起來，一次跑一格
// ============================================================
// 一格從畫面最後一條線掃完開始，跑到下一次掃完。這時整張畫面剛好畫好，遊戲接著就會讀手把，
// 所以外面設定按鍵、跑一格、顯示畫面，按鍵的延遲是最短的。
//
// 整台機器只有一個時間 `time`：從這一格開頭算，處理器走了幾個 T。畫面和聲音晶片平常不動，
// 遊戲讀寫它們的時候，或是下一條掃描線該開始的時候，才追到現在。
// ============================================================

use super::cartridge::Cartridge;
use super::cpu::{Bus, Cpu, F, FLAG_Z};
use super::joypad::{Joypad, START};
use super::psg::Psg;
use super::vdp::{Vdp, FRAME, LINE, LINES};

pub struct GgEmulator {
    pub cpu: Cpu,
    pub vdp: Vdp,
    pub psg: Psg,
    pub cartridge: Cartridge,
    pub joypad: Joypad,
    /// 系統記憶體 8 KB，在 $C000 和 $E000 各出現一次
    pub ram: Box<[u8; 0x2000]>,
    pub is_game_gear: bool,
    /// 這一格過了幾個 T；一格結束時最後一個指令多花的會留到下一格
    pub time: i32,
}

impl Bus for GgEmulator {
    #[inline(always)]
    fn read(&mut self, addr: u16) -> u8 {
        if addr < 0xC000 {
            self.cartridge.read(addr)
        } else if self.cartridge.covers_ram() {
            self.cartridge.ram[(addr & 0x3FFF) as usize]
        } else {
            self.ram[(addr & 0x1FFF) as usize]
        }
    }

    #[inline(always)]
    fn write(&mut self, addr: u16, value: u8) {
        if addr < 0xC000 {
            return self.cartridge.write(addr, value);
        }
        if self.cartridge.covers_ram() {
            self.cartridge.ram[(addr & 0x3FFF) as usize] = value;
        } else {
            self.ram[(addr & 0x1FFF) as usize] = value;
        }
        // 換頁暫存器蓋在記憶體上面，兩邊都會寫到
        if addr >= 0xFFFC {
            self.cartridge.write_control(addr, value);
        }
    }

    fn input(&mut self, port: u16) -> u8 {
        let port = port as u8;
        match port & 0xC1 {
            0x00 | 0x01 if self.is_game_gear && port < 7 => self.joypad.read_link(port),
            0x40 => self.vdp.v_counter(self.time),
            0x41 => self.vdp.live.h_latch,
            0x80 => self.vdp.read_data(),
            0x81 => self.vdp.read_status(self.time),
            // Master System 的遊戲可以先把手把關掉，這裡就會空出來（找 FM 音源的時候會這樣做）
            0xC0 | 0xC1 if (self.is_game_gear || self.joypad.memory_control & 0x04 == 0)
                && (!self.exact_ports() || matches!(port, 0xC0 | 0xC1 | 0xDC | 0xDD)) => self.joypad.read(port & 1 == 0),
            _ => 0xFF,
        }
    }

    fn output(&mut self, port: u16, value: u8) {
        let port = port as u8;
        match port & 0xC1 {
            0x00 | 0x01 if self.is_game_gear && port < 7 => {
                self.joypad.write_link(port, value);
                if port == 6 {
                    self.psg.write_stereo(value, self.time);
                }
            }
            0x00 if !self.is_game_gear && (!self.exact_ports() || port == 0x3E) => self.joypad.memory_control = value,
            0x01 if !self.exact_ports() || port == 0x3F => {
                if self.joypad.write_pins(value) {
                    self.vdp.latch_h_counter(self.time);
                }
            }
            0x40 | 0x41 => self.psg.write(value, self.time),
            0x80 => self.vdp.write_data(value, self.time),
            0x81 => self.vdp.write_control(value, self.time),
            _ => {}
        }
    }

    #[inline(always)]
    fn tick(&mut self, cycles: u32) { self.time += cycles as i32; }
}

impl GgEmulator {
    pub fn new() -> Self {
        let mut emu = GgEmulator {
            cpu: Cpu::new(), vdp: Vdp::new(true), psg: Psg::new(), cartridge: Cartridge::new(),
            joypad: Joypad::new(false), ram: Box::new([0; 0x2000]), is_game_gear: true, time: 0,
        };
        emu.reset();
        emu
    }

    pub fn load_rom(&mut self, data: &[u8]) -> bool { self.load(data, true) }

    pub fn load_rom_sms(&mut self, data: &[u8]) -> bool { self.load(data, false) }

    /// 外銷的 Master System 只看埠號的幾個位元，手把會出現在一整片埠；Game Gear 和日本機看整個埠號
    fn exact_ports(&self) -> bool { self.is_game_gear || self.joypad.japan() }

    fn load(&mut self, data: &[u8], is_game_gear: bool) -> bool {
        if !self.cartridge.load(data) {
            return false;
        }
        self.is_game_gear = is_game_gear;
        self.reset();
        true
    }

    /// 重新開機：直接從主機開機程式跑完、把控制權交給卡帶的那一刻開始
    pub fn reset(&mut self) {
        self.cpu = Cpu::new();
        self.cpu.sp = 0xDFF0;
        self.cpu.r[F] = FLAG_Z;
        self.vdp = Vdp::new(self.is_game_gear);
        self.psg.reset();
        self.cartridge.reset();
        let japan = self.cartridge.made_for_japan();
        self.joypad.restore(Joypad::new(japan));
        // 日本的 Master System 開機時記憶體不是 0，有幾款韓國遊戲要這樣才跑得起來
        self.ram.fill(if japan && !self.is_game_gear { 0xF0 } else { 0 });
        if !self.is_game_gear {
            // 開機程式把埠 $3E 的值留在這裡，有些遊戲會拿來用
            self.ram[0] = 0xA8;
        }
        self.time = 0;
    }

    pub fn frame(&mut self) {
        // 處理器先拿出來，執行的時候才能把整台機器當成它的匯流排
        let mut cpu = self.cpu;
        let start = self.joypad.buttons[0] & START != 0;
        if !std::mem::replace(&mut self.joypad.pause_held, start) && start && !self.is_game_gear {
            // Master System 的暫停鍵是直接打斷處理器，在畫面開始前一條線
            self.vdp.catch_up(self.time);
            self.run(&mut cpu, (LINES - 1 - self.vdp.live.height) as i32 * LINE);
            cpu.non_maskable(self);
        }
        self.run(&mut cpu, FRAME);
        self.cpu = cpu;
        self.end_frame();
    }

    /// 一格結束，把聲音交出去，時間從頭算起
    pub fn end_frame(&mut self) {
        self.vdp.catch_up(self.time);
        self.vdp.next_frame();
        self.psg.end_frame();
        self.time -= FRAME;
    }

    fn run(&mut self, cpu: &mut Cpu, until: i32) {
        while self.time < until {
            if self.interrupted(cpu) {
                cpu.interrupt(self);
            } else {
                cpu.instruction(self);
            }
        }
    }

    /// 執行下一個指令之前：該開始的掃描線先開始，再看要不要先處理中斷
    #[inline(always)]
    pub fn interrupted(&mut self, cpu: &Cpu) -> bool {
        self.vdp.catch_up(self.time);
        self.vdp.live.irq && cpu.iff1 && !cpu.no_irq && self.time >= self.vdp.live.irq_from
    }

    // === 給外面用的 ===

    pub fn get_frame_buffer_ptr(&self) -> *const u8 { self.vdp.frame.as_ptr() as *const u8 }
    pub fn get_frame_buffer_len(&self) -> usize { self.vdp.frame.len() * 4 }
    pub fn screen_width(&self) -> u32 { self.vdp.width() as u32 }
    pub fn screen_height(&self) -> u32 { self.vdp.height() as u32 }
    pub fn set_audio_sample_rate(&mut self, rate: f64) { self.psg.set_sample_rate(rate); }
    pub fn get_audio_buffer_ptr(&self) -> *const f32 { self.psg.output().as_ptr() }
    pub fn get_audio_buffer_len(&self) -> usize { self.psg.output().len() }
    pub fn consume_audio_samples(&mut self) -> usize { self.psg.consume() }

    pub fn set_button(&mut self, controller: u8, button: u8, pressed: bool) {
        // Game Gear 只有一支手把
        let pads = if self.is_game_gear { 1 } else { 2 };
        if let (Some(buttons), 0..=7) = (self.joypad.buttons[..pads].get_mut(controller as usize), button) {
            *buttons = *buttons & !(1 << button) | (pressed as u8) << button;
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    /// 把幾段程式放進 32 KB 的遊戲裡；region 是標頭的地區碼
    pub fn game(region: u8, parts: &[(usize, &[u8])]) -> Vec<u8> {
        let mut rom = vec![0; 0x8000];
        rom[0x7FF0..0x7FF8].copy_from_slice(b"TMR SEGA");
        rom[0x7FFF] = region << 4 | 0x0C;
        for (at, code) in parts { rom[*at..*at + code.len()].copy_from_slice(code); }
        rom
    }

    /// 一直在動的測試遊戲：圖案和顏色是亂數，每 4 條線用中斷改一次水平捲動，主程式不停地寫聲音和畫面記憶體
    pub fn busy() -> Vec<u8> {
        let mut rom = game(6, &[]);
        let mut seed = 1u32;
        for byte in &mut rom[0x200..0x7F00] {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            *byte = (seed >> 16) as u8;
        }
        let parts: [(usize, &[u8]); 3] = [
            (0x00, &[
                0xF3, 0xED, 0x56, 0x31, 0xF0, 0xDF,             // DI / IM 1 / LD SP,DFF0
                0x21, 0x00, 0x01, 0x01, 0xBF, 0x18, 0xED, 0xB3, // 暫存器：LD HL,0100 / LD BC,18BF / OTIR
                0x21, 0x00, 0x02, 0x01, 0xBE, 0x00, 0x16, 0x40, // 16 KB 圖案：LD HL,0200 / LD BC,00BE / LD D,40
                0xED, 0xB3, 0x15, 0x20, 0xFB,                   // OTIR / DEC D / JR NZ
                0xAF, 0xD3, 0xBF, 0x3E, 0xC0, 0xD3, 0xBF,       // 顏色：位址 C000
                0x18, 0x40,                                     // JR 0064
            ]),
            (0x38, &[
                0xF5, 0xDB, 0xBF, 0x3A, 0x01, 0xC0, 0xC6, 0x07, // PUSH AF / IN A,(BF) / A = (C001) + 7
                0x32, 0x01, 0xC0, 0xD3, 0xBF, 0x3E, 0x88, 0xD3, 0xBF, // 放回去，也寫進水平捲動
                0xF1, 0xFB, 0xC9,                               // POP AF / EI / RET
            ]),
            (0x64, &[
                0x18, 0x02, 0xED, 0x45,                         // 暫停鍵：RETN
                0x06, 0x40, 0xED, 0xB3, 0xFB,                   // LD B,40 / OTIR / EI
                0x21, 0x02, 0xC0, 0x34, 0x7E, 0xD3, 0x7F, 0x0F, // LD HL,C002 / INC (HL) / 寫聲音
                0xD3, 0xBE, 0xEE, 0x5A, 0xD3, 0x06, 0x18, 0xF3, // 寫畫面記憶體和立體聲，再來一次
            ]),
        ];
        for (at, code) in parts { rom[at..at + code.len()].copy_from_slice(code); }
        for (index, value) in [0x14, 0x62, 0xFF, 0xFF, 0xFF, 0xFF, 0xFB, 0, 0, 0, 3].iter().enumerate() {
            rom[0x100 + index * 2..][..2].copy_from_slice(&[*value, 0x80 | index as u8]);
        }
        // 最後把位址設回 0，接著搬圖案
        rom[0x116..0x118].copy_from_slice(&[0x00, 0x40]);
        rom
    }

    fn started(rom: &[u8], is_game_gear: bool) -> GgEmulator {
        let mut emu = GgEmulator::new();
        assert!(emu.load(rom, is_game_gear));
        emu
    }

    #[test]
    fn line_interrupts_arrive_on_the_line_the_game_asked_for() {
        // 每 11 條線一次，中斷程式把垂直計數器抄進記憶體。以前會晚一條線
        let rom = game(6, &[
            (0x00, &[0xF3, 0xED, 0x56, 0x31, 0xF0, 0xDF, 0x21, 0x00, 0xC0, 0x3E, 0x0A, 0xD3, 0xBF, 0x3E, 0x8A, 0xD3, 0xBF,
                0x3E, 0x14, 0xD3, 0xBF, 0x3E, 0x80, 0xD3, 0xBF, 0xFB, 0x76, 0x18, 0xFD]),
            (0x38, &[0xDB, 0x7E, 0x77, 0x23, 0xDB, 0xBF, 0xFB, 0xC9]),
        ]);
        let mut emu = started(&rom, true);
        emu.frame();
        assert_eq!(emu.ram[..5], [10, 21, 32, 43, 54]);
        assert_eq!((emu.ram[16], emu.ram[17]), (186, 0));
    }

    #[test]
    fn an_interrupt_waits_for_the_instruction_after_ei() {
        // 那一個指令通常是 RET，要先做完，不然中斷一個接一個，堆疊會一直長
        let mut emu = started(&game(6, &[(0x00, &[0xFB, 0x3C, 0x3C])]), true);
        emu.vdp.live.irq = true;
        let mut cpu = emu.cpu;
        let seen = [0; 3].map(|_| { cpu.instruction(&mut emu); emu.interrupted(&cpu) });
        assert_eq!(seen, [false, true, true]);
    }

    #[test]
    fn the_pause_button_interrupts_once_per_press_on_the_master_system() {
        let rom = game(4, &[(0x00, &[0x31, 0xF0, 0xDF, 0x21, 0x10, 0xC0, 0x18, 0xFE]), (0x66, &[0x34, 0xED, 0x45])]);
        for (is_game_gear, counts) in [(false, [1, 1, 1, 2]), (true, [0, 0, 0, 0])] {
            let mut emu = started(&rom, is_game_gear);
            let seen = [true, true, false, true].map(|pressed| {
                emu.set_button(0, 3, pressed);
                emu.frame();
                emu.ram[0x10]
            });
            assert_eq!(seen, counts);
            // Game Gear 的 Start 是從埠 $00 讀的
            assert_eq!(emu.input(0x00), if is_game_gear { 0x40 } else { 0xFF });
        }
    }

    #[test]
    fn each_console_answers_on_its_own_ports() {
        let pads = |region, is_game_gear| {
            let mut emu = started(&game(region, &[]), is_game_gear);
            emu.set_button(0, 0, true);
            [0xC0, 0xDC, 0xE4, 0xFE].map(|port| emu.input(port))
        };
        // 外銷的 Master System 有一整片，日本機和 Game Gear 只有固定幾個
        assert_eq!(pads(4, false), [0xEF; 4]);
        assert_eq!(pads(3, false), [0xEF, 0xEF, 0xFF, 0xFF]);
        assert_eq!(pads(6, true), [0xEF, 0xEF, 0xFF, 0xFF]);
        // 連線用的暫存器只有 Game Gear 有
        let link = |is_game_gear| {
            let mut emu = started(&game(6, &[]), is_game_gear);
            emu.output(0x03, 0x5A);
            [0x00, 0x03].map(|port| emu.input(port))
        };
        assert_eq!((link(true), link(false)), ([0xC0, 0x5A], [0xFF, 0xFF]));
        // 遊戲可以先把手把關掉，看看同一個埠有沒有 FM 音源
        let mut emu = started(&game(4, &[]), false);
        emu.set_button(0, 0, true);
        emu.output(0x3E, 0xAC);
        assert_eq!(emu.input(0xDC), 0xFF);
    }

    #[test]
    fn the_second_pad_does_not_touch_the_first() {
        // 網站讀檔、倒帶之後，還有朋友來觀戰的時候，會把兩支手把的狀態都送進來。
        // 以前不分是哪一支，第一支按著的鍵會被第二支放開
        for (is_game_gear, both) in [(true, [0xF7, 0xFF]), (false, [0xB7, 0xFF])] {
            let mut emu = started(&game(4, &[]), is_game_gear);
            emu.set_button(0, 7, true);
            for button in 0..8 { emu.set_button(1, button, false); }
            assert_eq!([0xDC, 0xDD].map(|port| emu.input(port)), [0xF7, 0xFF]);
            // 第二支按上：Master System 看得到，Game Gear 沒有第二支
            emu.set_button(1, 4, true);
            assert_eq!([0xDC, 0xDD].map(|port| emu.input(port)), both);
        }
    }

    #[test]
    fn memory_is_mirrored_and_the_page_registers_write_through() {
        let mut emu = started(&vec![0; 0x20000], true);
        emu.write(0xC123, 0x11);
        emu.write(0xFFFE, 0x05);
        assert_eq!((emu.read(0xE123), emu.read(0xDFFE), emu.cartridge.page[1]), (0x11, 0x05, 5));
        // 電池記憶體也可以蓋住系統記憶體
        emu.write(0xFFFC, 0x10);
        emu.write(0xC123, 0x22);
        emu.write(0xFFFC, 0x00);
        assert_eq!((emu.read(0xC123), emu.cartridge.ram[0x0123]), (0x11, 0x22));
    }

    #[test]
    fn a_reset_is_the_same_as_turning_it_on_again() {
        // 以前重新開機不會清掉畫面、聲音和換頁
        for (region, is_game_gear, left_behind) in [(6, true, [0x00, 0x00]), (4, false, [0xA8, 0x00]), (3, false, [0xA8, 0xF0])] {
            let mut rom = busy();
            rom[0x7FFF] = region << 4;
            rom.resize(0x10000, 0); // 64 KB 才有換頁
            let mut emu = started(&rom, is_game_gear);
            assert_eq!(emu.ram[..2], left_behind);
            let fresh = emu.export_state_binary();
            for _ in 0..5 { emu.frame(); }
            emu.write(0xFFFF, 1);
            assert!(emu.export_state_binary() != fresh && emu.cartridge.page == [0, 1, 1]);
            emu.reset();
            assert_eq!(emu.export_state_binary(), fresh);
        }
    }

    #[test]
    fn a_minute_of_sound_is_a_minute_long() {
        let mut emu = started(&busy(), true);
        emu.set_audio_sample_rate(48_000.0);
        let mut count = 0;
        for _ in 0..600 {
            emu.frame();
            count += emu.consume_audio_samples();
        }
        assert!((count as f64 - 600.0 * FRAME as f64 / 3_579_545.0 * 48_000.0).abs() <= 1.0, "{count}");
    }
}
