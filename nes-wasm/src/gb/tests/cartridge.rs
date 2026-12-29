// 卡帶：每種換頁晶片的遮罩和模式、卡帶 RAM、MBC3 的時鐘

use super::*;
use crate::gb::cartridge::{Cartridge, SECOND};

/// 每一頁（16 KB）的開頭寫著自己的頁碼
fn image(kind: u8, banks: usize, ram: u8) -> Vec<u8> {
    let mut rom = vec![0; banks * 0x4000];
    for (i, bank) in rom.chunks_exact_mut(0x4000).enumerate() {
        bank[..2].copy_from_slice(&(i as u16).to_le_bytes());
    }
    for (i, b) in rom[0x104..0x134].iter_mut().enumerate() {
        *b = i as u8 + 1;
    }
    (rom[0x147], rom[0x149]) = (kind, ram);
    rom
}

/// RAM 的每一頁（8 KB）開頭也寫著頁碼
fn insert(rom: &[u8]) -> Cartridge {
    let mut c = Cartridge::new();
    assert!(c.load(rom));
    for (i, page) in c.ram.chunks_mut(0x2000).enumerate() {
        page[0] = i as u8;
    }
    c
}

fn cart(kind: u8, banks: usize, ram: u8) -> Cartridge {
    insert(&image(kind, banks, ram))
}

/// $0000 和 $4000 現在看到第幾頁
fn banks(c: &Cartridge) -> (u16, u16) {
    let at = |a| u16::from_le_bytes([c.rom(a), c.rom(a + 1)]);
    (at(0), at(0x4000))
}

fn write(c: &mut Cartridge, writes: &[(u16, u8)]) {
    for &(a, v) in writes {
        c.write_rom(a, v, 0);
    }
}

#[test]
fn accepts_implemented_mbc_types() {
    for kind in [0x00, 0x01, 0x03, 0x05, 0x06, 0x0F, 0x13, 0x19, 0x1E, 0xFF] {
        assert!(Cartridge::new().load(&image(kind, 2, 0)), "{kind:02X}");
    }
}

#[test]
fn rejects_unimplemented_mbc_types() {
    // MBC6、MBC7、照相機、TAMA5、HuC3：接不起來就不要開始
    let accepted: Vec<u8> = (0..=255).filter(|&kind| Cartridge::new().load(&image(kind, 2, 0))).collect();
    let known = [0, 1, 2, 3, 5, 6, 8, 9, 0x0B, 0x0C, 0x0D, 0x0F, 0x10, 0x11, 0x12, 0x13, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0xFF];
    assert_eq!(accepted, known);
    assert!(!Cartridge::new().load(&[0; 0x14F]), "連標頭都不夠長");
}

#[test]
fn only_cartridges_with_a_battery_keep_their_ram() {
    let with: Vec<u8> = (0..=255).filter(|&kind| {
        let mut c = Cartridge::new();
        c.load(&image(kind, 2, 2)) && c.has_battery
    }).collect();
    assert_eq!(with, [0x03, 0x06, 0x09, 0x0D, 0x0F, 0x10, 0x13, 0x1B, 0x1E, 0xFF]);
}

#[test]
fn ram_has_the_size_written_in_the_header() {
    for (code, size) in [(0, 0), (1, 0x800), (2, 0x2000), (3, 0x8000), (4, 0x20000), (5, 0x10000)] {
        let mut c = Cartridge::new();
        assert!(c.load(&image(0x1B, 2, code)));
        assert!(c.ram.len() == size && c.ram.iter().all(|v| *v == 0), "{code}");
    }
    // 2 KB 的 RAM 在 8 KB 的視窗裡出現 4 次
    let mut c = cart(0x03, 2, 1);
    c.write_rom(0, 0x0A, 0);
    c.write_ram(0xA123, 0x55, 0);
    assert_eq!([0xA123, 0xA923, 0xB123, 0xB923].map(|a| c.read_ram(a)), [Some(0x55); 4]);
}

#[test]
fn a_big_rom_without_a_mapper_is_treated_as_mbc3() {
    // 有些中文化的檔案標頭寫錯；改寫前就是這樣處理，不能變成開不起來
    let mut c = cart(0x00, 64, 0);
    assert_eq!(banks(&c), (0, 1));
    c.write_rom(0x2000, 40, 0);
    assert_eq!(banks(&c), (0, 40));
}

/// 看得到的頁：$0000、$4000、RAM（None = 沒打開）
type Pages = (u16, u16, Option<u8>);

/// 照 Pan Docs 寫的換頁規則，只看每個暫存器最後被寫了什麼
fn documented(kind: u8, size: usize, writes: &[(u16, u8)]) -> Pages {
    let last = |here: &dyn Fn(u16) -> bool, start: u8| writes.iter().rev().find(|w| here(w.0)).map_or(start, |w| w.1);
    let area = |n: u16| last(&|a| a >> 13 == n, (n == 1) as u8);
    let on = |v: u8| v & 15 == 10;
    match kind {
        // $01 是多合一卡：頁碼只有 4 位元，也沒有 RAM
        0x01 | 0x03 => {
            let (low, high, mode) = ((area(1) & 31).max(1), area(2) & 3, area(3) & 1);
            let (low, shift) = if kind == 1 { (low & 15, 4) } else { (low, 5) };
            ((mode * high << shift) as u16, (high << shift | low) as u16, (kind == 3 && on(area(0))).then_some(mode * high))
        }
        0x06 => {
            let which = |bit: u16, start: u8| last(&|a| a < 0x4000 && a & 0x100 == bit, start);
            (0, (which(0x100, 1) & 15).max(1) as u16, on(which(0, 0)).then_some(0xF0))
        }
        0x13 => {
            let (rom, ram) = if size == 256 { (255, 7) } else { (127, 3) };
            (0, (area(1) & rom).max(1) as u16, on(area(0)).then_some(area(2) & ram))
        }
        0x1B => {
            let (low, high) = (last(&|a| a >> 12 == 2, 1), last(&|a| a >> 12 == 3, 0) & 1);
            (0, u16::from_le_bytes([low, high]), (area(0) == 10).then_some(area(2) & 15))
        }
        // HuC1 的 RAM 一直開著，除非換成紅外線
        _ => (0, (area(1) & 63) as u16, Some(if area(0) & 15 == 14 { 0xC0 } else { area(2) & 3 })),
    }
}

#[test]
fn every_mapper_follows_its_documented_registers() {
    let mut random = Random(11);
    for (kind, size, ram) in [(0x01, 64, 0), (0x03, 128, 3), (0x06, 16, 0), (0x13, 128, 3), (0x13, 256, 5), (0x1B, 512, 4), (0xFF, 64, 3)] {
        let mut rom = image(kind, size, ram);
        if kind == 1 {
            rom.copy_within(0x104..0x134, 0x40104);
        }
        let seen = |c: &Cartridge| -> Pages { (banks(c).0, banks(c).1, c.read_ram(0xA000)) };
        for _ in 0..200 {
            let (mut c, mut writes) = (insert(&rom), Vec::new());
            for _ in 0..12 {
                let v = random.byte();
                writes.push((random.below(0x8000) as u16, random.pick(&[v, v & 0x0F, v & 0xF0 | 0x0A, 0x0A])));
                write(&mut c, &writes[writes.len() - 1..]);
                assert_eq!(seen(&c), documented(kind, size, &writes), "{kind:02X} {writes:X?}");
            }
            c.reset(0);
            assert_eq!(seen(&c), documented(kind, size, &[]), "{kind:02X} 重開機");
        }
    }
}

#[test]
fn mmm01_follows_its_documented_registers() {
    // 四個暫存器各 7 位元。遮罩和「鎖住」只決定哪些位元還寫得進去。
    let mut random = Random(12);
    let mut locked_runs = 0;
    for _ in 0..800 {
        let mut c = collection(512);
        let mut r = [0u8, 1, 0, 0];
        for _ in 0..14 {
            let area = random.below(4) as usize;
            let v = random.byte() & if area == 0 && random.chance(70) { 0x3F } else { 0x7F };
            let locked = r[0] & 0x40 != 0;
            let open = match area {
                0 => if locked { 0x0F } else { 0x7F },
                1 => (if locked { 0x1F } else { 0x7F }) & !(r[3] >> 1 & 0x1E),
                2 => (if locked { 0x03 } else { 0x7F }) & !(r[0] >> 4 & 3),
                _ => (if locked { 0 } else { 0x7E }) | (r[2] & 0x40 == 0) as u8,
            };
            r[area] = r[area] & !open | v & open;
            write(&mut c, &[((area as u16) << 13 | random.below(0x2000) as u16, v)]);

            let (mask, low, mid, top) = (r[3] >> 1 & 0x1E, r[1] & 0x1F, r[1] >> 5 & 3, (r[2] >> 4 & 3) as u16);
            // 模式 0：RAM 頁碼只剩遮罩鎖住的位元
            let page = r[2] & 3;
            let first = if r[3] & 1 != 0 { page } else { page & r[0] >> 4 };
            // multiplex：ROM 的中間兩位和 RAM 頁碼對調
            let (a, b, ram) = if r[3] & 0x40 != 0 { (first, page, mid) } else { (mid, mid, first) };
            let second = if low & !mask == 0 { low + 1 } else { low };
            let want = if r[0] & 0x40 == 0 {
                (510, 511, 0)
            } else {
                locked_runs += 1;
                (top << 7 | (a as u16) << 5 | (low & mask) as u16, top << 7 | (b as u16) << 5 | second as u16, ram | r[2] & 0x0C)
            };
            let on = r[0] & 15 == 10;
            assert_eq!((banks(&c).0, banks(&c).1, c.read_ram(0xA000)), (want.0, want.1, on.then_some(want.2)), "{r:02X?}");
        }
    }
    assert!(locked_runs > 2000);
}

#[test]
fn every_byte_of_a_page_is_visible() {
    let mut random = Random(13);
    let mut rom: Vec<u8> = (0..0x8000).map(|_| random.byte()).collect();
    (rom[0x147], rom[0x149]) = (0x03, 3);
    let mut c = insert(&rom);
    assert!((0..0x8000).all(|a| c.rom(a) == rom[a as usize]));
    write(&mut c, &[(0x0000, 0x0A), (0x6000, 1), (0x4000, 1)]);
    let data: Vec<u8> = (0..0x2000).map(|_| random.byte()).collect();
    for (a, &v) in (0xA000..).zip(&data) {
        c.write_ram(a, v, 0);
    }
    assert!((0xA000..).zip(&data).all(|(a, &v)| c.read_ram(a) == Some(v)));
    assert!(c.ram[0x2000..0x4000] == data);
    // 檔案大小不是 2 的次方：後面沒有東西，讀到 $FF
    let mut c = cart(0x01, 3, 0);
    write(&mut c, &[(0x2000, 3)]);
    assert_eq!(banks(&c), (0, 0xFFFF));
}

#[test]
fn only_the_right_cartridges_have_a_clock_or_a_motor() {
    let clocks: Vec<u8> = (0..=255).filter(|&kind| {
        let mut c = Cartridge::new();
        c.load(&image(kind, 2, 4)) && c.clock.is_some()
    }).collect();
    assert_eq!(clocks, [0x0F, 0x10]);
    // MBC5 的卡：馬達接在第 3 位元，所以那一位元不會換頁
    let pages = [0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E].map(|kind| {
        let mut c = cart(kind, 2, 4);
        write(&mut c, &[(0x0000, 0x0A), (0x4000, 0x0B)]);
        c.read_ram(0xA000)
    });
    assert_eq!(pages, [Some(11), Some(11), Some(11), Some(3), Some(3), Some(3)]);
}

#[test]
fn mbc1_combines_two_registers() {
    let mut c = cart(0x03, 128, 3);
    assert_eq!(banks(&c), (0, 1));
    // 低 5 位元寫 0 會變成 1，所以 $20、$40、$60 頁選不到
    for (low, high, bank) in [(0x00, 0, 0x01), (0x1F, 0, 0x1F), (0xE2, 0, 0x02), (0x00, 1, 0x21), (0x05, 2, 0x45), (0x00, 3, 0x61)] {
        write(&mut c, &[(0x3FFF, low), (0x5FFF, high)]);
        assert_eq!(banks(&c), (0, bank), "{low:02X} {high}");
    }
    // 模式 1：$0000 那邊和 RAM 也跟著換
    write(&mut c, &[(0, 0x0A), (0x2000, 5), (0x4000, 2)]);
    assert_eq!(c.read_ram(0xA000), Some(0));
    write(&mut c, &[(0x7FFF, 1)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0x40, 0x45), Some(2)));
    // 比較小的 ROM：先看 5 個位元是不是 0，再遮掉多的，所以 $10 看到第 0 頁
    let mut c = cart(0x01, 16, 0);
    write(&mut c, &[(0x2000, 0x10)]);
    assert_eq!(banks(&c), (0, 0));
}

#[test]
fn mbc1_ram_answers_only_when_enabled() {
    let mut c = cart(0x03, 4, 2);
    for (v, on) in [(0x00, false), (0x0A, true), (0x0B, false), (0xFA, true), (0xA0, false)] {
        write(&mut c, &[(0x1FFF, v)]);
        assert_eq!(c.read_ram(0xA000).is_some(), on, "{v:02X}");
    }
    c.write_ram(0xA000, 0x77, 0);
    assert_eq!(c.ram[0], 0, "關著的時候寫不進去");
}

#[test]
fn a_collection_cartridge_wires_mbc1_differently() {
    // 第 $10 頁的開頭也有標頭：4 個遊戲各 256 KB，頁碼只用 4 位元
    let mut rom = image(0x01, 64, 0);
    rom.copy_within(0x104..0x134, 0x40104);
    let mut c = insert(&rom);
    write(&mut c, &[(0x2000, 0x12), (0x4000, 1)]);
    assert_eq!(banks(&c), (0, 0x12));
    write(&mut c, &[(0x6000, 1), (0x4000, 2)]);
    assert_eq!(banks(&c), (0x20, 0x22));
    write(&mut c, &[(0x2000, 0x10)]);
    assert_eq!(banks(&c), (0x20, 0x20), "有第 5 位元，所以不會變成 1");
}

#[test]
fn mbc2_has_its_own_small_ram() {
    let mut c = cart(0x06, 16, 0);
    // 位址第 8 位元決定寫到哪一個暫存器
    write(&mut c, &[(0x0100, 7), (0x4100, 3)]);
    assert_eq!(banks(&c), (0, 7));
    write(&mut c, &[(0x3E00, 0x0A)]);
    assert_eq!(banks(&c), (0, 7));
    c.write_ram(0xA001, 0xC5, 0);
    // 只有 512 格、每格 4 位元，一直重複到 $BFFF
    assert_eq!([0xA001, 0xA201, 0xBE01].map(|a| c.read_ram(a)), [Some(0xF5); 3]);
    write(&mut c, &[(0x3FFF, 0x10)]);
    assert_eq!(banks(&c), (0, 1), "只看 4 位元，0 變成 1");
    write(&mut c, &[(0x00FF, 0)]);
    assert_eq!(c.read_ram(0xA001), None);
}

#[test]
fn mbc3_and_mbc30_have_different_bank_widths() {
    let mut c = cart(0x13, 128, 3);
    for (v, bank) in [(0, 1), (0x20, 0x20), (0x7F, 0x7F), (0x80, 1), (0xFF, 0x7F)] {
        write(&mut c, &[(0x2000, v)]);
        assert_eq!(banks(&c), (0, bank));
    }
    write(&mut c, &[(0, 0x0A), (0x4000, 3)]);
    assert_eq!(c.read_ram(0xA000), Some(3));
    // 4 MB 的 ROM 加 64 KB 的 RAM：頁碼 8 位元、RAM 8 頁
    let mut c = cart(0x13, 256, 5);
    write(&mut c, &[(0x2000, 0xC5), (0, 0x0A), (0x4000, 6)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0, 0xC5), Some(6)));
}

#[test]
fn mbc5_can_select_bank_zero_and_has_nine_bits() {
    let mut c = cart(0x1B, 512, 4);
    write(&mut c, &[(0x2FFF, 0)]);
    assert_eq!(banks(&c), (0, 0));
    write(&mut c, &[(0x2000, 0x34), (0x3000, 0xFF)]);
    assert_eq!(banks(&c), (0, 0x134));
    write(&mut c, &[(0x1000, 0x1A), (0x4000, 9)]);
    assert_eq!(c.read_ram(0xA000), None, "8 個位元都要對才會打開");
    write(&mut c, &[(0x1000, 0x0A)]);
    assert_eq!(c.read_ram(0xA000), Some(9));
    // 有馬達的卡，第 3 位元是馬達，不是頁碼
    let mut c = cart(0x1E, 512, 4);
    write(&mut c, &[(0x0000, 0x0A), (0x4000, 0x0A)]);
    assert_eq!(c.read_ram(0xA000), Some(2));
}

#[test]
fn huc1_switches_between_ram_and_infrared() {
    let mut c = cart(0xFF, 64, 3);
    write(&mut c, &[(0x2000, 0x3F), (0x4000, 2)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0, 0x3F), Some(2)));
    write(&mut c, &[(0x0000, 0x0E)]);
    c.write_ram(0xA000, 1, 0);
    assert_eq!(c.read_ram(0xA000), Some(0xC0), "沒看到光");
    write(&mut c, &[(0x0000, 0x0A)]);
    assert_eq!(c.read_ram(0xA000), Some(2));
}

/// 最後 32 KB 是選單，標頭也放在那裡
fn collection(banks: usize) -> Cartridge {
    let mut rom = image(0x01, banks, 0);
    let menu = (banks - 2) * 0x4000;
    rom.copy_within(0x104..0x134, menu + 0x104);
    (rom[menu + 0x147], rom[menu + 0x149]) = (0x0D, 4);
    let c = insert(&rom);
    let last = banks as u16 - 1;
    assert_eq!(self::banks(&c), (last - 1, last), "開機看到的是選單");
    c
}

#[test]
fn mmm01_starts_in_its_menu_and_locks_one_game() {
    let mut c = collection(64);
    // 第 $10 頁開始的 128 KB 遊戲：頁碼的第 3、4 位元鎖住。RAM 用第 6、7 頁，第 1 位元鎖住。
    write(&mut c, &[(0x2000, 0x10), (0x6000, 0b11_0000), (0x4000, 0b0110), (0x0000, 0x20), (0x0000, 0x6A)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0x10, 0x11), Some(6)));
    for (v, bank) in [(0x00, 0x11), (0x05, 0x15), (0x1F, 0x17), (0x60, 0x11), (0x08, 0x11)] {
        write(&mut c, &[(0x2000, v)]);
        assert_eq!(banks(&c), (0x10, bank), "鎖住之後跑不出自己的範圍");
    }
    // RAM 換頁要開模式 1，而且只換得動沒鎖的那一位元；其他設定都不會再變
    write(&mut c, &[(0x4000, 0b0111_0001)]);
    assert_eq!(c.read_ram(0xA000), Some(6));
    write(&mut c, &[(0x6000, 0b100_0001)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0x10, 0x11), Some(7)));
}

#[test]
fn a_header_at_the_end_is_a_menu_only_for_mmm01() {
    // 最後 32 KB 要「有商標」而且「寫著 MMM01」才是選單；只有一樣的，照第一頁的標頭來
    let menu = |logo: bool, kind: u8| {
        let mut rom = image(0x19, 8, 0);
        let last = 6 * 0x4000;
        if logo {
            rom.copy_within(0x104..0x134, last + 0x104);
        }
        rom[last + 0x147] = kind;
        let mut c = insert(&rom);
        write(&mut c, &[(0x2000, 5)]);
        banks(&c)
    };
    for (logo, kind) in [(true, 0x19), (false, 0x0D)] {
        assert_eq!(menu(logo, kind), (0, 5));
    }
    // 是選單的話，一開機就在最後兩頁；$11 是有些檔案的寫法
    for kind in [0x0B, 0x0C, 0x0D, 0x11] {
        assert_eq!(menu(true, kind), (6, 7), "{kind:02X}");
    }
}

#[test]
fn mmm01_can_give_a_game_two_megabytes() {
    // multiplex：RAM 頁碼變成 ROM 頁碼的第 5、6 位元，和一般的 MBC1 一樣
    let mut c = collection(256);
    write(&mut c, &[(0x6000, 0x40), (0x2000, 0x20), (0x4000, 0b01_0000), (0x0000, 0x4A)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0x80, 0x81), Some(1)));
    write(&mut c, &[(0x4000, 2), (0x2000, 5)]);
    assert_eq!(banks(&c), (0x80, 0xC5));
    write(&mut c, &[(0x6000, 1), (0x2000, 0)]);
    assert_eq!((banks(&c), c.read_ram(0xA000)), ((0xC0, 0xC1), Some(1)));
}

// ===== MBC3 的時鐘 =====

struct Rtc(Cartridge, u64);

impl Rtc {
    fn new() -> Self {
        let mut c = cart(0x10, 4, 3);
        c.write_rom(0, 0x0A, 0);
        Rtc(c, 0)
    }
    fn wait(&mut self, cycles: u64) {
        self.1 += cycles;
    }
    fn set(&mut self, all: [u8; 5]) {
        for (i, v) in all.into_iter().enumerate() {
            self.put(i as u8, v);
        }
    }
    fn put(&mut self, register: u8, v: u8) {
        self.0.write_rom(0x4000, 8 + register, self.1);
        self.0.write_ram(0xA000, v, self.1);
    }
    fn latch(&mut self) {
        self.0.write_rom(0x6000, 0, self.1);
        self.0.write_rom(0x6000, 1, self.1);
    }
    fn latched(&mut self) -> [u8; 5] {
        std::array::from_fn(|i| {
            self.0.write_rom(0x4000, 8 + i as u8, self.1);
            self.0.read_ram(0xBFFF).unwrap()
        })
    }
    fn get(&mut self) -> [u8; 5] {
        self.latch();
        self.latched()
    }
}

#[test]
fn the_clock_counts_and_shows_what_was_latched() {
    let mut c = Rtc::new();
    c.wait(SECOND - 1);
    assert_eq!(c.get(), [0, 0, 0, 0, 0]);
    c.wait(1);
    assert_eq!(c.latched(), [0, 0, 0, 0, 0], "還沒重抄一次之前不會變");
    assert_eq!(c.get(), [1, 0, 0, 0, 0]);
    c.wait(SECOND * (3 * 86400 + 4 * 3600 + 5 * 60 + 6));
    assert_eq!(c.get(), [7, 5, 4, 3, 0]);
    // 選到 0–3 還是一般的 RAM
    c.0.write_rom(0x4000, 2, 0);
    assert_eq!(c.0.read_ram(0xA000), Some(2));
}

#[test]
fn the_clock_carries_and_remembers_the_day_overflow() {
    let mut c = Rtc::new();
    c.set([59, 59, 23, 0xFF, 0]);
    c.wait(SECOND);
    assert_eq!(c.get(), [0, 0, 0, 0, 1], "第 256 天");
    c.set([59, 59, 23, 0xFF, 1]);
    c.wait(SECOND);
    assert_eq!(c.get(), [0, 0, 0, 0, 0x80], "第 512 天回到 0，記著溢位");
    c.wait(SECOND * 86400);
    assert_eq!(c.get(), [0, 0, 0, 1, 0x80], "要遊戲自己清");
}

#[test]
fn the_clock_can_be_stopped_and_set() {
    let mut c = Rtc::new();
    c.wait(SECOND / 2);
    c.put(4, 0x40);
    c.wait(SECOND * 100);
    assert_eq!(c.get(), [0, 0, 0, 0, 0x40]);
    c.put(4, 0);
    c.wait(SECOND / 2);
    assert_eq!(c.get(), [1, 0, 0, 0, 0], "停之前過的半秒還算數");
    // 寫秒會讓這一秒重新開始，寫別的不會
    c.wait(SECOND / 2);
    c.put(0, 10);
    c.wait(SECOND - 1);
    assert_eq!(c.get()[0], 10);
    c.put(1, 3);
    c.wait(1);
    assert_eq!(c.get(), [11, 3, 0, 0, 0]);
}

#[test]
fn impossible_times_count_until_the_bits_run_out() {
    let mut c = Rtc::new();
    c.set([0xFF; 5]);
    c.put(4, 0xFF & !0x40);
    assert_eq!(c.get(), [0x3F, 0x3F, 0x1F, 0xFF, 0x81], "沒有的位元存不進去");
    c.wait(SECOND);
    assert_eq!(c.get(), [0, 0x3F, 0x1F, 0xFF, 0x81], "63 秒之後歸零，但不進位");
    c.set([59, 63, 0, 0, 0]);
    c.wait(SECOND);
    assert_eq!(c.get(), [0, 0, 0, 0, 0]);
}

#[test]
fn the_clock_follows_the_game_through_resets_and_stop() {
    let mut data = image(0x10, 4, 3);
    // stop（被按鍵叫醒之前都停著）
    data[0x100..0x102].copy_from_slice(&[0x10, 0x00]);
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&data));
    let seconds = |e: &mut GbEmulator| {
        e.write(0x0000, 0x0A);
        e.write(0x6000, 1);
        e.write(0x4000, 8);
        e.read(0xA000)
    };
    e.now += SECOND * 5;
    assert_eq!(seconds(&mut e), 5);
    e.now += SECOND * 5;
    seconds(&mut e);
    e.reset();
    assert_eq!(seconds(&mut e), 10, "重新開機不會動到時鐘");
    let before = e.now;
    for _ in 0..200 {
        e.frame();
    }
    assert!(e.mode == Mode::Stop && e.now < before + 100);
    assert_eq!(seconds(&mut e), 13, "主機停住 3.3 秒，時鐘照走");
}

#[test]
fn ram_that_is_not_there_ignores_writes() {
    for kind in [0x00, 0x01, 0x0B, 0x0F, 0x11, 0x19] {
        let mut c = cart(kind, 2, 0);
        write(&mut c, &[(0x0000, 0x0A), (0x4000, 0)]);
        c.write_ram(0xA123, 0x55, 0);
        assert_eq!(c.read_ram(0xA123), None, "{kind:02X}");
    }
    // 有時鐘的 MBC3 只接 4 頁，後面是空的
    let mut c = cart(0x10, 4, 3);
    write(&mut c, &[(0x0000, 0x0A)]);
    let pages = [0, 1, 2, 3, 4, 5, 6, 7].map(|page| {
        write(&mut c, &[(0x4000, page)]);
        c.read_ram(0xA000).unwrap()
    });
    assert_eq!(pages, [0, 1, 2, 3, 0xFF, 0xFF, 0xFF, 0xFF]);
    // 選到第 5 頁，不能寫進第 1 頁
    write(&mut c, &[(0x4000, 5)]);
    c.write_ram(0xA000, 0x55, 0);
    assert_eq!((c.read_ram(0xA000), c.ram[0x2000]), (Some(0xFF), 1));
    write(&mut c, &[(0x4000, 1)]);
    c.write_ram(0xA000, 0x55, 0);
    assert_eq!((c.read_ram(0xA000), c.ram[0x2000]), (Some(0x55), 0x55));
}

#[test]
fn disabled_or_missing_ram_leaves_the_opcode_on_the_bus() {
    // ld a, ($A000)：最後放在匯流排上的是位址的高位元組 $A0
    let mut e = machine(&[(0x150, &[0xFA, 0x00, 0xA0, 0x00])]);
    run_to(&mut e, 0x153);
    assert_eq!(e.regs[7], 0xA0);
}
