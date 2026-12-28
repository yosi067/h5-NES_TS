// ============================================================
// FC 畫面晶片（2C02）
// ============================================================
// 晶片每個 CPU 週期走 3 點，一條線 341 點，一格 262 條線。
// 平常沒有人在中途改東西，整條線一次畫完就好；中途有人改捲軸、開關畫面或等第 0 號精靈時，
// 才一點一點畫。兩種做法畫完一條線後，所有狀態必須完全一樣（見 `tests`）。
//
// 時間用 `clock` 表示：開機到現在已經走完幾點。`line` 和 `dot` 是「下一個要走的點」。
//
// 資料出處：https://www.nesdev.org/wiki/PPU_rendering 、PPU_registers、
// PPU_scrolling、PPU_sprite_evaluation、PPU_frame_timing、MMC3
// ============================================================

use super::mappers::SCREEN;
use super::state::saved;
use serde::{Deserialize, Serialize};
use serde_big_array::BigArray;

/// 掃描線的編號：-1 是畫面開始前的準備線，0-239 是看得到的，241 開始是 VBlank。
pub const PRE_LINE: i16 = -1;
const LAST_LINE: i16 = 260;
const DOTS: u16 = 341;

/// 寫了 $2001、$2006 之後，再過幾點才生效。
const MASK_DELAY: u64 = 2;
const ADDRESS_DELAY: u64 = 3;

/// 精靈在線條緩衝裡的記號：後面、第 0 號。低 4 位元是調色盤編號，0x10 表示有畫東西。
const BEHIND: u8 = 0x20;
const ZERO: u8 = 0x40;

/// 標準 2C02 的 64 種顏色：照文件上的訊號電壓，算出電視解出來的樣子（算法在 tests.rs 的 colors_come_from_the_signal）。
pub const PALETTE: [(u8, u8, u8); 64] = [
    (98, 98, 98),     (0, 34, 141),     (33, 13, 160),    (68, 0, 146),
    (95, 0, 103),     (106, 0, 41),     (98, 15, 0),      (73, 37, 0),
    (39, 58, 0),      (3, 74, 0),       (0, 79, 0),       (0, 72, 30),
    (0, 56, 93),      (0, 0, 0),        (0, 0, 0),        (0, 0, 0),

    (171, 171, 171),  (27, 89, 219),    (72, 60, 254),    (121, 37, 243),
    (161, 27, 190),   (180, 33, 109),   (174, 53, 22),    (144, 82, 0),
    (99, 111, 0),     (50, 134, 0),     (10, 144, 0),     (0, 138, 62),
    (0, 118, 149),    (0, 0, 0),        (0, 0, 0),        (0, 0, 0),

    (255, 255, 255),  (98, 176, 255),   (143, 145, 255),  (194, 119, 255),
    (238, 106, 255),  (255, 109, 208),  (255, 128, 116),  (234, 156, 38),
    (189, 188, 0),    (138, 213, 0),    (95, 226, 45),    (70, 223, 125),
    (71, 205, 216),   (78, 78, 78),     (0, 0, 0),        (0, 0, 0),

    (255, 255, 255),  (189, 226, 255),  (206, 213, 255),  (227, 202, 255),
    (245, 196, 255),  (255, 196, 242),  (255, 202, 206),  (249, 213, 173),
    (232, 226, 152),  (212, 237, 150),  (193, 243, 166),  (182, 243, 196),
    (180, 237, 233),  (184, 184, 184),  (0, 0, 0),        (0, 0, 0),
];

/// 一個位元組拆成 8 個位元組，最左邊的點放最前面。
const SPREAD: [u64; 256] = {
    let mut table = [0u64; 256];
    let mut value = 0;
    while value < 256 {
        let mut bit = 0;
        while bit < 8 {
            if value & (0x80 >> bit) != 0 { table[value] |= 1 << (bit * 8); }
            bit += 1;
        }
        value += 1;
    }
    table
};

/// 顏色 64 種 × 三個「加強」位元的 8 種組合，排成 RGBA。
/// 加強某一色，其實是把另外兩色調暗。
pub const COLORS: [u32; 512] = {
    let mut table = [0u32; 512];
    let mut index = 0;
    while index < 512 {
        let (r, g, b) = PALETTE[index & 63];
        let (mut r, mut g, mut b) = (r as u32 * 1000, g as u32 * 1000, b as u32 * 1000);
        if index & 0x040 != 0 { g = g * 84 / 100; b = b * 84 / 100; }
        if index & 0x080 != 0 { r = r * 84 / 100; b = b * 84 / 100; }
        if index & 0x100 != 0 { r = r * 84 / 100; g = g * 84 / 100; }
        table[index] = u32::from_le_bytes([(r / 1000) as u8, (g / 1000) as u8, (b / 1000) as u8, 255]);
        index += 1;
    }
    table
};

/// 寫了之後要再過幾點才生效的動作。
#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub(crate) enum Late {
    Mask(u8),
    LoadV(u16),
}

/// 某些畫面位置寫著特定的字時，才換上的圖案。
#[derive(Clone)]
pub(crate) struct ConditionalChrOverlayPage {
    pub guard_address: u16,
    pub guard_value: u8,
    pub require_active_table: bool,
    pub overlays: Vec<(usize, u8)>,
}

/// 給翻譯用的紀錄：畫面上每一點的字是從哪一格讀來的。平常不開。
#[derive(Clone, Default)]
pub(crate) struct TextRecord {
    enabled: bool,
    next_source: u16,
    source_high: u16,
    source_low: u16,
    next_cell: u32,
    cell_high: u32,
    cell_low: u32,
    next_chr: u32,
    chr_high: u32,
    chr_low: u32,
    generation: Vec<u32>,
    backdrop: Option<u32>,
}

#[derive(Clone)]
pub struct Ppu {
    // ---- 暫存器 ----
    pub ctrl: u8,
    /// 現在真的生效的 $2001（寫入後要過幾點才會變）
    pub mask: u8,
    /// 只有上面三個位元：VBlank、碰到第 0 號精靈、精靈太多
    pub status: u8,
    pub oam_addr: u8,
    pub v: u16,
    pub t: u16,
    pub fine_x: u8,
    pub write_latch: bool,
    pub data_buffer: u8,

    // ---- 記憶體 ----
    pub palette: [u8; 32],
    pub oam: [u8; 256],
    pub secondary_oam: [u8; 32],
    /// 圖案（已換上修改層）後面接 4KB 背景畫面
    mem: Vec<u8>,
    chr_len: usize,
    /// $0000-$3FFF 分成 16 格，每格 1KB 在 `mem` 的哪裡
    win: [u32; 16],
    /// 哪幾格可以寫
    writable: u16,

    // ---- 時間 ----
    pub line: i16,
    pub dot: u16,
    pub odd_frame: bool,
    pub clock: u64,
    late: [(u64, Late); 4],
    late_count: u8,
    late_at: u64,
    /// VBlank 旗標設定那一刻（走完那一點之後的 `clock`）；處理過就變回 0
    pub vblank_at: u64,
    skip_vblank: bool,
    /// 上次讀 $2007 的時間，連續兩個週期讀只算一次
    data_read_at: u64,

    // ---- 背景 ----
    next_id: u8,
    next_attr: u8,
    next_lo: u8,
    next_hi: u8,
    bg_lo: u16,
    bg_hi: u16,
    at_lo: u16,
    at_hi: u16,

    // ---- 精靈 ----
    units: [Unit; 8],
    /// 第一個精靈單元放的是不是第 0 號
    zero_here: bool,
    zero_next: bool,
    /// 碰到第 0 號精靈、精靈太多：下一點才看得到旗標
    hit_pending: bool,
    overflow_pending: bool,
    eval: Eval,
    row: [u8; 272],
    row_ready: bool,
    row_from: u16,
    row_to: u16,
    /// 開頭在 `overflow_line` 的那條線，第幾點會發現精靈太多（0 是不會）
    overflow_line: u64,
    overflow_dot: u16,

    // ---- 外面的匯流排 ----
    /// 最後在 CPU 這邊出現過的值，太久沒更新會消失
    io: u8,
    io_at: [u64; 3],
    /// 卡帶有沒有在看位址線 A12（MMC3 靠它數掃描線）
    pub watch_a12: bool,
    a12_high: bool,
    a12_low_at: u64,
    pub a12_rises: Vec<u64>,

    // ---- 輸出 ----
    pub frame_buffer: Vec<u8>,
    colors: [u32; 32],
    /// 測試用：一律一點一點走
    pub always_dots: bool,

    // ---- 修改層 ----
    /// 沒有修改層時是空的；有的話放原本的圖案
    plain: Vec<u8>,
    overlay_mask: Vec<bool>,
    base_overlays: Vec<(usize, u8)>,
    conditional: Vec<ConditionalChrOverlayPage>,

    // ---- 翻譯用的紀錄 ----
    pub text_provenance: Vec<u16>,
    pub text_background_provenance: Vec<u16>,
    pub text_fetched_cells: Vec<u32>,
    pub text_frame_metadata: Vec<u32>,
    text: TextRecord,
}

/// 一個精靈單元：畫下一條線要用的資料。
#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
pub(crate) struct Unit {
    pub x: u8,
    pub attr: u8,
    pub lo: u8,
    pub hi: u8,
}

/// 找下一條線有哪些精靈的進度。
#[derive(Clone, Copy, Default, PartialEq, Debug, Serialize, Deserialize)]
pub(crate) struct Eval {
    latch: u8,
    index: u8,
    copying: u8,
    done: bool,
}

fn step_x(v: u16) -> u16 {
    if v & 0x1F == 0x1F { (v & !0x1F) ^ 0x0400 } else { v + 1 }
}

fn step_y(v: u16) -> u16 {
    if v & 0x7000 != 0x7000 { return v + 0x1000; }
    let v = v & !0x7000;
    match v & 0x03E0 {
        0x03A0 => (v & !0x03E0) ^ 0x0800, // 第 29 列之後換下一張
        0x03E0 => v & !0x03E0,            // 第 31 列之後從頭，但不換張
        _ => v + 0x20,
    }
}

fn load_x(v: u16, t: u16) -> u16 { (v & !0x041F) | (t & 0x041F) }
fn load_y(v: u16, t: u16) -> u16 { (v & !0x7BE0) | (t & 0x7BE0) }

fn attribute_address(v: u16) -> u16 {
    0x23C0 | (v & 0x0C00) | (v >> 4 & 0x38) | (v >> 2 & 7)
}

/// 剛開機時調色盤裡的值。每台主機不太一樣，這是別人從實機讀出來、測試程式也拿來對照的一組。
const POWER_UP_PALETTE: [u8; 32] = [
    0x09, 0x01, 0x00, 0x01, 0x00, 0x02, 0x02, 0x0D, 0x08, 0x10, 0x08, 0x24, 0x00, 0x00, 0x04, 0x2C,
    0x09, 0x01, 0x34, 0x03, 0x00, 0x04, 0x00, 0x14, 0x08, 0x3A, 0x00, 0x02, 0x00, 0x20, 0x2C, 0x08,
];

/// $3F10、$3F14、$3F18、$3F1C 和 $3F00 那幾格是同一個。
fn palette_index(address: u16) -> usize {
    let index = (address & 0x1F) as usize;
    if index & 0x13 == 0x10 { index & 0x0F } else { index }
}

saved!(PpuState from Ppu {
    ctrl: u8, mask: u8, status: u8, oam_addr: u8, v: u16, t: u16, fine_x: u8, write_latch: bool, data_buffer: u8,
    palette: [u8; 32],
    #[serde(with = "BigArray")]
    oam: [u8; 256],
    secondary_oam: [u8; 32],
    line: i16, dot: u16, odd_frame: bool, clock: u64,
    late: [(u64, Late); 4], late_count: u8, skip_vblank: bool, data_read_at: u64,
    next_id: u8, next_attr: u8, next_lo: u8, next_hi: u8, bg_lo: u16, bg_hi: u16, at_lo: u16, at_hi: u16,
    units: [Unit; 8], zero_here: bool, zero_next: bool, hit_pending: bool, overflow_pending: bool, eval: Eval,
    io: u8, io_at: [u64; 3], a12_high: bool, a12_low_at: u64,
});

impl PpuState {
    pub(super) fn sane(&self) -> bool {
        (PRE_LINE..=LAST_LINE).contains(&self.line) && self.dot < DOTS && self.v < 0x8000 && self.t < 0x8000
            && self.fine_x < 8 && self.late_count <= 4 && self.eval.index <= 32 && self.a12_low_at <= self.clock
    }
}

/// 某一刻之前，CPU 的時脈（M2）總共落下幾次。MMC3 靠它判斷 A12 低了夠不夠久。
fn m2_falls(clock: u64) -> u64 { (clock + 1) / 3 }

impl Ppu {
    pub fn new() -> Self {
        Ppu {
            ctrl: 0,
            mask: 0,
            status: 0,
            oam_addr: 0,
            v: 0,
            t: 0,
            fine_x: 0,
            write_latch: false,
            data_buffer: 0,
            palette: POWER_UP_PALETTE,
            oam: [0; 256],
            secondary_oam: [0xFF; 32],
            mem: vec![0; 0x3000],
            chr_len: 0x2000,
            win: [0; 16],
            writable: 0,
            line: 0,
            dot: 0,
            odd_frame: false,
            clock: 0,
            late: [(0, Late::Mask(0)); 4],
            late_count: 0,
            late_at: u64::MAX,
            vblank_at: 0,
            skip_vblank: false,
            data_read_at: 0,
            next_id: 0,
            next_attr: 0,
            next_lo: 0,
            next_hi: 0,
            bg_lo: 0,
            bg_hi: 0,
            at_lo: 0,
            at_hi: 0,
            units: [Unit::default(); 8],
            zero_here: false,
            zero_next: false,
            hit_pending: false,
            overflow_pending: false,
            eval: Eval::default(),
            row: [0; 272],
            row_ready: false,
            row_from: 256,
            row_to: 0,
            overflow_line: u64::MAX,
            overflow_dot: 0,
            io: 0,
            io_at: [0; 3],
            watch_a12: false,
            a12_high: false,
            a12_low_at: 0,
            a12_rises: Vec::new(),
            frame_buffer: vec![0; 256 * 240 * 4],
            colors: [0; 32],
            always_dots: false,
            plain: Vec::new(),
            overlay_mask: Vec::new(),
            base_overlays: Vec::new(),
            conditional: Vec::new(),
            text_provenance: Vec::new(),
            text_background_provenance: Vec::new(),
            text_fetched_cells: Vec::new(),
            text_frame_metadata: Vec::new(),
            text: TextRecord::default(),
        }
    }

    /// 按下重置。畫面記憶體和精靈都留著。
    pub fn reset(&mut self) {
        self.clear_text_provenance();
        self.ctrl = 0;
        self.mask = 0;
        self.status = 0;
        self.oam_addr = 0;
        self.v = 0;
        self.t = 0;
        self.fine_x = 0;
        self.write_latch = false;
        self.data_buffer = 0;
        self.line = 0;
        self.dot = 0;
        self.odd_frame = false;
        self.late_count = 0;
        self.late_at = u64::MAX;
        self.vblank_at = 0;
        self.skip_vblank = false;
        self.hit_pending = false;
        self.overflow_pending = false;
        self.next_id = 0;
        self.next_attr = 0;
        self.next_lo = 0;
        self.next_hi = 0;
        self.bg_lo = 0;
        self.bg_hi = 0;
        self.at_lo = 0;
        self.at_hi = 0;
        self.units = [Unit::default(); 8];
        self.zero_here = false;
        self.zero_next = false;
        self.eval = Eval::default();
        self.clear_row();
        self.a12_high = false;
        self.a12_low_at = self.clock;
        self.a12_rises.clear();
        self.refresh_colors();
    }

    // ============================================================
    // 記憶體
    // ============================================================

    /// 放進卡帶的圖案（ROM 或 RAM）。
    pub fn set_chr(&mut self, chr: &[u8]) {
        self.chr_len = chr.len().max(0x2000);
        self.mem.clear();
        self.mem.extend_from_slice(chr);
        self.mem.resize(self.chr_len + 0x1000, 0);
        self.plain.clear();
        self.overlay_mask.clear();
        self.base_overlays.clear();
        self.conditional.clear();
    }

    /// 圖案八格、背景畫面四格各放第幾塊，換算成在 `mem` 裡從哪裡開始。
    pub fn windows(&self, banks: &[u32; 12]) -> [u32; 16] {
        let blocks = self.chr_len as u32 / 0x400;
        std::array::from_fn(|slot| {
            // $3000-$3FFF 看到的和 $2000-$2FFF 一樣
            let bank = banks[if slot < 12 { slot } else { slot - 4 }];
            if bank & SCREEN != 0 { (blocks + (bank & 3)) * 0x400 } else { bank % blocks * 0x400 }
        })
    }

    /// 和現在的排法一樣嗎（一樣就不用先把畫面補到這裡）。
    pub fn same_windows(&self, windows: &[u32; 16], writable: u8) -> bool {
        self.win == *windows && self.writable == self.writable_slots(windows, writable)
    }

    /// 卡帶換了圖案或背景的排法。
    pub fn set_windows(&mut self, windows: [u32; 16], writable: u8) {
        self.win = windows;
        self.writable = self.writable_slots(&windows, writable);
    }

    fn writable_slots(&self, windows: &[u32; 16], patterns: u8) -> u16 {
        (8..16).filter(|&slot| windows[slot] as usize >= self.chr_len).fold(patterns as u16, |bits, slot| bits | 1 << slot)
    }

    /// 畫面晶片現在在 `address` 看到什麼。
    #[inline(always)]
    pub fn get(&self, address: u16) -> u8 {
        self.mem[self.win[(address >> 10) as usize & 15] as usize + (address & 0x3FF) as usize]
    }

    fn put(&mut self, address: u16, value: u8) {
        let slot = (address >> 10) as usize & 15;
        if self.writable >> slot & 1 == 0 { return; }
        let index = self.win[slot] as usize + (address & 0x3FF) as usize;
        if index >= self.chr_len {
            self.mem[index] = value;
            let cell = index - self.chr_len;
            if self.text.enabled {
                self.text.generation[cell] = (self.text.generation[cell] + 1) & 0x007F_FFFF;
            }
            if !self.conditional.is_empty()
                && self.conditional.iter().any(|page| self.text_nametable_index(page.guard_address) == cell) {
                self.refresh_chr_overlays();
            }
        } else if self.plain.is_empty() {
            self.mem[index] = value;
        } else {
            self.plain[index] = value;
            if !self.overlay_mask[index] { self.mem[index] = value; }
        }
    }

    /// 四頁背景畫面（多數卡帶只有前兩頁）。
    pub fn nametable(&self) -> &[u8] { &self.mem[self.chr_len..] }
    pub fn nametable_mut(&mut self) -> &mut [u8] { &mut self.mem[self.chr_len..] }

    /// 卡帶原本的圖案，不含修改層。
    pub fn chr(&self) -> &[u8] {
        if self.plain.is_empty() { &self.mem[..self.chr_len] } else { &self.plain }
    }

    /// 放回從 `from` 開始的圖案。
    pub fn restore_chr(&mut self, from: usize, chr: &[u8]) {
        let patterns = if self.plain.is_empty() { &mut self.mem } else { &mut self.plain };
        patterns[from..from + chr.len()].copy_from_slice(chr);
    }

    /// 讀檔之後：把算得出來的東西重算一次，翻譯用的紀錄重新開始。
    pub(super) fn resume(&mut self) {
        self.late_at = self.late[..self.late_count as usize].iter().map(|(at, _)| *at).min().unwrap_or(u64::MAX);
        self.vblank_at = 0;
        self.overflow_line = u64::MAX;
        self.a12_rises.clear();
        self.clear_row();
        self.refresh_colors();
        self.refresh_chr_overlays();
        self.clear_text_provenance();
    }

    pub(crate) fn text_nametable_index(&self, address: u16) -> usize {
        self.win[8 + (address >> 10) as usize % 4] as usize - self.chr_len + (address & 0x3FF) as usize
    }

    fn refresh_colors(&mut self) {
        let grey = if self.mask & 1 != 0 { 0x30 } else { 0x3F };
        let emphasis = (self.mask as usize & 0xE0) << 1;
        for (index, color) in self.colors.iter_mut().enumerate() {
            let source = if index & 3 == 0 { 0 } else { index };
            *color = COLORS[emphasis | (self.palette[source] & grey) as usize];
        }
    }

    /// 畫面沒開時整片都是背景色；位址剛好停在調色盤上時，會變成那一格的顏色。
    fn blank_color(&self) -> u32 {
        if self.v & 0x3F00 != 0x3F00 { return self.colors[0]; }
        let grey = if self.mask & 1 != 0 { 0x30 } else { 0x3F };
        COLORS[(self.mask as usize & 0xE0) << 1 | (self.palette[palette_index(self.v)] & grey) as usize]
    }

    // ============================================================
    // CPU 讀寫 $2000-$2007
    // ============================================================

    /// 這個值過了多久會消失（實機約幾十毫秒到半秒，測試程式要求一秒內）。
    const IO_LIFE: u64 = 3_200_000;

    fn io_bits(group: usize) -> u8 { [0xC0, 0x20, 0x1F][group] }

    fn io_now(&self, clock: u64) -> u8 {
        (0..3).filter(|&group| clock - self.io_at[group].min(clock) < Self::IO_LIFE)
            .fold(0, |value, group| value | self.io & Self::io_bits(group))
    }

    fn drive_io(&mut self, value: u8, bits: u8, clock: u64) -> u8 {
        let now = self.io_now(clock) & !bits | value & bits;
        self.io = now;
        for group in 0..3 {
            if bits & Self::io_bits(group) != 0 { self.io_at[group] = clock; }
        }
        now
    }

    fn rendering(&self) -> bool { self.mask & 0x18 != 0 && self.line < 240 }

    /// 畫面下方到 VBlank 快結束前，改什麼都沒有人看得出先後。
    fn quiet(&self) -> bool { self.line >= 240 && self.line < LAST_LINE }

    fn delay(&mut self, dots: u64, what: Late) {
        if self.quiet() && self.late_count == 0 { return self.apply(what); }
        if self.late_count as usize == self.late.len() { self.apply_late(); }
        self.late[self.late_count as usize] = (self.clock + dots, what);
        self.late_count += 1;
        self.late_at = self.late_at.min(self.clock + dots);
    }

    fn apply_late(&mut self) {
        let first = self.late[..self.late_count as usize].iter().position(|(at, _)| *at == self.late_at).unwrap();
        let what = self.take_late(first);
        self.apply(what);
    }

    fn take_late(&mut self, index: usize) -> Late {
        let (_, what) = self.late[index];
        self.late.copy_within(index + 1.., index);
        self.late_count -= 1;
        self.late_at = self.late[..self.late_count as usize].iter().map(|(at, _)| *at).min().unwrap_or(u64::MAX);
        what
    }

    fn apply(&mut self, what: Late) {
        match what {
            Late::Mask(mask) => {
                if (self.mask ^ mask) & 0x18 != 0 { self.pause_sprites(); }
                self.mask = mask;
                self.refresh_colors();
                if !self.rendering() { self.show_address(self.v); }
            }
            Late::LoadV(value) => {
                self.v = value;
                if !self.rendering() { self.show_address(value); }
            }
        }
    }

    /// CPU 在 `clock` 這一刻寫入。
    pub fn write(&mut self, register: u16, value: u8, clock: u64) {
        self.run_to(clock);
        self.drive_io(value, 0xFF, clock);
        match register & 7 {
            0 => {
                self.ctrl = value;
                self.t = self.t & !0x0C00 | (value as u16 & 3) << 10;
                if !self.conditional.is_empty() { self.refresh_chr_overlays(); }
            }
            1 => self.delay(MASK_DELAY, Late::Mask(value)),
            3 => self.oam_addr = value,
            4 => self.write_oam(value),
            5 => {
                if self.write_latch {
                    self.t = self.t & !0x73E0 | (value as u16 & 7) << 12 | (value as u16 & 0xF8) << 2;
                } else {
                    self.t = self.t & !0x1F | value as u16 >> 3;
                    self.fine_x = value & 7;
                }
                self.write_latch = !self.write_latch;
            }
            6 => {
                if self.write_latch {
                    self.t = self.t & 0xFF00 | value as u16;
                    self.delay(ADDRESS_DELAY, Late::LoadV(self.t));
                } else {
                    self.t = self.t & 0x00FF | (value as u16 & 0x3F) << 8;
                }
                self.write_latch = !self.write_latch;
            }
            7 => {
                self.settle_address();
                if self.rendering() {
                    // 正在畫的時候寫：寫到晶片自己正在讀的那一格，而且寫進去的是那一格位址的低位元組
                    // （位址和資料共用接腳，這時接腳上放的是位址）
                    let address = self.fetch_address(self.dot.max(1) - 1) & 0x3FFF;
                    self.put(address, address as u8);
                } else if self.v & 0x3F00 == 0x3F00 {
                    self.palette[palette_index(self.v)] = value & 0x3F;
                    self.refresh_colors();
                } else {
                    self.put(self.v & 0x3FFF, value);
                }
                self.step_address();
            }
            _ => {}
        }
    }

    /// 緊接著 $2006 就碰 $2007 時，位址要先到位。
    fn settle_address(&mut self) {
        while let Some(index) = self.late[..self.late_count as usize].iter()
            .position(|(_, what)| matches!(what, Late::LoadV(_))) {
            let what = self.take_late(index);
            self.apply(what);
        }
    }

    fn write_oam(&mut self, value: u8) {
        if self.rendering() {
            // 正在找精靈的時候寫不進去，只會讓位址跳到下一個精靈
            self.oam_addr = self.oam_addr.wrapping_add(4) & 0xFC;
        } else {
            self.oam[self.oam_addr as usize] = value;
            self.oam_addr = self.oam_addr.wrapping_add(1);
        }
    }

    /// 一次搬完 256 個位元組（中間沒有別的事、也不在畫圖時才可以用）。
    pub fn write_oam_page(&mut self, page: &[u8], clock: u64) -> bool {
        self.run_to(clock);
        // 搬 512 個週期大約是 4 條半掃描線，不能搬到一半就開始畫
        let still = self.mask & 0x18 == 0 || (240..LAST_LINE - 5).contains(&self.line);
        if !still || self.late_count > 0 { return false; }
        let start = self.oam_addr as usize;
        self.oam[start..].copy_from_slice(&page[..256 - start]);
        self.oam[..start].copy_from_slice(&page[256 - start..]);
        self.drive_io(page[255], 0xFF, clock + 1536);
        true
    }

    fn step_address(&mut self) {
        if self.rendering() {
            // 兩個方向的捲軸一起往前
            self.v = step_y(step_x(self.v));
        } else {
            self.v = self.v.wrapping_add(if self.ctrl & 4 != 0 { 32 } else { 1 }) & 0x7FFF;
            self.show_address(self.v);
        }
    }

    /// CPU 在 `clock` 這一刻讀取。
    pub fn read(&mut self, register: u16, clock: u64) -> u8 {
        match register & 7 {
            2 => self.read_status(clock),
            4 => {
                self.run_to(clock);
                let value = self.read_oam();
                self.drive_io(value, 0xFF, clock)
            }
            // 緊接著上一個週期又讀：晶片還在忙，這次不算，看到的還是同一個值
            7 if self.data_read_at.wrapping_add(3) == clock => self.io_now(clock),
            7 => {
                self.run_to(clock);
                self.settle_address();
                let palette = self.v & 0x3F00 == 0x3F00 && !self.rendering();
                let value = if palette {
                    let grey = if self.mask & 1 != 0 { 0x30 } else { 0x3F };
                    let color = self.palette[palette_index(self.v)] & grey;
                    self.drive_io(color, 0x3F, clock)
                } else {
                    self.drive_io(self.data_buffer, 0xFF, clock)
                };
                self.data_buffer = self.bus_value();
                self.step_address();
                self.data_read_at = clock;
                value
            }
            _ => self.io_now(clock),
        }
    }

    fn bus_value(&self) -> u8 {
        if !self.rendering() { return self.get(self.v & 0x3FFF); }
        // 正在畫的時候，讀到的是晶片自己正在讀的那一格
        self.get(self.fetch_address(self.dot.max(1) - 1))
    }

    fn read_oam(&self) -> u8 {
        if !self.rendering() || self.line == PRE_LINE && self.dot < 257 {
            return self.oam[self.oam_addr as usize] & Self::oam_bits(self.oam_addr);
        }
        match self.dot {
            1..=64 => 0xFF,
            65..=256 => self.eval.latch,
            257..=320 => {
                let step = self.dot as usize - 257;
                self.secondary_oam[(step >> 3) * 4 + (step & 7).min(3)]
            }
            _ => self.secondary_oam[0],
        }
    }

    /// 精靈屬性的第 2-4 位元沒有做出來，讀出來一定是 0。
    fn oam_bits(address: u8) -> u8 { if address & 3 == 2 { 0xE3 } else { 0xFF } }

    /// $2002。遊戲常常一直讀它等某件事發生，所以能直接算出答案時就不逐點走。
    fn read_status(&mut self, clock: u64) -> u8 {
        self.finish_lines(clock);
        let mut flags = self.status;
        if self.clock < clock {
            if !self.always_dots && self.dot == 0 && self.oam_addr == 0 && self.line >= 0 && !self.expecting_zero() {
                // 這條線還沒走完，但會變的只有「精靈太多」：直接算它在第幾點發生
                if self.overflow_before(clock + Self::LATER) { flags |= 0x20; }
            } else {
                self.run_to(clock);
                flags = self.status;
            }
        }
        // 剛好在 VBlank 旗標要設定的前一點讀：這一格就不會有 VBlank
        if self.line == 241 && self.dot == 1 { self.skip_vblank = true; }
        self.status &= 0x7F;
        self.write_latch = false;
        if self.line < 240 && self.clock == clock {
            // VBlank 在讀的一開始就決定了，另外兩個旗標看的是快結束時的樣子
            self.run_to(clock + Self::LATER);
            flags = flags & 0x80 | self.status;
        }
        self.drive_io(flags, 0xE0, clock)
    }

    const LATER: u64 = 2;

    /// 走完 `clock` 之前的線，停在還沒走完的那一條。
    fn finish_lines(&mut self, clock: u64) {
        while self.clock < clock {
            let left = clock - self.clock;
            let line_left = (DOTS - self.dot) as u64;
            if self.rendering() && self.late_count == 0 && left < line_left { return; }
            self.run_to(self.clock + left.min(line_left));
        }
    }

    /// 第 0 號精靈在這條線上，而且還沒碰到：什麼時候碰到要真的畫才知道。
    fn expecting_zero(&self) -> bool {
        self.status & 0x40 == 0 && self.zero_here && self.mask & 0x18 == 0x18
    }

    fn overflow_before(&mut self, clock: u64) -> bool {
        if self.status & 0x20 != 0 { return true; }
        if self.overflow_line != self.clock {
            self.overflow_line = self.clock;
            self.overflow_dot = self.find_sprites(self.line as u16).overflow_dot;
        }
        self.overflow_dot != 0 && clock - self.clock > self.overflow_dot as u64
    }

    // ============================================================
    // 往前走
    // ============================================================

    /// 走到 `target`（已經走完的點數）。
    pub fn run_to(&mut self, target: u64) {
        while self.clock < target {
            if self.clock >= self.late_at { self.apply_late(); }
            let left = target.min(self.late_at).saturating_sub(self.clock);
            if left == 0 { continue; }
            let mut line_left = (DOTS - self.dot) as u64;
            if self.line == PRE_LINE && self.odd_frame {
                if self.dot == 339 { self.skip_dot(); }
                // 沒開畫面時，也要在這一點停一下
                line_left = if self.dot < 339 { 339 - self.dot as u64 } else { (DOTS - self.dot) as u64 };
            }
            if self.line >= 240 {
                self.idle(left.min(line_left) as u16);
            } else if self.mask & 0x18 == 0 {
                self.blank(left.min(line_left) as u16);
            } else if self.dot == 0 && left >= self.line_dots() as u64 && self.can_draw_line() {
                self.draw_line();
            } else {
                self.render_dot();
            }
        }
    }

    /// 現在這條線有幾點：每隔一格，準備線會少一點（要有開畫面）。
    fn line_dots(&self) -> u16 { if self.line == PRE_LINE && self.odd_frame { DOTS - 1 } else { DOTS } }

    /// 走到準備線的第 339 點，要不要跳過最後一點。看的是比畫圖用的更新一點的 $2001。
    fn skip_dot(&mut self) {
        let soon = self.clock + MASK_DELAY - 1;
        let mask = self.late[..self.late_count as usize].iter()
            .filter_map(|(at, what)| match what { Late::Mask(mask) if *at <= soon => Some(*mask), _ => None })
            .last().unwrap_or(self.mask);
        if mask & 0x18 != 0 { self.dot = 340; }
    }

    /// 下一次準備線最早什麼時候結束（要開著畫面才會少一點，所以可能再多一點）。
    pub fn pre_line_end(&self) -> u64 {
        let lines = if self.line == PRE_LINE { 0 } else { (LAST_LINE - self.line) as u64 + 1 };
        let last = if self.odd_frame { DOTS - 1 } else { DOTS } as u64;
        (self.clock + lines * DOTS as u64 + last - self.dot as u64).max(self.clock)
    }

    /// 最後一條畫面（第 239 條線）走完的時間（準備線還沒走完時不準）。
    pub fn picture_end(&self) -> u64 { self.clock + (240 - self.line) as u64 * DOTS as u64 - self.dot as u64 }

    /// 如果沒有人改東西，下次設定 VBlank 旗標最早是什麼時候。
    pub fn next_vblank(&self) -> u64 {
        if self.line == PRE_LINE || self.line > 241 || self.line == 241 && self.dot >= 2 {
            return self.pre_line_end().max(self.clock + 1) + 241 * DOTS as u64 + 2;
        }
        self.clock + (241 - self.line) as u64 * DOTS as u64 + 2 - self.dot as u64
    }

    /// VBlank 旗標是不是下一點就要清掉了。
    pub fn vblank_ending(&self) -> bool { self.line == PRE_LINE && self.dot == 1 }

    fn can_draw_line(&self) -> bool {
        !self.always_dots && !self.text.enabled && !self.hit_pending && !self.overflow_pending
            && (self.oam_addr == 0 || self.line == PRE_LINE)
    }

    fn advance(&mut self, dots: u16) {
        self.clock += dots as u64;
        self.dot += dots;
        if self.dot < DOTS { return; }
        self.dot = 0;
        if self.line == LAST_LINE {
            self.line = PRE_LINE;
        } else {
            if self.line == PRE_LINE { self.odd_frame = !self.odd_frame; }
            self.line += 1;
            if self.line == 240 && self.mask & 0x18 != 0 { self.show_address(self.v); }
        }
    }

    /// 第 240-260 條線：除了設定 VBlank 旗標，什麼事都沒有。
    fn idle(&mut self, dots: u16) {
        if self.line == 241 && self.dot <= 1 && self.dot + dots > 1 {
            if std::mem::take(&mut self.skip_vblank) {
                self.vblank_at = 0;
            } else {
                self.status |= 0x80;
                self.vblank_at = self.clock + (1 - self.dot) as u64 + 1;
            }
        }
        self.advance(dots);
    }

    /// 畫面關掉的線：只有背景色。
    fn blank(&mut self, dots: u16) {
        self.commit_hit();
        let end = self.dot + dots;
        if self.line == PRE_LINE {
            if self.dot <= 1 && end > 1 { self.start_frame(); }
        } else {
            let from = self.dot.max(1) as usize - 1;
            let to = (end as usize).min(257).saturating_sub(1);
            if from < to {
                let color = self.blank_color().to_le_bytes();
                let start = self.line as usize * 256;
                for pixel in self.frame_buffer[(start + from) * 4..(start + to) * 4].chunks_exact_mut(4) {
                    pixel.copy_from_slice(&color);
                }
                if self.text.enabled {
                    self.text_background_provenance[start + from..start + to].fill(0);
                    self.text_provenance[start + from..start + to].fill(0);
                    self.note_backdrop();
                }
            }
        }
        self.advance(dots);
    }

    /// 準備線的第 1 點：上一格的旗標全部清掉。
    fn start_frame(&mut self) {
        self.status = 0;
        self.hit_pending = false;
        self.overflow_pending = false;
        if self.text.enabled {
            self.text_fetched_cells.fill(0);
            self.text_frame_metadata.fill(0);
            self.text.backdrop = None;
        }
    }

    /// 開始畫圖時精靈位址不在最前面的話，那一列（兩個精靈）會蓋掉最前面的兩個。
    /// 「瘋狂賽車」關卡開頭就是這樣才等得到第 0 號精靈。
    fn copy_sprite_row(&mut self) {
        if self.oam_addr < 8 { return; }
        let row = (self.oam_addr & 0xF8) as usize;
        self.oam.copy_within(row..row + 8, 0);
    }

    fn commit_hit(&mut self) {
        if self.hit_pending {
            self.hit_pending = false;
            self.status |= 0x40;
        }
        if self.overflow_pending {
            self.overflow_pending = false;
            self.status |= 0x20;
        }
    }

    // ============================================================
    // 位址線 A12（MMC3 用它數掃描線）
    // ============================================================

    /// 位址線從 `clock` 開始是高或低。低超過三個 CPU 週期再變高才算一次。
    #[inline]
    fn a12(&mut self, high: bool, clock: u64) {
        if !self.watch_a12 || high == self.a12_high { return; }
        self.a12_high = high;
        if !high {
            self.a12_low_at = clock;
        } else if m2_falls(clock) - m2_falls(self.a12_low_at) >= 3 {
            self.a12_rises.push(clock);
        }
    }

    /// 沒有在畫圖時，位址線上就是 `v`。
    fn show_address(&mut self, address: u16) { self.a12(address & 0x1000 != 0, self.clock); }

    fn background_table(&self) -> u16 { (self.ctrl as u16 & 0x10) << 8 }

    /// 一整條線的 A12 變化。`base` 是這條線開頭的時間。
    fn a12_line(&mut self, base: u64, sprites: u8) {
        let background = self.ctrl & 0x10 != 0;
        if self.line != PRE_LINE { self.a12(background, base); }
        self.a12(false, base + 1);
        if background {
            self.a12(true, base + 5);
            // 之後每 8 點低 4 點，都不夠久
            self.a12_low_at = base + 249;
        }
        for slot in 0..8 {
            self.a12(false, base + 257 + slot * 8);
            self.a12(sprites >> slot & 1 != 0, base + 261 + slot * 8);
        }
        for tile in 0..2 {
            self.a12(false, base + 321 + tile * 8);
            self.a12(background, base + 325 + tile * 8);
        }
        self.a12(false, base + 337);
    }

    /// 假設接下來沒有人改東西，A12 第 `count` 次有效的上升最早是什麼時候。
    /// 不確定時回傳比較早的時間，時間到了再問一次就好。
    pub fn next_a12_rise(&self, count: u32) -> u64 {
        if self.late_count > 0 { return self.late_at; }
        if self.mask & 0x18 == 0 || self.line >= 240 {
            // 沒在畫：至少等到準備線
            if self.line < 240 { return u64::MAX; }
            return self.clock + (LAST_LINE - self.line + 1) as u64 * DOTS as u64 - self.dot as u64;
        }
        let base = self.clock - self.dot as u64;
        let tall = self.ctrl & 0x20 != 0;
        let most = if tall { 5 } else { 1 };
        if count > most * 2 {
            // 還很遠：先跳過不可能發生的線
            return base + ((count - 1) / most - 1) as u64 * DOTS as u64;
        }
        // 這條線會發生幾次，直接照實際的順序走一遍
        let next_line = base + self.line_dots() as u64;
        let mut trial = A12Trial { high: self.a12_high, low_at: self.a12_low_at, left: count, found: u64::MAX };
        let sprites = if !tall || self.dot > 256 || self.line == PRE_LINE {
            self.sprite_tables(&self.secondary_oam)
        } else if self.dot == 0 && self.oam_addr == 0 {
            self.sprite_tables(&self.find_sprites(self.line as u16).oam)
        } else {
            // 還在找精靈，不知道每一格用哪一半的圖案：先算背景的部分，之後最快從第 261 點起每 16 點一次
            self.a12_rest(&mut trial, base, 0, 257);
            if trial.found != u64::MAX { return trial.found; }
            return (base + 261 + (trial.left as u64 - 1) * 16).min(next_line);
        };
        self.a12_rest(&mut trial, base, sprites, DOTS as u64);
        trial.found.min(next_line)
    }

    /// 這條線從現在到第 `to` 點之前會怎麼變。
    fn a12_rest(&self, trial: &mut A12Trial, base: u64, sprites: u8, to: u64) {
        let background = self.ctrl & 0x10 != 0;
        let from = self.dot as u64;
        let mut set = |high: bool, dot: u64| if (from..to).contains(&dot) { trial.set(high, base + dot) };
        if self.line != PRE_LINE { set(background, 0); }
        for tile in 0..32 {
            set(false, 1 + tile * 8);
            set(background, 5 + tile * 8);
        }
        for slot in 0..8 {
            set(false, 257 + slot * 8);
            set(sprites >> slot & 1 != 0, 261 + slot * 8);
        }
        for tile in 0..2 {
            set(false, 321 + tile * 8);
            set(background, 325 + tile * 8);
        }
        set(false, 337);
    }

    /// 八個精靈格各從哪一半讀圖案（位元 0 是第一格）。
    fn sprite_tables(&self, sprites: &[u8; 32]) -> u8 {
        if self.ctrl & 0x20 == 0 {
            return if self.ctrl & 0x08 != 0 { 0xFF } else { 0 };
        }
        (0..8).fold(0, |bits, slot| bits | (sprites[slot * 4 + 1] & 1) << slot)
    }

    // ============================================================
    // 整條線一次畫完
    // ============================================================

    fn draw_line(&mut self) {
        let base = self.clock;
        let mut v = self.v;
        let line = self.line;
        if line == PRE_LINE {
            self.start_frame();
            self.copy_sprite_row();
            v = self.t; // 第 257 點和 280-304 點把兩個方向都放回起點
        } else {
            v = self.draw_background(v);
            v = load_x(step_y(v), self.t);
            let found = self.find_sprites(line as u16);
            self.secondary_oam = found.oam;
            self.zero_next = found.zero;
            if found.overflow_dot != 0 { self.status |= 0x20; }
        }
        self.oam_addr = 0;
        self.eval = Eval::default();
        for slot in 0..8 { self.units[slot] = self.fetch_sprite(slot); }
        self.zero_here = self.zero_next;
        if self.watch_a12 { self.a12_line(base, self.sprite_tables(&self.secondary_oam)); }

        // 下一條線最左邊的兩塊
        let table = self.background_table();
        for _ in 0..2 {
            self.next_id = self.get(0x2000 | v & 0x0FFF);
            self.next_attr = self.get(attribute_address(v)) >> (v >> 4 & 4 | v & 2) & 3;
            let pattern = table | (self.next_id as u16) << 4 | v >> 12 & 7;
            self.next_lo = self.get(pattern);
            self.next_hi = self.get(pattern | 8);
            self.bg_lo <<= 8;
            self.bg_hi <<= 8;
            self.at_lo <<= 8;
            self.at_hi <<= 8;
            self.reload();
            v = step_x(v);
        }
        self.next_id = self.get(0x2000 | v & 0x0FFF);
        self.v = v;
        let dots = self.line_dots();
        self.dot = DOTS - dots;
        self.advance(dots);
    }

    fn reload(&mut self) {
        self.bg_lo = self.bg_lo & 0xFF00 | self.next_lo as u16;
        self.bg_hi = self.bg_hi & 0xFF00 | self.next_hi as u16;
        self.at_lo = self.at_lo & 0xFF00 | (self.next_attr as u16 & 1) * 0xFF;
        self.at_hi = self.at_hi & 0xFF00 | (self.next_attr as u16 >> 1 & 1) * 0xFF;
    }

    /// 畫這條線的背景和精靈，回傳走到第 256 點的捲軸位置。
    fn draw_background(&mut self, mut v: u16) -> u16 {
        let mut row = [0u8; 280];
        let first = (self.bg_lo >> 8, self.bg_hi >> 8, self.at_lo >> 8, self.at_hi >> 8);
        let second = (self.bg_lo & 0xFF, self.bg_hi & 0xFF, self.at_lo & 0xFF, self.at_hi & 0xFF);
        for (tile, (lo, hi, a, b)) in [first, second].into_iter().enumerate() {
            let pixels = SPREAD[lo as usize] | SPREAD[hi as usize] << 1 | SPREAD[a as usize] << 2 | SPREAD[b as usize] << 3;
            row[tile * 8..tile * 8 + 8].copy_from_slice(&pixels.to_le_bytes());
        }
        let table = self.background_table() | v >> 12 & 7;
        let quadrant = v >> 4 & 4;
        for tile in row[16..272].chunks_exact_mut(8) {
            let id = self.get(0x2000 | v & 0x0FFF);
            let attr = self.get(attribute_address(v)) >> (quadrant | v & 2) & 3;
            let pattern = table | (id as u16) << 4;
            let pixels = SPREAD[self.get(pattern) as usize] | SPREAD[self.get(pattern | 8) as usize] << 1
                | attr as u64 * 0x0404_0404_0404_0404;
            tile.copy_from_slice(&pixels.to_le_bytes());
            v = step_x(v);
        }
        self.output_line(&mut row);
        v
    }

    fn output_line(&mut self, row: &mut [u8; 280]) {
        let start = self.fine_x as usize;
        let row: &mut [u8; 256] = (&mut row[start..start + 256]).try_into().unwrap();
        if self.mask & 0x08 == 0 { row.fill(0); } else if self.mask & 0x02 == 0 { row[..8].fill(0); }
        let at = self.line as usize * 1024;
        let colors: &[u32; 16] = self.colors[..16].try_into().unwrap();
        for (pixel, &index) in self.frame_buffer[at..at + 1024].chunks_exact_mut(4).zip(row.iter()) {
            pixel.copy_from_slice(&colors[(index & 15) as usize].to_le_bytes());
        }

        self.build_row();
        if self.mask & 0x10 != 0 {
            let from = if self.mask & 0x04 == 0 { self.row_from.max(8) } else { self.row_from };
            let mut hit = false;
            for x in from as usize..self.row_to.min(256) as usize {
                let sprite = self.row[x];
                if sprite == 0 { continue; }
                let solid = row[x] & 3 != 0;
                hit |= solid && sprite & ZERO != 0 && x != 255;
                if !solid || sprite & BEHIND == 0 {
                    let color = self.colors[16 | (sprite & 15) as usize];
                    self.frame_buffer[at + x * 4..at + x * 4 + 4].copy_from_slice(&color.to_le_bytes());
                }
            }
            if hit { self.status |= 0x40; }
        }
        self.clear_row();
    }

    /// 把八個精靈單元疊成一條：編號小的蓋住編號大的，之後才和背景比前後。
    fn build_row(&mut self) {
        if self.row_ready { return; }
        self.row_ready = true;
        for slot in (0..8).rev() {
            let unit = self.units[slot];
            if unit.lo | unit.hi == 0 { continue; }
            let pixels = SPREAD[unit.lo as usize] | SPREAD[unit.hi as usize] << 1;
            let solid = ((pixels | pixels >> 1) & 0x0101_0101_0101_0101) * 0xFF;
            let mark = 0x10 | (unit.attr & 3) << 2
                | if unit.attr & 0x20 != 0 { BEHIND } else { 0 }
                | if slot == 0 && self.zero_here { ZERO } else { 0 };
            let x = unit.x as usize;
            let cell: &mut [u8; 8] = (&mut self.row[x..x + 8]).try_into().unwrap();
            let below = u64::from_le_bytes(*cell);
            *cell = (below & !solid | (pixels | mark as u64 * 0x0101_0101_0101_0101) & solid).to_le_bytes();
            self.row_from = self.row_from.min(x as u16);
            self.row_to = self.row_to.max(x as u16 + 8);
        }
    }

    /// 畫到一半開關畫面：關著的時候精靈的計數器照走，圖案不會往前，
    /// 所以重新打開時從還沒畫的那一點接下去。
    fn pause_sprites(&mut self) {
        if self.line >= 240 || !(1..=256).contains(&self.dot) { return; }
        let x = self.dot - 1;
        let drawing = self.mask & 0x18 != 0;
        self.clear_row();
        for unit in &mut self.units {
            let done = x.saturating_sub(unit.x as u16);
            if done == 0 { continue; }
            if drawing {
                unit.lo = unit.lo.checked_shl(done as u32).unwrap_or(0);
                unit.hi = unit.hi.checked_shl(done as u32).unwrap_or(0);
            }
            unit.x = x as u8;
        }
    }

    fn clear_row(&mut self) {
        if self.row_from < self.row_to { self.row[self.row_from as usize..self.row_to as usize].fill(0); }
        self.row_ready = false;
        self.row_from = 256;
        self.row_to = 0;
    }

    fn sprite_height(&self) -> u16 { if self.ctrl & 0x20 != 0 { 16 } else { 8 } }

    /// 從頭找出下一條線要畫的精靈，和逐點找的結果一樣。
    fn find_sprites(&self, line: u16) -> Found {
        let height = self.sprite_height();
        let mut found = Found { oam: [0xFF; 32], zero: false, overflow_dot: 0 };
        let mut count = 0;
        let mut sprite = 0;
        let mut dot = 66;
        while sprite < 64 && count < 8 {
            let from = sprite * 4;
            let y = self.oam[from];
            if line.wrapping_sub(y as u16) < height {
                let to = &mut found.oam[count * 4..count * 4 + 4];
                to.copy_from_slice(&self.oam[from..from + 4]);
                to[2] &= 0xE3;
                found.zero |= sprite == 0;
                count += 1;
                dot += 8;
            } else {
                found.oam[count * 4] = y;
                dot += 2;
            }
            sprite += 1;
        }
        // 找滿八個以後，晶片會把別的欄位當成 Y 來比，所以「太多」這個旗標不可靠
        if count == 8 {
            let (mut n, mut m) = (sprite, 0);
            while n < 64 {
                let value = self.oam[n * 4 + m] & Self::oam_bits(m as u8);
                if line.wrapping_sub(value as u16) < height {
                    found.overflow_dot = dot + 1;
                    break;
                }
                n += 1;
                m = (m + 1) & 3;
                dot += 2;
            }
        }
        found
    }

    /// 某一格精靈要讀的圖案位址；第二個值是它在不在這條線上。
    fn sprite_pattern(&self, slot: usize) -> (u16, bool) {
        let [y, tile, attr, _] = self.secondary_oam[slot * 4..slot * 4 + 4].try_into().unwrap();
        let height = self.sprite_height();
        // 準備線是第 261 條，只比低 8 位元，所以等於第 5 條
        let line = if self.line == PRE_LINE { 5 } else { self.line as u16 };
        let row = line.wrapping_sub(y as u16);
        let shown = row < height;
        let row = if attr & 0x80 != 0 { !row } else { row } & (height - 1);
        let address = if height == 16 {
            (tile as u16 & 1) << 12 | (tile as u16 & 0xFE) << 4 | (row & 8) << 1 | row & 7
        } else {
            (self.ctrl as u16 & 8) << 9 | (tile as u16) << 4 | row
        };
        (address, shown)
    }

    fn fetch_sprite(&self, slot: usize) -> Unit {
        let (address, shown) = self.sprite_pattern(slot);
        let attr = self.secondary_oam[slot * 4 + 2];
        let mut unit = Unit { x: self.secondary_oam[slot * 4 + 3], attr, lo: 0, hi: 0 };
        if shown {
            unit.lo = self.get(address);
            unit.hi = self.get(address | 8);
            if attr & 0x40 != 0 {
                unit.lo = unit.lo.reverse_bits();
                unit.hi = unit.hi.reverse_bits();
            }
        }
        unit
    }

    // ============================================================
    // 一點一點走
    // ============================================================

    /// 第 `dot` 點時，位址線上是哪裡。
    fn fetch_address(&self, dot: u16) -> u16 {
        if dot == 0 { return self.pattern_address(); }
        let phase = dot - 1 & 7;
        let sprites = (257..=320).contains(&dot);
        match phase {
            2 | 3 if !sprites && dot < 337 => attribute_address(self.v),
            4..=7 if sprites => self.sprite_pattern((dot as usize - 257) >> 3).0 | (phase & 2) << 2,
            4..=7 if dot < 337 => self.pattern_address() | (phase & 2) << 2,
            _ => 0x2000 | self.v & 0x0FFF,
        }
    }

    fn pattern_address(&self) -> u16 {
        self.background_table() | (self.next_id as u16) << 4 | self.v >> 12 & 7
    }

    fn render_dot(&mut self) {
        let dot = self.dot;
        self.commit_hit();
        if self.line == PRE_LINE && dot == 1 {
            self.start_frame();
            self.copy_sprite_row();
        }
        match dot {
            0 => if self.line != PRE_LINE { self.a12(self.ctrl & 0x10 != 0, self.clock) },
            1..=256 => {
                if self.line >= 0 {
                    self.output_dot(dot as usize - 1);
                    self.search_dot(dot);
                }
                self.fetch_dot(dot);
                if dot == 256 { self.v = step_y(self.v); }
            }
            257..=320 => {
                if dot == 257 {
                    self.v = load_x(self.v, self.t);
                    self.clear_row();
                    self.eval = Eval::default();
                    self.zero_here = self.zero_next;
                }
                self.oam_addr = 0;
                if self.line == PRE_LINE && (280..=304).contains(&dot) { self.v = load_y(self.v, self.t); }
                let step = dot - 257;
                match step & 7 {
                    0 => self.a12(false, self.clock),
                    4 => {
                        let address = self.sprite_pattern(step as usize >> 3).0;
                        self.a12(address & 0x1000 != 0, self.clock);
                    }
                    7 => self.units[step as usize >> 3] = self.fetch_sprite(step as usize >> 3),
                    _ => {}
                }
            }
            321..=336 => self.fetch_dot(dot),
            _ => {
                if dot == 337 { self.a12(false, self.clock); }
                if dot & 1 == 0 { self.next_id = self.get(0x2000 | self.v & 0x0FFF); }
            }
        }
        self.advance(1);
    }

    /// 背景：每 8 點讀進一塊，同時把正在畫的往左推。
    fn fetch_dot(&mut self, dot: u16) {
        match dot - 1 & 7 {
            0 => self.a12(false, self.clock),
            1 => {
                self.next_id = self.get(0x2000 | self.v & 0x0FFF);
                if self.text.enabled { self.note_cell(); }
            }
            3 => self.next_attr = self.get(attribute_address(self.v)) >> (self.v >> 4 & 4 | self.v & 2) & 3,
            4 => self.a12(self.ctrl & 0x10 != 0, self.clock),
            5 => {
                self.next_lo = self.get(self.pattern_address());
                if self.text.enabled { self.note_pattern(self.pattern_address()); }
            }
            7 => {
                self.next_hi = self.get(self.pattern_address() | 8);
                if self.text.enabled { self.note_pattern(self.pattern_address() | 8); }
            }
            _ => {}
        }
        // 沒有新圖案補進來時，低位元那一面補 0、高位元那一面補 1，顏色沿用最後一塊的
        self.bg_lo <<= 1;
        self.bg_hi = self.bg_hi << 1 | 1;
        self.at_lo = self.at_lo << 1 | self.at_lo & 1;
        self.at_hi = self.at_hi << 1 | self.at_hi & 1;
        if dot & 7 == 0 {
            self.reload();
            if self.text.enabled { self.note_reload(); }
            self.v = step_x(self.v);
        }
    }

    fn output_dot(&mut self, x: usize) {
        self.build_row();
        let mut background = 0;
        if self.mask & 0x08 != 0 && (x >= 8 || self.mask & 0x02 != 0) {
            let bit = 15 - self.fine_x;
            background = (self.bg_lo >> bit & 1 | (self.bg_hi >> bit & 1) << 1
                | (self.at_lo >> bit & 1) << 2 | (self.at_hi >> bit & 1) << 3) as u8;
        }
        let sprite = if self.mask & 0x10 != 0 && (x >= 8 || self.mask & 0x04 != 0) { self.row[x] } else { 0 };
        let solid = background & 3 != 0;
        if solid && sprite & ZERO != 0 && x != 255 && self.status & 0x40 == 0 { self.hit_pending = true; }
        let in_front = sprite != 0 && (!solid || sprite & BEHIND == 0);
        let color = self.colors[if in_front { 16 | sprite & 15 } else { background } as usize];
        let at = (self.line as usize * 256 + x) * 4;
        self.frame_buffer[at..at + 4].copy_from_slice(&color.to_le_bytes());
        if self.text.enabled { self.note_pixel(x, background, in_front); }
    }

    /// 找下一條線的精靈：奇數點讀，偶數點寫。
    fn search_dot(&mut self, dot: u16) {
        if dot <= 64 {
            if dot & 1 == 0 { self.secondary_oam[dot as usize / 2 - 1] = 0xFF; }
            return;
        }
        if dot == 65 { self.eval = Eval::default(); }
        let mut eval = self.eval;
        if dot & 1 == 1 {
            eval.latch = self.oam[self.oam_addr as usize] & Self::oam_bits(self.oam_addr);
            self.eval = eval;
            return;
        }
        let before = self.oam_addr;
        let full = eval.index >= 32;
        let in_range = (self.line as u16).wrapping_sub(eval.latch as u16) < self.sprite_height();
        if dot == 66 { self.zero_next = in_range; }
        if eval.done {
            self.oam_addr = self.oam_addr.wrapping_add(4) & 0xFC;
            eval.latch = self.secondary_oam[eval.index as usize & 31];
        } else if full {
            if eval.copying > 0 {
                eval.copying -= 1;
                self.oam_addr = self.oam_addr.wrapping_add(1);
                eval.done = eval.copying == 0;
            } else if in_range {
                self.overflow_pending = true;
                eval.copying = 3;
                self.oam_addr = self.oam_addr.wrapping_add(1);
            } else {
                self.oam_addr = before.wrapping_add(4) & 0xFC | before.wrapping_add(1) & 3;
            }
            eval.latch = self.secondary_oam[0];
        } else {
            self.secondary_oam[eval.index as usize] = eval.latch;
            if eval.copying > 0 {
                eval.copying -= 1;
                eval.index += 1;
                self.oam_addr = self.oam_addr.wrapping_add(1);
                // 連第四個位元組也會拿去比；不在範圍內就順便對齊
                if eval.copying == 0 && !in_range { self.oam_addr &= 0xFC; }
            } else if in_range {
                eval.copying = 3;
                eval.index += 1;
                self.oam_addr = self.oam_addr.wrapping_add(1);
            } else {
                self.oam_addr = self.oam_addr.wrapping_add(4) & 0xFC;
            }
        }
        if self.oam_addr < 4 && before >= 0xFC { eval.done = true; }
        self.eval = eval;
    }

    // ============================================================
    // 修改層（翻譯後的字型）
    // ============================================================

    pub fn install_chr_overlays(&mut self, overlays: &[(usize, u8)]) {
        self.conditional.clear();
        self.base_overlays = overlays.iter().copied().filter(|(offset, _)| *offset < self.chr_len).collect();
        self.refresh_chr_overlays();
    }

    pub(crate) fn install_conditional_chr_overlay_pages(&mut self, pages: Vec<(u16, u8, bool, Vec<(usize, u8)>)>) {
        self.conditional = pages.into_iter()
            .map(|(guard_address, guard_value, require_active_table, overlays)|
                ConditionalChrOverlayPage { guard_address, guard_value, require_active_table, overlays })
            .collect();
        self.refresh_chr_overlays();
    }

    pub fn clear_chr_overlays(&mut self) {
        self.base_overlays.clear();
        self.conditional.clear();
        self.refresh_chr_overlays();
    }

    fn refresh_chr_overlays(&mut self) {
        if !self.plain.is_empty() { self.mem[..self.chr_len].copy_from_slice(&self.plain); }
        if self.base_overlays.is_empty() && self.conditional.is_empty() {
            self.plain.clear();
            self.overlay_mask.clear();
            return;
        }
        if self.plain.is_empty() { self.plain = self.mem[..self.chr_len].to_vec(); }
        self.overlay_mask.clear();
        self.overlay_mask.resize(self.chr_len, false);
        let conditional = std::mem::take(&mut self.conditional);
        for page in &conditional {
            let table = ((page.guard_address - 0x2000) >> 10) as u8;
            if self.nametable()[self.text_nametable_index(page.guard_address)] != page.guard_value
                || page.require_active_table && self.ctrl & 3 != table { continue; }
            for &(offset, value) in &page.overlays { self.put_overlay(offset, value); }
        }
        // 條件式的優先，所以固定的只補還沒換過的地方
        for index in 0..self.base_overlays.len() {
            let (offset, value) = self.base_overlays[index];
            if !self.overlay_mask[offset] { self.put_overlay(offset, value); }
        }
        self.conditional = conditional;
    }

    fn put_overlay(&mut self, offset: usize, value: u8) {
        if offset >= self.chr_len { return; }
        self.mem[offset] = value;
        self.overlay_mask[offset] = true;
    }

    // ============================================================
    // 翻譯用的紀錄
    // ============================================================

    pub fn set_text_provenance(&mut self, enabled: bool) {
        self.text.enabled = enabled;
        if enabled {
            self.text_provenance.resize(256 * 240, 0);
            self.text_background_provenance.resize(256 * 240, 0);
            self.text_fetched_cells.resize(2048, 0);
            self.text_frame_metadata.resize(2048 * 4, 0);
            self.text.generation.resize(4096, 0);
        } else {
            self.text_provenance.clear();
            self.text_background_provenance.clear();
            self.text_fetched_cells.clear();
            self.text_frame_metadata.clear();
        }
        self.clear_text_provenance();
    }

    pub fn clear_text_provenance(&mut self) {
        self.text_provenance.fill(0);
        self.text_background_provenance.fill(0);
        self.text_fetched_cells.fill(0);
        self.text_frame_metadata.fill(0);
        let mut generation = std::mem::take(&mut self.text.generation);
        generation.fill(0);
        self.text = TextRecord { enabled: self.text.enabled, generation, ..TextRecord::default() };
    }

    pub fn text_backdrop(&self) -> u32 { self.text.backdrop.unwrap_or(u32::MAX) }

    /// 這一格下次寫入後會是第幾次（0 留給「沒有」）。
    pub fn text_next_write_generation(&self, cell: usize) -> u32 {
        ((self.text.generation.get(cell).copied().unwrap_or(0) + 1) & 0x007F_FFFF) + 1
    }

    fn note_backdrop(&mut self) -> u32 {
        let (r, g, b) = PALETTE[(self.palette[0] & 0x3F) as usize];
        let color = u32::from_be_bytes([0, r, g, b]);
        self.text.backdrop = Some(match self.text.backdrop {
            Some(previous) if previous != color => u32::MAX,
            _ => color,
        });
        color
    }

    fn note_cell(&mut self) {
        let cell = self.text_nametable_index(0x2000 | self.v & 0x0FFF);
        self.text.next_source = cell as u16 + 1 | self.v & 0x7000;
        self.text.next_cell = (self.text.generation[cell] + 1) << 8 | self.next_id as u32;
    }

    /// 同一個編號換了別的字型就不是同一個字，所以連圖案在卡帶裡的位置一起記。
    fn note_pattern(&mut self, address: u16) {
        let slot = (address >> 10) as usize;
        let offset = self.win[slot] + (address & 0x3F0) as u32;
        let chr = if self.writable & 0xFF != 0 { u32::MAX } else { offset + 1 };
        if address & 8 == 0 { self.text.next_chr = chr; } else if self.text.next_chr != chr { self.text.next_chr = u32::MAX; }
    }

    fn note_reload(&mut self) {
        self.text.source_high = self.text.source_low;
        self.text.source_low = self.text.next_source;
        self.text.cell_high = self.text.cell_low;
        self.text.cell_low = self.text.next_cell;
        self.text.chr_high = self.text.chr_low;
        self.text.chr_low = self.text.next_chr;
    }

    fn note_pixel(&mut self, x: usize, background: u8, sprite_in_front: bool) {
        let at = self.line as usize * 256 + x;
        let first = (x & 7) + (self.fine_x as usize) < 8;
        let shown = self.mask & 0x08 != 0 && (x >= 8 || self.mask & 0x02 != 0);
        let (source, cell, chr) = if first {
            (self.text.source_high, self.text.cell_high, self.text.chr_high)
        } else {
            (self.text.source_low, self.text.cell_low, self.text.chr_low)
        };
        let source = if shown { source } else { 0 };
        self.text_background_provenance[at] = source;
        self.text_provenance[at] = if sprite_in_front { 0 } else { source };
        let backdrop = self.note_backdrop();
        if source & 0x0FFF == 0 || source & 0x0FFF > 2048 { return; }

        fn agree(slot: &mut u32, value: u32) { *slot = if *slot == 0 || *slot == value { value } else { u32::MAX }; }
        let index = (source & 0x0FFF) as usize - 1;
        // 畫到一半被改掉的格子，不能拿來蓋字
        agree(&mut self.text_fetched_cells[index], cell);
        agree(&mut self.text_frame_metadata[index * 4], cell);
        agree(&mut self.text_frame_metadata[index * 4 + 1], chr);
        agree(&mut self.text_frame_metadata[index * 4 + 2], backdrop + 1);
        if background & 3 != 0 {
            let (r, g, b) = PALETTE[(self.palette[background as usize] & 0x3F) as usize];
            let ink = &mut self.text_frame_metadata[index * 4 + 3];
            *ink = (*ink).max(u32::from_be_bytes([0, r, g, b]) + 1);
        }
    }
}

/// `find_sprites` 的結果。
struct Found {
    oam: [u8; 32],
    zero: bool,
    /// 在第幾點發現太多精靈，0 表示沒有
    overflow_dot: u16,
}

/// 只算 A12 會怎麼變，不動真正的狀態。
struct A12Trial {
    high: bool,
    low_at: u64,
    left: u32,
    found: u64,
}

impl A12Trial {
    fn set(&mut self, high: bool, clock: u64) {
        if high == self.high { return; }
        self.high = high;
        if !high {
            self.low_at = clock;
        } else if m2_falls(clock) - m2_falls(self.low_at) >= 3 && self.left > 0 {
            self.left -= 1;
            if self.left == 0 { self.found = clock; }
        }
    }
}
