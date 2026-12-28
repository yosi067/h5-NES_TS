// ============================================================
// FC 處理器（6502 的核心，沒有十進位模式）
// ============================================================
// 每一次讀寫就是一個週期，連沒有用處的多餘讀寫也照做：
// 有些暫存器光是讀到就會變，遊戲和卡帶都看得到。
// 中斷要不要進來，是看指令「倒數第二個週期」結束時的樣子（見 mod.rs 的 `check`）。
//
// 資料出處：https://www.nesdev.org/wiki/CPU_interrupts 、CPU_unofficial_opcodes
// ============================================================

use super::Emulator;
use serde::{Deserialize, Serialize};

pub const C: u8 = 0x01;
pub const Z: u8 = 0x02;
pub const I: u8 = 0x04;
pub const D: u8 = 0x08;
pub const B: u8 = 0x10;
pub const U: u8 = 0x20;
pub const V: u8 = 0x40;
pub const N: u8 = 0x80;

#[derive(Clone, Serialize, Deserialize)]
pub struct Cpu {
    pub a: u8,
    pub x: u8,
    pub y: u8,
    pub sp: u8,
    pub pc: u16,
    pub status: u8,
}

impl Cpu {
    pub fn new() -> Self { Cpu { a: 0, x: 0, y: 0, sp: 0xFD, pc: 0, status: 0x24 } }

    #[inline(always)]
    fn set_nz(&mut self, value: u8) {
        self.status = self.status & !(N | Z) | value & N | if value == 0 { Z } else { 0 };
    }

    #[inline(always)]
    fn set(&mut self, flag: u8, on: bool) {
        self.status = if on { self.status | flag } else { self.status & !flag };
    }

    #[inline(always)]
    pub(super) fn load_a(&mut self, value: u8) { self.a = value; self.set_nz(value); }

    #[inline(always)]
    fn adc(&mut self, value: u8) {
        let sum = self.a as u16 + value as u16 + (self.status & C) as u16;
        let result = sum as u8;
        self.set(C, sum > 0xFF);
        self.set(V, (self.a ^ result) & (value ^ result) & 0x80 != 0);
        self.load_a(result);
    }

    #[inline(always)]
    fn compare(&mut self, register: u8, value: u8) {
        self.set(C, register >= value);
        self.set_nz(register.wrapping_sub(value));
    }

    #[inline(always)]
    fn bit(&mut self, value: u8) {
        self.status = self.status & !(N | V | Z) | value & (N | V) | if self.a & value == 0 { Z } else { 0 };
    }

    #[inline(always)]
    fn asl(&mut self, value: u8) -> u8 {
        self.set(C, value & 0x80 != 0);
        let result = value << 1;
        self.set_nz(result);
        result
    }

    #[inline(always)]
    fn lsr(&mut self, value: u8) -> u8 {
        self.set(C, value & 1 != 0);
        let result = value >> 1;
        self.set_nz(result);
        result
    }

    #[inline(always)]
    fn rol(&mut self, value: u8) -> u8 {
        let result = value << 1 | self.status & C;
        self.set(C, value & 0x80 != 0);
        self.set_nz(result);
        result
    }

    #[inline(always)]
    fn ror(&mut self, value: u8) -> u8 {
        let result = value >> 1 | (self.status & C) << 7;
        self.set(C, value & 1 != 0);
        self.set_nz(result);
        result
    }

    #[inline(always)]
    fn inc(&mut self, value: u8) -> u8 { let result = value.wrapping_add(1); self.set_nz(result); result }

    #[inline(always)]
    fn dec(&mut self, value: u8) -> u8 { let result = value.wrapping_sub(1); self.set_nz(result); result }
}

impl Emulator {
    /// 讀指令。幾乎都在卡帶的程式裡，這一條路直接展開，其他的才走一般的讀法。
    #[inline(always)]
    fn fetch(&mut self) -> u8 {
        let pc = self.cpu.pc;
        self.cpu.pc = pc.wrapping_add(1);
        if pc < 0x8000 || self.cycle >= self.halt_at { return self.rd(pc); }
        let value = self.cartridge.program(pc);
        self.bus.open = value;
        self.cycle += 1;
        value
    }

    // ---- 位址 ----

    #[inline(always)]
    fn zp(&mut self) -> u16 { self.fetch() as u16 }

    #[inline(always)]
    fn zp_index(&mut self, index: u8) -> u16 {
        let base = self.fetch();
        self.rd(base as u16);
        base.wrapping_add(index) as u16
    }

    #[inline(always)]
    fn abs(&mut self) -> u16 {
        let lo = self.fetch() as u16;
        lo | (self.fetch() as u16) << 8
    }

    /// 加上索引；跨頁（或 `always`）時，處理器會先讀一次還沒進位的位址。
    #[inline(always)]
    fn indexed(&mut self, base: u16, index: u8, always: bool) -> u16 {
        let address = base.wrapping_add(index as u16);
        if always || (address ^ base) & 0xFF00 != 0 { self.rd(base & 0xFF00 | address & 0xFF); }
        address
    }

    #[inline(always)]
    fn abs_x(&mut self) -> u16 { let base = self.abs(); let x = self.cpu.x; self.indexed(base, x, false) }
    #[inline(always)]
    fn abs_y(&mut self) -> u16 { let base = self.abs(); let y = self.cpu.y; self.indexed(base, y, false) }
    #[inline(always)]
    fn abs_x_write(&mut self) -> u16 { let base = self.abs(); let x = self.cpu.x; self.indexed(base, x, true) }
    #[inline(always)]
    fn abs_y_write(&mut self) -> u16 { let base = self.abs(); let y = self.cpu.y; self.indexed(base, y, true) }

    #[inline(always)]
    fn pointer(&mut self, zero_page: u8) -> u16 {
        let lo = self.rd(zero_page as u16) as u16;
        lo | (self.rd(zero_page.wrapping_add(1) as u16) as u16) << 8
    }

    #[inline(always)]
    fn ind_x(&mut self) -> u16 {
        let base = self.fetch();
        self.rd(base as u16);
        self.pointer(base.wrapping_add(self.cpu.x))
    }

    #[inline(always)]
    fn ind_y(&mut self) -> u16 {
        let zero_page = self.fetch();
        let base = self.pointer(zero_page);
        let y = self.cpu.y;
        self.indexed(base, y, false)
    }

    #[inline(always)]
    fn ind_y_write(&mut self) -> u16 {
        let zero_page = self.fetch();
        let base = self.pointer(zero_page);
        let y = self.cpu.y;
        self.indexed(base, y, true)
    }

    // ---- 動作 ----

    /// 讀、原封不動寫回去、再寫新的值。
    #[inline(always)]
    fn modify(&mut self, address: u16, change: impl FnOnce(&mut Cpu, u8) -> u8) -> u8 {
        let value = self.rd(address);
        self.wr(address, value);
        let result = change(&mut self.cpu, value);
        self.wr(address, result);
        result
    }

    #[inline(always)]
    fn push(&mut self, value: u8) {
        self.wr(0x0100 | self.cpu.sp as u16, value);
        self.cpu.sp = self.cpu.sp.wrapping_sub(1);
    }

    #[inline(always)]
    fn pull(&mut self) -> u8 {
        self.cpu.sp = self.cpu.sp.wrapping_add(1);
        self.rd(0x0100 | self.cpu.sp as u16)
    }

    #[inline(always)]
    fn idle(&mut self) { self.rd(self.cpu.pc); }

    #[inline(always)]
    fn branch(&mut self, taken: bool) {
        let offset = self.fetch() as i8;
        if !taken { return; }
        // 中斷在讀位移之前就看過了，之後被 DMA 拖長也不會再看
        self.branch_poll = self.cycle - 2;
        self.idle();
        let from = self.cpu.pc;
        let to = from.wrapping_add(offset as u16);
        if (from ^ to) & 0xFF00 != 0 {
            self.rd(from & 0xFF00 | to & 0xFF);
            self.long_branch_at = self.cycle;
        } else {
            // 沒有跨頁的跳躍，最後一個週期之前不看中斷
            self.short_branch_at = self.cycle;
        }
        self.cpu.pc = to;
    }

    /// 存進一個位址，值要先和「位址高位 + 1」做 AND；跨頁時連位址都會被改掉。
    fn store_high(&mut self, base: u16, index: u8, value: u8) {
        let address = base.wrapping_add(index as u16);
        self.rd(base & 0xFF00 | address & 0xFF);
        // 前一個週期剛好被 DMA 打斷時，沒有 AND 這一步
        let stored = if self.dma_end == self.cycle - 1 { value } else { value & ((base >> 8) as u8).wrapping_add(1) };
        let address = if (address ^ base) & 0xFF00 != 0 {
            (address & 0xFF) | (value as u16 & (base >> 8).wrapping_add(1)) << 8
        } else {
            address
        };
        self.wr(address, stored);
    }

    /// 中斷禁止旗標在這條指令結束後才改，結束時看的還是舊的。
    fn change_i(&mut self, status: u8) {
        self.old_i = self.cpu.status & I;
        self.old_i_at = self.cycle;
        self.cpu.status = status;
        self.unmask();
    }

    /// 進入中斷：NMI、IRQ 和 BRK 共用同一套動作，去哪裡是走到一半才決定的。
    pub(super) fn enter_interrupt(&mut self, brk: bool) {
        if !brk {
            self.idle();
            self.idle();
        }
        self.push((self.cpu.pc >> 8) as u8);
        self.push(self.cpu.pc as u8);
        self.update_events();
        let nmi = self.nmi_at < self.cycle;
        self.push(self.cpu.status & !B | U | if brk { B } else { 0 });
        self.cpu.status |= I;
        let vector = if nmi { 0xFFFA } else { 0xFFFE };
        if nmi { self.nmi_at = u64::MAX; }
        let lo = self.rd(vector) as u16;
        self.cpu.pc = lo | (self.rd(vector + 1) as u16) << 8;
        // 剛進來的第一條指令一定會執行，做完才再看有沒有別的中斷
        self.no_poll_at = self.cycle;
        self.check_at = 0;
    }

    /// 執行一條指令。
    #[inline(always)]
    pub(super) fn step(&mut self) {
        let opcode = self.fetch();
        self.execute(opcode);
    }

    pub(super) fn execute(&mut self, opcode: u8) {
        macro_rules! read {
            ($mode:ident, |$cpu:ident, $value:ident| $body:expr) => {{
                let address = self.$mode();
                let $value = self.rd(address);
                let $cpu = &mut self.cpu;
                $body
            }};
            ($mode:ident($index:expr), |$cpu:ident, $value:ident| $body:expr) => {{
                let index = $index;
                let address = self.$mode(index);
                let $value = self.rd(address);
                let $cpu = &mut self.cpu;
                $body
            }};
        }
        macro_rules! immediate {
            (|$cpu:ident, $value:ident| $body:expr) => {{
                let $value = self.fetch();
                let $cpu = &mut self.cpu;
                $body
            }};
        }
        // 八種寫法共用同一個運算
        macro_rules! alu {
            (|$cpu:ident, $value:ident| $body:expr) => {
                match opcode & 0x1C {
                    0x00 => read!(ind_x, |$cpu, $value| $body),
                    0x04 => read!(zp, |$cpu, $value| $body),
                    0x08 => immediate!(|$cpu, $value| $body),
                    0x0C => read!(abs, |$cpu, $value| $body),
                    0x10 => read!(ind_y, |$cpu, $value| $body),
                    0x14 => read!(zp_index(self.cpu.x), |$cpu, $value| $body),
                    0x18 => read!(abs_y, |$cpu, $value| $body),
                    _ => read!(abs_x, |$cpu, $value| $body),
                }
            };
        }
        macro_rules! shift {
            ($operation:ident) => {
                match opcode & 0x1C {
                    0x04 => { let address = self.zp(); self.modify(address, Cpu::$operation); }
                    0x08 => { self.idle(); let a = self.cpu.a; self.cpu.a = self.cpu.$operation(a); }
                    0x0C => { let address = self.abs(); self.modify(address, Cpu::$operation); }
                    0x14 => { let x = self.cpu.x; let address = self.zp_index(x); self.modify(address, Cpu::$operation); }
                    _ => { let address = self.abs_x_write(); self.modify(address, Cpu::$operation); }
                }
            };
        }
        // 沒有公開的指令：先改記憶體，再拿結果和 A 運算
        macro_rules! combined {
            ($operation:ident, |$cpu:ident, $value:ident| $body:expr) => {{
                let address = match opcode & 0x1C {
                    0x00 => self.ind_x(),
                    0x04 => self.zp(),
                    0x0C => self.abs(),
                    0x10 => self.ind_y_write(),
                    0x14 => { let x = self.cpu.x; self.zp_index(x) }
                    0x18 => self.abs_y_write(),
                    _ => self.abs_x_write(),
                };
                let $value = self.modify(address, Cpu::$operation);
                let $cpu = &mut self.cpu;
                $body
            }};
        }
        macro_rules! implied {
            (|$cpu:ident| $body:expr) => {{
                self.idle();
                let $cpu = &mut self.cpu;
                $body
            }};
        }

        match opcode {
            // ---- 載入和儲存 ----
            0xA9 | 0xA5 | 0xB5 | 0xAD | 0xBD | 0xB9 | 0xA1 | 0xB1 => alu!(|cpu, value| cpu.load_a(value)),
            0xA2 => immediate!(|cpu, value| { cpu.x = value; cpu.set_nz(value) }),
            0xA6 => read!(zp, |cpu, value| { cpu.x = value; cpu.set_nz(value) }),
            0xB6 => read!(zp_index(self.cpu.y), |cpu, value| { cpu.x = value; cpu.set_nz(value) }),
            0xAE => read!(abs, |cpu, value| { cpu.x = value; cpu.set_nz(value) }),
            0xBE => read!(abs_y, |cpu, value| { cpu.x = value; cpu.set_nz(value) }),
            0xA0 => immediate!(|cpu, value| { cpu.y = value; cpu.set_nz(value) }),
            0xA4 => read!(zp, |cpu, value| { cpu.y = value; cpu.set_nz(value) }),
            0xB4 => read!(zp_index(self.cpu.x), |cpu, value| { cpu.y = value; cpu.set_nz(value) }),
            0xAC => read!(abs, |cpu, value| { cpu.y = value; cpu.set_nz(value) }),
            0xBC => read!(abs_x, |cpu, value| { cpu.y = value; cpu.set_nz(value) }),
            0x85 => { let address = self.zp(); self.wr(address, self.cpu.a) }
            0x95 => { let x = self.cpu.x; let address = self.zp_index(x); self.wr(address, self.cpu.a) }
            0x8D => { let address = self.abs(); self.wr(address, self.cpu.a) }
            0x9D => { let address = self.abs_x_write(); self.wr(address, self.cpu.a) }
            0x99 => { let address = self.abs_y_write(); self.wr(address, self.cpu.a) }
            0x81 => { let address = self.ind_x(); self.wr(address, self.cpu.a) }
            0x91 => { let address = self.ind_y_write(); self.wr(address, self.cpu.a) }
            0x86 => { let address = self.zp(); self.wr(address, self.cpu.x) }
            0x96 => { let y = self.cpu.y; let address = self.zp_index(y); self.wr(address, self.cpu.x) }
            0x8E => { let address = self.abs(); self.wr(address, self.cpu.x) }
            0x84 => { let address = self.zp(); self.wr(address, self.cpu.y) }
            0x94 => { let x = self.cpu.x; let address = self.zp_index(x); self.wr(address, self.cpu.y) }
            0x8C => { let address = self.abs(); self.wr(address, self.cpu.y) }

            // ---- 跳躍 ----
            0x10 => self.branch(self.cpu.status & N == 0),
            0x30 => self.branch(self.cpu.status & N != 0),
            0x50 => self.branch(self.cpu.status & V == 0),
            0x70 => self.branch(self.cpu.status & V != 0),
            0x90 => self.branch(self.cpu.status & C == 0),
            0xB0 => self.branch(self.cpu.status & C != 0),
            0xD0 => self.branch(self.cpu.status & Z == 0),
            0xF0 => self.branch(self.cpu.status & Z != 0),
            0x4C => self.cpu.pc = self.abs(),
            0x6C => {
                let pointer = self.abs();
                let lo = self.rd(pointer) as u16;
                // 位址在頁尾時不會進到下一頁
                self.cpu.pc = lo | (self.rd(pointer & 0xFF00 | pointer.wrapping_add(1) & 0xFF) as u16) << 8;
            }
            0x20 => {
                let lo = self.fetch() as u16;
                self.rd(0x0100 | self.cpu.sp as u16);
                self.push((self.cpu.pc >> 8) as u8);
                self.push(self.cpu.pc as u8);
                self.cpu.pc = lo | (self.rd(self.cpu.pc) as u16) << 8;
            }
            0x60 => {
                self.idle();
                self.rd(0x0100 | self.cpu.sp as u16);
                let lo = self.pull() as u16;
                self.cpu.pc = lo | (self.pull() as u16) << 8;
                self.fetch();
            }
            0x40 => {
                self.idle();
                self.rd(0x0100 | self.cpu.sp as u16);
                self.cpu.status = self.pull() & !B | U;
                let lo = self.pull() as u16;
                self.cpu.pc = lo | (self.pull() as u16) << 8;
                self.unmask();
            }
            0x00 => {
                self.fetch();
                self.enter_interrupt(true);
            }

            // ---- 堆疊和旗標 ----
            0x48 => { self.idle(); self.push(self.cpu.a) }
            0x08 => { self.idle(); self.push(self.cpu.status | B | U) }
            0x68 => {
                self.idle();
                self.rd(0x0100 | self.cpu.sp as u16);
                let value = self.pull();
                self.cpu.load_a(value);
            }
            0x28 => {
                self.idle();
                self.rd(0x0100 | self.cpu.sp as u16);
                let status = self.pull() & !B | U;
                self.change_i(status);
            }
            0x18 => implied!(|cpu| cpu.status &= !C),
            0x38 => implied!(|cpu| cpu.status |= C),
            0x58 => { self.idle(); self.change_i(self.cpu.status & !I) }
            0x78 => { self.idle(); self.change_i(self.cpu.status | I) }
            0xB8 => implied!(|cpu| cpu.status &= !V),
            0xD8 => implied!(|cpu| cpu.status &= !D),
            0xF8 => implied!(|cpu| cpu.status |= D),

            // ---- 暫存器之間 ----
            0xAA => implied!(|cpu| { cpu.x = cpu.a; cpu.set_nz(cpu.a) }),
            0xA8 => implied!(|cpu| { cpu.y = cpu.a; cpu.set_nz(cpu.a) }),
            0x8A => implied!(|cpu| cpu.load_a(cpu.x)),
            0x98 => implied!(|cpu| cpu.load_a(cpu.y)),
            0xBA => implied!(|cpu| { cpu.x = cpu.sp; cpu.set_nz(cpu.x) }),
            0x9A => implied!(|cpu| cpu.sp = cpu.x),
            0xE8 => implied!(|cpu| cpu.x = cpu.inc(cpu.x)),
            0xC8 => implied!(|cpu| cpu.y = cpu.inc(cpu.y)),
            0xCA => implied!(|cpu| cpu.x = cpu.dec(cpu.x)),
            0x88 => implied!(|cpu| cpu.y = cpu.dec(cpu.y)),

            // ---- 運算 ----
            0x09 | 0x05 | 0x15 | 0x0D | 0x1D | 0x19 | 0x01 | 0x11 => alu!(|cpu, value| cpu.load_a(cpu.a | value)),
            0x29 | 0x25 | 0x35 | 0x2D | 0x3D | 0x39 | 0x21 | 0x31 => alu!(|cpu, value| cpu.load_a(cpu.a & value)),
            0x49 | 0x45 | 0x55 | 0x4D | 0x5D | 0x59 | 0x41 | 0x51 => alu!(|cpu, value| cpu.load_a(cpu.a ^ value)),
            0x69 | 0x65 | 0x75 | 0x6D | 0x7D | 0x79 | 0x61 | 0x71 => alu!(|cpu, value| cpu.adc(value)),
            0xE9 | 0xE5 | 0xF5 | 0xED | 0xFD | 0xF9 | 0xE1 | 0xF1 => alu!(|cpu, value| cpu.adc(!value)),
            0xC9 | 0xC5 | 0xD5 | 0xCD | 0xDD | 0xD9 | 0xC1 | 0xD1 => alu!(|cpu, value| cpu.compare(cpu.a, value)),
            0xE0 => immediate!(|cpu, value| cpu.compare(cpu.x, value)),
            0xE4 => read!(zp, |cpu, value| cpu.compare(cpu.x, value)),
            0xEC => read!(abs, |cpu, value| cpu.compare(cpu.x, value)),
            0xC0 => immediate!(|cpu, value| cpu.compare(cpu.y, value)),
            0xC4 => read!(zp, |cpu, value| cpu.compare(cpu.y, value)),
            0xCC => read!(abs, |cpu, value| cpu.compare(cpu.y, value)),
            0x24 => read!(zp, |cpu, value| cpu.bit(value)),
            0x2C => read!(abs, |cpu, value| cpu.bit(value)),
            0x0A | 0x06 | 0x16 | 0x0E | 0x1E => shift!(asl),
            0x4A | 0x46 | 0x56 | 0x4E | 0x5E => shift!(lsr),
            0x2A | 0x26 | 0x36 | 0x2E | 0x3E => shift!(rol),
            0x6A | 0x66 | 0x76 | 0x6E | 0x7E => shift!(ror),
            0xE6 => { let address = self.zp(); self.modify(address, Cpu::inc); }
            0xF6 => { let x = self.cpu.x; let address = self.zp_index(x); self.modify(address, Cpu::inc); }
            0xEE => { let address = self.abs(); self.modify(address, Cpu::inc); }
            0xFE => { let address = self.abs_x_write(); self.modify(address, Cpu::inc); }
            0xC6 => { let address = self.zp(); self.modify(address, Cpu::dec); }
            0xD6 => { let x = self.cpu.x; let address = self.zp_index(x); self.modify(address, Cpu::dec); }
            0xCE => { let address = self.abs(); self.modify(address, Cpu::dec); }
            0xDE => { let address = self.abs_x_write(); self.modify(address, Cpu::dec); }

            // ---- 沒有公開的指令 ----
            0x07 | 0x17 | 0x0F | 0x1F | 0x1B | 0x03 | 0x13 => combined!(asl, |cpu, value| cpu.load_a(cpu.a | value)),
            0x27 | 0x37 | 0x2F | 0x3F | 0x3B | 0x23 | 0x33 => combined!(rol, |cpu, value| cpu.load_a(cpu.a & value)),
            0x47 | 0x57 | 0x4F | 0x5F | 0x5B | 0x43 | 0x53 => combined!(lsr, |cpu, value| cpu.load_a(cpu.a ^ value)),
            0x67 | 0x77 | 0x6F | 0x7F | 0x7B | 0x63 | 0x73 => combined!(ror, |cpu, value| cpu.adc(value)),
            0xC7 | 0xD7 | 0xCF | 0xDF | 0xDB | 0xC3 | 0xD3 => combined!(dec, |cpu, value| cpu.compare(cpu.a, value)),
            0xE7 | 0xF7 | 0xEF | 0xFF | 0xFB | 0xE3 | 0xF3 => combined!(inc, |cpu, value| cpu.adc(!value)),
            0xEB => immediate!(|cpu, value| cpu.adc(!value)),
            0xA7 => read!(zp, |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xB7 => read!(zp_index(self.cpu.y), |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xAF => read!(abs, |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xBF => read!(abs_y, |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xA3 => read!(ind_x, |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xB3 => read!(ind_y, |cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0xAB => immediate!(|cpu, value| { cpu.x = value; cpu.load_a(value) }),
            0x87 => { let address = self.zp(); self.wr(address, self.cpu.a & self.cpu.x) }
            0x97 => { let y = self.cpu.y; let address = self.zp_index(y); self.wr(address, self.cpu.a & self.cpu.x) }
            0x8F => { let address = self.abs(); self.wr(address, self.cpu.a & self.cpu.x) }
            0x83 => { let address = self.ind_x(); self.wr(address, self.cpu.a & self.cpu.x) }
            0x0B | 0x2B => immediate!(|cpu, value| { cpu.load_a(cpu.a & value); cpu.set(C, cpu.a & 0x80 != 0) }),
            0x4B => immediate!(|cpu, value| cpu.a = cpu.lsr(cpu.a & value)),
            0x6B => immediate!(|cpu, value| {
                cpu.a = (cpu.a & value) >> 1 | (cpu.status & C) << 7;
                cpu.set_nz(cpu.a);
                cpu.set(C, cpu.a & 0x40 != 0);
                cpu.set(V, (cpu.a >> 6 ^ cpu.a >> 5) & 1 != 0);
            }),
            0xCB => immediate!(|cpu, value| {
                let both = cpu.a & cpu.x;
                cpu.set(C, both >= value);
                cpu.x = both.wrapping_sub(value);
                cpu.set_nz(cpu.x);
            }),
            0x8B => immediate!(|cpu, value| cpu.load_a((cpu.a | 0xEE) & cpu.x & value)),
            0xBB => read!(abs_y, |cpu, value| { cpu.sp &= value; cpu.x = cpu.sp; cpu.load_a(cpu.sp) }),
            0x9C => { let base = self.abs(); self.store_high(base, self.cpu.x, self.cpu.y) }
            0x9E => { let base = self.abs(); self.store_high(base, self.cpu.y, self.cpu.x) }
            0x9F => { let base = self.abs(); self.store_high(base, self.cpu.y, self.cpu.a & self.cpu.x) }
            0x93 => {
                let zero_page = self.fetch();
                let base = self.pointer(zero_page);
                self.store_high(base, self.cpu.y, self.cpu.a & self.cpu.x);
            }
            0x9B => {
                let base = self.abs();
                self.cpu.sp = self.cpu.a & self.cpu.x;
                self.store_high(base, self.cpu.y, self.cpu.sp);
            }
            0xEA | 0x1A | 0x3A | 0x5A | 0x7A | 0xDA | 0xFA => self.idle(),
            0x80 | 0x82 | 0x89 | 0xC2 | 0xE2 => { self.fetch(); }
            0x04 | 0x44 | 0x64 => { let address = self.zp(); self.rd(address); }
            0x14 | 0x34 | 0x54 | 0x74 | 0xD4 | 0xF4 => { let x = self.cpu.x; let address = self.zp_index(x); self.rd(address); }
            0x0C => { let address = self.abs(); self.rd(address); }
            0x1C | 0x3C | 0x5C | 0x7C | 0xDC | 0xFC => { let address = self.abs_x(); self.rd(address); }
            // 當機：處理器停在這裡，只有重置有用
            0x02 | 0x12 | 0x22 | 0x32 | 0x42 | 0x52 | 0x62 | 0x72 | 0x92 | 0xB2 | 0xD2 | 0xF2 => {
                self.idle();
                self.cpu.pc = self.cpu.pc.wrapping_sub(1);
                self.no_poll_at = self.cycle;
                self.check_at = 0;
            }
        }
    }
}
