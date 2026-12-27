// ============================================================
// SPC700：超任的音效處理器
// ============================================================
// 每個指令都照真機的匯流排動作走：讀、寫、空轉各佔一個時脈（約 1.025 MHz）。
// 計時器和 S-DSP 跟著同一個時鐘走，所以遊戲在指令中途讀到的值也會和真機一樣。
// ============================================================

use super::apu::Apu;

const N: u8 = 0x80;
const V: u8 = 0x40;
const P: u8 = 0x20;
const B: u8 = 0x10;
const H: u8 = 0x08;
const I: u8 = 0x04;
const Z: u8 = 0x02;
const C: u8 = 0x01;

/// 每個指令最多要幾個時脈（分支算有跳的）。用來判斷剩下的時間夠不夠做完一整個指令。
pub(super) static LONGEST: [u8; 256] = [
    2, 8, 4, 7, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 6, 8,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 4, 6,
    2, 8, 4, 7, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 7, 4,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 3, 8,
    2, 8, 4, 7, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 6, 6,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 4, 5, 2, 2, 4, 3,
    2, 8, 4, 7, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 7, 5,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 6,
    2, 8, 4, 7, 3, 4, 3, 6, 2, 6, 5, 4, 5, 2, 4, 5,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 12, 5,
    3, 8, 4, 7, 3, 4, 3, 6, 2, 6, 4, 4, 5, 2, 4, 4,
    4, 8, 4, 7, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 4,
    3, 8, 4, 7, 4, 5, 4, 7, 2, 5, 6, 4, 5, 2, 4, 9,
    4, 8, 4, 7, 5, 6, 6, 7, 4, 5, 5, 5, 2, 2, 8, 3,
    2, 8, 4, 7, 3, 4, 3, 6, 2, 4, 5, 3, 4, 3, 4, 2,
    4, 8, 4, 7, 4, 5, 5, 6, 3, 4, 5, 4, 2, 2, 6, 2,
];

impl Apu {
    // === 匯流排 ===

    #[inline(always)]
    fn fetch(&mut self) -> u8 {
        let value = self.rd(self.pc);
        self.pc = self.pc.wrapping_add(1);
        value
    }

    #[inline(always)]
    fn fetch16(&mut self) -> u16 {
        let low = self.fetch();
        u16::from_le_bytes([low, self.fetch()])
    }

    /// 直接頁：旗標 P 決定是第 0 頁還是第 1 頁；加上索引後不會跨頁
    #[inline(always)]
    fn dp(&self, offset: u8) -> u16 {
        ((self.psw & P) as u16) << 3 | offset as u16
    }

    #[inline(always)]
    fn rd_dp(&mut self, offset: u8) -> u8 {
        self.rd(self.dp(offset))
    }

    #[inline(always)]
    fn wr_dp(&mut self, offset: u8, value: u8) {
        self.wr(self.dp(offset), value);
    }

    #[inline(always)]
    fn push(&mut self, value: u8) {
        self.idle();
        self.ram[0x100 | self.sp as usize] = value;
        self.sp = self.sp.wrapping_sub(1);
    }

    #[inline(always)]
    fn pop(&mut self) -> u8 {
        self.idle();
        self.sp = self.sp.wrapping_add(1);
        self.ram[0x100 | self.sp as usize]
    }

    // === 旗標 ===

    #[inline(always)]
    fn put(&mut self, flag: u8, on: bool) {
        self.psw = if on { self.psw | flag } else { self.psw & !flag };
    }

    #[inline(always)]
    fn nz(&mut self, value: u8) {
        self.psw = self.psw & !(N | Z) | value & N | if value == 0 { Z } else { 0 };
    }

    // === 運算 ===

    /// 0 OR、1 AND、2 EOR、3 CMP、4 ADC、5 SBC：編號就是指令的高三位
    #[inline(always)]
    fn alu(&mut self, kind: u8, a: u8, b: u8) -> u8 {
        let r = match kind {
            0 => a | b,
            1 => a & b,
            2 => a ^ b,
            3 => {
                self.compare(a, b);
                return a;
            }
            4 => return self.add(a, b),
            _ => return self.add(a, !b),
        };
        self.nz(r);
        r
    }

    #[inline(always)]
    fn compare(&mut self, a: u8, b: u8) {
        self.put(C, a >= b);
        self.nz(a.wrapping_sub(b));
    }

    #[inline(always)]
    fn add(&mut self, a: u8, b: u8) -> u8 {
        let sum = a as u16 + b as u16 + (self.psw & C) as u16;
        let r = sum as u8;
        self.put(V, (a ^ r) & (b ^ r) & 0x80 != 0);
        self.put(H, (a ^ b ^ r) & 0x10 != 0);
        self.put(C, sum > 0xFF);
        self.nz(r);
        r
    }

    /// 0 ASL、1 ROL、2 LSR、3 ROR、4 DEC、5 INC：編號就是指令的高三位
    #[inline(always)]
    fn shift(&mut self, kind: u8, v: u8) -> u8 {
        let carry = self.psw & C;
        let r = match kind {
            0 => { self.put(C, v & 0x80 != 0); v << 1 }
            1 => { self.put(C, v & 0x80 != 0); v << 1 | carry }
            2 => { self.put(C, v & 1 != 0); v >> 1 }
            3 => { self.put(C, v & 1 != 0); v >> 1 | carry << 7 }
            4 => v.wrapping_sub(1),
            _ => v.wrapping_add(1),
        };
        self.nz(r);
        r
    }

    fn branch(&mut self, taken: bool) {
        let offset = self.fetch() as i8;
        if taken {
            self.idle();
            self.idle();
            self.pc = self.pc.wrapping_add(offset as u16);
        }
    }

    fn call(&mut self, target: u16) {
        self.push((self.pc >> 8) as u8);
        self.push(self.pc as u8);
        self.pc = target;
    }

    /// 位元運算的位址：低 13 位元是位址，高 3 位元是第幾個位元
    #[inline(always)]
    fn bit_operand(&mut self) -> (u16, u8) {
        let word = self.fetch16();
        (word & 0x1FFF, (word >> 13) as u8)
    }

    /// [dp+X]：先加再讀，指標不會跨頁
    #[inline(always)]
    fn indexed_pointer(&mut self) -> u16 {
        let at = self.fetch().wrapping_add(self.x);
        self.idle();
        let low = self.rd_dp(at);
        u16::from_le_bytes([low, self.rd_dp(at.wrapping_add(1))])
    }

    #[inline(always)]
    fn pointer(&mut self, at: u8) -> u16 {
        let low = self.rd_dp(at);
        u16::from_le_bytes([low, self.rd_dp(at.wrapping_add(1))])
    }

    /// 做完一整個指令
    pub fn step(&mut self) {
        let op = self.fetch();
        let kind = op >> 5;
        match op {
            // --- 運算：八種定址方式 ---
            0x04 | 0x24 | 0x44 | 0x64 | 0x84 | 0xA4 => { let at = self.fetch(); let b = self.rd_dp(at); self.a = self.alu(kind, self.a, b); }
            0x05 | 0x25 | 0x45 | 0x65 | 0x85 | 0xA5 => { let at = self.fetch16(); let b = self.rd(at); self.a = self.alu(kind, self.a, b); }
            0x06 | 0x26 | 0x46 | 0x66 | 0x86 | 0xA6 => { self.idle(); let b = self.rd_dp(self.x); self.a = self.alu(kind, self.a, b); }
            0x07 | 0x27 | 0x47 | 0x67 | 0x87 | 0xA7 => { let at = self.indexed_pointer(); let b = self.rd(at); self.a = self.alu(kind, self.a, b); }
            0x08 | 0x28 | 0x48 | 0x68 | 0x88 | 0xA8 => { let b = self.fetch(); self.a = self.alu(kind, self.a, b); }
            0x09 | 0x29 | 0x49 | 0x69 | 0x89 | 0xA9 => {
                let from = self.fetch();
                let b = self.rd_dp(from);
                let to = self.fetch();
                let a = self.rd_dp(to);
                let r = self.alu(kind, a, b);
                if op == 0x69 { self.idle() } else { self.wr_dp(to, r) }
            }
            0x14 | 0x34 | 0x54 | 0x74 | 0x94 | 0xB4 => { let at = self.fetch().wrapping_add(self.x); self.idle(); let b = self.rd_dp(at); self.a = self.alu(kind, self.a, b); }
            0x15 | 0x35 | 0x55 | 0x75 | 0x95 | 0xB5 => { let at = self.fetch16().wrapping_add(self.x as u16); self.idle(); let b = self.rd(at); self.a = self.alu(kind, self.a, b); }
            0x16 | 0x36 | 0x56 | 0x76 | 0x96 | 0xB6 => { let at = self.fetch16().wrapping_add(self.y as u16); self.idle(); let b = self.rd(at); self.a = self.alu(kind, self.a, b); }
            0x17 | 0x37 | 0x57 | 0x77 | 0x97 | 0xB7 => {
                let at = self.fetch();
                self.idle();
                let at = self.pointer(at).wrapping_add(self.y as u16);
                let b = self.rd(at);
                self.a = self.alu(kind, self.a, b);
            }
            0x18 | 0x38 | 0x58 | 0x78 | 0x98 | 0xB8 => {
                let b = self.fetch();
                let to = self.fetch();
                let a = self.rd_dp(to);
                let r = self.alu(kind, a, b);
                if op == 0x78 { self.idle() } else { self.wr_dp(to, r) }
            }
            0x19 | 0x39 | 0x59 | 0x79 | 0x99 | 0xB9 => {
                self.idle();
                let b = self.rd_dp(self.y);
                let a = self.rd_dp(self.x);
                let r = self.alu(kind, a, b);
                if op == 0x79 { self.idle() } else { self.wr_dp(self.x, r) }
            }

            // --- 移位、加一、減一 ---
            0x0B | 0x2B | 0x4B | 0x6B | 0x8B | 0xAB => { let at = self.fetch(); let v = self.rd_dp(at); let r = self.shift(kind, v); self.wr_dp(at, r); }
            0x0C | 0x2C | 0x4C | 0x6C | 0x8C | 0xAC => { let at = self.fetch16(); let v = self.rd(at); let r = self.shift(kind, v); self.wr(at, r); }
            0x1B | 0x3B | 0x5B | 0x7B | 0x9B | 0xBB => { let at = self.fetch().wrapping_add(self.x); self.idle(); let v = self.rd_dp(at); let r = self.shift(kind, v); self.wr_dp(at, r); }
            0x1C | 0x3C | 0x5C | 0x7C | 0x9C | 0xBC => { self.idle(); self.a = self.shift(kind, self.a); }
            0x1D => { self.idle(); self.x = self.shift(4, self.x); }
            0x3D => { self.idle(); self.x = self.shift(5, self.x); }
            0xDC => { self.idle(); self.y = self.shift(4, self.y); }
            0xFC => { self.idle(); self.y = self.shift(5, self.y); }

            // --- 單一位元 ---
            0x02 | 0x22 | 0x42 | 0x62 | 0x82 | 0xA2 | 0xC2 | 0xE2 => { let at = self.fetch(); let v = self.rd_dp(at); self.wr_dp(at, v | 1 << kind); }
            0x12 | 0x32 | 0x52 | 0x72 | 0x92 | 0xB2 | 0xD2 | 0xF2 => { let at = self.fetch(); let v = self.rd_dp(at); self.wr_dp(at, v & !(1 << kind)); }
            0x03 | 0x23 | 0x43 | 0x63 | 0x83 | 0xA3 | 0xC3 | 0xE3 => { let at = self.fetch(); let v = self.rd_dp(at); self.idle(); self.branch(v >> kind & 1 != 0); }
            0x13 | 0x33 | 0x53 | 0x73 | 0x93 | 0xB3 | 0xD3 | 0xF3 => { let at = self.fetch(); let v = self.rd_dp(at); self.idle(); self.branch(v >> kind & 1 == 0); }
            0x0A | 0x2A => { let (at, bit) = self.bit_operand(); let v = (self.rd(at) >> bit & 1) ^ kind; self.idle(); self.psw |= v; }
            0x4A | 0x6A => { let (at, bit) = self.bit_operand(); let v = (self.rd(at) >> bit & 1) ^ (kind & 1); self.psw &= !C | v; }
            0x8A => { let (at, bit) = self.bit_operand(); let v = self.rd(at) >> bit & 1; self.idle(); self.psw ^= v; }
            0xAA => { let (at, bit) = self.bit_operand(); let v = self.rd(at) >> bit & 1; self.psw = self.psw & !C | v; }
            0xCA => { let (at, bit) = self.bit_operand(); let v = self.rd(at); self.idle(); self.wr(at, v & !(1 << bit) | (self.psw & C) << bit); }
            0xEA => { let (at, bit) = self.bit_operand(); let v = self.rd(at); self.wr(at, v ^ 1 << bit); }
            0x0E | 0x4E => {
                let at = self.fetch16();
                let v = self.rd(at);
                self.nz(self.a.wrapping_sub(v));
                self.rd(at);
                self.wr(at, if op == 0x0E { v | self.a } else { v & !self.a });
            }

            // --- 跳躍 ---
            0x10 => self.branch(self.psw & N == 0),
            0x30 => self.branch(self.psw & N != 0),
            0x50 => self.branch(self.psw & V == 0),
            0x70 => self.branch(self.psw & V != 0),
            0x90 => self.branch(self.psw & C == 0),
            0xB0 => self.branch(self.psw & C != 0),
            0xD0 => self.branch(self.psw & Z == 0),
            0xF0 => self.branch(self.psw & Z != 0),
            0x2F => self.branch(true),
            0x2E => { let at = self.fetch(); let v = self.rd_dp(at); self.idle(); self.branch(self.a != v); }
            0xDE => { let at = self.fetch().wrapping_add(self.x); self.idle(); let v = self.rd_dp(at); self.idle(); self.branch(self.a != v); }
            0x6E => { let at = self.fetch(); let v = self.rd_dp(at).wrapping_sub(1); self.wr_dp(at, v); self.branch(v != 0); }
            0xFE => { self.idle(); self.idle(); self.y = self.y.wrapping_sub(1); self.branch(self.y != 0); }
            0x5F => self.pc = self.fetch16(),
            0x1F => { let at = self.fetch16().wrapping_add(self.x as u16); self.idle(); let low = self.rd(at); self.pc = u16::from_le_bytes([low, self.rd(at.wrapping_add(1))]); }
            0x3F => { let to = self.fetch16(); self.idle(); self.call(to); self.idle(); self.idle(); }
            0x4F => { let to = 0xFF00 | self.fetch() as u16; self.idle(); self.call(to); self.idle(); }
            0x01 | 0x11 | 0x21 | 0x31 | 0x41 | 0x51 | 0x61 | 0x71 | 0x81 | 0x91 | 0xA1 | 0xB1 | 0xC1 | 0xD1 | 0xE1 | 0xF1 => {
                self.idle();
                self.idle();
                self.call(0);
                self.idle();
                let at = 0xFFDE - ((op >> 4) as u16) * 2;
                let low = self.rd(at);
                self.pc = u16::from_le_bytes([low, self.rd(at + 1)]);
            }
            0x0F => {
                self.idle();
                self.call(0);
                self.push(self.psw);
                self.idle();
                let low = self.rd(0xFFDE);
                self.pc = u16::from_le_bytes([low, self.rd(0xFFDF)]);
                self.psw = self.psw & !I | B;
            }
            0x6F => { self.idle(); self.idle(); let low = self.pop(); self.pc = u16::from_le_bytes([low, self.pop()]); }
            0x7F => { self.idle(); self.idle(); self.psw = self.pop(); let low = self.pop(); self.pc = u16::from_le_bytes([low, self.pop()]); }

            // --- 堆疊 ---
            0x0D => { self.idle(); self.push(self.psw); self.idle(); }
            0x2D => { self.idle(); self.push(self.a); self.idle(); }
            0x4D => { self.idle(); self.push(self.x); self.idle(); }
            0x6D => { self.idle(); self.push(self.y); self.idle(); }
            0x8E => { self.idle(); self.idle(); self.psw = self.pop(); }
            0xAE => { self.idle(); self.idle(); self.a = self.pop(); }
            0xCE => { self.idle(); self.idle(); self.x = self.pop(); }
            0xEE => { self.idle(); self.idle(); self.y = self.pop(); }

            // --- 16 位元 ---
            0x1A | 0x3A => {
                let at = self.fetch();
                let change = if op == 0x3A { 1u16 } else { 0xFFFF };
                let low = self.rd_dp(at) as u16;
                self.wr_dp(at, low.wrapping_add(change) as u8);
                let high = self.rd_dp(at.wrapping_add(1)) as u16;
                let r = (high << 8 | low).wrapping_add(change);
                self.wr_dp(at.wrapping_add(1), (r >> 8) as u8);
                self.nz16(r);
            }
            0x5A => {
                let at = self.fetch();
                let v = self.pointer(at);
                let ya = u16::from_le_bytes([self.a, self.y]);
                self.put(C, ya >= v);
                self.nz16(ya.wrapping_sub(v));
            }
            0x7A | 0x9A => {
                let at = self.fetch();
                let low = self.rd_dp(at);
                self.idle();
                let high = self.rd_dp(at.wrapping_add(1));
                let (low, high) = if op == 0x7A { (low, high) } else { (!low, !high) };
                self.put(C, op == 0x9A);
                self.a = self.add(self.a, low);
                self.y = self.add(self.y, high);
                self.nz16(u16::from_le_bytes([self.a, self.y]));
            }
            0xBA => {
                let at = self.fetch();
                self.a = self.rd_dp(at);
                self.idle();
                self.y = self.rd_dp(at.wrapping_add(1));
                self.nz16(u16::from_le_bytes([self.a, self.y]));
            }
            0xDA => { let at = self.fetch(); self.rd_dp(at); self.wr_dp(at, self.a); self.wr_dp(at.wrapping_add(1), self.y); }
            0xCF => {
                self.idles(8);
                let r = self.y as u16 * self.a as u16;
                [self.a, self.y] = r.to_le_bytes();
                self.nz(self.y);
            }
            0x9E => {
                self.idles(11);
                let (ya, x) = (u16::from_le_bytes([self.a, self.y]) as u32, self.x as u32);
                self.put(V, self.y >= self.x);
                self.put(H, self.y & 15 >= self.x & 15);
                if (self.y as u32) < x << 1 {
                    self.a = (ya / x) as u8;
                    self.y = (ya % x) as u8;
                } else {
                    // 商超過 9 位元時，真機的除法器會算出這種值
                    let rest = ya - (x << 9);
                    self.a = (255 - rest / (256 - x)) as u8;
                    self.y = (x + rest % (256 - x)) as u8;
                }
                self.nz(self.a);
            }
            0xDF => {
                self.idles(2);
                if self.psw & C != 0 || self.a > 0x99 { self.a = self.a.wrapping_add(0x60); self.psw |= C; }
                if self.psw & H != 0 || self.a & 15 > 9 { self.a = self.a.wrapping_add(6); }
                self.nz(self.a);
            }
            0xBE => {
                self.idles(2);
                if self.psw & C == 0 || self.a > 0x99 { self.a = self.a.wrapping_sub(0x60); self.psw &= !C; }
                if self.psw & H == 0 || self.a & 15 > 9 { self.a = self.a.wrapping_sub(6); }
                self.nz(self.a);
            }
            0x9F => { self.idles(4); self.a = self.a.rotate_left(4); self.nz(self.a); }

            // --- 比較 X、Y ---
            0xC8 => { let v = self.fetch(); self.compare(self.x, v); }
            0x3E => { let at = self.fetch(); let v = self.rd_dp(at); self.compare(self.x, v); }
            0x1E => { let at = self.fetch16(); let v = self.rd(at); self.compare(self.x, v); }
            0xAD => { let v = self.fetch(); self.compare(self.y, v); }
            0x7E => { let at = self.fetch(); let v = self.rd_dp(at); self.compare(self.y, v); }
            0x5E => { let at = self.fetch16(); let v = self.rd(at); self.compare(self.y, v); }

            // --- 搬進暫存器 ---
            0xE8 => { self.a = self.fetch(); self.nz(self.a); }
            0xE4 => { let at = self.fetch(); self.a = self.rd_dp(at); self.nz(self.a); }
            0xE5 => { let at = self.fetch16(); self.a = self.rd(at); self.nz(self.a); }
            0xE6 => { self.idle(); self.a = self.rd_dp(self.x); self.nz(self.a); }
            0xBF => { self.idle(); self.a = self.rd_dp(self.x); self.idle(); self.x = self.x.wrapping_add(1); self.nz(self.a); }
            0xE7 => { let at = self.indexed_pointer(); self.a = self.rd(at); self.nz(self.a); }
            0xF4 => { let at = self.fetch().wrapping_add(self.x); self.idle(); self.a = self.rd_dp(at); self.nz(self.a); }
            0xF5 => { let at = self.fetch16().wrapping_add(self.x as u16); self.idle(); self.a = self.rd(at); self.nz(self.a); }
            0xF6 => { let at = self.fetch16().wrapping_add(self.y as u16); self.idle(); self.a = self.rd(at); self.nz(self.a); }
            0xF7 => { let at = self.fetch(); self.idle(); let at = self.pointer(at).wrapping_add(self.y as u16); self.a = self.rd(at); self.nz(self.a); }
            0xCD => { self.x = self.fetch(); self.nz(self.x); }
            0xF8 => { let at = self.fetch(); self.x = self.rd_dp(at); self.nz(self.x); }
            0xE9 => { let at = self.fetch16(); self.x = self.rd(at); self.nz(self.x); }
            0xF9 => { let at = self.fetch().wrapping_add(self.y); self.idle(); self.x = self.rd_dp(at); self.nz(self.x); }
            0x8D => { self.y = self.fetch(); self.nz(self.y); }
            0xEB => { let at = self.fetch(); self.y = self.rd_dp(at); self.nz(self.y); }
            0xEC => { let at = self.fetch16(); self.y = self.rd(at); self.nz(self.y); }
            0xFB => { let at = self.fetch().wrapping_add(self.x); self.idle(); self.y = self.rd_dp(at); self.nz(self.y); }

            // --- 搬進記憶體：寫之前真機會先讀一次同一個位址 ---
            0xC4 => { let at = self.fetch(); self.rd_dp(at); self.wr_dp(at, self.a); }
            0xD8 => { let at = self.fetch(); self.rd_dp(at); self.wr_dp(at, self.x); }
            0xCB => { let at = self.fetch(); self.rd_dp(at); self.wr_dp(at, self.y); }
            0xC5 => { let at = self.fetch16(); self.rd(at); self.wr(at, self.a); }
            0xC9 => { let at = self.fetch16(); self.rd(at); self.wr(at, self.x); }
            0xCC => { let at = self.fetch16(); self.rd(at); self.wr(at, self.y); }
            0xC6 => { self.idle(); self.rd_dp(self.x); self.wr_dp(self.x, self.a); }
            0xAF => { self.idles(2); self.wr_dp(self.x, self.a); self.x = self.x.wrapping_add(1); }
            0xC7 => { let at = self.indexed_pointer(); self.rd(at); self.wr(at, self.a); }
            0xD4 => { let at = self.fetch().wrapping_add(self.x); self.idle(); self.rd_dp(at); self.wr_dp(at, self.a); }
            0xDB => { let at = self.fetch().wrapping_add(self.x); self.idle(); self.rd_dp(at); self.wr_dp(at, self.y); }
            0xD9 => { let at = self.fetch().wrapping_add(self.y); self.idle(); self.rd_dp(at); self.wr_dp(at, self.x); }
            0xD5 => { let at = self.fetch16().wrapping_add(self.x as u16); self.idle(); self.rd(at); self.wr(at, self.a); }
            0xD6 => { let at = self.fetch16().wrapping_add(self.y as u16); self.idle(); self.rd(at); self.wr(at, self.a); }
            0xD7 => { let at = self.fetch(); let at = self.pointer(at).wrapping_add(self.y as u16); self.idle(); self.rd(at); self.wr(at, self.a); }
            0x8F => { let v = self.fetch(); let at = self.fetch(); self.rd_dp(at); self.wr_dp(at, v); }
            0xFA => { let from = self.fetch(); let v = self.rd_dp(from); let to = self.fetch(); self.wr_dp(to, v); }

            // --- 暫存器之間 ---
            0x7D => { self.idle(); self.a = self.x; self.nz(self.a); }
            0xDD => { self.idle(); self.a = self.y; self.nz(self.a); }
            0x5D => { self.idle(); self.x = self.a; self.nz(self.x); }
            0xFD => { self.idle(); self.y = self.a; self.nz(self.y); }
            0x9D => { self.idle(); self.x = self.sp; self.nz(self.x); }
            0xBD => { self.idle(); self.sp = self.x; }

            // --- 旗標 ---
            0x20 => { self.idle(); self.psw &= !P; }
            0x40 => { self.idle(); self.psw |= P; }
            0x60 => { self.idle(); self.psw &= !C; }
            0x80 => { self.idle(); self.psw |= C; }
            0xE0 => { self.idle(); self.psw &= !(V | H); }
            0xED => { self.idles(2); self.psw ^= C; }
            0xA0 => { self.idles(2); self.psw |= I; }
            0xC0 => { self.idles(2); self.psw &= !I; }
            0x00 => self.idle(),

            // --- 停下來，要重開機才會再動 ---
            0xEF | 0xFF => { self.idle(); self.halted = true; }
        }
    }

    #[inline(always)]
    fn nz16(&mut self, value: u16) {
        self.psw = self.psw & !(N | Z) | (value >> 8) as u8 & N | if value == 0 { Z } else { 0 };
    }
}

#[cfg(test)]
mod tests {
    use super::super::apu::Apu;

    fn run(program: &[u8], setup: impl Fn(&mut Apu)) -> Apu {
        let mut apu = Apu::new();
        apu.pc = 0x200;
        apu.ram[0x200..0x200 + program.len()].copy_from_slice(program);
        setup(&mut apu);
        while apu.pc < 0x200 + program.len() as u16 {
            apu.step();
        }
        apu
    }

    /// 公開的測試資料：每個指令 1000 題，連每個時脈在匯流排上做什麼都有
    #[test]
    #[ignore = "先下載 github.com/SingleStepTests/spc700，再用 SPC700_TESTS 指到它的 v1 資料夾"]
    fn every_instruction_matches_the_public_test_set() {
        use serde_json::Value;
        let dir = std::env::var("SPC700_TESTS").unwrap();
        let number = |v: &Value, key: &str| v[key].as_u64().unwrap();
        let (mut done, mut wrong) = (0, vec![]);
        let mut apu = Apu::new();
        apu.boot_rom = false;
        for op in 0..=0xFFu8 {
            // 這兩個指令是停機，資料裡記的是它停住之後的樣子
            if matches!(op, 0xEF | 0xFF) { continue; }
            let text = std::fs::read_to_string(format!("{dir}/{op:02x}.json")).unwrap();
            for case in serde_json::from_str::<Vec<Value>>(&text).unwrap() {
                let (before, after) = (&case["initial"], &case["final"]);
                let cycles = case["cycles"].as_array().unwrap();
                // 資料把 $F0–$FF 當成普通記憶體，碰到的就跳過
                if cycles.iter().any(|c| matches!(c[0].as_u64(), Some(0xF0..=0xFF))) { continue; }
                apu.ram.fill(0);
                apu.bus_log.clear();
                apu.clock = 0;
                (apu.pc, apu.a, apu.x, apu.y, apu.sp, apu.psw) = (number(before, "pc") as u16, number(before, "a") as u8, number(before, "x") as u8, number(before, "y") as u8, number(before, "sp") as u8, number(before, "psw") as u8);
                for cell in before["ram"].as_array().unwrap() { apu.ram[cell[0].as_u64().unwrap() as usize] = cell[1].as_u64().unwrap() as u8; }
                apu.step();
                done += 1;
                let registers = [("pc", apu.pc as u64), ("a", apu.a as u64), ("x", apu.x as u64), ("y", apu.y as u64), ("sp", apu.sp as u64), ("psw", apu.psw as u64)];
                let mut bad: Vec<String> = registers.iter().filter(|(k, v)| number(after, k) != *v).map(|(k, v)| format!("{k} 是 {v:X}")).collect();
                for cell in after["ram"].as_array().unwrap() { if apu.ram[cell[0].as_u64().unwrap() as usize] as u64 != cell[1].as_u64().unwrap() { bad.push(format!("記憶體 {}", cell)); } }
                if apu.clock != cycles.len() as u64 { bad.push(format!("時脈 {} 應該是 {}", apu.clock, cycles.len())); }
                for &(at, addr, value, write) in &apu.bus_log {
                    let want = &cycles[(at as usize - 1).min(cycles.len() - 1)];
                    if want[0] != addr || want[1] != value || (want[2] == "write") != write { bad.push(format!("第 {at} 個動作是 {addr:04X}={value:02X}，應該是 {want}")); }
                }
                if !bad.is_empty() { wrong.push(format!("{op:02X} {}: {}", case["name"], bad.join("、"))); }
            }
        }
        println!("{done} 題，錯 {} 題", wrong.len());
        for line in wrong.iter().step_by((wrong.len() / 40).max(1)) { println!("{line}"); }
        assert!(done > 200_000 && wrong.is_empty());
    }

    #[test]
    fn sixteen_bit_values_wrap_inside_the_direct_page() {
        // 旗標 P 打開時 MOVW YA,$FF：低位元組在 $1FF，高位元組在 $100，不是 $200
        let apu = run(&[0xBA, 0xFF], |apu| { apu.psw = 0x20; apu.ram[0x1FF] = 0x34; apu.ram[0x100] = 0x12; });
        assert_eq!((apu.a, apu.y), (0x34, 0x12));
    }

    #[test]
    fn division_with_a_quotient_that_does_not_fit_matches_the_hardware() {
        // YA=$FFFF、X=$10：商裝不下 9 位元
        let apu = run(&[0x9E], |apu| { apu.a = 0xFF; apu.y = 0xFF; apu.x = 0x10; });
        assert_eq!((apu.a, apu.y), (0x11, 0xEF));
        assert_ne!(apu.psw & 0x40, 0);
    }

    #[test]
    fn storing_reads_the_address_first_like_the_real_chip() {
        // MOV $FD,A：先讀一次 $FD，計時器的計數因此歸零
        let apu = run(&[0xC4, 0xFD], |apu| apu.timers[0].count = 7);
        assert_eq!(apu.timers[0].count, 0);
    }
}
