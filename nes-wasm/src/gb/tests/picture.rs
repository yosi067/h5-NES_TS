// 畫面：和「照文件一點一點算」的簡單畫法比、線中間改暫存器、整條一次畫和逐點畫一致、OAM 損壞

use super::*;
use crate::gb::ppu::Step;

const OBP0: u16 = 0xFF48;
const OBP1: u16 = 0xFF49;

/// 一格裡都不變的畫面
#[derive(Clone)]
struct Scene {
    vram: Vec<u8>,
    oam: Vec<u8>,
    lcdc: u8,
    scroll: [u8; 2],
    window: [u8; 2],
    palettes: [u8; 3],
}

impl Scene {
    fn random(random: &mut Random) -> Scene {
        // 圖案一半的位元組是 0，透明的地方才夠多
        let vram = (0..0x2000).map(|_| if random.chance(50) { 0 } else { random.byte() }).collect();
        let crowded = random.chance(30);
        let oam = (0..160)
            .map(|i| match i % 4 {
                0 if crowded => 60 + random.below(24) as u8,
                0 => random.below(170) as u8,
                1 => random.below(180) as u8,
                _ => random.byte(),
            })
            .collect();
        Scene {
            vram,
            oam,
            lcdc: random.byte() | 0x80,
            scroll: [random.byte(), random.byte()],
            window: [random.below(160) as u8, random.below(180) as u8],
            palettes: [random.byte(), random.byte(), random.byte()],
        }
    }

    fn screen(&self, dots: bool) -> Screen {
        let mut e = machine(&[]);
        e.write(LCDC, 0);
        e.ppu.always_dots = dots;
        e.ppu.vram.copy_from_slice(&self.vram);
        e.ppu.oam.copy_from_slice(&self.oam);
        let values = [self.scroll[0], self.scroll[1], self.window[0], self.window[1], self.palettes[0], self.palettes[1], self.palettes[2]];
        for (a, v) in [SCY, SCX, WY, WX, BGP, OBP0, OBP1].into_iter().zip(values) {
            e.write(a, v);
        }
        Screen::from(e, self.lcdc)
    }

    fn tile(&self, tile: usize, x: usize, y: usize) -> u8 {
        let (low, high) = (self.vram[tile * 16 + y * 2], self.vram[tile * 16 + y * 2 + 1]);
        low >> (7 - x) & 1 | (high >> (7 - x) & 1) << 1
    }

    fn background(&self, map: u8, x: usize, y: usize) -> u8 {
        let map = if self.lcdc & map != 0 { 0x1C00 } else { 0x1800 };
        let number = self.vram[map + y / 8 * 32 + x / 8] as usize;
        let tile = if self.lcdc & 0x10 != 0 || number >= 128 { number } else { number + 256 };
        self.tile(tile, x % 8, y % 8)
    }

    /// 照 Pan Docs 的說明一點一點算
    fn expected(&self) -> Vec<[u8; 160]> {
        let on = |bit: u8| self.lcdc & bit != 0;
        let shade = |palette: u8, color: u8| palette >> (color * 2) & 3;
        let [wy, wx] = self.window.map(usize::from);
        let height = if on(4) { 16 } else { 8 };
        let mut rows = Vec::new();
        for y in 0..144 {
            let window = on(0x20) && y >= wy && wx <= 166;
            // OAM 順序前 10 個碰到這條線的；X 小的在前面，一樣就看順序
            let mut sprites: Vec<_> = self.oam.chunks(4).enumerate().filter(|(_, s)| (y + 16).wrapping_sub(s[0] as usize) < height).take(10).collect();
            sprites.sort_by_key(|(i, s)| (s[1], *i));
            rows.push(std::array::from_fn(|x| {
                let back = if !on(1) {
                    0
                } else if window && x + 7 >= wx {
                    self.background(0x40, x + 7 - wx, y - wy)
                } else {
                    self.background(8, x + self.scroll[1] as usize & 255, y + self.scroll[0] as usize & 255)
                };
                let front = sprites.iter().find_map(|(_, s)| {
                    let (mut column, mut line) = ((x + 8).wrapping_sub(s[1] as usize), y + 16 - s[0] as usize);
                    if column > 7 || !on(2) {
                        return None;
                    }
                    if s[3] & 0x20 != 0 {
                        column = 7 - column;
                    }
                    if s[3] & 0x40 != 0 {
                        line = height - 1 - line;
                    }
                    let tile = if height == 16 { s[2] as usize & 0xFE } else { s[2] as usize };
                    let color = self.tile(tile + line / 8, column, line % 8);
                    (color != 0).then_some((color, s[3]))
                });
                match front {
                    Some((color, flags)) if flags & 0x80 == 0 || back == 0 => shade(self.palettes[1 + (flags >> 4 & 1) as usize], color),
                    _ => shade(self.palettes[0], back),
                }
            }));
        }
        rows
    }
}

#[test]
fn the_four_greens_stay_the_same() {
    let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
    e.write(LCDC, 0);
    // 每 4 點是 0、1、2、3，鋪滿整張
    e.ppu.vram.fill(0);
    for row in e.ppu.vram[..16].chunks_mut(2) {
        row.copy_from_slice(&[0x55, 0x33]);
    }
    e.write(BGP, 0xE4);
    e.write(LCDC, 0x91);
    e.frame();
    e.frame();
    let greens = [0xE0, 0xF8, 0xD0, 255, 0x88, 0xC0, 0x70, 255, 0x34, 0x68, 0x56, 255, 0x08, 0x18, 0x20, 255];
    assert_eq!(e.get_frame_buffer_len(), 160 * 144 * 4);
    assert!(e.frame_buffer.chunks(16).all(|p| p == greens));
}

#[test]
fn still_pictures_match_a_direct_reading_of_the_documentation() {
    let mut random = Random(1);
    for round in 0..60 {
        let mut scene = Scene::random(&mut random);
        // 文件說 WX=0、166 有毛病，另外測
        scene.window[1] = scene.window[1].clamp(1, 165);
        let want = scene.expected();
        for dots in [false, true] {
            let mut s = scene.screen(dots);
            // 看第二格：剛打開螢幕的第 0 條線不找物件
            s.read(154 + 144, 100, LY);
            for (y, want) in want.iter().enumerate() {
                let row = shades(&s.e, y);
                let wrong: Vec<_> = (0..160).filter(|&x| row[x] != want[x]).map(|x| (x, row[x], want[x])).collect();
                assert!(wrong.is_empty(), "第 {round} 張第 {y} 條線（逐點：{dots}）LCDC={:02X} WY、WX={:?}：{wrong:?}", scene.lcdc, scene.window);
            }
        }
    }
}

/// 背景是直條紋：第 n 塊圖的顏色是 n % 4，視窗整片是顏色 3；調色盤是照號碼
fn striped(lcdc: u8) -> Screen {
    let mut e = machine(&[]);
    e.write(LCDC, 0);
    let vram = &mut e.ppu.vram;
    for tile in 0..4 {
        for line in 0..8 {
            vram[tile * 16 + line * 2] = 0u8.wrapping_sub(tile as u8 & 1);
            vram[tile * 16 + line * 2 + 1] = 0u8.wrapping_sub(tile as u8 >> 1);
        }
    }
    for i in 0..0x400 {
        vram[0x1800 + i] = i as u8 & 3;
        vram[0x1C00 + i] = 3;
    }
    e.ppu.oam.fill(0);
    e.write(BGP, 0xE4);
    e.write(OBP0, 0xE4);
    e.write(WY, 200);
    Screen::from(e, lcdc)
}

/// 每一點都要和 want 算出來的一樣
#[track_caller]
fn check(row: &[u8; 160], want: impl Fn(usize) -> u8) {
    let wrong: Vec<_> = (0..160).filter(|&x| row[x] != want(x)).map(|x| (x, row[x], want(x))).collect();
    assert!(wrong.is_empty(), "（第幾點，畫出來，應該是）{wrong:?}");
}

#[test]
fn a_palette_change_in_the_middle_of_a_line_splits_it() {
    // SCX=0、沒有物件：第 x 點在第 97+x T 送出去。寫入那一刻有 1 個點是新舊調色盤疊在一起。
    for dot in [120, 124, 200] {
        let mut s = striped(0x91);
        s.write(10, dot, BGP, 0x1B);
        let row = s.row(10);
        let split = (dot - 98) as usize;
        // 0 疊 3、1 疊 2 都是 3
        check(&row, |x| if x + 1 == split { 3 } else if x < split { (x / 8 % 4) as u8 } else { 3 - (x / 8 % 4) as u8 });
        assert_eq!(s.row(11)[0], 3, "下一條線整條都是新的");
    }
    // SCX=1：第 0 點剛好是疊在一起的那一點，但一條線的第一點看不到舊值
    let mut s = striped(0x91);
    s.write(0, 12, SCX, 1);
    s.write(10, 100, BGP, 0x1B);
    check(&s.row(10), |x| 3 - ((x + 1) / 8 % 4) as u8);
    // 物件的調色盤也一樣：這個物件讓後面晚 7 T，第 x 點在第 104+x T
    let mut s = striped(0x93);
    s.e.ppu.oam[..4].copy_from_slice(&[26, 108, 1, 0]);
    s.write(10, 208, OBP0, 0xE8);
    let stripe = |x: usize| (x / 8 % 4) as u8;
    check(&s.row(10), |x| match x {
        100 | 101 => 1,
        102 => 3,
        103..=107 => 2,
        _ => stripe(x),
    });
}

#[test]
fn scrolling_in_the_middle_of_a_line_moves_the_next_tile() {
    // 粗略捲動從下一塊還沒抓的圖開始生效：第 48 點那一塊在第 138 T 抓
    for (dot, from) in [(136, 48), (140, 56)] {
        let mut s = striped(0x91);
        s.write(10, dot, SCX, 8);
        check(&s.row(10), |x| if x < from { (x / 8 % 4) as u8 } else { (x / 8 % 4 + 1) as u8 % 4 });
    }
    // 細部捲動這條線已經用過了，要等下一條
    let mut s = striped(0x91);
    s.write(10, 140, SCX, 3);
    check(&s.row(10), |x| (x / 8 % 4) as u8);
    check(&s.row(11), |x| ((x + 3) / 8 % 4) as u8);
}

#[test]
fn a_tile_can_be_read_half_before_and_half_after_scrolling() {
    // 一塊圖分三次讀（地圖、低位元、高位元），每次都重新看 SCY。
    // 第 5 塊本來在第 130、132、134 T 讀，都在兩次寫入之間；X=13 的物件讓它晚 6 T，低位元就在寫入前、高位元在寫入後
    let mut s = striped(0x93);
    s.e.ppu.vram[0x1800..0x1C00].fill(4);
    s.e.ppu.vram[4 * 16..5 * 16].fill(0);
    s.e.ppu.vram[4 * 16 + 2..4 * 16 + 4].fill(0xFF);
    s.e.ppu.oam[..4].copy_from_slice(&[32, 13, 0, 0]);
    s.write(16, 140, SCY, 1);
    check(&s.row(16), |x| match x {
        0..=39 => 0,
        40..=47 => 2,
        _ => 3,
    });
}

#[test]
fn background_and_sprites_can_be_switched_off_in_the_middle_of_a_line() {
    let mut s = striped(0x93);
    // 兩個實心物件在左右兩邊
    s.e.ppu.oam[..8].copy_from_slice(&[26, 30, 3, 0, 26, 130, 3, 0]);
    s.write(10, 180, LCDC, 0x92);
    let row = s.row(10);
    // 左邊的物件讓後面晚 6 T：第 76 點開始沒有背景，物件還在
    let solid = |x: usize| (22..30).contains(&x) || (122..130).contains(&x);
    check(&row, |x| if solid(x) { 3 } else if x < 76 { (x / 8 % 4) as u8 } else { 0 });
    let mut s = striped(0x93);
    s.e.ppu.oam[..8].copy_from_slice(&[26, 30, 3, 0, 26, 130, 3, 0]);
    s.write(10, 180, LCDC, 0x91);
    check(&s.row(10), |x| if (22..30).contains(&x) { 3 } else { (x / 8 % 4) as u8 });
}

#[test]
fn a_background_switched_on_covers_hidden_sprites_one_dot_later() {
    // 物件「在背景後面」，圖塊 3；背景在這裡是顏色 1。沒有物件的時候第 x 點在第 97+x T 送出去
    let mut s = striped(0x92);
    s.write(10, 204, LCDC, 0x93);
    check(&s.row(10), |x| if x < 105 { 0 } else { (x / 8 % 4) as u8 });
    // X=112 的物件讓後面晚 11 T：第 106 點看得到背景了，卻還蓋不住物件
    let mut s = striped(0x92);
    s.e.ppu.oam[..4].copy_from_slice(&[26, 112, 3, 0x80]);
    s.write(10, 216, LCDC, 0x93);
    check(&s.row(10), |x| match x {
        0..=103 => 0,
        104..=106 => 3,
        _ => (x / 8 % 4) as u8,
    });
}

// ===== 視窗 =====

/// 視窗第 n 行整行是顏色 n % 4；回傳每條線在 x 這一點的顏色
fn window_lines(changes: &[(u64, u64, u16, u8)], x: usize) -> Vec<u8> {
    let mut s = striped(0xF1);
    for row in 0..32 {
        for column in 0..32 {
            s.e.ppu.vram[0x1C00 + row * 32 + column] = 4;
        }
    }
    for line in 0..8 {
        s.e.ppu.vram[4 * 16 + line * 2] = 0u8.wrapping_sub(line as u8 & 1);
        s.e.ppu.vram[4 * 16 + line * 2 + 1] = 0u8.wrapping_sub(line as u8 >> 1 & 1);
    }
    // 背景整片是 0，視窗顏色加 1 才分得出來
    s.e.ppu.vram[0x1800..0x1C00].fill(0);
    s.e.ppu.bgp = 0x39 << 2;
    for &(line, dot, a, v) in changes {
        s.write(line, dot, a, v);
    }
    s.read(144, 100, LY);
    (0..144).map(|y| shades(&s.e, y)[x]).collect()
}

/// 視窗顏色 0–3 經過上面的調色盤：0→0、1→1、2→2、3→3；沒有視窗是背景的 0
fn expect_lines(ranges: &[(std::ops::Range<usize>, usize)]) -> Vec<u8> {
    (0..144).map(|y| ranges.iter().find(|(r, _)| r.contains(&y)).map_or(0, |(r, first)| [0, 1, 2, 3][(y - r.start + first) % 4])).collect()
}

#[test]
fn the_window_counts_only_the_lines_it_was_drawn_on() {
    let setup = |wy: u8, wx: u8| vec![(0, 12, WX, wx), (0, 16, WY, wy)];
    let with = |mut a: Vec<(u64, u64, u16, u8)>, b: &[(u64, u64, u16, u8)]| {
        a.extend_from_slice(b);
        a
    };
    assert_eq!(window_lines(&setup(20, 7), 80), expect_lines(&[(20..144, 0)]));
    // 移到畫面外 10 條線再回來：從停住的那一行接著畫
    let hidden = with(setup(20, 7), &[(50, 300, WX, 200), (60, 300, WX, 7)]);
    assert_eq!(window_lines(&hidden, 80), expect_lines(&[(20..51, 0), (61..144, 31)]));
    let off = with(setup(20, 7), &[(50, 300, LCDC, 0xD1), (60, 300, LCDC, 0xF1)]);
    assert_eq!(window_lines(&off, 80), expect_lines(&[(20..51, 0), (61..144, 31)]));
    // 已經開始之後，改 WY 沒有影響
    let moved = with(setup(20, 7), &[(50, 300, WY, 100)]);
    assert_eq!(window_lines(&moved, 80), expect_lines(&[(20..144, 0)]));
}

#[test]
fn the_window_starts_only_when_ly_equals_wy() {
    let late = |wy: u8| window_lines(&[(0, 12, WX, 7), (0, 16, WY, 200), (50, 100, WY, wy)], 80);
    assert_eq!(late(20), expect_lines(&[]), "已經錯過的線不算");
    assert_eq!(late(60), expect_lines(&[(60..144, 0)]));
    // 第 0 條線：上一格最後幾 T 的比較不算數
    let mut s = striped(0xB1);
    s.write(0, 12, WX, 7);
    s.write(0, 16, WY, 0);
    s.write(154, 4, WY, 0xFF);
    check(&s.row(156), |x| (x / 8 % 4) as u8);
}

#[test]
fn a_window_noticed_one_dot_late_leaves_the_screen_one_dot_short() {
    // SCX=2：第 x 點在第 99+x T 送出去。視窗從第 79 點開始，開關在剛錯過的那 1 T 才打開：
    // 視窗照樣蓋掉第 79 點，但液晶少收 1 個點，最後一點就重複前一點
    let mut s = striped(0xD1);
    s.e.ppu.vram.copy_within(0x1800..0x1C00, 0x1C00);
    s.write(0, 12, WX, 86);
    s.write(0, 16, WY, 7);
    s.write(0, 20, SCX, 2);
    s.write(5, 300, LCDC, 0xF1);
    s.write(9, 300, LCDC, 0xD1);
    s.write(10, 180, LCDC, 0xF1);
    let line = |x: usize| (if x < 79 { (x + 2) / 8 % 4 } else { (x - 79) / 8 % 4 }) as u8;
    check(&s.row(10), |x| line(x.min(158)));
    check(&s.row(11), line);
}

#[test]
fn a_window_at_zero_is_cut_by_the_fine_scroll() {
    // 背景整片是 0，視窗是直條紋
    let screen = |lcdc: u8, fine: u8| {
        let mut s = striped(lcdc);
        s.e.ppu.vram.copy_within(0x1800..0x1C00, 0x1C00);
        s.e.ppu.vram[0x1800..0x1C00].fill(0);
        s.write(0, 12, WX, 0);
        s.write(0, 16, WY, 10);
        // 背景整片一樣，高 5 位元沒有差；規則只看低 3 位元
        s.write(0, 20, SCX, fine | 0xA8);
        s
    };
    // WX=0 的視窗有 7 點在畫面左邊外面；SCX 的低 3 位元不是 0 的時候，第一塊整個不見，再多藏那麼多點
    //（7 是例外，和 6 一樣），畫圖的時間也比較長
    for (fine, hidden, end) in [(0, 7, 264), (1, 9, 268), (2, 10, 268), (3, 11, 268), (4, 12, 268), (5, 13, 272), (6, 14, 272), (7, 14, 272)] {
        let mut s = screen(0xF1, fine);
        check(&s.row(40), |x| ((x + hidden) / 8 % 4) as u8);
        assert_eq!((84..456).step_by(4).find(|dot| s.read(41, *dot, STAT) & 3 == 0), Some(end), "SCX={fine}");
    }
    // 畫到一半才打開：已經丟掉幾點，視窗就少藏幾點。SCX 的低 3 位元是 7 的時候，第 95 T 打開會再少藏 1 點
    for (fine, hidden) in [(6, 8), (7, 8)] {
        let mut s = screen(0xF1, fine);
        s.write(39, 300, LCDC, 0xD1);
        s.write(40, 96, LCDC, 0xF1);
        check(&s.row(40), |x| ((x + hidden) / 8 % 4) as u8);
    }
}

#[test]
fn a_window_at_166_wraps_to_the_next_line() {
    // 視窗在畫面右邊外面才碰到，結果下一條線從最左邊開始就是視窗
    let lines = window_lines(&[(0, 12, WX, 166), (0, 16, WY, 20)], 80);
    assert_eq!(lines, expect_lines(&[(21..144, 1)]));
    // 每條線都關掉再打開：行數一次跳兩行
    let mut toggles = vec![(0, 12, WX, 166), (0, 16, WY, 20)];
    for line in 21..144 {
        toggles.push((line, 44, LCDC, 0xD1));
        toggles.push((line, 80, LCDC, 0xF1));
    }
    let lines = window_lines(&toggles, 80);
    assert_eq!(lines[21..29], [2, 0, 2, 0, 2, 0, 2, 0]);
}

#[test]
fn a_window_switched_off_pushes_the_rest_of_the_line_to_the_right() {
    // 黑白機：這一格出現過視窗、後來關掉，WX 剛好在換塊的位置就多一個 0 號的點，後面都往右擠一點。
    // 《熱鬥格鬥拳王 '96》對打的場地就是這樣，最左邊會多一條直線。
    for dots in [false, true] {
        let row = |wx: u8, scx: u8, wy: u8| {
            let mut s = striped(0xF1);
            s.e.ppu.always_dots = dots;
            s.write(0, 12, WX, wx);
            s.write(0, 16, WY, wy);
            s.write(0, 20, SCX, scx);
            s.write(30, 300, LCDC, 0xD1);
            s.row(40)
        };
        let stripe = |x: usize| (x / 8 % 4) as u8;
        check(&row(7, 0, 10), |x| if x == 0 { 0 } else { stripe(x - 1) });
        check(&row(87, 0, 10), |x| if x < 80 { stripe(x) } else if x == 80 { 0 } else { stripe(x - 1) });
        check(&row(84, 3, 10), |x| if x < 77 { stripe(x + 3) } else if x == 77 { 0 } else { stripe(x + 2) });
        check(&row(166, 9, 10), |x| if x < 159 { stripe(x + 9) } else { 0 });
        check(&row(88, 0, 10), |x| stripe(x));
        check(&row(87, 0, 35), |x| stripe(x));
    }
}

// ===== 兩種畫法一致 =====

/// 照亂數不停改暫存器、VRAM、OAM，連線的中間也改；回傳每一格的畫面和一路上讀到的值
fn raster(seed: u32, frames: u64, dots: bool, eager: bool) -> (Vec<[[u8; 40]; 144]>, Vec<u8>) {
    let mut random = Random(seed);
    let mut scene = Scene::random(&mut random);
    // WX 大多落在會出事的地方
    scene.window[1] = random.pick(&[0, 1, 6, 7, 8, 80, 165, 166, 167]);
    let mut s = scene.screen(dots);
    let busy = random.pick(&[1, 5, 30]);
    let (mut pictures, mut seen) = (Vec::new(), Vec::new());
    for line in 1..frames * 154 {
        for dot in (0..456).step_by(4) {
            if s.e.now > s.start + line * 456 + dot {
                continue;
            }
            if eager {
                // 補到上一個 M-cycle（真的在跑的時候，補完之後至少隔一個 M-cycle 才會有寫入）
                let e = s.at(line, dot);
                e.sync(e.now - 4);
                e.ppu.scan(e.now - 4);
            }
            if !random.chance(busy) {
                continue;
            }
            let v = random.byte();
            let e = s.at(line, dot);
            match random.below(16) {
                0 => e.write(SCX, v),
                1 => e.write(SCY, v),
                2 => e.write(BGP, v),
                3 => e.write(OBP0 + random.below(2) as u16, v),
                4 | 5 => {
                    let bit = 1 << random.below(7);
                    let v = e.ppu.lcdc ^ bit;
                    e.write(LCDC, v);
                }
                6 => {
                    let v = random.pick(&[0, 1, 5, 7, 12, 90, 160, 165, 166, 167, v]);
                    e.write(WX, v);
                }
                7 => {
                    let v = random.pick(&[0, 30, line as u8 % 154, v]);
                    e.write(WY, v);
                }
                8 => e.write(STAT, v),
                9 => e.write(LYC, v % 154),
                10 => e.write(0x8000 | random.next() as u16 & 0x1FFF, v),
                11 => e.write(0xFE00 | random.below(160) as u16, v),
                12 if random.chance(10) => e.write(DMA, random.pick(&[0x80, 0xC0, 0xC0]) | v & 0x1F),
                13 if random.chance(1) => {
                    e.write(LCDC, 0);
                    e.now += random.below(2000) as u64 * 4;
                    e.write(LCDC, scene.lcdc);
                }
                14 => seen.push(e.read(0x8000 | random.next() as u16 & 0x1FFF)),
                15 => seen.push(e.read(0xFE00 | random.below(256) as u16)),
                _ => {
                    seen.push(e.read(STAT));
                    seen.push(e.read(LY));
                    seen.push(e.read(IF));
                }
            }
        }
        if line % 154 == 150 {
            let e = &mut s.e;
            e.now = e.now.max(s.start + line * 456 + 456);
            e.sync(e.now);
            // 整條一次畫的時候，畫到一半的線還看不到，等它畫完再比
            while matches!(e.ppu.step, Step::Planned | Step::Dots) {
                e.now += 4;
                e.sync(e.now);
            }
            pictures.push(*e.ppu.rows);
            e.now += 4;
        }
    }
    // 停在同一個時間，還沒搬完的 DMA 也補到這裡，再比 OAM
    let e = &mut s.e;
    e.now = e.now.max(s.start + frames * 154 * 456 + 4000);
    e.sync(e.now);
    e.ppu.run_dma(e.now);
    seen.extend_from_slice(&e.ppu.oam);
    (pictures, seen)
}

#[test]
fn whole_line_drawing_equals_dot_by_dot_drawing() {
    for seed in 0..300 {
        let (picture, seen) = raster(seed, 4, false, false);
        let (picture2, seen2) = raster(seed, 4, true, false);
        assert!(seen == seen2, "第 {seed} 組：讀到的值不同");
        assert!(picture == picture2, "第 {seed} 組：畫面不同");
    }
}

#[test]
fn changes_in_the_middle_of_a_line_draw_what_passed_the_hardware_tests() {
    // 線中間改暫存器的規則很多，上面只直接測了常見的；每一條都是照公開硬體測試的照片訂的，但那些測試不能放進專案。
    // 所以這裡記下「全部通過的那一版」畫出來的結果，壓成一個數字。改了畫法它就會變：
    // 先重跑 game-boy-test-roms 的 mealybug、gambatte、age，確定沒有退步，再更新。
    let mut hash = 0xCBF2_9CE4_8422_2325u64;
    for seed in 2000..2100 {
        let (pictures, seen) = raster(seed, 3, true, false);
        for byte in pictures.iter().flatten().flatten().chain(&seen) {
            hash = (hash ^ *byte as u64).wrapping_mul(0x100_0000_01B3);
        }
    }
    assert_eq!(hash, 0xB2C3_C1FD_1D79_44E7, "現在是 {hash:#X}");
}

#[test]
fn catching_up_late_equals_keeping_up() {
    for seed in 1000..1100 {
        let ((picture, seen), (picture2, seen2)) = (raster(seed, 3, false, false), raster(seed, 3, false, true));
        let at = seen.iter().zip(&seen2).position(|(a, b)| a != b);
        assert!(seen == seen2, "第 {seed} 組：第 {at:?} 個讀到的值不同（共 {}）", seen.len());
        assert!(picture == picture2, "第 {seed} 組：畫面不同");
    }
}

#[test]
fn both_ways_leave_the_same_value_on_the_object_bus() {
    // 找物件時 OAM 被 DMA 占住，看到的是前一條線最後抓的圖塊編號（當成 Y）和屬性（當成 X）
    let row = |dots: bool, tile: u8| {
        let mut e = machine(&[]);
        e.ppu.vram[..0x1800].fill(0xFF);
        e.ppu.vram[0x1000..0x1010].fill(0);
        e.ppu.obp = [0xFF; 2];
        e.ppu.oam.fill(0);
        e.ppu.oam[..4].copy_from_slice(&[66, 30, tile, 100]);
        e.ppu.oam[39 * 4 + 1] = 50;
        e.ppu.always_dots = dots;
        let mut s = Screen::from(e, 0x83);
        s.write(50, 300, DMA, 0xC1);
        s.row(51)
    };
    for dots in [false, true] {
        // 第 51 條線：51 + 16 - 64 = 3，在 8 行以內就算找到
        check(&row(dots, 64), |x| if (92..100).contains(&x) { 3 } else { 0 });
        check(&row(dots, 90), |_| 0);
    }
}

// ===== OAM 損壞 =====

#[test]
fn counting_through_oam_during_the_object_scan_corrupts_it() {
    // 第 n 列（8 個位元組）正在被看的時候，inc de 指到 $FE00：
    // 第一個字變成 ((a ^ c) & (b ^ c)) ^ c，後三個字從上一列抄過來
    let blank = machine(&[(0x150, &[0x13])]);
    let before: Vec<u8> = (0..160u32).map(|i| (i * 73 + 41) as u8).collect();
    let word = |m: &[u8], i: usize| u16::from_le_bytes([m[i], m[i + 1]]);
    for row in 1..20u64 {
        let mut s = Screen::from(blank.clone(), 0x91);
        s.e.ppu.oam.copy_from_slice(&before);
        // inc 的第 2 個 M-cycle 落在這一列
        let e = s.at(5, row * 4);
        (e.pc, e.alarm) = (0x150, u64::MAX);
        e.set_pair(1, 0xFE00);
        e.run::<true>();
        let mut want = before.clone();
        let at = row as usize * 8;
        let (a, b, c) = (word(&before, at), word(&before, at - 8), word(&before, at - 4));
        want[at..at + 2].copy_from_slice(&((a ^ c) & (b ^ c) ^ c).to_le_bytes());
        want.copy_within(at - 6..at, at + 2);
        assert!(s.e.ppu.oam[..] == want[..], "第 {row} 列\n{:?}\n{want:?}", s.e.ppu.oam);
        // 指到別的地方就沒事；不在找物件的時候也沒事
        for (line, dot, de) in [(5, row * 4, 0xC000), (5, 200, 0xFE00), (150, row * 4, 0xFE00)] {
            let mut s = Screen::from(blank.clone(), 0x91);
            s.e.ppu.oam.copy_from_slice(&before);
            let e = s.at(line, dot);
            (e.pc, e.alarm) = (0x150, u64::MAX);
            e.set_pair(1, de);
            e.run::<true>();
            e.ppu.scan(e.now);
            assert!(e.ppu.oam[..] == before[..], "{line} {dot} {de:04X}");
        }
    }
}

#[test]
fn reading_oam_during_the_object_scan_corrupts_it_too() {
    let blank = machine(&[(0x150, &[0x1A])]);
    let before: Vec<u8> = (0..160u32).map(|i| (i * 73 + 41) as u8).collect();
    let word = |i: usize| u16::from_le_bytes([before[i], before[i + 1]]);
    let mut hash = 0xCBF2_9CE4_8422_2325u64;
    for row in 0..=20 {
        for low in 0..8 {
            let mut s = Screen::from(blank.clone(), 0x91);
            s.e.ppu.oam.copy_from_slice(&before);
            // ld a,(de)：第 2 個 M-cycle 讀 OAM
            let e = s.at(5, row as u64 * 4);
            (e.pc, e.alarm) = (0x150, u64::MAX);
            e.set_pair(1, 0xFE40 | low);
            e.run::<true>();
            let after = e.ppu.oam;
            if row % 2 == 1 {
                // 單數列照文件：第一個字變成 b | (a & c)，後三個字從上一列抄過來；上一列的第一個字也一起變
                let at = row * 8;
                let v = word(at - 8) | word(at) & word(at - 4);
                let mut want = before.clone();
                want[at - 8..at - 6].copy_from_slice(&v.to_le_bytes());
                want.copy_within(at - 8..at, at);
                assert!(after[..] == want[..], "第 {row} 列\n{after:?}\n{want:?}");
            }
            for v in after {
                hash = (hash ^ v as u64).wrapping_mul(0x100_0000_01B3);
            }
        }
    }
    // 其他列的規則每隔幾列就不同，只記結果：改了就先重跑 blargg 的 oam_bug，確定沒有退步再更新
    assert_eq!(hash, 0x09B5_9009_5BCE_71D5, "現在是 {hash:#X}");
}
