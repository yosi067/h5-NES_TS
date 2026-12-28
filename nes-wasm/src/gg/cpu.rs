// ============================================================
// Z80 處理器
// ============================================================
// 操作碼照位元拆開：最高 2 位元分四大類，中間 3 位元（y）和最低 3 位元（z）選暫存器或運算，
// 所以一個算式就涵蓋一整排指令，不用一條一條列。
//
// 時間以 T（處理器的一個時脈）計算。每個指令先把時間加上去再動作，讀寫輸出入埠的那一刻就是
// 指令結束的時間，畫面和聲音晶片要靠這個才知道畫到哪裡了。
//
// 沒寫在手冊裡的行為（IX、IY 的半邊、旗標的第 3 和第 5 位元、WZ、Q）都照真機做，
// 用公開的 SingleStepTests 對過。
// ============================================================

use serde::{Deserialize, Serialize};

/// 旗標
pub const FLAG_C: u8 = 0x01;
pub const FLAG_N: u8 = 0x02;
pub const FLAG_P: u8 = 0x04;
pub const FLAG_X: u8 = 0x08;
pub const FLAG_H: u8 = 0x10;
pub const FLAG_Y: u8 = 0x20;
pub const FLAG_Z: u8 = 0x40;
pub const FLAG_S: u8 = 0x80;
const FLAGS_XY: u8 = FLAG_X | FLAG_Y;

/// 8 位元暫存器在 `Cpu::r` 裡的位置。0–5 和 7 就是操作碼裡的編號，6 號在操作碼裡代表 (HL)，拿來放旗標。
pub const B: usize = 0;
pub const C: usize = 1;
pub const D: usize = 2;
pub const E: usize = 3;
pub const H: usize = 4;
pub const L: usize = 5;
pub const F: usize = 6;
pub const A: usize = 7;
pub const IXH: usize = 8;
pub const IYH: usize = 10;

/// 處理器看到的外面：記憶體、輸出入埠和時間
pub trait Bus {
    fn read(&mut self, addr: u16) -> u8;
    fn write(&mut self, addr: u16, value: u8);
    fn input(&mut self, port: u16) -> u8;
    fn output(&mut self, port: u16, value: u8);
    /// 時間往前走
    fn tick(&mut self, cycles: u32);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Cpu {
    /// B C D E H L F A IXH IXL IYH IYL
    pub r: [u8; 12],
    /// 另一組 B C D E H L F A
    pub shadow: [u8; 8],
    pub sp: u16,
    pub pc: u16,
    /// 內部暫存器 WZ，只看得到 BIT 指令的兩個旗標
    pub wz: u16,
    pub i: u8,
    pub refresh: u8,
    pub iff1: bool,
    pub iff2: bool,
    pub im: u8,
    pub halted: bool,
    /// 剛執行完 EI（或多餘的前綴），下一個指令做完之前不接受中斷
    pub no_irq: bool,
    /// 上一個指令改過的旗標，沒改是 0；只影響 SCF、CCF
    pub q: u8,
    /// 目前這個指令的 HL 換成誰：H、IXH 或 IYH
    index: u8,
}

impl Default for Cpu {
    fn default() -> Self { Self::new() }
}

/// 主要指令的時間；有條件的指令是條件不成立時的時間，前綴（CB、DD、ED、FD）另外算
const CYCLES: [u8; 256] = [
    4, 10, 7, 6, 4, 4, 7, 4, 4, 11, 7, 6, 4, 4, 7, 4,
    8, 10, 7, 6, 4, 4, 7, 4, 12, 11, 7, 6, 4, 4, 7, 4,
    7, 10, 16, 6, 4, 4, 7, 4, 7, 11, 16, 6, 4, 4, 7, 4,
    7, 10, 13, 6, 11, 11, 10, 4, 7, 11, 13, 6, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    7, 7, 7, 7, 7, 7, 4, 7, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    4, 4, 4, 4, 4, 4, 7, 4, 4, 4, 4, 4, 4, 4, 7, 4,
    5, 10, 10, 10, 10, 11, 7, 11, 5, 10, 10, 4, 10, 17, 7, 11,
    5, 10, 10, 11, 10, 11, 7, 11, 5, 4, 10, 11, 10, 4, 7, 11,
    5, 10, 10, 19, 10, 11, 7, 11, 5, 4, 10, 4, 10, 4, 7, 11,
    5, 10, 10, 4, 10, 11, 7, 11, 5, 6, 10, 4, 10, 4, 7, 11,
];

/// 正負、零，以及直接照抄的兩個位元
const fn sign_zero(v: u8) -> u8 {
    (v & (FLAG_S | FLAGS_XY)) | if v == 0 { FLAG_Z } else { 0 }
}

const fn parity(v: u8) -> u8 {
    if v.count_ones() & 1 == 0 { FLAG_P } else { 0 }
}

impl Cpu {
    pub fn new() -> Self {
        Cpu {
            r: [0; 12], shadow: [0; 8], sp: 0, pc: 0, wz: 0, i: 0, refresh: 0,
            iff1: false, iff2: false, im: 0, halted: false, no_irq: false, q: 0, index: H as u8,
        }
    }

    /// 存檔裡的值有沒有可能出現：指令做完的時候，`index` 一定換回 H 了
    pub fn is_sane(&self) -> bool { self.index as usize == H }

    // === 暫存器 ===

    #[inline(always)]
    fn pair_at(&self, high: usize) -> u16 { u16::from_be_bytes([self.r[high], self.r[high + 1]]) }
    #[inline(always)]
    fn set_pair_at(&mut self, high: usize, v: u16) { [self.r[high], self.r[high + 1]] = v.to_be_bytes(); }

    pub fn af(&self) -> u16 { u16::from_be_bytes([self.r[A], self.r[F]]) }
    pub fn bc(&self) -> u16 { self.pair_at(B) }
    pub fn de(&self) -> u16 { self.pair_at(D) }
    pub fn hl(&self) -> u16 { self.pair_at(H) }
    pub fn ix(&self) -> u16 { self.pair_at(IXH) }
    pub fn iy(&self) -> u16 { self.pair_at(IYH) }
    pub fn set_af(&mut self, v: u16) { [self.r[A], self.r[F]] = v.to_be_bytes(); }
    pub fn set_bc(&mut self, v: u16) { self.set_pair_at(B, v); }
    pub fn set_de(&mut self, v: u16) { self.set_pair_at(D, v); }
    pub fn set_hl(&mut self, v: u16) { self.set_pair_at(H, v); }
    pub fn set_ix(&mut self, v: u16) { self.set_pair_at(IXH, v); }
    pub fn set_iy(&mut self, v: u16) { self.set_pair_at(IYH, v); }

    /// HL，前面有 DD、FD 的話是 IX、IY
    #[inline(always)]
    fn index_pair(&self) -> u16 { self.pair_at(self.index as usize) }
    #[inline(always)]
    fn set_index_pair(&mut self, v: u16) { self.set_pair_at(self.index as usize, v); }

    /// 操作碼裡的暫存器編號換成 `r` 裡的位置（H、L 可能換成 IX、IY 的半邊）
    #[inline(always)]
    fn place(&self, code: usize) -> usize {
        if code == H || code == L { self.index as usize + code - H } else { code }
    }

    /// 操作碼裡的 BC、DE、HL、SP
    fn wide(&self, p: usize) -> u16 {
        match p { 0 => self.bc(), 1 => self.de(), 2 => self.index_pair(), _ => self.sp }
    }
    fn set_wide(&mut self, p: usize, v: u16) {
        match p { 0 => self.set_bc(v), 1 => self.set_de(v), 2 => self.set_index_pair(v), _ => self.sp = v }
    }

    #[inline(always)]
    fn set_flags(&mut self, flags: u8) {
        self.r[F] = flags;
        self.q = flags;
    }

    fn condition(&self, y: usize) -> bool {
        let flag = [FLAG_Z, FLAG_C, FLAG_P, FLAG_S][y >> 1];
        (self.r[F] & flag != 0) == (y & 1 != 0)
    }

    // === 記憶體 ===

    /// 每讀一個操作碼，記憶體更新計數器就加一（第 7 位元不動）
    #[inline(always)]
    fn refresh_once(&mut self) { self.refresh = (self.refresh & 0x80) | (self.refresh.wrapping_add(1) & 0x7F); }

    #[inline(always)]
    fn fetch<T: Bus>(&mut self, bus: &mut T) -> u8 {
        let v = bus.read(self.pc);
        self.pc = self.pc.wrapping_add(1);
        v
    }
    fn fetch_wide<T: Bus>(&mut self, bus: &mut T) -> u16 {
        u16::from_le_bytes([self.fetch(bus), self.fetch(bus)])
    }
    fn read_wide<T: Bus>(&mut self, bus: &mut T, addr: u16) -> u16 {
        u16::from_le_bytes([bus.read(addr), bus.read(addr.wrapping_add(1))])
    }
    fn write_wide<T: Bus>(&mut self, bus: &mut T, addr: u16, v: u16) {
        let [low, high] = v.to_le_bytes();
        bus.write(addr, low);
        bus.write(addr.wrapping_add(1), high);
    }
    fn push<T: Bus>(&mut self, bus: &mut T, v: u16) {
        let [low, high] = v.to_le_bytes();
        self.sp = self.sp.wrapping_sub(1);
        bus.write(self.sp, high);
        self.sp = self.sp.wrapping_sub(1);
        bus.write(self.sp, low);
    }
    fn pop<T: Bus>(&mut self, bus: &mut T) -> u16 {
        let v = self.read_wide(bus, self.sp);
        self.sp = self.sp.wrapping_add(2);
        v
    }

    /// 操作碼寫 (HL) 的地方：可能是 (IX+d)、(IY+d)，那要多讀一個位元組，多花幾個時脈
    fn memory_operand<T: Bus>(&mut self, bus: &mut T, extra: u32) -> u16 {
        if self.index as usize == H {
            return self.hl();
        }
        bus.tick(extra);
        let offset = self.fetch(bus) as i8;
        self.wz = self.index_pair().wrapping_add_signed(offset as i16);
        self.wz
    }

    fn jump_relative<T: Bus>(&mut self, bus: &mut T, taken: bool) {
        let offset = self.fetch(bus) as i8;
        if taken {
            bus.tick(5);
            self.pc = self.pc.wrapping_add_signed(offset as i16);
            self.wz = self.pc;
        }
    }

    // === 執行 ===

    /// 執行一個指令（連同前面的 DD、FD）
    pub fn instruction<T: Bus>(&mut self, bus: &mut T) {
        self.no_irq = false;
        self.refresh_once();
        if self.halted {
            bus.tick(4);
            return;
        }
        let mut op = self.fetch(bus);
        while op == 0xDD || op == 0xFD {
            self.index = if op == 0xDD { IXH } else { IYH } as u8;
            self.q = 0;
            bus.tick(4);
            // 後面又是一個前綴的話，前一個就白讀了。當成一個指令結束，免得整塊都是 DD 時出不來
            if matches!(bus.read(self.pc), 0xDD | 0xED | 0xFD) {
                self.no_irq = true;
                self.index = H as u8;
                return;
            }
            self.refresh_once();
            op = self.fetch(bus);
        }
        bus.tick(CYCLES[op as usize] as u32);
        self.execute(bus, op);
        self.index = H as u8;
    }

    /// 接受一般中斷。匯流排上沒有人放資料，讀到的是 $FF
    pub fn interrupt<T: Bus>(&mut self, bus: &mut T) {
        self.halted = false;
        self.iff1 = false;
        self.iff2 = false;
        self.refresh_once();
        self.push(bus, self.pc);
        if self.im == 2 {
            bus.tick(19);
            self.pc = self.read_wide(bus, u16::from_be_bytes([self.i, 0xFF]));
        } else {
            // 模式 0 會執行匯流排上的 $FF，剛好也是 RST $38
            bus.tick(13);
            self.pc = 0x38;
        }
        self.wz = self.pc;
        self.q = 0;
    }

    /// 不能擋的中斷（Master System 的暫停鍵）
    pub fn non_maskable<T: Bus>(&mut self, bus: &mut T) {
        self.halted = false;
        self.iff1 = false;
        self.refresh_once();
        bus.tick(11);
        self.push(bus, self.pc);
        self.pc = 0x66;
        self.wz = self.pc;
        self.q = 0;
    }

    fn execute<T: Bus>(&mut self, bus: &mut T, op: u8) {
        let (y, z) = ((op >> 3 & 7) as usize, (op & 7) as usize);
        let q = std::mem::take(&mut self.q);
        match op >> 6 {
            0 => self.group0(bus, y, z, q),
            1 if op == 0x76 => self.halted = true,
            1 => {
                // LD r,r'。用到 (IX+d) 的時候，另一邊的 H、L 就是 H、L
                if z == 6 {
                    let at = self.memory_operand(bus, 8);
                    self.r[y] = bus.read(at);
                } else if y == 6 {
                    let at = self.memory_operand(bus, 8);
                    bus.write(at, self.r[z]);
                } else {
                    self.r[self.place(y)] = self.r[self.place(z)];
                }
            }
            2 => {
                let v = if z == 6 {
                    let at = self.memory_operand(bus, 8);
                    bus.read(at)
                } else {
                    self.r[self.place(z)]
                };
                self.arithmetic(y, v);
            }
            _ => self.group3(bus, op, y, z),
        }
    }

    fn group0<T: Bus>(&mut self, bus: &mut T, y: usize, z: usize, q: u8) {
        let p = y >> 1;
        let a = self.r[A];
        match (z, y) {
            (0, 0) => {}
            (0, 1) => {
                // EX AF,AF'
                std::mem::swap(&mut self.r[A], &mut self.shadow[A]);
                std::mem::swap(&mut self.r[F], &mut self.shadow[F]);
            }
            (0, 2) => {
                // DJNZ
                self.r[B] = self.r[B].wrapping_sub(1);
                self.jump_relative(bus, self.r[B] != 0);
            }
            (0, 3) => {
                // JR：表上的 12 已經含跳過去的 5
                let offset = self.fetch(bus) as i8;
                self.pc = self.pc.wrapping_add_signed(offset as i16);
                self.wz = self.pc;
            }
            (0, _) => {
                let taken = self.condition(y - 4);
                self.jump_relative(bus, taken);
            }
            (1, _) if y & 1 == 0 => {
                let v = self.fetch_wide(bus);
                self.set_wide(p, v);
            }
            (1, _) => {
                // ADD HL,rr
                let (hl, v) = (self.index_pair(), self.wide(p));
                let sum = hl as u32 + v as u32;
                self.wz = hl.wrapping_add(1);
                self.set_index_pair(sum as u16);
                self.set_flags(
                    (self.r[F] & (FLAG_S | FLAG_Z | FLAG_P))
                        | ((sum >> 8) as u8 & FLAGS_XY)
                        | (((hl ^ v ^ sum as u16) >> 8) as u8 & FLAG_H)
                        | (sum >> 16) as u8,
                );
            }
            (2, 0) | (2, 2) => {
                let at = self.wide(p);
                bus.write(at, a);
                self.wz = u16::from_be_bytes([a, at.wrapping_add(1) as u8]);
            }
            (2, 1) | (2, 3) => {
                let at = self.wide(p);
                self.r[A] = bus.read(at);
                self.wz = at.wrapping_add(1);
            }
            (2, 4) => {
                let at = self.fetch_wide(bus);
                self.write_wide(bus, at, self.index_pair());
                self.wz = at.wrapping_add(1);
            }
            (2, 5) => {
                let at = self.fetch_wide(bus);
                let v = self.read_wide(bus, at);
                self.set_index_pair(v);
                self.wz = at.wrapping_add(1);
            }
            (2, 6) => {
                let at = self.fetch_wide(bus);
                bus.write(at, a);
                self.wz = u16::from_be_bytes([a, at.wrapping_add(1) as u8]);
            }
            (2, _) => {
                let at = self.fetch_wide(bus);
                self.r[A] = bus.read(at);
                self.wz = at.wrapping_add(1);
            }
            (3, _) => {
                let step = if y & 1 == 0 { 1 } else { u16::MAX };
                self.set_wide(p, self.wide(p).wrapping_add(step));
            }
            (4, _) | (5, _) => {
                let down = z == 5;
                if y == 6 {
                    let at = self.memory_operand(bus, 8);
                    let v = bus.read(at);
                    let v = self.step(v, down);
                    bus.write(at, v);
                } else {
                    let at = self.place(y);
                    self.r[at] = self.step(self.r[at], down);
                }
            }
            (6, 6) => {
                let at = self.memory_operand(bus, 5);
                let v = self.fetch(bus);
                bus.write(at, v);
            }
            (6, _) => self.r[self.place(y)] = self.fetch(bus),
            (_, 0..=3) => {
                // RLCA RRCA RLA RRA：和 CB 那組一樣，只是正負、零、同位元不動
                let kept = self.r[F] & (FLAG_S | FLAG_Z | FLAG_P);
                self.r[A] = self.rotate(y, a);
                self.set_flags(kept | (self.r[F] & FLAG_C) | (self.r[A] & FLAGS_XY));
            }
            (_, 4) => self.decimal_adjust(),
            (_, 5) => {
                self.r[A] = !a;
                self.set_flags((self.r[F] & !FLAGS_XY) | FLAG_H | FLAG_N | (!a & FLAGS_XY));
            }
            (_, _) => {
                // SCF、CCF：兩個沒公開的旗標要看上一個指令有沒有動過旗標
                let f = self.r[F];
                let xy = ((q ^ f) | a) & FLAGS_XY;
                let carry = if y == 6 { FLAG_C } else { ((f & FLAG_C) << 4) | (!f & FLAG_C) };
                self.set_flags((f & (FLAG_S | FLAG_Z | FLAG_P)) | xy | carry);
            }
        }
    }

    fn group3<T: Bus>(&mut self, bus: &mut T, op: u8, y: usize, z: usize) {
        match (z, y) {
            (0, _) => {
                if self.condition(y) {
                    bus.tick(6);
                    self.pc = self.pop(bus);
                    self.wz = self.pc;
                }
            }
            (1, 1) => {
                self.pc = self.pop(bus);
                self.wz = self.pc;
            }
            (1, 3) => {
                // EXX
                for at in B..=L {
                    std::mem::swap(&mut self.r[at], &mut self.shadow[at]);
                }
            }
            (1, 5) => self.pc = self.index_pair(),
            (1, 7) => self.sp = self.index_pair(),
            (1, _) => {
                let v = self.pop(bus);
                if y == 6 { self.set_af(v) } else { self.set_wide(y >> 1, v) }
            }
            (2, _) => {
                let target = self.fetch_wide(bus);
                self.wz = target;
                if self.condition(y) {
                    self.pc = target;
                }
            }
            (3, 0) => {
                self.pc = self.fetch_wide(bus);
                self.wz = self.pc;
            }
            (3, 1) => self.bit_group(bus),
            (3, 2) => {
                let low = self.fetch(bus);
                let a = self.r[A];
                self.wz = u16::from_be_bytes([a, low.wrapping_add(1)]);
                bus.output(u16::from_be_bytes([a, low]), a);
            }
            (3, 3) => {
                let port = u16::from_be_bytes([self.r[A], self.fetch(bus)]);
                self.wz = port.wrapping_add(1);
                self.r[A] = bus.input(port);
            }
            (3, 4) => {
                // EX (SP),HL
                let v = self.read_wide(bus, self.sp);
                self.write_wide(bus, self.sp, self.index_pair());
                self.set_index_pair(v);
                self.wz = v;
            }
            (3, 5) => {
                // EX DE,HL 前面加 DD、FD 也沒有用
                let (de, hl) = (self.de(), self.hl());
                self.set_de(hl);
                self.set_hl(de);
            }
            (3, _) => {
                let on = y == 7;
                self.iff1 = on;
                self.iff2 = on;
                self.no_irq = on;
            }
            (4, _) => {
                let target = self.fetch_wide(bus);
                self.wz = target;
                if self.condition(y) {
                    bus.tick(7);
                    self.push(bus, self.pc);
                    self.pc = target;
                }
            }
            (5, 1) => {
                let target = self.fetch_wide(bus);
                self.wz = target;
                self.push(bus, self.pc);
                self.pc = target;
            }
            (5, 5) => self.extended(bus),
            (5, _) => {
                let v = if y == 6 { self.af() } else { self.wide(y >> 1) };
                self.push(bus, v);
            }
            (6, _) => {
                let v = self.fetch(bus);
                self.arithmetic(y, v);
            }
            (_, _) => {
                self.push(bus, self.pc);
                self.pc = (op & 0x38) as u16;
                self.wz = self.pc;
            }
        }
    }

    // === 運算 ===

    /// ADD ADC SUB SBC AND XOR OR CP
    fn arithmetic(&mut self, kind: usize, v: u8) {
        let a = self.r[A];
        let carry = (self.r[F] & FLAG_C) as u16;
        let logic = |v: u8| sign_zero(v) | parity(v);
        match kind {
            0 | 1 => {
                let sum = a as u16 + v as u16 + if kind == 1 { carry } else { 0 };
                let result = sum as u8;
                self.r[A] = result;
                let overflow = (a ^ result) & (v ^ result) & 0x80;
                self.set_flags(sign_zero(result) | ((a ^ v ^ result) & FLAG_H) | (overflow >> 5) | (sum >> 8) as u8);
            }
            4 => {
                self.r[A] = a & v;
                self.set_flags(logic(a & v) | FLAG_H);
            }
            5 => {
                self.r[A] = a ^ v;
                self.set_flags(logic(a ^ v));
            }
            6 => {
                self.r[A] = a | v;
                self.set_flags(logic(a | v));
            }
            _ => {
                let difference = (a as u16).wrapping_sub(v as u16).wrapping_sub(if kind == 3 { carry } else { 0 });
                let result = difference as u8;
                let overflow = (a ^ v) & (a ^ result) & 0x80;
                let flags = ((a ^ v ^ result) & FLAG_H) | (overflow >> 5) | FLAG_N | ((difference >> 8) as u8 & FLAG_C);
                if kind == 7 {
                    // CP 的兩個沒公開的旗標看的是被比的數，不是差
                    self.set_flags((sign_zero(result) & !FLAGS_XY) | (v & FLAGS_XY) | flags);
                } else {
                    self.r[A] = result;
                    self.set_flags(sign_zero(result) | flags);
                }
            }
        }
    }

    /// INC、DEC（8 位元）
    fn step(&mut self, v: u8, down: bool) -> u8 {
        let result = if down { v.wrapping_sub(1) } else { v.wrapping_add(1) };
        let overflow = v == if down { 0x80 } else { 0x7F };
        self.set_flags(
            (self.r[F] & FLAG_C) | sign_zero(result) | ((v ^ result) & FLAG_H)
                | if overflow { FLAG_P } else { 0 } | if down { FLAG_N } else { 0 },
        );
        result
    }

    /// 加減之後調整成十進位
    fn decimal_adjust(&mut self) {
        let (a, f) = (self.r[A], self.r[F]);
        let mut fix = 0;
        if f & FLAG_H != 0 || a & 0x0F > 9 { fix |= 0x06; }
        if f & FLAG_C != 0 || a > 0x99 { fix |= 0x60; }
        let result = if f & FLAG_N != 0 { a.wrapping_sub(fix) } else { a.wrapping_add(fix) };
        self.r[A] = result;
        self.set_flags((f & FLAG_N) | sign_zero(result) | parity(result) | ((a ^ result) & FLAG_H) | u8::from(fix & 0x60 != 0));
    }

    /// RLC RRC RL RR SLA SRA SLL SRL
    fn rotate(&mut self, kind: usize, v: u8) -> u8 {
        let carry = self.r[F] & FLAG_C;
        let (result, out) = match kind {
            0 => (v.rotate_left(1), v >> 7),
            1 => (v.rotate_right(1), v & 1),
            2 => (v << 1 | carry, v >> 7),
            3 => (v >> 1 | carry << 7, v & 1),
            4 => (v << 1, v >> 7),
            5 => (v >> 1 | v & 0x80, v & 1),
            6 => (v << 1 | 1, v >> 7),
            _ => (v >> 1, v & 1),
        };
        self.set_flags(sign_zero(result) | parity(result) | out);
        result
    }

    /// CB 開頭：旋轉、BIT、RES、SET
    fn bit_group<T: Bus>(&mut self, bus: &mut T) {
        let indexed = self.index as usize != H;
        // (IX+d) 的位移寫在操作碼前面；操作碼這時是當資料讀的，更新計數器不加
        let at = if indexed {
            let offset = self.fetch(bus) as i8;
            self.wz = self.index_pair().wrapping_add_signed(offset as i16);
            self.wz
        } else {
            self.refresh_once();
            self.hl()
        };
        let op = self.fetch(bus);
        let (y, z) = ((op >> 3 & 7) as usize, (op & 7) as usize);
        let memory = indexed || z == 6;
        bus.tick(match (indexed, z == 6, op >> 6) {
            (true, _, 1) => 12,
            (true, _, _) => 15,
            (_, true, 1) => 8,
            (_, true, _) => 11,
            _ => 4,
        });
        let v = if memory { bus.read(at) } else { self.r[z] };
        let result = match op >> 6 {
            0 => self.rotate(y, v),
            1 => {
                let bit = v & 1 << y;
                let xy = if memory { (self.wz >> 8) as u8 } else { v };
                self.set_flags(
                    (self.r[F] & FLAG_C) | FLAG_H | (bit & FLAG_S) | (xy & FLAGS_XY)
                        | if bit == 0 { FLAG_Z | FLAG_P } else { 0 },
                );
                return;
            }
            2 => v & !(1 << y),
            _ => v | 1 << y,
        };
        if memory { bus.write(at, result); }
        // 沒公開的用法：(IX+d) 的結果順便放進暫存器
        if z != 6 { self.r[z] = result; }
    }

    /// ED 開頭
    fn extended<T: Bus>(&mut self, bus: &mut T) {
        self.refresh_once();
        let op = self.fetch(bus);
        let (y, z) = ((op >> 3 & 7) as usize, (op & 7) as usize);
        match (op >> 6, z) {
            (1, 0) => {
                bus.tick(8);
                let v = bus.input(self.bc());
                self.wz = self.bc().wrapping_add(1);
                // 6 號只改旗標
                if y != 6 { self.r[y] = v; }
                self.set_flags((self.r[F] & FLAG_C) | sign_zero(v) | parity(v));
            }
            (1, 1) => {
                bus.tick(8);
                let v = if y == 6 { 0 } else { self.r[y] };
                bus.output(self.bc(), v);
                self.wz = self.bc().wrapping_add(1);
            }
            (1, 2) => {
                bus.tick(11);
                self.add_with_carry(self.wide(y >> 1), y & 1 == 0);
            }
            (1, 3) => {
                bus.tick(16);
                let at = self.fetch_wide(bus);
                self.wz = at.wrapping_add(1);
                if y & 1 == 0 {
                    self.write_wide(bus, at, self.wide(y >> 1));
                } else {
                    let v = self.read_wide(bus, at);
                    self.set_wide(y >> 1, v);
                }
            }
            (1, 4) => {
                bus.tick(4);
                let a = std::mem::take(&mut self.r[A]);
                self.arithmetic(2, a);
            }
            (1, 5) => {
                // RETN、RETI
                bus.tick(10);
                self.iff1 = self.iff2;
                self.pc = self.pop(bus);
                self.wz = self.pc;
            }
            (1, 6) => {
                bus.tick(4);
                self.im = [0, 0, 1, 2][y & 3];
            }
            (1, _) => match y {
                0 => { bus.tick(5); self.i = self.r[A]; }
                1 => { bus.tick(5); self.refresh = self.r[A]; }
                2 | 3 => {
                    bus.tick(5);
                    let v = if y == 2 { self.i } else { self.refresh };
                    self.r[A] = v;
                    self.set_flags((self.r[F] & FLAG_C) | sign_zero(v) | if self.iff2 { FLAG_P } else { 0 });
                }
                4 | 5 => {
                    // RRD、RLD：A 的低 4 位元和 (HL) 的兩個 4 位元輪轉
                    bus.tick(14);
                    let (at, a) = (self.hl(), self.r[A]);
                    let v = bus.read(at);
                    let (memory, low) = if y == 4 { (a << 4 | v >> 4, v & 15) } else { (v << 4 | a & 15, v >> 4) };
                    bus.write(at, memory);
                    self.r[A] = a & 0xF0 | low;
                    self.wz = at.wrapping_add(1);
                    self.set_flags((self.r[F] & FLAG_C) | sign_zero(self.r[A]) | parity(self.r[A]));
                }
                _ => bus.tick(4),
            },
            (2, 0..=3) if y >= 4 => {
                // 讀埠的那一種，讀完還要 3 T 寫進記憶體
                bus.tick(if z == 2 { 9 } else { 12 });
                let step = if y & 1 == 0 { 1 } else { u16::MAX };
                let again = match z {
                    0 => self.block_copy(bus, step),
                    1 => self.block_compare(bus, step),
                    2 => self.block_input(bus, step),
                    _ => self.block_output(bus, step),
                };
                if y >= 6 && again {
                    // 重複的指令其實是退回去再執行一次，中間可以被中斷
                    bus.tick(5);
                    self.pc = self.pc.wrapping_sub(2);
                    self.wz = self.pc.wrapping_add(1);
                    self.repeat_flags(z >= 2);
                }
            }
            _ => bus.tick(4),
        }
    }

    /// ADC HL、SBC HL
    fn add_with_carry(&mut self, v: u16, subtract: bool) {
        let hl = self.hl();
        let carry = (self.r[F] & FLAG_C) as u32;
        self.wz = hl.wrapping_add(1);
        let full = if subtract {
            (hl as u32).wrapping_sub(v as u32).wrapping_sub(carry)
        } else {
            hl as u32 + v as u32 + carry
        };
        let result = full as u16;
        let overflow = if subtract { (hl ^ v) & (hl ^ result) } else { (hl ^ result) & (v ^ result) };
        self.set_hl(result);
        let high = (result >> 8) as u8;
        self.set_flags(
            (high & (FLAG_S | FLAGS_XY)) | if result == 0 { FLAG_Z } else { 0 }
                | (((hl ^ v ^ result) >> 8) as u8 & FLAG_H) | ((overflow >> 13) as u8 & FLAG_P)
                | if subtract { FLAG_N } else { 0 } | ((full >> 16) as u8 & FLAG_C),
        );
    }

    // === 整塊搬移：做一次，回傳還要不要重複 ===

    fn block_copy<T: Bus>(&mut self, bus: &mut T, step: u16) -> bool {
        let v = bus.read(self.hl());
        bus.write(self.de(), v);
        self.set_hl(self.hl().wrapping_add(step));
        self.set_de(self.de().wrapping_add(step));
        self.set_bc(self.bc().wrapping_sub(1));
        let n = self.r[A].wrapping_add(v);
        let more = self.bc() != 0;
        self.set_flags(
            (self.r[F] & (FLAG_S | FLAG_Z | FLAG_C)) | (n & FLAG_X) | (n << 4 & FLAG_Y) | if more { FLAG_P } else { 0 },
        );
        more
    }

    fn block_compare<T: Bus>(&mut self, bus: &mut T, step: u16) -> bool {
        let (a, v) = (self.r[A], bus.read(self.hl()));
        let result = a.wrapping_sub(v);
        self.set_hl(self.hl().wrapping_add(step));
        self.wz = self.wz.wrapping_add(step);
        self.set_bc(self.bc().wrapping_sub(1));
        let half = (a ^ v ^ result) & FLAG_H;
        let n = result.wrapping_sub(half >> 4);
        let more = self.bc() != 0;
        self.set_flags(
            (self.r[F] & FLAG_C) | (sign_zero(result) & !FLAGS_XY) | half | FLAG_N
                | (n & FLAG_X) | (n << 4 & FLAG_Y) | if more { FLAG_P } else { 0 },
        );
        more && result != 0
    }

    fn block_input<T: Bus>(&mut self, bus: &mut T, step: u16) -> bool {
        let v = bus.input(self.bc());
        bus.tick(3);
        self.wz = self.bc().wrapping_add(step);
        self.r[B] = self.r[B].wrapping_sub(1);
        bus.write(self.hl(), v);
        self.set_hl(self.hl().wrapping_add(step));
        self.block_port_flags(v, self.r[C].wrapping_add(step as u8))
    }

    fn block_output<T: Bus>(&mut self, bus: &mut T, step: u16) -> bool {
        let v = bus.read(self.hl());
        self.r[B] = self.r[B].wrapping_sub(1);
        self.wz = self.bc().wrapping_add(step);
        bus.output(self.bc(), v);
        self.set_hl(self.hl().wrapping_add(step));
        self.block_port_flags(v, self.r[L])
    }

    fn block_port_flags(&mut self, v: u8, other: u8) -> bool {
        let b = self.r[B];
        let sum = v as u16 + other as u16;
        self.set_flags(
            sign_zero(b) | (v >> 6 & FLAG_N) | if sum > 0xFF { FLAG_H | FLAG_C } else { 0 }
                | parity(sum as u8 & 7 ^ b),
        );
        b != 0
    }

    /// 重複的指令退回去時，旗標又被內部計算改了一次；只有剛好在這時候中斷才看得到
    fn repeat_flags(&mut self, port: bool) {
        let mut f = (self.r[F] & !FLAGS_XY) | ((self.pc >> 8) as u8 & FLAGS_XY);
        if port {
            let b = self.r[B];
            let mut low = b & 7;
            if f & FLAG_C != 0 {
                let negative = f & FLAG_N != 0;
                f &= !FLAG_H;
                low = if negative { b.wrapping_sub(1) } else { b.wrapping_add(1) } & 7;
                if b & 15 == if negative { 0 } else { 15 } { f |= FLAG_H; }
            }
            f ^= parity(low) ^ FLAG_P;
        }
        self.set_flags(f);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 64 KB 的記憶體；輸出入埠記下「哪個埠、什麼值、在第幾個 T」，讀到的固定是 $5A
    struct Memory {
        cells: Vec<u8>,
        clock: u32,
        ports: Vec<(u16, u8, u32)>,
    }

    impl Bus for Memory {
        fn read(&mut self, addr: u16) -> u8 { self.cells[addr as usize] }
        fn write(&mut self, addr: u16, value: u8) { self.cells[addr as usize] = value; }
        fn input(&mut self, port: u16) -> u8 { self.ports.push((port, 0x5A, self.clock)); 0x5A }
        fn output(&mut self, port: u16, value: u8) { self.ports.push((port, value, self.clock)); }
        fn tick(&mut self, cycles: u32) { self.clock += cycles; }
    }

    /// 從 $100 執行一個指令
    fn run(code: &[u8], prepare: impl FnOnce(&mut Cpu, &mut Memory)) -> (Cpu, Memory) {
        let (mut cpu, mut memory) = (Cpu::new(), Memory { cells: vec![0; 0x10000], clock: 0, ports: vec![] });
        memory.cells[0x100..0x100 + code.len()].copy_from_slice(code);
        (cpu.pc, cpu.sp) = (0x100, 0x8000);
        prepare(&mut cpu, &mut memory);
        cpu.instruction(&mut memory);
        (cpu, memory)
    }

    /// 公開的測試資料：每個指令（包括手冊沒寫的）各一千題，暫存器、內部暫存器、記憶體、埠和時間都比
    #[test]
    #[ignore = "先下載 github.com/SingleStepTests/z80，再用 Z80_TESTS 指到它的 v1 資料夾"]
    fn every_instruction_matches_the_public_test_set() {
        use serde_json::Value;
        let load = |state: &Value| {
            let number = |key: &str| state[key].as_u64().unwrap() as u16;
            let mut cpu = Cpu::new();
            for (at, key) in ["b", "c", "d", "e", "h", "l", "f", "a"].iter().enumerate() { cpu.r[at] = number(key) as u8; }
            for (at, key) in [(B, "bc_"), (D, "de_"), (H, "hl_")] { [cpu.shadow[at], cpu.shadow[at + 1]] = number(key).to_be_bytes(); }
            [cpu.shadow[A], cpu.shadow[F]] = number("af_").to_be_bytes();
            cpu.set_ix(number("ix"));
            cpu.set_iy(number("iy"));
            (cpu.sp, cpu.pc, cpu.wz) = (number("sp"), number("pc"), number("wz"));
            (cpu.i, cpu.refresh, cpu.im, cpu.q) = (number("i") as u8, number("r") as u8, number("im") as u8, number("q") as u8);
            (cpu.iff1, cpu.iff2, cpu.no_irq) = (number("iff1") != 0, number("iff2") != 0, number("ei") != 0);
            cpu
        };
        let pairs = |v: &Value| -> Vec<(u16, u8)> {
            v.as_array().map_or(vec![], |list| list.iter().map(|e| (e[0].as_u64().unwrap() as u16, e[1].as_u64().unwrap() as u8)).collect())
        };
        struct Answers { memory: Memory, answers: std::collections::VecDeque<u8> }
        impl Bus for Answers {
            fn read(&mut self, addr: u16) -> u8 { self.memory.read(addr) }
            fn write(&mut self, addr: u16, value: u8) { self.memory.write(addr, value); }
            fn input(&mut self, port: u16) -> u8 {
                let value = self.answers.pop_front().unwrap();
                self.memory.ports.push((port, value, 0));
                value
            }
            fn output(&mut self, port: u16, value: u8) { self.memory.ports.push((port, value, 0)); }
            fn tick(&mut self, cycles: u32) { self.memory.tick(cycles); }
        }
        let (mut done, mut wrong) = (0, vec![]);
        for file in std::fs::read_dir(std::env::var("Z80_TESTS").unwrap()).unwrap() {
            let path = file.unwrap().path();
            if path.extension().is_none_or(|e| e != "json") { continue; }
            let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
            for case in &cases {
                let ports: Vec<(u16, u8, bool)> = case["ports"].as_array().map_or(vec![], |list| {
                    list.iter().map(|e| (e[0].as_u64().unwrap() as u16, e[1].as_u64().unwrap() as u8, e[2] == "r")).collect()
                });
                let mut bus = Answers {
                    memory: Memory { cells: vec![0; 0x10000], clock: 0, ports: vec![] },
                    answers: ports.iter().filter(|p| p.2).map(|p| p.1).collect(),
                };
                for (at, value) in pairs(&case["initial"]["ram"]) { bus.memory.cells[at as usize] = value; }
                let (mut cpu, expected) = (load(&case["initial"]), load(&case["final"]));
                cpu.instruction(&mut bus);
                cpu.halted = false;
                let memory = bus.memory;
                let same = cpu == expected
                    && memory.clock as usize == case["cycles"].as_array().unwrap().len()
                    && pairs(&case["final"]["ram"]).iter().all(|&(at, value)| memory.cells[at as usize] == value)
                    && memory.ports.iter().map(|p| (p.0, p.1)).eq(ports.iter().map(|p| (p.0, p.1)));
                done += 1;
                if !same { wrong.push(case["name"].to_string()); }
            }
        }
        println!("{done} 題，錯 {} 題 {:?}", wrong.len(), &wrong[..wrong.len().min(20)]);
        assert!(done > 100_000 && wrong.is_empty());
    }

    #[test]
    fn instructions_take_as_long_as_on_the_real_chip() {
        let table: [(&[u8], u32); 20] = [
            (&[0x00], 4), (&[0x7E], 7), (&[0x34], 11), (&[0xE3], 19), (&[0xDB, 0x00], 11),
            (&[0x18, 0x02], 12), (&[0xCD, 0, 2], 17), (&[0xC9], 10), (&[0xC7], 11), (&[0xED, 0x57], 9),
            // 前面有 DD、FD 的。以前用到 IX、IY 半邊的指令（像 DD 85）少算前綴的 4 T
            (&[0xDD, 0x26, 0x12], 11), (&[0xDD, 0x85], 8), (&[0xDD, 0x7E, 0x01], 19), (&[0xDD, 0x36, 1, 2], 19),
            (&[0xDD, 0x34, 0x01], 23), (&[0xDD, 0xCB, 1, 0x46], 20), (&[0xFD, 0xCB, 1, 0xC6], 23), (&[0xFD, 0xE3], 23),
            (&[0xCB, 0x46], 12), (&[0xCB, 0x06], 15),
        ];
        for (code, clocks) in table {
            let (_, memory) = run(code, |cpu, _| cpu.set_hl(0x4000));
            assert_eq!(memory.clock, clocks, "{code:02X?}");
        }
        // 有條件的：旗標全是 0，所以 NZ 成立、Z 不成立
        for (code, clocks) in [(&[0x20, 2], 12), (&[0x28, 2], 7), (&[0xC4, 0], 17), (&[0xCC, 0], 10), (&[0xC0, 0], 11), (&[0xC8, 0], 5)] {
            assert_eq!(run(code, |_, _| {}).1.clock, clocks, "{code:02X?}");
        }
    }

    #[test]
    fn halves_of_ix_and_iy_are_registers_too() {
        // 手冊沒寫，但有些遊戲會用。以前搬移和加減會拿錯，拿成 H、L
        let (cpu, _) = run(&[0xDD, 0x26, 0x12], |cpu, _| cpu.set_hl(0xAAAA));
        assert_eq!((cpu.ix(), cpu.hl()), (0x1200, 0xAAAA));
        let (cpu, _) = run(&[0xFD, 0x85], |cpu, _| { cpu.r[A] = 1; cpu.set_iy(0x0102); cpu.set_hl(0xFFFF); });
        assert_eq!(cpu.r[A], 3);
        // 用到 (IX+d) 的時候，另一邊的 H 還是 H
        let (cpu, _) = run(&[0xDD, 0x66, 0x05], |cpu, memory| { cpu.set_ix(0x4000); memory.cells[0x4005] = 0x77; });
        assert_eq!((cpu.r[H], cpu.ix()), (0x77, 0x4000));
        // (IX+d) 的 SET 會順便放進暫存器
        let (cpu, memory) = run(&[0xDD, 0xCB, 0xFF, 0xC0], |cpu, _| cpu.set_ix(0x4000));
        assert_eq!((cpu.r[B], memory.cells[0x3FFF]), (1, 1));
    }

    #[test]
    fn block_port_instructions_reach_the_port_at_the_right_moment() {
        let prepare = |cpu: &mut Cpu, memory: &mut Memory| { cpu.set_bc(0x02BE); cpu.set_hl(0x4000); memory.cells[0x4000] = 0x99; };
        // INI 讀埠之後還要 3 T 寫進記憶體；埠號的高位元組是減之前的 B
        let (cpu, memory) = run(&[0xED, 0xA2], prepare);
        assert_eq!((memory.ports[0], memory.clock, memory.cells[0x4000], cpu.bc()), ((0x02BE, 0x5A, 13), 16, 0x5A, 0x01BE));
        // 旗標看讀寫的值、位址和剩下幾次。以前只改 Z 和 N
        assert_eq!(cpu.r[F], FLAG_H | FLAG_P | FLAG_C);
        // OUTI 寫埠是最後一件事，埠號用減之後的 B
        let (cpu, memory) = run(&[0xED, 0xA3], prepare);
        assert_eq!((memory.ports[0], memory.clock, cpu.bc()), ((0x01BE, 0x99, 16), 16, 0x01BE));
        assert_eq!(cpu.r[F], FLAG_N | FLAG_P);
    }

    #[test]
    fn repeated_copies_go_back_so_interrupts_can_come_in_between() {
        let (mut cpu, mut memory) = run(&[0xED, 0xB0], |cpu, _| { cpu.set_bc(2); cpu.set_hl(0x4000); cpu.set_de(0x5000); });
        assert_eq!((cpu.pc, cpu.bc(), memory.clock), (0x100, 1, 21));
        cpu.instruction(&mut memory);
        assert_eq!((cpu.pc, cpu.bc(), memory.clock), (0x102, 0, 37));
    }

    #[test]
    fn interrupts_take_time_and_wait_for_the_instruction_after_ei() {
        let (mut cpu, mut memory) = run(&[0xFB, 0x76], |_, _| {});
        assert!(cpu.iff1 && cpu.no_irq);
        cpu.instruction(&mut memory);
        assert!(cpu.halted && !cpu.no_irq);
        // 模式 1：13 T，從停住的下一個指令接著做。以前中斷完全不花時間
        let mut one = cpu;
        memory.clock = 0;
        one.im = 1;
        one.interrupt(&mut memory);
        assert_eq!((one.pc, one.sp, memory.clock, one.iff1, one.halted), (0x38, 0x7FFE, 13, false, false));
        assert_eq!(memory.cells[0x7FFE..0x8000], [0x02, 0x01]);
        // 模式 2：19 T，去 I:FF 查位址
        (cpu.im, cpu.i, memory.clock) = (2, 0x20, 0);
        memory.cells[0x20FF..0x2101].copy_from_slice(&[0x34, 0x12]);
        cpu.interrupt(&mut memory);
        assert_eq!((cpu.pc, memory.clock), (0x1234, 19));
        // 暫停鍵：11 T，IFF2 記得原本有沒有開中斷
        (cpu.iff1, cpu.iff2, memory.clock) = (true, true, 0);
        cpu.non_maskable(&mut memory);
        assert_eq!((cpu.pc, memory.clock, cpu.iff1, cpu.iff2), (0x66, 11, false, true));
    }

    #[test]
    fn the_two_unnamed_flags_come_from_where_the_chip_takes_them() {
        // 加減看結果，CP 看被比的數，BIT n,(HL) 看內部暫存器的高位元組
        let (cpu, _) = run(&[0xC6, 0x08], |cpu, _| cpu.r[A] = 0x20);
        assert_eq!(cpu.r[F], FLAGS_XY);
        let (cpu, _) = run(&[0xFE, 0x28], |cpu, _| cpu.r[A] = 0x28);
        assert_eq!(cpu.r[F], FLAG_Z | FLAG_N | FLAGS_XY);
        let (cpu, _) = run(&[0xCB, 0x46], |cpu, _| cpu.wz = 0x2800);
        assert_eq!(cpu.r[F], FLAG_Z | FLAG_P | FLAG_H | FLAGS_XY);
        // SCF：上一個指令沒動旗標的話，舊的旗標會留下來
        let (cpu, _) = run(&[0x37], |cpu, _| cpu.r[F] = FLAGS_XY);
        assert_eq!(cpu.r[F], FLAG_C | FLAGS_XY);
        let (cpu, _) = run(&[0x37], |cpu, _| (cpu.r[F], cpu.q) = (FLAGS_XY, FLAGS_XY));
        assert_eq!(cpu.r[F], FLAG_C);
    }

    #[test]
    fn decimal_adjust_works_after_adding_and_subtracting() {
        for (a, v, add, result, carry) in [(0x15, 0x27, true, 0x42, 0), (0x99, 0x01, true, 0x00, 1), (0x42, 0x15, false, 0x27, 0), (0x00, 0x01, false, 0x99, 1)] {
            let (mut cpu, mut memory) = run(&[if add { 0xC6 } else { 0xD6 }, v, 0x27], |cpu, _| cpu.r[A] = a);
            cpu.instruction(&mut memory);
            assert_eq!((cpu.r[A], cpu.r[F] & FLAG_C), (result, carry), "{a:02X} {v:02X}");
        }
    }
}
