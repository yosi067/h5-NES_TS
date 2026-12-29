// ============================================================
// Game Boy 圖形：把一條線畫出來
// ============================================================
// 逐點走法（Pipe、dot）照硬體的做法：背景抓圖電路和像素佇列同時在跑，碰到物件就停下來抓物件。
// 整條走法（plan、draw_line）假設畫的期間暫存器都不變：plan 直接算出要幾 T，draw_line 用位元運算一次畫完。
// 兩邊必須一模一樣；改任何一邊都要跑 tests 裡的對照。
// ============================================================

use super::ppu::{Ppu, Sprite, Step};

/// 逐點走到哪裡了（同一個 T 裡可能連過好幾關）
#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
pub(super) enum Stage {
    Next,
    WindowOpen,
    Sprites,
    SpriteAttributes,
    SpriteLow,
    /// 過了這裡，關掉物件也來不及放棄了
    SpriteKept,
    SpriteHigh,
    Pixel,
}

impl Stage {
    pub fn from_u8(v: u8) -> Option<Stage> {
        use Stage::*;
        [Next, WindowOpen, Sprites, SpriteAttributes, SpriteLow, SpriteKept, SpriteHigh, Pixel].get(v as usize).copied()
    }
}

#[derive(Clone)]
pub(super) struct Pipe {
    pub stage: Stage,
    /// 下一個要出來的點的 X；負的是要丟掉的
    pub position: i16,
    /// 已經送出幾個點
    pub drawn: u8,
    /// 背景佇列：下一個點在最高位元
    pub back: [u8; 2],
    pub back_len: u8,
    /// 物件佇列：低、高、調色盤、「在背景後面」
    pub front: [u8; 4],
    /// 背景抓圖走到第幾步（0–6，6 是等佇列空出來）
    pub fetch: u8,
    /// 這一塊是從哪個 X 開始抓的
    pub column: u8,
    pub tile: u8,
    /// 最後抓的圖塊放在 $9000 以上
    pub upper_tile: bool,
    pub data: [u8; 2],
    /// 正在畫視窗
    pub window: bool,
    /// 視窗剛開始，第一塊還沒抓好
    pub window_starting: bool,
    /// WX=166：這條線在畫面右邊外面才碰到視窗，下一條線一開始就在視窗裡
    pub window_next: bool,
    pub window_tile: u8,
    /// 下一個點插入一個空白點
    pub blank_next: bool,
    pub no_blank_pixel: bool,
    pub wx_changed: bool,
    /// 背景剛打開的那 1 T：看得到背景，但還蓋不住「在背景後面」的物件
    pub back_late: bool,
    pub fetching_sprite: bool,
    /// 下一個還沒畫的物件
    pub sprite: u8,
    pub sprite_data: [u8; 2],
    pub shades: [u8; 160],
    /// 整條一次畫之前，視窗畫到第幾行（要重走一次的時候用）
    pub window_line_before: u8,
}

impl Pipe {
    pub fn new() -> Self {
        Pipe {
            stage: Stage::Next,
            position: -16,
            drawn: 0,
            back: [0; 2],
            back_len: 0,
            front: [0; 4],
            fetch: 0,
            column: 0,
            tile: 0,
            upper_tile: false,
            data: [0; 2],
            window: false,
            window_starting: false,
            window_next: false,
            window_tile: 0,
            blank_next: false,
            no_blank_pixel: false,
            wx_changed: false,
            back_late: false,
            fetching_sprite: false,
            sprite: 0,
            sprite_data: [0; 2],
            shades: [0; 160],
            window_line_before: 0,
        }
    }

    /// 一條線的開頭；佇列先塞 8 個會被丟掉的點
    pub fn begin(&mut self) {
        let old = std::mem::replace(self, Pipe::new());
        self.back_len = 8;
        if old.window {
            (self.window, self.window_tile) = (true, old.window_tile);
        }
    }

    pub fn give_up_sprite(&mut self) {
        self.stage = Stage::Pixel;
    }
}

/// 一條線的位元平面：第 0 個點在第 8 位元（左邊留 8 點給露出一半的物件）
type Plane = [u64; 3];

fn shift_right(p: Plane, n: u32) -> Plane {
    if n == 0 {
        return p;
    }
    [p[0] >> n, p[1] >> n | p[0] << (64 - n), p[2] >> n | p[1] << (64 - n)]
}

/// 第 from 個位元（含）以後都是 1
fn mask_from(from: u32) -> Plane {
    std::array::from_fn(|i| {
        let at = i as u32 * 64;
        if from <= at { !0 } else if from >= at + 64 { 0 } else { !0 >> (from - at) }
    })
}

impl Ppu {
    // ===== 整條一次 =====

    /// 畫這條線要幾 T；算不準的情況回傳 None，改用逐點
    pub(super) fn plan(&mut self) -> Option<u64> {
        if self.always_dots || self.pipe.window || self.dma_active(self.next + 1) {
            return None;
        }
        let fine = (self.scx & 7) as u32;
        let wx = self.wx as u32;
        let mut length = 167 + fine as u64;
        // 從這個點（含）開始，抓圖的節奏重新算起
        let mut restart = u32::MAX;
        // 節奏重來前，剛好在那個點的物件不用等
        let mut free = u32::MAX;
        if self.window_armed && wx == 166 {
            return None;
        }
        if self.window_visible() {
            if wx == 0 {
                return None;
            }
            length += 6;
            restart = wx + 1 + fine;
        } else if let Some(x) = self.blank_pixel() {
            free = x + 1 + fine;
            restart = free + 1;
        }
        if self.lcdc & 2 != 0 {
            let mut last = u32::MAX;
            for s in &self.sprites[..self.sprite_count as usize] {
                let x = s.x as u32;
                if x > 167 {
                    break;
                }
                if x == 167 {
                    return None;
                }
                let at = if x == 0 { 0 } else { x + fine };
                length += 6;
                if at == free {
                    last = u32::MAX;
                    continue;
                }
                // 同一塊圖只有第一個物件要等背景抓完
                let (group, phase) = if at >= restart { (1 + (at - restart) / 8 + 64, (at - restart) % 8) } else { (at / 8, at % 8) };
                if group != last {
                    last = group;
                    length += 5u32.saturating_sub(phase) as u64;
                }
            }
        }
        Some(length)
    }

    fn window_visible(&self) -> bool {
        self.window_armed && self.lcdc & 0x20 != 0 && self.wx <= 166
    }

    /// 黑白機的毛病：這一格出現過視窗、後來又關掉，WX 的位置剛好碰上換塊時會多一個空白點
    fn blank_pixel(&self) -> Option<u32> {
        let wx = self.wx as u32;
        (self.window_armed && self.lcdc & 0x20 == 0 && wx <= 166 && (wx + (self.scx & 7) as u32) % 8 == 7).then_some(wx)
    }

    /// 從地圖的某一列抓 21 塊圖，排成位元平面（第 0 塊從第 0 位元開始）
    fn tiles(&self, map: usize, column: usize, y: u8) -> (Plane, Plane) {
        let row = map + (y as usize >> 3) * 32;
        let fine = (y as usize & 7) * 2;
        let signed = self.lcdc & 0x10 == 0;
        let (mut low, mut high) = ([0u64; 3], [0u64; 3]);
        for i in 0..21 {
            let tile = self.vram[row + (column + i & 31)] as usize;
            let base = if signed && tile < 0x80 { 0x1000 } else { 0 };
            let at = base + tile * 16 + fine;
            low[i >> 3] = low[i >> 3] << 8 | self.vram[at] as u64;
            high[i >> 3] = high[i >> 3] << 8 | self.vram[at + 1] as u64;
        }
        low[2] <<= 24;
        high[2] <<= 24;
        (low, high)
    }

    pub(super) fn draw_line(&mut self) {
        self.pipe.drawn = 0;
        self.pipe.window_line_before = self.window_line;
        let window = self.window_visible();
        if window {
            self.window_line = self.window_line.wrapping_add(1);
        }
        let (mut low, mut high) = ([0; 3], [0; 3]);
        if self.lcdc & 1 != 0 {
            let map = if self.lcdc & 8 != 0 { 0x1C00 } else { 0x1800 };
            let (l, h) = self.tiles(map, (self.scx >> 3) as usize, self.line.wrapping_add(self.scy));
            let shift = 8 - (self.scx & 7) as u32;
            (low, high) = (shift_right(l, shift), shift_right(h, shift));
            if let Some(wx) = self.blank_pixel() {
                // 空白點在 WX+1 的位元，後面的點都往右擠一格
                let (rest, after) = (mask_from(wx + 1), mask_from(wx + 2));
                for p in [&mut low, &mut high] {
                    let moved = shift_right(*p, 1);
                    *p = std::array::from_fn(|i| p[i] & !rest[i] | moved[i] & after[i]);
                }
            }
            if window {
                let map = if self.lcdc & 0x40 != 0 { 0x1C00 } else { 0x1800 };
                let (l, h) = self.tiles(map, 0, self.window_line);
                let at = self.wx as u32 + 1;
                let mask = mask_from(at);
                let place = |p: Plane| -> Plane {
                    let mut p = p;
                    let mut n = at;
                    while n >= 63 {
                        p = shift_right(p, 63);
                        n -= 63;
                    }
                    shift_right(p, n)
                };
                let (l, h) = (place(l), place(h));
                for i in 0..3 {
                    low[i] = low[i] & !mask[i] | l[i] & mask[i];
                    high[i] = high[i] & !mask[i] | h[i] & mask[i];
                }
            }
        }
        let (mut out_low, mut out_high) = ([0; 3], [0; 3]);
        for i in 0..3 {
            (out_low[i], out_high[i]) = shade(self.bgp, low[i], high[i]);
        }
        if self.lcdc & 2 != 0 && self.sprite_count > 0 {
            self.draw_sprites(low, high, &mut out_low, &mut out_high);
        }
        let row = &mut self.rows[self.line as usize];
        for (p, out) in [out_low, out_high].into_iter().zip(row.chunks_exact_mut(20)) {
            // 去掉左邊多留的 8 點
            out[..8].copy_from_slice(&(p[0] << 8 | p[1] >> 56).to_be_bytes());
            out[8..16].copy_from_slice(&(p[1] << 8 | p[2] >> 56).to_be_bytes());
            out[16..].copy_from_slice(&(p[2] << 8).to_be_bytes()[..4]);
        }
    }

    fn draw_sprites(&mut self, low: Plane, high: Plane, out_low: &mut Plane, out_high: &mut Plane) {
        // 前面的物件先占位置，後面的只能補它透明的地方
        let mut taken: Plane = [0; 3];
        let mut planes: [Plane; 4] = [[0; 3]; 4];
        for i in 0..self.sprite_count as usize {
            let s = self.sprites[i];
            if s.x > 167 {
                break;
            }
            let (tile, flags) = (self.oam[s.index as usize * 4 + 2], self.oam[s.index as usize * 4 + 3]);
            // 下一條線找物件時如果 OAM 被 DMA 占住，看到的就是這裡留下來的值
            self.bus = [tile, flags];
            let at = self.sprite_address(s, tile, flags);
            let (mut l, mut h) = (self.vram[at], self.vram[at + 1]);
            if flags & 0x20 != 0 {
                l = l.reverse_bits();
                h = h.reverse_bits();
            }
            let (word, bit) = (s.x as usize >> 6, s.x as u32 & 63);
            let spread = |v: u8| {
                let v = (v as u64) << 56;
                (v >> bit, if bit > 56 { v << (64 - bit) } else { 0 })
            };
            let (l, h) = (spread(l), spread(h));
            for (w, l, h) in [(word, l.0, h.0), (word + 1, l.1, h.1)] {
                let Some(t) = taken.get_mut(w) else { break };
                let solid = (l | h) & !*t;
                *t |= solid;
                planes[0][w] |= l & solid;
                planes[1][w] |= h & solid;
                if flags & 0x10 != 0 {
                    planes[2][w] |= solid;
                }
                if flags & 0x80 != 0 {
                    planes[3][w] |= solid;
                }
            }
        }
        for i in 0..3 {
            let show = taken[i] & !(planes[3][i] & (low[i] | high[i]));
            let (l0, h0) = shade(self.obp[0], planes[0][i], planes[1][i]);
            let (l1, h1) = shade(self.obp[1], planes[0][i], planes[1][i]);
            let second = planes[2][i];
            out_low[i] = out_low[i] & !show | (l0 & !second | l1 & second) & show;
            out_high[i] = out_high[i] & !show | (h0 & !second | h1 & second) & show;
        }
    }

    fn sprite_address(&self, s: Sprite, tile: u8, flags: u8) -> usize {
        let tall = self.lcdc & 4 != 0;
        let last = if tall { 15 } else { 7 };
        let mut y = self.line.wrapping_sub(s.y) & last;
        if flags & 0x40 != 0 {
            y ^= last;
        }
        (if tall { tile & 0xFE } else { tile }) as usize * 16 + y as usize * 2
    }

    // ===== 逐點 =====

    /// HBlank 的中斷只看走到第幾個點，不等疊在最後一個點上的物件抓完
    pub(super) fn early_hblank(&self) -> bool {
        self.pipe.position == 159 && self.pipe.fetching_sprite && self.source == 0
    }

    /// 走一步，回傳隔幾 T 走下一步；0 = 這條線的 160 點都出來了
    pub(super) fn dot(&mut self) -> u64 {
        if self.early_hblank() {
            self.source = 0x08;
            self.update_stat();
        }
        loop {
            match self.pipe.stage {
                Stage::Next => {
                    self.pipe.stage = Stage::Sprites;
                    if self.pipe.position == 159 && self.wx == 166 && self.window_armed && !self.pipe.window_next {
                        self.pipe.window_next = true;
                        if !self.pipe.window && self.lcdc & 0x20 != 0 {
                            self.window_line = self.window_line.wrapping_add(1);
                        }
                    }
                    if self.window_begins() {
                        self.window_line = self.window_line.wrapping_add(1);
                        self.pipe.window_tile = 0;
                        self.pipe.back_len = 0;
                        self.pipe.stage = Stage::WindowOpen;
                        if self.wx == 0 && self.scx & 7 != 0 {
                            return 1;
                        }
                    } else {
                        self.check_blank_pixel();
                    }
                }
                Stage::WindowOpen => {
                    self.pipe.window = true;
                    self.pipe.window_starting = true;
                    self.pipe.fetch = 0;
                    self.pipe.stage = Stage::Sprites;
                }
                Stage::Sprites => {
                    if !self.sprite_here() {
                        self.pipe.stage = Stage::Pixel;
                        continue;
                    }
                    // 等背景這一塊抓完，佇列裡也要有東西
                    self.pipe.fetching_sprite = true;
                    if self.pipe.fetch >= 5 && self.pipe.back_len > 0 {
                        self.pipe.stage = Stage::SpriteAttributes;
                    }
                    self.fetch_back();
                    return 1;
                }
                Stage::SpriteAttributes => {
                    self.fetch_back();
                    let i = self.sprites[self.pipe.sprite as usize].index;
                    self.run_dma(self.next + 1);
                    self.bus = [self.read_oam_bus(i * 4 + 2), self.read_oam_bus(i * 4 + 3)];
                    self.pipe.stage = Stage::SpriteLow;
                    return 3;
                }
                Stage::SpriteLow => {
                    self.pipe.sprite_data[0] = self.read_sprite(0);
                    self.pipe.stage = Stage::SpriteKept;
                    return 1;
                }
                Stage::SpriteKept => {
                    self.pipe.fetching_sprite = false;
                    self.pipe.stage = Stage::SpriteHigh;
                    return 1;
                }
                Stage::SpriteHigh => {
                    self.pipe.sprite_data[1] = self.read_sprite(1);
                    self.overlay_sprite();
                    self.pipe.sprite += 1;
                    self.pipe.stage = Stage::Sprites;
                }
                Stage::Pixel => {
                    self.pipe.fetching_sprite = false;
                    self.pixel();
                    self.fetch_back();
                    self.pipe.stage = Stage::Next;
                    return (self.pipe.position != 160) as u64;
                }
            }
        }
    }

    /// 視窗從這個點開始嗎
    fn window_begins(&mut self) -> bool {
        if self.pipe.window || !self.window_armed || self.lcdc & 0x20 == 0 {
            return false;
        }
        let (x, wx) = (self.pipe.position, self.wx as i16);
        match wx {
            0 => matches!(x, -15..=-7) || x == -16 && self.scx & 7 != 0,
            1..=165 if wx == x + 7 => true,
            1..=165 if wx == x + 6 && !self.pipe.wx_changed => {
                // 晚了一點才發現，液晶那邊已經多收了一個點
                self.pipe.drawn = self.pipe.drawn.saturating_sub(1);
                true
            }
            _ => false,
        }
    }

    /// 視窗已經在畫了，WX 又剛好指到這裡：佇列尾端會多插一個空白點
    fn check_blank_pixel(&mut self) {
        let p = &mut self.pipe;
        if p.window && self.wx as i16 == p.position + 7 && !p.window_starting && p.fetch == 0 && p.back_len == 8 {
            p.blank_next = true;
        }
    }

    fn next_sprite(&self) -> Option<Sprite> {
        self.sprites[..self.sprite_count as usize].get(self.pipe.sprite as usize).copied()
    }

    fn sprite_here(&mut self) -> bool {
        let x = (self.pipe.position + 8).max(0) as u8;
        while self.next_sprite().is_some_and(|s| s.x < x) {
            self.pipe.sprite += 1;
        }
        self.lcdc & 2 != 0 && self.next_sprite().is_some_and(|s| s.x == x)
    }

    fn read_sprite(&mut self, plane: usize) -> u8 {
        let s = self.sprites[self.pipe.sprite as usize];
        let a = self.sprite_address(s, self.bus[0], self.bus[1]) + plane;
        self.read_vram_bus(a)
    }

    fn overlay_sprite(&mut self) {
        let p = &mut self.pipe;
        let [mut low, mut high] = p.sprite_data;
        let flags = self.bus[1];
        if flags & 0x20 != 0 {
            low = low.reverse_bits();
            high = high.reverse_bits();
        }
        let solid = (low | high) & !(p.front[0] | p.front[1]);
        p.front[0] |= low & solid;
        p.front[1] |= high & solid;
        // 佇列往左移，移走的位置補 0，所以調色盤也要先清掉再放
        p.front[2] = p.front[2] & !solid | if flags & 0x10 != 0 { solid } else { 0 };
        p.front[3] = p.front[3] & !solid | if flags & 0x80 != 0 { solid } else { 0 };
    }

    /// 從佇列拿一個點，丟掉或送出去
    fn pixel(&mut self) {
        let p = &mut self.pipe;
        if p.back_len == 0 {
            return;
        }
        let mut back = 0;
        if p.blank_next {
            p.blank_next = false;
        } else {
            back = p.back[0] >> 7 | p.back[1] >> 7 << 1;
            p.back[0] <<= 1;
            p.back[1] <<= 1;
            p.back_len -= 1;
        }
        let front = p.front.map(|v| v >> 7);
        p.front = p.front.map(|v| v << 1);
        if p.position < -8 {
            // 細部捲動：等到低 3 位元對上 SCX 才開始算 8 個要丟的點
            let fine = p.position & 7;
            if fine == self.scx as i16 & 7 || p.window_starting && fine == 6 && self.scx & 7 == 7 {
                p.position = -8;
            } else if p.position == -9 {
                p.position = -16;
                return;
            }
        }
        p.window_starting = false;
        p.position += 1;
        if p.position <= 0 {
            return;
        }
        if self.lcdc & 1 == 0 {
            back = 0;
        }
        let mut shade = self.bgp >> (back * 2) & 3;
        let color = front[0] | front[1] << 1;
        if color != 0 && self.lcdc & 2 != 0 && (front[3] == 0 || back == 0 || p.back_late) {
            shade = self.obp[front[2] as usize] >> (color * 2) & 3;
        }
        if let Some(out) = p.shades.get_mut(p.drawn as usize) {
            *out = shade;
            p.drawn += 1;
        }
    }

    /// 背景抓圖走一步：地圖 2 步、低位元 2 步、高位元 2 步，然後等佇列空出來
    fn fetch_back(&mut self) {
        let y = |s: &Ppu| (if s.pipe.window { s.window_line } else { s.line.wrapping_add(s.scy) }) as usize;
        let upper = |s: &Ppu| s.lcdc & 0x10 == 0 && s.pipe.tile < 0x80;
        let data = |s: &Ppu| (upper(s) as usize) << 12 | (s.pipe.tile as usize) << 4 | (y(s) & 7) << 1;
        match self.pipe.fetch {
            0 => self.pipe.column = (self.pipe.position + 8).max(0) as u8,
            1 => {
                if self.lcdc & 0x20 == 0 {
                    self.pipe.window = false;
                }
                let window = self.pipe.window;
                let map = if self.lcdc & if window { 0x40 } else { 8 } != 0 { 0x1C00 } else { 0x1800 };
                let x = if window {
                    self.pipe.window_tile as usize
                } else {
                    (self.scx as usize + self.pipe.column as usize) >> 3 & 31
                };
                self.pipe.tile = self.read_vram_bus(map + (y(self) >> 3) * 32 + x);
            }
            2 | 4 => self.pipe.upper_tile = upper(self),
            3 => self.pipe.data[0] = self.read_vram_bus(data(self)),
            _ => {
                if self.pipe.fetch == 5 {
                    self.pipe.data[1] = self.read_vram_bus(data(self) + 1);
                    if self.pipe.window {
                        self.pipe.window_tile = (self.pipe.window_tile + 1) & 31;
                    }
                    self.pipe.fetch = 6;
                }
                return self.push_back();
            }
        }
        self.pipe.fetch += 1;
    }

    fn push_back(&mut self) {
        let p = &mut self.pipe;
        if p.back_len > 0 {
            return;
        }
        if self.window_armed && self.lcdc & 0x20 == 0 && !p.no_blank_pixel {
            let x = p.position + 7;
            if self.wx as i16 == if (0..=167).contains(&x) { x } else { 0 } {
                p.back = [0; 2];
                p.back_len = 1;
                return;
            }
        }
        p.back = p.data;
        p.back_len = 8;
        p.fetch = 0;
    }

    /// PPU 讀 VRAM；DMA 也在讀 VRAM 的時候兩邊的位址會混在一起，連 OAM 都拿到錯的資料
    fn read_vram_bus(&mut self, a: usize) -> u8 {
        if self.dma.active() {
            self.run_dma(self.next + 1);
            if let Some(n @ 1..) = self.dma.stored().filter(|_| self.dma.active() && self.dma.from_vram()) {
                let last = ((self.dma.source as usize & 0x1F) << 8) + n - 1;
                let v = self.vram[a | last];
                self.oam[n - 1] = v;
                return v;
            }
        }
        self.vram[a]
    }

    /// 逐點畫完（或被切斷），放進這條線的結果
    pub(super) fn finish_dots(&mut self) {
        let p = &mut self.pipe;
        // 液晶少收了點：後面都是最後那個顏色
        let n = p.drawn as usize;
        let last = if n == 0 { 0 } else { p.shades[n - 1] };
        p.shades[n..].fill(last);
        let (low, high) = self.rows[self.line as usize].split_at_mut(20);
        for (i, px) in p.shades.chunks_exact(8).enumerate() {
            low[i] = px.iter().fold(0, |v, s| v << 1 | s & 1);
            high[i] = px.iter().fold(0, |v, s| v << 1 | s >> 1);
        }
    }

    /// 這條線最後抓的圖塊是不是在 $9000 以上。整條一次畫的線沒有記，要的時候再逐點走一次。
    pub(super) fn last_tile_is_upper(&self) -> bool {
        if self.pipe.drawn != 0 {
            return self.pipe.upper_tile;
        }
        let mut copy = self.clone();
        copy.window_line = self.pipe.window_line_before;
        copy.pipe.begin();
        copy.next = copy.draw_start;
        copy.step = Step::Dots;
        for _ in 0..1000 {
            match copy.dot() {
                0 => break,
                n => copy.next += n,
            }
        }
        copy.pipe.upper_tile
    }
}

/// 顏色編號（兩個位元平面）經過調色盤變成色階
fn shade(palette: u8, low: u64, high: u64) -> (u64, u64) {
    let pick = |shift: u8| {
        let on = |color: u8| 0u64.wrapping_sub((palette >> (color * 2 + shift) & 1) as u64);
        !high & (!low & on(0) | low & on(1)) | high & (!low & on(2) | low & on(3))
    };
    (pick(0), pick(1))
}
