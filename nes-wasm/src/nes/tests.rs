// ============================================================
// FC 核心的測試
// ============================================================
// 正確答案來自 https://www.nesdev.org/wiki ，不是從程式抄過來的。
// 卡帶都是在這裡拼出來的小程式，不需要任何遊戲檔。
//
// 網路上公開的測試程式用 `public_test_programs` 跑（平常略過，要自己下載）。
// ============================================================

use super::apu::{Apu, NEVER};
use super::cartridge::Cartridge;
use super::cpu::{Cpu, B, C, I, N, V, Z};
use super::mappers::{Chip, Mapper, MirrorMode};
use super::ppu::{Ppu, PALETTE, PRE_LINE};
use super::Emulator;

const NOP: u8 = 0xEA;
/// 小卡帶的中斷會跳到這裡，兩個地方都是 NOP、RTI。
const NMI_HANDLER: u16 = 0x9000;
const IRQ_HANDLER: u16 = 0xA000;

/// 小卡帶：`code` 從 $8000 開始執行，其他地方都是 NOP。圖案有幾塊寫 0 就是用 RAM。
pub(super) fn cart(mapper: u8, prg: u8, chr: u8, code: &[u8]) -> Vec<u8> {
    let end = 16 + prg as usize * 0x4000;
    let mut rom = vec![b'N', b'E', b'S', 0x1A, prg, chr, mapper << 4, mapper & 0xF0];
    rom.resize(16, 0);
    rom.resize(end, NOP);
    rom.resize(end + chr as usize * 0x2000, 0);
    rom[16..16 + code.len()].copy_from_slice(code);
    for handler in [NMI_HANDLER, IRQ_HANDLER] { rom[16 + (handler & 0x3FFF) as usize + 1] = 0x40; }
    rom[end - 6..end].copy_from_slice(&[0x00, 0x90, 0x00, 0x80, 0x00, 0xA0]);
    rom
}

pub(super) fn boot(rom: &[u8]) -> Emulator {
    let mut nes = Emulator::new();
    assert!(nes.load_rom(rom));
    nes
}

/// 執行一條指令（要進中斷的話先進去），回傳用了幾個週期。
fn step(nes: &mut Emulator) -> u64 {
    let from = nes.cycle;
    if nes.cycle >= nes.check_at { nes.check(); }
    nes.step();
    nes.cycle - from
}

/// 往下執行到進了中斷：去了哪裡、會回到哪裡、推進堆疊的旗標。
fn until_interrupt(nes: &mut Emulator, instructions: u32) -> Option<(u16, u16, u8)> {
    for _ in 0..instructions {
        if nes.cycle >= nes.check_at { nes.check(); }
        if matches!(nes.cpu.pc, NMI_HANDLER | IRQ_HANDLER) {
            let pushed = |depth: u8| nes.bus.ram[0x100 | nes.cpu.sp.wrapping_add(depth) as usize];
            return Some((nes.cpu.pc, u16::from_le_bytes([pushed(2), pushed(3)]), pushed(1)));
        }
        nes.step();
    }
    None
}

pub(super) struct Random(pub u64);

impl Random {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub fn below(&mut self, limit: u64) -> u64 { self.next() % limit }
    pub fn byte(&mut self) -> u8 { self.next() as u8 }
    fn bytes(&mut self, count: usize) -> Vec<u8> { (0..count).map(|_| self.byte()).collect() }
}

// ============================================================
// 處理器
// ============================================================

/// 每條指令幾個週期：不跨頁、不跳。0 是會當機的指令。
const CYCLES: [u8; 256] = [
    7, 6, 0, 8, 3, 3, 5, 5, 3, 2, 2, 2, 4, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
    6, 6, 0, 8, 3, 3, 5, 5, 4, 2, 2, 2, 4, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
    6, 6, 0, 8, 3, 3, 5, 5, 3, 2, 2, 2, 3, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
    6, 6, 0, 8, 3, 3, 5, 5, 4, 2, 2, 2, 5, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
    2, 6, 2, 6, 3, 3, 3, 3, 2, 2, 2, 2, 4, 4, 4, 4,  2, 6, 0, 6, 4, 4, 4, 4, 2, 5, 2, 5, 5, 5, 5, 5,
    2, 6, 2, 6, 3, 3, 3, 3, 2, 2, 2, 2, 4, 4, 4, 4,  2, 5, 0, 5, 4, 4, 4, 4, 2, 4, 2, 4, 4, 4, 4, 4,
    2, 6, 2, 8, 3, 3, 5, 5, 2, 2, 2, 2, 4, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
    2, 6, 2, 8, 3, 3, 5, 5, 2, 2, 2, 2, 4, 4, 6, 6,  2, 5, 0, 8, 4, 4, 6, 6, 2, 4, 2, 7, 4, 4, 7, 7,
];

#[test]
fn instructions_take_the_documented_number_of_cycles() {
    let mut nes = boot(&cart(0, 1, 0, &[]));
    for opcode in 0..=255u8 {
        let expected = CYCLES[opcode as usize] as u64;
        if expected == 0 { continue; }
        let branch = opcode & 0x1F == 0x10;
        for crossing in [false, true] {
            // 指令放在 RAM 裡。運算元加上索引 1 之後，跨頁的那一次會從 $02FF 變成 $0300
            nes.bus.ram.fill(0);
            nes.bus.ram[..2].copy_from_slice(&[0x02, 0x03]);
            nes.bus.ram[0x10..0x13].copy_from_slice(&[0x10, 0x03, 0x03]);
            nes.bus.ram[0xFF] = 0xFF;
            let operand = if crossing && !branch { [0xFF, 0x02] } else { [0x10, 0x03] };
            nes.bus.ram[0x200..0x203].copy_from_slice(&[opcode, operand[0], operand[1]]);
            // 跳躍指令：旗標設成不會跳
            let flag = [N, V, C, Z][opcode as usize >> 6];
            let status = if branch && opcode & 0x20 == 0 { flag } else { 0 };
            nes.cpu = Cpu { a: 0, x: 1, y: 1, sp: 0xFD, pc: 0x200, status: 0x20 | I | status };
            // 跨頁要多一個週期的只有「讀」的指令；寫的和改記憶體的本來就算進去了
            let slower = match opcode {
                0x9D | 0x99 | 0x91 => false,
                0xBC | 0xBE | 0xBF | 0xBB | 0xB3 | 0x1C | 0x3C | 0x5C | 0x7C | 0xDC | 0xFC => true,
                _ => matches!(opcode & 0x1F, 0x11 | 0x19 | 0x1D),
            };
            assert_eq!(step(&mut nes), expected + (crossing && slower) as u64, "指令 {opcode:02X}，跨頁 {crossing}");
        }
    }

    // 跳了多一個週期，跳到別的頁再多一個
    for (at, offset, cycles) in [(0x200, 0x10, 3), (0x280, 0x7F, 4), (0x200, 0x80, 4)] {
        nes.bus.ram[at..at + 2].copy_from_slice(&[0xD0, offset]);
        nes.cpu.pc = at as u16;
        nes.cpu.status = 0x20 | I;
        assert_eq!(step(&mut nes), cycles);
        assert_eq!(nes.cpu.pc, (at as u16 + 2).wrapping_add(offset as i8 as u16));
    }
}

/// 中斷要不要進來，看的是指令倒數第二個週期結束時的樣子；跳躍指令另外有規定。
#[test]
fn interrupts_are_polled_at_the_right_cycle() {
    // 在指令的第 `delay` 個週期（從 0 數）拉起 IRQ 線，會在哪裡停下來
    let returns_to = |at: u16, code: &[u8], delay: u64| {
        let mut program = vec![NOP; (at - 0x8000) as usize];
        program[0] = 0x58; // CLI
        program.extend(code);
        let mut nes = boot(&cart(0, 1, 0, &program));
        while nes.cpu.pc != at { step(&mut nes); }
        nes.mapper_irq_at = nes.cycle + delay;
        nes.check_at = 0;
        until_interrupt(&mut nes, 9).unwrap().1
    };
    let cases: [(&str, u16, &[u8], [u16; 4]); 5] = [
        ("NOP", 0x8004, &[NOP], [0x8005, 0x8006, 0x8006, 0x8007]),
        ("LDA $0300", 0x8004, &[0xAD, 0x00, 0x03], [0x8007, 0x8007, 0x8007, 0x8008]),
        ("沒有跳的 BEQ", 0x8004, &[0xF0, 0x00], [0x8006, 0x8007, 0x8007, 0x8008]),
        // 跳到同一頁：第一個週期之後才拉起來的，要再等一條指令
        ("BNE", 0x8004, &[0xD0, 0x00], [0x8006, 0x8007, 0x8007, 0x8007]),
        // 跳到別的頁：和一般的指令一樣，倒數第二個週期會再看一次
        ("跨頁的 BNE", 0x80F8, &[0xD0, 0x20], [0x811A, 0x811A, 0x811A, 0x811B]),
    ];
    for (name, at, code, expected) in cases {
        let found = [0, 1, 2, 3].map(|delay| returns_to(at, code, delay));
        assert_eq!(found, expected, "{name}");
    }
}

/// CLI、SEI、PLP 改了 I 之後，要再過一條指令才算數；RTI 馬上算數。
#[test]
fn changing_the_interrupt_flag_takes_effect_one_instruction_late() {
    let cases: [(&str, &[u8], u16, bool); 4] = [
        ("CLI", &[NOP, 0x58, NOP, NOP], 0x8003, false),
        ("CLI 之後馬上 SEI", &[NOP, 0x58, 0x78, NOP], 0x8003, true),
        ("PLP", &[NOP, 0x28, NOP, NOP], 0x8003, false),
        ("RTI", &[NOP, 0x40, NOP, NOP], 0x8050, false),
    ];
    for (name, code, returns_to, masked) in cases {
        let mut nes = boot(&cart(0, 1, 0, code));
        // 給 PLP 和 RTI 用的堆疊：旗標全部是 0，回到 $8050
        nes.bus.ram[0x1FE] = 0;
        nes.bus.ram[0x1FF] = 0x50;
        nes.bus.ram[0x100] = 0x80;
        nes.mapper_irq_at = nes.cycle;
        nes.check_at = 0;
        let (handler, back, status) = until_interrupt(&mut nes, 9).unwrap();
        assert_eq!((handler, back, status & I != 0, status & B), (IRQ_HANDLER, returns_to, masked, 0), "{name}");
    }
}

/// BRK 做到一半來了 NMI，會改去 NMI 的位址；再晚一點就先做完 BRK 的第一條指令。
#[test]
fn an_early_nmi_takes_over_a_brk() {
    for delay in 0..7 {
        let mut nes = boot(&cart(0, 1, 0, &[NOP, NOP, 0x00]));
        step(&mut nes);
        step(&mut nes);
        nes.nmi_at = nes.cycle + delay;
        nes.check_at = 0;
        nes.step();
        assert_eq!(nes.cpu.pc, if delay < 4 { NMI_HANDLER } else { IRQ_HANDLER }, "第 {delay} 個週期");
        let status = nes.bus.ram[0x100 | nes.cpu.sp.wrapping_add(1) as usize];
        assert_ne!(status & B, 0, "推進堆疊的還是 BRK");
        if delay >= 4 {
            nes.step();
            assert_eq!(until_interrupt(&mut nes, 3).map(|(handler, back, _)| (handler, back)), Some((NMI_HANDLER, IRQ_HANDLER + 1)));
        }
    }
}

/// 讀 $2002 的時間和 VBlank 剛好碰在一起：早一點讀會讓旗標整格都不出現，同時或晚一點讀會吃掉 NMI。
#[test]
fn reading_the_status_around_vblank_hides_the_flag_or_the_nmi() {
    // 讀的時候，畫面晶片下一個要走的是第 241 條線的第幾點（旗標在走第 1 點時設定）
    for (dot, flag, nmi) in [(0, false, true), (1, false, false), (2, true, false), (3, true, false), (4, true, true)] {
        let mut nes = boot(&cart(0, 1, 0, &[NOP, 0xAD, 0x02, 0x20]));
        step(&mut nes);
        // LDA $2002 的第四個週期才讀，那時畫面又走了 10 點
        nes.ppu.ctrl = 0x80;
        (nes.ppu.line, nes.ppu.dot, nes.ppu.clock) = (240, 331 + dot, nes.cycle * 3);
        nes.replan();
        step(&mut nes);
        assert_eq!(nes.cpu.a & 0x80 != 0, flag, "第 {dot} 點的旗標");
        assert_eq!(until_interrupt(&mut nes, 10).is_some(), nmi, "第 {dot} 點的 NMI");
    }
}

/// VBlank 旗標還亮著的時候打開 NMI，下一條指令做完就會進來。
#[test]
fn enabling_nmi_during_vblank_fires_after_one_more_instruction() {
    let mut nes = boot(&cart(0, 1, 0, &[0xA9, 0x80, 0x8D, 0x00, 0x20, NOP, NOP]));
    (nes.ppu.line, nes.ppu.status, nes.ppu.clock) = (245, 0x80, nes.cycle * 3);
    assert_eq!(until_interrupt(&mut nes, 9).map(|(handler, back, _)| (handler, back)), Some((NMI_HANDLER, 0x8006)));
}

// ============================================================
// DMA
// ============================================================

#[test]
fn sprite_dma_stops_the_processor_for_513_or_514_cycles() {
    let mut stops = [0, 1].map(|odd| {
        // LDA $00 用掉 3 個週期，讓寫入落在另一種週期上
        let mut code = vec![0xA5, 0x00];
        code.truncate(odd * 2);
        code.extend([0xA9, 0x05, 0x8D, 0x03, 0x20, 0xA9, 0x02, 0x8D, 0x14, 0x40, NOP]);
        let mut nes = boot(&cart(0, 1, 0, &code));
        for index in 0..256 { nes.bus.ram[0x200 + index] = index as u8; }
        for _ in 0..4 + odd { step(&mut nes); }
        let stop = step(&mut nes) - 2;
        // 從精靈位址 5 開始放，放到底就繞回來
        assert_eq!((nes.ppu.oam[5], nes.ppu.oam[255], nes.ppu.oam[4]), (0, 250, 255));
        assert_eq!(nes.ppu.oam_addr, 5);
        stop
    });
    stops.sort();
    assert_eq!(stops, [513, 514]);
}

/// 取樣聲道搬資料：打開後的第一次停 3 個週期，之後每次停 4 個。
#[test]
fn sample_dma_stops_the_processor_for_three_then_four_cycles() {
    let mut nes = boot(&cart(0, 1, 0, &[0x4C, 0x00, 0x80])); // 一直跳回自己，每次 3 個週期
    for (register, value) in [(0x4010, 0x0F), (0x4012, 0x00), (0x4013, 0x01), (0x4015, 0x10)] { nes.wr(register, value); }
    let (from, mut jumps) = (nes.cycle, 0);
    while nes.apu.dmc.left > 0 {
        step(&mut nes);
        jumps += 1;
    }
    assert_eq!(nes.cycle - from - jumps * 3, 3 + 16 * 4, "總共 17 個位元組");
}

/// 讀控制器時剛好碰上取樣 DMA：控制器會多看到一次讀取，少掉一個按鍵。很多遊戲因此讀兩遍來核對。
#[test]
fn sample_dma_during_a_pad_read_skips_a_button() {
    for (dma, first_bit) in [(false, 0), (true, 1)] {
        let mut nes = boot(&cart(0, 1, 0, &[NOP, 0xAD, 0x16, 0x40]));
        nes.set_button(0, 1, true); // 只按著 B，它是第二個被讀的
        nes.ctrl1.write(1);
        nes.ctrl1.write(0);
        step(&mut nes);
        if dma {
            nes.apu.dmc.left = 1;
            nes.apu.dmc.request = nes.cycle + 3;
            nes.update_halt();
        }
        step(&mut nes);
        assert_eq!(nes.cpu.a & 1, first_bit);
    }
}

// ============================================================
// 畫面
// ============================================================

/// 開著畫面時每隔一格少一點，關著就不會。
#[test]
fn every_other_frame_is_one_dot_shorter() {
    for (mask, expected) in [(0x00, [89342, 89342, 89342, 89342]), (0x08, [89341, 89342, 89341, 89342])] {
        let mut nes = boot(&cart(0, 1, 0, &[0xA9, mask, 0x8D, 0x01, 0x20, 0x4C, 0x05, 0x80]));
        nes.frame();
        nes.frame();
        let mut last = nes.ppu.clock;
        let mut lengths = [0; 4].map(|_| {
            nes.frame();
            assert_eq!((nes.ppu.line, nes.ppu.dot), (240, 0));
            nes.ppu.clock - std::mem::replace(&mut last, nes.ppu.clock)
        });
        if mask != 0 && lengths[0] == 89342 { lengths.rotate_left(1); }
        assert_eq!(lengths, expected);
    }
}

/// 內容全是亂數的畫面晶片。
fn random_ppu(random: &mut Random) -> Ppu {
    let mut ppu = Ppu::new();
    ppu.set_chr(&random.bytes(0x2000));
    let mut banks = [0; 12];
    for (slot, bank) in banks.iter_mut().enumerate() {
        *bank = if slot < 8 { slot as u32 } else { super::mappers::SCREEN | random.below(2) as u32 };
    }
    ppu.set_windows(ppu.windows(&banks), 0xFF);
    ppu.nametable_mut().copy_from_slice(&random.bytes(0x1000));
    ppu.palette = random.bytes(32).try_into().unwrap();
    ppu.palette.iter_mut().for_each(|color| *color &= 0x3F);
    ppu.oam = random.bytes(256).try_into().unwrap();
    // 有一半的時候讓精靈擠在一起，才會常常碰到「一條線太多個」
    if random.below(2) == 0 { ppu.oam.iter_mut().step_by(4).for_each(|y| *y = *y % 24 + 40); }
    ppu
}

/// 平常一整條線一次畫完；不管暫存器和內容是什麼、中途改了什麼，都要和一點一點走的結果完全一樣。
/// 順便檢查：算出來的「下次 A12 升起最早是什麼時候」絕對不能比真的晚，晚了 MMC3 的掃描線中斷就會漏掉。
#[test]
fn whole_lines_match_the_dot_by_dot_path() {
    // 改了畫圖的部分之後，可以用 FC_ROUNDS=3000 多跑一些
    let rounds = std::env::var("FC_ROUNDS").map_or(24, |rounds| rounds.parse().unwrap());
    let mut random = Random(0x1234_5678_9ABC_DEF1);
    for round in 0..rounds {
        let mut fast = random_ppu(&mut random);
        fast.watch_a12 = round % 3 != 0;
        let mut slow = fast.clone();
        slow.always_dots = true;
        let mut clock = 0;
        let busy = random.below(3) * 6;
        for event in 0..600 {
            clock += match random.below(8) { 0 => random.below(4) + 1, 1..=3 => random.below(341), _ => 341 * (1 + random.below(12)) };
            // 讓 $2001 大多時候是開著的
            let change = random.below(20);
            if event < 4 || change < busy {
                let register = if event < 4 { [0, 1, 5, 5][event] } else { [0, 1, 1, 3, 4, 5, 5, 6, 6, 7][random.below(10) as usize] };
                let value = if register == 1 && random.below(4) > 0 { random.byte() | 0x18 } else { random.byte() };
                fast.write(register, value, clock);
                slow.write(register, value, clock);
            } else if change < busy + 4 {
                let register = [2, 2, 4, 7][random.below(4) as usize];
                assert_eq!(fast.read(register, clock), slow.read(register, clock), "第 {round} 輪第 {event} 次讀 $200{register}");
            }
            clock += 3;
            fast.run_to(clock);
            slow.run_to(clock);
            let same = bincode::serialize(&fast.fields()).unwrap() == bincode::serialize(&slow.fields()).unwrap();
            assert!(same, "第 {round} 輪第 {event} 次之後的狀態不同（第 {} 線第 {} 點）", fast.line, fast.dot);
            assert_eq!((fast.vblank_at, &fast.a12_rises), (slow.vblank_at, &slow.a12_rises), "第 {round} 輪第 {event} 次");
            assert!(fast.chr() == slow.chr() && fast.nametable() == slow.nametable());
            fast.a12_rises.clear();
            slow.a12_rises.clear();

            if fast.watch_a12 && random.below(12) == 0 {
                let count = 1 + random.below(20) as usize;
                let promised = fast.next_a12_rise(count as u32);
                let mut future = slow.clone();
                future.run_to(clock + 341 * 24);
                if let Some(&at) = future.a12_rises.get(count - 1) {
                    assert!(promised <= at, "第 {round} 輪第 {event} 次：說好 {promised}，其實是 {at}");
                }
            }
        }
        assert!(fast.frame_buffer == slow.frame_buffer, "第 {round} 輪的畫面不同");
    }
}

/// 放一個 8×8 全滿的精靈和全滿的背景，看什麼時候碰到。
fn sprite_zero_hit(x: u8, background: u8, mask: u8) -> Option<(i16, u16)> {
    let mut ppu = Ppu::new();
    let mut patterns = vec![0; 0x2000];
    patterns[0x10..0x18].fill(0xFF);
    ppu.set_chr(&patterns);
    ppu.set_windows(ppu.windows(&[0, 1, 2, 3, 4, 5, 6, 7, 1 << 20, 1 << 20, 1 << 20, 1 << 20]), 0);
    ppu.nametable_mut()[..0x3C0].fill(background);
    ppu.oam.fill(0xFF);
    ppu.oam[..4].copy_from_slice(&[20, 1, 0, x]);
    ppu.write(1, mask, 1);
    while ppu.line < 240 {
        ppu.run_to(ppu.clock + 1);
        if ppu.status & 0x40 != 0 { return Some((ppu.line, ppu.dot)); }
    }
    None
}

#[test]
fn sprite_zero_hits_where_the_pixels_meet() {
    // Y 是 20 的精靈從第 21 條線開始畫；第 x 個點在第 x+1 點輸出，再過一點旗標才看得到
    assert_eq!(sprite_zero_hit(100, 1, 0x1E), Some((21, 103)));
    assert_eq!(sprite_zero_hit(0, 1, 0x1E), Some((21, 3)));
    assert_eq!(sprite_zero_hit(4, 1, 0x18), Some((21, 11)), "最左邊 8 點遮住時，從第 8 個點才算");
    assert_eq!(sprite_zero_hit(0, 1, 0x18), None, "整個都被遮住");
    assert_eq!(sprite_zero_hit(255, 1, 0x1E), None, "最右邊那一點不算");
    assert_eq!(sprite_zero_hit(100, 0, 0x1E), None, "背景是透明的");
    assert_eq!(sprite_zero_hit(100, 1, 0x16), None, "只開精靈");
}

/// 一條線最多八個精靈，編號小的留下來。
#[test]
fn only_eight_sprites_fit_on_a_line() {
    let mut ppu = Ppu::new();
    let mut patterns = vec![0; 0x2000];
    patterns[0x10..0x18].fill(0xFF);
    ppu.set_chr(&patterns);
    ppu.oam.fill(0xFF);
    for index in 0..10 { ppu.oam[index * 4..index * 4 + 4].copy_from_slice(&[50, 1, 0, 20 * index as u8 + 8]); }
    ppu.palette = [0x0F; 32];
    ppu.palette[17] = 0x30;
    ppu.write(1, 0x1E, 1);
    ppu.run_to(341 * 60);
    let shown = |x: usize| ppu.frame_buffer[(51 * 256 + x) * 4] != 0;
    assert_eq!([0, 1, 6, 7, 8, 9].map(|index| shown(20 * index + 10)), [true, true, true, true, false, false]);
    assert_ne!(ppu.status & 0x20, 0, "太多的旗標");
}

/// 太久沒有人用的匯流排，剩下的值會消失；MMC3 遊戲和測試程式會讀到它。
#[test]
fn values_left_on_the_bus_fade_away() {
    let mut ppu = Ppu::new();
    ppu.write(1, 0xA5, 100);
    assert_eq!(ppu.read(0, 200), 0xA5);
    // $2002 只換掉上面三個位元
    assert_eq!(ppu.read(2, 300) & 0x1F, 0x05);
    assert_eq!(ppu.read(0, 5_400_000), 0, "一秒之後");
}

// ============================================================
// 修改層、翻譯用的紀錄
// ============================================================

fn poke_vram(ppu: &mut Ppu, address: u16, value: u8) {
    let clock = ppu.clock + 3;
    ppu.write(6, (address >> 8) as u8, clock);
    ppu.write(6, address as u8, clock + 3);
    ppu.write(7, value, clock + 6);
}

#[test]
fn pattern_overlays_change_what_is_drawn_but_not_the_cartridge() {
    let mut ppu = Ppu::new();
    ppu.set_chr(&[0x11; 0x2000]);
    ppu.set_windows(ppu.windows(&[0, 1, 2, 3, 4, 5, 6, 7, 1 << 20, (1 << 20) + 1, 1 << 20, (1 << 20) + 1]), 0);
    ppu.install_chr_overlays(&[(0, 0x22)]);
    assert_eq!((ppu.get(0), ppu.get(1), ppu.chr()[0]), (0x22, 0x11, 0x11));

    // 有的字型只在畫面上寫著特定的字、又正在看那一頁時才換
    ppu.install_conditional_chr_overlay_pages(vec![(0x2269, 0x80, true, vec![(0, 0x33)])]);
    assert_eq!(ppu.get(0), 0x22);
    poke_vram(&mut ppu, 0x2269, 0x80);
    assert_eq!(ppu.get(0), 0x33);
    let clock = ppu.clock;
    ppu.write(0, 0x01, clock + 3);
    assert_eq!(ppu.get(0), 0x22, "看的是另一頁");
    ppu.write(0, 0x00, clock + 6);
    assert_eq!(ppu.get(0), 0x33);
    poke_vram(&mut ppu, 0x2269, 0x00);
    assert_eq!(ppu.get(0), 0x22);

    ppu.clear_chr_overlays();
    assert_eq!(ppu.get(0), 0x11);
}

/// 圖案是 RAM 的卡帶，蓋上修改層之後遊戲照樣可以改圖案，拿掉修改層就看得到。
#[test]
fn writes_go_under_the_pattern_overlay() {
    let mut ppu = Ppu::new();
    ppu.set_chr(&[0; 0x2000]);
    ppu.set_windows(ppu.windows(&[0, 1, 2, 3, 4, 5, 6, 7, 1 << 20, 1 << 20, 1 << 20, 1 << 20]), 0xFF);
    ppu.install_chr_overlays(&[(5, 0x77)]);
    poke_vram(&mut ppu, 5, 0x12);
    poke_vram(&mut ppu, 6, 0x34);
    assert_eq!((ppu.get(5), ppu.get(6), ppu.chr()[5]), (0x77, 0x34, 0x12));
    ppu.clear_chr_overlays();
    assert_eq!(ppu.get(5), 0x12);
}

/// PPU 送出去的不是紅綠藍，是一段 12 拍的電壓：高低各半是顏色，從哪一拍開始高是色相。
/// 電壓照文件；黑是 $1D、白是 $20。色相、飽和度每台電視不同，調到和文件上日本機的那張表最接近。
#[test]
fn colors_come_from_the_signal() {
    const LOW: [f64; 4] = [228.0, 312.0, 552.0, 880.0];
    const HIGH: [f64; 4] = [616.0, 840.0, 1100.0, 1100.0];
    for (index, &color) in PALETTE.iter().enumerate() {
        let (hue, level) = (index & 15, index >> 4);
        let (mut y, mut u, mut v) = (0.0, 0.0, 0.0);
        for beat in 0..12 {
            let voltage = match hue {
                0 => HIGH[level],
                1..=12 if (hue + beat) % 12 < 6 => HIGH[level],
                1..=13 => LOW[level],
                _ => LOW[1],
            };
            let signal = (voltage - LOW[1]) / (HIGH[2] - LOW[1]) / 12.0;
            // 越亮的顏色，色相偏得越多
            let (sin, cos) = (12.5 - 5.5 * level as f64 - 30.0 * beat as f64).to_radians().sin_cos();
            y += signal;
            u += signal * cos * 2.0 * 0.76;
            v += signal * sin * 2.0 * 0.76;
        }
        let [r, g, b] = [y + 1.139_883 * v, y - 0.394_642 * u - 0.580_622 * v, y + 2.032_062 * u].map(|part| (part * 255.0).round().clamp(0.0, 255.0) as u8);
        assert_eq!(color, (r, g, b), "${index:02X}");
    }
}

/// 翻譯靠這份紀錄知道畫面上每一點的字是從哪一格來的、那一格寫過幾次。
#[test]
fn text_record_points_every_pixel_at_its_cell() {
    for scroll in [0u8, 3] {
        let mut ppu = Ppu::new();
        ppu.set_chr(&[0xFF; 0x2000]);
        ppu.set_windows(ppu.windows(&[0, 1, 2, 3, 4, 5, 6, 7, 1 << 20, (1 << 20) + 1, 1 << 20, (1 << 20) + 1]), 0);
        ppu.palette[..4].copy_from_slice(&[0x0F, 0x01, 0x02, 0x30]);
        ppu.set_text_provenance(true);
        let cell = ppu.text_nametable_index(0x2000 + 32 * 3 + 7);
        let next = ppu.text_next_write_generation(cell);
        poke_vram(&mut ppu, 0x2000 + 32 * 3 + 7, 26);
        assert_eq!(ppu.text_next_write_generation(cell), next + 1, "同一格再寫一次也要算");
        let clock = ppu.clock;
        for (register, value) in [(6, 0), (6, 0), (5, scroll), (5, 0), (1, 0x0A)] { ppu.write(register, value, clock + 3); }
        // 第一格是從中間開始畫的，看第二格
        for _ in 0..2 {
            ppu.run_to(ppu.pre_line_end());
            ppu.run_to(ppu.picture_end());
        }

        for (x, y) in [(0, 0), (60, 24), (60, 31), (255, 239)] {
            let expected = (y / 8 * 32 + (x + scroll as usize) / 8) as u16 + 1;
            // 捲過去的最後一塊在右邊那一頁
            let expected = if x + scroll as usize > 255 { 0x400 + (y / 8 * 32) as u16 + 1 } else { expected };
            assert_eq!(ppu.text_provenance[y * 256 + x] & 0x0FFF, expected, "捲 {scroll}，({x}, {y})");
        }
        let [seen, pattern, backdrop, ink] = ppu.text_frame_metadata[cell * 4..cell * 4 + 4].try_into().unwrap();
        assert_eq!(ppu.text_fetched_cells[cell], seen);
        assert_eq!((seen & 0xFF, seen >> 8), (26, next), "字的編號和第幾次寫入");
        assert_eq!(pattern, 26 * 16 + 1, "字型在卡帶的哪裡");
        assert_eq!((backdrop, ink), (1, 0xFFFFFF + 1), "背景色和字的顏色");
        ppu.clear_text_provenance();
        assert!(ppu.text_fetched_cells.iter().all(|&seen| seen == 0));
    }
}

fn profile_json(rom: &[u8], expected: u8) -> String {
    format!(r#"{{
        "schemaVersion": 1, "id": "test-profile",
        "game": {{"sha256": "{}", "mapper": 0}},
        "prgReadOverlays": [{{"id": "program-byte", "offset": 0, "expectedOriginal": {expected}, "value": 169}}],
        "chrReadOverlays": [{{"id": "font-byte", "offset": 0, "expectedOriginal": 0, "value": 255}}],
        "memoryWrites": [
            {{"id": "reset-value", "space": "cpuRam", "address": 16, "value": 51, "apply": "reset"}},
            {{"id": "frame-value", "space": "prgRam", "address": 24576, "value": 68, "apply": "frame"}}
        ]
    }}"#, super::game_profile::sha256_hex(rom))
}

#[test]
fn profiles_change_reads_and_write_memory_on_time() {
    let rom = cart(0, 1, 1, &[NOP]);
    let mut nes = boot(&rom);
    assert!(nes.load_game_profile(&profile_json(&rom, 0x00)).is_err(), "原本的內容不對就不能用");
    assert_eq!((nes.active_game_profile_id(), nes.cartridge.program(0x8000)), ("", NOP));

    nes.load_game_profile(&profile_json(&rom, NOP)).unwrap();
    assert_eq!(nes.active_game_profile_id(), "test-profile");
    assert_eq!((nes.cartridge.program(0x8000), nes.cartridge.prg_rom[0], nes.ppu.get(0)), (0xA9, NOP, 0xFF));
    assert_eq!((nes.bus.ram[0x10], nes.cartridge.prg_ram[0]), (0x33, 0));
    nes.frame();
    assert_eq!(nes.cartridge.read_low(0x6000, 0), 0x44);

    assert!(nes.load_rom(&rom));
    assert_eq!((nes.active_game_profile_id(), nes.cartridge.program(0x8000)), ("", NOP));
}

// ============================================================
// 卡帶
// ============================================================

/// 看得懂的每一種晶片，標頭寫的編號。
const MAPPERS: [u8; 34] = [
    0, 1, 2, 3, 4, 7, 11, 15, 16, 19, 22, 23, 24, 26, 66, 70, 71, 73, 87, 113, 115, 118, 149, 152, 155, 157, 202, 206,
    225, 227, 235, 245, 253, 255,
];

#[test]
fn reads_the_header_and_refuses_what_it_does_not_know() {
    let mut cartridge = Cartridge::new();
    for id in 0..=255 { assert_eq!(cartridge.load_rom(&cart(id, 2, 1, &[])), MAPPERS.contains(&id), "編號 {id}"); }

    let rom = cart(0, 1, 1, &[1, 2, 3]);
    assert!(!cartridge.load_rom(&rom[..rom.len() - 0x2000 - 1]), "程式不完整");
    assert!(cartridge.load_rom(&rom[..rom.len() - 100]), "圖案不完整的當成 0");
    let mut extended = rom.clone();
    extended[7] = 0x08;
    assert!(cartridge.load_rom(&extended), "NES 2.0，沒有用到新欄位");
    extended[8] = 0x10;
    assert!(!cartridge.load_rom(&extended), "NES 2.0 的 submapper");

    // 512 位元組的訓練程式放在程式前面，跳過它
    let mut trained = rom[..16].to_vec();
    trained[6] |= 4;
    trained.extend([0x99; 512]);
    trained.extend(&rom[16..]);
    assert!(cartridge.load_rom(&trained));
    assert_eq!([0x8000, 0x8001, 0xC002].map(|address| cartridge.program(address)), [1, 2, 3]);
}

/// 第幾塊程式的每個位元組都填塊的編號，這樣讀到什麼就知道現在是第幾塊。
fn numbered(mapper: u8, prg: u8, chr: u8) -> Cartridge {
    let mut rom = cart(mapper, prg, chr, &[]);
    for (bank, bytes) in rom[16..].chunks_mut(0x2000).take(prg as usize * 2).enumerate() { bytes.fill(bank as u8); }
    let mut cartridge = Cartridge::new();
    assert!(cartridge.load_rom(&rom));
    cartridge.reset();
    cartridge
}

fn programs(cartridge: &mut Cartridge) -> [u8; 4] {
    cartridge.update_windows();
    [0x8000, 0xA000, 0xC000, 0xE000].map(|address| cartridge.program(address))
}

fn mmc1(cartridge: &mut Cartridge, address: u16, value: u8) {
    for bit in 0..5 { cartridge.write_chip(address, value >> bit & 1); }
}

#[test]
fn mmc1_takes_five_writes_and_ignores_back_to_back_ones() {
    let mut cartridge = numbered(1, 8, 0);
    assert_eq!(programs(&mut cartridge), [0, 1, 14, 15]);
    mmc1(&mut cartridge, 0xE000, 3);
    assert_eq!(programs(&mut cartridge), [6, 7, 14, 15]);
    // 寫到一半最高位元是 1：前面的不算，後半固定在最後一塊
    mmc1(&mut cartridge, 0x8000, 0x08);
    assert_eq!(programs(&mut cartridge), [0, 1, 6, 7]);
    cartridge.write_chip(0x8000, 1);
    cartridge.write_chip(0x8000, 0x80);
    mmc1(&mut cartridge, 0xE000, 2);
    assert_eq!(programs(&mut cartridge), [4, 5, 14, 15]);

    // INC $E000 會連續兩個週期各寫一次（先寫原本的 $41，再寫 $42），第二次它來不及看
    let mut rom = cart(1, 8, 0, &[0xEE, 0x00, 0xE0, 0xEE, 0x00, 0xE0]);
    rom[16 + 7 * 0x4000 + 0x2000] = 0x41;
    let mut nes = boot(&rom);
    for _ in 0..2 { step(&mut nes); }
    let Mapper::Mapper1(chip) = &nes.cartridge.mapper else { panic!() };
    assert_eq!(chip.shift, 0b11100, "只收了兩個 1");
}

/// 512KB 的卡帶（勇者鬥惡龍 4）用圖案暫存器選前半還是後半。
#[test]
fn large_mmc1_cartridges_pick_a_half_with_the_pattern_register() {
    let mut cartridge = numbered(1, 32, 0);
    mmc1(&mut cartridge, 0xA000, 0x10);
    mmc1(&mut cartridge, 0xE000, 1);
    assert_eq!(programs(&mut cartridge), [34, 35, 62, 63]);
}

/// MMC3 數的是每條線一次的 A12 上升；暫存器寫 N，就在第 N 條線通知（準備線那次先把 N 放進去）。
#[test]
fn mmc3_counts_scanlines() {
    for latch in [1u8, 8, 100] {
        let mut nes = boot(&cart(4, 2, 1, &[0x4C, 0x00, 0x80]));
        nes.frame();
        for (address, value) in [(0x2000, 0x08), (0x2001, 0x18), (0xC000, latch), (0xC001, 0), (0xE001, 0)] { nes.wr(address, value); }
        assert_eq!(nes.mapper_irq_at, NEVER);
        let pre_line = nes.ppu.pre_line_end();
        nes.frame();
        nes.sync_ppu(nes.ppu.clock);
        // 精靈的圖案在 $1000，第 257-320 點讀，A12 在第 261 點升起
        let line_start = pre_line + (latch as u64 - 1) * 341;
        let dot = nes.mapper_irq_at * 3 - line_start;
        assert!((259..=265).contains(&dot), "寫 {latch} 時在第 {dot} 點");
        // 要自己關掉才會放開
        nes.wr(0xE000, 0);
        assert_eq!(nes.mapper_irq_at, NEVER);
    }
}

/// 照週期數時間的晶片：先算好的時間要剛好，一次跳過去和一個週期一個週期數要一樣。
#[test]
fn cycle_counters_can_be_skipped_ahead() {
    let mut random = Random(77);
    let chips: [(u8, &[(u16, u64)]); 5] = [
        (16, &[(0x800B, 256), (0x800C, 2), (0x800A, 1)]),
        (23, &[(0xF000, 16), (0xF001, 16), (0xF002, 8)]),
        (24, &[(0xF000, 256), (0xF001, 8)]),
        (73, &[(0x8000, 16), (0x9000, 16), (0xA000, 2), (0xC000, 8)]),
        (19, &[(0x5000, 256), (0x5800, 256)]),
    ];
    for (id, registers) in chips {
        for _ in 0..40 {
            let mut whole = Mapper::new(id, 8, 8).unwrap();
            let enable = registers.len() - 1;
            for (index, &(address, limit)) in registers.iter().enumerate() {
                let value = random.below(limit) as u8 | if index == enable { [1, 2, 2, 2, 0xF0][[16, 23, 24, 73, 19].iter().position(|&chip| chip == id).unwrap()] } else { 0 };
                whole.write(address, value);
            }
            let mut single = whole.clone();
            let due = whole.cycles_until_irq();
            assert!(due > 0 && due < 1 << 20, "編號 {id}：{due}");
            whole.run_cycles(due - 1);
            assert!(!whole.irq_line(), "編號 {id} 太早");
            whole.run_cycles(1);
            assert!(whole.irq_line(), "編號 {id} 沒有通知");
            whole.run_cycles(12_345);
            for _ in 0..due + 12_345 { single.run_cycles(1); }
            assert_eq!(bincode::serialize(&whole).unwrap(), bincode::serialize(&single).unwrap(), "編號 {id}");
        }
    }
}

/// 標頭把背景的排法寫反的遊戲照真正的卡帶，其他的照標頭。
#[test]
fn wrong_headers_do_not_decide_how_screens_are_arranged() {
    use super::boards::soldered;
    for (crc, header, real) in [
        (0x4A99_B47E, MirrorMode::Vertical, MirrorMode::Horizontal), // 五子棋
        (0x1234_5678, MirrorMode::Vertical, MirrorMode::Vertical),
        (0x1234_5678, MirrorMode::Horizontal, MirrorMode::Horizontal),
    ] { assert_eq!(soldered(crc, header), real, "{crc:08X}"); }
}

/// MMC1 可以把 $6000 的記憶體關掉，但最早期的那一版（半熟英雄）關不掉。
#[test]
fn the_first_mmc1_cannot_switch_its_memory_off() {
    for (id, seen) in [(1, 0x60), (155, 9)] {
        let mut cartridge = numbered(id, 8, 0);
        cartridge.write_low(0x6000, 9);
        mmc1(&mut cartridge, 0xE000, 0x10);
        assert_eq!(cartridge.read_low(0x6000, 0x60), seen, "編號 {id}");
        cartridge.write_low(0x6000, 3);
        mmc1(&mut cartridge, 0xE000, 0);
        assert_eq!(cartridge.read_low(0x6000, 0x60), if id == 1 { 9 } else { 3 });
    }
}

/// 伊蘇國 3：四個背景畫面各用哪一頁，看圖案編號的最高位。
#[test]
fn pattern_numbers_can_choose_the_screens() {
    let mut cartridge = numbered(118, 8, 32);
    let set = |cartridge: &mut Cartridge, bank: u8, value: u8| {
        cartridge.write_chip(0x8000, bank);
        cartridge.write_chip(0x8001, value);
        cartridge.update_windows();
        cartridge.mirror
    };
    set(&mut cartridge, 0, 0x80);
    assert_eq!(set(&mut cartridge, 1, 0x02), MirrorMode::Pages(0b0011));
    assert_eq!(set(&mut cartridge, 1, 0x82), MirrorMode::Pages(0b1111));
    cartridge.write_chip(0xA000, 0);
    assert_eq!(set(&mut cartridge, 1, 0x82), MirrorMode::Pages(0b1111), "$A000 沒有作用");
}

/// 七龍珠的進度放在一顆只有兩條線的小記憶體裡，要照它的規矩一個位元一個位元傳。
#[test]
fn serial_memory_keeps_what_it_is_told() {
    fn line(cartridge: &mut Cartridge, clock: bool, data: bool) {
        cartridge.write_chip(0x800D, (clock as u8) << 5 | (data as u8) << 6);
    }
    fn pulse(cartridge: &mut Cartridge, data: bool) -> bool {
        line(cartridge, false, data);
        line(cartridge, true, data);
        let seen = cartridge.read_low(0x6000, 0) & 0x10 != 0;
        line(cartridge, false, data);
        seen
    }
    fn start(cartridge: &mut Cartridge) { for (clock, data) in [(false, true), (true, true), (true, false), (false, false)] { line(cartridge, clock, data); } }
    fn stop(cartridge: &mut Cartridge) { for (clock, data) in [(false, false), (true, false), (true, true)] { line(cartridge, clock, data); } }
    fn send(cartridge: &mut Cartridge, byte: u8) {
        for bit in (0..8).rev() { pulse(cartridge, byte >> bit & 1 != 0); }
        assert!(!pulse(cartridge, true), "對方要回「收到」");
    }
    fn receive(cartridge: &mut Cartridge, more: bool) -> u8 {
        let byte = (0..8).fold(0, |byte, _| byte << 1 | pulse(cartridge, true) as u8);
        pulse(cartridge, !more);
        byte
    }

    let mut cartridge = numbered(157, 8, 0);
    start(&mut cartridge);
    // 從 $1E 開始寫三個：一段 8 個，寫到底會繞回 $18
    for byte in [0xA0, 0x1E, 0x11, 0x22, 0x33] { send(&mut cartridge, byte); }
    stop(&mut cartridge);
    assert_eq!((cartridge.prg_ram[0x1E], cartridge.prg_ram[0x1F], cartridge.prg_ram[0x18]), (0x11, 0x22, 0x33));

    start(&mut cartridge);
    for byte in [0xA0, 0x1E] { send(&mut cartridge, byte); }
    start(&mut cartridge);
    send(&mut cartridge, 0xA1);
    assert_eq!([true, true, false].map(|more| receive(&mut cartridge, more)), [0x11, 0x22, 0x00]);
    stop(&mut cartridge);
}

/// 沒有電池的卡帶從來沒寫過 $6000，那裡多半根本沒有記憶體，讀到的是匯流排上剩下的值。
#[test]
fn unused_cartridge_memory_reads_as_the_bus() {
    let mut cartridge = numbered(0, 1, 1);
    assert_eq!(cartridge.read_low(0x6000, 0x60), 0x60);
    cartridge.write_low(0x6001, 7);
    assert_eq!((cartridge.read_low(0x6000, 0x60), cartridge.read_low(0x6001, 0x60)), (0, 7));
    assert_eq!(cartridge.battery(), None);
    assert!(!cartridge.load_battery(&[0; 0x2000]));

    let mut rom = cart(1, 2, 0, &[]);
    rom[6] |= 2;
    assert!(cartridge.load_rom(&rom));
    assert!(cartridge.load_battery(&[5; 0x2000]) && !cartridge.load_battery(&[5; 100]));
    cartridge.reset();
    assert_eq!((cartridge.read_low(0x7FFF, 0), cartridge.battery().unwrap()[0]), (5, 5), "重新開機也還在");
}

/// 寫程式區會和那個位置的程式碰在一起，兩邊都是 1 才算 1。
#[test]
fn program_writes_collide_with_the_program_itself() {
    let mut rom = cart(149, 2, 2, &[0x57, 0xA8]);
    rom[16 + 0x8000 + 0x2000] = 0x99;
    let mut cartridge = Cartridge::new();
    assert!(cartridge.load_rom(&rom));
    cartridge.update_windows();
    for (address, value, bank) in [(0x8001, 0xA8, 8), (0x8000, 0x57, 0), (0x8001, 0x80, 8), (0x8000, 0xFF, 0)] {
        cartridge.write_chip(address, value);
        assert_eq!(cartridge.picture_banks().0[0], bank, "寫 {value:02X} 到 {address:04X}");
        assert_eq!(cartridge.mirror, MirrorMode::Horizontal, "背景的排法焊死在卡帶上，寫什麼都不變");
    }
}

// ============================================================
// 聲音
// ============================================================

/// 讓一張什麼都不做的卡帶響一秒左右，回傳聽到的頻率。
fn heard(registers: &[(u16, u8)], rate: f64) -> f64 {
    let mut nes = boot(&cart(0, 1, 0, &[0x4C, 0x00, 0x80]));
    nes.set_audio_sample_rate(rate);
    for &(register, value) in registers { nes.wr(register, value); }
    let mut samples = Vec::new();
    for frame in 0..70 {
        nes.frame();
        // 前面幾格濾波器還沒穩定
        if frame >= 10 { samples.extend_from_slice(&nes.apu.sound.buffer[..nes.apu.sound.filled]); }
        nes.consume_audio_samples();
    }
    assert!((samples.len() as f64 - rate * 60.0 * 29780.5 / super::sound::CPU_CLOCK).abs() < 3.0, "取樣有 {} 個", samples.len());
    let loudest = samples.iter().fold(0.0f32, |loudest, sample| loudest.max(sample.abs()));
    assert!(loudest > 0.05 && loudest < 1.0, "最大聲 {loudest}");
    let rises = samples.windows(2).filter(|pair| pair[0] < 0.0 && pair[1] >= 0.0).count();
    rises as f64 / (samples.len() as f64 / rate)
}

#[test]
fn channels_play_the_documented_pitch() {
    let cpu = super::sound::CPU_CLOCK;
    // 方波 16 步一圈，每兩個週期走一步；三角波 32 步一圈
    for rate in [44_100.0, 48_000.0] {
        for (registers, expected) in [
            ([(0x4015, 1), (0x4000, 0xBF), (0x4002, 253), (0x4003, 0)], cpu / 16.0 / 254.0),
            ([(0x4015, 2), (0x4004, 0xBF), (0x4006, 0xAB), (0x4007, 1)], cpu / 16.0 / 428.0),
            ([(0x4015, 4), (0x4008, 0xFF), (0x400A, 253), (0x400B, 0)], cpu / 32.0 / 254.0),
        ] {
            let found = heard(&registers, rate);
            assert!((found - expected).abs() < 1.1, "應該是 {expected:.1}，聽到 {found:.1}");
        }
    }
}

#[test]
fn noise_repeats_after_32767_or_93_steps() {
    for (register, steps, shorter) in [(0x00, 32767, 93), (0x80, 93, 31)] {
        let mut apu = Apu::new();
        apu.write(0x400E, register, 0);
        let first = apu.noise.shift;
        let after = |steps: u64| { let mut apu = apu.clone(); for part in 1..=steps { apu.run_to(1 + part * 4); } apu.noise.shift };
        assert_eq!(after(steps), first);
        assert_ne!(after(shorter), first);
    }
}

/// 格計數器：寫 $4017 之後 29,829 個週期左右亮起通知旗標，讀 $4015 就清掉；五步模式不通知。
#[test]
fn frame_counter_raises_its_flag_on_time() {
    // 寫的時候是偶數週期的話，三個週期後才重新數起；奇數是兩個
    for (written, first_seen) in [(100u64, 100 + 3 + 29_829), (101, 101 + 2 + 29_829)] {
        let mut apu = Apu::new();
        apu.write(0x4017, 0x00, written);
        let mut early = apu.clone();
        assert_eq!(early.read_status(first_seen - 1) & 0x40, 0);
        assert_eq!(apu.read_status(first_seen) & 0x40, 0x40);
        assert_eq!(apu.read_status(first_seen + 4) & 0x40, 0x40, "連續三個週期都會設定，剛清掉又亮起來");
        assert_eq!(apu.read_status(first_seen + 8) & 0x40, 0, "讀過就清掉了");
        assert_eq!(apu.irq_at(), NEVER);

        for value in [0x40, 0x80] {
            let mut quiet = Apu::new();
            quiet.write(0x4017, value, written);
            assert_eq!(quiet.read_status(100_000) & 0x40, 0);
            assert_eq!(quiet.irq_at(), NEVER);
        }
    }
}

/// 長度計數器：$4003 上面 5 個位元查表，每半格減 1，減完就沒聲音。
#[test]
fn length_counters_run_for_the_documented_time() {
    for (index, half_frames) in [(0u8, 10u64), (1, 254), (2, 20), (3, 2), (30, 32), (31, 30)] {
        let mut apu = Apu::new();
        apu.write(0x4017, 0x40, 0); // 第 3 個週期開始數，每 29,830 個週期有兩個半格
        apu.write(0x4015, 1, 10);
        apu.write(0x4003, index << 3, 11);
        let last = 3 + (half_frames - 1) / 2 * 29_830 + if half_frames % 2 == 0 { 29_829 } else { 14_913 };
        assert_eq!(apu.clone().read_status(last) & 1, 1, "編號 {index} 太早停");
        assert_eq!(apu.read_status(last + 1) & 1, 0, "編號 {index} 太晚停");
    }
}

/// 兩個方波往下滑音時差 1；往上滑到超過範圍就沒聲音。
#[test]
fn sweeps_differ_between_the_two_pulses() {
    let mut apu = Apu::new();
    apu.write(0x4017, 0x40, 0);
    apu.write(0x4015, 3, 5);
    for base in [0x4000, 0x4004] {
        for (offset, value) in [(0, 0xBF), (1, 0x89), (2, 0x00), (3, 0x01)] { apu.write(base + offset, value, 10 + base as u64 % 16 + offset as u64); }
    }
    apu.run_to(3 + 14_914);
    assert_eq!([apu.pulse[0].period, apu.pulse[1].period], [0x100 - 0x80 - 1, 0x100 - 0x80]);
    apu.write(0x4001, 0x01, 20_000);
    apu.write(0x4002, 0xFF, 20_001);
    apu.write(0x4003, 0x07, 20_002);
    assert_eq!(apu.pulse[0].output(false), 0);
}

/// 取樣聲道：每個位元加減 2，位址到底會繞回 $8000，放完可以通知處理器。
#[test]
fn samples_move_the_level_and_can_notify() {
    let mut nes = boot(&cart(0, 2, 0, &[0x4C, 0x00, 0x80]));
    nes.cartridge.prg_rom[0x4000..0x7FF0].fill(0xFF);
    nes.cartridge.clear_prg_overlays();
    for (register, value) in [(0x4010, 0x8F), (0x4011, 0x00), (0x4012, 0x00), (0x4013, 0x00), (0x4015, 0x10)] { nes.wr(register, value); }
    assert_eq!(nes.apu.dmc_address(), 0xC000);
    for _ in 0..600 { step(&mut nes); }
    nes.apu.run_to(nes.cycle);
    assert_eq!(nes.apu.dmc.level, 16, "一個位元組全是 1：加了 8 次");
    assert_ne!(nes.apu.irq_at(), NEVER);
    let status = nes.apu.read_status(nes.cycle);
    assert_eq!(status & 0x90, 0x80, "放完了，通知亮著");
    nes.wr(0x4015, 0);
    assert_eq!(nes.apu.irq_at(), NEVER);

    nes.apu.dmc.address = 0xFFFF;
    nes.apu.dmc.left = 2;
    nes.apu.dmc_byte(0, nes.cycle);
    assert_eq!(nes.apu.dmc_address(), 0x8000);
}

/// 不要聲音時只是不輸出，遊戲跑起來要完全一樣。
#[test]
fn muting_does_not_change_the_game() {
    let mut random = Random(5);
    for id in [0, 4, 19, 24] {
        let rom = random_program(id, &mut random);
        let (mut loud, mut quiet) = (boot(&rom), boot(&rom));
        quiet.audio_enabled = false;
        for _ in 0..20 {
            loud.frame();
            quiet.frame();
            assert_eq!(quiet.get_audio_buffer_len(), 0);
            loud.consume_audio_samples();
        }
        assert!(loud.export_rewind_state() == quiet.export_rewind_state(), "編號 {id}");
    }
}

// ============================================================
// 存檔
// ============================================================

/// 內容幾乎是亂數的卡帶，多放一些寫暫存器的指令，畫面、聲音和晶片才會真的動起來。
fn random_program(mapper: u8, random: &mut Random) -> Vec<u8> {
    let (prg, chr) = ([2, 4, 8, 16][random.below(4) as usize], [0, 1, 2, 16][random.below(4) as usize]);
    let mut rom = cart(mapper, prg, chr, &[]);
    rom[6] |= random.byte() & 0x0B;
    let end = 16 + prg as usize * 0x4000 - 6;
    let mut at = 16;
    while at < end {
        let register = match random.below(6) {
            0 => 0x2000 + random.below(8),
            1 => 0x4000 + random.below(0x18),
            2 | 3 => 0x8000 + random.below(0x8000),
            4 => 0x6000 + random.below(0x2000),
            _ => 0x4100 + random.below(0x1F00),
        } as u16;
        let [low, high] = register.to_le_bytes();
        let piece = match random.below(6) {
            0..=2 => vec![0xA9, random.byte(), 0x8D, low, high],
            3 => vec![[0xAD, 0x2C, 0xEE, 0x9D, 0x8E][random.below(5) as usize], low, high],
            4 => vec![0x4C, random.byte(), 0x80 | random.byte()],
            _ => vec![random.byte()],
        };
        for byte in piece { if at < end { rom[at] = byte; at += 1; } }
    }
    let from = rom.len() - chr as usize * 0x2000;
    let pictures = random.bytes(rom.len() - from);
    rom[from..].copy_from_slice(&pictures);
    rom
}

/// 每一種卡帶：存檔放進另一台剛開機的機器，之後的每一格都要和原本那台一樣。亂寫暫存器也不能當掉。
#[test]
fn a_save_continues_the_same_on_another_machine() {
    let mut random = Random(0xFACE_FEED);
    for id in MAPPERS {
        let rom = random_program(id, &mut random);
        let mut first = boot(&rom);
        let mut second = boot(&rom);
        for frame in 0..12 {
            first.set_button(0, frame % 8, frame % 3 == 0);
            first.frame();
            first.consume_audio_samples();
            // 亂數程式很快就會當掉，換個地方再開始
            if frame % 4 == 3 { first.cpu.pc = 0x8000 | random.next() as u16; }
        }
        let text = first.export_persistent_save_state();
        assert!(second.import_persistent_save_state(&text), "編號 {id}");
        assert!(second.export_persistent_save_state() == text, "編號 {id}：讀進去再存要一樣");
        // 手上按著的鍵不在存檔裡
        for button in 0..8 { first.set_button(0, button, false); }
        for frame in 0..6 {
            first.frame();
            second.frame();
            assert!(first.ppu.frame_buffer == second.ppu.frame_buffer, "編號 {id} 第 {frame} 格的畫面");
            assert!(first.export_rewind_state() == second.export_rewind_state(), "編號 {id} 第 {frame} 格");
            first.consume_audio_samples();
            second.consume_audio_samples();
        }
    }
}

/// 讀檔的那一刻不能「啪」一聲：各聲道停在很高的地方也一樣。
#[test]
fn loading_does_not_click() {
    let mut nes = boot(&cart(0, 1, 0, &[0x4C, 0x00, 0x80]));
    nes.wr(0x4011, 0x7F);
    for _ in 0..30 {
        nes.frame();
        nes.consume_audio_samples();
    }
    let save = nes.export_rewind_state();
    assert!(nes.import_rewind_state(&save));
    nes.frame();
    let samples = &nes.apu.sound.buffer[..nes.apu.sound.filled];
    assert!(samples.iter().all(|sample| sample.abs() < 1e-4));
}

/// 讀檔後畫面馬上就是存檔那一刻看得到的樣子，不用等下一格。
#[test]
fn loading_shows_the_next_picture() {
    let mut random = Random(9);
    let rom = random_program(0, &mut random);
    let (mut first, mut second) = (boot(&rom), boot(&rom));
    for _ in 0..5 { first.frame(); }
    let save = first.export_persistent_save_state();
    assert!(second.import_persistent_save_state(&save));
    assert!(second.export_persistent_save_state() == save, "只是先畫出來，不能真的往前走");
    first.frame();
    assert!(second.ppu.frame_buffer == first.ppu.frame_buffer);
}

#[test]
fn saves_of_other_games_or_broken_ones_change_nothing() {
    let (rom, other) = (cart(4, 2, 1, &[0xE6, 0x10, 0x4C, 0x00, 0x80]), cart(4, 2, 1, &[0xC6, 0x10, 0x4C, 0x00, 0x80]));
    let (mut nes, mut elsewhere) = (boot(&rom), boot(&other));
    for _ in 0..3 { nes.frame(); elsewhere.frame(); }
    let (before, foreign) = (nes.export_persistent_save_state(), elsewhere.export_persistent_save_state());
    let half = &before[..before.len() / 2];
    for text in ["", "NES-SAVE-1:", "NES-SAVE-1:????", "NES-SAVE-1:TkVTLUZDLTI=", half, &before[1..], &foreign] {
        assert!(!nes.import_persistent_save_state(text));
    }
    assert!(!nes.import_rewind_state(&[1, 2, 3]));
    assert!(nes.export_persistent_save_state() == before);
    assert!(!Emulator::new().import_persistent_save_state(&before), "還沒有載入遊戲");
    assert_eq!(Emulator::new().export_persistent_save_state(), "");
}

/// 存檔壞掉或被人改過，最多是讀不進去或畫面亂掉，不能當掉，也不能停不下來。
#[test]
fn damaged_saves_never_crash_or_hang() {
    let mut random = Random(0xBAD_5AFE);
    for id in [0, 4, 24] {
        let rom = random_program(id, &mut random);
        let mut nes = boot(&rom);
        for _ in 0..6 { nes.frame(); }
        let save = nes.export_rewind_state();
        // 晶片的部分另外用發行版測過；這裡的除錯版一溢位就會停
        let end = save.len() - 0x2000 - 200;
        let mut taken = 0;
        for _ in 0..1500 {
            let mut broken = save.clone();
            for _ in 0..1 + random.below(3) {
                // 避開 RAM 和背景畫面那兩大塊，它們怎麼改都合法
                let at = match random.below(3) { 0 => 80 + random.below(12), 1 => 80 + 2048 + random.below(700), _ => end as u64 - random.below(400) };
                broken[at as usize] = match random.below(3) { 0 => 0xFF, 1 => 0, _ => random.byte() };
            }
            if nes.import_rewind_state(&broken) {
                taken += 1;
                nes.frame();
                nes.consume_audio_samples();
            }
        }
        assert!(taken > 100, "太多都被擋掉就等於沒測到：{taken}");
        assert!(nes.import_rewind_state(&save), "好的存檔照樣讀得進來");
    }
}

/// 樣本檔裡大多是重複的內容，用很簡單的方法壓過：一次四個位元組重複幾遍，或原樣放幾個。
pub(super) fn unpack(packed: &[u8]) -> Vec<u8> {
    let (mut out, mut at) = (Vec::new(), 0);
    while at < packed.len() {
        let count = u16::from_le_bytes([packed[at], packed[at + 1]]) as usize;
        at += 2;
        if count & 0x8000 != 0 {
            for _ in 0..count & 0x7FFF { out.extend_from_slice(&packed[at..at + 4]); }
            at += 4;
        } else {
            out.extend_from_slice(&packed[at..at + count]);
            at += count;
        }
    }
    out
}

pub(super) fn pack(data: &[u8]) -> Vec<u8> {
    let (mut out, mut at, mut plain) = (Vec::new(), 0, Vec::new());
    let flush = |out: &mut Vec<u8>, plain: &mut Vec<u8>| {
        for part in plain.chunks(0x7FFF) {
            out.extend((part.len() as u16).to_le_bytes());
            out.extend(part);
        }
        plain.clear();
    };
    while at < data.len() {
        let word = data.get(at..at + 4);
        let same = word.map_or(0, |word| data[at..].chunks_exact(4).take(0x7FFF).take_while(|next| *next == word).count());
        if same >= 3 {
            flush(&mut out, &mut plain);
            out.extend((same as u16 | 0x8000).to_le_bytes());
            out.extend(word.unwrap());
            at += same * 4;
        } else {
            plain.push(data[at]);
            at += 1;
        }
    }
    flush(&mut out, &mut plain);
    out
}

/// 樣本存檔用的卡帶：每格把 $10 加 1，拿它換背景色、背景的字、方波的音高，也寫進 $6000。
/// 樣本認的是這份內容，所以**不能改**。
fn sample_cart(mapper: u8) -> Vec<u8> {
    let mut code = vec![0x78, 0xA9, 0x0F, 0x8D, 0x15, 0x40, 0xA9, 0xBF, 0x8D, 0x00, 0x40]; // SEI；打開聲音
    code.extend(if mapper == 1 {
        // MMC1：圖案 RAM 切成兩塊 4KB，前面用第 0 塊、後面用第 1 塊
        let mut code = Vec::new();
        for (register, value) in [(0x80, 0x1C), (0xA0, 0), (0xC0, 1)] {
            for bit in 0..5 { code.extend([0xA9, value >> bit & 1, 0x8D, 0x00, register]); }
        }
        code
    } else {
        // MMC3：$8000 放第 3 塊，每 40 條線通知一次
        [(0x8000u16, 6u8), (0x8001, 3), (0x8000, 0x47), (0x8001, 1), (0xC000, 40), (0xC001, 0), (0xE001, 0)].iter()
            .flat_map(|&(register, value)| [0xA9, value, 0x8D, register as u8, (register >> 8) as u8]).collect()
    });
    let again = 0x8000 + code.len() as u16;
    code.extend([0xE6, 0x10, 0x2C, 0x02, 0x20, 0x10, 0xFB]); // 等 VBlank
    for [high, low] in [[0x00, 0x05], [0x20, 0x21], [0x3F, 0x00]] {
        code.extend([0xA9, high, 0x8D, 0x06, 0x20, 0xA9, low, 0x8D, 0x06, 0x20, 0xA5, 0x10, 0x8D, 0x07, 0x20]);
    }
    code.extend([0x8D, 0x00, 0x60, 0x8D, 0x02, 0x40, 0xA9, 0x02, 0x8D, 0x14, 0x40]); // $6000、音高、搬精靈
    code.extend([0xA9, 0x00, 0x8D, 0x05, 0x20, 0x8D, 0x05, 0x20, 0xA9, 0x1E, 0x8D, 0x01, 0x20]);
    code.extend([0x4C, again as u8, (again >> 8) as u8]);
    // MMC3 會把 $C000 換掉，所以每一塊都放一樣的程式
    let mut rom = cart(mapper, 4, 0, &code);
    let (header, program) = rom.split_at_mut(16);
    header[6] |= 2;
    let (first, rest) = program.split_at_mut(0x2000);
    for block in rest.chunks_mut(0x2000) { block[..0x1F00].copy_from_slice(&first[..0x1F00]); }
    rom
}

/// 現在的存檔格式不能不小心改掉：以前存的要讀得進來，讀進來再存要一個位元組都不差。
#[test]
fn the_save_format_stays_the_same() {
    let save = unpack(include_bytes!("../../fixtures/fc-state.bin"));
    let mut nes = boot(&sample_cart(4));
    assert!(nes.import_rewind_state(&save));
    assert!(nes.export_rewind_state() == save);
    let counter = nes.bus.ram[0x10];
    for _ in 0..3 { nes.frame(); }
    assert_eq!(nes.bus.ram[0x10], counter + 3);
    // 裡面的列舉記的是第幾個，新的只能加在後面
    assert_eq!(bincode::serialize(&MirrorMode::FourScreen).unwrap(), [4, 0, 0, 0]);
    assert_eq!(bincode::serialize(&MirrorMode::Pages(9)).unwrap(), [5, 0, 0, 0, 9]);
    assert_eq!(bincode::serialize(&Mapper::new(253, 1, 1).unwrap()).unwrap()[..4], [17, 0, 0, 0]);
    assert_eq!(bincode::serialize(&Mapper::new(235, 1, 1).unwrap()).unwrap()[..4], [25, 0, 0, 0]);
}

/// 2026 年 12 月以前的核心存的檔。
#[test]
fn saves_from_the_previous_core_still_load() {
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    for (mapper, sample) in [(1, &include_bytes!("../../fixtures/fc-old-mmc1.bin")[..]), (4, include_bytes!("../../fixtures/fc-old-mmc3.bin"))] {
        let mut old = unpack(sample);
        let mut nes = boot(&sample_cart(mapper));
        assert!(nes.import_persistent_save_state(&format!("NES-SAVE-1:{}", BASE64.encode(&old))), "編號 {mapper}");
        // 存檔時 $10 已經加好 1，正在等下一次 VBlank 才寫出去
        let shown = nes.bus.ram[0x10] - 1;
        assert_eq!(shown, 45);
        assert_eq!((nes.cartridge.prg_ram[0], nes.ppu.chr()[5], nes.ppu.nametable()[0x21]), (shown, shown, shown));
        // 一直讀 $2002 等 VBlank 的程式，剛好同時讀到就會漏掉一格，所以不能說一定加幾
        for _ in 0..10 { nes.frame(); }
        let later = nes.bus.ram[0x10] - 1;
        assert!((shown + 6..=shown + 10).contains(&later), "十格之後是 {later}");
        assert_eq!((nes.cartridge.prg_ram[0], nes.ppu.chr()[5], nes.ppu.nametable()[0x21]), (later, later, later));

        match &nes.cartridge.mapper {
            Mapper::Mapper4(chip) => {
                assert_eq!((chip.banks[6], chip.banks[7]), (3, 1));
                assert_eq!(chip.program_banks(), [6, 1, 3, 7]);
            }
            Mapper::Mapper1(chip) => {
                assert_eq!(chip.control, 0x1C);
                assert_eq!(nes.ppu.chr()[0x1005], 0, "第二塊圖案原本就是空的");
                // 更早的核心只有一塊圖案 RAM，存檔裡沒有「兩塊」的記號：第二塊補成和第一塊一樣
                let mark = old.windows(4).rposition(|bytes| bytes == [0x10, 0x9C, 0x00, 0x01]).unwrap() + 1;
                old[mark] = 0x1C;
                assert!(nes.import_persistent_save_state(&format!("NES-SAVE-1:{}", BASE64.encode(&old))));
                assert_eq!((nes.ppu.chr()[5], nes.ppu.chr()[0x1005]), (shown, shown));
            }
            _ => unreachable!(),
        }
    }
}

/// 做樣本用：現在的格式直接寫進 fixtures；舊核心的要拿寫出來的卡帶到舊核心跑（7e867fa 以前的版本）。
#[test]
#[ignore = "樣本只在第一次做的時候寫，重做就失去意義了"]
fn write_the_samples() {
    let folder = std::env::var("FC_SAMPLES").expect("用 FC_SAMPLES 指定一個資料夾");
    for mapper in [1, 4] { std::fs::write(format!("{folder}/sample-{mapper}.nes"), sample_cart(mapper)).unwrap(); }
    if let Ok(old) = std::fs::read(format!("{folder}/old.bin")) { std::fs::write(format!("{folder}/old.packed"), pack(&old)).unwrap(); }
    let mut nes = boot(&sample_cart(4));
    for frame in 0..40 {
        nes.set_button(0, 3, frame > 30);
        nes.frame();
    }
    // 讓取樣聲道、控制器和等著生效的寫入也有內容
    for (register, value) in [(0x4010, 0x4F), (0x4013, 4), (0x4015, 0x1F), (0x4016, 1), (0x4016, 0), (0x400E, 5), (0x400F, 8), (0x4008, 0x7F), (0x400B, 1)] { nes.wr(register, value); }
    nes.frame();
    let save = nes.export_rewind_state();
    let packed = pack(&save);
    assert!(unpack(&packed) == save);
    std::fs::write(format!("{folder}/fc-state.bin"), packed).unwrap();
}

// ---- 同一次遊玩裡的快速存讀 ----

#[test]
fn quick_saves_restore_everything_and_can_be_reused() {
    let mut random = Random(0xC0FFEE);
    let rom = random_program(4, &mut random);
    let (mut nes, mut control) = (boot(&rom), boot(&rom));
    for _ in 0..5 { nes.frame(); control.frame(); }
    let saved = nes.export_save_state_for_slot(1);
    let replaced = nes.export_save_state_for_slot(0);
    for _ in 0..40 {
        nes.frame();
        nes.export_save_state_for_slot(0);
        nes.export_save_state();
    }
    assert!(!nes.import_save_state(&replaced), "那一格已經被蓋掉了");
    assert!(nes.export_save_state_for_slot(16).is_empty());
    for _ in 0..2 {
        assert!(nes.import_save_state(&saved));
        assert!(nes.ppu.frame_buffer == control.ppu.frame_buffer);
        assert!(nes.export_rewind_state() == control.export_rewind_state());
        for _ in 0..3 { nes.frame(); }
    }
    for _ in 0..3 { control.frame(); }
    assert!(nes.export_rewind_state() == control.export_rewind_state());
    nes.reset();
    assert!(nes.import_save_state(&saved));
    nes.clear_game_profile();
    assert!(!nes.import_save_state(&saved));
}

#[test]
fn quick_saves_only_work_in_the_same_session() {
    let rom = cart(0, 1, 1, &[0x4C, 0x00, 0x80]);
    let mut nes = boot(&rom);
    assert!(Emulator::new().export_save_state().is_empty());
    let token = nes.export_save_state();
    // 代號前面是記憶體的內容，檢查用的工具照這個排法讀
    let report = token.split('#').next().unwrap();
    assert_eq!(report.len(), 2 * (5 + 5 + 2 + 2048 + 4 + 4 + 3 + 2048 + 32 + 256 + 8192));
    assert!(report.starts_with("4e455357"));

    nes.game.text_observer.enabled = true;
    nes.game.text_observer.push(1, 42, 1, 3);
    for invalid in ["", "z", report, &token[..token.len() - 1]] { assert!(!nes.import_save_state(invalid)); }
    assert_eq!(nes.game.text_observer.take(), [1, 42, 1, 3], "讀不成的不能動到翻譯的紀錄");
    assert!(!boot(&rom).import_save_state(&token), "別台機器沒有這一份");

    for _ in 0..16 { nes.export_save_state(); }
    assert!(!nes.import_save_state(&token), "只留最近 16 份");
    let latest = nes.export_save_state();
    assert!(nes.import_save_state(&latest));
    assert!(nes.load_rom(&rom));
    assert!(!nes.import_save_state(&latest), "重新載入遊戲就不算同一次了");
}

// ============================================================
// 公開的測試程式
// ============================================================

/// 把 github.com/christopherpow/nes-test-roms 下載到別的地方，用 NES_TEST_ROMS 指到資料夾。
/// 只跑會把結果寫在 $6000 的那些；`OTHER_CHIPS` 測的是別的 MMC3 版本，本來就會不一樣，
/// `apu_reset`、`cpu_reset` 要的是主機上的重置鍵，網站的重置是整台重新開機，也不跑。
#[test]
#[ignore = "先下載公開的測試程式，再用 NES_TEST_ROMS 指到資料夾"]
fn public_test_programs() {
    const OTHER_CHIPS: [&str; 3] = ["6-MMC6.nes", "6-MMC3_alt.nes", "5-MMC3_rev_A.nes"];
    fn judge(rom: &[u8]) -> Option<Result<(), String>> {
        let mut nes = Emulator::new();
        if !nes.load_rom(rom) { return None; }
        for frame in 0..3600 {
            nes.frame();
            nes.consume_audio_samples();
            let ram = &nes.cartridge.prg_ram;
            if ram[1..4] != [0xDE, 0xB0, 0x61] {
                if frame > 1500 { return None; }
                continue;
            }
            match ram[0] {
                0 if frame > 5 => return Some(Ok(())),
                1..=0x7F => return Some(Err(ram[4..].iter().take_while(|&&byte| byte != 0).map(|&byte| byte as char).collect())),
                _ => {}
            }
        }
        Some(Err("跑不完".into()))
    }
    let mut folders = vec![std::path::PathBuf::from(std::env::var("NES_TEST_ROMS").unwrap())];
    let (mut passed, mut failed) = (0, Vec::new());
    while let Some(folder) = folders.pop() {
        for entry in std::fs::read_dir(folder).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if path.is_dir() {
                if !name.ends_with("_reset") { folders.push(path); }
                continue;
            }
            if !name.ends_with(".nes") || OTHER_CHIPS.contains(&name.as_str()) { continue; }
            match judge(&std::fs::read(&path).unwrap()) {
                Some(Ok(())) => passed += 1,
                Some(Err(reason)) => failed.push(format!("{}：{}", path.display(), reason.trim())),
                None => {}
            }
        }
    }
    println!("通過 {passed} 個");
    assert!(failed.is_empty() && passed > 50, "通過 {passed} 個，沒過：\n{}", failed.join("\n"));
}

/// 準備線的編號在存檔裡用負的，別的地方靠 `PRE_LINE` 認。
#[test]
fn machines_start_at_the_top_of_the_picture() {
    let nes = boot(&cart(0, 1, 1, &[]));
    assert_eq!((nes.ppu.line, PRE_LINE), (0, -1));
    assert_eq!((nes.cycle, nes.cpu.pc, nes.cpu.sp), (9, 0x8000, 0xFD));
}
