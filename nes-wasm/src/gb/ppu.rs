// ============================================================
// Game Boy 圖形：掃描線時間表、暫存器、STAT 中斷、OAM
// ============================================================
// 每條線 456 T，裡面只有幾個時間點會改變狀態（模式切換、LY、比較值…），所以照時間表一步一步跳，
// 平常不用逐點跑。畫一條線則有兩種走法（在 pixels.rs）：
//   - 整條一次：開始畫的時候就算出要畫多久，沒有人在中途改暫存器就一次畫完。
//   - 逐點：中途有人動了暫存器，就從這條線的開頭逐點重走到那一刻，再接著逐點走。
// 兩種走法的結果要完全一樣，測試會拿來互相對照。
//
// 時間的約定：在時間 k 發生的事，存取時間比 k 大的 CPU 才看得到；run(t) 處理完所有 k < t 的事。
// ============================================================

use super::pixels::Pipe;
use super::timer::NEVER;

pub(super) const LINE: u64 = 456;
pub(super) const FRAME: u64 = LINE * 154;
pub(super) const IRQ_VBLANK: u8 = 1;
pub(super) const IRQ_STAT: u8 = 2;
/// 不和任何一條線比較
pub(super) const NO_LINE: u8 = 0xFF;

/// 時間表上的下一步
#[derive(Clone, Copy, PartialEq, Debug)]
#[repr(u8)]
pub(super) enum Step {
    Off,
    /// 剛開螢幕的第一條線：沒有找物件的階段，模式讀到 0
    FirstLine,
    FirstLock,
    FirstDraw,
    LineStart,
    ReadLy,
    Scan,
    ScanEnd,
    Draw,
    Pixels,
    /// 整條一次畫，等到結束
    Planned,
    /// 逐點畫
    Dots,
    HblankIrq,
    VblankLine,
    VblankLy,
    VblankScan,
    VblankCompare,
    Vblank,
    LastLine,
    LastLy,
    LastZero,
    LastNone,
    LastCompare,
}

impl Step {
    pub fn from_u8(v: u8) -> Option<Step> {
        use Step::*;
        const ALL: [Step; 23] = [
            Off, FirstLine, FirstLock, FirstDraw, LineStart, ReadLy, Scan, ScanEnd, Draw, Pixels, Planned, Dots, HblankIrq, VblankLine,
            VblankLy, VblankScan, VblankCompare, Vblank, LastLine, LastLy, LastZero, LastNone, LastCompare,
        ];
        ALL.get(v as usize).copied()
    }
}

/// 這條線要畫的物件，照 X 由小到大（X 相同時編號小的在前）
#[derive(Clone, Copy, Default)]
pub(super) struct Sprite {
    pub x: u8,
    pub y: u8,
    pub index: u8,
}

/// OAM DMA：每個 M-cycle 搬一個位元組，中間 CPU 用同一條匯流排會撞到
#[derive(Clone)]
pub(super) struct Dma {
    /// 寫 $FF46 的時間
    pub start: u64,
    pub source: u8,
    /// 來源在搬的期間不可能被改（同一條匯流排的寫入會被擋掉），所以先抄起來
    pub data: [u8; 160],
    /// 已經走了幾步；第 0 步是空轉，第 161 步結束
    pub steps: u8,
    /// 上一次還沒搬完就重來：接下來的 M-cycle 還會照舊的順序搬這一個（從新的來源）
    pub leftover: Option<u8>,
    /// CPU 停住的時候 DMA 也停
    pub paused: u64,
}

impl Dma {
    pub const STEPS: u8 = 162;

    pub fn new() -> Self {
        Dma { start: 0, source: 0xFF, data: [0; 160], steps: Self::STEPS, leftover: None, paused: NEVER }
    }
    pub fn active(&self) -> bool {
        self.steps < Self::STEPS
    }
    /// 已經放進 OAM 幾個位元組（0–160）；還在空轉是 None
    pub fn stored(&self) -> Option<usize> {
        self.steps.checked_sub(1).map(|n| (n as usize).min(160))
    }
    /// OAM 被 DMA 占著。剛開始的 2 個 M-cycle 還沒有，除非是搬到一半重來；
    /// CPU 停住的時候，最後一個位元組搬完就算還回來了。
    pub fn owns_oam(&self) -> bool {
        let done = self.paused != NEVER && self.steps == Self::STEPS - 1;
        self.active() && (self.steps > 1 || self.leftover.is_some()) && !done
    }
    pub fn from_vram(&self) -> bool {
        self.source >> 5 == 4
    }
}

#[derive(Clone)]
pub struct Ppu {
    pub(super) vram: Box<[u8; 0x2000]>,
    pub(super) oam: [u8; 0xA0],
    pub(super) lcdc: u8,
    /// STAT 的中斷開關（第 3–6 位）
    pub(super) stat: u8,
    pub(super) scy: u8,
    pub(super) scx: u8,
    pub(super) ly: u8,
    pub(super) lyc: u8,
    pub(super) bgp: u8,
    pub(super) obp: [u8; 2],
    pub(super) wy: u8,
    pub(super) wx: u8,

    // 時間表
    pub(super) step: Step,
    pub(super) next: u64,
    /// 正在走第幾條線，以及它從哪個時間開始
    pub(super) line: u8,
    pub(super) start: u64,
    /// STAT 讀到的模式
    pub(super) mode: u8,
    /// 哪一種模式中斷的條件成立（用 STAT 的開關位元表示）
    pub(super) source: u8,
    /// LYC 現在和誰比
    pub(super) compare: u8,
    pub(super) lyc_match: bool,
    /// LYC 對中斷的影響；沒有比較對象的時候保持不變
    pub(super) lyc_line: bool,
    pub(super) stat_line: bool,
    pub(super) oam_read_locked: bool,
    pub(super) oam_write_locked: bool,
    pub(super) vram_read_locked: bool,
    pub(super) vram_write_locked: bool,
    /// 這一格已經碰過 LY=WY，視窗可以出現
    pub(super) window_armed: bool,
    /// 視窗畫到第幾行（255 = 還沒畫過）
    pub(super) window_line: u8,
    pub(super) irq: u8,

    // 找物件
    pub(super) scanned: u8,
    pub(super) sprites: [Sprite; 10],
    pub(super) sprite_count: u8,
    /// OAM 匯流排上最後的 Y、X；DMA 占用時找物件看到的是它們
    pub(super) bus: [u8; 2],
    pub(super) dma: Dma,

    // 畫面
    pub(super) pipe: Pipe,
    /// 這條線是從哪個時間開始畫的
    pub(super) draw_start: u64,
    /// 每條線 160 點，每點 2 位元：前 20 個位元組是低位元、後 20 個是高位元
    pub(super) rows: Box<[[u8; 40]; 144]>,
    /// 畫完一格的時間（還沒被拿走）
    pub(super) finished: Option<u64>,
    /// 剛開螢幕的第一格不會顯示
    pub(super) first_frame: bool,
    /// 這之前（含）VRAM 一定沒鎖、前面的線也都畫完了，CPU 可以直接讀寫
    pub(super) vram_free: u64,
    /// 對照用：一律逐點畫
    pub(super) always_dots: bool,
}

impl Ppu {
    /// 開機程式跑完的樣子：螢幕已經開著，正在第 153 條線的第 404 T
    pub fn new(now: u64) -> Self {
        let mut p = Ppu {
            vram: Box::new([0; 0x2000]),
            oam: [0; 0xA0],
            lcdc: 0x91,
            stat: 0,
            scy: 0,
            scx: 0,
            ly: 0,
            lyc: 0,
            bgp: 0xFC,
            obp: [0xFF; 2],
            wy: 0,
            wx: 0,
            step: Step::Off,
            next: NEVER,
            line: 0,
            start: 0,
            mode: 0,
            source: 0,
            compare: 0,
            lyc_match: false,
            lyc_line: false,
            stat_line: false,
            oam_read_locked: false,
            oam_write_locked: false,
            vram_read_locked: false,
            vram_write_locked: false,
            window_armed: false,
            window_line: NO_LINE,
            irq: 0,
            scanned: 40,
            sprites: [Sprite::default(); 10],
            sprite_count: 0,
            bus: [0; 2],
            dma: Dma::new(),
            pipe: Pipe::new(),
            draw_start: 0,
            rows: Box::new([[0; 40]; 144]),
            finished: None,
            first_frame: false,
            vram_free: 0,
            always_dots: false,
        };
        p.enter_line(153, now - 404, now);
        p.irq = 0;
        p
    }

    fn on(&self) -> bool {
        self.lcdc & 0x80 != 0
    }

    /// 從某條線的開頭走到 t，其他狀態當成前一條線剛結束（開機、讀舊存檔用）
    pub(super) fn enter_line(&mut self, line: u8, start: u64, t: u64) {
        self.line = if line == 0 { 153 } else { line - 1 };
        self.start = start - LINE;
        self.ly = if self.line == 153 { 0 } else { self.line };
        self.compare = self.ly;
        self.mode = (self.line >= 144) as u8;
        self.source = if self.line >= 144 { 0x10 } else { 0x08 };
        self.lyc_line = self.compare == self.lyc;
        self.lyc_match = self.lyc_line;
        self.stat_line = self.stat & self.source != 0 || self.stat & 0x40 != 0 && self.lyc_line;
        self.lock(false);
        self.scanned = 40;
        self.step = self.line_step();
        self.next = start;
        self.run(t);
    }

    /// 關螢幕：LY 回到 0，時間表停住
    pub(super) fn turn_off(&mut self) {
        self.step = Step::Off;
        self.next = NEVER;
        self.line = 0;
        self.ly = 0;
        self.compare = 0;
        self.mode = 0;
        self.source = 0;
        self.window_armed = false;
        self.scanned = 40;
        self.lock(false);
        self.update_stat();
    }

    fn lock(&mut self, on: bool) {
        self.oam_read_locked = on;
        self.oam_write_locked = on;
        self.vram_read_locked = on;
        self.vram_write_locked = on;
    }

    // ===== 時間表 =====

    /// 下一條線的第一步
    fn line_step(&self) -> Step {
        match self.line {
            0..=142 | 153 => Step::LineStart,
            143..=151 => Step::VblankLine,
            _ => Step::LastLine,
        }
    }

    pub fn run(&mut self, t: u64) {
        while self.next < t {
            self.advance(t);
        }
    }

    /// 剛好在 t 發生的 HBlank 中斷，比 CPU 這次寫 LYC、IF 早一點點
    pub fn run_with_hblank(&mut self, t: u64) {
        self.run(t);
        if self.step == Step::HblankIrq || self.step == Step::Dots && self.early_hblank() {
            self.run(t + 1);
        }
    }

    fn go(&mut self, step: Step, offset: u64) {
        self.step = step;
        self.next = self.start + offset;
    }

    fn next_line(&mut self) {
        self.line = if self.line == 153 { 0 } else { self.line + 1 };
        self.start = self.next;
    }

    fn advance(&mut self, limit: u64) {
        let k = self.next;
        match self.step {
            Step::Off => unreachable!(),
            Step::FirstLine => {
                // 開螢幕後的第一條線比較短，相當於早 8 T 開始
                self.start = k - 8;
                self.line = 0;
                self.ly = 0;
                self.compare = 0;
                self.window_line = NO_LINE;
                self.window_armed = false;
                self.pipe.window_next = false;
                self.mode = 0;
                self.source = 0;
                self.scanned = 40;
                self.sprite_count = 0;
                self.lock(false);
                self.update_stat();
                self.go(Step::FirstLock, 84);
            }
            Step::FirstLock => {
                self.oam_write_locked = true;
                self.update_stat();
                self.go(Step::FirstDraw, 86);
            }
            Step::FirstDraw => {
                self.mode = 3;
                self.lock(true);
                self.go(Step::Pixels, 91);
            }
            Step::LineStart => {
                self.next_line();
                if self.line == 0 {
                    self.window_armed = false;
                    self.window_line = NO_LINE;
                }
                self.oam_write_locked = false;
                self.scanned = 0;
                self.sprite_count = 0;
                self.go(Step::ReadLy, 3);
            }
            Step::ReadLy => {
                self.ly = self.line;
                self.oam_read_locked = true;
                self.mode = 0;
                if self.line == 0 {
                    self.compare = 0;
                } else {
                    // 第 2 模式的中斷比 STAT 早 1 T，而且和 HBlank 的重疊
                    self.compare = NO_LINE;
                    self.source |= 0x20;
                }
                self.update_stat();
                self.go(Step::Scan, 4);
            }
            Step::Scan => {
                self.mode = 2;
                self.oam_write_locked = true;
                // 順序：HBlank 先結束，LYC 換成這條線，最後第 2 模式才結束
                self.source = 0x20;
                self.update_stat();
                self.compare = self.line;
                self.check_wy();
                self.update_stat();
                self.source = 0;
                self.update_stat();
                self.go(Step::ScanEnd, 80);
            }
            Step::ScanEnd => {
                self.vram_read_locked = true;
                self.vram_write_locked = false;
                self.oam_write_locked = false;
                self.go(Step::Draw, 84);
            }
            Step::Draw => {
                self.scan(k + 1);
                self.mode = 3;
                self.lock(true);
                self.update_stat();
                self.go(Step::Pixels, 89);
            }
            Step::Pixels => {
                self.draw_start = k;
                self.pipe.window = std::mem::take(&mut self.pipe.window_next) && self.lcdc & 0x20 != 0;
                if self.pipe.window {
                    self.pipe.window_tile = 1;
                    self.window_line = self.window_line.wrapping_add(1);
                }
                if let Some(length) = self.plan() {
                    self.step = Step::Planned;
                    self.next = k + length;
                } else {
                    self.pipe.begin();
                    self.step = Step::Dots;
                }
            }
            Step::Planned => {
                self.draw_line();
                self.end_line(k);
            }
            Step::Dots => {
                // 畫到太長還沒完（一直改 WX 才有可能）：到下一條線就硬切
                let cut = self.start + LINE - 1;
                while self.next < limit {
                    match self.dot() {
                        _ if self.next >= cut => return self.cut_line(),
                        0 => {
                            let k = self.next;
                            self.finish_dots();
                            return self.end_line(k);
                        }
                        wait => self.next += wait,
                    }
                }
            }
            Step::HblankIrq => {
                self.source = 0x08;
                self.update_stat();
                self.step = self.line_step();
                self.next = self.start + LINE;
            }
            Step::VblankLine => {
                self.next_line();
                self.compare = NO_LINE;
                self.update_stat();
                self.go(Step::VblankLy, 2);
            }
            Step::VblankLy => {
                self.ly = self.line;
                if self.line == 144 { self.go(Step::VblankScan, 3) } else { self.go(Step::VblankCompare, 4) }
            }
            Step::VblankScan => {
                // 第 144 條線的開頭也有第 2 模式的中斷，接到 VBlank 開始為止
                self.source |= 0x20;
                self.update_stat();
                self.go(Step::VblankCompare, 4);
            }
            Step::VblankCompare => {
                self.compare = self.line;
                self.update_stat();
                if self.line == 144 {
                    self.go(Step::Vblank, 5);
                } else {
                    let next = self.line_step();
                    self.go(next, LINE);
                }
            }
            Step::Vblank => {
                self.mode = 1;
                self.irq |= IRQ_VBLANK;
                self.source = 0x10;
                self.update_stat();
                self.finished = Some(k);
                let next = self.line_step();
                self.go(next, LINE);
            }
            Step::LastLine => {
                self.next_line();
                self.compare = NO_LINE;
                self.update_stat();
                self.go(Step::LastLy, 2);
            }
            Step::LastLy => {
                self.ly = 153;
                self.go(Step::LastZero, 5);
            }
            Step::LastZero => {
                // LY 只有 4 T 讀得到 153
                self.ly = 0;
                self.compare = 153;
                self.update_stat();
                self.go(Step::LastNone, 8);
            }
            Step::LastNone => {
                self.compare = NO_LINE;
                self.update_stat();
                self.go(Step::LastCompare, 12);
            }
            Step::LastCompare => {
                self.compare = 0;
                self.update_stat();
                self.go(Step::LineStart, LINE);
            }
        }
    }

    /// 一條線畫完，進 HBlank
    fn end_line(&mut self, k: u64) {
        self.pipe.window = false;
        self.mode = 0;
        self.lock(false);
        self.step = Step::HblankIrq;
        self.next = k + 1;
    }

    /// 這條線來不及畫完就到下一條了
    fn cut_line(&mut self) {
        self.finish_dots();
        self.end_line(self.start + LINE - 2);
    }

    /// 所有來源接在同一條線上，只有整條從低變高才發中斷
    pub(super) fn update_stat(&mut self) {
        // 螢幕關著的時候 LYC 停在最後一次比較的結果，寫 STAT 還是可能發中斷
        if self.on() {
            self.lyc_match = self.compare == self.lyc && self.compare != NO_LINE;
            if self.compare != NO_LINE {
                self.lyc_line = self.lyc_match;
            }
        }
        let line = self.stat & self.source != 0 || self.stat & 0x40 != 0 && self.lyc_line;
        if line && !self.stat_line {
            self.irq |= IRQ_STAT;
        }
        self.stat_line = line;
    }

    fn check_wy(&mut self) {
        let line = if self.compare == NO_LINE { self.line } else { self.compare };
        if self.on() && self.lcdc & 0x20 != 0 && self.wy == line {
            self.window_armed = true;
        }
    }

    /// 最早什麼時候可能發中斷（可以早，不能晚）。stat：CPU 有沒有在等 STAT 中斷
    pub fn next_irq(&self, stat: bool) -> u64 {
        if self.step == Step::Off {
            return NEVER;
        }
        if self.step == Step::FirstLine {
            return self.next;
        }
        let frame = self.start - self.line as u64 * LINE;
        // 這一步還沒走到的話是這一格，走過了就是下一格
        let after = |offset: u64| {
            let k = frame + offset;
            if k >= self.next { k } else { k + FRAME }
        };
        let mut next = after(144 * LINE + 5);
        if !stat || self.stat == 0 {
            return next;
        }
        if self.stat & 0x40 != 0 {
            next = next.min(match self.lyc {
                0 => after(153 * LINE + 12),
                153 => after(153 * LINE + 5),
                l @ 1..=152 => after(l as u64 * LINE + 4),
                _ => NEVER,
            });
        }
        if self.stat & 0x38 != 0 {
            next = next.min(match self.step {
                Step::Pixels => self.next + 167,
                Step::Dots => self.next + (159 - self.pipe.position.max(0)) as u64,
                _ => self.next,
            });
        }
        next
    }

    // ===== 暫存器（t 是 CPU 存取的時間） =====

    pub fn read(&mut self, t: u64, a: u16) -> u8 {
        self.run(t);
        match a as u8 {
            0x40 => self.lcdc,
            0x41 => {
                // DMA 占著 OAM 時，第 2 模式讀到 0
                let mode = if self.mode == 2 && self.dma_active(t) { 0 } else { self.mode };
                0x80 | self.stat | (self.lyc_match as u8) << 2 | mode
            }
            0x42 => self.scy,
            0x43 => self.scx,
            0x44 => self.ly,
            0x45 => self.lyc,
            0x46 => self.dma.source,
            0x47 => self.bgp,
            0x48 | 0x49 => self.obp[(a & 1) as usize],
            0x4A => self.wy,
            _ => self.wx,
        }
    }

    /// 各暫存器的寫入，線路上生效的時間差了 1–2 T，有的中間還會短暫出現別的值
    pub fn write(&mut self, t: u64, a: u16, v: u8) {
        match a as u8 {
            0x40 => self.write_lcdc(t, v),
            0x41 => {
                self.run(t);
                // 黑白機的毛病：寫 STAT 的那一刻，四種中斷會先全部當成打開
                self.stat = 0x78;
                self.update_stat();
                self.stat = v & 0x78;
                self.update_stat();
            }
            0x42 if v != self.scy => {
                self.settle(t - 1);
                self.scy = v;
            }
            0x43 if v != self.scx => {
                self.settle(t - 1);
                self.scx = v;
            }
            0x45 => {
                self.run_with_hblank(t);
                self.lyc = v;
                self.update_stat();
            }
            0x47 if v != self.bgp => {
                // 調色盤有 1 T 是新舊值的 OR
                self.settle(t - 2);
                self.bgp = v | self.overlap(self.bgp);
                self.run(t - 1);
                self.bgp = v;
            }
            0x48 | 0x49 if v != self.obp[(a & 1) as usize] => {
                let i = (a & 1) as usize;
                self.settle(t - 2);
                self.obp[i] = v | self.overlap(self.obp[i]);
                self.run(t - 1);
                self.obp[i] = v;
            }
            0x4A => {
                self.run(t);
                self.wy = v;
                self.recheck_wy(t + 2);
            }
            0x4B => {
                self.settle(t);
                self.wx = v;
                self.pipe.wx_changed = true;
                self.run(t + 1);
                self.pipe.wx_changed = false;
            }
            _ => {}
        }
    }

    /// 改寫的那 1 T 裡，舊值還留著的部分。一條線的第 1 個點看不到舊值。
    fn overlap(&self, old: u8) -> u8 {
        if self.pipe.drawn == 0 { 0 } else { old }
    }

    /// 走到 t，而且之後暫存器會變：整條一次畫的線改成逐點
    pub(super) fn settle(&mut self, t: u64) {
        self.run(t);
        if self.step == Step::Planned {
            self.pipe.begin();
            self.step = Step::Dots;
            self.next = self.draw_start;
            self.run(t);
        }
    }

    fn recheck_wy(&mut self, t: u64) {
        self.run(t);
        if !self.window_armed {
            self.check_wy();
            if self.window_armed {
                // 這條線畫到一半才算數
                self.window_armed = false;
                self.settle(t);
                self.window_armed = true;
            }
        }
    }

    fn write_lcdc(&mut self, t: u64, v: u8) {
        let mut old = self.lcdc;
        if old & 0x80 == 0 {
            self.lcdc = v;
            if v & 0x80 != 0 {
                self.vram_free = 0;
                self.first_frame = true;
                self.step = Step::FirstLine;
                self.next = t;
            }
            return self.recheck_wy(t + 2);
        }
        if v != old {
            self.vram_free = 0;
            self.settle(t - 2);
            let drawing = self.step == Step::Dots;
            if v & 2 == 0 && drawing && (self.pipe.position == 0 || self.pipe.fetching_sprite) {
                old &= !2;
            }
            self.set_lcdc(old & !1 | self.overlap(old & 1) | v & 1, t - 2);
            self.pipe.back_late = old & 1 == 0;
            self.run(t - 1);
            self.pipe.back_late = false;
            self.set_lcdc(v, t - 1);
            if old & 0x20 != 0 && v & 0x20 == 0 && self.pipe.window_starting {
                self.pipe.no_blank_pixel = true;
            }
        }
        self.recheck_wy(t + 2);
    }

    fn set_lcdc(&mut self, v: u8, t: u64) {
        self.scan(t);
        // 正在抓物件時關掉物件，當場放棄
        if self.lcdc & 2 != 0 && v & 2 == 0 && self.step == Step::Dots && self.pipe.fetching_sprite {
            self.pipe.give_up_sprite();
            self.next = t;
        }
        // WX=166 接到下一條線的視窗：還沒開始畫就關掉再打開，行數會多加一次
        if self.pipe.window_next && self.step != Step::Dots && (self.lcdc ^ v) & 0x20 != 0 {
            self.pipe.window = v & 0x20 != 0;
            self.window_line = self.window_line.wrapping_add(self.pipe.window as u8);
        }
        self.lcdc = v;
        if v & 0x80 == 0 {
            self.turn_off();
        }
    }

    // ===== VRAM =====

    /// 之後到 vram_free 為止都可以直接存取，不用再問
    fn note_vram(&mut self) {
        self.vram_free = match self.step {
            Step::Off => NEVER,
            Step::LineStart | Step::HblankIrq | Step::ReadLy | Step::Scan | Step::ScanEnd => {
                let start = if matches!(self.step, Step::LineStart | Step::HblankIrq) { self.start + LINE } else { self.start };
                // 最後一條畫面線之後是 VBlank，一路到下一格的第 0 條線
                if self.line == 143 && self.step == Step::HblankIrq { start + 10 * LINE + 80 } else { start + 80 }
            }
            Step::VblankLine | Step::VblankLy | Step::VblankScan | Step::VblankCompare | Step::Vblank => self.start + (154 - self.line as u64) * LINE + 80,
            Step::LastLine | Step::LastLy | Step::LastZero | Step::LastNone | Step::LastCompare => self.start + (154 - self.line as u64) * LINE + 80,
            _ => 0,
        };
    }

    pub fn read_vram(&mut self, t: u64, a: u16) -> u8 {
        self.run(t);
        if self.vram_read_locked {
            return 0xFF;
        }
        let mut a = (a & 0x1FFF) as usize;
        if self.step == Step::HblankIrq && a & 0x1000 != 0 && !self.last_tile_is_upper() {
            // 剛畫完的那 1 T，位址線還被最後一次抓圖拉著
            a &= !0x1000;
        }
        self.note_vram();
        self.vram[a]
    }

    pub fn write_vram(&mut self, t: u64, a: u16, v: u8) {
        self.run(t);
        if !self.vram_write_locked {
            self.note_vram();
            self.vram[(a & 0x1FFF) as usize] = v;
        }
    }

    // ===== OAM =====

    /// 什麼時候看下一個物件：第 i 個在 6+2i T
    pub(super) fn next_scan(&self) -> u64 {
        self.start + 6 + 2 * self.scanned as u64
    }

    /// 找物件：t 之前的都看完
    pub(super) fn scan(&mut self, t: u64) {
        while self.scanned < 40 {
            let k = self.next_scan();
            if k >= t || self.step == Step::LineStart {
                return;
            }
            let i = self.scanned;
            self.scanned += 1;
            if self.dma.active() {
                // DMA 的進度以 M-cycle 為準
                self.run_dma(k - (k - self.dma.start) % 4);
            }
            let halted = self.dma.paused != NEVER;
            let busy = self.dma.owns_oam();
            if !busy || halted {
                self.bus = [self.read_oam_bus(i * 4), self.read_oam_bus(i * 4 + 1)];
            }
            if self.sprite_count == 10 || busy && halted {
                continue;
            }
            let [y, x] = self.bus;
            let height = if self.lcdc & 4 != 0 { 16 } else { 8 };
            if (self.line + 16).wrapping_sub(y) < height {
                let mut at = self.sprite_count as usize;
                while at > 0 && self.sprites[at - 1].x > x {
                    self.sprites[at] = self.sprites[at - 1];
                    at -= 1;
                }
                self.sprites[at] = Sprite { x, y, index: i };
                self.sprite_count += 1;
            }
        }
    }

    /// PPU 自己讀 OAM；DMA 正在寫的時候讀到的是正在寫的那一格
    pub(super) fn read_oam_bus(&self, a: u8) -> u8 {
        match self.dma.stored() {
            Some(n @ 1..=159) if self.dma.active() => self.oam[n & !1 | (a & 1) as usize],
            _ => self.oam[a as usize],
        }
    }

    /// 找物件的電路正在用 OAM 的哪一列（8 個位元組一列）；None = 沒在用
    fn oam_row(&self, t: u64) -> Option<usize> {
        if self.step == Step::Off || self.line > 143 || matches!(self.step, Step::FirstLine | Step::FirstLock | Step::FirstDraw) {
            return None;
        }
        if matches!(self.step, Step::LineStart | Step::VblankLine | Step::HblankIrq | Step::Pixels | Step::Planned | Step::Dots) {
            return None;
        }
        match (t - self.start).saturating_sub(5) / 2 {
            0 => Some(0),
            n @ 1..=39 => Some(((n as usize - 1) & !1) * 4 + 8),
            _ => None,
        }
    }

    pub fn read_oam(&mut self, t: u64, a: u16) -> u8 {
        self.run(t);
        self.run_dma(t);
        let a = (a & 0xFF) as usize;
        if self.oam_write_locked {
            self.oam_bug_read(t);
            return 0xFF;
        }
        if self.dma.owns_oam() {
            return 0xFF;
        }
        if self.oam_read_locked {
            if a < 0xA0 {
                self.oam_edge_read(t, a);
            }
            return 0xFF;
        }
        self.oam.get(a).copied().unwrap_or(0)
    }

    pub fn write_oam(&mut self, t: u64, a: u16, v: u8) {
        self.run(t);
        self.run_dma(t);
        if self.oam_write_locked {
            return self.oam_bug(t);
        }
        if self.dma.owns_oam() {
            return;
        }
        self.scan(t);
        let row = self.oam_row(t);
        let a = (a & 0xFF) as usize;
        if a >= 0xA0 {
            if row == Some(0) {
                self.oam[a & 7] = v;
            }
            return;
        }
        let block = a & 0xF8;
        let mix = |a: u8, b: u8, c: u8| (a ^ c) & (b ^ c) ^ c;
        if row == Some(0xA0) {
            for i in 0..8 {
                let last = self.oam[0x98 + i];
                self.oam[block + i] = if i & 6 == a & 6 { mix(self.oam[block + i], self.oam[0x9C], last) } else { last };
            }
        }
        self.oam[a] = v;
        if row == Some(0) {
            self.oam[0] = mix(self.oam[0], self.oam[block], self.oam[a & !1]);
            self.oam[1] = mix(self.oam[1], self.oam[block + 1], self.oam[a | 1]);
            self.oam.copy_within(block + 2..block + 8, 2);
        }
    }

    // ===== OAM 損壞（黑白機的毛病） =====
    // 找物件的時候，CPU 的位址線只要指到 $FExx（連 inc／dec 暫存器都算），正在看的那一列就會壞掉。

    fn word(&self, row: usize, i: usize) -> u16 {
        u16::from_le_bytes([self.oam[row + i * 2], self.oam[row + i * 2 + 1]])
    }

    fn set_word(&mut self, row: usize, i: usize, v: u16) {
        self.oam[row + i * 2..][..2].copy_from_slice(&v.to_le_bytes());
    }

    /// 寫入，或 16 位元暫存器加減
    pub fn oam_bug(&mut self, t: u64) {
        self.run(t);
        self.scan(t);
        let Some(row @ 8..=0x98) = self.oam_row(t) else { return };
        let (a, b, c) = (self.word(row, 0), self.word(row - 8, 0), self.word(row - 8, 2));
        self.set_word(row, 0, (a ^ c) & (b ^ c) ^ c);
        self.oam.copy_within(row - 6..row, row + 2);
    }

    /// 讀取
    pub fn oam_bug_read(&mut self, t: u64) {
        self.run(t);
        self.scan(t);
        let Some(row @ 8..=0x98) = self.oam_row(t) else { return };
        let above = row - 8;
        let (a, b, c) = (self.word(row, 0), self.word(above, 0), self.word(above, 2));
        match row & 0x18 {
            0x10 if row < 0x98 => {
                let d = self.word(row - 16, 0);
                self.set_word(above, 0, b & (d | a | c) | d & a & c);
                self.oam.copy_within(above..row, row - 16);
            }
            0x00 if row < 0x98 => {
                let (d, e) = (self.word(row - 16, 0), self.word(row - 32, 0));
                let v = match row {
                    0x40 => {
                        let (c3, d1) = (self.word(above, 1), self.word(row - 16, 1));
                        b & (e | d | !c3 & d1 | c | a) | c & d & e
                    }
                    0x20 => b & (a | c | d | e) | a & c & d & e,
                    0x60 => b & (a | c | d | e) | c & d & e,
                    _ => b | a & c & d & e,
                };
                self.set_word(above, 0, v);
                self.oam.copy_within(above..row, row - 16);
                self.oam.copy_within(above..row, row - 32);
            }
            0x10 | 0x00 => {}
            _ => {
                let v = b | a & c;
                self.set_word(row, 0, v);
                self.set_word(above, 0, v);
            }
        }
        self.oam.copy_within(above..row, row);
        if row == 0x80 {
            self.oam.copy_within(0x80..0x88, 0);
        }
    }

    /// 剛開始找（第 0 列）和剛找完（第 $A0 列）的那一瞬間讀 OAM
    fn oam_edge_read(&mut self, t: u64, a: usize) {
        self.scan(t);
        let block = a & 0xF8;
        let mixed = |a: u16, b: u16, c: u16| b | a & c;
        match self.oam_row(t) {
            Some(0) => {
                let v = mixed(self.word(0, 0), self.word(block, 0), self.word(a & !1, 0));
                self.set_word(block, 0, v);
                self.set_word(0, 0, v);
                self.oam.copy_within(block + 2..block + 8, 2);
            }
            Some(0xA0) => {
                let target = a & 6 | 0x98;
                let (x, y) = (self.word(0x9C, 0), self.word(target, 0));
                let z = self.word(if a & 6 == 2 { a & !1 } else { block }, 0);
                match a & 6 {
                    4 => {}
                    6 => self.set_word(target, 0, mixed(x, y, z)),
                    _ => self.set_word(target, 0, x & y | x & z | y & z),
                }
                self.oam.copy_within(0x98..0xA0, block);
            }
            _ => {}
        }
    }

    // ===== OAM DMA =====

    pub fn start_dma(&mut self, t: u64, source: u8, data: [u8; 160]) {
        self.settle(t);
        self.scan(t);
        self.run_dma(t);
        let leftover = (self.dma.steps < Dma::STEPS - 1).then(|| self.dma.steps.saturating_sub(1));
        self.dma = Dma { start: t, source, data, steps: 0, leftover, paused: NEVER };
    }

    /// 第 n 步在寫入後 4n+2 T 發生，和 PPU 同一刻時 DMA 先
    pub fn run_dma(&mut self, t: u64) {
        if !self.dma.active() {
            return;
        }
        // 找物件會看到 DMA 做到哪裡，所以要先補到同一個時間
        self.scan(t);
        let t = t.min(self.dma.paused);
        while self.dma.active() && self.dma.start + self.dma.steps as u64 * 4 + 2 < t {
            if let Some(i @ 0..=159) = (self.dma.steps as usize).checked_sub(1) {
                self.oam[i] = self.dma.data[i];
            }
            self.dma.steps += 1;
        }
    }

    pub fn dma_active(&mut self, t: u64) -> bool {
        self.run_dma(t);
        self.dma.active()
    }

    /// CPU 停住（HALT）：正在搬的那個位元組會搬完
    pub fn pause_dma(&mut self, t: u64) {
        if self.dma_active(t) {
            self.settle(t);
            self.dma.paused = t + 4;
        }
    }

    pub fn resume_dma(&mut self, t: u64) {
        if self.dma.paused != NEVER {
            self.settle(t);
            self.dma.start += t - self.dma.paused;
            self.dma.paused = NEVER;
        }
    }

    // ===== 輸出 =====

    /// 展開成 RGBA：一次 4 點查表
    pub fn show(&self, out: &mut [u8], colors: &[[u8; 16]; 256]) {
        for (row, line) in self.rows.iter().zip(out.chunks_exact_mut(640)) {
            let (low, high) = row.split_at(20);
            for ((l, h), px) in low.iter().zip(high).zip(line.chunks_exact_mut(32)) {
                px[..16].copy_from_slice(&colors[(l >> 4 | h & 0xF0) as usize]);
                px[16..].copy_from_slice(&colors[(l & 15 | h << 4) as usize]);
            }
        }
    }
}
