// ============================================================
// FC 模擬器主體：把處理器、畫面、聲音、卡帶和控制器接起來
// ============================================================
// 時間只有一個：`cycle` 是正在進行的 CPU 週期。每個週期畫面晶片走 3 點，
// 第 c 個週期存取暫存器時，畫面走完了 3c+1 點；週期結束前看中斷線時是 3c+2 點。
//
// 處理器一直往前跑，其他晶片等到有人要看它們時才補上進度。
// 會自己發生、處理器又一定要知道的事（VBlank、掃描線通知、聲音通知），
// 先算好最早什麼時候會發生（`check_at`），到了再停下來看。
//
// 資料出處：https://www.nesdev.org/wiki/CPU_interrupts 、DMA、PPU_frame_timing
// ============================================================

pub mod apu;
pub mod boards;
pub mod cartridge;
pub mod controller;
pub mod cpu;
mod ct2_tuning;
mod fceumm_state;
mod game;
mod game_profile;
pub mod mappers;
mod old_state;
pub mod ppu;
pub mod sound;
mod state;
mod text_observer;
mod zombie_tuning;

#[cfg(test)]
mod ct2_stats_diagnostic;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod zombie_stats_diagnostic;

use apu::{Apu, NEVER};
use cartridge::Cartridge;
use controller::Controller;
use cpu::Cpu;
use game::Game;
use game_profile::WriteTiming;
use mappers::{Mapper, Timer};
use ppu::Ppu;
use serde::{Deserialize, Serialize};
use state::saved;

/// 主機裡的記憶體，和最後一次出現在匯流排上的值。
#[derive(Clone, Serialize, Deserialize)]
pub struct Bus {
    #[serde(with = "serde_big_array::BigArray")]
    pub ram: [u8; 2048],
    pub open: u8,
}

pub struct Emulator {
    pub cpu: Cpu,
    pub ppu: Ppu,
    pub apu: Apu,
    pub bus: Bus,
    pub cartridge: Cartridge,
    pub ctrl1: Controller,
    pub ctrl2: Controller,
    /// 這款遊戲的翻譯、數值調整和快速存讀
    pub(crate) game: Game,
    /// 不要聲音時省下混音的時間；遊戲本身跑起來完全一樣
    pub audio_enabled: bool,

    // ---- 時間 ----
    pub cycle: u64,
    /// 最早什麼時候要停下來看有沒有事
    check_at: u64,
    /// 畫面晶片最早什麼時候（幾點）會發生處理器要知道的事
    ppu_wake: u64,

    // ---- 中斷 ----
    /// 在哪個週期看到 NMI
    nmi_at: u64,
    /// IRQ 線從哪個週期開始拉著
    irq_at: u64,
    /// 線在這個週期結束時還拉著，下一個週期就放掉了
    irq_last: u64,
    /// CLI、SEI、PLP 結束時看的是舊的 I
    old_i: u8,
    old_i_at: u64,
    short_branch_at: u64,
    /// 跨頁的跳躍會看兩次
    long_branch_at: u64,
    branch_poll: u64,
    /// 剛進中斷時不看有沒有別的中斷
    no_poll_at: u64,

    // ---- 卡帶 ----
    timer: Timer,
    /// 照週期數時間的卡帶算到哪裡了
    mapper_at: u64,
    mapper_irq_at: u64,
    last_mapper_write: u64,

    // ---- DMA ----
    /// 處理器從這個週期起，一讀就會被擋下來
    halt_at: u64,
    oam_page: Option<u8>,
    /// 上一次 DMA 是在哪個週期結束的
    dma_end: u64,
    /// 寫進 $4016 的值，要到這個週期控制器才看得到
    pad_write: (u8, u64),
    /// 處理器正被 DMA 擋著；`seen` 是它停下來之前看到的匯流排
    halted: bool,
    seen: u8,
    /// 控制器上次是哪個週期被讀的：連續的週期只算讀一次
    pad_read_at: [u64; 2],
    pad_bit: [u8; 2],
}

saved!(MachineState from Emulator {
    cpu: Cpu, bus: Bus, ctrl1: Controller, ctrl2: Controller, cycle: u64,
    nmi_at: u64, irq_last: u64, old_i: u8, old_i_at: u64, short_branch_at: u64, long_branch_at: u64, branch_poll: u64,
    no_poll_at: u64, mapper_at: u64, mapper_irq_at: u64, last_mapper_write: u64,
    oam_page: Option<u8>, dma_end: u64, pad_write: (u8, u64), seen: u8, pad_read_at: [u64; 2], pad_bit: [u8; 2],
});

impl Emulator {
    pub fn new() -> Self {
        Emulator {
            cpu: Cpu::new(),
            ppu: Ppu::new(),
            apu: Apu::new(),
            bus: Bus { ram: [0; 2048], open: 0 },
            cartridge: Cartridge::new(),
            ctrl1: Controller::default(),
            ctrl2: Controller::default(),
            game: Game::default(),
            audio_enabled: true,
            cycle: 0,
            check_at: 0,
            ppu_wake: 0,
            nmi_at: NEVER,
            irq_at: NEVER,
            irq_last: NEVER,
            old_i: 0,
            old_i_at: NEVER,
            short_branch_at: NEVER,
            long_branch_at: NEVER,
            branch_poll: 0,
            no_poll_at: NEVER,
            timer: Timer::None,
            mapper_at: 0,
            mapper_irq_at: NEVER,
            last_mapper_write: NEVER,
            halt_at: NEVER,
            oam_page: None,
            dma_end: NEVER,
            pad_write: (0, NEVER),
            halted: false,
            seen: 0,
            pad_read_at: [NEVER; 2],
            pad_bit: [0; 2],
        }
    }

    pub fn load_rom(&mut self, data: &[u8]) -> bool {
        self.game = Game::default();
        self.ppu.set_text_provenance(false);
        self.cartridge.loaded = false;
        if !self.cartridge.load_rom(data) { return false; }
        self.game = Game::of(data, self.cartridge.header.mapper_id);
        self.ppu.set_chr(&self.cartridge.chr_data);
        self.apu.sound.extra_unit = match self.cartridge.mapper {
            // 多出來的聲道比主機的方波大聲多少：VRC6 差不多，但上下相反；
            // N163 每款卡帶的電阻不一樣，「快樂鼠」實測大 18.6 分貝（840 見 `N163::mixed`）
            Mapper::Vrc6(_) => -sound::PULSE_STEP,
            Mapper::N163(_) => 8.51 * 15.0 * sound::PULSE_STEP / (225.0 * 840.0),
            _ => 0.0,
        };
        self.reset();
        true
    }

    /// 重新開機。
    pub fn reset(&mut self) {
        self.game.text_observer.reset();
        self.cartridge.reset();
        self.timer = self.cartridge.mapper.timer();
        self.ppu.watch_a12 = self.timer == Timer::A12;
        self.bus = Bus { ram: [0; 2048], open: 0 };
        self.cycle = 0;
        self.ppu.clock = 0;
        self.ppu.reset();
        self.apu.power(0);
        self.install_windows();
        self.cpu = Cpu::new();
        self.nmi_at = NEVER;
        self.irq_at = NEVER;
        self.irq_last = NEVER;
        self.old_i_at = NEVER;
        self.short_branch_at = NEVER;
        self.mapper_at = 0;
        self.mapper_irq_at = NEVER;
        self.last_mapper_write = NEVER;
        self.oam_page = None;
        self.dma_end = NEVER;
        self.pad_write.1 = NEVER;
        self.pad_read_at = [NEVER; 2];
        self.write_profile_values(WriteTiming::Reset);
        // 晶片準備好之後才開始讀程式，前面幾個週期沒有事
        self.cycle = 7;
        let lo = self.rd(0xFFFC) as u16;
        self.cpu.pc = lo | (self.rd(0xFFFD) as u16) << 8;
        self.no_poll_at = self.cycle;
        self.replan();
    }

    /// 讀檔之後：把算得出來的東西重算一次。
    fn resume(&mut self) {
        self.halted = false;
        self.irq_at = self.apu.irq_at().min(self.mapper_irq_at);
        self.replan();
    }

    /// 執行一格：走到畫面畫完、VBlank 正要開始的地方。
    /// 遊戲多半在 VBlank 一開始讀按鍵，所以在這裡交出畫面、收按鍵，反應最快。
    pub fn frame(&mut self) {
        self.write_profile_values(WriteTiming::Frame);
        if self.game.watching() { self.frame_with(&mut Self::watch) } else { self.frame_with(&mut |_| false) }
    }

    /// 執行一格，每條指令之前先叫一次 `hook`；它回傳 `true` 表示這條指令它已經做完了。
    pub fn frame_with(&mut self, hook: &mut impl FnMut(&mut Self) -> bool) {
        if self.ppu.line >= 240 || self.ppu.line == ppu::PRE_LINE {
            // 準備線有時候會少一點，走完它才知道這一格多長
            let end = self.ppu.pre_line_end();
            self.run(end / 3 + 1, hook);
            self.sync_ppu(end);
        }
        let end = self.ppu.picture_end();
        self.run(end / 3 + 1, hook);
        self.sync_ppu(end);
        self.cartridge.mapper.run_sound(self.cycle, &mut self.apu.sound);
        self.apu.finish_frame(self.cycle);
        if !self.audio_enabled { self.apu.sound.take(); }
    }

    fn run(&mut self, until: u64, hook: &mut impl FnMut(&mut Self) -> bool) {
        while self.cycle < until {
            if self.cycle >= self.check_at { self.check(); }
            if !hook(self) { self.step(); }
        }
    }

    // ============================================================
    // 中斷和其他晶片的進度
    // ============================================================

    /// 狀況變了，之前算好的時間不能用，下一條指令前重算。
    fn replan(&mut self) {
        self.check_at = 0;
        self.ppu_wake = 0;
        self.update_halt();
    }

    /// I 旗標可能清掉了：本來不用管的 IRQ 要重新看。
    #[inline]
    fn unmask(&mut self) {
        self.check_at = 0;
        if self.timer == Timer::A12 { self.ppu_wake = 0; }
    }

    fn update_halt(&mut self) {
        self.halt_at = if self.oam_page.is_some() { 0 } else { self.apu.next_dma() };
    }

    /// 一條指令做完了：有中斷就進去，然後算好下次什麼時候再來看。
    fn check(&mut self) {
        self.update_events();
        if self.no_poll_at != self.cycle {
            let seen = if self.short_branch_at == self.cycle { self.branch_poll } else { self.cycle - 2 };
            let i = if self.old_i_at == self.cycle { self.old_i } else { self.cpu.status & cpu::I };
            let first = if self.long_branch_at == self.cycle { self.branch_poll } else { seen };
            if self.nmi_at <= seen || i == 0 && (self.irq_at <= seen || (first..=seen).contains(&self.irq_last)) {
                self.enter_interrupt(false);
                // 中斷做完後的第一條指令一定會執行，做完再看
                self.check_at = 0;
                return;
            }
        }
        self.schedule();
    }

    /// 把已經過去的週期裡發生的事都算進來。
    fn update_events(&mut self) {
        let now = self.cycle * 3 - 1;
        if now >= self.ppu_wake {
            self.sync_ppu(now);
            self.ppu_wake = 0;
        }
        let clear = self.apu.irq_clear();
        if clear < self.cycle && self.irq_at <= clear && self.mapper_irq_at == NEVER { self.irq_last = clear; }
        self.apu.run_to(self.cycle);
        self.run_mapper(self.cycle);
        self.irq_at = self.apu.irq_at().min(self.mapper_irq_at);
    }

    fn schedule(&mut self) {
        // 剛做完 CLI、SEI、PLP 或短跳躍時，看的不是現在的樣子，下一條指令再看一次
        let special = self.old_i_at == self.cycle || self.short_branch_at == self.cycle || self.no_poll_at == self.cycle;
        let masked = self.cpu.status & cpu::I != 0;
        let mut at = if special { self.cycle + 1 } else { NEVER };
        at = at.min(self.nmi_at.saturating_add(2));
        if !masked {
            let irq = self.irq_at
                .min(self.apu.next_irq())
                .min(self.mapper_at + self.cartridge.mapper.cycles_until_irq().saturating_sub(1));
            if irq != NEVER { at = at.min(irq.saturating_add(2)); }
        }
        if self.ppu_wake == 0 { self.ppu_wake = self.next_ppu_event(masked); }
        if self.ppu_wake != NEVER { at = at.min(self.ppu_wake / 3 + 2); }
        self.check_at = at.max(self.cycle + 1);
    }

    /// 畫面晶片下次可能發生的事：VBlank，或是卡帶要數的掃描線。
    fn next_ppu_event(&self, masked: bool) -> u64 {
        let mut wake = NEVER;
        if self.ppu.ctrl & 0x80 != 0 { wake = self.ppu.next_vblank(); }
        if self.timer == Timer::A12 && !masked && self.mapper_irq_at == NEVER {
            let rises = self.cartridge.mapper.rises_until_irq();
            if rises > 0 { wake = wake.min(self.ppu.next_a12_rise(rises)); }
        }
        wake
    }

    /// 讓畫面晶片走到 `clock`，發生的事記下來。
    fn sync_ppu(&mut self, clock: u64) {
        self.ppu.run_to(clock);
        self.ppu_events();
    }

    #[inline(always)]
    fn ppu_events(&mut self) {
        if self.ppu.vblank_at != 0 || !self.ppu.a12_rises.is_empty() { self.take_ppu_events(); }
    }

    #[cold]
    fn take_ppu_events(&mut self) {
        let vblank = std::mem::take(&mut self.ppu.vblank_at);
        if vblank != 0 && self.ppu.ctrl & 0x80 != 0 {
            self.nmi_at = self.nmi_at.min(vblank / 3);
            self.check_at = 0;
        }
        let mut rises = std::mem::take(&mut self.ppu.a12_rises);
        for clock in rises.drain(..) {
            self.cartridge.mapper.a12_rise();
            if self.mapper_irq_at == NEVER && self.cartridge.mapper.irq_line() {
                self.mapper_irq_at = (clock + 1) / 3;
                self.check_at = 0;
            }
        }
        self.ppu.a12_rises = rises;
    }

    /// 照 CPU 週期數時間的卡帶，補到 `cycle` 之前。
    fn run_mapper(&mut self, cycle: u64) {
        if self.timer != Timer::Cycles || cycle <= self.mapper_at { return; }
        let due = self.cartridge.mapper.cycles_until_irq();
        self.cartridge.mapper.run_cycles(cycle - self.mapper_at);
        if self.mapper_irq_at == NEVER && self.cartridge.mapper.irq_line() {
            self.mapper_irq_at = self.mapper_at + due.saturating_sub(1);
            self.check_at = 0;
        }
        self.mapper_at = cycle;
    }

    /// 做一件可能讓 IRQ 線放掉的事。線在前一個週期結束時還拉著的話要記得，
    /// 因為處理器看的可能正好是那一刻。
    fn change_irq<T>(&mut self, change: impl FnOnce(&mut Self) -> T) -> T {
        let before = self.apu.irq_at().min(self.mapper_irq_at);
        let result = change(self);
        self.update_irq();
        if before < self.cycle && self.irq_at > before { self.irq_last = self.cycle - 1; }
        result
    }

    fn update_irq(&mut self) {
        self.irq_at = self.apu.irq_at().min(self.mapper_irq_at);
        if self.cpu.status & cpu::I == 0 || self.old_i_at >= self.cycle { self.check_at = 0; }
    }

    // ============================================================
    // 記憶體
    // ============================================================

    /// 處理器讀一次，佔一個週期。用到的地方有四百多處，每處都展開的話核心會大很多。
    #[inline(never)]
    fn rd(&mut self, address: u16) -> u8 {
        if self.cycle >= self.halt_at { self.dma(address); }
        let value = if address < 0x2000 {
            self.bus.ram[address as usize & 0x7FF]
        } else if address >= 0x8000 {
            self.cartridge.program(address)
        } else {
            let value = self.read_io(address);
            self.cycle += 1;
            return value;
        };
        self.bus.open = value;
        self.cycle += 1;
        value
    }

    /// 處理器寫一次，佔一個週期。
    #[inline(never)]
    fn wr(&mut self, address: u16, value: u8) {
        self.bus.open = value;
        if address < 0x2000 { self.bus.ram[address as usize & 0x7FF] = value; } else { self.write_io(address, value); }
        self.cycle += 1;
    }

    /// 這個週期存取暫存器時，畫面走到第幾點。
    #[inline(always)]
    fn clock(&self) -> u64 { self.cycle * 3 + 1 }

    /// 讀 $2000-$7FFF（不佔時間，時間由呼叫的人加）。
    fn read_io(&mut self, address: u16) -> u8 {
        let value = match address {
            0x0000..=0x1FFF => self.bus.ram[address as usize & 0x7FF],
            0x2000..=0x3FFF => self.read_ppu(address),
            // 音源的狀態在晶片裡面，不會出現在外面的匯流排上
            0x4015 => {
                // DMA 搬的東西處理器自己沒看到
                let bus = if self.halted || self.dma_end == self.cycle { self.seen } else { self.bus.open };
                return self.read_apu(bus);
            }
            0x4016 | 0x4017 => self.bus.open & 0xE0 | self.read_pad(address),
            0x4000..=0x401F => self.bus.open,
            0x4020..=0x5FFF => {
                self.run_mapper(self.cycle + 1);
                self.cartridge.mapper.run_sound(self.cycle, &mut self.apu.sound);
                self.cartridge.mapper.read(address).unwrap_or(self.bus.open)
            }
            0x6000..=0x7FFF => self.cartridge.read_low(address, self.bus.open),
            _ => self.cartridge.program(address),
        };
        self.bus.open = value;
        value
    }

    fn read_ppu(&mut self, address: u16) -> u8 {
        let value = self.ppu.read(address, self.clock());
        self.ppu_events();
        match address & 7 {
            2 => {
                // 旗標剛設定就被讀掉，處理器來不及看到 NMI
                if self.nmi_at != NEVER && self.nmi_at >= self.cycle { self.nmi_at = NEVER; }
            }
            7 => self.ppu_changed(),
            _ => {}
        }
        value
    }

    /// 音源的狀態；第 5 位元沒有接，讀到的是匯流排上剩下的值。
    fn read_apu(&mut self, bus: u8) -> u8 {
        let value = self.apu.read_status(self.cycle);
        self.update_irq();
        value | bus & 0x20
    }

    /// 控制器：連續幾個週期都在讀同一個，它只會看到一次。
    fn read_pad(&mut self, address: u16) -> u8 {
        self.strobe_pads();
        let port = (address & 1) as usize;
        if self.pad_read_at[port] != self.cycle.wrapping_sub(1) {
            self.pad_bit[port] = if port == 0 { self.ctrl1.read() } else { self.ctrl2.read() };
        }
        self.pad_read_at[port] = self.cycle;
        self.pad_bit[port]
    }

    /// 寫進 $4016 的值，只有在「讀」的週期結束時才會送出去。
    fn strobe_pads(&mut self) {
        if self.cycle < self.pad_write.1 { return; }
        self.pad_write.1 = NEVER;
        self.ctrl1.write(self.pad_write.0);
        self.ctrl2.write(self.pad_write.0);
    }

    /// 碰過畫面暫存器後，卡帶下次數到掃描線的時間可能不一樣了。
    fn ppu_changed(&mut self) {
        if self.timer == Timer::A12 {
            self.ppu_wake = 0;
            if self.cpu.status & cpu::I == 0 { self.check_at = 0; }
        }
    }

    fn write_io(&mut self, address: u16, value: u8) {
        match address {
            0x2000..=0x3FFF => self.write_ppu(address, value),
            0x4014 => {
                self.oam_page = Some(value);
                self.update_halt();
            }
            0x4016 => {
                self.strobe_pads();
                self.pad_write = (value, self.cycle + 1 + (self.cycle & 1));
            }
            0x4000..=0x4017 => {
                self.change_irq(|nes| nes.apu.write(address, value, nes.cycle));
                self.update_halt();
            }
            0x4018..=0x401F => {}
            _ => {
                if address >= 0x6000 && address < 0x8000 { self.cartridge.write_low(address, value); }
                if address >= self.cartridge.mapper.registers_from() { self.write_mapper(address, value); }
            }
        }
    }

    fn write_ppu(&mut self, address: u16, value: u8) {
        if address & 7 != 0 {
            self.ppu.write(address, value, self.clock());
            self.ppu_events();
            return self.ppu_changed();
        }
        self.sync_ppu(self.clock());
        let before = self.ppu.ctrl & self.ppu.status & 0x80;
        self.ppu.write(address, value, self.clock());
        let after = self.ppu.ctrl & self.ppu.status & 0x80;
        if before == 0 && after != 0 {
            // 旗標正好要清掉的話，線一拉就放，處理器看不到
            if !self.ppu.vblank_ending() { self.nmi_at = self.nmi_at.min(self.cycle); }
        } else if before != 0 && after == 0 && self.nmi_at != NEVER && self.nmi_at >= self.cycle {
            self.nmi_at = NEVER;
        }
        self.ppu_wake = 0;
        self.check_at = 0;
    }

    fn write_mapper(&mut self, address: u16, value: u8) {
        let last = std::mem::replace(&mut self.last_mapper_write, self.cycle);
        if matches!(self.cartridge.mapper, Mapper::Mapper1(_)) && value & 0x80 == 0 && last == self.cycle.wrapping_sub(1) {
            // MMC1 一位一位收資料，緊接著的第二次寫入它來不及看
            return;
        }
        // 晶片在這個週期結束時才收下，所以這個週期照舊的設定數
        self.run_mapper(self.cycle + 1);
        if self.timer == Timer::A12 && address >= 0xC000 { self.sync_ppu(self.clock()); }
        self.cartridge.mapper.run_sound(self.cycle, &mut self.apu.sound);
        self.change_irq(|nes| {
            nes.cartridge.write_chip(address, value);
            if !nes.cartridge.mapper.irq_line() { nes.mapper_irq_at = NEVER; }
        });
        self.cartridge.mapper.run_sound(self.cycle + 1, &mut self.apu.sound);
        self.ppu_wake = 0;
        self.install_windows();
    }

    /// 卡帶換了哪一塊放在哪裡。畫面看得到的部分有變時，先把變之前的畫完。
    fn install_windows(&mut self) {
        self.cartridge.update_windows();
        let (banks, writable) = self.cartridge.picture_banks();
        let windows = self.ppu.windows(&banks);
        if self.ppu.same_windows(&windows, writable) { return; }
        self.sync_ppu(self.clock());
        self.ppu.set_windows(windows, writable);
    }

    // ============================================================
    // DMA：搬資料時處理器停下來
    // ============================================================

    /// 處理器正要讀 `address`，被擋下來。搬完才回去。
    fn dma(&mut self, address: u16) {
        let mut oam = None;
        if let Some(page) = self.oam_page.take() {
            if self.copy_oam_at_once(page, address) { return self.update_halt(); }
            oam = Some((page, 0u16, 0u8));
        }
        self.seen = self.bus.open;
        self.halted = true;
        let oam_halt = self.cycle;
        let mut dmc_halt = NEVER;
        loop {
            let get = self.cycle & 1 == 0;
            let mut stopped = false;
            if dmc_halt == NEVER && self.cycle >= self.apu.next_dma() {
                self.apu.run_to(self.cycle);
                match self.apu.take_abort() {
                    // 剛好在這之前停掉：只擋住一個週期；處理器正在寫的話連這個也沒有
                    Some(at) => stopped = at == self.cycle,
                    None if self.apu.next_dma() <= self.cycle => dmc_halt = self.cycle,
                    None => {}
                }
            }
            if oam.is_none() && dmc_halt == NEVER && !stopped { break; }

            if dmc_halt != NEVER && self.cycle >= dmc_halt + 2 && get {
                let value = self.dma_read(self.apu.dmc_address(), address);
                self.change_irq(|nes| nes.apu.dmc_byte(value, nes.cycle));
                dmc_halt = NEVER;
                self.cycle += 1;
                continue;
            }
            if let Some((page, index, value)) = &mut oam {
                if self.cycle > oam_halt && get == (*index & 1 == 0) {
                    if get {
                        let from = (*page as u16) << 8 | *index >> 1;
                        *value = self.dma_read(from, address);
                    } else {
                        self.bus.open = *value;
                        self.ppu.write(4, *value, self.clock());
                        self.ppu_events();
                    }
                    *index += 1;
                    if *index == 512 { oam = None; }
                    self.cycle += 1;
                    continue;
                }
            }
            // 沒事做的週期，處理器會一直重讀同一個位址
            if address < 0x8000 { self.read_io(address); }
            self.cycle += 1;
        }
        self.halted = false;
        self.dma_end = self.cycle;
        self.ppu_changed();
        self.update_halt();
    }

    /// 最常見的情形：搬精靈資料時沒有別的事，一次搬完。
    fn copy_oam_at_once(&mut self, page: u8, address: u16) -> bool {
        // 開始前停一個週期，之後要從可以讀的週期開始
        let cycles = 513 + (self.cycle + 1 & 1);
        if self.apu.next_dma() <= self.cycle + cycles || (0x2000..0x6000).contains(&address) { return false; }
        let from = (page as u16) << 8;
        let mut bytes = [0; 256];
        match page {
            0x00..=0x1F => bytes.copy_from_slice(&self.bus.ram[from as usize & 0x700..][..256]),
            0x60..=0x7F => for (index, byte) in bytes.iter_mut().enumerate() { *byte = self.cartridge.read_low(from | index as u16, self.bus.open); },
            0x80.. => for (index, byte) in bytes.iter_mut().enumerate() { *byte = self.cartridge.program(from | index as u16); },
            _ => return false,
        }
        let done = self.ppu.write_oam_page(&bytes, self.clock());
        self.ppu_events();
        if done {
            self.bus.open = bytes[255];
            self.cycle += cycles;
            self.dma_end = self.cycle;
            self.ppu_changed();
        }
        done
    }

    /// DMA 讀一個位元組。音源和控制器的暫存器看的是「處理器停在哪裡」加上 DMA 位址的低 5 位元。
    fn dma_read(&mut self, from: u16, halted: u16) -> u8 {
        let mut value = if from & 0xFFE0 == 0x4000 { self.bus.open } else { self.read_io(from) };
        if halted & 0xFFE0 == 0x4000 {
            match from & 0x1F {
                0x15 => {
                    // 音源的狀態在晶片裡面，外面的匯流排還是記憶體的值
                    self.bus.open = value;
                    return self.read_apu(value);
                }
                0x16 | 0x17 => value = value & 0xE0 | self.read_pad(from),
                _ => {}
            }
        }
        self.bus.open = value;
        value
    }

    // ============================================================
    // 給外面用的
    // ============================================================

    pub fn set_button(&mut self, controller: u8, button: u8, pressed: bool) {
        match controller {
            0 => self.ctrl1.set_button(button, pressed),
            1 => self.ctrl2.set_button(button, pressed),
            _ => {}
        }
    }

    pub fn get_frame_buffer_ptr(&self) -> *const u8 { self.ppu.frame_buffer.as_ptr() }
    pub fn get_frame_buffer_len(&self) -> usize { self.ppu.frame_buffer.len() }
    pub fn set_audio_sample_rate(&mut self, rate: f64) { self.apu.sound.set_rate(rate); }
    pub fn get_audio_buffer_ptr(&self) -> *const f32 { self.apu.sound.buffer.as_ptr() }
    pub fn get_audio_buffer_len(&self) -> usize { self.apu.sound.filled }
    pub fn consume_audio_samples(&mut self) -> usize { self.apu.sound.take() }
}
