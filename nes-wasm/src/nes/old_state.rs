// ============================================================
// 2026 年 12 月以前的 FC 存檔
// ============================================================
// 那時的核心把自己的結構整個寫進存檔，所以這裡的欄位順序就是檔案的排法，一個都不能動。
// 底線開頭的現在用不到。存檔的時間點也不一樣：以前是準備線的開頭，現在是畫面剛畫完。
//
// 展示間電視的示範片段（public/assets/room3d/tv）也是這種格式。
// ============================================================

use super::apu::{Dmc, Envelope, Length, Noise, Pulse, Triangle, DMC_PERIODS, NEVER};
use super::boards::Wiring;
use super::mappers::{Mapper, MirrorMode};
use super::Emulator;
use serde::Deserialize;
use serde_big_array::BigArray;

#[derive(Deserialize)]
pub(super) struct OldState {
    format: String,
    rom_sha256: String,
    cpu: OldCpu,
    ppu: OldPpu,
    apu: OldApu,
    bus: OldBus,
    cartridge: OldCartridge,
    /// 按著的鍵、還沒讀完的鍵、是不是鎖著
    ctrl1: (u8, u8, bool),
    ctrl2: (u8, u8, bool),
    _clock: u64,
    _audio_enabled: bool,
    _dmc_dma_address: Option<u16>,
    _dmc_dma_phase: u32,
}

#[derive(Deserialize)]
struct OldCpu {
    a: u8, x: u8, y: u8, sp: u8, pc: u16, status: u8,
    /// 已經做完的那條指令還要等幾個週期
    cycles: u8,
    _total_cycles: u64,
    nmi_pending: bool,
    _irq_pending: bool,
}

#[derive(Deserialize)]
struct OldPpu {
    ctrl: u8, mask: u8, status: u8, oam_addr: u8,
    v: u16, t: u16, fine_x: u8, write_latch: bool, data_buffer: u8,
    #[serde(with = "BigArray")]
    nametable: [u8; 2048],
    palette: [u8; 32],
    #[serde(with = "BigArray")]
    oam: [u8; 256],
    _secondary_oam: [u8; 32],
    scanline: i16, cycle: u16, _frame_complete: bool, odd_frame: bool,
    _background: ([u8; 4], [u16; 4]),
    _sprites: (u8, [u8; 8], [u8; 8], bool, bool),
    nmi_occurred: bool,
    _scanline_irq: bool,
    frame_buffer: Vec<u8>,
    _text: (Vec<u16>, Vec<u16>, bool, [u16; 3], u8),
    #[serde(with = "BigArray")]
    _text_generation: [u32; 2048],
    _text_cells: (Vec<u32>, [u32; 3], Vec<u32>, [u32; 3], Option<u32>),
    chr_data: Vec<u8>,
    _chr_ram: bool,
    _overlays: [(Vec<u8>, Vec<bool>); 2],
    _overlay_pages: Vec<(u16, u8, bool, Vec<(u64, u8)>)>,
    _mirror_mode: MirrorMode,
    _chr_banks: ([u32; 8], bool, u8),
}

#[derive(Deserialize)]
struct OldEnvelope { enabled: bool, looping: bool, start: bool, period: u8, divider: u8, decay: u8, _volume: u8 }

#[derive(Deserialize)]
struct OldPulse {
    enabled: bool, _channel: u8, duty: u8, phase: u8, period: u16, timer: u16,
    halt: bool, count: u8, envelope: OldEnvelope,
    sweep_enabled: bool, sweep_negate: bool, sweep_reload: bool, sweep_period: u8, sweep_shift: u8, sweep_divider: u8,
}

#[derive(Deserialize)]
struct OldApu {
    pulse: [OldPulse; 2],
    triangle: (bool, u16, u16, u8, bool, u8, u8, u8, bool),
    noise: (bool, u16, bool, u16, u16, bool, u8, OldEnvelope),
    dmc: OldDmc,
    five_step: bool, _frame_step: u8, frame_value: u16,
    no_irq: bool, frame_irq: bool, _irq_clear: [bool; 2],
    pending_write: Option<(u8, u8)>,
    _cycle: u64,
    _timeline: (u64, [u64; 5], [u8; 2], [i32; 2], u8, i32, u16, i32),
    _filter: (Vec<i32>, Vec<i32>, u64, u64, Vec<i32>, [i64; 5]),
    _rate: ([f64; 4], u32, Vec<f32>, u64, [f32; 8]),
    _read_request: Option<u16>,
    start_delay: u8, disable_delay: u8,
}

#[derive(Deserialize)]
struct OldDmc {
    _enabled: bool, irq_enabled: bool, looping: bool, rate: u8, _period: u16, timer: u16, level: u8,
    start: u16, size: u16, address: u16, left: u16, shift: u8, bits: u8, buffer: u8, empty: bool, silent: bool, irq: bool,
}

#[derive(Deserialize)]
struct OldBus {
    #[serde(with = "BigArray")]
    ram: [u8; 2048],
    dma_page: u8, dma_address: u8, _dma_data: u8, _dma_ready: bool,
    dma: bool, _dma_dummy: bool,
}

#[derive(Deserialize)]
struct OldCartridge {
    /// 標頭：程式幾塊、圖案幾塊、晶片編號、背景的排法、有沒有電池、有沒有訓練程式
    header: (u8, u8, u8, MirrorMode, bool, bool),
    prg_ram: Vec<u8>,
    chr_ram: bool,
    mapper: Mapper,
    _loaded: bool,
    _overlays: (Vec<u8>, Vec<bool>),
}

impl OldEnvelope {
    fn convert(&self) -> Envelope {
        let control = (self.looping as u8) << 5 | (!self.enabled as u8) << 4 | self.period & 15;
        Envelope { start: self.start, divider: self.divider, decay: self.decay, control }
    }
}

fn length(enabled: bool, halt: bool, count: u8) -> Length { Length { enabled, halt, count, ..Length::default() } }

impl OldState {
    /// 換成現在的樣子放進機器。不是這款遊戲的什麼都不動，回傳 `false`。
    pub(super) fn apply(mut self, nes: &mut Emulator) -> bool {
        let (header, ours) = (&self.cartridge.header, &nes.cartridge.header);
        let ppu = &self.ppu;
        if self.format != "NES-SAVE-1" || self.rom_sha256 != nes.game.sha256
            || (header.0, header.1, header.2) != (ours.prg_rom_banks, ours.chr_rom_banks, ours.mapper_id)
            || self.cartridge.prg_ram.len() != nes.cartridge.prg_ram.len()
            || self.cartridge.chr_ram != nes.cartridge.chr_ram
            || ppu.chr_data.len() != nes.ppu.chr().len() || ppu.frame_buffer.len() != nes.ppu.frame_buffer.len()
            || ppu.v > 0x7FFF || ppu.t > 0x7FFF || ppu.fine_x > 7
            || !(-1..=260).contains(&ppu.scanline) || ppu.cycle > 340 { return false; }

        // 兵蜂以前當成別的晶片，圖案編號沒有記下來；遊戲寫的是 $6000，那時當成記憶體留著
        if let (Mapper::J87(_), Mapper::Mapper3(_)) = (&nes.cartridge.mapper, &self.cartridge.mapper) {
            let mut chip = nes.cartridge.mapper.clone();
            chip.write(0x6000, self.cartridge.prg_ram[0]);
            self.cartridge.mapper = chip;
        }
        if !self.cartridge.mapper.same_kind(&nes.cartridge.mapper) { return false; }

        // 沒有對應的都是剛開機的樣子
        nes.reset();
        let now = 1 << 17;
        nes.cycle = now + self.cpu.cycles as u64;
        nes.cpu = super::cpu::Cpu {
            a: self.cpu.a, x: self.cpu.x, y: self.cpu.y, sp: self.cpu.sp, pc: self.cpu.pc, status: self.cpu.status,
        };
        nes.bus.ram = self.bus.ram;
        for (ours, (_, shift, strobe)) in [(&mut nes.ctrl1, self.ctrl1), (&mut nes.ctrl2, self.ctrl2)] {
            (ours.shift, ours.strobe) = (shift, strobe);
        }
        if self.cpu.nmi_pending || self.ppu.nmi_occurred { nes.nmi_at = now; }
        let (mirror, shown) = (self.cartridge.header.3, self.ppu.t as usize >> 10 & 3);
        self.cartridge.restore(nes, &mut self.ppu.chr_data);
        self.ppu.restore(nes, now);
        if mirror != nes.cartridge.mirror {
            // 標頭把排法寫反的遊戲以前照錯的跑：兩頁都放當時看到的那一頁，畫面就和存檔時一樣
            let page = if mirror == MirrorMode::Vertical { shown & 1 } else { shown >> 1 } * 0x400;
            nes.ppu.nametable_mut().copy_within(page..page + 0x400, 0x400 - page);
        }
        self.apu.restore(nes, now);
        if self.bus.dma { self.bus.finish_dma(nes); }
        if nes.cartridge.mapper.irq_line() { nes.mapper_irq_at = now; }
        nes.mapper_at = now;
        let state = nes.state();
        nes.restore(state)
    }
}

impl OldBus {
    /// 精靈搬到一半：剩下的一次搬完，處理器晚一點再開始。
    fn finish_dma(&self, nes: &mut Emulator) {
        for index in self.dma_address as u16..256 {
            let from = (self.dma_page as u16) << 8 | index;
            nes.ppu.oam[index as usize] = match from {
                0x0000..=0x1FFF => nes.bus.ram[from as usize & 0x7FF],
                0x8000.. => nes.cartridge.program(from),
                _ => nes.cartridge.read_low(from, 0),
            };
            nes.cycle += 2;
        }
    }
}

impl OldCartridge {
    fn restore(mut self, nes: &mut Emulator, patterns: &mut [u8]) {
        if let Mapper::Mapper1(chip) = &mut self.mapper {
            // 更早的核心只有一塊 4KB 的圖案 RAM。兩塊放一樣的東西，就和存檔當時看到的相同；
            // 不補的話背景是空的，伊蘇國會一直等狀態列畫出來，整個停住
            let two_banks = chip.control & 0x80 != 0;
            chip.control &= 0x1F;
            if self.chr_ram && !two_banks && chip.control & 0x10 != 0 { patterns.copy_within(0..0x1000, 0x1000); }
        }
        let cartridge = &mut nes.cartridge;
        cartridge.mapper = self.mapper;
        // 沒有晶片的排法焊死在卡帶上，不會變
        if !matches!(cartridge.mapper, Mapper::Mapper0(_)) { cartridge.mirror = self.header.3; }
        // 以前還不會 EEPROM，那幾款遊戲這塊記憶體裡的不是真的存檔
        if !matches!(cartridge.wiring, Wiring::Eeprom(_)) {
            cartridge.prg_ram = self.prg_ram;
            cartridge.ram_used = true;
        }
        cartridge.update_windows();
    }
}

impl OldPpu {
    fn restore(self, nes: &mut Emulator, now: u64) {
        let ppu = &mut nes.ppu;
        (ppu.ctrl, ppu.mask, ppu.status) = (self.ctrl, self.mask, self.status & 0xE0);
        (ppu.v, ppu.t, ppu.fine_x, ppu.write_latch) = (self.v, self.t, self.fine_x, self.write_latch);
        (ppu.oam_addr, ppu.data_buffer) = (self.oam_addr, self.data_buffer);
        (ppu.palette, ppu.oam) = (self.palette, self.oam);
        (ppu.line, ppu.dot, ppu.odd_frame) = (self.scanline, self.cycle, self.odd_frame);
        ppu.clock = now * 3;
        ppu.nametable_mut()[..2048].copy_from_slice(&self.nametable);
        ppu.restore_chr(0, &self.chr_data);
        ppu.frame_buffer = self.frame_buffer;
    }
}

impl OldApu {
    fn restore(self, nes: &mut Emulator, now: u64) {
        let apu = &mut nes.apu;
        apu.power(now);
        for (index, old) in self.pulse.iter().enumerate() {
            let mut pulse = Pulse {
                duty: old.duty & 3,
                phase: old.phase & 7,
                period: old.period & 0x7FF,
                next: now + old.timer as u64 * 2 + 1,
                envelope: old.envelope.convert(),
                length: length(old.enabled, old.halt, old.count),
                sweep: (old.sweep_enabled as u8) << 7 | (old.sweep_period & 7) << 4
                    | (old.sweep_negate as u8) << 3 | old.sweep_shift & 7,
                sweep_divider: old.sweep_divider,
                sweep_reload: old.sweep_reload,
                level: 0,
            };
            pulse.level = pulse.output(index == 1);
            apu.pulse[index] = pulse;
        }

        let (enabled, period, timer, step, halt, count, linear, reload, linear_reload) = self.triangle;
        apu.triangle = Triangle {
            step: step & 31,
            period: period & 0x7FF,
            next: now + timer as u64 + 1,
            length: length(enabled, halt, count),
            control: (halt as u8) << 7 | reload & 0x7F,
            linear,
            linear_reload,
            level: 0,
        };
        apu.triangle.level = apu.triangle.shape() * 2;

        let (enabled, shift, short, period, timer, halt, count, envelope) = self.noise;
        apu.noise = Noise {
            shift: shift.max(1),
            short,
            period: period.max(4),
            next: now + timer as u64 + 1,
            envelope: envelope.convert(),
            length: length(enabled, halt, count),
            level: 0,
        };

        let dmc = self.dmc;
        let left = if self.disable_delay > 0 { 0 } else { dmc.left };
        apu.dmc = Dmc {
            control: (dmc.irq_enabled as u8) << 7 | (dmc.looping as u8) << 6 | dmc.rate & 15,
            period: DMC_PERIODS[dmc.rate as usize & 15],
            next: now + dmc.timer as u64 + 1,
            level: dmc.level & 0x7F,
            shift: dmc.shift,
            bits: dmc.bits.clamp(1, 8),
            silent: dmc.silent,
            buffer: (!dmc.empty).then_some(dmc.buffer),
            start: (dmc.start >> 6) as u8,
            size: (dmc.size >> 4) as u8,
            address: dmc.address | 0x8000,
            last_address: dmc.address | 0x8000,
            left,
            request: if left > 0 && dmc.empty { now + self.start_delay as u64 } else { NEVER },
            ready_at: now,
            irq_at: if dmc.irq { now } else { NEVER },
            ..Dmc::new()
        };
        apu.place_frame_counter(now, self.five_step, self.no_irq, self.frame_value as u64);
        apu.flag = self.frame_irq;
        apu.irq_at = if self.frame_irq { now } else { NEVER };
        if let Some((value, delay)) = self.pending_write {
            apu.next_five = value & 0x80 != 0;
            apu.no_irq = value & 0x40 != 0;
            apu.reset_at = now + delay as u64;
        }
    }
}
