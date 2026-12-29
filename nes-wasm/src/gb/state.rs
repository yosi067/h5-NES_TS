// ============================================================
// Game Boy 存檔
// ============================================================
// 兩段接在一起：
//   1. GBSW 第 1 版：核心改寫前就有的欄位。玩家手上有很多，順序和長度一個位元組都不能變。
//      舊核心讀到這裡就停，所以新存檔它也讀得懂。
//   2. 尾巴（GBX1）：改寫後才有的細節（線畫到哪、聲音播到哪…），有它才能接得一點不差。
//      沒有尾巴、或尾巴壞掉，就從存檔那條掃描線的開頭接著跑。
// 尾巴的欄位只列一次（各個 walk），存和讀都照同一份走，順序不可能不一致。
// 時間都記成「離現在幾 T」；存之前先把所有硬體補到現在，同一個狀態存出來就一定一樣。
// ============================================================

use super::apu::{Apu, Envelope};
use super::bus::DMA_LENGTH;
use super::cartridge::{Cartridge, Clock, SECOND};
use super::cpu::{A, F};
use super::emulator::{GbEmulator, Mode};
use super::joypad::Joypad;
use super::mixer::{Mixer, ONE, TAPS};
use super::pixels::{Pipe, Stage};
use super::ppu::{Dma, Ppu, Step, FRAME, LINE, NO_LINE};
use super::timer::{Timer, NEVER};

const MAGIC: &[u8] = b"GBSW\x01";
const TAIL: &[u8] = b"GBX1";

enum Tape<'a> {
    Save(Vec<u8>),
    /// 還沒讀的部分；到目前為止有沒有問題
    Load(&'a [u8], bool),
}

impl Tape<'_> {
    fn check(&mut self, good: bool) {
        if let Tape::Load(_, ok) = self {
            *ok &= good;
        }
    }

    fn bytes(&mut self, v: &mut [u8]) {
        match self {
            Tape::Save(out) => out.extend_from_slice(v),
            Tape::Load(rest, ok) => match rest.split_at_checked(v.len()) {
                Some((head, tail)) => {
                    v.copy_from_slice(head);
                    *rest = tail;
                }
                None => *ok = false,
            },
        }
    }

    fn long(&mut self, v: u32) -> u32 {
        let mut b = v.to_le_bytes();
        self.bytes(&mut b);
        u32::from_le_bytes(b)
    }

    fn flags<const N: usize>(&mut self, all: [&mut bool; N]) {
        for v in all {
            let mut b = *v as u8;
            self.bytes(std::slice::from_mut(&mut b));
            self.check(b < 2);
            *v = b != 0;
        }
    }

    /// 值和它的上限；超出範圍的存檔不能收，不然跑到一半會當掉
    fn bytes_up_to<const N: usize>(&mut self, all: [(&mut u8, u8); N]) {
        for (v, max) in all {
            self.bytes(std::slice::from_mut(v));
            self.check(*v <= max);
        }
    }

    fn words_up_to<const N: usize>(&mut self, all: [(&mut u16, u16); N]) {
        for (v, max) in all {
            let mut b = v.to_le_bytes();
            self.bytes(&mut b);
            *v = u16::from_le_bytes(b);
            self.check(*v <= max);
        }
    }

    /// 列舉用編號存
    fn choice<T>(&mut self, v: T, number: u8, from: fn(u8) -> Option<T>) -> T {
        let mut b = number;
        self.bytes(std::slice::from_mut(&mut b));
        let known = from(b);
        self.check(known.is_some());
        known.unwrap_or(v)
    }

    /// 時間，最多比 now 早 past、晚 future
    fn time(&mut self, t: &mut u64, now: u64, past: u64, future: u64) {
        self.maybe_time(t, now, past, future);
        if *t == NEVER {
            *t = now;
            self.check(false);
        }
    }

    /// 也可能是「不會發生」，用一個不可能的距離代表
    fn maybe_time(&mut self, t: &mut u64, now: u64, past: u64, future: u64) {
        let away = if *t == NEVER { i32::MAX } else { t.wrapping_sub(now) as i32 };
        let away = self.long(away as u32) as i32;
        if away == i32::MAX {
            *t = NEVER;
        } else {
            self.check(away as i64 >= -(past as i64) && away as i64 <= future as i64);
            *t = now.wrapping_add_signed(away as i64);
        }
    }
}

/// 照順序讀第一段
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        let (head, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(head)
    }
    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.bytes(N)?.try_into().ok()
    }
    fn u8(&mut self) -> Option<u8> {
        self.array::<1>().map(|b| b[0])
    }
    fn u16(&mut self) -> Option<u16> {
        self.array().map(u16::from_le_bytes)
    }
    fn u32(&mut self) -> Option<u32> {
        self.array().map(u32::from_le_bytes)
    }
}

impl GbEmulator {
    pub fn export_save_state(&self) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        self.export_state_binary().iter().flat_map(|b| [HEX[(b >> 4) as usize] as char, HEX[(b & 15) as usize] as char]).collect()
    }

    pub fn import_save_state(&mut self, hex: &str) -> bool {
        let digit = |c: u8| (c as char).to_digit(16);
        let bytes: Option<Vec<u8>> = hex.as_bytes().chunks(2).map(|p| Some((digit(p[0])? << 4 | digit(*p.get(1)?)?) as u8)).collect();
        bytes.is_some_and(|b| self.import_state_binary(&b))
    }

    pub fn export_state_binary(&self) -> Vec<u8> {
        let mut m = self.clone();
        m.catch_up();
        let mut out = Vec::with_capacity(0x5000 + m.cartridge.ram.len());
        m.write_fields(&mut out);
        out.extend_from_slice(TAIL);
        let mut tape = Tape::Save(out);
        m.walk(&mut tape);
        match tape {
            Tape::Save(out) => out,
            Tape::Load(..) => unreachable!(),
        }
    }

    /// 讀不成就完全不動，正在玩的遊戲不受影響
    pub fn import_state_binary(&mut self, bytes: &[u8]) -> bool {
        let mut m = self.clone();
        m.catch_up();
        let mut reader = Reader(bytes);
        let Some((line, dot)) = m.read_fields(&mut reader) else { return false };
        let exact = reader.0.strip_prefix(TAIL).and_then(|tail| m.read_tail(tail));
        let mut m = exact.unwrap_or_else(|| {
            m.resume(line, dot);
            m
        });
        m.cartridge.remap();
        m.alarm = 0;
        m.ppu.vram_free = 0;
        m.ppu.always_dots = self.ppu.always_dots;
        *self = m;
        true
    }

    /// 所有硬體都補到現在，也把不影響結果的舊數字清掉
    fn catch_up(&mut self) {
        let t = self.now;
        self.sync(t);
        self.ppu.scan(t);
        self.ppu.run_dma(t);
        self.apu.run(t, self.timer.base);
        self.apu.mixer.flush(t);
        if let Some(clock) = &mut self.cartridge.clock {
            clock.run(t);
        }
        if self.timer.reload != t {
            self.timer.reload = NEVER;
        }
        let ppu = &mut self.ppu;
        if ppu.step != Step::Dots {
            ppu.pipe.window_tile = 0;
            // 剛畫完的線，最後抓的圖塊還會影響接下來的 1 T；其他時候沒有人看
            ppu.pipe.upper_tile = ppu.step == Step::HblankIrq && ppu.last_tile_is_upper();
        }
        if ppu.step == Step::Off {
            ppu.start = t;
        }
        // DMA 跟著 CPU 停住的時候，停多久都一樣
        if ppu.dma.paused < t {
            ppu.dma.start += t - ppu.dma.paused;
            ppu.dma.paused = t;
        }
    }

    // ===== 第一段 =====

    fn write_fields(&self, out: &mut Vec<u8>) {
        let (ppu, cart) = (&self.ppu, &self.cartridge);
        let [b, c, d, e, h, l, f, a] = self.regs;
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&[a, f, b, c, d, e, h, l]);
        out.extend_from_slice(&self.sp.to_le_bytes());
        out.extend_from_slice(&self.pc.to_le_bytes());
        out.extend_from_slice(&[self.ime as u8, (self.mode != Mode::Run) as u8]);
        out.extend_from_slice(&self.wram[..]);
        out.extend_from_slice(&self.hram);
        out.extend_from_slice(&[self.ie, self.iflag]);
        // 舊核心一條線固定 80、172、204 點，而且比真的早 4 點開始
        let dot = if ppu.step == Step::Off { 0 } else { (self.now - ppu.start).saturating_sub(4).min(LINE - 1) as u32 };
        let mode = match (ppu.step, ppu.line, dot) {
            (Step::Off, ..) => 0,
            (_, 144.., _) => 1,
            (_, _, 0..80) => 2,
            (_, _, 80..252) => 3,
            _ => 0,
        };
        let stat = ppu.stat | (ppu.line == ppu.lyc) as u8 * 4 | mode;
        out.extend_from_slice(&[ppu.lcdc, stat, ppu.scy, ppu.scx, ppu.line, ppu.lyc, ppu.bgp, ppu.obp[0], ppu.obp[1], ppu.wy, ppu.wx, mode]);
        out.extend_from_slice(&dot.to_le_bytes());
        out.extend_from_slice(&ppu.vram[..]);
        out.extend_from_slice(&ppu.oam);
        out.extend_from_slice(&self.timer.counter(self.now).to_le_bytes());
        out.extend_from_slice(&[self.timer.tima, self.timer.tma, self.timer.tac]);
        out.extend_from_slice(&(cart.ram.len() as u32).to_le_bytes());
        out.extend_from_slice(&cart.ram);
        out.push(cart.ram_enabled as u8);
        out.extend_from_slice(&cart.rom_bank.to_le_bytes());
        // 舊核心的 MBC3 把時鐘的登錄值編成 0–4
        out.extend_from_slice(&[cart.ram_bank & if cart.is_mbc3() { 7 } else { 15 }, cart.banking_mode]);
    }

    /// 回傳存檔當時在第幾條線、第幾點
    fn read_fields(&mut self, r: &mut Reader) -> Option<(u8, u32)> {
        if r.bytes(MAGIC.len())? != MAGIC {
            return None;
        }
        let [a, f, b, c, d, e, h, l] = r.array()?;
        self.regs = [b, c, d, e, h, l, 0, 0];
        (self.regs[F], self.regs[A]) = (f & 0xF0, a);
        (self.sp, self.pc) = (r.u16()?, r.u16()?);
        self.ime = r.u8()? != 0;
        self.mode = if r.u8()? != 0 { Mode::Halt } else { Mode::Run };
        (self.ei_guard, self.halt_bug) = (false, false);
        self.wram.copy_from_slice(r.bytes(0x2000)?);
        self.hram = r.array()?;
        (self.ie, self.iflag) = (r.u8()?, r.u8()? & 0x1F);

        let ppu = &mut self.ppu;
        let line;
        (ppu.lcdc, ppu.stat, ppu.scy, ppu.scx, line) = (r.u8()?, r.u8()? & 0x78, r.u8()?, r.u8()?, r.u8()?);
        (ppu.lyc, ppu.bgp, ppu.obp, ppu.wy, ppu.wx) = (r.u8()?, r.u8()?, r.array()?, r.u8()?, r.u8()?);
        r.u8()?;
        let dot = r.u32()?;
        ppu.vram.copy_from_slice(r.bytes(0x2000)?);
        ppu.oam = r.array()?;

        self.timer = Timer::new(self.now - (r.u16()? & !3) as u64, self.now);
        (self.timer.tima, self.timer.tma, self.timer.tac) = (r.u8()?, r.u8()?, r.u8()? & 7);

        let cart = &mut self.cartridge;
        let count = r.u32()? as usize;
        let ram = r.bytes(count)?;
        if ram.len() == cart.ram.len() {
            cart.ram.copy_from_slice(ram);
        }
        cart.ram_enabled = r.u8()? != 0;
        cart.rom_bank = r.u16()? & 0x1FF;
        cart.ram_bank = r.u8()? & 15;
        // 舊核心沒有這個欄位也照收
        cart.banking_mode = r.u8().unwrap_or(cart.banking_mode) & 1;
        Some((line, dot))
    }

    /// 舊存檔：沒記的都當成剛開始的樣子。聲音晶片維持現狀，遊戲放下一個音就會自己接上。
    fn resume(&mut self, line: u8, dot: u32) {
        if self.cartridge.is_mbc3() && self.cartridge.ram_bank == 4 {
            self.cartridge.ram_bank = 12;
        }
        self.apu.wake();
        self.dma_end = 0;
        self.frame_end = self.now;
        self.ppu.resume(line.min(153), dot, self.now);
    }

    // ===== 尾巴 =====

    fn read_tail(&self, bytes: &[u8]) -> Option<GbEmulator> {
        let mut m = self.clone();
        let mut tape = Tape::Load(bytes, true);
        m.walk(&mut tape);
        matches!(tape, Tape::Load(_, true)).then_some(m)
    }

    fn walk(&mut self, tape: &mut Tape) {
        let now = self.now;
        tape.flags([&mut self.ei_guard, &mut self.halt_bug]);
        self.mode = tape.choice(self.mode, self.mode as u8, Mode::from_u8);
        tape.time(&mut self.frame_end, now, FRAME * 2, 0);
        self.timer.walk(tape, now);
        self.joypad.walk(tape, now);
        self.ppu.walk(tape, now);
        self.dma_end = if self.ppu.dma.active() { self.ppu.dma.start + DMA_LENGTH } else { 0 };
        self.apu.walk(tape, now);
        self.cartridge.walk(tape, now);
    }
}

impl Timer {
    fn walk(&mut self, tape: &mut Tape, now: u64) {
        tape.maybe_time(&mut self.overflow, now, 3, 0);
        tape.maybe_time(&mut self.reload, now, 0, 0);
        tape.bytes_up_to([(&mut self.sb, 255), (&mut self.sc, 255), (&mut self.serial_bits, 7)]);
        tape.flags([&mut self.serial_high]);
    }
}

impl Joypad {
    fn walk(&mut self, tape: &mut Tape, now: u64) {
        tape.bytes_up_to([(&mut self.buttons, 255), (&mut self.select, 0x30), (&mut self.wired, 0x30), (&mut self.lines, 15)]);
        tape.maybe_time(&mut self.settle, now, 0, 24);
    }
}

impl Cartridge {
    fn walk(&mut self, tape: &mut Tape, now: u64) {
        let m = &mut self.mmm01;
        tape.flags([&mut m.locked, &mut m.multiplex, &mut m.mode_fixed]);
        tape.bytes_up_to([(&mut m.rom_mid, 3), (&mut m.rom_high, 3), (&mut m.ram_high, 3), (&mut m.rom_mask, 15), (&mut m.ram_mask, 3)]);
        tape.bytes_up_to([(&mut self.ram_bank, 15)]);
        let mut clock = self.clock.clone().unwrap_or_default();
        for (v, mask) in clock.live.iter_mut().chain(&mut clock.latched).zip(Clock::MASK.into_iter().cycle()) {
            tape.bytes(std::slice::from_mut(v));
            *v &= mask;
        }
        clock.fraction = tape.long(clock.fraction as u32) as u64;
        tape.check(clock.fraction < SECOND);
        clock.synced = now;
        if self.clock.is_some() {
            self.clock = Some(clock);
        }
    }
}

impl Ppu {
    /// 從那條線的開頭重新走到存檔的那一點
    fn resume(&mut self, line: u8, dot: u32, now: u64) {
        self.dma = Dma { source: self.dma.source, ..Dma::new() };
        self.pipe = Pipe::new();
        self.first_frame = false;
        if self.lcdc & 0x80 == 0 {
            self.turn_off();
        } else {
            // 剛進 VBlank 存的：中斷已經記在 IF 裡，所以從它後面接，不能再來一次
            let offset = (dot as u64 & !3).min(LINE - 8) + if line == 144 { 8 } else { 4 };
            // 沒記視窗畫到第幾行，當成從 WY 那條線起每一條都有畫
            self.window_armed = line < 144 && self.lcdc & 0x20 != 0 && self.wy < line;
            self.window_line = if self.window_armed { line - self.wy - 1 } else { NO_LINE };
            self.enter_line(line, now - offset, now);
        }
        self.irq = 0;
        self.finished = None;
    }

    /// 這一格已經畫好、但還沒拿去顯示的有幾條線
    fn drawn_rows(&self) -> usize {
        match self.step {
            _ if self.finished.is_some() => 144,
            Step::Off | Step::FirstLine | Step::FirstLock | Step::FirstDraw => 0,
            Step::LineStart | Step::HblankIrq | Step::VblankLine if self.line < 144 => self.line as usize + 1,
            _ if self.line < 144 => self.line as usize,
            Step::VblankLy | Step::VblankScan | Step::VblankCompare | Step::Vblank if self.line == 144 => 144,
            _ => 0,
        }
    }

    /// 這一步會不會出現在這條線上
    fn possible(&self) -> bool {
        let lines = match self.step {
            Step::Off => return self.lcdc & 0x80 == 0 && self.next == NEVER,
            // 開螢幕的那次寫入一結束就走過了
            Step::FirstLine => return false,
            Step::FirstLock | Step::FirstDraw => 0..=0,
            Step::LineStart if self.line == 153 => 153..=153,
            Step::LineStart => 0..=142,
            Step::ReadLy | Step::Scan | Step::ScanEnd | Step::Draw | Step::Pixels | Step::Planned | Step::Dots | Step::HblankIrq => 0..=143,
            Step::VblankLine => 143..=151,
            Step::VblankLy | Step::VblankCompare => 144..=152,
            Step::VblankScan | Step::Vblank => 144..=144,
            Step::LastLine => 152..=152,
            Step::LastLy | Step::LastZero | Step::LastNone | Step::LastCompare => 153..=153,
        };
        lines.contains(&self.line) && self.lcdc & 0x80 != 0 && self.next != NEVER
    }

    fn walk(&mut self, tape: &mut Tape, now: u64) {
        self.step = tape.choice(self.step, self.step as u8, Step::from_u8);
        tape.bytes_up_to([(&mut self.line, 153), (&mut self.ly, 153), (&mut self.compare, 255), (&mut self.mode, 3), (&mut self.source, 0x38)]);
        tape.time(&mut self.start, now, LINE, 0);
        tape.maybe_time(&mut self.next, now, 0, LINE);
        tape.flags([&mut self.lyc_match, &mut self.lyc_line, &mut self.stat_line, &mut self.window_armed, &mut self.first_frame]);
        tape.flags([&mut self.oam_read_locked, &mut self.oam_write_locked, &mut self.vram_read_locked, &mut self.vram_write_locked]);
        tape.bytes_up_to([(&mut self.window_line, 255), (&mut self.scanned, 40), (&mut self.sprite_count, 10)]);
        for s in &mut self.sprites[..self.sprite_count.min(10) as usize] {
            tape.bytes_up_to([(&mut s.x, 255), (&mut s.y, 255), (&mut s.index, 39)]);
        }
        tape.bytes(&mut self.bus);
        let mut finished = self.finished.unwrap_or(NEVER);
        tape.maybe_time(&mut finished, now, FRAME, 0);
        self.finished = (finished != NEVER).then_some(finished);
        // 存檔之前都補到現在了，所以下一個物件不可能在過去
        tape.check(self.possible() && (self.scanned == 40 || self.step == Step::LineStart || self.next_scan() >= now));

        let dma = &mut self.dma;
        tape.bytes_up_to([(&mut dma.source, 255), (&mut dma.steps, Dma::STEPS)]);
        if dma.active() {
            tape.time(&mut dma.start, now, DMA_LENGTH, 0);
            tape.maybe_time(&mut dma.paused, now, 0, 4);
            let mut leftover = dma.leftover.unwrap_or(255);
            tape.bytes_up_to([(&mut leftover, 255)]);
            dma.leftover = (leftover < 160).then_some(leftover);
            tape.bytes(&mut dma.data);
        } else {
            (dma.paused, dma.leftover) = (NEVER, None);
        }

        let rows = self.drawn_rows();
        for row in &mut self.rows[..rows] {
            tape.bytes(row);
        }
        match self.step {
            Step::Planned => {
                tape.time(&mut self.draw_start, now, LINE, 0);
                // 前面就有問題的存檔不會用，也不能拿來算
                if let Tape::Load(_, true) = tape {
                    self.plan_again(now);
                }
            }
            Step::Dots => self.pipe.walk_dots(tape, self.sprite_count),
            // 最後抓的圖塊在哪裡存檔裡有，不用再走一次
            Step::HblankIrq => self.pipe.drawn = 160,
            _ => {}
        }
        let p = &mut self.pipe;
        tape.flags([&mut p.window, &mut p.window_next, &mut p.upper_tile]);
        tape.bytes_up_to([(&mut p.window_tile, 31)]);
        p.wx_changed = false;
    }

    /// 整條一次畫的線不用記細節：暫存器沒變過，重新算一次就好
    fn plan_again(&mut self, now: u64) {
        self.step = Step::Pixels;
        self.next = self.draw_start.min(now);
        self.pipe.window_next = false;
        self.run(now);
    }
}

impl Pipe {
    fn walk_dots(&mut self, tape: &mut Tape, sprites: u8) {
        self.stage = tape.choice(self.stage, self.stage as u8, Stage::from_u8);
        let mut position = (self.position + 16) as u8;
        tape.bytes_up_to([(&mut position, 176), (&mut self.drawn, 160), (&mut self.sprite, 10), (&mut self.tile, 255)]);
        self.position = position as i16 - 16;
        tape.bytes_up_to([(&mut self.back_len, 8), (&mut self.fetch, 6)]);
        tape.bytes(&mut self.back);
        tape.bytes(&mut self.front);
        tape.bytes(&mut self.data);
        tape.bytes_up_to([(&mut self.column, 168)]);
        tape.flags([&mut self.window_starting, &mut self.blank_next, &mut self.no_blank_pixel, &mut self.fetching_sprite]);
        tape.bytes(&mut self.sprite_data);
        // 還沒畫到的地方是前一條線留下來的，不存
        let drawn = self.drawn.min(160) as usize;
        self.shades[drawn..].fill(0);
        tape.bytes(&mut self.shades[..drawn]);
        tape.check(self.shades.iter().all(|s| *s < 4));
        let busy = matches!(self.stage, Stage::SpriteAttributes | Stage::SpriteLow | Stage::SpriteKept | Stage::SpriteHigh);
        tape.check(!busy || self.sprite < sprites);
    }
}

impl Envelope {
    fn walk(&mut self, tape: &mut Tape) {
        tape.bytes_up_to([(&mut self.volume, 15), (&mut self.timer, 7)]);
        tape.flags([&mut self.clock, &mut self.ending, &mut self.locked]);
    }
}

impl Apu {
    /// 沒有聲音資料的舊存檔：晶片關著、或還是開機的樣子，就先把左右聲道和音量都打開
    fn wake(&mut self) {
        if !self.on {
            self.write(0xFF26, 0x80, 0, 0);
        }
        if self.regs[0x25] == 0xF3 || self.regs[0x25] == 0 {
            self.write(0xFF24, 0x77, 0, 0);
            self.write(0xFF25, 0xFF, 0, 0);
        }
    }

    fn walk(&mut self, tape: &mut Tape, now: u64) {
        self.synced = now;
        tape.flags([&mut self.on]);
        tape.bytes(&mut self.regs[0x10..]);
        tape.bytes_up_to([(&mut self.sequence, 7), (&mut self.skip, 2)]);
        for p in &mut self.pulse {
            tape.flags([&mut p.active, &mut p.clocked, &mut p.high, &mut p.silent, &mut p.stepped, &mut p.reloaded, &mut p.length_on]);
            tape.words_up_to([(&mut p.frequency, 0x7FF), (&mut p.timer, 0x802), (&mut p.length, 64)]);
            tape.bytes_up_to([(&mut p.phase, 7)]);
            p.envelope.walk(tape);
        }
        let s = &mut self.sweep;
        tape.bytes_up_to([(&mut s.timer, 7), (&mut s.check, 7), (&mut s.check_delay, 3)]);
        tape.words_up_to([(&mut s.addend, 0x7FF), (&mut s.shadow, 0x7FF), (&mut s.checked, 0x7FF)]);
        tape.flags([&mut s.unshifted, &mut s.instant, &mut s.hold]);
        let w = &mut self.wave;
        tape.flags([&mut w.active, &mut w.started, &mut w.fetched, &mut w.length_on]);
        tape.words_up_to([(&mut w.frequency, 0x7FF), (&mut w.timer, 0x802), (&mut w.length, 256)]);
        tape.bytes_up_to([(&mut w.index, 31), (&mut w.byte, 255), (&mut w.late_read, 2)]);
        let n = &mut self.noise;
        tape.flags([&mut n.active, &mut n.clocked, &mut n.background, &mut n.dac_was_off, &mut n.feedback, &mut n.narrow]);
        tape.flags([&mut n.stepped, &mut n.reloaded, &mut n.odd, &mut n.length_on]);
        tape.words_up_to([(&mut n.counter, 0x3FFF), (&mut n.lfsr, 0x7FFF), (&mut n.length, 64)]);
        tape.bytes_up_to([(&mut n.timer, 32), (&mut n.delayed, 3)]);
        n.envelope.walk(tape);
        for v in &mut self.out {
            tape.bytes_up_to([(v, 15)]);
        }
        self.mixer.levels = std::array::from_fn(|ch| self.analog(ch));
        self.mixer.connected = (0..4).any(|ch| self.dac(ch));
        self.mixer.walk(tape, now);
    }
}

impl Mixer {
    /// 電位已經照暫存器算好；這裡接上還沒送出去的階梯和電容的電
    fn walk(&mut self, tape: &mut Tape, now: u64) {
        self.base = now;
        let same_rate = tape.long(self.step as u32) as u64 == self.step;
        self.phase = tape.long(self.phase as u32) as u64;
        self.history = tape.long(self.history);
        self.charge = f32::from_bits(tape.long(self.charge.to_bits()));
        tape.check(self.charge.abs() < 4.0);
        for v in &mut self.pending[..TAPS] {
            *v = tape.long(*v as u32) as i32;
        }
        if !matches!(tape, Tape::Load(..)) {
            return;
        }
        self.pending[TAPS..].fill(0);
        if !same_rate {
            // 換了取樣率，剩下的半個階梯對不上，直接跳到最後的電位
            self.pending.fill(0);
        }
        let level: i32 = self.levels.iter().sum::<i32>() * ONE;
        let mut sum = level as i64 - self.pending[..TAPS].iter().map(|&v| v as i64).sum::<i64>();
        self.sum = sum as i32;
        for &v in &self.pending[..TAPS] {
            tape.check(sum.abs() < 1 << 30);
            sum += v as i64;
        }
    }
}
