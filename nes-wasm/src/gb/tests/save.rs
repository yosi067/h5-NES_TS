// 存檔：舊格式一個位元組都不能變、任何一刻存了再讀都接得上、壞掉的存檔不會當掉

use super::*;
use crate::gb::ppu::Step;

const TAIL: &[u8] = b"GBX1";
/// LY 在第一段的哪裡
const LY_AT: usize = 8344;

/// 有中斷、HALT、HALT 的毛病、捲動、聲音的小程式，放在有時鐘的 MBC3 上
fn busy_rom() -> Vec<u8> {
    busy_rom_on(0x10)
}

/// kind 是卡帶種類。RAM 32 KB；ROM 16 頁，每一頁的 $2000 寫著頁碼。
/// 程式頭尾各放一份，因為 MMM01 從最後 32 KB 開機。
fn busy_rom_on(kind: u8) -> Vec<u8> {
    let mut rom = rom(&[
        // 五個中斷：各做一點不一樣的事
        (0x40, &[0x14, 0xD9]),
        (0x48, &[0xF0, 0x44, 0xE0, 0x47, 0xD9]),
        (0x50, &[0x1C, 0xE5, 0xE1, 0xD9]),
        (0x58, &[0x3E, 0x81, 0xE0, 0x02, 0xD9]),
        (0x60, &[0x2C, 0xD9]),
        (0x150, &[
            0x3E, 0x0A, 0xEA, 0x00, 0x00, // 打開卡帶 RAM
            0x3E, 0x1F, 0xE0, 0xFF, // 五種中斷都要
            0x3E, 0x05, 0xE0, 0x07, // TIMA 最快
            0x3E, 0x68, 0xE0, 0x41, // STAT：LYC、第 2 模式、HBlank 其中兩種
            0x3E, 0x81, 0xE0, 0x02, // 序列埠
            0xFB, // $0165：ei
            0x76, 0x04, 0x78, // $0166：halt、inc b、ld a, b
            0xE0, 0x43, 0xE0, 0x00, 0xE0, 0x13, 0xE0, 0x4A, // SCX、按鍵選擇、NR13、WY
            0xEA, 0x00, 0xA0, // 寫卡帶 RAM
            0xF0, 0x04, 0xE0, 0x05, // TIMA = DIV
            0x78, 0xE6, 0x0F, 0x20, 0xE8, // 每 16 次往下走一次
            0xF3, 0x3E, 0x04, 0xE0, 0x0F, 0x76, 0x0C, 0x0C, // di、IF = 4、halt（有中斷在等，會踩到毛病）、inc c
            0x3E, 0x80, 0xE0, 0x46, // OAM DMA（從 VRAM 搬，才不會撞到正在跑的 ROM）
            0x3E, 0xC7, 0xE0, 0x14, 0xE0, 0x19, 0xE0, 0x23, // 觸發三個聲道
            0x79, 0xE0, 0x12, 0xE0, 0x17, 0xE0, 0x21, 0xE0, 0x22, // 包絡、雜訊
            0x18, 0xC8, // 回到 ei
        ]),
    ]);
    (rom[0x147], rom[0x149]) = (kind, 3);
    let program = rom.clone();
    rom.resize(0x38000, 0);
    rom.extend(program);
    for (n, page) in rom.chunks_exact_mut(0x4000).enumerate() {
        page[0x2000] = n as u8;
    }
    rom
}

fn busy_machine() -> GbEmulator {
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&busy_rom()));
    e.write(LCDC, 0xB3);
    e
}

/// 同一片卡帶、但狀態完全不同的機器
fn other_machine(rom: &[u8], seed: u32) -> GbEmulator {
    let mut e = GbEmulator::new();
    assert!(e.load_rom(rom));
    let mut random = Random(seed);
    for _ in 0..2000 {
        e.now += 4 * random.below(60) as u64;
        poke(&mut e, &mut random, &mut Vec::new());
    }
    e.sync(e.now);
    e.wram.fill(0xAA);
    e.ppu.rows.fill([0x55; 40]);
    // 亂按很少碰到的，直接擺上去
    (e.ei_guard, e.halt_bug) = (random.chance(50), random.chance(50));
    (e.joypad.lines, e.ppu.dma.paused) = (random.byte() & 15, e.now);
    let pipe = &mut e.ppu.pipe;
    (pipe.front, pipe.blank_next, pipe.no_blank_pixel) = ([random.byte(); 4], random.chance(50), random.chance(50));
    let (apu, m) = (&mut e.apu, &mut e.cartridge.mmm01);
    (apu.on, apu.skip, apu.mixer.history) = (random.chance(50), random.below(3) as u8, random.next());
    (apu.sweep.instant, apu.sweep.hold) = (random.chance(50), random.chance(50));
    (apu.noise.delayed, apu.noise.stepped, apu.noise.reloaded) = (random.below(4) as u8, random.chance(50), random.chance(50));
    (apu.noise.background, apu.noise.dac_was_off) = (random.chance(50), random.chance(50));
    (m.locked, m.multiplex, m.mode_fixed) = (random.chance(50), random.chance(50), random.chance(50));
    (m.rom_mid, m.rom_high, m.ram_high, m.rom_mask, m.ram_mask) = (1, 2, 3, random.byte() & 15, 1);
    e
}

/// 幾台狀態各不相同的機器，輪流拿來讀檔。少放回去一個欄位，再存一次就會露出馬腳。
struct Others {
    machines: Vec<GbEmulator>,
    turn: usize,
}

impl Others {
    fn new(rom: &[u8]) -> Self {
        Others { machines: (0..5).map(|n| other_machine(rom, 4321 + n)).collect(), turn: 0 }
    }

    /// 存檔、讀到下一台，回傳那一台
    fn take_over(&mut self, e: &GbEmulator) -> GbEmulator {
        let save = e.export_state_binary();
        self.turn = (self.turn + 1) % self.machines.len();
        let mut m = self.machines[self.turn].clone();
        m.ppu.always_dots = e.ppu.always_dots;
        assert!(m.import_state_binary(&save));
        assert!(m.export_state_binary() == save, "讀進來再存就不一樣，PC = {:04X}", e.pc);
        m.consume_audio_samples();
        m
    }
}

/// 隨便讀或寫一個地方，回傳位址
fn poke(e: &mut GbEmulator, random: &mut Random, seen: &mut Vec<u8>) -> u16 {
    let v = random.byte();
    let a = match random.below(12) {
        0 => 0x8000 | random.next() as u16 & 0x1FFF,
        1 => 0xFE00 | random.below(256) as u16,
        2 => 0xA000 | random.below(3) as u16,
        3 => random.pick(&[0x0000, 0x2000, 0x4000, 0x6000]),
        4 | 5 => 0xFF00 | random.below(16) as u16,
        6 | 7 => 0xFF10 + random.below(0x30) as u16,
        _ => 0xFF40 | random.below(12) as u16,
    };
    match a {
        0x0000 => e.write(a, if random.chance(80) { 0x0A } else { v }),
        0x4000 => e.write(a, if random.chance(50) { v & 0x0F } else { v }),
        _ if random.chance(40) => seen.push(e.read(a)),
        // 螢幕和聲音不要太常關，搬 DMA 也不要一直重來
        LCDC if random.chance(97) => e.write(a, v | 0x80),
        0xFF26 if random.chance(90) => e.write(a, 0x80),
        // 高到聽不見的音走另一條路
        0xFF13 | 0xFF18 | 0xFF1D if random.chance(50) => e.write(a, v | 0xF8),
        0xFF14 | 0xFF19 | 0xFF1E if random.chance(70) => e.write(a, v | 7),
        DMA if random.chance(80) => {}
        // 多從 RAM 搬，線上才會有物件
        DMA if random.chance(70) => e.write(a, v | 0x80),
        // 視窗在最右邊會影響下一條線，也要常常試到
        WX if random.chance(50) => e.write(a, 166),
        _ => e.write(a, v),
    }
    a
}

// ===== 第一段的格式 =====

#[test]
fn the_old_part_keeps_its_exact_layout() {
    let mut e = busy_machine();
    for i in 0..0x2000 {
        e.wram[i] = i as u8 ^ 0x5A;
        e.ppu.vram[i] = i as u8 ^ 0xC3;
    }
    for i in 0..0x7F {
        e.hram[i] = i as u8 | 0x80;
    }
    e.ppu.oam = std::array::from_fn(|i| i as u8 + 1);
    for (i, v) in e.cartridge.ram.iter_mut().enumerate() {
        *v = (i >> 8) as u8;
    }
    e.regs = [0xB0, 0xC0, 0xD0, 0xE0, 0x81, 0x71, 0xF0, 0xA0];
    (e.sp, e.pc, e.ime) = (0x1234, 0x5678, true);
    (e.ie, e.iflag) = (0x15, 0x0A);
    for (a, v) in [(0x0000, 0x0A), (0x2000, 0x03), (0x4000, 0x02), (0xFF05, 0x33), (0xFF06, 0x44), (0xFF07, 0x02)] {
        e.write(a, v);
    }
    e.write(LCDC, 0);
    for (a, v) in [(STAT, 0x40), (SCY, 0x11), (SCX, 0x12), (LYC, 0x13), (BGP, 0x14), (0xFF48, 0x15), (0xFF49, 0x16), (WY, 0x17), (WX, 0x18), (LCDC, 0x93)] {
        e.write(a, v);
    }
    // 第 3 條線的第 120 T
    let start = e.now - 4 - 8;
    e.now = start + 3 * 456 + 120;
    let counter = e.timer.counter(e.now);
    (e.iflag, e.ime) = (0x0A, true);
    let save = e.export_state_binary();

    let mut want = b"GBSW\x01".to_vec();
    want.extend([0xA0, 0xF0, 0xB0, 0xC0, 0xD0, 0xE0, 0x81, 0x71]);
    want.extend([0x34, 0x12, 0x78, 0x56, 1, 0]);
    want.extend((0..0x2000).map(|i| i as u8 ^ 0x5A));
    want.extend((0..0x7F).map(|i| i as u8 | 0x80));
    want.extend([0x15, 0x0A]);
    // LCDC、STAT（第 3 模式）、SCY、SCX、LY、LYC、BGP、OBP0、OBP1、WY、WX、模式、這條線走了幾點
    want.extend([0x93, 0x43, 0x11, 0x12, 3, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 3, 116, 0, 0, 0]);
    want.extend((0..0x2000).map(|i| i as u8 ^ 0xC3));
    want.extend((1..=160).map(|i| i as u8));
    want.extend(counter.to_le_bytes());
    want.extend([0x33, 0x44, 0x02]);
    want.extend(0x8000u32.to_le_bytes());
    want.extend((0..0x8000).map(|i| (i >> 8) as u8));
    want.extend([1, 3, 0, 2, 0]);
    let at = want.iter().zip(&save).position(|(a, b)| a != b);
    assert_eq!(at, None, "第一個不同的位元組：{:?}", at.map(|i| (want[i], save[i])));
    assert_eq!(&save[want.len()..][..4], TAIL, "新的資料只能接在後面");
}

/// 舊核心存的檔：沒有尾巴
fn without_tail(save: &[u8]) -> &[u8] {
    let at = save.windows(4).rposition(|w| w == TAIL).unwrap();
    &save[..at]
}

#[test]
fn old_saves_continue_the_game() {
    let rom = busy_rom();
    let mut e = busy_machine();
    for n in 0..200 {
        for _ in 0..37 {
            e.run::<true>();
        }
        let save = e.export_state_binary();
        let mut m = other_machine(&rom, n);
        m.apu.on = true;
        m.apu.regs[0x25] = 0x5A;
        // 讀檔前剛好做到 ei、halt 也不能留到讀檔後
        (m.ei_guard, m.halt_bug) = (true, true);
        assert!(m.import_state_binary(without_tail(&save)));
        assert_eq!((m.regs, m.sp, m.pc, m.ime), (e.regs, e.sp, e.pc, e.ime));
        assert_eq!((m.ei_guard, m.halt_bug), (false, false));
        assert_eq!(m.ppu.line, save[LY_AT], "第 {n} 次");
        assert_eq!(m.apu.regs[0x25], 0x5A, "聲音維持讀檔前的樣子");
        // 再存一次，第一段完全一樣；只有 STAT 的模式和「走了幾點」會差一點點
        let again = m.export_state_binary();
        let same: Vec<usize> = (0..without_tail(&save).len()).filter(|&i| save[i] != again[i]).collect();
        assert!(same.iter().all(|&i| i == LY_AT - 3 || (LY_AT + 7..LY_AT + 12).contains(&i)), "第 {n} 次：{same:?}");
        // 繼續玩：兩邊的畫面每一格都有出來
        for _ in 0..4 {
            let before = m.regs;
            m.frame();
            assert_ne!(m.regs, before, "第 {n} 次：程式還在跑");
        }
    }
}

#[test]
fn old_saves_from_a_still_picture_show_the_same_picture() {
    let mut e = machine(&[(0x150, &[0x76, 0x18, 0xFD])]);
    let mut random = Random(9);
    e.ppu.vram.iter_mut().for_each(|v| *v = random.byte());
    e.ppu.oam.iter_mut().for_each(|v| *v = random.byte());
    e.write(LCDC, 0);
    for (a, v) in [(BGP, 0xE4), (0xFF48, 0x1B), (WY, 30), (WX, 50), (SCX, 3), (LCDC, 0xF3), (IE, 1)] {
        e.write(a, v);
    }
    e.pc = 0x150;
    for _ in 0..3 {
        e.frame();
    }
    let picture = e.frame_buffer.clone();
    for n in 0..154 {
        e.now += 456;
        let mut m = machine(&[(0x150, &[0x76, 0x18, 0xFD])]);
        assert!(m.import_state_binary(without_tail(&e.export_state_binary())));
        // 存檔那條線之後，第一格就要對（視窗也要從正確的行數接下去）
        let line = m.ppu.line as usize;
        m.frame();
        for y in line..144 {
            assert_eq!(shades(&m, y), shades(&e, y), "第 {n} 條線存的，第 {y} 條線");
        }
        m.frame();
        assert!(m.frame_buffer == picture, "第 {n} 條線存的");
    }
}

#[test]
fn old_saves_may_have_the_sound_off_or_a_clock_register_selected() {
    let mut e = busy_machine();
    e.write(0x0000, 0x0A);
    // 舊核心把 MBC3 的時鐘暫存器編成 0–4；4 以外分不出來，當成 RAM
    for (selected, after, written) in [(12, 12, 4), (2, 2, 2), (0, 0, 0)] {
        e.write(0x4000, selected);
        let save = e.export_state_binary();
        assert_eq!(without_tail(&save).iter().rev().nth(1), Some(&written));
        let mut m = busy_machine();
        assert!(m.import_state_binary(without_tail(&save)));
        assert_eq!(m.cartridge.ram_bank, after);
        assert!(m.import_state_binary(&save));
        assert_eq!(m.cartridge.ram_bank, selected);
    }
    // MBC5 沒有時鐘，16 頁都照原樣
    let mut rom = rom(&[]);
    (rom[0x147], rom[0x149]) = (0x1B, 4);
    let mut m = GbEmulator::new();
    assert!(m.load_rom(&rom));
    for page in [4, 9] {
        m.write(0x4000, page);
        let save = m.export_state_binary();
        m.write(0x4000, 0);
        assert!(m.import_state_binary(without_tail(&save)));
        assert_eq!(m.cartridge.ram_bank, page);
    }
    // 舊存檔沒有聲音的資料：遊戲早就打開了，這裡也要先打開才聽得到
    let save = e.export_state_binary();
    let mut m = busy_machine();
    m.write(0xFF26, 0);
    assert!(m.import_state_binary(without_tail(&save)));
    assert_eq!([0xFF24, 0xFF25, 0xFF26].map(|a| m.read(a)), [0x77, 0xFF, 0xF0]);
}

// ===== 接得上 =====

/// 隨便玩一陣子；saving：不時存檔、讀到另一台機器接著跑，讀好的樣子交給 look。
/// 回傳畫面、讀到的值、聲音、最後的狀態。
fn play(seed: u32, saving: bool, look: &mut dyn FnMut(&GbEmulator)) -> (Vec<Box<[u8]>>, Vec<u8>, Vec<f32>, Vec<u8>) {
    // 時鐘、MMM01、MBC5、MBC1、MBC2、HuC1
    let rom = busy_rom_on([0x10, 0x0D, 0x1B, 0x03, 0x06, 0xFF][seed as usize / 4 % 6]);
    let mut others = Others::new(&rom);
    let mut random = Random(seed);
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&rom));
    e.write(LCDC, 0xB3);
    e.ppu.vram.fill_with(|| random.byte());
    e.wram.fill_with(|| random.byte());
    e.ppu.always_dots = seed % 4 == 3;
    let (mut pictures, mut seen, mut sound) = (Vec::new(), Vec::new(), Vec::new());
    let mut take = |e: &mut GbEmulator| {
        e.apu.run(e.now, e.timer.base);
        e.apu.mixer.flush(e.now);
        sound.extend_from_slice(&e.apu.mixer.out[..e.apu.mixer.available()]);
        e.consume_audio_samples();
    };
    let gap = random.pick(&[3, 30, 200]);
    for n in 0..4000 {
        e.now += 4 * random.below(gap) as u64;
        // 和主迴圈一樣，過了 alarm 才看一格結束了沒
        if e.now > e.alarm {
            e.sync(e.now);
            if e.end_frame() {
                pictures.push(e.frame_buffer.clone());
                take(&mut e);
            }
            e.alarm = e.next_event(0);
        }
        // 讀指令要一個 M-cycle，所以上面補跑的那一刻不會馬上有寫入
        e.now += 4;
        let at = poke(&mut e, &mut random, &mut seen);
        // 觸發掃頻、雜訊、開關聲音、寫 TIMA 之後的一小段時間最容易漏掉東西
        if saving && (n % 29 == 0 || n % 2 == 0 && matches!(at, 0xFF00 | 0xFF05 | 0xFF10 | 0xFF14 | 0xFF21 | 0xFF23 | 0xFF26)) {
            take(&mut e);
            e = others.take_over(&e);
            look(&e);
        }
    }
    take(&mut e);
    (pictures, seen, sound, e.export_state_binary())
}

#[test]
fn saving_at_any_moment_changes_nothing() {
    let mut met = [0; 8];
    let mut look = |e: &GbEmulator| {
        let (p, a) = (&e.ppu, &e.apu);
        let now = [
            p.step == Step::Planned,
            p.step == Step::Dots && p.pipe.fetching_sprite,
            p.dma.leftover.is_some(),
            a.noise.delayed > 0,
            a.sweep.check > 0,
            a.skip > 0,
            !a.on,
            e.cartridge.mmm01.locked,
        ];
        met.iter_mut().zip(now).for_each(|(n, v)| *n += v as u32);
    };
    for seed in 0..24 {
        let (plain, saved) = (play(seed, false, &mut |_| {}), play(seed, true, &mut look));
        assert!(plain.1 == saved.1, "第 {seed} 組：讀到的值不同");
        assert!(plain.0 == saved.0, "第 {seed} 組：畫面不同");
        assert!(plain.2 == saved.2, "第 {seed} 組：聲音不同");
        assert!(plain.3 == saved.3, "第 {seed} 組：最後的狀態不同");
    }
    assert!(met.iter().all(|n| *n > 3), "存檔沒有碰到某些難得的時候，比了也沒用：{met:?}");
}

#[test]
fn saving_right_before_the_picture_is_shown_keeps_it() {
    // 最後一條線畫完到畫面拿去顯示只隔幾 T，上面的亂數不一定碰得到
    let mut others = Others::new(&busy_rom());
    let mut random = Random(77);
    let mut s = Screen::from(busy_machine(), 0xB3);
    s.e.ppu.vram.fill_with(|| random.byte());
    // 剛開螢幕的第一格不會顯示，先讓它過去
    s.read(150, 0, LY);
    assert!(s.e.end_frame());
    for dot in (240..472).step_by(4) {
        let e = s.at(154 + 143, dot);
        let mut saved = others.take_over(e);
        let mut plain = e.clone();
        plain.frame();
        saved.frame();
        assert!(plain.frame_buffer == saved.frame_buffer, "第 143 條線的第 {dot} T");
        assert!(plain.frame_buffer.chunks(4).any(|px| px != &plain.frame_buffer[..4]), "要真的有畫面");
    }
}

#[test]
fn saving_at_every_machine_cycle_of_the_special_lines_changes_nothing() {
    // 有些狀態只有幾 T：剛開螢幕的第一條線、LY = 153、一條線剛畫完的那一刻。亂數很難碰到，所以一個一個試。
    let mut others = Others::new(&busy_rom());
    let mut random = Random(5);
    // 細部捲動不同，一條線畫完的時間就差 1 T
    for (dots, scx) in [(false, 0), (false, 3), (true, 0), (true, 1), (true, 2), (true, 3)] {
        let mut e = busy_machine();
        e.ppu.always_dots = dots;
        e.ppu.vram.fill_with(|| random.byte());
        e.ppu.oam.fill_with(|| random.byte());
        for (a, v) in [(SCX, scx), (STAT, 0x78), (LYC, 153), (WY, 143), (WX, 80)] {
            e.write(a, v);
        }
        let mut s = Screen::from(e, 0xB3);
        for line in [0, 1, 143, 144, 153, 154] {
            for dot in (0..456).step_by(4).filter(|dot| line > 0 || *dot >= 12) {
                let e = s.at(line, dot);
                if line == 153 {
                    e.end_frame();
                }
                let (mut plain, mut saved) = (e.clone(), others.take_over(e));
                for e in [&mut plain, &mut saved] {
                    e.now += 460;
                    e.sync(e.now);
                }
                assert!(plain.export_state_binary() == saved.export_state_binary(), "第 {line} 條線的第 {dot} T，SCX = {scx}");
            }
        }
    }
}

#[test]
fn mmm01_can_be_saved_with_every_bit_set() {
    let rom = busy_rom_on(0x0D);
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&rom));
    for (a, v) in [(0x6000, 0x7D), (0x4000, 0x7F), (0x2000, 0x7F), (0x0000, 0x7A)] {
        e.write(a, v);
    }
    let m = &e.cartridge.mmm01;
    assert_eq!([m.rom_mid, m.rom_high, m.ram_high, m.ram_mask, m.rom_mask], [3, 3, 3, 3, 15]);
    let mut saved = Others::new(&rom).take_over(&e);
    for a in [0x2000, 0x6000] {
        assert_eq!(saved.read(a), e.read(a), "選到同一頁");
    }
}

/// 每個指令之間都存一次、讀到另一台，兩台各走一步，要一直一樣。讀好的樣子交給 look。
fn step_by_step(e: &mut GbEmulator, rom: &[u8], steps: u32, look: &mut dyn FnMut(&GbEmulator)) {
    let mut others = Others::new(rom);
    for n in 0..steps {
        if n % 500 == 0 {
            // 換一組按鍵，順便讓按鍵中斷有機會發生
            e.joypad.buttons = (n / 500 * 37) as u8;
        }
        let mut saved = others.take_over(e);
        look(&saved);
        e.run::<true>();
        saved.run::<true>();
        assert!(e.export_state_binary() == saved.export_state_binary(), "第 {n} 步，PC = {:04X}", e.pc);
    }
}

#[test]
fn saving_between_any_two_instructions_changes_nothing() {
    let mut modes = [0; 5];
    step_by_step(&mut busy_machine(), &busy_rom(), 6000, &mut |e| modes[e.mode as usize] += 1);
    assert!(modes[..3].iter().all(|n| *n > 100), "執行、剛停住、停住都要試到：{modes:?}");
    // 亂數當程式：會做一般遊戲不會做的事
    for seed in 0..60 {
        let mut random = Random(seed);
        let mut rom: Vec<u8> = (0..0x8000).map(|_| random.byte()).collect();
        (rom[0x147], rom[0x149]) = (0x10, 3);
        let mut e = GbEmulator::new();
        assert!(e.load_rom(&rom));
        step_by_step(&mut e, &rom, 100, &mut |_| {});
    }
}

#[test]
fn a_stopped_or_frozen_machine_can_be_saved() {
    for (code, mode) in [([0x10, 0x00], Mode::Stop), ([0xD3, 0x00], Mode::Locked)] {
        let rom = [(0x150, &code[..])];
        let mut e = machine(&rom);
        e.frame();
        assert!(e.mode == mode);
        let mut m = machine(&[(0x150, &code)]);
        m.set_button(0, 3, true);
        assert!(m.import_state_binary(&e.export_state_binary()));
        assert!(m.mode == mode);
        m.frame();
        // 按著的鍵是現在這個玩家的，不是存檔裡的；STOP 就會被它叫醒
        assert_eq!(m.mode == Mode::Stop, false);
        assert_eq!(m.mode == Mode::Locked, mode == Mode::Locked);
        e.frame();
        assert!(e.mode == mode);
    }
}

// ===== 壞掉的存檔 =====

#[test]
fn a_bad_save_changes_nothing() {
    let mut e = busy_machine();
    for _ in 0..5 {
        e.frame();
    }
    let before = e.export_state_binary();
    let old = without_tail(&before).to_vec();
    let mut other = other_machine(&busy_rom(), 1);
    let mut bad = other.export_state_binary();
    bad[4] = 2;
    assert!(!e.import_state_binary(&bad), "不認得的版本");
    assert!(!e.import_state_binary(b""));
    assert!(!e.import_state_binary(b"NESSW\x01"));
    let good = other.export_state_binary();
    for len in [4, 5, 13, 100, 8210, 8340, 16700, 16900, old.len() - 5, old.len() - 2] {
        assert!(!e.import_state_binary(&good[..len]), "只有 {len} 個位元組");
    }
    assert!(e.export_state_binary() == before);
    // 最早的存檔沒有最後一個欄位（MBC1 的模式）
    assert!(other.import_state_binary(&old[..old.len() - 1]));
}

#[test]
fn a_damaged_tail_falls_back_to_the_old_part() {
    let rom = busy_rom();
    let mut random = Random(77);
    let mut e = busy_machine();
    for n in 0..400 {
        for _ in 0..random.below(60) {
            e.now += 4 * random.below(50) as u64;
            poke(&mut e, &mut random, &mut Vec::new());
        }
        e.end_frame();
        e.frame_end = e.now;
        let mut save = e.export_state_binary();
        let tail = without_tail(&save).len() + 4;
        match n % 4 {
            0 => save.truncate(tail + random.below((save.len() - tail) as u32) as usize),
            1 => save.truncate(tail - 2),
            _ => {
                for _ in 0..random.pick(&[1, 1, 4, 200]) {
                    let range = random.pick(&[60, (save.len() - tail) as u32]);
                    let at = tail + random.below(range) as usize;
                    save[at] = random.pick(&[0, 1, 255, random.0 as u8]);
                }
            }
        }
        let mut m = other_machine(&rom, n);
        assert!(m.import_state_binary(&save), "第一段是好的，就要讀得進來");
        assert_eq!((m.pc, m.regs), (e.pc, e.regs));
        // 不管壞成怎樣，都要能繼續跑
        for _ in 0..3 {
            m.frame();
        }
        assert!(m.export_state_binary().len() > tail);
    }
}

#[test]
fn no_single_byte_of_the_tail_can_crash_the_game() {
    // 從畫面、聲音都很忙的時候存，再一次弄壞一個位元組
    let mut e = other_machine(&busy_rom(), 1);
    for (a, v) in [(0xFF26, 0x80), (LCDC, 0xB3), (IE, 0), (0xFF24, 0x77), (0xFF25, 0xFF)] {
        e.write(a, v);
    }
    for (a, v) in [(0xFF12, 0xF0), (0xFF17, 0xF0), (0xFF1A, 0x80), (0xFF1C, 0x20), (0xFF21, 0xF0), (0xFF14, 0x87), (0xFF19, 0x87), (0xFF1E, 0x87), (0xFF23, 0x80)] {
        e.write(a, v);
    }
    e.frame();
    // 等 OAM DMA 搬完，再擺好物件和視窗：第 8 條線上有 10 個物件，視窗在中間
    e.now += 1000;
    e.sync(e.now);
    e.ppu.oam.fill(20);
    for (a, v) in [(LCDC, 0xB3), (SCX, 3), (WY, 0), (WX, 60)] {
        e.write(a, v);
    }
    let other = other_machine(&busy_rom(), 2);
    let survives = |bad: &[u8]| {
        let mut m = other.clone();
        assert!(m.import_state_binary(bad));
        // 第一次交出來的可能是存檔時就畫好的那一格
        m.frame();
        m.frame();
    };
    // 第 8 條線：找物件找到一半、逐點畫到一半、整條一起畫、畫完了
    for (dot, moment) in [(60, Step::ScanEnd), (140, Step::Dots), (140, Step::Planned), (400, Step::LineStart)] {
        let mut m = e.clone();
        m.ppu.always_dots = moment == Step::Dots;
        while m.ppu.line != 7 {
            m.now += 456;
            m.sync(m.now);
        }
        m.now = m.ppu.start + 456 + dot;
        m.sync(m.now);
        let save = m.export_state_binary();
        let tail = without_tail(&save).len() + 4;
        assert_eq!(save[LY_AT], 8);
        let try_with = |changes: &[(usize, u8)]| {
            let mut bad = save.clone();
            for (at, v) in changes {
                bad[*at] = *v;
            }
            survives(&bad);
        };
        // 中間是已經畫好的線，什麼值都可以
        for at in (tail..tail + 100).chain(save.len() - 600..save.len()) {
            try_with(&[(at, 255)]);
        }
        // 走到哪一步、在第幾條線：各自都合理，合起來不可能
        let step = tail + 27;
        assert_eq!(save[step..][..2], [moment as u8, 8]);
        assert!(save[step + 25] > 0, "線上要有物件");
        for line in [8, 143, 144, 152, 153] {
            for s in 0..32 {
                try_with(&[(step, s), (step + 1, line)]);
            }
        }
        // 找物件的進度比 DMA 開始的時間還早
        m.write(DMA, 0xC0);
        m.now += 16;
        let mut save = m.export_state_binary();
        assert!(m.ppu.step != Step::ScanEnd || (1..40).contains(&save[step + 24]));
        save[step + 24] = 0;
        survives(&save);
    }
}

#[test]
fn odd_values_in_the_old_part_are_harmless() {
    let rom = busy_rom();
    let save = busy_machine().export_state_binary();
    let old = without_tail(&save);
    let mut random = Random(5);
    for n in 0..300 {
        let mut bad = old.to_vec();
        // 暫存器、OAM、計時器和換頁：什麼值都可能
        let end = bad.len();
        for (from, to) in [(5, 19), (LY_AT - 6, LY_AT + 12), (LY_AT + 12 + 0x2000, LY_AT + 12 + 0x2000 + 165), (end - 5, end)] {
            for v in &mut bad[from..to] {
                if random.chance(50) {
                    *v = random.byte();
                }
            }
        }
        let mut m = other_machine(&rom, n);
        assert!(m.import_state_binary(&bad));
        for _ in 0..3 {
            m.frame();
        }
    }
}

#[test]
fn text_saves_and_other_sample_rates_work() {
    let mut e = busy_machine();
    for _ in 0..7 {
        e.frame();
    }
    let text = e.export_save_state();
    assert!(text.starts_with("47425357 01".replace(' ', "").as_str()));
    let mut m = other_machine(&busy_rom(), 1);
    m.set_audio_sample_rate(48000.0);
    assert!(m.import_save_state(&text));
    // 取樣率是喇叭那邊決定的，跟存檔無關
    m.consume_audio_samples();
    let before = m.now;
    m.frame();
    let want = (m.now - before) as f64 * 48000.0 / 4_194_304.0;
    assert!((m.get_audio_buffer_len() as f64 - want).abs() < 2.0);
    for bad in ["", "4", "zz", &text[1..], &text[..9]] {
        assert!(!m.import_save_state(bad));
    }
}

#[test]
fn a_save_for_another_ram_size_keeps_this_ram() {
    let mut small = busy_rom();
    small[0x149] = 2;
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&small));
    e.cartridge.ram.fill(0x33);
    assert!(e.import_state_binary(&busy_machine().export_state_binary()));
    assert_eq!(e.cartridge.ram, vec![0x33; 0x2000]);
}
