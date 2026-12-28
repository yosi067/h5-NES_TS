// ============================================================
// 超任的主處理器：65C816（Ricoh 5A22 的核心）
// ============================================================
// 這裡只管指令。每讀寫一次記憶體、每空轉一次都交給 Bus，由它算時間、讓其他晶片跟上。
// 存取的先後和次數照 65C816 的規格書，所以每個指令花的時間自然就對，不用另外查表。
//
// 位址一律是 24 位元（高 8 位元是「區」）。直接頁和堆疊永遠在第 0 區，超過 $FFFF 就繞回 $0000，
// 其他的會進到下一區；讀寫 16 位元的時候用 ZERO 這個參數分辨。
// ============================================================

/// 狀態暫存器 P 的各個位元
pub mod flags {
    pub const CARRY: u8 = 1 << 0;
    pub const ZERO: u8 = 1 << 1;
    pub const IRQ_DIS: u8 = 1 << 2;
    pub const DECIMAL: u8 = 1 << 3;
    /// X、Y 是 8 位元（6502 相容模式下是 B）
    pub const INDEX8: u8 = 1 << 4;
    /// A 和記憶體是 8 位元
    pub const MEM8: u8 = 1 << 5;
    pub const OVERFLOW: u8 = 1 << 6;
    pub const NEGATIVE: u8 = 1 << 7;
}
use flags::*;

use serde::{Deserialize, Serialize};

/// 處理器對外的唯一出口
pub trait Bus {
    fn read(&mut self, addr: u32) -> u8;
    fn write(&mut self, addr: u32, value: u8);
    /// 處理器自己在忙，不碰匯流排
    fn idle(&mut self);
    /// 中斷要跳去哪裡。SA-1 會換成自己的。
    #[inline]
    fn vector(&mut self, at: u32) -> u16 {
        u16::from_le_bytes([self.read(at), self.read(at + 1)])
    }
    /// 剛跳去寫死的另一區。SA-1 要多花一個時脈。
    #[inline]
    fn jumped_far(&mut self) {}
}

/// 四種會跳去固定位址的事件：平常模式和 6502 相容模式的向量不同
#[derive(Clone, Copy, PartialEq)]
pub enum Interrupt { Cop, Brk, Nmi, Irq }

/// SA-1 的這一顆整個照樣存進存檔，欄位不能改
#[derive(Serialize, Deserialize)]
pub struct Cpu65816 {
    pub a: u16,
    pub x: u16,
    pub y: u16,
    pub sp: u16,
    /// 直接頁的開頭
    pub dp: u16,
    /// 資料所在的區
    pub db: u8,
    /// 程式所在的區
    pub pb: u8,
    pub p: u8,
    pub pc: u16,
    /// 6502 相容模式
    pub emulation: bool,
    /// WAI：等中斷
    pub waiting: bool,
    /// STP：停到按 Reset 為止
    pub stopped: bool,
    /// CLI、SEI 在最後一個時脈才改旗標，要等下一個指令之後才影響中斷
    pub(super) mask_next: Option<bool>,
}

/// 讀出來、改一改、寫回同一個地方的指令
#[derive(Clone, Copy)]
enum Change { ShiftLeft, RotateLeft, ShiftRight, RotateRight, Decrement, Increment, SetBits, ClearBits }

impl Cpu65816 {
    pub fn new() -> Self {
        Cpu65816 {
            a: 0, x: 0, y: 0, sp: 0x01FF, dp: 0, db: 0, pb: 0, pc: 0,
            p: MEM8 | INDEX8 | IRQ_DIS,
            emulation: true, waiting: false, stopped: false, mask_next: None,
        }
    }

    // === 旗標 ===

    #[inline(always)]
    fn has(&self, flag: u8) -> bool { self.p & flag != 0 }
    /// A 和記憶體是 8 位元
    #[inline(always)]
    fn m8(&self) -> bool { self.has(MEM8) }
    /// X、Y 是 8 位元
    #[inline(always)]
    fn x8(&self) -> bool { self.has(INDEX8) }

    #[inline(always)]
    pub fn set_flag(&mut self, flag: u8, on: bool) {
        self.p = if on { self.p | flag } else { self.p & !flag };
    }

    #[inline(always)]
    fn set_nz(&mut self, value: u16, narrow: bool) {
        let negative = if narrow { value as u8 } else { (value >> 8) as u8 } & NEGATIVE;
        let zero = if narrow { value & 0xFF == 0 } else { value == 0 };
        self.p = self.p & !(NEGATIVE | ZERO) | negative | (zero as u8) << 1;
    }

    /// 換了模式或 P 之後：相容模式固定 8 位元、堆疊固定在第 1 頁；X、Y 變成 8 位元時高半邊會清掉
    pub(super) fn fix_widths(&mut self) {
        if self.emulation {
            self.p |= MEM8 | INDEX8;
            self.sp = 0x0100 | self.sp & 0xFF;
        }
        if self.x8() {
            self.x &= 0xFF;
            self.y &= 0xFF;
        }
    }

    pub(super) fn settle_mask(&mut self) {
        if let Some(masked) = self.mask_next.take() {
            self.set_flag(IRQ_DIS, masked);
        }
    }

    #[inline(always)]
    pub(super) fn load_a(&mut self, value: u16) {
        self.a = if self.m8() { self.a & 0xFF00 | value & 0xFF } else { value };
        self.set_nz(value, self.m8());
    }

    /// X、Y：高半邊在 8 位元時一直是 0
    #[inline(always)]
    fn index(&mut self, value: u16) -> u16 {
        let value = if self.x8() { value & 0xFF } else { value };
        self.set_nz(value, self.x8());
        value
    }

    // === 讀程式 ===

    #[inline(always)]
    fn fetch<B: Bus>(&mut self, bus: &mut B) -> u8 {
        let value = bus.read((self.pb as u32) << 16 | self.pc as u32);
        self.pc = self.pc.wrapping_add(1);
        value
    }

    #[inline(always)]
    fn fetch16<B: Bus>(&mut self, bus: &mut B) -> u16 {
        let low = self.fetch(bus);
        u16::from_le_bytes([low, self.fetch(bus)])
    }

    #[inline(always)]
    fn fetch24<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let low = self.fetch16(bus) as u32;
        (self.fetch(bus) as u32) << 16 | low
    }

    /// 寫在指令裡的數字
    #[inline(always)]
    fn immediate<B: Bus>(&mut self, bus: &mut B, narrow: bool) -> u16 {
        if narrow { self.fetch(bus) as u16 } else { self.fetch16(bus) }
    }

    // === 讀寫資料 ===

    #[inline(always)]
    fn next<const ZERO: bool>(at: u32) -> u32 {
        if ZERO { (at + 1) & 0xFFFF } else { (at + 1) & 0xFF_FFFF }
    }

    #[inline(always)]
    fn read16<const ZERO: bool, B: Bus>(bus: &mut B, at: u32) -> u16 {
        let low = bus.read(at);
        u16::from_le_bytes([low, bus.read(Self::next::<ZERO>(at))])
    }

    #[inline(always)]
    fn load<const ZERO: bool, B: Bus>(bus: &mut B, at: u32, narrow: bool) -> u16 {
        if narrow { bus.read(at) as u16 } else { Self::read16::<ZERO, B>(bus, at) }
    }

    #[inline(always)]
    fn store<const ZERO: bool, B: Bus>(bus: &mut B, at: u32, value: u16, narrow: bool) {
        bus.write(at, value as u8);
        if !narrow {
            bus.write(Self::next::<ZERO>(at), (value >> 8) as u8);
        }
    }

    // === 堆疊 ===

    /// 6502 就有的指令：相容模式下堆疊繞在第 1 頁裡
    #[inline(always)]
    fn push<B: Bus>(&mut self, bus: &mut B, value: u8) {
        bus.write(self.sp as u32, value);
        self.sp = if self.emulation { 0x0100 | self.sp.wrapping_sub(1) & 0xFF } else { self.sp.wrapping_sub(1) };
    }

    #[inline(always)]
    fn pull<B: Bus>(&mut self, bus: &mut B) -> u8 {
        self.sp = if self.emulation { 0x0100 | self.sp.wrapping_add(1) & 0xFF } else { self.sp.wrapping_add(1) };
        bus.read(self.sp as u32)
    }

    #[inline(always)]
    fn push16<B: Bus>(&mut self, bus: &mut B, value: u16) {
        self.push(bus, (value >> 8) as u8);
        self.push(bus, value as u8);
    }

    #[inline(always)]
    fn pull16<B: Bus>(&mut self, bus: &mut B) -> u16 {
        let low = self.pull(bus);
        u16::from_le_bytes([low, self.pull(bus)])
    }

    /// 65816 才有的指令：做的時候不會繞，相容模式做完才把堆疊拉回第 1 頁
    fn push_far<B: Bus>(&mut self, bus: &mut B, value: u8) {
        bus.write(self.sp as u32, value);
        self.sp = self.sp.wrapping_sub(1);
    }

    fn pull_far<B: Bus>(&mut self, bus: &mut B) -> u8 {
        self.sp = self.sp.wrapping_add(1);
        bus.read(self.sp as u32)
    }

    fn push16_far<B: Bus>(&mut self, bus: &mut B, value: u16) {
        self.push_far(bus, (value >> 8) as u8);
        self.push_far(bus, value as u8);
    }

    fn pull16_far<B: Bus>(&mut self, bus: &mut B) -> u16 {
        let low = self.pull_far(bus);
        u16::from_le_bytes([low, self.pull_far(bus)])
    }

    fn stack_back(&mut self) {
        if self.emulation {
            self.sp = 0x0100 | self.sp & 0xFF;
        }
    }

    // === 算位址 ===

    /// 直接頁裡的偏移；直接頁沒對齊 256 的時候要多算一個時脈
    #[inline(always)]
    fn direct<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let offset = self.fetch(bus);
        if self.dp & 0xFF != 0 {
            bus.idle();
        }
        self.dp.wrapping_add(offset as u16) as u32
    }

    #[inline(always)]
    fn direct_indexed<B: Bus>(&mut self, bus: &mut B, index: u16) -> u32 {
        let at = self.direct(bus) as u16;
        bus.idle();
        if self.old_page() {
            (at & 0xFF00 | at.wrapping_add(index) & 0xFF) as u32
        } else {
            at.wrapping_add(index) as u32
        }
    }

    /// 相容模式、直接頁又對齊的時候，像 6502 一樣繞在同一頁裡
    #[inline(always)]
    fn old_page(&self) -> bool {
        self.emulation && self.dp & 0xFF == 0
    }

    /// 直接頁裡的 16 位元指標
    #[inline(always)]
    fn pointer<B: Bus>(&mut self, bus: &mut B, at: u32) -> u16 {
        let low = bus.read(at);
        let next = if self.old_page() { at & 0xFF00 | (at + 1) & 0xFF } else { (at + 1) & 0xFFFF };
        u16::from_le_bytes([low, bus.read(next)])
    }

    #[inline(always)]
    fn data(&self, addr: u16) -> u32 {
        (self.db as u32) << 16 | addr as u32
    }

    /// 加上 X 或 Y。寫入、16 位元的 X/Y、或是跨了一頁，都要多一個時脈
    #[inline(always)]
    fn indexed<B: Bus>(&mut self, bus: &mut B, base: u32, index: u16, write: bool) -> u32 {
        let at = (base + index as u32) & 0xFF_FFFF;
        if write || !self.x8() || (base ^ at) & 0xFF00 != 0 {
            bus.idle();
        }
        at
    }

    #[inline(always)]
    fn absolute<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let addr = self.fetch16(bus);
        self.data(addr)
    }

    #[inline(always)]
    fn absolute_x<B: Bus>(&mut self, bus: &mut B, write: bool) -> u32 {
        let base = self.absolute(bus);
        self.indexed(bus, base, self.x, write)
    }

    #[inline(always)]
    fn absolute_y<B: Bus>(&mut self, bus: &mut B, write: bool) -> u32 {
        let base = self.absolute(bus);
        self.indexed(bus, base, self.y, write)
    }

    #[inline(always)]
    fn long_x<B: Bus>(&mut self, bus: &mut B) -> u32 {
        (self.fetch24(bus) + self.x as u32) & 0xFF_FFFF
    }

    /// (dp)
    fn indirect<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let at = self.direct(bus);
        let addr = self.pointer(bus, at);
        self.data(addr)
    }

    /// (dp,X)
    fn indexed_indirect<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let at = self.direct_indexed(bus, self.x);
        let addr = self.pointer(bus, at);
        self.data(addr)
    }

    /// (dp),Y
    fn indirect_indexed<B: Bus>(&mut self, bus: &mut B, write: bool) -> u32 {
        let base = self.indirect(bus);
        self.indexed(bus, base, self.y, write)
    }

    /// [dp]
    fn indirect_long<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let at = self.direct(bus);
        let low = Self::read16::<true, B>(bus, at) as u32;
        (bus.read((at + 2) & 0xFFFF) as u32) << 16 | low
    }

    /// [dp],Y
    fn indirect_long_y<B: Bus>(&mut self, bus: &mut B) -> u32 {
        (self.indirect_long(bus) + self.y as u32) & 0xFF_FFFF
    }

    /// sr,S
    fn stack_relative<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let offset = self.fetch(bus) as u16;
        bus.idle();
        self.sp.wrapping_add(offset) as u32
    }

    /// (sr,S),Y
    fn stack_indirect<B: Bus>(&mut self, bus: &mut B) -> u32 {
        let at = self.stack_relative(bus);
        let addr = Self::read16::<true, B>(bus, at);
        bus.idle();
        (self.data(addr) + self.y as u32) & 0xFF_FFFF
    }

    // === 運算 ===

    /// ORA AND EOR ADC LDA CMP SBC：由指令的高 3 位元決定
    #[inline(always)]
    fn accumulate(&mut self, opcode: u8, value: u16) {
        match opcode >> 5 {
            0 => self.load_a(self.a | value),
            1 => self.load_a(self.a & value),
            2 => self.load_a(self.a ^ value),
            3 => self.add(value, false),
            5 => self.load_a(value),
            6 => self.compare(self.a, value, self.m8()),
            _ => self.add(value, true),
        }
    }

    /// 記憶體來源在第 0 區（直接頁、堆疊）
    #[inline(always)]
    fn accumulate_zero<B: Bus>(&mut self, bus: &mut B, opcode: u8, at: u32) {
        let value = Self::load::<true, B>(bus, at, self.m8());
        self.accumulate(opcode, value);
    }

    #[inline(always)]
    fn accumulate_far<B: Bus>(&mut self, bus: &mut B, opcode: u8, at: u32) {
        let value = Self::load::<false, B>(bus, at, self.m8());
        self.accumulate(opcode, value);
    }

    fn compare(&mut self, register: u16, value: u16, narrow: bool) {
        let mask = if narrow { 0xFF } else { 0xFFFF };
        let (register, value) = (register & mask, value & mask);
        self.set_flag(CARRY, register >= value);
        self.set_nz(register.wrapping_sub(value), narrow);
    }

    /// ADC 和 SBC。減法就是加上反過來的值；十進位模式一次修正一位數字。
    fn add(&mut self, value: u16, subtract: bool) {
        let narrow = self.m8();
        let bits = if narrow { 8 } else { 16 };
        let mask = (1u32 << bits) - 1;
        let a = self.a as u32 & mask;
        let value = if subtract { !(value as u32) } else { value as u32 } & mask;
        let mut carry = (self.p & CARRY) as u32;

        // V 看的是最高位那個數字修正之前的結果
        let mut raw = a + value + carry;
        let mut result = raw;
        if self.has(DECIMAL) {
            result = 0;
            for shift in (0..bits).step_by(4) {
                let mut digit = (a >> shift & 15) + (value >> shift & 15) + carry;
                raw = result | digit << shift;
                if subtract {
                    if digit < 16 { digit = digit.wrapping_sub(6); }
                } else if digit > 9 {
                    digit += 6;
                }
                // 減法修正後變成負的也不算借位
                carry = (digit > 15 && digit < 64) as u32;
                result |= (digit & 15) << shift;
            }
        } else {
            carry = result >> bits;
        }
        self.set_flag(OVERFLOW, !(a ^ value) & (a ^ raw) & 1 << (bits - 1) != 0);
        self.set_flag(CARRY, carry != 0);
        self.load_a(result as u16);
    }

    fn change(&mut self, how: Change, value: u16, narrow: bool) -> u16 {
        let top = if narrow { 0x80 } else { 0x8000 };
        let mask = if narrow { 0xFF } else { 0xFFFF };
        let carry = self.p as u16 & 1;
        let result = match how {
            Change::ShiftLeft => value << 1,
            Change::RotateLeft => value << 1 | carry,
            Change::ShiftRight => value >> 1,
            Change::RotateRight => value >> 1 | if carry != 0 { top } else { 0 },
            Change::Decrement => value.wrapping_sub(1),
            Change::Increment => value.wrapping_add(1),
            // TSB、TRB 的 Z 看的是「A 和原來的值有沒有共同的 1」，N 不變
            Change::SetBits | Change::ClearBits => {
                self.set_flag(ZERO, self.a & value & mask == 0);
                return if matches!(how, Change::SetBits) { value | self.a } else { value & !self.a };
            }
        } & mask;
        match how {
            Change::ShiftLeft | Change::RotateLeft => self.set_flag(CARRY, value & top != 0),
            Change::ShiftRight | Change::RotateRight => self.set_flag(CARRY, value & 1 != 0),
            _ => {}
        }
        self.set_nz(result, narrow);
        result
    }

    /// 16 位元的寫回去是先高後低
    #[inline(always)]
    fn modify<const ZERO: bool, B: Bus>(&mut self, bus: &mut B, how: Change, at: u32) {
        let narrow = self.m8();
        let value = Self::load::<ZERO, B>(bus, at, narrow);
        bus.idle();
        let result = self.change(how, value, narrow);
        if !narrow {
            bus.write(Self::next::<ZERO>(at), (result >> 8) as u8);
        }
        bus.write(at, result as u8);
    }

    #[inline(always)]
    fn modify_a<B: Bus>(&mut self, bus: &mut B, how: Change) {
        bus.idle();
        let narrow = self.m8();
        let value = if narrow { self.a & 0xFF } else { self.a };
        let result = self.change(how, value, narrow);
        self.a = if narrow { self.a & 0xFF00 | result } else { result };
    }

    /// BIT：Z 看 A 和記憶體有沒有共同的 1，N、V 直接照抄記憶體最高兩個位元
    fn bit(&mut self, value: u16) {
        let narrow = self.m8();
        let top = if narrow { value as u8 } else { (value >> 8) as u8 };
        self.p = self.p & !(NEGATIVE | OVERFLOW) | top & (NEGATIVE | OVERFLOW);
        self.bit_immediate(value);
    }

    fn bit_immediate(&mut self, value: u16) {
        let mask = if self.m8() { 0xFF } else { 0xFFFF };
        self.set_flag(ZERO, self.a & value & mask == 0);
    }

    // === 跳躍 ===

    #[inline(always)]
    fn branch<B: Bus>(&mut self, bus: &mut B, taken: bool) {
        let offset = self.fetch(bus) as i8;
        if taken {
            let to = self.pc.wrapping_add(offset as u16);
            bus.idle();
            if self.emulation && (to ^ self.pc) & 0xFF00 != 0 {
                bus.idle();
            }
            self.pc = to;
        }
    }

    /// 存好現在的位置，跳去處理中斷的程式
    fn enter<B: Bus>(&mut self, bus: &mut B, why: Interrupt) {
        let hardware = matches!(why, Interrupt::Nmi | Interrupt::Irq);
        if !self.emulation {
            self.push(bus, self.pb);
        }
        self.push16(bus, self.pc);
        // 相容模式下，堆疊裡的 B 位元分得出是 BRK 還是硬體中斷
        let p = if self.emulation && hardware { self.p & !INDEX8 } else { self.p };
        self.push(bus, p);
        self.set_flag(DECIMAL, false);
        self.set_flag(IRQ_DIS, true);
        self.pb = 0;
        let vector = match (why, self.emulation) {
            (Interrupt::Cop, false) => 0xFFE4,
            (Interrupt::Brk, false) => 0xFFE6,
            (Interrupt::Nmi, false) => 0xFFEA,
            (Interrupt::Irq, false) => 0xFFEE,
            (Interrupt::Cop, true) => 0xFFF4,
            (Interrupt::Nmi, true) => 0xFFFA,
            (Interrupt::Brk | Interrupt::Irq, true) => 0xFFFE,
        };
        self.pc = bus.vector(vector);
    }

    /// 硬體中斷：先照常讀下一個指令，但是不做它
    pub fn interrupt<B: Bus>(&mut self, bus: &mut B, why: Interrupt) {
        bus.read((self.pb as u32) << 16 | self.pc as u32);
        bus.idle();
        self.enter(bus, why);
    }

    /// MVN、MVP：一次搬一個位元組，還沒搬完就把 PC 退回來再做一次
    fn block_move<B: Bus>(&mut self, bus: &mut B, step: u16) {
        self.db = self.fetch(bus);
        let from = (self.fetch(bus) as u32) << 16 | self.x as u32;
        let value = bus.read(from);
        bus.write(self.data(self.y), value);
        bus.idle();
        bus.idle();
        let mask = if self.x8() { 0xFF } else { 0xFFFF };
        self.x = self.x.wrapping_add(step) & mask;
        self.y = self.y.wrapping_add(step) & mask;
        self.a = self.a.wrapping_sub(1);
        if self.a != 0xFFFF {
            self.pc = self.pc.wrapping_sub(3);
        }
    }

    // === 指令 ===

    /// 做一個指令
    pub fn instruction<B: Bus>(&mut self, bus: &mut B) {
        let opcode = self.fetch(bus);
        self.execute(bus, opcode);
    }

    #[inline(always)]
    fn execute<B: Bus>(&mut self, bus: &mut B, opcode: u8) {
        match opcode {
            // --- A 和記憶體運算：七種運算 × 十五種找位址的方法 ---
            0x09 | 0x29 | 0x49 | 0x69 | 0xA9 | 0xC9 | 0xE9 => {
                let value = self.immediate(bus, self.m8());
                self.accumulate(opcode, value);
            }
            0x05 | 0x25 | 0x45 | 0x65 | 0xA5 | 0xC5 | 0xE5 => {
                let at = self.direct(bus);
                self.accumulate_zero(bus, opcode, at);
            }
            0x15 | 0x35 | 0x55 | 0x75 | 0xB5 | 0xD5 | 0xF5 => {
                let at = self.direct_indexed(bus, self.x);
                self.accumulate_zero(bus, opcode, at);
            }
            0x03 | 0x23 | 0x43 | 0x63 | 0xA3 | 0xC3 | 0xE3 => {
                let at = self.stack_relative(bus);
                self.accumulate_zero(bus, opcode, at);
            }
            0x0D | 0x2D | 0x4D | 0x6D | 0xAD | 0xCD | 0xED => {
                let at = self.absolute(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x1D | 0x3D | 0x5D | 0x7D | 0xBD | 0xDD | 0xFD => {
                let at = self.absolute_x(bus, false);
                self.accumulate_far(bus, opcode, at);
            }
            0x19 | 0x39 | 0x59 | 0x79 | 0xB9 | 0xD9 | 0xF9 => {
                let at = self.absolute_y(bus, false);
                self.accumulate_far(bus, opcode, at);
            }
            0x0F | 0x2F | 0x4F | 0x6F | 0xAF | 0xCF | 0xEF => {
                let at = self.fetch24(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x1F | 0x3F | 0x5F | 0x7F | 0xBF | 0xDF | 0xFF => {
                let at = self.long_x(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x01 | 0x21 | 0x41 | 0x61 | 0xA1 | 0xC1 | 0xE1 => {
                let at = self.indexed_indirect(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x11 | 0x31 | 0x51 | 0x71 | 0xB1 | 0xD1 | 0xF1 => {
                let at = self.indirect_indexed(bus, false);
                self.accumulate_far(bus, opcode, at);
            }
            0x12 | 0x32 | 0x52 | 0x72 | 0xB2 | 0xD2 | 0xF2 => {
                let at = self.indirect(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x07 | 0x27 | 0x47 | 0x67 | 0xA7 | 0xC7 | 0xE7 => {
                let at = self.indirect_long(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x17 | 0x37 | 0x57 | 0x77 | 0xB7 | 0xD7 | 0xF7 => {
                let at = self.indirect_long_y(bus);
                self.accumulate_far(bus, opcode, at);
            }
            0x13 | 0x33 | 0x53 | 0x73 | 0xB3 | 0xD3 | 0xF3 => {
                let at = self.stack_indirect(bus);
                self.accumulate_far(bus, opcode, at);
            }

            // --- STA ---
            0x85 => { let at = self.direct(bus); self.sta::<true, B>(bus, at) }
            0x95 => { let at = self.direct_indexed(bus, self.x); self.sta::<true, B>(bus, at) }
            0x83 => { let at = self.stack_relative(bus); self.sta::<true, B>(bus, at) }
            0x8D => { let at = self.absolute(bus); self.sta::<false, B>(bus, at) }
            0x9D => { let at = self.absolute_x(bus, true); self.sta::<false, B>(bus, at) }
            0x99 => { let at = self.absolute_y(bus, true); self.sta::<false, B>(bus, at) }
            0x8F => { let at = self.fetch24(bus); self.sta::<false, B>(bus, at) }
            0x9F => { let at = self.long_x(bus); self.sta::<false, B>(bus, at) }
            0x81 => { let at = self.indexed_indirect(bus); self.sta::<false, B>(bus, at) }
            0x91 => { let at = self.indirect_indexed(bus, true); self.sta::<false, B>(bus, at) }
            0x92 => { let at = self.indirect(bus); self.sta::<false, B>(bus, at) }
            0x87 => { let at = self.indirect_long(bus); self.sta::<false, B>(bus, at) }
            0x97 => { let at = self.indirect_long_y(bus); self.sta::<false, B>(bus, at) }
            0x93 => { let at = self.stack_indirect(bus); self.sta::<false, B>(bus, at) }

            // --- 條件跳躍 ---
            0x10 => self.branch(bus, !self.has(NEGATIVE)),
            0x30 => self.branch(bus, self.has(NEGATIVE)),
            0x50 => self.branch(bus, !self.has(OVERFLOW)),
            0x70 => self.branch(bus, self.has(OVERFLOW)),
            0x90 => self.branch(bus, !self.has(CARRY)),
            0xB0 => self.branch(bus, self.has(CARRY)),
            0xD0 => self.branch(bus, !self.has(ZERO)),
            0xF0 => self.branch(bus, self.has(ZERO)),
            0x80 => self.branch(bus, true),
            0x82 => {
                let offset = self.fetch16(bus);
                bus.idle();
                self.pc = self.pc.wrapping_add(offset);
            }

            // --- X、Y ---
            0xA2 => { let v = self.immediate(bus, self.x8()); self.x = self.index(v) }
            0xA6 => { let at = self.direct(bus); self.x = self.load_index::<true, B>(bus, at) }
            0xB6 => { let at = self.direct_indexed(bus, self.y); self.x = self.load_index::<true, B>(bus, at) }
            0xAE => { let at = self.absolute(bus); self.x = self.load_index::<false, B>(bus, at) }
            0xBE => { let at = self.absolute_y(bus, false); self.x = self.load_index::<false, B>(bus, at) }
            0xA0 => { let v = self.immediate(bus, self.x8()); self.y = self.index(v) }
            0xA4 => { let at = self.direct(bus); self.y = self.load_index::<true, B>(bus, at) }
            0xB4 => { let at = self.direct_indexed(bus, self.x); self.y = self.load_index::<true, B>(bus, at) }
            0xAC => { let at = self.absolute(bus); self.y = self.load_index::<false, B>(bus, at) }
            0xBC => { let at = self.absolute_x(bus, false); self.y = self.load_index::<false, B>(bus, at) }
            0x86 => { let at = self.direct(bus); Self::store::<true, B>(bus, at, self.x, self.x8()) }
            0x96 => { let at = self.direct_indexed(bus, self.y); Self::store::<true, B>(bus, at, self.x, self.x8()) }
            0x8E => { let at = self.absolute(bus); Self::store::<false, B>(bus, at, self.x, self.x8()) }
            0x84 => { let at = self.direct(bus); Self::store::<true, B>(bus, at, self.y, self.x8()) }
            0x94 => { let at = self.direct_indexed(bus, self.x); Self::store::<true, B>(bus, at, self.y, self.x8()) }
            0x8C => { let at = self.absolute(bus); Self::store::<false, B>(bus, at, self.y, self.x8()) }
            0xE0 | 0xC0 => { let v = self.immediate(bus, self.x8()); self.compare_index(opcode, v) }
            0xE4 | 0xC4 => { let at = self.direct(bus); let v = Self::load::<true, B>(bus, at, self.x8()); self.compare_index(opcode, v) }
            0xEC | 0xCC => { let at = self.absolute(bus); let v = Self::load::<false, B>(bus, at, self.x8()); self.compare_index(opcode, v) }
            0xE8 => { bus.idle(); self.x = self.index(self.x.wrapping_add(1)) }
            0xCA => { bus.idle(); self.x = self.index(self.x.wrapping_sub(1)) }
            0xC8 => { bus.idle(); self.y = self.index(self.y.wrapping_add(1)) }
            0x88 => { bus.idle(); self.y = self.index(self.y.wrapping_sub(1)) }

            // --- 寫 0 ---
            0x64 => { let at = self.direct(bus); Self::store::<true, B>(bus, at, 0, self.m8()) }
            0x74 => { let at = self.direct_indexed(bus, self.x); Self::store::<true, B>(bus, at, 0, self.m8()) }
            0x9C => { let at = self.absolute(bus); Self::store::<false, B>(bus, at, 0, self.m8()) }
            0x9E => { let at = self.absolute_x(bus, true); Self::store::<false, B>(bus, at, 0, self.m8()) }

            // --- 測試位元 ---
            0x89 => { let v = self.immediate(bus, self.m8()); self.bit_immediate(v) }
            0x24 => { let at = self.direct(bus); let v = Self::load::<true, B>(bus, at, self.m8()); self.bit(v) }
            0x34 => { let at = self.direct_indexed(bus, self.x); let v = Self::load::<true, B>(bus, at, self.m8()); self.bit(v) }
            0x2C => { let at = self.absolute(bus); let v = Self::load::<false, B>(bus, at, self.m8()); self.bit(v) }
            0x3C => { let at = self.absolute_x(bus, false); let v = Self::load::<false, B>(bus, at, self.m8()); self.bit(v) }

            // --- 讀、改、寫 ---
            0x0A => self.modify_a(bus, Change::ShiftLeft),
            0x2A => self.modify_a(bus, Change::RotateLeft),
            0x4A => self.modify_a(bus, Change::ShiftRight),
            0x6A => self.modify_a(bus, Change::RotateRight),
            0x3A => self.modify_a(bus, Change::Decrement),
            0x1A => self.modify_a(bus, Change::Increment),
            0x06 | 0x26 | 0x46 | 0x66 | 0xC6 | 0xE6 | 0x04 | 0x14 => {
                let at = self.direct(bus);
                self.modify::<true, B>(bus, Self::how(opcode), at);
            }
            0x16 | 0x36 | 0x56 | 0x76 | 0xD6 | 0xF6 => {
                let at = self.direct_indexed(bus, self.x);
                self.modify::<true, B>(bus, Self::how(opcode), at);
            }
            0x0E | 0x2E | 0x4E | 0x6E | 0xCE | 0xEE | 0x0C | 0x1C => {
                let at = self.absolute(bus);
                self.modify::<false, B>(bus, Self::how(opcode), at);
            }
            0x1E | 0x3E | 0x5E | 0x7E | 0xDE | 0xFE => {
                let at = self.absolute_x(bus, true);
                self.modify::<false, B>(bus, Self::how(opcode), at);
            }

            // --- 暫存器之間搬 ---
            0xAA => { bus.idle(); self.x = self.index(self.a) }
            0xA8 => { bus.idle(); self.y = self.index(self.a) }
            0xBA => { bus.idle(); self.x = self.index(self.sp) }
            0x8A => { bus.idle(); self.load_a(self.x) }
            0x98 => { bus.idle(); self.load_a(self.y) }
            0x9B => { bus.idle(); self.y = self.index(self.x) }
            0xBB => { bus.idle(); self.x = self.index(self.y) }
            0x9A => { bus.idle(); self.sp = if self.emulation { 0x0100 | self.x & 0xFF } else { self.x } }
            0x1B => { bus.idle(); self.sp = if self.emulation { 0x0100 | self.a & 0xFF } else { self.a } }
            0x3B => { bus.idle(); self.a = self.sp; self.set_nz(self.a, false) }
            0x5B => { bus.idle(); self.dp = self.a; self.set_nz(self.a, false) }
            0x7B => { bus.idle(); self.a = self.dp; self.set_nz(self.a, false) }
            0xEB => {
                bus.idle();
                bus.idle();
                self.a = self.a.rotate_left(8);
                self.set_nz(self.a, true);
            }

            // --- 堆疊 ---
            0x48 => { bus.idle(); if self.m8() { self.push(bus, self.a as u8) } else { self.push16(bus, self.a) } }
            0xDA => { bus.idle(); if self.x8() { self.push(bus, self.x as u8) } else { self.push16(bus, self.x) } }
            0x5A => { bus.idle(); if self.x8() { self.push(bus, self.y as u8) } else { self.push16(bus, self.y) } }
            0x08 => { bus.idle(); self.push(bus, self.p) }
            0x8B => { bus.idle(); self.push(bus, self.db) }
            0x4B => { bus.idle(); self.push(bus, self.pb) }
            0x0B => { bus.idle(); self.push16_far(bus, self.dp); self.stack_back() }
            0x68 => { bus.idle(); bus.idle(); let v = if self.m8() { self.pull(bus) as u16 } else { self.pull16(bus) }; self.load_a(v) }
            0xFA => { bus.idle(); bus.idle(); let v = if self.x8() { self.pull(bus) as u16 } else { self.pull16(bus) }; self.x = self.index(v) }
            0x7A => { bus.idle(); bus.idle(); let v = if self.x8() { self.pull(bus) as u16 } else { self.pull16(bus) }; self.y = self.index(v) }
            0x28 => { bus.idle(); bus.idle(); self.p = self.pull(bus); self.fix_widths() }
            0xAB => { bus.idle(); bus.idle(); self.db = self.pull_far(bus); self.stack_back(); self.set_nz(self.db as u16, true) }
            0x2B => { bus.idle(); bus.idle(); self.dp = self.pull16_far(bus); self.stack_back(); self.set_nz(self.dp, false) }
            0xF4 => { let v = self.fetch16(bus); self.push16_far(bus, v); self.stack_back() }
            0xD4 => { let at = self.direct(bus); let v = Self::read16::<true, B>(bus, at); self.push16_far(bus, v); self.stack_back() }
            0x62 => {
                let offset = self.fetch16(bus);
                bus.idle();
                self.push16_far(bus, self.pc.wrapping_add(offset));
                self.stack_back();
            }

            // --- 跳去別的地方 ---
            0x4C => self.pc = self.fetch16(bus),
            0x5C => { let to = self.fetch24(bus); self.jump_far(to); bus.jumped_far() }
            0x6C => { let at = self.fetch16(bus); self.pc = Self::read16::<true, B>(bus, at as u32) }
            0xDC => {
                let at = self.fetch16(bus) as u32;
                let low = Self::read16::<true, B>(bus, at) as u32;
                let bank = bus.read((at + 2) & 0xFFFF) as u32;
                self.jump_far(bank << 16 | low);
                bus.jumped_far();
            }
            0x7C => {
                let at = self.fetch16(bus).wrapping_add(self.x);
                bus.idle();
                self.pc = self.read_program16(bus, at);
            }
            0x20 => {
                let to = self.fetch16(bus);
                bus.idle();
                self.push16(bus, self.pc.wrapping_sub(1));
                self.pc = to;
            }
            0xFC => {
                let low = self.fetch(bus);
                self.push16_far(bus, self.pc);
                let at = u16::from_le_bytes([low, self.fetch(bus)]).wrapping_add(self.x);
                bus.idle();
                self.pc = self.read_program16(bus, at);
                self.stack_back();
            }
            0x22 => {
                let low = self.fetch16(bus);
                self.push_far(bus, self.pb);
                bus.idle();
                let bank = self.fetch(bus);
                self.push16_far(bus, self.pc.wrapping_sub(1));
                self.stack_back();
                self.jump_far((bank as u32) << 16 | low as u32);
            }
            0x60 => {
                bus.idle();
                bus.idle();
                let to = self.pull16(bus);
                bus.idle();
                self.pc = to.wrapping_add(1);
            }
            0x6B => {
                bus.idle();
                bus.idle();
                self.pc = self.pull16_far(bus).wrapping_add(1);
                self.pb = self.pull_far(bus);
                self.stack_back();
            }
            0x40 => {
                bus.idle();
                bus.idle();
                self.p = self.pull(bus);
                self.pc = self.pull16(bus);
                if !self.emulation {
                    self.pb = self.pull(bus);
                }
                self.fix_widths();
            }
            0x00 => { self.fetch(bus); self.enter(bus, Interrupt::Brk) }
            0x02 => { self.fetch(bus); self.enter(bus, Interrupt::Cop) }

            // --- 旗標 ---
            0x18 => { bus.idle(); self.set_flag(CARRY, false) }
            0x38 => { bus.idle(); self.set_flag(CARRY, true) }
            0xD8 => { bus.idle(); self.set_flag(DECIMAL, false) }
            0xF8 => { bus.idle(); self.set_flag(DECIMAL, true) }
            0xB8 => { bus.idle(); self.set_flag(OVERFLOW, false) }
            0x58 => { bus.idle(); self.mask_next = Some(false) }
            0x78 => { bus.idle(); self.mask_next = Some(true) }
            0xC2 => { let bits = self.fetch(bus); bus.idle(); self.p &= !bits; self.fix_widths() }
            0xE2 => { let bits = self.fetch(bus); bus.idle(); self.p |= bits; self.fix_widths() }
            0xFB => {
                bus.idle();
                let emulation = self.has(CARRY);
                self.set_flag(CARRY, self.emulation);
                self.emulation = emulation;
                self.fix_widths();
            }

            // --- 其他 ---
            0x54 => self.block_move(bus, 1),
            0x44 => self.block_move(bus, 0xFFFF),
            0xEA => bus.idle(),
            0x42 => { bus.idle(); self.pc = self.pc.wrapping_add(1) }
            0xCB => { bus.idle(); self.waiting = true }
            0xDB => { bus.idle(); self.stopped = true }
        }
    }

    #[inline(always)]
    fn sta<const ZERO: bool, B: Bus>(&mut self, bus: &mut B, at: u32) {
        Self::store::<ZERO, B>(bus, at, self.a, self.m8());
    }

    #[inline(always)]
    fn load_index<const ZERO: bool, B: Bus>(&mut self, bus: &mut B, at: u32) -> u16 {
        let value = Self::load::<ZERO, B>(bus, at, self.x8());
        self.index(value)
    }

    fn compare_index(&mut self, opcode: u8, value: u16) {
        let register = if opcode & 0x20 != 0 { self.x } else { self.y };
        self.compare(register, value, self.x8());
    }

    fn jump_far(&mut self, to: u32) {
        self.pc = to as u16;
        self.pb = (to >> 16) as u8;
    }

    /// 跳躍表放在程式所在的區
    fn read_program16<B: Bus>(&mut self, bus: &mut B, at: u16) -> u16 {
        let bank = (self.pb as u32) << 16;
        let low = bus.read(bank | at as u32);
        u16::from_le_bytes([low, bus.read(bank | at.wrapping_add(1) as u32)])
    }

    #[inline(always)]
    fn how(opcode: u8) -> Change {
        match opcode {
            0x04 | 0x0C => Change::SetBits,
            0x14 | 0x1C => Change::ClearBits,
            _ => match opcode >> 5 {
                0 => Change::ShiftLeft,
                1 => Change::RotateLeft,
                2 => Change::ShiftRight,
                3 => Change::RotateRight,
                6 => Change::Decrement,
                _ => Change::Increment,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// 只有記憶體的機器，順便記下每個時脈做了什麼：Some((位址, 值, 是不是寫入))，空轉是 None
    #[derive(Default)]
    struct Memory {
        cells: HashMap<u32, u8>,
        log: Vec<Option<(u32, u8, bool)>>,
    }

    impl Bus for Memory {
        fn read(&mut self, addr: u32) -> u8 {
            let value = self.cells.get(&addr).copied().unwrap_or(0);
            self.log.push(Some((addr, value, false)));
            value
        }
        fn write(&mut self, addr: u32, value: u8) {
            self.log.push(Some((addr, value, true)));
            self.cells.insert(addr, value);
        }
        fn idle(&mut self) {
            self.log.push(None);
        }
    }

    /// 平常模式，A、X、Y 都是 16 位元，從 $00:8000 開始做 program
    fn run(program: &[u8], setup: impl Fn(&mut Cpu65816, &mut Memory)) -> (Cpu65816, Memory) {
        let (mut cpu, mut memory) = (Cpu65816::new(), Memory::default());
        cpu.emulation = false;
        cpu.p = 0;
        cpu.pc = 0x8000;
        for (i, byte) in program.iter().enumerate() {
            memory.cells.insert(0x8000 + i as u32, *byte);
        }
        setup(&mut cpu, &mut memory);
        cpu.instruction(&mut memory);
        (cpu, memory)
    }

    /// 公開的測試資料：每個指令、兩種模式都有上千題，連每個時脈在匯流排上做什麼都有
    #[test]
    #[ignore = "先下載 github.com/SingleStepTests/65816，再用 W65816_TESTS 指到它的 v1 資料夾"]
    fn every_instruction_matches_the_public_test_set() {
        use serde_json::Value;
        let dir = std::env::var("W65816_TESTS").unwrap();
        let number = |v: &Value, key: &str| v[key].as_u64().unwrap();
        let threads: Vec<_> = (0..8u8).map(|part| {
            let dir = dir.clone();
            std::thread::spawn(move || {
                let (mut done, mut wrong) = (0, vec![]);
                for op in (part..=0xFF).step_by(8) { for mode in ["e", "n"] {
                    let text = std::fs::read_to_string(format!("{dir}/{op:02x}.{mode}.json")).unwrap();
                    for line in text.lines() {
                        // 一行一題；檔案只抓了前面一段的話，最後一行會不完整
                        let Ok(case) = serde_json::from_str::<Value>(line.trim_start_matches('[').trim_end_matches([',', ']', '\r'])) else { continue };
                        let (before, after) = (&case["initial"], &case["final"]);
                        let (mut cpu, mut memory) = (Cpu65816::new(), Memory::default());
                        (cpu.pc, cpu.sp, cpu.p, cpu.a, cpu.x, cpu.y) = (number(before, "pc") as u16, number(before, "s") as u16, number(before, "p") as u8, number(before, "a") as u16, number(before, "x") as u16, number(before, "y") as u16);
                        (cpu.db, cpu.dp, cpu.pb, cpu.emulation) = (number(before, "dbr") as u8, number(before, "d") as u16, number(before, "pbr") as u8, number(before, "e") == 1);
                        cpu.fix_widths();
                        for cell in before["ram"].as_array().unwrap() { memory.cells.insert(cell[0].as_u64().unwrap() as u32, cell[1].as_u64().unwrap() as u8); }
                        let cycles = case["cycles"].as_array().unwrap();
                        // 整塊搬移會一直做到資料記滿為止，停在指令中間；WAI、STP 則是把停住之後的時脈也記了幾個
                        let moves = matches!(op, 0x44 | 0x54);
                        let stops = matches!(op, 0xCB | 0xDB);
                        loop {
                            cpu.instruction(&mut memory);
                            cpu.settle_mask();
                            if !moves || memory.log.len() >= cycles.len() || cpu.a == 0xFFFF { break; }
                        }
                        done += 1;
                        let mut bad = vec![];
                        if !moves || memory.log.len() == cycles.len() {
                            let state = [("pc", cpu.pc as u64), ("s", cpu.sp as u64), ("p", cpu.p as u64), ("a", cpu.a as u64), ("x", cpu.x as u64), ("y", cpu.y as u64), ("dbr", cpu.db as u64), ("d", cpu.dp as u64), ("pbr", cpu.pb as u64), ("e", cpu.emulation as u64)];
                            bad.extend(state.iter().filter(|(k, v)| number(after, k) != *v).map(|(k, v)| format!("{k} 是 {v:X}，應該是 {:X}", number(after, k))));
                            for cell in after["ram"].as_array().unwrap() { if memory.cells.get(&(cell[0].as_u64().unwrap() as u32)).map(|v| *v as u64) != cell[1].as_u64() { bad.push(format!("記憶體 {cell}")); } }
                            if !stops && memory.log.len() != cycles.len() { bad.push(format!("{} 個時脈，應該是 {}", memory.log.len(), cycles.len())); }
                        }
                        for (i, (got, want)) in memory.log.iter().zip(cycles).enumerate() {
                            let pins = want[2].as_str().unwrap();
                            let want = if pins[..2].contains(['d', 'p']) { Some((want[0].as_u64().unwrap() as u32, want[1].as_u64().unwrap() as u8, pins.contains('w'))) } else { None };
                            if *got != want { bad.push(format!("第 {i} 個時脈是 {got:X?}，應該是 {want:X?}")); break; }
                        }
                        if !bad.is_empty() { wrong.push(format!("{}: {}", case["name"], bad.join("、"))); }
                    }
                } }
                (done, wrong)
            })
        }).collect();
        let (mut done, mut wrong) = (0, vec![]);
        for thread in threads { let (n, bad) = thread.join().unwrap(); done += n; wrong.extend(bad); }
        println!("{done} 題，錯 {} 題", wrong.len());
        let mut shown = HashMap::new();
        for line in &wrong { let n = shown.entry(line[..5].to_string()).or_insert(0); *n += 1; if *n <= 2 { println!("{line}"); } }
        assert!(done > 100_000 && wrong.is_empty());
    }

    #[test]
    fn decimal_arithmetic_carries_digit_by_digit() {
        // 9999 + 1 = 0000 進位
        let (cpu, _) = run(&[0x69, 0x01, 0x00], |cpu, _| { cpu.p = DECIMAL; cpu.a = 0x9999; });
        assert_eq!((cpu.a, cpu.p & (CARRY | ZERO)), (0, CARRY | ZERO));
        // 1000 - 1 = 0999，沒有借位
        let (cpu, _) = run(&[0xE9, 0x01, 0x00], |cpu, _| { cpu.p = DECIMAL | CARRY; cpu.a = 0x1000; });
        assert_eq!((cpu.a, cpu.p & CARRY), (0x0999, CARRY));
        // 0 - 1 = 9999，有借位
        let (cpu, _) = run(&[0xE9, 0x01, 0x00], |cpu, _| { cpu.p = DECIMAL | CARRY; });
        assert_eq!((cpu.a, cpu.p & CARRY), (0x9999, 0));
    }

    #[test]
    fn instructions_take_as_long_as_on_the_real_chip() {
        // BNE 沒跳 2 個時脈、有跳 3 個；平常模式跨頁也不用多花時間
        for (p, clocks) in [(ZERO, 2), (0, 3)] {
            let (_, memory) = run(&[0xD0, 0xF0], |cpu, _| cpu.p = p);
            assert_eq!(memory.log.len(), clocks);
        }
        // LDA $12 16 位元 4 個，直接頁沒對齊再多 1 個
        for (dp, clocks) in [(0x1000, 4), (0x1001, 5)] {
            let (_, memory) = run(&[0xA5, 0x12], |cpu, _| cpu.dp = dp);
            assert_eq!(memory.log.len(), clocks);
        }
    }

    #[test]
    fn sixteen_bit_results_are_written_back_high_byte_first() {
        // INC $1234：有些遊戲靠這個順序對暫存器寫兩次
        let (_, memory) = run(&[0xEE, 0x34, 0x12], |_, memory| { memory.cells.insert(0x1234, 0xFF); });
        assert_eq!(memory.log[5..], [None, Some((0x1235, 0x01, true)), Some((0x1234, 0x00, true))]);
    }
}
