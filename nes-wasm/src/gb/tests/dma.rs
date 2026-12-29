// OAM DMA：要搬多久、搬的時候 CPU 和畫面看到什麼

use super::*;

const OAM: u16 = 0xFE00;

/// WRAM、ROM、VRAM 每一格都不一樣，而且分得出是哪一塊
fn value(a: u16) -> u8 {
    (a as u8).wrapping_mul(7) ^ (a >> 8) as u8
}

fn filled() -> Screen {
    let mut rom = rom(&[]);
    for a in 0x1000..0x8000 {
        rom[a] = value(a as u16);
    }
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&rom));
    for a in 0..0x2000 {
        e.wram[a] = value(0xC000 + a as u16);
        e.ppu.vram[a] = value(0x8000 + a as u16);
    }
    // 沒有物件會出現在畫面上
    e.ppu.oam.fill(0xEE);
    Screen::from(e, 0x91)
}

/// 從第 145 條線（VBlank）開始搬，第 n 個 M-cycle 讀 a
fn during(source: u8, n: u64, a: u16) -> u8 {
    let mut s = filled();
    s.write(145, 0, DMA, source);
    s.read(145, 4 * n, a)
}

#[test]
fn it_takes_160_machine_cycles_after_one_idle_one() {
    for n in 1..=170 {
        let want = match n {
            // 剛寫完的那個 M-cycle 還讀得到舊的
            1 => 0xEE,
            2..=161 => 0xFF,
            _ => value(0xC105),
        };
        assert_eq!(during(0xC1, n, OAM + 5), want, "第 {n} 個 M-cycle");
    }
    let mut s = filled();
    s.write(145, 0, DMA, 0xC1);
    s.at(147, 0);
    for i in 0..160 {
        assert_eq!(s.e.read(OAM + i), value(0xC100 + i));
    }
    assert_eq!(s.e.read(DMA), 0xC1, "暫存器讀到最後寫的值");
}

#[test]
fn the_cpu_sees_the_byte_on_the_shared_bus() {
    // ROM、卡帶 RAM、WRAM 是同一條匯流排：讀哪裡都是正在搬的那個位元組
    for (source, from) in [(0xC1, 0xC100), (0x23, 0x2300)] {
        for n in [2, 3, 50, 161] {
            for a in [0x0000, 0x7FFF, 0xA000, 0xC000, 0xDFFF, 0xE123] {
                assert_eq!(during(source, n, a), value(from + n as u16 - 2), "{source:02X} {n} {a:04X}");
            }
        }
        assert_eq!(during(source, 1, 0xC123), value(0xC123));
        assert_eq!(during(source, 162, 0xC123), value(0xC123));
        // VRAM 是另一條
        assert_eq!(during(source, 50, 0x8123), value(0x8123));
    }
    // 從 VRAM 搬就反過來
    assert_eq!(during(0x81, 50, 0x8777), value(0x8100 + 48));
    assert_eq!(during(0x81, 50, 0xC777), value(0xC777));
    assert_eq!(during(0x81, 50, 0x4777), value(0x4777));
}

#[test]
fn high_memory_works_normally_during_a_transfer() {
    let mut s = filled();
    s.write(145, 0, DMA, 0xC1);
    s.write(145, 40, 0xFF85, 0x5A);
    assert_eq!(s.read(145, 44, 0xFF85), 0x5A);
    assert_eq!(s.read(145, 48, LY), 145);
}

#[test]
fn writes_on_the_shared_bus_do_not_arrive() {
    let after = |source: u8, a: u16, v: u8| {
        let mut s = filled();
        s.write(145, 0, DMA, source);
        // 第 52 個 M-cycle 正在搬第 50 個位元組
        s.write(145, 4 * 52, a, v);
        s.at(147, 0);
        (s.e.read(a), s.e.read(OAM + 50))
    };
    // 搬的是 $9F：和 $35 一起推，兩邊都是 1 的位元才是 1
    assert_eq!(value(0xC100 + 50), 0x9F);
    assert_eq!(after(0xC1, 0xC234, 0x35), (value(0xC234), 0x15), "WRAM 和 CPU 一起推資料線");
    assert_eq!(after(0x23, 0xC234, 0x35), (value(0xC234), 0x35));
    assert_eq!(after(0xC1, 0x8234, 0x35), (0x35, value(0xC100 + 50)), "另一條匯流排不受影響");
}

#[test]
fn sources_above_e000_read_the_working_ram() {
    for source in [0xE1, 0xFE, 0xFF] {
        let mut s = filled();
        s.write(145, 0, DMA, source);
        s.at(147, 0);
        let from = ((source as u16) << 8) - 0x2000;
        assert_eq!([0, 80, 159].map(|i| s.e.read(OAM + i)), [0, 80, 159].map(|i| value(from + i)));
    }
}

#[test]
fn starting_again_keeps_oam_busy() {
    // 第 100 個 M-cycle 重來：中間沒有空檔，總共再等 161 個
    let read = |n: u64, a: u16| {
        let mut s = filled();
        s.write(145, 0, DMA, 0xC1);
        s.write(145, 400, DMA, 0xD2);
        s.read(145, 400 + 4 * n, a)
    };
    assert_eq!([1, 2, 161].map(|n| read(n, OAM)), [0xFF; 3]);
    assert_eq!(read(162, OAM), value(0xD200));
    // 舊的還會照順序再走一步，但是已經用新的來源
    assert_eq!(read(1, 0x4000), value(0xD200 + 99));
    assert_eq!([2, 3].map(|n| read(n, 0x4000)), [value(0xD200), value(0xD201)]);
}

#[test]
fn sprites_vanish_on_lines_scanned_during_a_transfer() {
    let mut e = machine(&[]);
    // 一直都在左邊、從第 0 條線排到最下面的物件；圖全黑
    e.ppu.vram[16..32].fill(0xFF);
    for i in 0..40 {
        e.ppu.oam[i * 4..][..4].copy_from_slice(&[16 + i as u8 * 4, 8, 1, 0]);
    }
    e.ppu.obp = [0xFF; 2];
    let copy = e.ppu.oam;
    e.wram[0x100..0x1A0].copy_from_slice(&copy);
    let mut s = Screen::from(e, 0x93);
    // 第 20 條線畫完之後開始搬（648 T），第 21、22 條線找物件時 OAM 都被占住
    s.write(20, 400, DMA, 0xC1);
    s.read(30, 0, LY);
    let shown: Vec<bool> = (18..26).map(|line| shades(&s.e, line)[0] == 3).collect();
    assert_eq!(shown, [true, true, true, false, false, true, true, true]);
}

#[test]
fn the_transfer_stops_while_the_cpu_is_halted() {
    // 開始搬，馬上 halt，等 TIMA 溢位叫醒
    let start = |timer: u8| {
        let mut e = machine(&[(0x150, &[0xE0, 0x46, 0x76, 0x00, 0x00])]);
        e.wram.iter_mut().enumerate().for_each(|(i, v)| *v = value(0xC000 + i as u16));
        // 螢幕關著，免得找物件的電路擋住 OAM
        e.write(LCDC, 0);
        (e.regs[7], e.ime) = (0xC1, false);
        e.write(IE, 4);
        e.write(0xFF07, 5);
        e.write(0xFF05, timer);
        run_to(&mut e, 0x153);
        assert!(e.mode == Mode::Run, "被叫醒了");
        e
    };
    // 停住前走了 2 步，叫醒後把剩下的 159 步走完；停多久都一樣
    for timer in [0xF0, 0x80, 0x00] {
        let mut e = start(timer);
        let mut left = 0;
        while e.read(OAM + 159) == 0xFF {
            left += 1;
            assert!(left < 200);
        }
        assert_eq!(left, 159);
        assert_eq!([0, 159].map(|i| e.read(OAM + i)), [0, 159].map(|i| value(0xC100 + i)));
    }
}
