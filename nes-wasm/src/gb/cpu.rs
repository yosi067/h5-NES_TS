// ============================================================
// Game Boy CPU (SM83)：指令
// ============================================================
// 每讀寫一次記憶體，或內部空轉一次，都是一個 M-cycle（4 T）。順序和真機相同，
// 所以指令做到一半時，圖形、計時器看到的時間也是對的。
// ============================================================

use super::emulator::{GbEmulator, Mode};

const Z: u8 = 0x80;
const N: u8 = 0x40;
const H: u8 = 0x20;
const C: u8 = 0x10;

/// 暫存器照指令裡的編號排：B C D E H L (HL) A；6 號指令裡是 (HL)，剛好空出來放 F
pub(super) const F: usize = 6;
pub(super) const A: usize = 7;

fn zero(v: u8) -> u8 {
    ((v == 0) as u8) << 7
}

impl GbEmulator {
    pub(super) fn pair(&self, i: usize) -> u16 {
        u16::from_be_bytes([self.regs[i * 2], self.regs[i * 2 + 1]])
    }

    pub(super) fn set_pair(&mut self, i: usize, v: u16) {
        [self.regs[i * 2], self.regs[i * 2 + 1]] = v.to_be_bytes();
    }

    fn hl(&self) -> u16 {
        self.pair(2)
    }

    /// 指令第 4–5 位元選的 16 位元暫存器，3 號是 SP
    fn wide(&self, op: u8) -> u16 {
        match op >> 4 & 3 {
            3 => self.sp,
            i => self.pair(i as usize),
        }
    }

    fn set_wide(&mut self, op: u8, v: u16) {
        match op >> 4 & 3 {
            3 => self.sp = v,
            i => self.set_pair(i as usize, v),
        }
    }

    #[inline(always)]
    pub(super) fn fetch(&mut self) -> u8 {
        let v = self.read(self.pc);
        self.pc = self.pc.wrapping_add(1);
        v
    }

    fn fetch_wide(&mut self) -> u16 {
        let low = self.fetch();
        u16::from_le_bytes([low, self.fetch()])
    }

    fn source(&mut self, op: u8) -> u8 {
        match op & 7 {
            6 => self.read(self.hl()),
            r => self.regs[r as usize],
        }
    }

    fn store(&mut self, op: u8, v: u8) {
        match op & 7 {
            6 => self.write(self.hl(), v),
            r => self.regs[r as usize] = v,
        }
    }

    /// 空轉一個 M-cycle
    fn idle(&mut self) {
        self.now += 4;
    }

    /// 空轉，但位址線上放著 a：指到 OAM 時會弄壞它
    fn idle_on(&mut self, a: u16) {
        self.touch(a);
        self.now += 4;
    }

    pub(super) fn touch(&mut self, a: u16) {
        if a >> 8 == 0xFE {
            self.ppu.oam_bug(self.now);
        }
    }

    fn push(&mut self, v: u16) {
        self.idle_on(self.sp);
        let [high, low] = v.to_be_bytes();
        self.sp = self.sp.wrapping_sub(1);
        self.write(self.sp, high);
        self.sp = self.sp.wrapping_sub(1);
        self.write(self.sp, low);
    }

    fn pop(&mut self) -> u16 {
        let low = self.read(self.sp);
        let high = self.read(self.sp.wrapping_add(1));
        self.sp = self.sp.wrapping_add(2);
        u16::from_le_bytes([low, high])
    }

    /// NZ、Z、NC、C
    fn condition(&self, op: u8) -> bool {
        let flag = if op & 0x10 != 0 { C } else { Z };
        (self.regs[F] & flag != 0) == (op & 8 != 0)
    }

    fn jump_relative(&mut self, taken: bool) {
        let offset = self.fetch() as i8;
        if taken {
            self.idle_on(self.pc);
            self.pc = self.pc.wrapping_add(offset as u16);
        }
    }

    fn jump(&mut self, taken: bool) {
        let to = self.fetch_wide();
        if taken {
            self.idle();
            self.pc = to;
        }
    }

    fn call(&mut self, taken: bool) {
        let to = self.fetch_wide();
        if taken {
            self.push(self.pc);
            self.pc = to;
        }
    }

    fn ret(&mut self) {
        self.pc = self.pop();
        self.idle();
    }

    fn carry(&self) -> u8 {
        self.regs[F] >> 4 & 1
    }

    fn add(&mut self, v: u8, carry: u8) {
        let a = self.regs[A];
        let sum = a as u32 + v as u32 + carry as u32;
        let r = sum as u8;
        // a ^ v ^ r 的每一位就是從下面進上來的進位
        self.regs[F] = zero(r) | ((a ^ v ^ r) & 0x10) << 1 | (sum >> 4) as u8 & C;
        self.regs[A] = r;
    }

    fn compare(&mut self, v: u8, carry: u8) -> u8 {
        let a = self.regs[A];
        let rest = (a as u32).wrapping_sub(v as u32 + carry as u32);
        let r = rest as u8;
        self.regs[F] = zero(r) | N | ((a ^ v ^ r) & 0x10) << 1 | (rest >> 4) as u8 & C;
        r
    }

    fn logic(&mut self, r: u8, half: u8) {
        self.regs[A] = r;
        self.regs[F] = zero(r) | half;
    }

    /// 0x80–0xBF 和 0xC6–0xFE 共用的八種運算
    fn alu(&mut self, op: u8, v: u8) {
        let a = self.regs[A];
        match op >> 3 & 7 {
            0 => self.add(v, 0),
            1 => self.add(v, self.carry()),
            2 => self.regs[A] = self.compare(v, 0),
            3 => self.regs[A] = self.compare(v, self.carry()),
            4 => self.logic(a & v, H),
            5 => self.logic(a ^ v, 0),
            6 => self.logic(a | v, 0),
            _ => _ = self.compare(v, 0),
        }
    }

    /// 移位與旋轉，0x00–0x3F 的 CB 指令
    fn shift(&mut self, op: u8, v: u8) -> u8 {
        let carry = self.carry();
        let (r, out) = match op >> 3 & 7 {
            0 => (v.rotate_left(1), v >> 7),
            1 => (v.rotate_right(1), v & 1),
            2 => (v << 1 | carry, v >> 7),
            3 => (v >> 1 | carry << 7, v & 1),
            4 => (v << 1, v >> 7),
            5 => ((v as i8 >> 1) as u8, v & 1),
            6 => (v.rotate_left(4), 0),
            _ => (v >> 1, v & 1),
        };
        self.regs[F] = zero(r) | out << 4;
        r
    }

    fn extended(&mut self) {
        let op = self.fetch();
        let v = self.source(op);
        let bit = 1 << (op >> 3 & 7);
        match op >> 6 {
            0 => {
                let r = self.shift(op, v);
                self.store(op, r);
            }
            1 => self.regs[F] = self.regs[F] & C | H | zero(v & bit),
            2 => self.store(op, v & !bit),
            _ => self.store(op, v | bit),
        }
    }

    fn decimal_adjust(&mut self) {
        let (a, f) = (self.regs[A], self.regs[F]);
        let mut fix = 0;
        let mut carry = f & C;
        if f & H != 0 || f & N == 0 && a & 15 > 9 {
            fix = 6;
        }
        if f & C != 0 || f & N == 0 && a > 0x99 {
            fix |= 0x60;
            carry = C;
        }
        let r = if f & N != 0 { a.wrapping_sub(fix) } else { a.wrapping_add(fix) };
        self.regs[A] = r;
        self.regs[F] = zero(r) | f & N | carry;
    }

    fn add_offset(&mut self) -> u16 {
        let v = self.fetch() as i8 as u16;
        let r = self.sp.wrapping_add(v);
        let carries = self.sp ^ v ^ r;
        self.regs[F] = (carries & 0x10) as u8 * 2 | (carries >> 4 & 0x10) as u8;
        r
    }

    #[inline(always)]
    pub(super) fn execute(&mut self, op: u8) {
        match op {
            0x00 => {}
            0x01 | 0x11 | 0x21 | 0x31 => {
                let v = self.fetch_wide();
                self.set_wide(op, v);
            }
            0x02 | 0x12 => self.write(self.wide(op), self.regs[A]),
            0x0A | 0x1A => self.regs[A] = self.read(self.wide(op)),
            0x22 | 0x32 => {
                let a = self.hl();
                self.write(a, self.regs[A]);
                self.set_pair(2, if op == 0x22 { a.wrapping_add(1) } else { a.wrapping_sub(1) });
            }
            0x2A | 0x3A => {
                let a = self.hl();
                self.regs[A] = self.read(a);
                self.set_pair(2, if op == 0x2A { a.wrapping_add(1) } else { a.wrapping_sub(1) });
            }
            0x03 | 0x13 | 0x23 | 0x33 => {
                let v = self.wide(op);
                self.idle_on(v);
                self.set_wide(op, v.wrapping_add(1));
            }
            0x0B | 0x1B | 0x2B | 0x3B => {
                let v = self.wide(op);
                self.idle_on(v);
                self.set_wide(op, v.wrapping_sub(1));
            }
            0x04 | 0x0C | 0x14 | 0x1C | 0x24 | 0x2C | 0x34 | 0x3C => {
                let r = self.source(op >> 3).wrapping_add(1);
                self.regs[F] = self.regs[F] & C | zero(r) | ((r & 15 == 0) as u8) << 5;
                self.store(op >> 3, r);
            }
            0x05 | 0x0D | 0x15 | 0x1D | 0x25 | 0x2D | 0x35 | 0x3D => {
                let r = self.source(op >> 3).wrapping_sub(1);
                self.regs[F] = self.regs[F] & C | zero(r) | N | ((r & 15 == 15) as u8) << 5;
                self.store(op >> 3, r);
            }
            0x06 | 0x0E | 0x16 | 0x1E | 0x26 | 0x2E | 0x36 | 0x3E => {
                let v = self.fetch();
                self.store(op >> 3, v);
            }
            0x07 | 0x0F | 0x17 | 0x1F => {
                self.regs[A] = self.shift(op, self.regs[A]);
                self.regs[F] &= C;
            }
            0x08 => {
                let a = self.fetch_wide();
                let [low, high] = self.sp.to_le_bytes();
                self.write(a, low);
                self.write(a.wrapping_add(1), high);
            }
            0x09 | 0x19 | 0x29 | 0x39 => {
                let (a, v) = (self.hl(), self.wide(op));
                self.idle();
                let sum = a as u32 + v as u32;
                self.regs[F] = self.regs[F] & Z | ((a ^ v ^ sum as u16) >> 7) as u8 & H | (sum >> 12) as u8 & C;
                self.set_pair(2, sum as u16);
            }
            0x10 => self.stop(),
            0x18 => self.jump_relative(true),
            0x20 | 0x28 | 0x30 | 0x38 => self.jump_relative(self.condition(op)),
            0x27 => self.decimal_adjust(),
            0x2F => {
                self.regs[A] = !self.regs[A];
                self.regs[F] |= N | H;
            }
            0x37 => self.regs[F] = self.regs[F] & Z | C,
            0x3F => self.regs[F] = self.regs[F] & (Z | C) ^ C,
            0x76 => self.halt(),
            0x40..=0x7F => {
                let v = self.source(op);
                self.store(op >> 3, v);
            }
            0x80..=0xBF => {
                let v = self.source(op);
                self.alu(op, v);
            }
            0xC6 | 0xCE | 0xD6 | 0xDE | 0xE6 | 0xEE | 0xF6 | 0xFE => {
                let v = self.fetch();
                self.alu(op, v);
            }
            0xC0 | 0xC8 | 0xD0 | 0xD8 => {
                self.idle();
                if self.condition(op) {
                    self.ret();
                }
            }
            0xC9 => self.ret(),
            0xD9 => {
                self.ret();
                self.ime = true;
                self.alarm = 0;
            }
            0xC1 | 0xD1 | 0xE1 => {
                let v = self.pop();
                self.set_pair((op >> 4 & 3) as usize, v);
            }
            0xF1 => [self.regs[F], self.regs[A]] = (self.pop() & 0xFFF0).to_le_bytes(),
            0xC5 | 0xD5 | 0xE5 => self.push(self.pair((op >> 4 & 3) as usize)),
            0xF5 => self.push(u16::from_le_bytes([self.regs[F], self.regs[A]])),
            0xC2 | 0xCA | 0xD2 | 0xDA => self.jump(self.condition(op)),
            0xC3 => self.jump(true),
            0xE9 => self.pc = self.hl(),
            0xC4 | 0xCC | 0xD4 | 0xDC => self.call(self.condition(op)),
            0xCD => self.call(true),
            0xC7 | 0xCF | 0xD7 | 0xDF | 0xE7 | 0xEF | 0xF7 | 0xFF => {
                self.push(self.pc);
                self.pc = (op & 0x38) as u16;
            }
            0xCB => self.extended(),
            0xE0 => {
                let a = self.fetch();
                self.write(0xFF00 | a as u16, self.regs[A]);
            }
            0xF0 => {
                let a = self.fetch();
                self.regs[A] = self.read(0xFF00 | a as u16);
            }
            0xE2 => self.write(0xFF00 | self.regs[1] as u16, self.regs[A]),
            0xF2 => self.regs[A] = self.read(0xFF00 | self.regs[1] as u16),
            0xEA => {
                let a = self.fetch_wide();
                self.write(a, self.regs[A]);
            }
            0xFA => {
                let a = self.fetch_wide();
                self.regs[A] = self.read(a);
            }
            0xE8 => {
                self.sp = self.add_offset();
                self.idle();
                self.idle();
            }
            0xF8 => {
                let v = self.add_offset();
                self.set_pair(2, v);
                self.idle();
            }
            0xF9 => {
                self.sp = self.hl();
                self.idle_on(self.sp);
            }
            0xF3 => self.ime = false,
            0xFB => {
                // 開中斷要等下一個指令做完才有效
                if !self.ime {
                    self.ime = true;
                    self.ei_guard = true;
                    self.alarm = 0;
                }
            }
            // 沒有這種指令：CPU 整個卡死
            0xD3 | 0xDB | 0xDD | 0xE3 | 0xE4 | 0xEB | 0xEC | 0xED | 0xF4 | 0xFC | 0xFD => {
                self.mode = Mode::Locked;
                self.alarm = 0;
            }
        }
    }
}
