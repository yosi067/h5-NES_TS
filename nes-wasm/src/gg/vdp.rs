// ============================================================
// 畫面晶片（VDP）
// ============================================================
// 內部畫面是 256×192，Game Gear 的液晶只露出中間 160×144。
//
// 時間以處理器的時脈（T）計算，一條掃描線 228 T（342 點）、一格 262 條線。這裡的「一條線」從
// 垂直計數器加一的那一刻開始，照順序是：
//   第 -2 點        鎖定水平捲動
//   第 0、1 點      垂直計數器加一、垂直空白開始；掃描線中斷晚 1 點
//   第 26 點        這條線正式開始：遮不遮左邊、畫面有沒有開，都看這一刻
//   第 27 點起      每 8 點抓一欄背景，共 32 欄；空檔順便選下一條線的精靈，最多 8 個
//   第 35 點起      一點一點輸出，顏色在輸出的那一刻才查
// 垂直捲動一格只看一次。
//
// 平常一條線結束才一次畫完。遊戲在半路上改了暫存器、顏色或記憶體，就先用舊的值畫到那一點
// （settle）再改，所以改了之後從哪一點開始變，和真機一樣。
// ============================================================

use serde::{Deserialize, Serialize};

/// 一條掃描線幾個 T
pub const LINE: i32 = 228;
/// 一格幾條掃描線
pub const LINES: u16 = 262;
/// 一格幾個 T
pub const FRAME: i32 = LINE * LINES as i32;

pub const WIDTH: usize = 256;
/// 224 線是加高的模式，畫面最多這麼高
const TALLEST: usize = 240;
/// 顏色編號：0–31 是調色盤，32 是邊框色
const BACKDROP: u8 = 32;
/// 畫背景時的記號：這個點蓋在精靈前面
const IN_FRONT: u8 = 0x80;
/// 畫精靈時的記號：這個點還有另一個精靈
const HIT: u8 = 0x80;

/// 狀態暫存器
const STATUS_FRAME: u8 = 0x80;
const STATUS_OVERFLOW: u8 = 0x40;
const STATUS_COLLISION: u8 = 0x20;

/// 舊模式（SG-1000 留下來的）在 Master System 上的 16 色，和調色盤同一種寫法
const OLD_COLORS: [u8; 16] = [
    0x00, 0x00, 0x08, 0x0C, 0x10, 0x30, 0x01, 0x3C, 0x02, 0x03, 0x05, 0x0F, 0x04, 0x33, 0x15, 0x3F,
];

/// 一個位元組的 8 個位元攤開成 8 個點，最左邊的點放在最低的位元組
const SPREAD: [u64; 256] = {
    let mut table = [0u64; 256];
    let mut byte = 0;
    while byte < 256 {
        let mut x = 0;
        while x < 8 {
            if byte & (0x80 >> x) != 0 {
                table[byte] |= 1 << (x * 8);
            }
            x += 1;
        }
        byte += 1;
    }
    table
};

/// 一條線裡各件事發生在第幾點
const BEGIN: i32 = 26;
const FETCH: i32 = 27;
const OUTPUT: i32 = 35;

/// 畫到哪裡、埠寫到一半等內部狀態。欄位和順序就是存檔格式，不能改。
#[derive(Clone, Serialize, Deserialize)]
pub struct Live {
    // === 埠 ===
    addr: u16,
    code: u8,
    /// 控制埠寫了第一個位元組，等第二個
    half: bool,
    first: u8,
    /// 資料埠讀到的是上一次先讀好的值
    buffer: u8,
    /// Game Gear 一個顏色兩個位元組，先寫的那個放這裡
    color_low: u8,

    // === 時間 ===
    /// 現在是第幾條線：0 起是畫面，接著是垂直空白
    pub line: u16,
    /// 下一條線什麼時候開始（從這一格開頭算）
    pub next_line: i32,
    /// 這一格的畫面有幾條線（192、224、240），格子開頭才會改
    pub height: u16,
    pub h_latch: u8,

    /// 垂直捲動，畫面第 0 條線開始時鎖定
    vscroll: u8,

    // === 中斷 ===
    frame_pending: bool,
    line_pending: bool,
    /// 掃描線中斷是什麼時候立起來的
    line_from: i32,
    pub irq: bool,
    /// 處理器從什麼時候起看得到中斷
    pub irq_from: i32,
}

impl Live {
    fn new() -> Self {
        Live {
            addr: 0, code: 0, half: false, first: 0, buffer: 0, color_low: 0,
            line: 192, next_line: LINE, height: 192, h_latch: 0, vscroll: 0,
            frame_pending: false, line_pending: false, line_from: 0, irq: false, irq_from: 0,
        }
    }

    /// 存檔裡的值有沒有可能出現。time 是存檔的時間，下一條線一定在它後面、不超過一條線
    pub fn is_sane(&self, time: i32) -> bool {
        [time, self.line_from, self.irq_from].iter().all(|t| (0..FRAME).contains(t))
            && (time + 1..=time + LINE).contains(&self.next_line)
            && self.line < LINES && matches!(self.height, 192 | 224 | 240) && self.addr < 0x4000
    }
}

/// 正在畫的這條線。存檔一定在垂直空白的開頭，那時這些都用不到，所以不進存檔
struct Beam {
    /// 背景抓到第幾欄、輸出到第幾個點
    column: usize,
    dot: usize,
    /// 過了 BEGIN 沒有，和那時候看到的設定
    begun: bool,
    on: bool,
    masked: bool,
    hscroll: usize,
    /// 抓好的背景；沒對齊 8 點的時候，最後一欄會超出右邊
    background: [u8; WIDTH + 8],
    /// 這條線的精靈顏色，0 是沒有
    sprites: [u8; WIDTH],
    any_sprite: bool,
    /// 有沒有精靈碰在一起
    any_hit: bool,

    // === 幫下一條線選精靈 ===
    checked: usize,
    /// 選中的：第幾個精靈、要畫它的第幾列
    found: [(u8, u8); 8],
    count: usize,
    overflow: bool,
}

impl Beam {
    fn new() -> Self {
        Beam {
            column: 32, dot: WIDTH, begun: true, on: false, masked: false, hscroll: 0,
            background: [BACKDROP; WIDTH + 8], sprites: [0; WIDTH], any_sprite: false, any_hit: false,
            checked: 64, found: [(0, 0); 8], count: 0, overflow: false,
        }
    }
}

pub struct Vdp {
    pub is_game_gear: bool,
    pub vram: Box<[u8; 0x4000]>,
    /// Game Gear 32 個顏色各兩個位元組；Master System 只用前 32 個位元組
    pub cram: [u8; 64],
    pub regs: [u8; 11],
    pub status: u8,
    pub line_counter: u8,
    pub live: Live,
    beam: Beam,
    /// 顏色編號換成要輸出的 RGBA，最後一個是邊框色
    colors: [u32; 33],
    /// 整張內部畫面
    pub picture: Vec<u32>,
    /// 給外面的畫面
    pub frame: Vec<u32>,
}

impl Vdp {
    pub fn new(is_game_gear: bool) -> Self {
        let mut vdp = Vdp {
            is_game_gear,
            vram: Box::new([0; 0x4000]),
            cram: [0; 64],
            // 主機的開機程式跑完之後的樣子
            regs: if is_game_gear {
                [0, 0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0, 0, 0, 0xFF]
            } else {
                [0x36, 0x80, 0xFF, 0xFF, 0xFF, 0xFF, 0xFB, 0, 0, 0, 0xFF]
            },
            status: 0,
            line_counter: 0,
            live: Live::new(),
            beam: Beam::new(),
            colors: [0xFF00_0000; 33],
            picture: vec![0xFF00_0000; WIDTH * TALLEST],
            frame: Vec::new(),
        };
        vdp.frame = vec![0xFF00_0000; vdp.width() * vdp.height()];
        vdp.refresh_colors();
        vdp
    }

    /// 給外面的畫面大小。Master System 的加高模式也維持 192 條線，露出中間的部分
    pub fn width(&self) -> usize { if self.is_game_gear { 160 } else { WIDTH } }
    pub fn height(&self) -> usize { if self.is_game_gear { 144 } else { 192 } }

    /// 一格畫完，把看得到的部分抄出去
    fn publish(&mut self) {
        let (width, height) = (self.width(), self.height());
        let left = (WIDTH - width) / 2;
        let top = (self.live.height as usize - height) / 2;
        for (row, out) in self.frame.chunks_exact_mut(width).enumerate() {
            out.copy_from_slice(&self.picture[(top + row) * WIDTH + left..][..width]);
        }
    }

    // === 時間 ===

    /// 追到 now：中間經過的每一條線都開始過了
    #[inline(always)]
    pub fn catch_up(&mut self, now: i32) {
        while now >= self.live.next_line {
            self.start_line();
        }
    }

    /// 新的一條線開始
    fn start_line(&mut self) {
        let start = self.live.next_line;
        self.advance(LINE);
        self.live.next_line += LINE;
        self.live.line += 1;
        if self.live.line == LINES {
            self.live.line = 0;
            self.live.vscroll = self.regs[9];
        } else if self.live.line == self.live.height {
            // 進入垂直空白，也就是新的一格；畫面高度在這時候才換
            self.publish();
            self.live.height = self.wanted_height();
            self.live.line = self.live.height;
            if self.line_counter == 0 {
                self.line_interrupt(start);
            }
        } else if self.live.line == self.live.height + 1 {
            self.status |= STATUS_FRAME;
            self.live.frame_pending = true;
            self.update_irq(start);
        } else if self.live.line == LINES - 1 {
            self.line_counter = self.regs[10];
            self.choose_sprites();
        }
        if self.live.line < self.live.height {
            if self.beam.overflow {
                self.status |= STATUS_OVERFLOW;
            }
            self.place_sprites();
            if self.live.line < self.live.height - 1 {
                self.choose_sprites();
            }
            self.beam.column = 0;
            self.beam.dot = 0;
            self.beam.begun = false;
            self.beam.hscroll = self.regs[8] as usize;
            if self.line_counter == 0 {
                self.line_counter = self.regs[10];
                self.line_interrupt(start);
            } else {
                self.line_counter -= 1;
            }
        }
    }

    /// 要改暫存器、顏色或記憶體之前：到這一刻為止的事，先用舊的值做完
    #[inline(always)]
    fn settle(&mut self, now: i32) {
        self.catch_up(now);
        if self.live.line < self.live.height || self.live.line == LINES - 1 {
            self.advance(self.elapsed(now));
        }
    }

    /// 這條線畫到第 t 個 T 為止
    fn advance(&mut self, t: i32) {
        // 處理器 1 T 是 1.5 點
        let done = t * 3 >> 1;
        self.check_sprites(done);
        if self.live.line >= self.live.height || done < BEGIN {
            return;
        }
        if !std::mem::replace(&mut self.beam.begun, true) {
            self.beam.on = self.regs[1] & 0x40 != 0;
            self.beam.masked = self.regs[0] & 0x20 != 0;
            // 最上面兩排可以不跟著水平捲動（放分數用）
            if self.regs[0] & 0x40 != 0 && self.live.line < 16 {
                self.beam.hscroll = 0;
            }
            // 沒對齊 8 點的時候，最左邊空出來的幾個點是邊框色
            self.beam.background[..8].fill(BACKDROP);
        }
        self.fetch(((done - FETCH).div_euclid(8) + 1).clamp(0, 32) as usize);
        self.show((done - OUTPUT + 1).clamp(0, WIDTH as i32) as usize);
    }

    /// 掃描線中斷比垂直計數器晚 1 點，剛好在線的開頭結束的指令還看不到
    fn line_interrupt(&mut self, start: i32) {
        self.live.line_pending = true;
        self.live.line_from = start + 1;
        self.update_irq(start + 1);
    }

    /// 中斷線是「有事」而且「遊戲要聽」；從沒有變成有的時候才記時間
    fn update_irq(&mut self, from: i32) {
        let on = (self.live.frame_pending && self.regs[1] & 0x20 != 0) || (self.live.line_pending && self.regs[0] & 0x10 != 0);
        if on && !self.live.irq {
            self.live.irq_from = from;
        }
        self.live.irq = on;
    }

    /// 從這條線開始算，過了多久
    fn elapsed(&self, now: i32) -> i32 { now - (self.live.next_line - LINE) }

    fn wanted_height(&self) -> u16 {
        match (self.regs[0] & 0x06, self.regs[1] & 0x18) {
            (0x06, 0x08) => 240,
            (0x06, 0x10) => 224,
            _ => 192,
        }
    }

    // === 計數器 ===

    pub fn v_counter(&mut self, now: i32) -> u8 {
        self.catch_up(now);
        // 262 條線裝不進一個位元組，數到一半會跳回去
        let last = match self.wanted_height() { 224 => 0xEA, 240 => 0x106, _ => 0xDA };
        let line = self.live.line;
        if line > last { line.wrapping_sub(LINES) as u8 } else { line as u8 }
    }

    /// 手把埠的 TH 從低變高的時候，記下光束的水平位置
    pub fn latch_h_counter(&mut self, now: i32) {
        self.catch_up(now);
        // 每兩個點加一；出點的部分是 $00–$93，然後跳到 $E9
        let count = (self.elapsed(now) * 3 - 46).div_euclid(4);
        self.live.h_latch = if count < 0x94 { count } else { count + 0xE9 - 0x94 } as u8;
    }

    // === 埠 ===

    pub fn read_status(&mut self, now: i32) -> u8 {
        self.settle(now);
        // 模式 4 沒用到的位元讀起來是 1
        let value = self.status | if self.regs[0] & 0x04 != 0 { 0x1F } else { 0 };
        self.status &= 0x1F;
        self.live.half = false;
        self.live.frame_pending = false;
        // 剛好在線的開頭讀的，清不掉緊接著才立起來的掃描線中斷
        self.live.line_pending &= now < self.live.line_from;
        self.live.irq = false;
        self.update_irq(self.live.line_from);
        value
    }

    pub fn read_data(&mut self) -> u8 {
        self.live.half = false;
        let value = self.live.buffer;
        self.live.buffer = self.vram[self.live.addr as usize];
        self.live.addr = (self.live.addr + 1) & 0x3FFF;
        value
    }

    pub fn write_data(&mut self, value: u8, now: i32) {
        self.settle(now);
        self.live.half = false;
        let addr = self.live.addr as usize;
        if self.live.code == 3 {
            self.write_color(addr, value);
        } else {
            self.vram[addr] = value;
        }
        self.live.buffer = value;
        self.live.addr = (self.live.addr + 1) & 0x3FFF;
    }

    fn write_color(&mut self, addr: usize, value: u8) {
        let index = if self.is_game_gear {
            if addr & 1 == 0 {
                self.live.color_low = value;
                return;
            }
            // 寫到第二個位元組，整個顏色才一起換
            let at = addr & 0x3E;
            self.cram[at] = self.live.color_low;
            self.cram[at + 1] = value & 0x0F;
            at >> 1
        } else {
            self.cram[addr & 0x1F] = value & 0x3F;
            addr & 0x1F
        };
        self.colors[index] = self.color(index);
        self.colors[BACKDROP as usize] = self.color(16 + (self.regs[7] & 15) as usize);
    }

    pub fn write_control(&mut self, value: u8, now: i32) {
        self.live.half = !self.live.half;
        if self.live.half {
            // 位址的低位元組馬上生效，不等第二個位元組
            self.live.first = value;
            self.live.addr = (self.live.addr & 0x3F00) | value as u16;
            return;
        }
        self.live.code = value >> 6;
        self.live.addr = u16::from_be_bytes([value & 0x3F, self.live.first]);
        match self.live.code {
            0 => {
                self.live.buffer = self.vram[self.live.addr as usize];
                self.live.addr = (self.live.addr + 1) & 0x3FFF;
            }
            2 => self.write_register((value & 15) as usize, self.live.first, now),
            _ => {}
        }
    }

    fn write_register(&mut self, index: usize, value: u8, now: i32) {
        if index >= self.regs.len() {
            return;
        }
        // 下一條線的水平捲動在開頭前 2 點就鎖定
        self.settle(if index == 8 { now + 1 } else { now });
        let changed = self.regs[index] ^ value;
        self.regs[index] = value;
        match index {
            0 | 1 => {
                self.update_irq(0);
                if index == 0 && changed & 0x04 != 0 {
                    self.refresh_colors();
                }
            }
            7 => self.refresh_colors(),
            _ => {}
        }
    }

    // === 顏色 ===

    /// 調色盤的一格換成 RGBA
    fn color(&self, index: usize) -> u32 {
        let (r, g, b) = if self.is_game_gear {
            let (low, high) = (self.cram[index * 2], self.cram[index * 2 + 1]);
            ((low & 15) * 17, (low >> 4) * 17, (high & 15) * 17)
        } else {
            let v = if self.regs[0] & 0x04 != 0 { self.cram[index] } else { OLD_COLORS[index & 15] };
            ((v & 3) * 85, (v >> 2 & 3) * 85, (v >> 4 & 3) * 85)
        };
        u32::from_le_bytes([r, g, b, 0xFF])
    }

    pub fn refresh_colors(&mut self) {
        for index in 0..32 {
            self.colors[index] = self.color(index);
        }
        self.colors[BACKDROP as usize] = self.color(16 + (self.regs[7] & 15) as usize);
    }

    // === 畫線 ===

    /// 把抓好的背景和精靈疊起來，輸出到第 until 個點之前
    fn show(&mut self, until: usize) {
        if self.beam.dot >= until {
            return;
        }
        let from = std::mem::replace(&mut self.beam.dot, until);
        let out = &mut self.picture[self.live.line as usize * WIDTH..][..WIDTH];
        if !self.beam.on || self.regs[1] & 0x40 == 0 {
            // 畫面關著，精靈也不會碰到；半路才打開的，要到下一條線才有東西
            out[from..until].fill(self.colors[BACKDROP as usize]);
            return;
        }
        if self.beam.any_hit && self.beam.sprites[from..until].iter().any(|sprite| sprite & HIT != 0) {
            // 每一點都會看，所以遊戲讀掉之後，右邊還有重疊的話會再立起來
            self.status |= STATUS_COLLISION;
        }
        for x in from..until {
            let (back, sprite) = (self.beam.background[x], self.beam.sprites[x] & 15);
            let dot = if sprite != 0 && back & IN_FRONT == 0 { 16 + sprite } else { back & 0x3F };
            out[x] = self.colors[dot as usize];
        }
        if self.beam.masked && from < 8 {
            // 左邊 8 點遮掉（連精靈一起），捲動時才不會看到破綻
            out[from..until.min(8)].fill(self.colors[BACKDROP as usize]);
        }
    }

    /// 背景抓到第 until 欄之前
    fn fetch(&mut self, until: usize) {
        if self.beam.column >= until {
            return;
        }
        let line = self.live.line as usize;
        if self.regs[0] & 0x04 == 0 {
            // 舊模式沒有遊戲會半路改，一次畫完
            self.beam.column = 32;
            return self.old_background(line);
        }
        let tall = self.live.height > 192;
        let turned = line + self.live.vscroll as usize;
        let scrolled = if tall { turned & 255 } else { turned % 224 };
        let base = (self.regs[2] as usize) << 10;
        let names = if tall { base & 0x3000 | 0x700 } else { base & 0x3800 };
        let (first, fine) = (32 - (self.beam.hscroll >> 3), self.beam.hscroll & 7);
        for column in std::mem::replace(&mut self.beam.column, until)..until {
            // 右邊 8 欄可以不跟著垂直捲動
            let row = if column >= 24 && self.regs[0] & 0x80 != 0 { line } else { scrolled };
            let at = names + (row >> 3) * 64 + (first + column & 31) * 2;
            let name = u16::from_le_bytes([self.vram[at], self.vram[at + 1]]);
            let row = if name & 0x400 != 0 { 7 - (row & 7) } else { row & 7 };
            let mut tile = self.tile_row((name & 0x1FF) as usize, row);
            if name & 0x200 != 0 {
                tile = tile.swap_bytes();
            }
            if name & 0x1000 != 0 {
                // 第 0 色永遠在精靈後面
                let shown = (tile | tile >> 1 | tile >> 2 | tile >> 3) & 0x0101_0101_0101_0101;
                tile |= shown * IN_FRONT as u64;
            }
            if name & 0x800 != 0 {
                tile |= 0x1010_1010_1010_1010;
            }
            self.beam.background[fine + column * 8..][..8].copy_from_slice(&tile.to_le_bytes());
        }
    }

    /// 一個圖塊的一列：8 個點，每點 4 個位元分在 4 個位元組裡
    #[inline(always)]
    fn tile_row(&self, tile: usize, row: usize) -> u64 {
        let at = tile * 32 + row * 4;
        let plane = |n: usize| SPREAD[self.vram[at + n] as usize] << n;
        plane(0) | plane(1) | plane(2) | plane(3)
    }

    /// 模式 4 關掉時的四種舊模式，沒有捲動，每 8 點（文字模式 6 點）兩種顏色
    fn old_background(&mut self, line: usize) {
        self.beam.background.fill(BACKDROP);
        let reg = |n: usize| self.regs[n] as usize;
        let (text, blocks, big) = (reg(1) & 0x10 != 0, reg(1) & 0x08 != 0, reg(0) & 0x02 != 0);
        let names = (reg(2) & 0x0F) << 10;
        // big：畫面分上中下三段，各有自己的圖案和顏色
        let third = (line & 0xC0) << 5;
        let shapes = if big { (reg(4) & 0x04) << 11 | third } else { (reg(4) & 0x07) << 11 };
        let tints = if big { (reg(3) & 0x80) << 6 | third } else { reg(3) << 6 };
        let (columns, dots_wide, left) = if text { (40, 6, 8) } else { (32, 8, 0) };
        for column in 0..columns {
            // 加高的畫面半路換成文字模式的話，最下面幾排會超過 16 KB，繞回開頭
            let name = self.vram[names + (line >> 3) * columns + column & 0x3FFF] as usize;
            let shape = self.vram[shapes + name * 8 + if blocks { line >> 2 & 7 } else { line & 7 }];
            let (shape, tint) = match (text, blocks) {
                (true, true) => (0xF0, self.regs[7]),
                (true, false) => (shape, self.regs[7]),
                (false, true) => (0xF0, shape),
                (false, false) if big => (shape, self.vram[tints + name * 8 + (line & 7)]),
                _ => (shape, self.vram[tints + (name >> 3)]),
            };
            for x in 0..dots_wide {
                let color = if shape & 0x80 >> x != 0 { tint >> 4 } else { tint & 15 };
                if color != 0 {
                    self.beam.background[left + column * dots_wide + x] = 16 + color;
                }
            }
        }
    }

    // === 精靈 ===

    /// 開始選下一條線的精靈
    fn choose_sprites(&mut self) {
        self.beam.checked = 0;
        self.beam.count = 0;
        self.beam.overflow = false;
    }

    /// 選到這條線的第 done 點為止。先一口氣看 16 個，剩下的穿插在抓背景的空檔
    fn check_sprites(&mut self, done: i32) {
        if self.beam.checked >= 64 {
            return;
        }
        let gaps = ((done - FETCH - 2) >> 3).clamp(0, 31);
        let until = if gaps > 0 { 16 + (gaps - (gaps >> 2)) * 2 } else { ((done - 9) >> 1 << 1).clamp(0, 16) } as usize;
        // 畫面開始前的那一條線當成 -1
        let line = if self.live.line == LINES - 1 { 0xFF } else { self.live.line as u8 };
        let zoom = self.regs[1] & 1;
        let big = self.regs[1] & 2 != 0;
        if self.regs[0] & 0x04 == 0 {
            return self.check_old_sprites(until, line, zoom, big);
        }
        let table = (self.regs[5] as usize & 0x7E) << 7;
        while self.beam.checked < until {
            let index = self.beam.checked;
            self.beam.checked += 1;
            let y = self.vram[table + index];
            // $D0：後面的精靈都不看了
            if y == 0xD0 && self.live.height == 192 {
                self.beam.checked = 64;
                break;
            }
            let row = line.wrapping_sub(y) >> zoom;
            if row >= if big { 16 } else { 8 } {
                continue;
            }
            if self.beam.count == 8 {
                self.beam.overflow = true;
                self.beam.checked = 64;
                break;
            }
            self.beam.found[self.beam.count] = (index as u8, row);
            self.beam.count += 1;
        }
    }

    /// 舊模式的精靈：32 個，每條線 4 個
    fn check_old_sprites(&mut self, until: usize, line: u8, zoom: u8, big: bool) {
        let table = (self.regs[5] as usize & 0x7F) << 7;
        // 文字模式沒有精靈
        let last = if self.regs[1] & 0x10 != 0 { 0 } else { 32 };
        while self.beam.checked < until / 2 {
            let index = self.beam.checked;
            let y = if index < last { self.vram[table + index * 4] } else { 0xD0 };
            let row = line.wrapping_sub(y) >> zoom;
            let inside = y != 0xD0 && row < if big { 16 } else { 8 };
            if y == 0xD0 || inside && self.beam.count >= 4 {
                self.beam.overflow = inside;
                self.beam.checked = 64;
                // 低 5 位元是最後看到第幾個
                self.status = (self.status & 0xE0) | (index as u8 & 0x1F);
                return;
            }
            self.beam.checked += 1;
            if inside {
                self.beam.found[self.beam.count] = (index as u8, row);
                self.beam.count += 1;
            }
        }
        if self.beam.checked == 32 {
            self.beam.checked = 64;
            self.status &= 0xE0;
        }
    }

    /// 讀出選中的精靈的位置和圖案，排進這條線。編號小的在上面，就算它被背景擋住，
    /// 後面的精靈也不會露出來。
    /// 精靈是前一條線選好的，遊戲可能剛好在這中間換了大小或模式，所以位址要用「或」拼起來，
    /// 不能用加的，不然會超出畫面記憶體
    fn place_sprites(&mut self) {
        if std::mem::replace(&mut self.beam.any_sprite, self.beam.count > 0) {
            self.beam.sprites.fill(0);
        }
        self.beam.any_hit = false;
        let zoom = self.regs[1] & 1;
        let big = self.regs[1] & 2 != 0;
        let modern = self.regs[0] & 0x04 != 0;
        for &(index, row) in &self.beam.found[..self.beam.count] {
            let mut shape = [0u8; 16];
            let mut width = 8;
            let left;
            if modern {
                let at = ((self.regs[5] as usize & 0x7E) << 7) + 0x80 + index as usize * 2;
                let tile = if big { self.vram[at + 1] & 0xFE } else { self.vram[at + 1] };
                let page = (self.regs[6] as usize & 0x04) << 6;
                shape[..8].copy_from_slice(&self.tile_row(page | tile as usize | (row >> 3) as usize, (row & 7) as usize).to_le_bytes());
                // 整批往左移 8 點，精靈才能從左邊慢慢進來
                left = self.vram[at] as i32 - (self.regs[0] & 0x08) as i32;
            } else {
                let at = ((self.regs[5] as usize & 0x7F) << 7) | (index as usize & 31) << 2;
                let [x, tile, tint] = [1, 2, 3].map(|n| self.vram[at + n]);
                let tile = if big { tile & 0xFC } else { tile };
                let at = ((self.regs[6] as usize & 0x07) << 11) | (tile as usize) << 3 | row as usize;
                // 16 點寬的精靈，右半邊的圖案在 16 個位元組之後
                let halves = [self.vram[at], self.vram[at + 16 & 0x3FFF]];
                for (x, dot) in shape.iter_mut().enumerate() {
                    *dot = (halves[x >> 3] >> (7 - (x & 7)) & 1) * (tint & 15);
                }
                width = if big { 16 } else { 8 };
                left = x as i32 - if tint & 0x80 != 0 { 32 } else { 0 };
            }
            for x in 0..width << zoom {
                let color = shape[x >> zoom];
                let at = left + x as i32;
                if color == 0 || !(0..WIDTH as i32).contains(&at) {
                    continue;
                }
                let at = at as usize;
                if self.beam.sprites[at] == 0 {
                    self.beam.sprites[at] = color;
                } else {
                    self.beam.sprites[at] |= HIT;
                    self.beam.any_hit = true;
                }
            }
        }
    }

    // === 一格的頭尾 ===

    /// 一格結束，時間從頭算起
    pub fn next_frame(&mut self) {
        self.live.next_line -= FRAME;
        self.live.irq_from = (self.live.irq_from - FRAME).max(0);
        self.live.line_from = (self.live.line_from - FRAME).max(0);
    }

    /// 舊存檔沒有內部狀態，只知道在第幾條線、有沒有中斷。回傳現在是這一格的什麼時候
    pub fn resume(&mut self, line: u16, irq: bool) -> i32 {
        let height = self.wanted_height();
        let since = (if line >= height { line - height } else { line + LINES - height }) as i32 * LINE;
        let frame_pending = irq && self.regs[1] & 0x20 != 0;
        self.live = Live {
            line, height, next_line: since + LINE, vscroll: self.regs[9],
            frame_pending, line_pending: irq && !frame_pending, irq, ..Live::new()
        };
        self.beam = Beam::new();
        self.refresh_colors();
        since
    }

    /// 存檔裡的狀態
    pub fn restore(&mut self, live: Live) {
        self.live = live;
        self.beam = Beam::new();
        self.refresh_colors();
    }

    /// 給舊版核心看的：下一個要跑的是第幾條線
    pub fn line_to_run(&self) -> u16 {
        if self.live.next_line <= 0 { (self.live.line + 1) % LINES } else { self.live.line }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 畫面開著、沒有捲動，名稱表在 $3800（全是空的圖塊 0），精靈表在 $3F00（沒有精靈）。
    /// 圖塊 1、2、3 整塊是第 1、2、3 色；調色盤每一格的顏色都不同，看顏色就知道是哪一格
    fn screen(is_game_gear: bool) -> Vdp {
        let mut vdp = Vdp::new(is_game_gear);
        vdp.regs = [0x04, 0x40, 0xFF, 0xFF, 0xFF, 0xFF, 0xFB, 0, 0, 0, 0xFF];
        for tile in 1..4 {
            for row in 0..8 {
                for plane in 0..2 { vdp.vram[tile * 32 + row * 4 + plane] = if tile >> plane & 1 != 0 { 0xFF } else { 0 }; }
            }
        }
        for index in 0..32 { vdp.cram[if is_game_gear { index * 2 } else { index }] = index as u8; }
        vdp.vram[0x3F00] = 0xD0;
        vdp.refresh_colors();
        vdp
    }

    /// 第 line 條線的第 t 個 T，是這一格開頭算起的什麼時候
    fn at(line: u16, t: i32) -> i32 { ((line + LINES - 192) % LINES) as i32 * LINE + t }

    fn set(vdp: &mut Vdp, register: u8, value: u8, now: i32) {
        vdp.write_control(value, now);
        vdp.write_control(0x80 | register, now);
    }

    /// 整個名稱表填成同一個圖塊
    fn fill(vdp: &mut Vdp, base: usize, name: u16) {
        vdp.vram[base..base + 0x700].chunks_mut(2).for_each(|cell| cell.copy_from_slice(&name.to_le_bytes()));
    }

    /// 依序放幾個精靈（左, 上, 圖塊），後面接結尾的記號
    fn sprites(vdp: &mut Vdp, list: &[(u8, u8, u8)]) {
        for (index, &(x, y, tile)) in list.iter().enumerate() {
            vdp.vram[0x3F00 + index] = y.wrapping_sub(1);
            vdp.vram[0x3F80 + index * 2..][..2].copy_from_slice(&[x, tile]);
        }
        vdp.vram[0x3F00 + list.len()] = 0xD0;
    }

    fn finish(vdp: &mut Vdp) {
        vdp.catch_up(FRAME);
        vdp.next_frame();
    }

    /// 畫面上這一點是調色盤的第幾格（邊框色是第 16 格）
    fn dot(vdp: &Vdp, line: usize, x: usize) -> usize {
        vdp.colors.iter().position(|&color| color == vdp.picture[line * WIDTH + x]).unwrap()
    }

    // === 半路上改設定 ===

    #[test]
    fn a_color_changed_in_the_middle_of_a_line_starts_there() {
        let mut vdp = screen(false);
        let before = vdp.colors[0];
        // 100 T 是 150 點，扣掉開頭的 35 點，第 115 點已經畫出去了
        vdp.write_control(0, at(10, 100));
        vdp.write_control(0xC0, at(10, 100));
        vdp.write_data(0x3F, at(10, 100));
        finish(&mut vdp);
        let seen = [(9, 255), (10, 0), (10, 115), (10, 116), (11, 0)].map(|(line, x)| vdp.picture[line * WIDTH + x] == before);
        assert_eq!(seen, [true, true, true, false, false]);
    }

    #[test]
    fn turning_the_screen_off_is_immediate_but_on_waits_for_the_next_line() {
        let mut vdp = screen(false);
        fill(&mut vdp, 0x3800, 1);
        set(&mut vdp, 1, 0x00, at(10, 100));
        set(&mut vdp, 1, 0x40, at(12, 100));
        finish(&mut vdp);
        let seen = [(10, 115), (10, 116), (11, 0), (12, 0), (12, 255), (13, 0)].map(|(line, x)| dot(&vdp, line, x));
        assert_eq!(seen, [1, 16, 16, 16, 16, 1]);
    }

    #[test]
    fn a_new_name_table_shows_from_the_next_column() {
        let mut vdp = screen(false);
        fill(&mut vdp, 0x3800, 1);
        fill(&mut vdp, 0x3000, 2);
        // 第 150 點時抓完了第 15 欄
        set(&mut vdp, 2, 0xFD, at(10, 100));
        finish(&mut vdp);
        assert_eq!([(9, 255), (10, 127), (10, 128), (11, 0)].map(|(line, x)| dot(&vdp, line, x)), [1, 1, 2, 2]);
    }

    #[test]
    fn horizontal_scroll_is_taken_just_before_the_line_begins() {
        // 音速小子賽車 2 的道路每條線的捲動都不同，差一條線路邊就歪掉
        for (t, shifted) in [(-2, 10), (-1, 11)] {
            let mut vdp = screen(false);
            fill(&mut vdp, 0x3800, 1);
            vdp.vram[0x3800..0x3F00].chunks_mut(64).for_each(|row| row[0] = 2);
            set(&mut vdp, 8, 8, at(10, t));
            finish(&mut vdp);
            assert_eq!([dot(&vdp, 9, 0), dot(&vdp, 9, 8)], [2, 1]);
            assert_eq!((9..13).find(|&line| dot(&vdp, line, 8) == 2), Some(shifted));
        }
    }

    #[test]
    fn vertical_scroll_is_taken_once_per_frame() {
        let mut vdp = screen(false);
        for (row, cells) in vdp.vram[0x3800..0x3F00].chunks_mut(64).enumerate() {
            cells.chunks_mut(2).for_each(|cell| cell[0] = 1 + (row & 1) as u8);
        }
        set(&mut vdp, 9, 8, at(50, 0));
        finish(&mut vdp);
        assert_eq!([0, 8, 100].map(|line| dot(&vdp, line, 0)), [1, 2, 1]);
        finish(&mut vdp);
        assert_eq!([0, 8, 100].map(|line| dot(&vdp, line, 0)), [2, 1, 2]);
    }

    #[test]
    fn parts_of_the_screen_can_stay_put_while_the_rest_scrolls() {
        let mut vdp = screen(false);
        for (index, cell) in vdp.vram[0x3800..0x3F00].chunks_mut(2).enumerate() {
            // 第 0 欄和第 0 排是圖塊 2
            cell[0] = if index % 32 == 0 || index < 32 { 2 } else { 1 };
        }
        // 最上面兩排不跟著左右動，右邊 8 欄不跟著上下動
        (vdp.regs[0], vdp.regs[8], vdp.regs[9]) = (0xC4, 8, 8);
        finish(&mut vdp);
        assert_eq!([(15, 0), (15, 8), (16, 0), (16, 8)].map(|(line, x)| dot(&vdp, line, x)), [2, 1, 1, 2]);
        assert_eq!([(0, 191), (0, 192), (216 - 32, 100)].map(|(line, x)| dot(&vdp, line, x)), [1, 2, 1]);
    }

    #[test]
    fn dots_uncovered_by_scrolling_show_the_border_color() {
        // 以前會把最右邊那一欄繞過來畫在這裡
        let mut vdp = screen(false);
        fill(&mut vdp, 0x3800, 1);
        finish(&mut vdp);
        assert_eq!(dot(&vdp, 20, 0), 1);
        vdp.regs[8] = 3;
        finish(&mut vdp);
        assert_eq!([0, 2, 3, 255].map(|x| dot(&vdp, 20, x)), [16, 16, 1, 1]);
    }

    // === 中斷和計數器 ===

    #[test]
    fn a_line_interrupt_comes_one_dot_after_the_line_begins() {
        let mut vdp = screen(false);
        (vdp.regs[0], vdp.regs[10]) = (0x14, 0);
        // 剛好在線的開頭讀狀態，清不掉還沒立起來的那一個。音速小子賽車 2 靠這個才不會漏掉中斷
        vdp.read_status(at(5, 0));
        assert!(vdp.live.irq && vdp.live.irq_from == at(5, 1));
        vdp.read_status(at(5, 1));
        assert!(!vdp.live.irq);
        // 每 3 條線一次
        vdp.regs[10] = 2;
        finish(&mut vdp);
        vdp.read_status(at(200, 0));
        let mut lines = vec![];
        for line in (201..262).chain(0..192) {
            vdp.read_status(at(line, 0));
            vdp.catch_up(at(line, 1));
            if vdp.live.irq { lines.push(line); vdp.read_status(at(line, 2)); }
        }
        assert_eq!((lines[0], lines[1], lines.len()), (2, 5, 64));
    }

    #[test]
    fn the_frame_interrupt_and_status_bits() {
        let mut vdp = screen(false);
        vdp.regs[1] |= 0x20;
        // 第 193 條線開頭才有；沒用到的位元讀起來是 1
        assert_eq!(vdp.read_status(at(193, -1)), 0x1F);
        vdp.catch_up(at(193, 0));
        assert!(vdp.live.irq);
        assert_eq!(vdp.read_status(at(193, 0)), 0x9F);
        assert!(!vdp.live.irq);
        assert_eq!(vdp.read_status(at(193, 1)), 0x1F);
    }

    #[test]
    fn both_counters_jump_where_they_do_on_the_real_chip() {
        let mut vdp = screen(false);
        assert_eq!([192, 218, 219, 261, 0, 191].map(|line| vdp.v_counter(at(line, 0))), [0xC0, 0xDA, 0xD5, 0xFF, 0x00, 0xBF]);
        // 以前水平計數器永遠是 0
        let mut vdp = screen(false);
        let seen = [0, 15, 16, 212, 213, 227].map(|t| { vdp.latch_h_counter(at(200, t)); vdp.live.h_latch });
        assert_eq!(seen, [0xF4, 0xFF, 0x00, 0x93, 0xE9, 0xF3]);
    }

    // === 埠 ===

    #[test]
    fn the_address_and_the_read_buffer_behave_like_the_real_chip() {
        let mut vdp = screen(false);
        vdp.write_control(0x00, 0);
        vdp.write_control(0x52, 0);
        // 只寫第一個位元組，位址的低位元組就換了
        vdp.write_control(0x34, 0);
        vdp.write_data(0xAA, 0);
        assert_eq!(vdp.vram[0x1234], 0xAA);
        // 寫進去的值也會留在讀取的緩衝區
        assert_eq!(vdp.read_data(), 0xAA);
        // 設讀取位址的時候就先讀好一個
        vdp.vram[0x1000..0x1003].copy_from_slice(&[1, 2, 3]);
        vdp.write_control(0x00, 0);
        vdp.write_control(0x10, 0);
        assert_eq!([vdp.read_data(), vdp.read_data(), vdp.read_data()], [1, 2, 3]);
    }

    #[test]
    fn a_game_gear_color_changes_when_the_second_byte_arrives() {
        let mut vdp = screen(true);
        vdp.write_control(0x02, 0);
        vdp.write_control(0xC0, 0);
        let before = vdp.colors[1];
        vdp.write_data(0x21, 0);
        assert_eq!((vdp.colors[1], vdp.cram[2]), (before, 1));
        vdp.write_data(0xF3, 0);
        assert_eq!(vdp.colors[1], u32::from_le_bytes([0x11, 0x22, 0x33, 0xFF]));
        // 只寫第二個位元組，第一個用上次留下來的
        vdp.write_control(0x05, 0);
        vdp.write_control(0xC0, 0);
        vdp.write_data(0x00, 0);
        assert_eq!(vdp.cram[4..6], [0x21, 0x00]);
    }

    // === 精靈 ===

    #[test]
    fn the_sprite_list_ends_at_d0_on_both_consoles() {
        // 以前 Game Gear 會繼續往後畫，畫面上就多出別的角色的碎片
        for is_game_gear in [false, true] {
            let mut vdp = screen(is_game_gear);
            sprites(&mut vdp, &[(60, 40, 1)]);
            vdp.vram[0x3F02] = 39;
            vdp.vram[0x3F84..0x3F86].copy_from_slice(&[100, 2]);
            finish(&mut vdp);
            assert_eq!([59, 60, 67, 68, 100].map(|x| dot(&vdp, 40, x)), [0, 17, 17, 0, 0]);
        }
    }

    #[test]
    fn the_first_sprite_in_the_list_is_on_top_even_when_it_is_hidden() {
        // 以前是後面的蓋在前面的上面，兩個角色疊在一起時前後會顛倒
        let mut vdp = screen(false);
        sprites(&mut vdp, &[(100, 40, 1), (104, 40, 2)]);
        finish(&mut vdp);
        assert_eq!([100, 104, 107, 108].map(|x| dot(&vdp, 40, x)), [17, 17, 17, 18]);
        // 圖塊 3 蓋在精靈前面；空的圖塊就算設成在前面也擋不住
        fill(&mut vdp, 0x3800, 0x1000);
        vdp.vram[0x3800 + 5 * 64 + 13 * 2] = 3;
        finish(&mut vdp);
        assert_eq!([100, 103, 104, 108, 111].map(|x| dot(&vdp, 40, x)), [17, 17, 3, 3, 3]);
    }

    #[test]
    fn a_line_shows_eight_sprites_and_reports_the_ninth() {
        let mut vdp = screen(false);
        let list: Vec<_> = (0..9).map(|n| (n * 16, 40, 1)).collect();
        sprites(&mut vdp, &list);
        vdp.read_status(at(200, 0));
        // 選精靈是在前一條線，旗標在這條線開頭立起來
        assert_eq!([vdp.read_status(at(40, -1)), vdp.read_status(at(40, 0))], [0x1F, 0x5F]);
        finish(&mut vdp);
        assert_eq!([112, 128].map(|x| dot(&vdp, 40, x)), [17, 0]);
    }

    #[test]
    fn sprites_collide_at_the_dots_where_they_touch() {
        // 第 104–107 點和第 200–207 點重疊：加上開頭的 35 點，是第 93–95 和第 157–161 個 T
        let times = [92, 93, 95, 96, 156, 157, 162];
        let seen = |display: u8, off: i32| {
            let mut vdp = screen(false);
            sprites(&mut vdp, &[(100, 40, 1), (104, 40, 2), (200, 40, 1), (200, 40, 2)]);
            vdp.regs[1] = display;
            vdp.read_status(at(200, 0));
            times.map(|t| {
                if t > off { set(&mut vdp, 1, 0x00, at(40, off)); }
                vdp.read_status(at(40, t)) & STATUS_COLLISION != 0
            })
        };
        // 讀掉之後，右邊還有重疊的話會再立起來
        assert_eq!(seen(0x40, 999), [false, true, true, false, false, true, true]);
        // 半路把畫面關掉，右邊就不會碰到；一開始就關著的話整條都不會
        assert_eq!(seen(0x40, 100), [false, true, true, false, false, false, false]);
        assert_eq!(seen(0x00, 999), [false; 7]);
    }

    #[test]
    fn the_left_column_hides_sprites_too() {
        let mut vdp = screen(false);
        fill(&mut vdp, 0x3800, 3);
        vdp.regs[0] |= 0x20;
        sprites(&mut vdp, &[(4, 40, 1)]);
        finish(&mut vdp);
        assert_eq!([0, 4, 7, 8, 11, 12].map(|x| dot(&vdp, 40, x)), [16, 16, 16, 17, 17, 3]);
    }

    #[test]
    fn sprites_can_be_doubled_or_moved_left() {
        let mut vdp = screen(false);
        vdp.regs[1] |= 0x01;
        sprites(&mut vdp, &[(100, 40, 1)]);
        finish(&mut vdp);
        assert_eq!([(40, 99), (40, 100), (55, 115), (55, 116), (56, 100)].map(|(line, x)| dot(&vdp, line, x)), [0, 17, 17, 0, 0]);
        // 整批往左 8 點只有模式 4 才算，舊模式沒有這個功能
        (vdp.regs[0], vdp.regs[1]) = (0x0C, 0x40);
        finish(&mut vdp);
        assert_eq!([91, 92, 99, 100].map(|x| dot(&vdp, 40, x)), [0, 17, 17, 0]);
        let mut old = screen(false);
        old.regs = [0x08, 0x40, 0x0E, 0, 0, 0x7E, 0, 0, 0, 0, 0xFF];
        old.vram[8..16].fill(0xFF);
        old.vram[0x3F00..0x3F05].copy_from_slice(&[39, 100, 1, 0x0F, 0xD0]);
        old.refresh_colors();
        finish(&mut old);
        let white = old.colors[15];
        assert_eq!([99, 100, 107, 108].map(|x| old.picture[40 * WIDTH + x] == white), [false, true, true, false]);
    }

    // === 其他模式 ===

    #[test]
    fn switching_modes_at_any_moment_stays_inside_the_video_memory() {
        // 精靈是前一條線選好的，背景是一欄一欄抓的，中間遊戲隨時可能換大小或模式。
        // 位址只要有一次算到 16 KB 之外，核心就會停掉
        let mut seed = 1u32;
        let mut random = |below: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) % below
        };
        for round in 0..60 {
            let mut vdp = Vdp::new(round % 2 == 0);
            // 位址最大的時候最容易超出去，所以多半是 $FF
            for byte in vdp.vram.iter_mut() { *byte = if random(3) == 0 { random(256) as u8 } else { 0xFF }; }
            for _ in 0..4 {
                for line in 0..262 {
                    let (register, value) = match random(4) {
                        0 => (0, [0x00, 0x02, 0x04, 0x06][random(4) as usize]),
                        1 => (1, 0x40 | random(32) as u8),
                        _ => (2 + random(9) as u8, if random(4) == 0 { random(256) as u8 } else { 0xFF }),
                    };
                    set(&mut vdp, register, value, line * LINE + random(LINE as u32) as i32);
                }
                finish(&mut vdp);
            }
        }
    }

    #[test]
    fn a_taller_picture_starts_with_the_next_frame() {
        // 一排圖塊 3，其他都是 1。192 條線的名稱表在 $3800，它是第 3 排；224 條線的在 $3700，它是第 7 排
        let mut vdp = screen(true);
        fill(&mut vdp, 0x3700, 1);
        fill(&mut vdp, 0x3800, 1);
        vdp.vram[0x3800 + 3 * 64..][..64].chunks_mut(2).for_each(|cell| cell[0] = 3);
        let shown = |vdp: &Vdp| (0..18).find(|row| vdp.frame[row * 8 * 160] == vdp.colors[3]);
        finish(&mut vdp);
        assert_eq!((vdp.live.height, shown(&vdp)), (192, Some(0)));
        // 切換的時候，外面看到的還是切換之前畫好的那一張，露出的一樣是第 24 條線起
        set(&mut vdp, 1, 0x50, at(100, 0));
        set(&mut vdp, 0, 0x06, at(100, 0));
        finish(&mut vdp);
        assert_eq!((vdp.live.height, shown(&vdp)), (224, Some(0)));
        // 加高之後從第 40 條線起，也就是第 5 排
        assert_eq!([234, 235, 261].map(|line| vdp.v_counter((line - 224) * LINE)), [0xEA, 0xE5, 0xFF]);
        finish(&mut vdp);
        assert_eq!(shown(&vdp), Some(2));
    }

    #[test]
    fn the_old_modes_use_their_own_tables_and_colors() {
        // 圖形模式 1：圖案在 $0000，每 8 個圖塊一組顏色在 $2000
        let mut vdp = Vdp::new(false);
        vdp.regs = [0x00, 0x40, 0x06, 0x80, 0x00, 0x7F, 0x00, 0x04, 0, 0, 0xFF];
        vdp.refresh_colors();
        vdp.vram[0x3F80] = 0xD0;
        vdp.vram[8..16].fill(0xF0);
        vdp.vram[0x1800..0x1B00].fill(1);
        // 前景是第 15 色（白），背景是透明，露出邊框的第 4 色（藍）
        vdp.vram[0x2000] = 0xF0;
        finish(&mut vdp);
        assert_eq!([3, 4].map(|x| vdp.picture[100 * WIDTH + x].to_le_bytes()), [[255, 255, 255, 255], [0, 0, 85, 255]]);
        // 一條線 4 個精靈，第 5 個的編號留在狀態裡
        for index in 0..6 { vdp.vram[0x3F80 + index * 4..][..4].copy_from_slice(&[39, index as u8 * 20, 1, 0x08]); }
        assert_eq!(vdp.read_status(at(41, 0)) & 0x7F, 0x44);
    }
}
