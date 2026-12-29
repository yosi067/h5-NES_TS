// 螢幕的時間表：LY、STAT、LYC、各種中斷、VRAM／OAM 什麼時候碰得到
//
// 這裡的第 N 條線第 0 T，是 CPU 讀 LY 還會讀到上一條的最後一個 M-cycle；第 4 T 開始讀到 N。

use super::super::ppu::FRAME;
use super::*;

const VBLANK: u8 = 1;
const STAT_IRQ: u8 = 2;

/// 一條線上每個 M-cycle 讀到的模式，寫成「模式 × 幾次」
fn modes(s: &mut Screen, line: u64) -> Vec<(u8, u32)> {
    let mut all: Vec<(u8, u32)> = Vec::new();
    for dot in (4..=456).step_by(4) {
        let mode = s.read(line, dot, STAT) & 3;
        match all.last_mut() {
            Some((m, n)) if *m == mode => *n += 1,
            _ => all.push((mode, 1)),
        }
    }
    all
}

#[test]
fn a_line_spends_80_172_and_204_dots_in_its_modes() {
    let mut s = Screen::new(0x91);
    for line in [1, 2, 77, 143] {
        assert_eq!(modes(&mut s, line), [(0, 1), (2, 20), (3, 43), (0, 50)], "第 {line} 條線");
    }
    // 第 144 條線的第一個 M-cycle 還是 0
    assert_eq!(modes(&mut s, 144), [(0, 1), (1, 113)]);
    assert_eq!(modes(&mut s, 150), [(1, 114)]);
    assert_eq!(modes(&mut s, 154), [(0, 1), (2, 20), (3, 43), (0, 50)], "下一格的第 0 條線");
}

#[test]
fn the_first_line_after_switching_on_is_different() {
    // 沒有找物件的階段，而且比較短；螢幕是在第 8 T 打開的
    let mut s = Screen::new(0x91);
    assert_eq!(s.read(0, 12, LY), 0);
    let mut first = Vec::new();
    for dot in (16..456).step_by(4) {
        first.push(s.read(0, dot, STAT) & 3);
    }
    let count = |m: u8| first.iter().filter(|&&v| v == m).count();
    assert_eq!((count(0), count(2), count(3)), (18 + 49, 0, 43));
    assert_eq!(first.iter().position(|&m| m == 3), Some(18));
    assert_eq!(s.read(1, 0, LY), 0);
    assert_eq!(s.read(1, 4, LY), 1);
}

#[test]
fn fine_scroll_and_the_window_make_drawing_longer() {
    let hblank = |scx: u8, wx: u8, lcdc: u8| {
        let mut s = Screen::new(lcdc);
        s.write(0, 12, SCX, scx);
        s.write(0, 16, WX, wx);
        s.write(0, 20, WY, 0);
        (200..456).step_by(4).find(|&dot| s.read(3, dot, STAT) & 3 == 0).unwrap()
    };
    let end = |length: u64| 88 + length / 4 * 4;
    for scx in 0..16 {
        assert_eq!(hblank(scx, 200, 0x91), end(172 + scx as u64 % 8), "SCX={scx}");
    }
    assert_eq!(hblank(0, 50, 0xB1), end(178), "視窗多 6 T");
    assert_eq!(hblank(3, 50, 0xB1), end(181));
}

/// 文件上的算法：每個物件 6 T，同一塊圖的第一個還要等背景抓完
fn drawing_time(scx: u8, xs: &[u8]) -> u64 {
    let mut xs = xs.to_vec();
    xs.sort();
    let mut tiles = Vec::new();
    let mut time = 172 + scx as u64 % 8;
    for x in xs.into_iter().filter(|&x| x < 168) {
        let at = if x == 0 { 0 } else { x as u64 + scx as u64 % 8 };
        time += 6;
        if !tiles.contains(&(at / 8)) {
            tiles.push(at / 8);
            time += 5u64.saturating_sub(at % 8);
        }
    }
    time
}

#[test]
fn sprites_make_drawing_longer_by_the_documented_amount() {
    let mut random = Random(3);
    for round in 0..400 {
        let scx = random.byte();
        let count = random.below(11) as usize;
        let wide = random.chance(50);
        let xs: Vec<u8> = (0..count).map(|_| if wide { random.byte() } else { 40 + random.below(20) as u8 }).collect();
        for dots in [false, true] {
            let mut s = Screen::new(0x93);
            s.e.ppu.always_dots = dots;
            s.e.ppu.oam.fill(0);
            s.write(0, 12, SCX, scx);
            for (i, &x) in xs.iter().enumerate() {
                s.e.ppu.oam[i * 4..i * 4 + 2].copy_from_slice(&[18, x]);
            }
            let want = 88 + drawing_time(scx, &xs) / 4 * 4;
            let got = (200..456).step_by(4).find(|&dot| s.read(2, dot, STAT) & 3 == 0);
            assert_eq!(got, Some(want), "第 {round} 組：SCX={scx} 物件 {xs:?}");
        }
    }
}

#[test]
fn ly_153_is_only_visible_for_one_machine_cycle() {
    let mut s = Screen::new(0x91);
    assert_eq!((s.read(153, 0, LY), s.read(153, 4, LY), s.read(153, 8, LY)), (152, 153, 0));
    assert_eq!((s.read(154, 0, LY), s.read(154, 4, LY), s.read(155, 4, LY)), (0, 0, 1));
}

/// 一格裡每次 STAT 中斷是在哪條線的第幾 T 之前發的（每個 M-cycle 看一次）
fn stat_interrupts(stat: u8, lyc: u8, frame: u64) -> Vec<(u64, u64)> {
    let mut s = Screen::new(0x91);
    s.write(0, 12, LYC, lyc);
    s.write(0, 16, STAT, stat);
    s.interrupts(frame * 154, 4);
    let mut found = Vec::new();
    for i in 2..=154 * 114 + 1 {
        if s.interrupts(frame * 154 + i / 114, i % 114 * 4) & STAT_IRQ != 0 {
            found.push((i / 114, i % 114 * 4));
        }
    }
    found
}

#[test]
fn every_stat_source_interrupts_at_its_own_time() {
    assert_eq!(stat_interrupts(0x40, 66, 1), [(66, 8)]);
    assert_eq!(stat_interrupts(0x40, 153, 1), [(153, 8)]);
    assert_eq!(stat_interrupts(0x40, 0, 1), [(153, 16)], "LY 從第 153 條線中間就是 0");
    assert_eq!(stat_interrupts(0x40, 200, 1), []);
    assert_eq!(stat_interrupts(0x10, 0, 1), [(144, 8)]);
    let hblank: Vec<_> = (0..144).map(|line| (line, 260)).collect();
    assert_eq!(stat_interrupts(0x08, 0, 1), hblank);
    // 第 2 模式的中斷比模式本身早一點，只有第 0 條線沒有；第 144 條線也有一次
    let oam: Vec<_> = [(0, 8)].into_iter().chain((1..=144).map(|line| (line, 4))).collect();
    assert_eq!(stat_interrupts(0x20, 0, 1), oam);
}

#[test]
fn overlapping_stat_sources_only_interrupt_once() {
    // HBlank 一直接到下一條線的第 2 模式：中間沒有放下來，就不會再發。第 0 條線前面是 VBlank，所以有。
    let both: Vec<_> = [(0, 8)].into_iter().chain((0..144).map(|line| (line, 260))).collect();
    assert_eq!(stat_interrupts(0x28, 0, 1), both);
    // LYC 剛好在第 2 模式開始的時候成立，也被蓋住
    assert_eq!(stat_interrupts(0x60, 66, 1).iter().filter(|(line, _)| *line == 66).count(), 1);
}

#[test]
fn vblank_interrupts_at_line_144() {
    let mut s = Screen::new(0x91);
    s.interrupts(1, 0);
    assert_eq!(s.interrupts(144, 4) & VBLANK, 0);
    assert_eq!(s.interrupts(144, 8) & VBLANK, VBLANK);
    assert_eq!(s.interrupts(298, 4) & VBLANK, 0);
    assert_eq!(s.interrupts(298, 8) & VBLANK, VBLANK);
}

#[test]
fn writing_stat_or_lyc_can_interrupt_by_itself() {
    // 黑白機的毛病：寫 STAT 的瞬間四種中斷都算打開。HBlank、VBlank、LYC 相等的時候就會發。
    for (line, dot, lyc, want) in [(10, 300, 0, STAT_IRQ), (10, 100, 0, 0), (10, 100, 10, STAT_IRQ), (150, 100, 0, STAT_IRQ)] {
        let mut s = Screen::new(0x91);
        s.write(0, 12, LYC, lyc);
        s.interrupts(line, dot - 4);
        s.write(line, dot, STAT, 0);
        assert_eq!(s.interrupts(line, dot + 4) & STAT_IRQ, want, "第 {line} 條線 {dot} T，LYC={lyc}");
    }
    // 開著 LYC 中斷，把 LYC 改成現在這條線：馬上發
    let mut s = Screen::new(0x91);
    s.write(0, 12, LYC, 99);
    s.write(0, 16, STAT, 0x40);
    s.interrupts(20, 96);
    s.write(20, 100, LYC, 20);
    assert_eq!(s.interrupts(20, 104), STAT_IRQ);
    assert_eq!(s.read(20, 108, STAT), 0xC7);
}

#[test]
fn clearing_if_at_the_same_moment_only_beats_the_hblank_interrupt() {
    // SCX=3：HBlank 中斷剛好在第 260 T。同一刻把 IF 清掉，中斷就不見了；最後一個點上有物件也一樣（X=168 已經在畫面外）
    for x in [168, 167] {
        for (dot, want) in [(256, STAT_IRQ), (260, 0), (264, 0)] {
            let mut s = Screen::new(0x93);
            s.e.ppu.oam.fill(0);
            s.e.ppu.oam[..2].copy_from_slice(&[21, x]);
            s.write(0, 12, SCX, 3);
            s.write(0, 16, STAT, 0x08);
            s.interrupts(5, 200);
            s.write(5, dot, IF, 0);
            assert_eq!(s.interrupts(5, 400), want, "物件 X={x}，在 {dot} T 清");
        }
    }
    // LYC 中斷在第 4 T：同一刻清，中斷還是會發
    for (dot, want) in [(4, STAT_IRQ), (8, 0)] {
        let mut s = Screen::new(0x91);
        s.write(0, 12, LYC, 5);
        s.write(0, 16, STAT, 0x40);
        s.interrupts(5, 0);
        s.write(5, dot, IF, 0);
        assert_eq!(s.interrupts(5, 400), want, "在 {dot} T 清");
    }
}

#[test]
fn a_new_lyc_takes_over_just_after_the_hblank_interrupt() {
    // LYC 相等，中斷線已經是高的，HBlank 在第 260 T 接手。早一步把 LYC 改掉，線會先掉下來，等於又發一次；同一刻改就接得上
    for x in [168, 167] {
        for (dot, want) in [(256, STAT_IRQ), (260, 0), (264, 0)] {
            let mut s = Screen::new(0x93);
            s.e.ppu.oam.fill(0);
            s.e.ppu.oam[..2].copy_from_slice(&[21, x]);
            s.write(0, 12, SCX, 3);
            s.write(0, 16, LYC, 5);
            s.write(0, 20, STAT, 0x48);
            s.interrupts(5, 200);
            s.write(5, dot, LYC, 99);
            assert_eq!(s.interrupts(5, 400), want, "物件 X={x}，在 {dot} T 改");
        }
    }
}

#[test]
fn a_sprite_on_the_last_pixel_does_not_delay_the_hblank_interrupt() {
    // 模式要等物件抓完才變 0，但中斷只看走到第幾個點
    let mut s = Screen::new(0x93);
    s.e.ppu.oam.fill(0);
    s.e.ppu.oam[..2].copy_from_slice(&[18, 167]);
    s.write(0, 12, STAT, 0x08);
    s.interrupts(2, 256);
    assert_eq!(s.interrupts(2, 260), STAT_IRQ);
    assert_eq!(s.read(2, 260, STAT) & 3, 3);
    assert_eq!(s.read(2, 268, STAT) & 3, 0);
    assert_eq!(s.interrupts(2, 400), 0, "只發一次");
}

#[test]
fn video_memory_is_locked_while_the_screen_uses_it() {
    // 每次都用新的機器，免得讀寫本身的副作用（OAM 損壞）留下來
    let vram = |dot: u64| {
        let mut s = Screen::new(0x91);
        s.e.ppu.vram[0] = 0x55;
        s.write(3, dot, 0x8000, 0xAA);
        let written = s.e.ppu.vram[0] == 0xAA;
        let mut s = Screen::new(0x91);
        s.e.ppu.vram[0] = 0x55;
        (s.read(3, dot, 0x8000) == 0x55, written)
    };
    let oam = |dot: u64| {
        let mut s = Screen::new(0x91);
        s.e.ppu.oam[0x9F] = 0x55;
        s.write(3, dot, 0xFE9F, 0xAA);
        let written = s.e.ppu.oam[0x9F] == 0xAA;
        let mut s = Screen::new(0x91);
        s.e.ppu.oam[0x9F] = 0x55;
        (s.read(3, dot, 0xFE9F) == 0x55, written)
    };
    let list = |f: &dyn Fn(u64) -> (bool, bool)| -> (Vec<u64>, Vec<u64>) {
        let all: Vec<_> = (0..456).step_by(4).map(|dot| (dot, f(dot))).collect();
        let closed = |pick: fn(&(bool, bool)) -> bool| all.iter().filter(|(_, r)| !pick(r)).map(|(d, _)| *d).collect::<Vec<_>>();
        (closed(|r| r.0), closed(|r| r.1))
    };
    let range = |from: u64, to: u64| (from..=to).step_by(4).collect::<Vec<_>>();
    // 讀在畫圖前一個 M-cycle 就鎖了；寫 OAM 在找物件和畫圖之間有一個空檔
    assert_eq!(list(&vram), (range(84, 256), range(88, 256)));
    assert_eq!(list(&oam), (range(4, 256), [range(8, 80), range(88, 256)].concat()));
}

#[test]
fn an_earlier_look_at_video_memory_does_not_unlock_it_later() {
    // 讀到 VRAM 之後會記下「多久以內不用再問」。不管是在哪一刻讀的，下一次畫圖的時候都要鎖著。
    let mut first = Screen::new(0x91);
    first.at(139, 300);
    for line in 140..157 {
        for dot in (0..456).step_by(4) {
            let mut s = Screen { e: first.e.clone(), start: first.start };
            s.read(line, dot, 0x8000);
            let next = line + (dot >= 200) as u64;
            let next = if (144..154).contains(&next) { 154 } else { next };
            assert_eq!(s.read(next, 200, 0x8000), 0xFF, "在第 {line} 條線的第 {dot} T 讀過");
        }
    }
}

#[test]
fn a_read_right_after_drawing_lands_in_the_area_of_the_last_tile() {
    // 圖塊放在 $8800–$97FF。剛畫完的那 1 T 去讀 $9777：最後抓的圖塊在 $9000 以上才讀得到，在下面就讀到 $8777
    let read = |dots: bool, (fine, x): (u8, u8), column: usize, dot: u64| {
        let mut e = machine(&[]);
        e.ppu.vram.fill(0);
        for (i, tile) in e.ppu.vram[0x1800..0x1C00].iter_mut().enumerate() {
            *tile = if i % 32 == column { 0x85 } else { 5 };
        }
        (e.ppu.vram[0x0777], e.ppu.vram[0x1777]) = (0x11, 0x22);
        e.ppu.oam.fill(0);
        e.ppu.oam[..2].copy_from_slice(&[21, x]);
        e.ppu.always_dots = dots;
        let mut s = Screen::from(e, 0x83);
        s.write(0, 12, SCX, fine);
        s.read(5, dot, 0x9777)
    };
    // 畫完的時候，畫面右邊外面的下一塊可能已經開始抓了
    for (line, end, last) in [((3, 168), 260, 21), ((7, 168), 264, 21), ((1, 100), 264, 20)] {
        for dots in [false, true] {
            for column in 0..32 {
                let want = if column == last { 0x11 } else { 0x22 };
                assert_eq!(read(dots, line, column, end), want, "SCX 和物件 {line:?}，逐點 {dots}，第 {column} 塊");
            }
            assert_eq!(read(dots, line, last, end - 4), 0xFF);
            assert_eq!(read(dots, line, last, end + 4), 0x22);
        }
    }
    // 視窗也一樣：前 8 行的圖塊在 $9000 以上，接下來 8 行在下面
    for (line, want) in [(20, 0x22), (27, 0x22), (28, 0x11), (35, 0x11), (36, 0x22)] {
        for dots in [false, true] {
            let mut e = machine(&[]);
            e.ppu.vram.fill(0);
            e.ppu.vram[0x1C00..0x1C20].fill(5);
            e.ppu.vram[0x1C20..0x1C40].fill(0x85);
            e.ppu.vram[0x1C40..0x1C60].fill(5);
            (e.ppu.vram[0x0777], e.ppu.vram[0x1777]) = (0x11, 0x22);
            e.ppu.always_dots = dots;
            e.write(WY, 20);
            let mut s = Screen::from(e, 0xE1);
            s.write(0, 12, WX, 50);
            s.write(0, 20, SCX, 1);
            assert_eq!(s.read(line, 264, 0x9777), want, "第 {line} 條線，逐點 {dots}");
        }
    }
}

#[test]
fn switching_the_screen_off_stops_everything_at_line_zero() {
    let mut s = Screen::new(0x91);
    s.e.ppu.vram[0] = 0x55;
    s.write(80, 100, LCDC, 0x11);
    for dot in [104, 300, 444] {
        assert_eq!((s.read(80, dot, LY), s.read(80, dot + 4, STAT) & 3, s.read(80, dot + 8, 0x8000)), (0, 0, 0x55));
    }
    s.interrupts(81, 0);
    assert_eq!(s.interrupts(400, 0), 0, "關著就沒有 VBlank");
}

#[test]
fn switching_the_screen_off_drops_every_source_but_the_last_lyc_result() {
    // HBlank、VBlank 的來源馬上放掉，所以再打開時 LY=0 和 LYC 相等，又是一次新的中斷
    for line in [80, 150] {
        let mut s = Screen::new(0x91);
        s.write(line, 300, STAT, 0x58);
        assert_eq!(s.interrupts(line, 304) & STAT_IRQ, STAT_IRQ);
        s.write(line, 308, LCDC, 0x11);
        s.write(line, 340, LCDC, 0x91);
        assert_eq!(s.interrupts(line, 344), STAT_IRQ, "第 {line} 條線");
    }
    // LYC 停在最後一次比較的結果：關著的時候寫 STAT 看的是它；打開時還是相等，就不是新的
    for (lyc, while_off, after_on) in [(80, STAT_IRQ, 0), (0, 0, STAT_IRQ)] {
        let mut s = Screen::new(0x91);
        s.write(0, 12, LYC, lyc);
        s.interrupts(80, 296);
        s.write(80, 300, LCDC, 0x11);
        s.write(80, 320, STAT, 0x58);
        assert_eq!(s.interrupts(80, 324), while_off, "LYC={lyc}，關著");
        s.write(80, 328, LYC, 0);
        s.write(80, 340, LCDC, 0x91);
        assert_eq!(s.interrupts(80, 344), after_on, "LYC={lyc}，打開");
    }
}

#[test]
fn frames_have_the_right_length_and_the_first_one_is_blank() {
    // 整張塗黑（調色盤 $FF）；關一次螢幕再打開，第一格還是空白
    let mut e = machine(&[(0x150, &[0x18, 0xFE])]);
    let (white, black) = ([0xE0, 0xF8, 0xD0, 255], [0x08, 0x18, 0x20, 255]);
    e.write(BGP, 0xFF);
    e.frame();
    let picture = |e: &GbEmulator, color: [u8; 4]| unsafe { std::slice::from_raw_parts(e.get_frame_buffer_ptr(), e.get_frame_buffer_len()) }.chunks(4).all(|px| px == color);
    for _ in 0..3 {
        let before = e.frame_end;
        e.frame();
        assert_eq!(e.frame_end - before, FRAME);
        assert!(picture(&e, black));
    }
    e.write(LCDC, 0x11);
    for _ in 0..3 {
        let before = e.frame_end;
        e.frame();
        assert_eq!(e.frame_end - before, FRAME, "螢幕關著也要照樣一格一格走");
        assert!(picture(&e, white));
    }
    e.write(LCDC, 0x91);
    e.frame();
    assert!(picture(&e, white), "剛打開的第一格液晶還沒反應");
    e.frame();
    assert!(picture(&e, black));
}

#[test]
fn the_predicted_time_of_the_next_interrupt_is_never_late() {
    // CPU 只在「最早可能有事」的時間才檢查；這個時間可以早，不能晚
    let mut random = Random(11);
    for round in 0..150 {
        let mut s = Screen::new(0xB3);
        for v in &mut s.e.ppu.oam {
            *v = random.byte();
        }
        for (a, v) in [(SCX, random.byte()), (WX, random.byte()), (WY, random.below(100) as u8), (LYC, random.pick(&[0, 1, 77, 143, 144, 153]))] {
            s.e.write(a, v);
        }
        for (a, v) in [(0xFF05, random.byte()), (0xFF06, random.byte()), (0xFF07, random.byte()), (0xFF02, 0x81)] {
            s.e.write(a, v);
        }
        // 常常只開一種，免得別的中斷先來，蓋掉算錯的那一種
        let stat = random.byte();
        s.e.write(STAT, random.pick(&[0x08, 0x10, 0x20, 0x40, stat]));
        let any = random.byte() & 0x1F;
        let wanted = random.pick(&[2, 2, 2, 4, 8, any]);
        s.e.sync(s.e.now);
        s.e.iflag = 0;
        let mut alarm = s.e.next_event(wanted);
        for _ in 0..20_000 {
            s.e.now += 4;
            s.e.sync(s.e.now);
            if s.e.iflag & wanted != 0 {
                assert!(s.e.now > alarm, "第 {round} 組：{} T 有事，卻以為最早是 {}", s.e.now - s.start, alarm - s.start);
            }
            if s.e.iflag != 0 || random.chance(1) {
                s.e.iflag = 0;
                alarm = s.e.next_event(wanted);
            }
        }
    }
}
