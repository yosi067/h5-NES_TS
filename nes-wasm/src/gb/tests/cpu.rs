// CPU：每個指令幾個 M-cycle、第幾個 M-cycle 碰記憶體、旗標、中斷、HALT、STOP

use super::super::cpu::{A, F};
use super::super::ppu::FRAME;
use super::*;

/// 每個指令幾個 M-cycle（條件不成立的）；0 = 另外測，或沒有這種指令
const CYCLES: [&str; 16] = [
    "1322112152221121",
    "0322112132221121",
    "2322112122221121",
    "2322333122221121",
    "1111112111111121",
    "1111112111111121",
    "1111112111111121",
    "2222220211111121",
    "1111112111111121",
    "1111112111111121",
    "1111112111111121",
    "1111112111111121",
    "2334342424303624",
    "2330342424303024",
    "3320042441400024",
    "3321042432410024",
];

/// 停在 $0150、暫存器都指到 WRAM，準備跑一個指令
fn ready(code: &[u8]) -> GbEmulator {
    let mut e = machine(&[(0x150, code)]);
    e.pc = 0x150;
    e.sp = 0xDFF0;
    for (i, v) in [0xC200, 0xC300, 0xC100].into_iter().enumerate() {
        e.set_pair(i, v);
    }
    e
}

fn cycles(code: &[u8], flags: u8) -> u64 {
    let mut e = ready(code);
    e.regs[F] = flags;
    let start = e.now;
    e.run::<true>();
    (e.now - start) / 4
}

#[test]
fn every_instruction_takes_the_documented_time() {
    for op in 0..=255u8 {
        let want = (CYCLES[op as usize >> 4].as_bytes()[op as usize & 15] - b'0') as u64;
        if want == 0 {
            continue;
        }
        // 條件指令：第 3 位元選「成立要是 1 還是 0」
        let conditional = matches!(op, 0x20 | 0x28 | 0x30 | 0x38 | 0xC0 | 0xC8 | 0xD0 | 0xD8 | 0xC2 | 0xCA | 0xD2 | 0xDA | 0xC4 | 0xCC | 0xD4 | 0xDC);
        let (yes, no) = if op & 8 != 0 { (0xF0, 0) } else { (0, 0xF0) };
        assert_eq!(cycles(&[op, 0x00, 0xC0], no), want, "{op:02X}");
        if conditional {
            let extra = match op & 7 {
                0 if op < 0x40 => 1,
                2 => 1,
                _ => 3,
            };
            assert_eq!(cycles(&[op, 0x00, 0xC0], yes), want + extra, "{op:02X} 條件成立");
        }
    }
    for op in 0..=255u8 {
        let want = match (op & 7, op >> 6) {
            (6, 1) => 3,
            (6, _) => 4,
            _ => 2,
        };
        assert_eq!(cycles(&[0xCB, op], 0), want, "CB {op:02X}");
    }
}

// ===== 資料搬到哪裡、跳到哪裡 =====

/// 前四個照指令裡的編號：BC DE HL SP，然後 AF、PC
type Regs = [u16; 6];
const HL: usize = 2;
const SP: usize = 3;
const AF: usize = 4;
const PC: usize = 5;

fn at(a: u16) -> usize {
    (a & 0x1FFF) as usize
}

/// 8 位元運算元照指令裡的編號：B C D E H L (HL) A
fn get(r: &Regs, ram: &[u8], i: u8) -> u8 {
    match i {
        6 => ram[at(r[HL])],
        7 => (r[AF] >> 8) as u8,
        _ => r[i as usize / 2].to_be_bytes()[i as usize % 2],
    }
}

fn put(r: &mut Regs, ram: &mut [u8], i: u8, v: u8) {
    match i {
        6 => ram[at(r[HL])] = v,
        7 => r[AF] = r[AF] & 0xFF | (v as u16) << 8,
        _ => {
            let shift = 8 - i as u32 % 2 * 8;
            let pair = &mut r[i as usize / 2];
            *pair = *pair & !(0xFF << shift) | (v as u16) << shift;
        }
    }
}

fn push(r: &mut Regs, ram: &mut [u8], v: u16) {
    r[SP] -= 2;
    ram[at(r[SP])..][..2].copy_from_slice(&v.to_le_bytes());
}

fn pop(r: &mut Regs, ram: &[u8]) -> u16 {
    r[SP] += 2;
    u16::from_le_bytes([ram[at(r[SP]) - 2], ram[at(r[SP]) - 1]])
}

/// 跑一個指令：所有暫存器和整個 WRAM 都要和 want 改過的一樣，沒改到的就不能動
fn effect(flags: u8, code: &[u8], want: impl Fn(&mut Regs, &mut [u8])) {
    let mut e = ready(code);
    for (i, v) in e.wram.iter_mut().enumerate() {
        *v = (i * 7 + i / 256) as u8;
    }
    (e.regs, e.sp) = ([0xC2, 0x11, 0xC3, 0x22, 0xC1, 0x3F, flags, 0x77], 0xC455);
    let regs = |e: &GbEmulator| [e.pair(0), e.pair(1), e.pair(2), e.sp, u16::from_be_bytes([e.regs[A], e.regs[F]]), e.pc];
    let (mut r, mut ram) = (regs(&e), e.wram.clone());
    r[PC] += code.len() as u16;
    want(&mut r, &mut ram[..]);
    e.run::<true>();
    assert_eq!(regs(&e), r, "{code:02X?} F={flags:02X}");
    assert!(e.wram == ram, "{code:02X?} F={flags:02X}：WRAM 不對");
}

#[test]
fn every_load_moves_the_right_data() {
    for to in 0..8 {
        effect(0, &[0x06 | to << 3, 0xA5], |r, m| put(r, m, to, 0xA5));
        for from in (0..8).filter(|&from| (to, from) != (6, 6)) {
            effect(0, &[0x40 | to << 3 | from], |r, m| put(r, m, to, get(r, m, from)));
        }
    }
    for i in 0..4 {
        let (op, pair) = (i << 4, i as usize);
        effect(0, &[0x01 | op, 0x34, 0x12], |r, _| r[pair] = 0x1234);
        effect(0, &[0x03 | op], |r, _| r[pair] += 1);
        effect(0, &[0x0B | op], |r, _| r[pair] -= 1);
        // 堆疊用的第 3 號是 AF
        let (pair, mask) = if i == 3 { (AF, 0xFFF0) } else { (pair, 0xFFFF) };
        effect(0x50, &[0xC5 | op], |r, m| push(r, m, r[pair]));
        effect(0x50, &[0xC1 | op], |r, m| r[pair] = pop(r, m) & mask);
        // (BC) (DE) (HL+) (HL-)
        let (pair, step) = [(0, 0), (1, 0), (HL, 1), (HL, -1)][i as usize];
        effect(0, &[0x02 | op], |r, m| {
            m[at(r[pair])] = 0x77;
            r[pair] = r[pair].wrapping_add_signed(step);
        });
        effect(0, &[0x0A | op], |r, m| {
            put(r, m, 7, m[at(r[pair])]);
            r[pair] = r[pair].wrapping_add_signed(step);
        });
    }
    effect(0, &[0xEA, 0x56, 0xC4], |_, m| m[0x456] = 0x77);
    effect(0, &[0xFA, 0x56, 0xC4], |r, m| put(r, m, 7, m[0x456]));
    effect(0, &[0x08, 0x56, 0xC4], |r, m| m[0x456..0x458].copy_from_slice(&r[SP].to_le_bytes()));
    effect(0, &[0xF9], |r, _| r[SP] = r[HL]);
}

#[test]
fn every_operand_and_bit_is_the_right_one() {
    let zero = |v: u8| ((v == 0) as u16) << 7;
    for i in 0..8 {
        effect(0x10, &[0x04 | i << 3], |r, m| {
            let v = get(r, m, i).wrapping_add(1);
            put(r, m, i, v);
            r[AF] = r[AF] & 0xFF00 | zero(v) | ((v & 15 == 0) as u16) << 5 | 0x10;
        });
        effect(0x10, &[0x05 | i << 3], |r, m| {
            let v = get(r, m, i).wrapping_sub(1);
            put(r, m, i, v);
            r[AF] = r[AF] & 0xFF00 | zero(v) | 0x40 | ((v & 15 == 15) as u16) << 5 | 0x10;
        });
        effect(0, &[0xA8 | i], |r, m| {
            let v = 0x77 ^ get(r, m, i);
            r[AF] = (v as u16) << 8 | zero(v);
        });
        effect(0, &[0xCB, 0x30 | i], |r, m| {
            let v = get(r, m, i).rotate_left(4);
            put(r, m, i, v);
            r[AF] |= zero(v);
        });
        for b in 0..8 {
            effect(0x50, &[0xCB, 0x40 | b << 3 | i], |r, m| r[AF] = r[AF] & 0xFF10 | 0x20 | zero(get(r, m, i) & 1 << b));
            effect(0x50, &[0xCB, 0x80 | b << 3 | i], |r, m| put(r, m, i, get(r, m, i) & !(1 << b)));
            effect(0x50, &[0xCB, 0xC0 | b << 3 | i], |r, m| put(r, m, i, get(r, m, i) | 1 << b));
        }
        // 八種運算：數字寫在指令裡，和放在 B 裡的結果一樣
        for n in [0x00, 0x39, 0x88, 0xF7] {
            let result = |code: &[u8]| {
                let mut e = ready(code);
                (e.regs[0], e.regs[A], e.regs[F]) = (n, 0x77, 0x10);
                e.run::<true>();
                (e.regs[A], e.regs[F], e.pc - code.len() as u16)
            };
            assert_eq!(result(&[0xC6 | i << 3, n]), result(&[0x80 | i << 3]), "運算 {i} n={n:02X}");
        }
    }
}

#[test]
fn jumps_go_where_they_should() {
    let call = |r: &mut Regs, m: &mut [u8], to: u16| {
        push(r, m, r[PC]);
        r[PC] = to;
    };
    for f in [0x00, 0x10, 0x80, 0x90] {
        // NZ Z NC C
        for (i, taken) in [f & 0x80 == 0, f & 0x80 != 0, f & 0x10 == 0, f & 0x10 != 0].into_iter().enumerate() {
            let op = (i as u8) << 3;
            effect(f, &[0x20 | op, 0x10], |r, _| r[PC] += if taken { 0x10 } else { 0 });
            effect(f, &[0xC2 | op, 0x34, 0x12], |r, _| if taken { r[PC] = 0x1234 });
            effect(f, &[0xC4 | op, 0x34, 0x12], |r, m| if taken { call(r, m, 0x1234) });
            effect(f, &[0xC0 | op], |r, m| if taken { r[PC] = pop(r, m) });
        }
    }
    effect(0, &[0x18, 0xF0], |r, _| r[PC] -= 0x10);
    effect(0, &[0xC3, 0x34, 0x12], |r, _| r[PC] = 0x1234);
    effect(0, &[0xE9], |r, _| r[PC] = r[HL]);
    effect(0, &[0xCD, 0x34, 0x12], |r, m| call(r, m, 0x1234));
    for op in [0xC9, 0xD9] {
        effect(0, &[op], |r, m| r[PC] = pop(r, m));
    }
    for i in 0..8 {
        effect(0, &[0xC7 | i << 3], |r, m| call(r, m, i as u16 * 8));
    }
}

/// 讓指令去寫 DIV：計數器會在那一刻歸零，就知道是第幾個 M-cycle 寫的（0 = 讀指令的那個）
fn write_cycle(code: &[u8], setup: impl Fn(&mut GbEmulator)) -> u64 {
    let mut e = ready(code);
    setup(&mut e);
    let start = e.now;
    e.run::<true>();
    e.sync(e.now);
    assert!(e.timer.base >= start, "沒有寫到 DIV");
    (e.timer.base - start) / 4
}

#[test]
fn writes_happen_in_the_right_machine_cycle() {
    let hl = |e: &mut GbEmulator| e.set_pair(2, 0xFF04);
    assert_eq!(write_cycle(&[0x70], hl), 1, "ld (hl),b");
    assert_eq!(write_cycle(&[0x36, 0], hl), 2, "ld (hl),n");
    assert_eq!(write_cycle(&[0x34], hl), 2, "inc (hl)");
    assert_eq!(write_cycle(&[0xCB, 0xC6], hl), 3, "set 0,(hl)");
    assert_eq!(write_cycle(&[0xE0, 0x04], |_| ()), 2, "ldh (n),a");
    assert_eq!(write_cycle(&[0xE2], |e| e.regs[1] = 4), 1, "ld (c),a");
    assert_eq!(write_cycle(&[0xEA, 0x04, 0xFF], |_| ()), 3, "ld (nn),a");
    // 兩個位元組先後寫：分別讓其中一個落在 DIV
    let stack = |sp: u16| move |e: &mut GbEmulator| e.sp = sp;
    assert_eq!(write_cycle(&[0x08, 0x04, 0xFF], |_| ()), 3, "ld (nn),sp 低位");
    assert_eq!(write_cycle(&[0x08, 0x03, 0xFF], |_| ()), 4, "ld (nn),sp 高位");
    for (code, high) in [(&[0xC5][..], 2), (&[0xC7], 2), (&[0xCD, 0, 0], 4)] {
        assert_eq!(write_cycle(code, stack(0xFF05)), high, "{code:02X?} 推高位");
        assert_eq!(write_cycle(code, stack(0xFF06)), high + 1, "{code:02X?} 推低位");
    }
}

/// 讓指令去讀 DIV，把「剛好變成 1」的時間往後挪，看到哪裡為止還讀得到 1。result 取出讀到的值。
fn read_cycle(code: &[u8], setup: impl Fn(&mut GbEmulator), result: impl Fn(&GbEmulator) -> u8) -> u64 {
    let reads_new = |n: u64| {
        let mut e = ready(code);
        setup(&mut e);
        e.timer.base = e.now - 0x100 + 4 * n;
        e.run::<true>();
        result(&e) == 1
    };
    let last = (0..8).filter(|&n| reads_new(n)).max().expect("讀不到 DIV");
    assert!((0..=last).all(reads_new));
    last
}

#[test]
fn reads_happen_in_the_right_machine_cycle() {
    let hl = |e: &mut GbEmulator| e.set_pair(2, 0xFF04);
    let a = |e: &GbEmulator| e.regs[A];
    assert_eq!(read_cycle(&[0x7E], hl, a), 1, "ld a,(hl)");
    assert_eq!(read_cycle(&[0xF0, 0x04], |_| (), a), 2, "ldh a,(n)");
    assert_eq!(read_cycle(&[0xF2], |e| e.regs[1] = 4, a), 1, "ld a,(c)");
    assert_eq!(read_cycle(&[0xFA, 0x04, 0xFF], |_| (), a), 3, "ld a,(nn)");
    assert_eq!(read_cycle(&[0xCB, 0x46], hl, |e| (e.regs[F] & 0x80 == 0) as u8), 2, "bit 0,(hl)");
    assert_eq!(read_cycle(&[0xC1], |e| e.sp = 0xFF04, |e| e.regs[1]), 1, "pop 低位");
    assert_eq!(read_cycle(&[0xC1], |e| e.sp = 0xFF03, |e| e.regs[0]), 2, "pop 高位");
    assert_eq!(read_cycle(&[0xC9], |e| e.sp = 0xFF04, |e| e.pc as u8), 1, "ret");
    assert_eq!(read_cycle(&[0xC0], |e| (e.sp, e.regs[F]) = (0xFF04, 0), |e| e.pc as u8), 2, "ret nz");
}

#[test]
fn arithmetic_matches_the_definition() {
    let mut e = ready(&[]);
    let flags = |z: bool, n: bool, h: bool, c: bool| (z as u8) << 7 | (n as u8) << 6 | (h as u8) << 5 | (c as u8) << 4;
    for a in 0..=255i32 {
        for v in 0..=255i32 {
            for carry in 0..2i32 {
                let (low_a, low_v) = (a & 15, v & 15);
                let add = |c: i32| (a + v + c, flags((a + v + c) & 255 == 0, false, low_a + low_v + c > 15, a + v + c > 255));
                let sub = |c: i32| (a - v - c, flags((a - v - c) & 255 == 0, true, low_a - low_v - c < 0, a - v - c < 0));
                let logic = |r: i32, h: bool| (r, flags(r == 0, false, h, false));
                let want = [add(0), add(carry), sub(0), sub(carry), logic(a & v, true), logic(a ^ v, false), logic(a | v, false), (a, sub(0).1)];
                for (i, (r, f)) in want.into_iter().enumerate() {
                    e.regs[A] = a as u8;
                    e.regs[0] = v as u8;
                    e.regs[F] = (carry << 4) as u8;
                    e.execute(0x80 | (i as u8) << 3);
                    assert_eq!((e.regs[A], e.regs[F]), (r as u8, f), "運算 {i} a={a:02X} v={v:02X} c={carry}");
                }
            }
        }
        for carry in [0, 0x10] {
            let v = a as u8;
            let c = carry >> 4;
            let bits = [(v.rotate_left(1), v >> 7), (v.rotate_right(1), v & 1), (v << 1 | c, v >> 7), (v >> 1 | c << 7, v & 1)];
            let rest = [(v << 1, v >> 7), (v >> 1 | v & 0x80, v & 1), (v << 4 | v >> 4, 0), (v >> 1, v & 1)];
            for (i, (r, out)) in bits.into_iter().chain(rest).enumerate() {
                (e.regs[0], e.regs[F]) = (v, carry);
                let op = (i as u8) << 3;
                let r2 = (r, flags(r == 0, false, false, out != 0));
                (e.pc, e.wram[0]) = (0xC000, op);
                e.execute(0xCB);
                assert_eq!((e.regs[0], e.regs[F]), r2, "CB {op:02X} v={v:02X} c={c}");
                if i < 4 {
                    // 只有 A 的短版本，Z 一定是 0
                    (e.regs[A], e.regs[F]) = (v, carry);
                    e.execute(0x07 | op);
                    assert_eq!((e.regs[A], e.regs[F]), (r, r2.1 & 0x10), "{:02X} v={v:02X} c={c}", 0x07 | op);
                }
            }
            for (op, r, f) in [(0x04, v.wrapping_add(1), (v & 15 == 15, false)), (0x05, v.wrapping_sub(1), (v & 15 == 0, true))] {
                (e.regs[0], e.regs[F]) = (v, carry);
                e.execute(op);
                assert_eq!((e.regs[0], e.regs[F]), (r, flags(r == 0, f.1, f.0, carry != 0)), "{op:02X} v={v:02X}");
            }
        }
        // CPL 只設 N、H；SCF、CCF 不動 Z
        for f in (0..16).map(|f: u8| f << 4) {
            let v = a as u8;
            for (op, r, want) in [(0x2F, !v, f | 0x60), (0x37, v, f & 0x80 | 0x10), (0x3F, v, f & 0x80 | !f & 0x10)] {
                (e.regs[A], e.regs[F]) = (v, f);
                e.execute(op);
                assert_eq!((e.regs[A], e.regs[F]), (r, want), "{op:02X} a={v:02X} f={f:02X}");
            }
        }
    }
}

#[test]
fn decimal_adjust_gives_decimal_results() {
    let mut e = ready(&[]);
    let bcd = |v: i32| (v / 10 * 16 + v % 10) as u8;
    for a in 0..100 {
        for b in 0..100 {
            for (op, r) in [(0x80, a + b), (0x90, a - b)] {
                (e.regs[A], e.regs[0]) = (bcd(a), bcd(b));
                e.execute(op);
                e.execute(0x27);
                let carry = !(0..100).contains(&r);
                assert_eq!((e.regs[A], e.regs[F] & 0x90), (bcd((r + 100) % 100), ((r % 100 == 0) as u8) << 7 | (carry as u8) << 4), "{op:02X} {a} {b}");
            }
        }
    }
}

#[test]
fn sixteen_bit_adds_set_the_right_flags() {
    let mut random = Random(5);
    let mut e = ready(&[]);
    for _ in 0..20_000 {
        let (hl, bc, n) = (random.next() as u16, random.next() as u16, random.byte());
        e.set_pair(2, hl);
        e.set_pair(0, bc);
        e.regs[F] = 0x80;
        e.execute(0x09);
        let half = (hl & 0xFFF) + (bc & 0xFFF) > 0xFFF;
        let carry = hl as u32 + bc as u32 > 0xFFFF;
        assert_eq!((e.pair(2), e.regs[F]), (hl.wrapping_add(bc), 0x80 | (half as u8) << 5 | (carry as u8) << 4));
        // 加到 SP 的旗標只看低 8 位元，當成沒有正負號
        for op in [0xE8, 0xF8] {
            (e.pc, e.sp, e.wram[0]) = (0xC000, hl, n);
            e.execute(op);
            let (low, v) = (hl & 0xFF, n as u16);
            let f = (((low & 15) + (v & 15) > 15) as u8) << 5 | ((low + v > 255) as u8) << 4;
            let got = if op == 0xE8 { e.sp } else { e.pair(2) };
            assert_eq!((got, e.regs[F]), (hl.wrapping_add(n as i8 as u16), f), "{op:02X} sp={hl:04X} n={n:02X}");
        }
    }
}

#[test]
fn pop_af_cannot_set_the_low_flag_bits() {
    let mut e = ready(&[0xF1]);
    e.wram[0x1FF0..0x1FF2].copy_from_slice(&[0xFF, 0x12]);
    e.run::<true>();
    assert_eq!((e.regs[A], e.regs[F]), (0x12, 0xF0));
}

// ===== 中斷 =====

/// 中斷向量都是原地打轉；跑到進中斷為止，回傳機器
fn interrupted(code: &[u8], ie: u8, iflag: u8) -> GbEmulator {
    let stay = [0x18, 0xFE];
    let mut e = machine(&[(0x00, &stay), (0x40, &stay), (0x48, &stay), (0x50, &stay), (0x58, &stay), (0x60, &stay), (0x150, code)]);
    e.write(LCDC, 0);
    (e.ie, e.iflag) = (ie, iflag);
    (e.pc, e.sp) = (0x150, 0xDFF0);
    (e.regs, e.ime) = ([0; 8], false);
    for _ in 0..2000 {
        if e.pc < 0x100 {
            return e;
        }
        e.run::<true>();
    }
    e
}

fn pushed(e: &GbEmulator) -> u16 {
    u16::from_le_bytes([e.wram[0x1FEE], e.wram[0x1FEF]])
}

#[test]
fn ei_waits_for_one_more_instruction() {
    // ei; inc b; inc b
    let e = interrupted(&[0xFB, 0x04, 0x04, 0x04], 4, 4);
    assert_eq!((e.pc, e.regs[0], pushed(&e)), (0x50, 1, 0x152));
    // 連續 EI 不會一直往後延
    let e = interrupted(&[0xFB, 0xFB, 0x04, 0x04], 4, 4);
    assert_eq!((e.pc, e.regs[0], pushed(&e)), (0x50, 0, 0x152));
    // 馬上又 DI：沒有空檔讓中斷進來
    let e = interrupted(&[0xFB, 0xF3, 0x04, 0x04, 0x18, 0xFE], 4, 4);
    assert_eq!((e.pc, e.regs[0]), (0x154, 2));
}

#[test]
fn reti_allows_interrupts_at_once() {
    // ld sp,$DFEE；堆疊上放回去的位址 $0160
    let mut e = machine(&[(0x50, &[0x18, 0xFE]), (0x150, &[0xD9]), (0x160, &[0x04])]);
    (e.pc, e.sp, e.ie, e.iflag) = (0x150, 0xDFEE, 4, 4);
    e.wram[0x1FEE..0x1FF0].copy_from_slice(&[0x60, 0x01]);
    e.run::<true>();
    e.run::<true>();
    assert_eq!((e.pc, e.regs[0], pushed(&e)), (0x50, 0, 0x160));
}

#[test]
fn the_lowest_interrupt_goes_first_and_only_that_one_is_cleared() {
    for (pending, vector, left) in [(0x1F, 0x40, 0x1E), (0x1E, 0x48, 0x1C), (0x1C, 0x50, 0x18), (0x18, 0x58, 0x10), (0x10, 0x60, 0)] {
        let e = interrupted(&[0xFB, 0x00], 0x1F, pending);
        assert_eq!((e.pc, e.iflag, e.ime), (vector, left, false));
    }
}

#[test]
fn the_stack_grows_down_from_the_high_byte() {
    // ld bc, $1234、push bc、call $0200；$0200：pop de、pop hl
    let mut e = machine(&[(0x150, &[0x01, 0x34, 0x12, 0xC5, 0xCD, 0x00, 0x02]), (0x200, &[0xD1, 0xE1])]);
    run_to(&mut e, 0x202);
    assert_eq!(e.hram[0x7A..0x7E], [0x57, 0x01, 0x34, 0x12]);
    assert_eq!((e.pair(1), e.pair(2), e.sp), (0x0157, 0x1234, 0xFFFE));
}

#[test]
fn dispatch_takes_five_machine_cycles_and_pushes_in_the_last_two() {
    let mut e = machine(&[(0x150, &[0x00])]);
    (e.pc, e.sp, e.ime, e.ie, e.iflag, e.alarm) = (0x150, 0xFF06, true, 4, 4, 0);
    let start = e.now;
    e.run::<true>();
    e.sync(e.now);
    assert_eq!((e.pc, e.now - start, e.timer.base - start), (0x50, 20, 16));
}

#[test]
fn pushing_over_ie_can_cancel_the_interrupt() {
    // 高位（$01）推到 IE：計時器中斷被取消，跳到 $0000，IF 也沒清
    let mut e = machine(&[(0x150, &[0x00])]);
    (e.pc, e.sp, e.ime, e.ie, e.iflag, e.alarm) = (0x150, 0x0000, true, 4, 4, 0);
    e.run::<true>();
    assert_eq!((e.pc, e.ie, e.iflag & 0x1F, e.ime), (0, 1, 4, false));
    // 還有別的在等，就換成那一個
    (e.pc, e.sp, e.ime, e.ie, e.iflag, e.alarm) = (0x150, 0x0000, true, 4, 5, 0);
    e.run::<true>();
    assert_eq!((e.pc, e.iflag), (0x40, 4));
    // 低位推到 IE 已經太晚
    (e.pc, e.sp, e.ime, e.ie, e.iflag, e.alarm) = (0x150, 0x0001, true, 4, 4, 0);
    e.run::<true>();
    assert_eq!((e.pc, e.ie, e.iflag), (0x50, 0x50, 0));
}

// ===== HALT、STOP、卡死 =====

#[test]
fn halt_with_a_waiting_interrupt_repeats_the_next_byte() {
    // IME=0 而且中斷已經在等：不會停，下一個指令讀兩次
    let e = interrupted(&[0x76, 0x04, 0x18, 0xFE], 4, 4);
    assert_eq!((e.pc, e.regs[0]), (0x152, 2));
    // 中斷還沒來：正常停、正常醒，只做一次（TIMA 快溢位了）
    let mut e = machine(&[(0x150, &[0x76, 0x04, 0x18, 0xFE])]);
    e.write(LCDC, 0);
    (e.pc, e.ie, e.iflag, e.regs) = (0x150, 4, 0, [0; 8]);
    e.write(0xFF05, 0xF0);
    e.write(0xFF07, 5);
    for _ in 0..200 {
        e.run::<true>();
    }
    assert_eq!((e.pc, e.regs[0], e.iflag & 4), (0x152, 1, 4));
}

#[test]
fn ei_then_halt_returns_to_the_halt() {
    let e = interrupted(&[0xFB, 0x76, 0x04], 4, 4);
    assert_eq!((e.pc, pushed(&e)), (0x50, 0x151));
}

#[test]
fn waking_from_halt_costs_one_more_machine_cycle() {
    // 同一個時間溢位：一個在跑 NOP，一個在 HALT，看中斷程式第一個指令的時間
    let arrive = |code: u8| {
        let mut e = machine(&[(0x50, &[0x00]), (0x150, &[code; 200])]);
        e.write(LCDC, 0);
        (e.pc, e.sp, e.ie, e.iflag, e.ime) = (0x150, 0xDFF0, 4, 0, true);
        e.write(0xFF05, 0xFF);
        e.write(0xFF04, 0);
        e.write(0xFF07, 5);
        e.alarm = 0;
        let start = e.now;
        while e.pc != 0x50 {
            e.run::<true>();
        }
        e.now - start
    };
    assert_eq!(arrive(0x76), arrive(0x00) + 4);
}

#[test]
fn stop_resets_div_and_waits_for_a_button() {
    let mut e = machine(&[(0x150, &[0x10, 0x04, 0x04, 0x18, 0xFE])]);
    (e.pc, e.ie, e.iflag, e.regs) = (0x150, 0, 0, [0; 8]);
    // 選方向鍵那一排，不然按了也沒有線路會變
    e.write(0xFF00, 0x20);
    e.frame();
    assert_eq!((e.mode, e.pc), (Mode::Stop, 0x152), "後面那個位元組要跳過");
    let (now, div) = (e.now, e.timer.counter(e.now));
    e.frame();
    assert_eq!((e.now, e.timer.counter(e.now)), (now, div), "停著的時候整台都不動");
    assert!(div < 16);
    e.set_button(0, 7, true);
    e.frame();
    assert_eq!((e.mode, e.regs[0]), (Mode::Run, 1));
}

#[test]
fn stop_with_a_button_held_only_halts() {
    let mut e = machine(&[(0x150, &[0x10, 0x04, 0x04, 0x18, 0xFE])]);
    (e.pc, e.ie, e.iflag, e.regs) = (0x150, 0, 0, [0; 8]);
    e.write(0xFF00, 0x20);
    e.set_button(0, 7, true);
    e.frame();
    assert_eq!((e.mode, e.pc), (Mode::Halt, 0x152), "一樣跳過後面那個位元組");
    let now = e.now;
    e.frame();
    assert_eq!((e.mode, e.now - now), (Mode::Halt, FRAME), "時間照樣走");
}

#[test]
fn unknown_instructions_freeze_the_cpu_but_not_the_console() {
    for op in [0xD3, 0xDB, 0xDD, 0xE3, 0xE4, 0xEB, 0xEC, 0xED, 0xF4, 0xFC, 0xFD] {
        let mut e = machine(&[(0x150, &[op, 0x04])]);
        (e.pc, e.regs, e.ie, e.ime) = (0x150, [0; 8], 0x1F, true);
        e.set_audio_sample_rate(48000.0);
        for _ in 0..3 {
            e.frame();
        }
        assert_eq!((e.pc, e.regs[0]), (0x151, 0), "{op:02X}");
        assert!(e.consume_audio_samples() > 2 * 800, "聲音要繼續");
        assert!(e.now > e.frame_end && e.frame_end > FRAME, "畫面要繼續");
    }
}

// ===== 開機後的樣子 =====

#[test]
fn power_on_values_match_the_boot_program() {
    // 標頭的檢查碼是 0 的時候，兩個進位旗標沒有設
    assert_eq!(machine(&[]).regs[F], 0x80);
    let mut e = machine(&[(0x104, &[0xCE]), (0x133, &[0x3E]), (0x14D, &[0x66])]);
    assert_eq!((e.pair(0), e.pair(1), e.pair(2), e.regs[A], e.regs[F]), (0x0013, 0x00D8, 0x014D, 0x01, 0xB0));
    assert_eq!((e.sp, e.pc, e.ime), (0xFFFE, 0x100, false));
    let io = [
        (0x00, 0xCF), (0x01, 0x00), (0x02, 0x7E), (0x03, 0xFF), (0x04, 0xAB), (0x05, 0x00), (0x06, 0x00), (0x07, 0xF8), (0x08, 0xFF), (0x0F, 0xE1),
        (0x10, 0x80), (0x11, 0xBF), (0x12, 0xF3), (0x13, 0xFF), (0x14, 0xBF), (0x15, 0xFF), (0x16, 0x3F), (0x17, 0x00), (0x18, 0xFF), (0x19, 0xBF),
        (0x1A, 0x7F), (0x1B, 0xFF), (0x1C, 0x9F), (0x1D, 0xFF), (0x1E, 0xBF), (0x1F, 0xFF), (0x20, 0xFF), (0x21, 0x00), (0x22, 0x00), (0x23, 0xBF),
        (0x24, 0x77), (0x25, 0xF3), (0x26, 0xF1), (0x27, 0xFF), (0x40, 0x91), (0x41, 0x85), (0x42, 0x00), (0x43, 0x00), (0x44, 0x00), (0x45, 0x00),
        (0x46, 0xFF), (0x47, 0xFC), (0x4A, 0x00), (0x4B, 0x00), (0x4C, 0xFF), (0x7F, 0xFF), (0xFF, 0x00),
    ];
    let t = e.now;
    for (a, want) in io {
        // 都在開機完的那一刻讀
        e.now = t;
        assert_eq!(e.read(0xFF00 | a), want, "FF{a:02X}");
    }
    // 商標放大兩倍留在 VRAM，排成兩列
    assert_eq!(e.ppu.vram[0x10..0x18], [0xF0, 0, 0xF0, 0, 0xFC, 0, 0xFC, 0]);
    assert_eq!(e.ppu.vram[0x188..0x190], [0x0F, 0, 0x0F, 0, 0xFC, 0, 0xFC, 0]);
    assert_eq!((e.ppu.vram[0x1904], e.ppu.vram[0x1910], e.ppu.vram[0x192F]), (1, 25, 24));
}
