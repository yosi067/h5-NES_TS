// ============================================================
// 超任的畫面晶片：把一條掃描線畫出來
// ============================================================
// 每一層先各自畫成 256 個點，再疊成主畫面和子畫面，最後混色、調亮度。
//
// 一個點用一個 u32 表示：最高 8 位元是前後順序（0 是什麼都沒有），接著 8 位元是「這一層能不能混色」
// 對應 $2131 的位元，低 16 位元是顏色。這樣兩層疊在一起只要取比較大的那個數。
// ============================================================

use super::ppu::{Ppu, SCREEN_HEIGHT, SCREEN_WIDTH};

type Line = [u32; SCREEN_WIDTH];

/// 混色位元在一個點裡的位置
const MATH: u32 = 16;
const ORDER: u32 = 24;
const BACKDROP: u32 = 0x20 << MATH;

/// 圖塊的一排是一個位元一個點、分在不同的位元組；這兩張表把一個位元組攤成 8 個點（另一張左右相反）
const SPREAD: [u64; 256] = spread(false);
const SPREAD_FLIPPED: [u64; 256] = spread(true);

const fn spread(flipped: bool) -> [u64; 256] {
    let mut table = [0u64; 256];
    let mut byte = 0;
    while byte < 256 {
        let mut dot = 0;
        while dot < 8 {
            let bit = if flipped { dot } else { 7 - dot };
            table[byte] |= ((byte >> bit & 1) as u64) << (dot * 8);
            dot += 1;
        }
        byte += 1;
    }
    table
}

/// 每種模式裡，各個背景用幾個位元表示顏色（0 是沒有這個背景），以及誰在誰前面（數字大的在前面）
struct Mode {
    depth: [u8; 4],
    /// 背景 1–4，圖塊的優先位元是 0、1
    backgrounds: [[u8; 2]; 4],
    /// 精靈的優先 0–3
    sprites: [u8; 4],
}

const MODES: [Mode; 8] = [
    Mode { depth: [2, 2, 2, 2], backgrounds: [[8, 11], [7, 10], [2, 5], [1, 4]], sprites: [3, 6, 9, 12] },
    Mode { depth: [4, 4, 2, 0], backgrounds: [[6, 9], [5, 8], [1, 3], [0, 0]], sprites: [2, 4, 7, 10] },
    Mode { depth: [4, 4, 0, 0], backgrounds: [[3, 7], [1, 5], [0, 0], [0, 0]], sprites: [2, 4, 6, 8] },
    Mode { depth: [8, 4, 0, 0], backgrounds: [[3, 7], [1, 5], [0, 0], [0, 0]], sprites: [2, 4, 6, 8] },
    Mode { depth: [8, 2, 0, 0], backgrounds: [[3, 7], [1, 5], [0, 0], [0, 0]], sprites: [2, 4, 6, 8] },
    Mode { depth: [4, 2, 0, 0], backgrounds: [[3, 7], [1, 5], [0, 0], [0, 0]], sprites: [2, 4, 6, 8] },
    Mode { depth: [4, 0, 0, 0], backgrounds: [[2, 5], [0, 0], [0, 0], [0, 0]], sprites: [1, 3, 4, 6] },
    Mode { depth: [8, 0, 0, 0], backgrounds: [[2, 2], [0, 0], [0, 0], [0, 0]], sprites: [1, 3, 4, 5] },
];
/// 模式 1，背景 3 的優先圖塊排到最前面
const MODE_1_TEXT_IN_FRONT: Mode = Mode { depth: [4, 4, 2, 0], backgrounds: [[5, 8], [4, 7], [1, 10], [0, 0]], sprites: [2, 3, 6, 9] };
/// 模式 7，同一張圖當成兩層
const MODE_7_TWO_LAYERS: Mode = Mode { depth: [8, 8, 0, 0], backgrounds: [[3, 3], [1, 5], [0, 0], [0, 0]], sprites: [2, 4, 6, 7] };

/// 精靈的寬、高：$2101 選一組，每個精靈再選小或大
const SPRITE_SIZES: [[(u8, u8); 2]; 8] = [
    [(8, 8), (16, 16)], [(8, 8), (32, 32)], [(8, 8), (64, 64)], [(16, 16), (32, 32)],
    [(16, 16), (64, 64)], [(32, 32), (64, 64)], [(16, 32), (32, 64)], [(16, 32), (32, 32)],
];
const SPRITES_PER_LINE: usize = 32;
const TILES_PER_LINE: usize = 34;

/// 一格最多畫幾條線（$2133 位元 2 打開時是 239 條，平常 224 條）
const MOST_LINES: usize = 239;

const LAYER_SPRITES: usize = 4;
const LAYER_COLOR: usize = 5;

/// 畫好的畫面，和算過就留著、設定變了才重算的東西
pub(super) struct Output {
    /// 上一張畫完的。遊戲一次搬很多資料時會跨過一整格，正在畫的不能直接拿去顯示。
    shown: Vec<u8>,
    pub shown_size: (usize, usize),
    /// 正在畫的：從第一條線放起，最多 239 條
    rgba: Vec<u8>,
    width: usize,
    height: usize,
    /// 這一格是交錯顯示的第一格：另一場還沒有畫面，兩排都先畫一樣的
    both_fields: bool,

    pub sprites_stale: bool,
    sprite_top: [u8; 128],
    /// 0 是整個在畫面左邊外面
    sprite_height: [u8; 128],

    pub windows_stale: bool,
    /// 每一層的視窗：露出來的點是全 1，被遮住的是 0；沒開視窗就是 None
    windows: [Option<Box<Line>>; 6],

    /// 現在亮度下，紅、綠、藍各 32 級對應的輸出
    levels: [[u32; 32]; 3],
    levels_for: u8,
}

impl Output {
    pub fn new() -> Self {
        Output {
            shown: vec![0; SCREEN_WIDTH * 2 * SCREEN_HEIGHT * 2 * 4],
            shown_size: (SCREEN_WIDTH, SCREEN_HEIGHT),
            rgba: vec![0; SCREEN_WIDTH * 2 * MOST_LINES * 2 * 4],
            width: SCREEN_WIDTH,
            height: SCREEN_HEIGHT,
            both_fields: false,
            sprites_stale: true, sprite_top: [0; 128], sprite_height: [0; 128],
            windows_stale: true, windows: Default::default(),
            levels: [[0; 32]; 3], levels_for: 0xFF,
        }
    }

    pub fn pixels(&self) -> &[u8] {
        &self.shown[..self.shown_size.0 * self.shown_size.1 * 4]
    }

    /// 一張畫完了，可以拿去顯示。239 條線的取中間的 224 條，和其他遊戲一樣高。
    ///
    /// 要等畫完才知道是哪一種：《超時空之鑰》的戰鬥視窗會把那個設定打開一條線又關掉，
    /// 每條線各自判斷的話，那條線會跑到上面 7 排的地方。
    pub fn finish(&mut self, lines: usize) {
        let skipped = (lines - SCREEN_HEIGHT) / 2 * (self.height / SCREEN_HEIGHT);
        let bytes = self.width * 4;
        let picture = &self.rgba[skipped * bytes..][..self.height * bytes];
        self.shown[..picture.len()].copy_from_slice(picture);
        self.shown_size = (self.width, self.height);
    }

    fn set_brightness(&mut self, brightness: u8) {
        if self.levels_for == brightness {
            return;
        }
        self.levels_for = brightness;
        for level in 0..32u32 {
            let full = level << 3 | level >> 2;
            let value = (full * brightness as u32 * 2 + 15) / 30;
            self.levels[0][level as usize] = value | 0xFF00_0000;
            self.levels[1][level as usize] = value << 8;
            self.levels[2][level as usize] = value << 16;
        }
    }

    #[inline(always)]
    fn rgba(&self, color: u32) -> u32 {
        self.levels[0][(color & 31) as usize] | self.levels[1][(color >> 5 & 31) as usize] | self.levels[2][(color >> 10 & 31) as usize]
    }

    /// 這一格開始出現 512 點寬的線：前面畫好的每個點變成兩個
    fn widen(&mut self) {
        for row in (0..MOST_LINES * (self.height / SCREEN_HEIGHT)).rev() {
            for x in (0..SCREEN_WIDTH).rev() {
                let from = (row * SCREEN_WIDTH + x) * 4;
                let dot: [u8; 4] = self.rgba[from..from + 4].try_into().unwrap();
                let to = (row * SCREEN_WIDTH + x) * 8;
                self.rgba[to..to + 4].copy_from_slice(&dot);
                self.rgba[to + 4..to + 8].copy_from_slice(&dot);
            }
        }
        self.width = SCREEN_WIDTH * 2;
    }

    /// 寫一條線：dots 是 256 或 512 個輸出的點
    fn put(&mut self, row: usize, dots: &[u32]) {
        if dots.len() > self.width {
            self.widen();
        }
        let bytes = self.width * 4;
        let line = &mut self.rgba[row * bytes..][..bytes];
        if dots.len() == self.width {
            for (to, dot) in line.chunks_exact_mut(4).zip(dots) {
                to.copy_from_slice(&dot.to_le_bytes());
            }
        } else {
            for (to, dot) in line.chunks_exact_mut(8).zip(dots) {
                to[..4].copy_from_slice(&dot.to_le_bytes());
                to[4..].copy_from_slice(&dot.to_le_bytes());
            }
        }
    }
}

/// 混色時把紅綠藍分開放，每個顏色旁邊留空位，加減就不會互相影響
#[inline(always)]
fn apart(color: u32) -> u32 {
    color & 0x1F | (color & 0x3E0) << 5 | (color & 0x7C00) << 10
}

#[inline(always)]
fn together(color: u32) -> u32 {
    color & 0x1F | color >> 5 & 0x3E0 | color >> 10 & 0x7C00
}

const FULL: u32 = 0x1F | 0x1F << 10 | 0x1F << 20;
const OVER: u32 = 0x20 | 0x20 << 10 | 0x20 << 20;

/// 兩個顏色相加（最多到 31）或相減（最少到 0），可以再除以 2
#[inline(always)]
fn blend(a: u32, b: u32, subtract: bool, half: bool) -> u32 {
    if subtract {
        let rest = (a | OVER) - b;
        let positive = rest & OVER;
        let color = rest & (positive - (positive >> 5));
        if half { color >> 1 & FULL } else { color }
    } else {
        let sum = a + b;
        if half {
            return sum >> 1 & FULL;
        }
        let over = sum & OVER;
        (sum | (over - (over >> 5))) & FULL
    }
}

/// 8 位元的點直接當成顏色（$2130 位元 0），缺的低位元由圖塊的調色盤編號補上
#[inline(always)]
fn direct_color(index: u32, palette: u32) -> u32 {
    let red = (index & 7) << 2 | (palette & 1) << 1;
    let green = (index >> 3 & 7) << 2 | palette & 2;
    let blue = (index >> 6 & 3) << 3 | palette & 4;
    red | green << 5 | blue << 10
}

#[inline(always)]
fn stack(screen: &mut Line, layer: &Line, window: Option<&Line>) {
    match window {
        None => for (dot, new) in screen.iter_mut().zip(layer) {
            *dot = (*dot).max(*new);
        },
        Some(shown) => for ((dot, new), shown) in screen.iter_mut().zip(layer).zip(shown) {
            *dot = (*dot).max(*new & *shown);
        },
    }
}

impl Ppu {
    /// 一條掃描線開始
    pub(super) fn start_line(&mut self, line: u16) {
        self.line = line;
        if line == 0 {
            self.start_picture();
        }
        self.count_mosaic();
    }

    fn start_picture(&mut self) {
        (self.too_many_sprites, self.too_many_tiles) = (false, false);
        let tall = self.setini & 1 != 0;
        let height = if tall { SCREEN_HEIGHT * 2 } else { SCREEN_HEIGHT };
        // 交錯顯示時另一場的畫面還留著，寬度也要跟著留
        self.output.both_fields = tall && height != self.output.height;
        if !tall || self.output.both_fields {
            self.output.width = SCREEN_WIDTH;
        }
        self.output.height = height;
    }

    /// 畫現在這條線（self.line，第一條看得見的是 1）
    pub(super) fn render_line(&mut self) {
        let line = self.line;
        if line == 0 || line > self.visible_lines() {
            return;
        }
        let mut wide = [0u32; SCREEN_WIDTH * 2];
        let mut narrow = [0u32; SCREEN_WIDTH];
        let mut hires = false;
        if self.force_blank {
            self.output.set_brightness(0);
            narrow.fill(self.output.rgba(0));
        } else {
            hires = matches!(self.bg_mode, 5 | 6) || self.setini & 0x08 != 0;
            self.draw(hires, &mut narrow, &mut wide);
        }

        let row = line as usize - 1;
        let dots: &[u32] = if hires { &wide } else { &narrow };
        if self.output.height == SCREEN_HEIGHT {
            self.output.put(row, dots);
        } else {
            self.output.put(row * 2 + self.field as usize, dots);
            if self.output.both_fields {
                self.output.put(row * 2 + !self.field as usize, dots);
            }
        }
    }

    fn draw(&mut self, hires: bool, narrow: &mut Line, wide: &mut [u32; SCREEN_WIDTH * 2]) {
        self.output.set_brightness(self.brightness);
        if self.output.windows_stale {
            self.output.windows_stale = false;
            for layer in 0..6 {
                self.output.windows[layer] = self.window(layer);
            }
        }

        let two_layers = self.setini & 0x40 != 0;
        let mode = match self.bg_mode {
            1 if self.bg3_priority => &MODE_1_TEXT_IN_FRONT,
            7 if two_layers => &MODE_7_TWO_LAYERS,
            mode => &MODES[mode as usize & 7],
        };

        // 子畫面只有混色或 512 點寬的時候才看得到
        let adds_sub = self.cgwsel & 0x02 != 0;
        let mixes = self.cgadsub & 0x3F != 0 && self.cgwsel >> 4 & 3 != 3;
        let sub_seen = hires || (mixes && adds_sub);

        let mut main = [BACKDROP | self.cgram[0] as u32; SCREEN_WIDTH];
        let mut sub = [0u32; SCREEN_WIDTH];

        for bg in 0..4 {
            let bit = 1 << bg;
            let (on_main, on_sub) = (self.tm & bit != 0, sub_seen && self.ts & bit != 0);
            if mode.depth[bg] == 0 || !(on_main || on_sub) {
                continue;
            }
            let order = mode.backgrounds[bg].map(|order| (order as u32) << ORDER | (bit as u32) << MATH);
            if matches!(self.bg_mode, 5 | 6) {
                // 512 個點：雙數的給子畫面，單數的給主畫面
                let dots = self.wide_background(bg, mode.depth[bg], order);
                let (mut left, mut right) = ([0u32; SCREEN_WIDTH], [0u32; SCREEN_WIDTH]);
                for (x, pair) in dots.chunks_exact(2).enumerate() {
                    (left[x], right[x]) = (pair[0], pair[1]);
                }
                if on_main { self.show(&mut main, &right, self.tmw, bg); }
                if on_sub { self.show(&mut sub, &left, self.tsw, bg); }
            } else {
                let dots = if self.bg_mode == 7 { self.mode_7(bg, order) } else { self.background(bg, mode.depth[bg], order) };
                if on_main { self.show(&mut main, &dots, self.tmw, bg); }
                if on_sub { self.show(&mut sub, &dots, self.tsw, bg); }
            }
        }

        let mut dots = [0u32; SCREEN_WIDTH];
        if self.sprites(mode.sprites, &mut dots) {
            if self.tm & 0x10 != 0 { self.show(&mut main, &dots, self.tmw, LAYER_SPRITES); }
            if sub_seen && self.ts & 0x10 != 0 { self.show(&mut sub, &dots, self.tsw, LAYER_SPRITES); }
        }

        self.compose(&main, &sub, hires, narrow, wide);
    }

    #[inline(always)]
    fn show(&self, screen: &mut Line, layer: &Line, windowed: u8, index: usize) {
        let window = if windowed >> index & 1 != 0 { self.output.windows[index].as_deref() } else { None };
        stack(screen, layer, window);
    }

    // === 視窗 ===

    /// 一層的兩個視窗合起來遮住哪些點
    fn window(&self, layer: usize) -> Option<Box<Line>> {
        let settings = [self.w12sel, self.w12sel >> 4, self.w34sel, self.w34sel >> 4, self.wobjsel, self.wobjsel >> 4][layer];
        let logic = (if layer < 4 { self.wbglog >> (layer * 2) } else { self.wobjlog >> ((layer - 4) * 2) }) & 3;
        let (one, two) = (settings & 2 != 0, settings & 8 != 0);
        if !one && !two {
            return None;
        }
        let mut shown = Box::new([0u32; SCREEN_WIDTH]);
        for (x, shown) in shown.iter_mut().enumerate() {
            let x = x as u8;
            let in_one = (self.wh[0] <= x && x <= self.wh[1]) != (settings & 1 != 0);
            let in_two = (self.wh[2] <= x && x <= self.wh[3]) != (settings & 4 != 0);
            let covered = match (one, two) {
                (true, false) => in_one,
                (false, _) => in_two,
                _ => match logic {
                    0 => in_one | in_two,
                    1 => in_one & in_two,
                    2 => in_one ^ in_two,
                    _ => in_one == in_two,
                },
            };
            *shown = if covered { 0 } else { !0 };
        }
        Some(shown)
    }

    // === 背景 ===

    /// 馬賽克現在畫到一格裡的第幾條線，是晶片自己在每條線開頭數的。
    /// 遊戲中途改大小，要等這一格畫完才換；全部關掉再打開，才會從下一條線重新開始。
    fn count_mosaic(&mut self) {
        self.mosaic_left = self.mosaic_left.saturating_sub(1);
        self.mosaic_row += 1;
        if self.mosaic_left == 0 || self.line == 1 {
            self.mosaic_left = if self.mosaic & 0x0F != 0 { (self.mosaic >> 4) + 1 } else { 0 };
            self.mosaic_row = 0;
        }
    }

    fn has_mosaic(&self, bg: usize) -> bool {
        self.mosaic >> bg & 1 != 0
    }

    /// 這個背景在這條線要拿第幾條線的內容
    fn source_line(&self, bg: usize) -> i32 {
        let line = self.line as i32;
        if self.has_mosaic(bg) {
            line - self.mosaic_row as i32
        } else {
            line
        }
    }

    fn vram_word(&self, at: usize) -> u16 {
        let at = at & 0xFFFE;
        u16::from_le_bytes([self.vram[at], self.vram[at + 1]])
    }

    /// 地圖上 (x, y) 那一格放的是哪個圖塊。x 以一般的點為單位，wide_tile 是這一格有 16 點寬。
    #[inline(always)]
    fn map_entry(&self, bg: usize, wide_tile: bool, x: usize, y: usize) -> u16 {
        let column = x >> (3 + wide_tile as usize);
        let row = y >> (3 + self.bg_tile_size[bg] as usize);
        let size = self.bg_tilemap_size[bg];
        let mut at = self.bg_tilemap_addr[bg] as usize + ((row & 31) << 6 | (column & 31) << 1);
        if size & 1 != 0 && column & 32 != 0 {
            at += 0x800;
        }
        if size & 2 != 0 && row & 32 != 0 {
            at += if size & 1 != 0 { 0x1000 } else { 0x800 };
        }
        self.vram_word(at)
    }

    /// 讀圖塊的一排 8 個點，每個位元組是一個點的顏色編號
    #[inline(always)]
    fn tile_row(&self, at: usize, depth: u8, flipped: bool) -> u64 {
        let spread = if flipped { &SPREAD_FLIPPED } else { &SPREAD };
        let planes = |at: usize| {
            let at = at & 0xFFFE;
            spread[self.vram[at] as usize] | spread[self.vram[at + 1] as usize] << 1
        };
        let mut row = planes(at);
        if depth >= 4 {
            row |= planes(at + 16) << 2;
        }
        if depth == 8 {
            row |= planes(at + 32) << 4 | planes(at + 48) << 6;
        }
        row
    }

    fn background(&self, bg: usize, depth: u8, order: [u32; 2]) -> Line {
        let mut dots = [0u32; SCREEN_WIDTH + 16];
        self.tiles::<false>(bg, depth, order, self.source_line(bg), &mut dots);
        let mut line: Line = dots[8..8 + SCREEN_WIDTH].try_into().unwrap();
        self.apply_mosaic(bg, 1, &mut line);
        line
    }

    fn wide_background(&self, bg: usize, depth: u8, order: [u32; 2]) -> [u32; SCREEN_WIDTH * 2] {
        let mut dots = [0u32; (SCREEN_WIDTH + 16) * 2];
        let mut line = self.source_line(bg);
        if self.setini & 1 != 0 {
            line = line * 2 + (self.field && !self.has_mosaic(bg)) as i32;
        }
        self.tiles::<true>(bg, depth, order, line, &mut dots);
        let mut wide: [u32; SCREEN_WIDTH * 2] = dots[16..16 + SCREEN_WIDTH * 2].try_into().unwrap();
        self.apply_mosaic(bg, 2, &mut wide);
        wide
    }

    fn apply_mosaic(&self, bg: usize, dots_per_pixel: usize, line: &mut [u32]) {
        let size = ((self.mosaic >> 4) as usize + 1) * dots_per_pixel;
        if self.has_mosaic(bg) && size > 1 {
            for block in line.chunks_mut(size) {
                let first = block[0];
                block.fill(first);
            }
        }
    }

    /// 畫一個背景的 33 排圖塊。out 左右各多 8 個（WIDE 的話 16 個）點，圖塊超出畫面也不用另外判斷。
    fn tiles<const WIDE: bool>(&self, bg: usize, depth: u8, order: [u32; 2], line: i32, out: &mut [u32]) {
        let dots_per_tile = if WIDE { 16 } else { 8 };
        let wide_tile = self.bg_tile_size[bg] && !WIDE;
        let tall_tile = self.bg_tile_size[bg];
        let first_color = if self.bg_mode == 0 { bg * 32 } else { 0 };
        let direct = depth == 8 && self.cgwsel & 1 != 0;
        let moves_per_column = matches!(self.bg_mode, 2 | 4 | 6);
        let scroll = self.bg_hscroll[bg] as usize & 0x3FF;
        let characters = self.bg_chr_addr[bg] as usize;

        for column in 0..33 {
            let mut x = column * 8 + (scroll & !7);
            let mut y = (line + self.bg_vscroll[bg] as i32) as usize;
            if moves_per_column && column > 0 {
                self.column_scroll(bg, WIDE, column, line, &mut x, &mut y);
            }
            let entry = self.map_entry(bg, wide_tile, x, y);
            let (flip_x, flip_y) = (entry & 0x4000 != 0, entry & 0x8000 != 0);
            let palette = entry as usize >> 10 & 7;
            let dot = order[entry as usize >> 13 & 1];

            let mut tile = entry as usize;
            if tall_tile && (y & 8 != 0) != flip_y { tile += 16; }
            if wide_tile && (x & 8 != 0) != flip_x { tile += 1; }
            let row = if flip_y { 7 - (y & 7) } else { y & 7 };
            let address = |tile: usize| characters + (tile & 0x3FF) * 8 * depth as usize + row * 2;
            let colors = first_color + if depth == 8 { 0 } else { palette << depth };

            let to = &mut out[(column + 1) * dots_per_tile - (scroll & 7) * (dots_per_tile / 8)..][..dots_per_tile];
            let mut paint = |to: &mut [u32], row: u64| {
                if row == 0 {
                    return;
                }
                for (i, to) in to.iter_mut().enumerate() {
                    let index = (row >> (i * 8)) as u8 as usize;
                    if index != 0 {
                        *to = dot | if direct { direct_color(index as u32, palette as u32) } else { self.cgram[(colors + index) & 0xFF] as u32 };
                    }
                }
            };
            if WIDE {
                // 512 點寬的時候，一格固定是左右兩個圖塊
                let (left, right) = to.split_at_mut(8);
                paint(left, self.tile_row(address(tile + flip_x as usize), depth, flip_x));
                paint(right, self.tile_row(address(tile + !flip_x as usize), depth, flip_x));
            } else {
                paint(to, self.tile_row(address(tile), depth, flip_x));
            }
        }
    }

    /// 模式 2、4、6：背景 3 的地圖不拿來顯示，而是告訴每一排圖塊要捲到哪裡。最左邊那排不受影響。
    fn column_scroll(&self, bg: usize, wide: bool, column: usize, line: i32, x: &mut usize, y: &mut usize) {
        let applies = 0x2000u16 << bg;
        let at = (column - 1) * 8 + (self.bg_hscroll[2] as usize & !7);
        let from = self.bg_vscroll[2] as usize;
        let wide_tile = self.bg_tile_size[2] && !wide;
        let first = self.map_entry(2, wide_tile, at, from);
        let (mut across, mut down) = (first & applies != 0, false);
        let mut second = first;
        if self.bg_mode == 4 {
            // 只有一個值，最高位元決定是水平還是垂直
            down = across && first & 0x8000 != 0;
            across &= !down;
        } else {
            second = self.map_entry(2, wide_tile, at, from + 8);
            down |= second & applies != 0;
        }
        if across {
            *x = column * 8 + (first as usize & 0x3F8);
        }
        if down {
            *y = (line + (second as i32 & 0x3FF)) as usize;
        }
    }

    // === 模式 7：一張會旋轉、縮放的大圖 ===

    fn mode_7(&self, bg: usize, order: [u32; 2]) -> Line {
        // 兩層都看背景 1 的馬賽克決定直的方向，橫的各看各的
        let mut line = self.source_line(0);
        if self.m7sel & 2 != 0 {
            line = 255 - line;
        }
        let (a, b, c, d) = (self.m7a as i32, self.m7b as i32, self.m7c as i32, self.m7d as i32);
        let (center_x, center_y) = (self.m7x as i32, self.m7y as i32);
        // 晶片裡這個差只有 10 位元加正負號
        let keep = |v: i32| if v & 0x2000 != 0 { v | !0x3FF } else { v & 0x3FF };
        let (move_x, move_y) = (keep(self.m7hofs as i32 - center_x), keep(self.m7vofs as i32 - center_y));

        let mut at_x = (a * move_x & !63) + (b * move_y & !63) + (b * line & !63) + (center_x << 8);
        let mut at_y = (c * move_x & !63) + (d * move_y & !63) + (d * line & !63) + (center_y << 8);
        let (mut step_x, mut step_y) = (a, c);
        if self.m7sel & 1 != 0 {
            at_x += a * 255;
            at_y += c * 255;
            (step_x, step_y) = (-a, -c);
        }

        let outside = self.m7sel >> 6;
        let direct = bg == 0 && self.cgwsel & 1 != 0;
        let mut dots = [0u32; SCREEN_WIDTH];
        for dot in dots.iter_mut() {
            let (x, y) = (at_x >> 8, at_y >> 8);
            at_x += step_x;
            at_y += step_y;
            let mut tile = 0;
            if (x | y) & !1023 == 0 || outside < 2 {
                tile = self.vram[((y & 0x3F8) << 5 | (x & 0x3F8) >> 2) as usize];
            } else if outside == 2 {
                continue;
            }
            let index = self.vram[(tile as usize) << 7 | ((y & 7) << 4 | (x & 7) << 1 | 1) as usize];
            if bg == 1 {
                // 第二層：最高位元是優先，剩下 7 位元是顏色
                if index & 0x7F != 0 {
                    *dot = order[(index >> 7) as usize] | self.cgram[(index & 0x7F) as usize] as u32;
                }
            } else if index != 0 {
                *dot = order[0] | if direct { direct_color(index as u32, 0) } else { self.cgram[index as usize] as u32 };
            }
        }
        self.apply_mosaic(bg, 1, &mut dots);
        dots
    }

    // === 精靈 ===

    /// 高度變成 0 的精靈整個在畫面左邊外面，不佔名額
    fn measure_sprites(&mut self) {
        self.output.sprites_stale = false;
        let sizes = SPRITE_SIZES[self.obj_size as usize & 7];
        for i in 0..128 {
            let extra = self.oam[0x200 + i / 4] >> (i % 4 * 2);
            let (width, height) = sizes[(extra >> 1 & 1) as usize];
            let x = self.oam[i * 4] as u16 | (extra as u16 & 1) << 8;
            self.output.sprite_top[i] = self.oam[i * 4 + 1];
            // X 剛好是 256 的精靈看不到，但晶片還是會算進名額
            let hidden = x > 256 && x + width as u16 <= 512;
            self.output.sprite_height[i] = if hidden { 0 } else { height >> (self.setini >> 1 & 1) };
        }
    }

    /// 畫這條線上的精靈。回傳有沒有畫到東西。
    fn sprites(&mut self, order: [u8; 4], dots: &mut Line) -> bool {
        if self.output.sprites_stale {
            self.measure_sprites();
        }
        let row = (self.line - 1) as u8;
        let first = if self.oam_priority { (self.oam_addr >> 2 & 0x7F) as usize } else { 0 };
        let mut on_line = [false; 128];
        for ((on, top), height) in on_line.iter_mut().zip(&self.output.sprite_top).zip(&self.output.sprite_height) {
            *on = row.wrapping_sub(*top) < *height;
        }

        // 一條線最多 32 個精靈，照順序先到先得
        let mut found = [0u8; SPRITES_PER_LINE];
        let mut count = 0;
        for n in 0..128 {
            let i = (first + n) & 0x7F;
            if on_line[i] {
                if count == SPRITES_PER_LINE {
                    self.too_many_sprites = true;
                    break;
                }
                found[count] = i as u8;
                count += 1;
            }
        }
        if count == 0 {
            return false;
        }

        // 圖塊從最後一個精靈往回拿，最多 34 塊；拿不到的是排在前面的精靈。後畫的蓋掉先畫的，所以前面的精靈在上面。
        let sizes = SPRITE_SIZES[self.obj_size as usize & 7];
        let half_height = self.setini & 2 != 0;
        let mut line = [0u32; SCREEN_WIDTH + 16];
        let mut tiles = 0;
        for &i in found[..count].iter().rev() {
            let i = i as usize;
            let [x, top, tile, attributes] = self.oam[i * 4..][..4] else { unreachable!() };
            let extra = self.oam[0x200 + i / 4] >> (i % 4 * 2);
            let x = x as usize | (extra as usize & 1) << 8;
            let (width, height) = sizes[(extra >> 1 & 1) as usize];
            let (flip_x, flip_y) = (attributes & 0x40 != 0, attributes & 0x80 != 0);

            let mut y = row.wrapping_sub(top);
            if half_height {
                y <<= 1;
            }
            if flip_y {
                // 長方形的精靈是上下兩個正方形各自翻
                y = if width == height || y < width { width - 1 - y } else { width * 3 - 1 - y };
            }
            if half_height {
                y = if flip_y { y - self.field as u8 } else { y + self.field as u8 };
            }

            let mut base = self.obj_base as usize;
            if attributes & 1 != 0 {
                base += self.obj_name_select as usize;
            }
            let tile_y = (tile >> 4).wrapping_add(y >> 3) & 15;
            let palette = attributes as usize >> 1 & 7;
            let dot = (order[attributes as usize >> 4 & 3] as u32) << ORDER | if palette >= 4 { 0x10 << MATH } else { 0 };

            let across = width as usize / 8;
            for n in 0..across {
                let at = (x + n * 8) & 511;
                if x != 256 && (256..505).contains(&at) {
                    continue;
                }
                if tiles == TILES_PER_LINE {
                    self.too_many_tiles = true;
                    break;
                }
                tiles += 1;
                if (256..505).contains(&at) {
                    continue;
                }
                let tile_x = (tile as usize + if flip_x { across - 1 - n } else { n }) & 15;
                let address = base + ((tile_y as usize) << 4 | tile_x) * 32 + (y & 7) as usize * 2;
                let row = self.tile_row(address, 4, flip_x);
                if row == 0 {
                    continue;
                }
                let to = &mut line[(at + 8) & 511..][..8];
                for (n, to) in to.iter_mut().enumerate() {
                    let index = (row >> (n * 8)) as usize & 15;
                    if index != 0 {
                        *to = dot | self.cgram[128 + palette * 16 + index] as u32;
                    }
                }
            }
        }
        dots.copy_from_slice(&line[8..8 + SCREEN_WIDTH]);
        true
    }

    // === 混色 ===

    fn compose(&self, main: &Line, sub: &Line, hires: bool, narrow: &mut Line, wide: &mut [u32; SCREEN_WIDTH * 2]) {
        let out = &self.output;
        let takes_part = (self.cgadsub & 0x3F) as u32;
        // 顏色視窗外面、裡面各要不要：把主畫面變黑、不混色
        let when = |setting: u8| match setting & 3 { 0 => [false; 2], 1 => [true, false], 2 => [false, true], _ => [true; 2] };
        let (blacken, keep) = (when(self.cgwsel >> 6), when(self.cgwsel >> 4));

        if !hires && blacken == [false; 2] && (takes_part == 0 || keep == [true; 2]) {
            for (to, dot) in narrow.iter_mut().zip(main) {
                *to = out.rgba(*dot);
            }
            return;
        }

        let window = out.windows[LAYER_COLOR].as_deref();
        let subtract = self.cgadsub & 0x80 != 0;
        let half = self.cgadsub & 0x40 != 0;
        let adds_sub = self.cgwsel & 0x02 != 0;
        let fixed = apart(self.fixed_color_r as u32 | (self.fixed_color_g as u32) << 5 | (self.fixed_color_b as u32) << 10);
        let backdrop = self.cgram[0] as u32;
        let paint = |color: u32| out.rgba(together(color));

        // 512 點寬時，左半點是子畫面的，和它左邊那個主畫面的點混色
        let mut before = (0, false, false, false);
        for x in 0..SCREEN_WIDTH {
            let (over, under) = (main[x], sub[x]);
            let inside = window.is_some_and(|shown| shown[x] == 0) as usize;
            let black = blacken[inside];
            let math = over >> MATH & takes_part != 0 && !keep[inside];
            let under_empty = under >> ORDER == 0;
            // 子畫面這一點沒有東西時，用固定色，而且不除以 2
            let uses_sub = adds_sub && !under_empty;
            let halves = half && !black && (uses_sub || !adds_sub);
            let color = apart(over);

            if hires {
                let under = apart(if under_empty { backdrop } else { under });
                let now = (if uses_sub { color } else { fixed }, math, black, halves);
                let (other, math, black, halves) = if x == 0 { now } else { before };
                before = now;
                let base = if black { 0 } else { under };
                wide[x * 2] = paint(if math { blend(base, other, subtract, halves) } else { base });
            }

            let base = if black { 0 } else { color };
            let mixed = if math { blend(base, if uses_sub { apart(under) } else { fixed }, subtract, halves) } else { base };
            if hires {
                wide[x * 2 + 1] = paint(mixed);
            } else {
                narrow[x] = paint(mixed);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: u16 = 0x001F;
    const GREEN: u16 = 0x03E0;
    const RED_DOT: [u8; 3] = [255, 0, 0];
    const GREEN_DOT: [u8; 3] = [0, 255, 0];
    const BLACK_DOT: [u8; 3] = [0, 0, 0];

    /// 開著畫面、亮度最大，背景 1 在主畫面上；第 1 色紅、第 2 色綠
    fn screen(mode: u8) -> Ppu {
        let mut ppu = Ppu::new();
        (ppu.bg_mode, ppu.brightness, ppu.force_blank, ppu.tm) = (mode, 15, false, 1);
        (ppu.cgram[1], ppu.cgram[2]) = (RED, GREEN);
        ppu.bg_tilemap_addr[0] = 0x1000;
        ppu
    }

    fn put_word(ppu: &mut Ppu, address: usize, value: u16) {
        ppu.vram[address..address + 2].copy_from_slice(&value.to_le_bytes());
    }

    /// 從第 0 條線跑到 line，每條線開始前可以改設定；回傳最後那條線畫出來的點
    fn draw(ppu: &mut Ppu, line: u16, mut before: impl FnMut(&mut Ppu, u16)) -> Vec<[u8; 3]> {
        for n in 0..=line {
            ppu.start_line(n);
            before(ppu, n);
            ppu.render_line();
        }
        ppu.finish_picture();
        let width = ppu.screen_size().0 * 4;
        ppu.framebuffer()[(line as usize - 1) * width..][..width].chunks(4).map(|dot| [dot[0], dot[1], dot[2]]).collect()
    }

    fn draw_line(ppu: &mut Ppu, line: u16) -> Vec<[u8; 3]> {
        draw(ppu, line, |_, _| {})
    }

    /// 跑完一整格，每條線開始前可以改設定；回傳畫好的每一排最左邊那個點
    fn rows(ppu: &mut Ppu, mut before: impl FnMut(&mut Ppu, u16)) -> Vec<[u8; 3]> {
        for line in 0..=239 {
            ppu.start_line(line);
            before(ppu, line);
            ppu.render_line();
            if line == ppu.visible_lines() { break; }
        }
        ppu.finish_picture();
        let width = ppu.screen_size().0 * 4;
        ppu.framebuffer().chunks(width).map(|row| [row[0], row[1], row[2]]).collect()
    }

    #[test]
    fn switching_to_239_lines_for_a_moment_does_not_move_the_picture() {
        // 《超時空之鑰》的戰鬥視窗滑進來時，$2133 只在一條線打開
        let mut ppu = screen(1);
        let picture = rows(&mut ppu, |ppu, line| {
            ppu.setini = if line == 9 { 0x04 } else { 0 };
            ppu.cgram[0] = if line == 9 { RED } else { GREEN };
        });
        assert_eq!(picture.len(), 224);
        let red: Vec<usize> = (0..224).filter(|row| picture[*row] == RED_DOT).collect();
        assert_eq!(red, [8]);
    }

    #[test]
    fn a_picture_of_239_lines_shows_the_middle_224() {
        for interlaced in [0, 1] {
            let mut ppu = screen(1);
            ppu.setini = 0x04 | interlaced;
            let picture = rows(&mut ppu, |ppu, line| ppu.cgram[0] = [GREEN, RED][(line == 8 || line == 231) as usize]);
            let height = 224 << interlaced;
            assert_eq!(picture.len(), height);
            assert_eq!((picture[0], picture[height - 1]), (RED_DOT, RED_DOT));
            assert_eq!(picture[height / 2], GREEN_DOT);
        }
    }

    fn scrolled(ppu: &Ppu, column: usize, line: i32) -> (usize, usize) {
        let (mut x, mut y) = (column * 8, line as usize);
        ppu.column_scroll(0, false, column, line, &mut x, &mut y);
        (x, y)
    }

    #[test]
    fn mode_2_moves_each_column_both_ways() {
        let mut ppu = screen(2);
        put_word(&mut ppu, 0, 0x2040); // 水平
        put_word(&mut ppu, 64, 0x2020); // 垂直
        assert_eq!(scrolled(&ppu, 1, 10), (8 + 64, 10 + 32));
        assert_eq!(scrolled(&ppu, 2, 10), (16, 10));
    }

    #[test]
    fn mode_4_moves_each_column_one_way() {
        let mut ppu = screen(4);
        put_word(&mut ppu, 0, 0x2040);
        assert_eq!(scrolled(&ppu, 1, 10), (8 + 64, 10));
        put_word(&mut ppu, 0, 0xA020);
        assert_eq!(scrolled(&ppu, 1, 10), (8, 10 + 32));
    }

    #[test]
    fn fine_text_keeps_all_512_dots() {
        let mut ppu = screen(5);
        ppu.ts = 1;
        ppu.vram[2] = 0b1010_1010; // 圖塊的第 1 排，在第 1 條線（第 0 排在畫面外）
        let dots = draw_line(&mut ppu, 1);
        assert_eq!(dots.len(), 512);
        assert_eq!(dots[..4], [RED_DOT, BLACK_DOT, RED_DOT, BLACK_DOT]);
    }

    #[test]
    fn fine_text_scrolls_in_normal_dots_and_lines() {
        // 第 0 格是紅的圖塊，右邊和下面那格是綠的
        let mut ppu = screen(5);
        put_word(&mut ppu, 0x1002, 2);
        put_word(&mut ppu, 0x1040, 2);
        for row in 0..8 {
            ppu.vram[row * 2] = 0xFF;
            ppu.vram[64 + row * 2 + 1] = 0xFF;
        }
        assert_eq!(draw_line(&mut ppu, 1)[1], RED_DOT);
        ppu.bg_hscroll[0] = 8;
        assert_eq!(draw_line(&mut ppu, 1)[1], GREEN_DOT);
        (ppu.bg_hscroll[0], ppu.bg_vscroll[0]) = (0, 7);
        assert_eq!(draw_line(&mut ppu, 1)[1], GREEN_DOT);
    }

    /// 背景 1 整片紅，背景 2 只有左邊第一格是綠的，調色盤第 0 色是綠的
    fn red_over_partly_green() -> Ppu {
        let mut ppu = screen(1);
        ppu.vram[..16].fill(0xFF);
        for row in 0..8 {
            ppu.vram[row * 2 + 1] = 0;
            ppu.vram[0x4020 + row * 2 + 1] = 0xFF;
        }
        (ppu.bg_tilemap_addr[1], ppu.bg_chr_addr[1]) = (0x2000, 0x4000);
        put_word(&mut ppu, 0x2000, 1);
        ppu.cgram[0] = GREEN;
        (ppu.ts, ppu.cgwsel, ppu.cgadsub) = (2, 0x02, 0x01);
        ppu
    }

    #[test]
    fn an_empty_sub_screen_adds_the_fixed_color_not_the_backdrop() {
        let mut ppu = red_over_partly_green();
        ppu.fixed_color_b = 31;
        let dots = draw_line(&mut ppu, 1);
        assert_eq!((dots[0], dots[8]), ([255, 255, 0], [255, 0, 255]));
    }

    #[test]
    fn half_brightness_mixing_is_skipped_where_the_sub_screen_is_empty() {
        let mut ppu = red_over_partly_green();
        ppu.cgadsub |= 0x40;
        let dots = draw_line(&mut ppu, 1);
        assert_eq!((dots[0], dots[8]), ([123, 123, 0], RED_DOT));
    }

    #[test]
    fn mode_7_sits_between_sprite_priority_zero_and_one() {
        for (priority, expected) in [(0u8, RED_DOT), (1, GREEN_DOT)] {
            let mut ppu = screen(7);
            ppu.tm = 0x11;
            (ppu.m7a, ppu.m7d) = (0x100, 0x100);
            for dot in 0..64 { ppu.vram[dot * 2 + 1] = 1; } // 第 0 塊圖整塊塗滿
            ppu.obj_base = 0x8000;
            ppu.vram[0x8000 + 32..0x8000 + 48].fill(0xFF);
            ppu.cgram[128 + 3] = GREEN;
            (ppu.oam[2], ppu.oam[3]) = (1, priority << 4);

            assert_eq!(draw_line(&mut ppu, 4)[0], expected, "優先 {priority}");
        }
    }

    #[test]
    fn a_line_shows_at_most_32_sprites() {
        let mut ppu = screen(1);
        ppu.tm = 0x10;
        ppu.vram[..16].fill(0xFF);
        for row in 0..8 { ppu.vram[row * 2 + 1] = 0; }
        ppu.cgram[128 + 1] = RED;
        for i in 0..128 {
            (ppu.oam[i * 4], ppu.oam[i * 4 + 1]) = (i as u8 * 2, if i < 33 { 0 } else { 0xE0 });
        }
        let dots = draw_line(&mut ppu, 1);
        // 第 31 個精靈蓋到 x = 69；第 32 個（從 0 數）會到 71，但是輪不到它
        assert_eq!((dots[69], dots[70]), (RED_DOT, BLACK_DOT));
        assert!(ppu.too_many_sprites && !ppu.too_many_tiles);
    }

    /// 背景 1 每條線的顏色不同：第 n 條線是調色盤第 n 色，紅的深淺就是 n
    fn stripes() -> Ppu {
        let mut ppu = screen(1);
        for tile in 0..4usize {
            for row in 0..8 {
                let color = tile * 8 + row;
                let at = tile * 32 + row * 2;
                for plane in 0..4 {
                    ppu.vram[at + plane / 2 * 16 + plane % 2] = if color >> plane & 1 != 0 { 0xFF } else { 0 };
                }
            }
            for column in 0..32 {
                put_word(&mut ppu, 0x1000 + tile * 64 + column * 2, tile as u16 | (tile as u16 >> 1) << 10);
            }
        }
        for color in 0..32 { ppu.cgram[color] = color as u16; }
        ppu
    }

    fn shades(ppu: &mut Ppu, lines: std::ops::RangeInclusive<u16>, change: impl Fn(&mut Ppu, u16)) -> Vec<u8> {
        lines.map(|line| draw(ppu, line, &change)[0][0] >> 3).collect()
    }

    #[test]
    fn mosaic_blocks_start_at_the_top_or_after_it_is_switched_on() {
        // 大小 4：第 1–4 條線一格，第 5–8 條線一格
        let mut ppu = stripes();
        ppu.write_register(0x2106, 0x31);
        assert_eq!(shades(&mut ppu, 1..=10, |_, _| {}), [1, 1, 1, 1, 5, 5, 5, 5, 9, 9]);

        // 第 2 條線才打開，從第 3 條線算起
        let switch_on = |ppu: &mut Ppu, line: u16| if line < 3 { ppu.write_register(0x2106, if line == 2 { 0x31 } else { 0 }) };
        assert_eq!(shades(&mut ppu, 3..=10, switch_on), [3, 3, 3, 3, 7, 7, 7, 7]);
    }

    #[test]
    fn mosaic_blocks_do_not_restart_when_another_background_joins() {
        // 大盜五右衛門過場時會在畫面中間多開一個背景
        let mut ppu = stripes();
        let join = |ppu: &mut Ppu, line: u16| ppu.write_register(0x2106, if line < 3 { 0x31 } else { 0x33 });
        assert_eq!(shades(&mut ppu, 1..=9, join), [1, 1, 1, 1, 5, 5, 5, 5, 9]);
    }

    #[test]
    fn a_new_mosaic_size_waits_for_the_current_block() {
        for (size, expected) in [(0x51, [1, 1, 1, 1, 5, 5, 5, 5, 5, 5, 11]), (0x11, [1, 1, 1, 1, 5, 5, 7, 7, 9, 9, 11])] {
            let mut ppu = stripes();
            let grow = |ppu: &mut Ppu, line: u16| ppu.write_register(0x2106, if line < 2 { 0x31 } else { size });
            assert_eq!(shades(&mut ppu, 1..=11, grow), expected);
        }
    }
}
