// ============================================================
// 超任的畫面晶片：暫存器和三塊記憶體
// ============================================================
// 這裡管遊戲寫進來、讀出去的東西；真正把一條掃描線畫出來的程式在 picture.rs。
// ============================================================

use super::picture::Output;

pub const SCREEN_WIDTH: usize = 256;
pub const SCREEN_HEIGHT: usize = 224;

pub struct Ppu {
    // === 記憶體 ===
    /// 圖塊和背景地圖
    pub vram: Box<[u8; 0x10000]>,
    /// 128 個精靈，每個 4 個位元組；後面 32 個位元組放每個精靈另外的 2 個位元
    pub oam: [u8; 544],
    /// 256 個顏色，紅綠藍各 5 位元
    pub cgram: [u16; 256],

    // === 讀寫記憶體用的位址 ===
    /// 以字（2 個位元組）為單位
    pub vram_addr: u16,
    pub vram_increment: u16,
    pub vram_mapping: u8,
    /// 寫（讀）高位元組之後才前進，不然就是低位元組之後
    pub vram_incmode: bool,
    pub vram_prefetch: u16,
    /// 以位元組為單位，0x200 以上是後面那 32 個位元組
    pub oam_addr: u16,
    pub oam_addr_reload: u16,
    pub oam_latch: u8,
    /// 從位址指到的那個精靈開始排先後，而不是從第 0 個
    pub oam_priority: bool,
    pub cgram_addr: u8,
    pub cgram_latch: u8,
    pub cgram_flipflop: bool,

    // === 整個畫面 ===
    pub brightness: u8,
    pub force_blank: bool,
    pub setini: u8,

    // === 背景 ===
    pub bg_mode: u8,
    pub bg3_priority: bool,
    /// 圖塊是不是 16×16
    pub bg_tile_size: [bool; 4],
    pub bg_tilemap_addr: [u16; 4],
    /// 位元 0：左右有兩張地圖；位元 1：上下有兩張
    pub bg_tilemap_size: [u8; 4],
    pub bg_chr_addr: [u16; 4],
    pub bg_hscroll: [u16; 4],
    pub bg_vscroll: [u16; 4],
    pub scroll_latch: u8,
    pub scroll_latch2: u8,
    /// $2106：低 4 位元是哪些背景要打馬賽克，高 4 位元是格子大小減 1
    pub mosaic: u8,
    /// 馬賽克這一格還剩幾條線（0 代表沒在算），以及現在是格子裡的第幾條
    pub(super) mosaic_left: u8,
    pub(super) mosaic_row: u8,

    // === 模式 7 ===
    pub m7sel: u8,
    pub m7a: i16,
    pub m7b: i16,
    pub m7c: i16,
    pub m7d: i16,
    pub m7hofs: i16,
    pub m7vofs: i16,
    pub m7x: i16,
    pub m7y: i16,
    pub m7_latch: u8,

    // === 精靈 ===
    pub obj_size: u8,
    pub obj_base: u16,
    pub obj_name_select: u16,

    // === 視窗 ===
    /// 視窗 1 的左、右，視窗 2 的左、右
    pub wh: [u8; 4],
    pub w12sel: u8,
    pub w34sel: u8,
    pub wobjsel: u8,
    pub wbglog: u8,
    pub wobjlog: u8,

    // === 主畫面、子畫面和混色 ===
    pub tm: u8,
    pub ts: u8,
    pub tmw: u8,
    pub tsw: u8,
    pub cgwsel: u8,
    pub cgadsub: u8,
    pub fixed_color_r: u8,
    pub fixed_color_g: u8,
    pub fixed_color_b: u8,

    // === 遊戲讀得到的狀態 ===
    /// 目前在第幾條掃描線（主程式每條線更新）
    pub line: u16,
    /// 交錯顯示時現在是哪一場
    pub field: bool,
    pub ophct: u16,
    pub opvct: u16,
    pub ophct_latch: bool,
    pub opvct_latch: bool,
    pub(super) beam_latched: bool,
    /// 這一格裡有某條線的精靈超過 32 個／34 塊
    pub(super) too_many_sprites: bool,
    pub(super) too_many_tiles: bool,
    /// 兩顆晶片各自記得上一次讀出去的值，沒有作用的位元就讀到它
    pub(super) last_read: [u8; 2],

    // === 畫好的畫面和算過就留著的東西 ===
    pub(super) output: Output,
}

impl Ppu {
    pub fn new() -> Self {
        Ppu {
            vram: vec![0u8; 0x10000].into_boxed_slice().try_into().unwrap(),
            oam: [0; 544],
            cgram: [0; 256],
            vram_addr: 0, vram_increment: 1, vram_mapping: 0, vram_incmode: false, vram_prefetch: 0,
            oam_addr: 0, oam_addr_reload: 0, oam_latch: 0, oam_priority: false,
            cgram_addr: 0, cgram_latch: 0, cgram_flipflop: false,
            brightness: 0, force_blank: true, setini: 0,
            bg_mode: 0, bg3_priority: false, bg_tile_size: [false; 4],
            bg_tilemap_addr: [0; 4], bg_tilemap_size: [0; 4], bg_chr_addr: [0; 4],
            bg_hscroll: [0; 4], bg_vscroll: [0; 4], scroll_latch: 0, scroll_latch2: 0,
            mosaic: 0, mosaic_left: 0, mosaic_row: 0,
            m7sel: 0, m7a: 0, m7b: 0, m7c: 0, m7d: 0, m7hofs: 0, m7vofs: 0, m7x: 0, m7y: 0, m7_latch: 0,
            obj_size: 0, obj_base: 0, obj_name_select: 0x2000,
            wh: [0; 4], w12sel: 0, w34sel: 0, wobjsel: 0, wbglog: 0, wobjlog: 0,
            tm: 0, ts: 0, tmw: 0, tsw: 0, cgwsel: 0, cgadsub: 0,
            fixed_color_r: 0, fixed_color_g: 0, fixed_color_b: 0,
            line: 0, field: false,
            ophct: 0, opvct: 0, ophct_latch: false, opvct_latch: false, beam_latched: false,
            too_many_sprites: false, too_many_tiles: false,
            last_read: [0; 2],
            output: Output::new(),
        }
    }

    pub fn reset(&mut self) {
        *self = Ppu::new();
    }

    /// 一格畫面有幾條看得見的線：平常 224，$2133 可以改成 239
    #[inline]
    pub fn visible_lines(&self) -> u16 {
        if self.setini & 0x04 != 0 { 239 } else { 224 }
    }

    /// 畫面晶片沒在用記憶體的時候，遊戲才能讀寫圖塊
    #[inline]
    fn vram_free(&self) -> bool {
        self.force_blank || self.line > self.visible_lines()
    }

    /// 進入垂直空白：精靈位址回到遊戲設定的地方
    pub(super) fn reload_oam_addr(&mut self) {
        self.oam_addr = self.oam_addr_reload;
    }

    /// 記下畫面現在畫到哪裡（$2137 或光槍）
    pub fn latch_beam(&mut self, dot: u16) {
        self.ophct = dot;
        self.opvct = self.line;
        self.beam_latched = true;
    }

    // === $2100–$2133 ===

    pub fn write_register(&mut self, addr: u16, val: u8) {
        match addr {
            0x2100 => {
                // 垂直空白的第一條線，畫面還關著的時候寫這裡，精靈位址會再重設一次
                if self.force_blank && self.line == self.visible_lines() + 1 {
                    self.reload_oam_addr();
                }
                self.brightness = val & 0x0F;
                self.force_blank = val & 0x80 != 0;
            }
            0x2101 => {
                self.obj_size = val >> 5;
                self.obj_name_select = ((val as u16 >> 3 & 3) + 1) << 13;
                self.obj_base = (val as u16 & 7) << 14;
                self.output.sprites_stale = true;
            }
            0x2102 => {
                self.oam_addr_reload = (self.oam_addr_reload & 0x200) | (val as u16) << 1;
                self.reload_oam_addr();
            }
            0x2103 => {
                self.oam_addr_reload = (self.oam_addr_reload & 0x1FE) | (val as u16 & 1) << 9;
                self.oam_priority = val & 0x80 != 0;
                self.reload_oam_addr();
            }
            0x2104 => self.write_oam(val),
            0x2105 => {
                self.bg_mode = val & 7;
                self.bg3_priority = val & 0x08 != 0;
                for (bg, big) in self.bg_tile_size.iter_mut().enumerate() {
                    *big = val >> (4 + bg) & 1 != 0;
                }
            }
            0x2106 => {
                let was_on = self.mosaic & 0x0F != 0;
                self.mosaic = val;
                if !was_on && val & 0x0F != 0 {
                    (self.mosaic_left, self.mosaic_row) = (1, 0);
                }
            }
            0x2107..=0x210A => {
                let bg = (addr - 0x2107) as usize;
                self.bg_tilemap_addr[bg] = (val as u16 & 0x7C) << 9;
                self.bg_tilemap_size[bg] = val & 3;
            }
            0x210B | 0x210C => {
                let bg = (addr - 0x210B) as usize * 2;
                self.bg_chr_addr[bg] = (val as u16 & 7) << 13;
                self.bg_chr_addr[bg + 1] = (val as u16 >> 4 & 7) << 13;
            }
            0x210D..=0x2114 => self.write_scroll((addr - 0x210D) as usize, val),
            0x2115 => {
                self.vram_incmode = val & 0x80 != 0;
                self.vram_mapping = val >> 2 & 3;
                self.vram_increment = [1, 32, 128, 128][val as usize & 3];
            }
            0x2116 => {
                self.vram_addr = (self.vram_addr & 0xFF00) | val as u16;
                self.prefetch_vram();
            }
            0x2117 => {
                self.vram_addr = (self.vram_addr & 0x00FF) | (val as u16) << 8;
                self.prefetch_vram();
            }
            0x2118 | 0x2119 => {
                let high = addr & 1;
                if self.vram_free() {
                    let at = self.map_vram_addr(self.vram_addr) << 1 | high;
                    self.vram[at as usize] = val;
                }
                if self.vram_incmode == (high != 0) {
                    self.vram_addr = self.vram_addr.wrapping_add(self.vram_increment);
                }
            }
            0x211A => self.m7sel = val,
            0x211B => self.m7a = self.write_twice(val),
            0x211C => self.m7b = self.write_twice(val),
            0x211D => self.m7c = self.write_twice(val),
            0x211E => self.m7d = self.write_twice(val),
            0x211F => self.m7x = self.write_twice(val) << 3 >> 3,
            0x2120 => self.m7y = self.write_twice(val) << 3 >> 3,
            0x2121 => {
                self.cgram_addr = val;
                self.cgram_flipflop = false;
            }
            0x2122 => {
                if self.cgram_flipflop {
                    self.cgram[self.cgram_addr as usize] = (val as u16 & 0x7F) << 8 | self.cgram_latch as u16;
                    self.cgram_addr = self.cgram_addr.wrapping_add(1);
                } else {
                    self.cgram_latch = val;
                }
                self.cgram_flipflop = !self.cgram_flipflop;
            }
            0x2123..=0x212B => {
                let register = match addr {
                    0x2123 => &mut self.w12sel,
                    0x2124 => &mut self.w34sel,
                    0x2125 => &mut self.wobjsel,
                    0x2126..=0x2129 => &mut self.wh[(addr - 0x2126) as usize],
                    0x212A => &mut self.wbglog,
                    _ => &mut self.wobjlog,
                };
                if *register != val {
                    *register = val;
                    self.output.windows_stale = true;
                }
            }
            0x212C => self.tm = val,
            0x212D => self.ts = val,
            0x212E => self.tmw = val,
            0x212F => self.tsw = val,
            0x2130 => self.cgwsel = val,
            0x2131 => self.cgadsub = val,
            0x2132 => {
                let level = val & 0x1F;
                if val & 0x20 != 0 { self.fixed_color_r = level; }
                if val & 0x40 != 0 { self.fixed_color_g = level; }
                if val & 0x80 != 0 { self.fixed_color_b = level; }
            }
            0x2133 => {
                self.setini = val;
                self.output.sprites_stale = true;
            }
            _ => {}
        }
    }

    /// 精靈的前 512 個位元組兩個兩個寫：單數那個來了才一起放進去
    fn write_oam(&mut self, val: u8) {
        let at = self.oam_addr;
        self.oam_addr = (at + 1) & 0x3FF;
        if at & 1 == 0 {
            self.oam_latch = val;
        }
        if at & 0x200 != 0 {
            self.oam[0x200 | (at & 0x1F) as usize] = val;
        } else if at & 1 != 0 {
            self.oam[at as usize - 1] = self.oam_latch;
            self.oam[at as usize] = val;
        }
        self.output.sprites_stale = true;
    }

    /// 捲軸也是兩次寫完一個值，而且八個暫存器共用「上一次寫的」。水平捲軸最低 3 位元的來源和其他的不一樣。
    fn write_scroll(&mut self, register: usize, val: u8) {
        let high = (val as u16) << 8;
        let bg = register >> 1;
        if register & 1 == 0 {
            self.bg_hscroll[bg] = high | (self.scroll_latch & !7) as u16 | (self.scroll_latch2 & 7) as u16;
            self.scroll_latch2 = val;
        } else {
            self.bg_vscroll[bg] = high | self.scroll_latch as u16;
        }
        self.scroll_latch = val;
        // 背景 1 的捲軸同時也是模式 7 的
        match register {
            0 => self.m7hofs = self.write_twice(val) << 3 >> 3,
            1 => self.m7vofs = self.write_twice(val) << 3 >> 3,
            _ => {}
        }
    }

    fn write_twice(&mut self, val: u8) -> i16 {
        let value = (val as u16) << 8 | self.m7_latch as u16;
        self.m7_latch = val;
        value as i16
    }

    // === $2134–$213F ===

    /// open_bus 是主處理器匯流排上最後的值
    pub fn read_register(&mut self, addr: u16, open_bus: u8) -> u8 {
        match addr {
            // 乘法器：模式 7 的 A 乘上最後寫進 B 的那個位元組
            0x2134..=0x2136 => {
                let product = self.m7a as i32 * (self.m7b >> 8) as i32;
                self.from_first((product >> ((addr - 0x2134) * 8)) as u8)
            }
            0x2138 => {
                let at = self.oam_addr;
                self.oam_addr = (at + 1) & 0x3FF;
                let at = if at & 0x200 != 0 { 0x200 | at & 0x1F } else { at };
                self.from_first(self.oam[at as usize])
            }
            // 交出上次預取的值，再從「目前的位址」預取一次，最後位址才前進。
            // 所以設定位址之後，第一個字會讀到兩次；遊戲都會先空讀一次，順序不對就整排差一格。
            0x2139 | 0x213A => {
                let high = addr & 1 == 0;
                let value = if high { self.vram_prefetch >> 8 } else { self.vram_prefetch } as u8;
                if self.vram_incmode == high {
                    self.prefetch_vram();
                    self.vram_addr = self.vram_addr.wrapping_add(self.vram_increment);
                }
                self.from_first(value)
            }
            0x213B => {
                let color = self.cgram[self.cgram_addr as usize];
                let value = if self.cgram_flipflop {
                    self.cgram_addr = self.cgram_addr.wrapping_add(1);
                    (color >> 8) as u8 & 0x7F | self.last_read[1] & 0x80
                } else {
                    color as u8
                };
                self.cgram_flipflop = !self.cgram_flipflop;
                self.from_second(value)
            }
            0x213C => {
                self.ophct_latch = !self.ophct_latch;
                self.from_second(if self.ophct_latch { self.ophct as u8 } else { (self.ophct >> 8) as u8 & 1 | self.last_read[1] & 0xFE })
            }
            0x213D => {
                self.opvct_latch = !self.opvct_latch;
                self.from_second(if self.opvct_latch { self.opvct as u8 } else { (self.opvct >> 8) as u8 & 1 | self.last_read[1] & 0xFE })
            }
            0x213E => {
                let flags = (self.too_many_tiles as u8) << 7 | (self.too_many_sprites as u8) << 6;
                self.from_first(flags | self.last_read[0] & 0x10 | 1)
            }
            0x213F => {
                (self.ophct_latch, self.opvct_latch) = (false, false);
                let flags = (self.field as u8) << 7 | (std::mem::take(&mut self.beam_latched) as u8) << 6;
                self.from_second(flags | self.last_read[1] & 0x20 | 3)
            }
            // 這些位址只能寫；讀的時候拿到第一顆晶片上一次讀出去的值
            0x2104..=0x2106 | 0x2108..=0x210A | 0x2114..=0x2116 | 0x2118..=0x211A | 0x2124..=0x2126 | 0x2128..=0x212A => self.last_read[0],
            _ => open_bus,
        }
    }

    fn from_first(&mut self, value: u8) -> u8 {
        self.last_read[0] = value;
        value
    }

    fn from_second(&mut self, value: u8) -> u8 {
        self.last_read[1] = value;
        value
    }

    /// $2115 可以把位址的低位元轉個方向，讓整排圖塊的點陣可以連續寫
    fn map_vram_addr(&self, addr: u16) -> u16 {
        let (keep, columns) = match self.vram_mapping {
            0 => return addr,
            1 => (0xFF00, 5),
            2 => (0xFE00, 6),
            _ => (0xFC00, 7),
        };
        addr & keep | (addr & ((1 << columns) - 1)) << 3 | addr >> columns & 7
    }

    /// 真機在畫面顯示中只會讀到沒有意義的值，沒有遊戲靠它；這裡照樣給正確的，晚一點點也不會壞。
    fn prefetch_vram(&mut self) {
        let at = (self.map_vram_addr(self.vram_addr) << 1) as usize;
        self.vram_prefetch = u16::from_le_bytes([self.vram[at], self.vram[at + 1]]);
    }

    // === 給外面用的畫面 ===

    /// 進入垂直空白：這張畫完了
    pub(super) fn finish_picture(&mut self) {
        self.output.finish(self.visible_lines() as usize);
    }

    pub fn framebuffer(&self) -> &[u8] {
        self.output.pixels()
    }

    pub fn screen_size(&self) -> (usize, usize) {
        self.output.shown_size
    }

    /// 讀了存檔：從這條線接著畫。舊存檔沒有記馬賽克，當作沒開。
    pub(super) fn resume(&mut self, line: u16, field: bool) {
        (self.line, self.field) = (line, field);
        (self.mosaic, self.mosaic_left, self.mosaic_row) = (0, 0, 0);
        self.beam_latched = false;
        (self.too_many_sprites, self.too_many_tiles) = (false, false);
        self.refresh();
    }

    /// 記憶體整塊換掉：算過就留著的東西都要重算
    pub fn refresh(&mut self) {
        self.output.sprites_stale = true;
        self.output.windows_stale = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn horizontal_scroll_keeps_the_fine_dots() {
        for scroll in 0u16..16 {
            let mut ppu = Ppu::new();
            ppu.write_register(0x210D, scroll as u8);
            ppu.write_register(0x210D, (scroll >> 8) as u8);
            assert_eq!(ppu.bg_hscroll[0], scroll);
        }
    }

    #[test]
    fn video_memory_reads_refill_before_the_address_moves() {
        // 雷霆任務換行時用這個順序把第二行搬到第一行，錯了整行就往左偏一格
        let mut ppu = Ppu::new();
        for word in 0..4 { ppu.vram[word * 2] = 10 + word as u8; }
        for register in [0x2115, 0x2116, 0x2117] { ppu.write_register(register, 0); }

        let read: Vec<u8> = (0..4).map(|_| ppu.read_register(0x2139, 0)).collect();

        assert_eq!(read, [10, 10, 11, 12]);
    }
}
