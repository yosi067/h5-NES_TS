// ============================================================
// CX4：洛克人 X2、X3 卡帶裡的輔助晶片（日立 HG51B169）
// ============================================================
// 它是一顆 24 位元的小處理器，程式放在遊戲卡帶裡。遊戲把資料擺好、寫 $7F4F 就叫它跑一段：
// 排精靈、旋轉縮放、立體線框、波浪、爆碎、算角度和長度。
// 這裡直接執行卡帶裡的那些程式，算出來的結果和真的晶片一樣，不用一個功能一個功能模仿。
// 真的晶片要花一點時間，遊戲會等它；這裡馬上跑完，和 Snes9x 一樣。
//
//   $6000–$6BFF  3 KB 記憶體
//   $7F40–$7F47  從卡帶搬資料進來
//   $7F49–$7F4F  程式在卡帶的哪裡、從哪裡開始跑
//   $7F5E        位元 6：忙碌中
//   $7F80–$7FAF  十六個 24 位元的暫存器 R0–R15
//
// 指令和暫存器的編號：https://problemkaputt.de/fullsnes.htm 的 CX4 一節。
// ============================================================

use std::f64::consts::FRAC_PI_2;

const DMA_SOURCE: usize = 0x1F40;
const DMA_LENGTH: usize = 0x1F43;
const DMA_TARGET: usize = 0x1F45;
const DMA_START: usize = 0x1F47;
const PROGRAM_BASE: usize = 0x1F49;
const PROGRAM_PAGE: usize = 0x1F4D;
const PROGRAM_START: usize = 0x1F4F;
const STATUS: usize = 0x1F5E;
const R0: usize = 0x1F80;

const BITS_24: u32 = 0xFF_FFFF;
/// 遊戲最久的一段是立體線框，十幾萬個指令；跑這麼多還沒停就是壞了，不要讓整個網頁卡住。
const MOST_INSTRUCTIONS: u32 = 4_000_000;

/// 暫存器編號 $50–$5F 是常數
const CONSTANTS: [u32; 16] = [
    0x000000, 0xFFFFFF, 0x00FF00, 0xFF0000, 0x00FFFF, 0xFFFF00, 0x800000, 0x7FFFFF,
    0x008000, 0x007FFF, 0xFF7FFF, 0xFFFF7F, 0x010000, 0xFEFFFF, 0x000100, 0x00FEFF,
];

pub struct Cx4 {
    pub present: bool,
    /// 遊戲看得到的 $6000–$7FFF，R0–R15 也放在這裡面
    pub ram: [u8; 0x2000],
    /// 晶片裡固定的數學表：倒數、平方根、正弦、反正弦、正切、餘弦
    table: Vec<u32>,
}

/// 跑一段程式時的狀態，每次都從頭開始
#[derive(Default)]
struct Run {
    a: u32,
    /// 乘法結果，48 位元
    product: u64,
    /// 從卡帶讀到的位元組，和它的位址
    bus_data: u32,
    bus_addr: u32,
    /// 從數學表、從 3 KB 記憶體讀到的值
    table_data: u32,
    ram_data: u32,
    ram_addr: u32,
    /// 跳到別頁時用的頁碼
    next_page: u32,
    page: u32,
    pc: u32,
    stack: [(u32, u32); 8],
    negative: bool,
    zero: bool,
    carry: bool,
    overflow: bool,
}

impl Cx4 {
    pub fn new() -> Self {
        Cx4 { present: false, ram: [0; 0x2000], table: math_table() }
    }

    pub fn reset(&mut self) {
        self.ram = [0; 0x2000];
    }

    pub fn read(&self, offset: u16) -> u8 {
        let at = offset as usize & 0x1FFF;
        if at == STATUS { 0 } else { self.ram[at] }
    }

    pub fn write(&mut self, offset: u16, value: u8, rom: &[u8]) {
        let at = offset as usize & 0x1FFF;
        self.ram[at] = value;
        match at {
            DMA_START => self.copy_from_cartridge(rom),
            PROGRAM_START => self.run(rom),
            _ => {}
        }
    }

    fn word(&self, at: usize) -> u32 {
        self.ram[at] as u32 | (self.ram[at + 1] as u32) << 8
    }

    fn long(&self, at: usize) -> u32 {
        self.word(at) | (self.ram[at + 2] as u32) << 16
    }

    fn set_long(&mut self, at: usize, value: u32) {
        self.ram[at..at + 3].copy_from_slice(&value.to_le_bytes()[..3]);
    }

    fn copy_from_cartridge(&mut self, rom: &[u8]) {
        let (source, target) = (self.long(DMA_SOURCE), self.word(DMA_TARGET));
        for i in 0..self.word(DMA_LENGTH) {
            self.ram[(target + i) as usize & 0x1FFF] = cartridge(rom, source + i);
        }
    }

    // === 執行 ===

    fn run(&mut self, rom: &[u8]) {
        let base = self.long(PROGRAM_BASE);
        let mut run = Run { page: self.word(PROGRAM_PAGE) & 0x7FFF, pc: self.ram[PROGRAM_START] as u32, ..Default::default() };
        for _ in 0..MOST_INSTRUCTIONS {
            let at = base + run.page * 512 + run.pc * 2;
            let op = cartridge(rom, at) as u32 | (cartridge(rom, at + 1) as u32) << 8;
            run.next();
            if op >> 10 == 0x3F {
                return;
            }
            self.execute(&mut run, op, rom);
        }
    }

    /// 指令 16 位元：最高 6 位元是哪一種，接著 2 位元是變化，最低 8 位元是暫存器編號或一個小數字
    fn execute(&mut self, run: &mut Run, op: u32, rom: &[u8]) {
        let kind = op >> 10;
        let variant = op >> 8 & 3;
        let small = op & 0xFF;
        // 成對的指令，單數的那個用小數字，雙數的用暫存器
        let operand = |chip: &Self, run: &mut Run| if kind & 1 != 0 { small } else { chip.register(run, small, rom) };
        let shifted_a = run.a << [0, 1, 8, 16][variant as usize] & BITS_24;
        match kind {
            // 跳、呼叫：不管怎樣、相等、有進位、負的、溢位
            0x02..=0x06 | 0x0A..=0x0E => {
                if [true, run.zero, run.carry, run.negative, run.overflow][(kind as usize & 7) - 2] {
                    if kind >= 0x0A {
                        run.stack.rotate_right(1);
                        run.stack[0] = (run.page, run.pc);
                    }
                    if op & 0x200 != 0 {
                        run.page = run.next_page;
                    }
                    run.pc = small;
                }
            }
            0x0F => {
                (run.page, run.pc) = run.stack[0];
                run.stack.rotate_left(1);
            }
            // 條件成立就跳過下一個指令
            0x09 => if [run.overflow, run.carry, run.zero, run.negative][variant as usize] == (op & 1 != 0) { run.next() },
            0x10 => run.bus_addr = run.bus_addr + 1 & BITS_24,

            0x12 | 0x13 => { let b = operand(self, run); run.subtract(b, shifted_a); }
            0x14 | 0x15 => { let b = operand(self, run); run.subtract(shifted_a, b); }
            0x16 => run.a = run.flags(match variant { 1 => run.a as i8 as u32, 2 => run.a as i16 as u32, _ => run.a }),

            0x18 | 0x19 => {
                let value = operand(self, run);
                match variant {
                    0 => run.a = value,
                    1 => run.bus_data = value,
                    2 => run.bus_addr = value,
                    _ => run.next_page = value & 0x7FFF,
                }
            }
            0x1A | 0x1B if variant < 3 => {
                let at = if kind == 0x1A { run.a } else { run.ram_addr + small };
                run.ram_data = run.ram_data & !(0xFF << (variant * 8)) | (self.ram[ram_index(at)] as u32) << (variant * 8);
            }
            0x3A | 0x3B if variant < 3 => {
                let at = if kind == 0x3A { run.a } else { run.ram_addr + small };
                self.ram[ram_index(at)] = (run.ram_data >> (variant * 8)) as u8;
            }
            0x1C => run.table_data = self.table[run.a as usize & 0x3FF],
            0x1D => run.table_data = self.table[op as usize & 0x3FF],
            0x1E | 0x1F => {
                let value = operand(self, run);
                run.next_page = if variant & 1 == 0 { run.next_page & 0x7F00 | value & 0xFF } else { run.next_page & 0xFF | (value & 0x7F) << 8 };
            }

            0x20 | 0x21 => {
                let sum = shifted_a + operand(self, run);
                let b = sum.wrapping_sub(shifted_a);
                run.carry = sum > BITS_24;
                run.overflow = !(shifted_a ^ b) & (shifted_a ^ sum) & 0x80_0000 != 0;
                run.a = run.flags(sum);
            }
            0x22 | 0x23 => { let b = operand(self, run); run.a = run.subtract(b, shifted_a); }
            0x24 | 0x25 => { let b = operand(self, run); run.a = run.subtract(shifted_a, b); }
            0x26 | 0x27 => {
                let b = operand(self, run);
                run.product = (signed(run.a) as i64 * signed(b) as i64) as u64 & 0xFFFF_FFFF_FFFF;
            }
            0x28 | 0x29 => { let b = operand(self, run); run.a = run.flags(!shifted_a ^ b); }
            0x2A | 0x2B => { let b = operand(self, run); run.a = run.flags(shifted_a ^ b); }
            0x2C | 0x2D => { let b = operand(self, run); run.a = run.flags(shifted_a & b); }
            0x2E | 0x2F => { let b = operand(self, run); run.a = run.flags(shifted_a | b); }
            0x30..=0x37 => {
                // 移超過 24 位元等於沒有移
                let by = match operand(self, run) & 31 { by @ 0..=24 => by, _ => 0 };
                run.a = run.flags(match kind >> 1 & 3 {
                    0 => run.a >> by,
                    1 => (signed(run.a) >> by) as u32,
                    2 => run.a >> by | run.a << (24 - by),
                    _ => run.a << by,
                });
            }

            0x38 => { let value = if variant & 1 == 0 { run.a } else { run.bus_data }; self.set_register(run, small, value); }
            0x3C => {
                let value = self.register(run, small, rom);
                self.set_register(run, small, run.a);
                run.a = value;
            }
            0x3E => (run.a, run.next_page, run.ram_data, run.ram_addr) = (0, 0, 0, 0),
            _ => {}
        }
    }

    fn register(&self, run: &mut Run, number: u32, rom: &[u8]) -> u32 {
        match number & 0x7F {
            0x00 => run.a,
            0x01 => (run.product >> 24) as u32,
            0x02 => run.product as u32 & BITS_24,
            0x03 => run.bus_data,
            0x08 => run.table_data,
            0x0C => run.ram_data,
            0x13 => run.bus_addr,
            0x1C => run.ram_addr,
            0x20 => run.pc,
            0x28 => run.next_page,
            // 從卡帶讀一個位元組
            0x2E | 0x2F => {
                run.bus_data = cartridge(rom, run.bus_addr) as u32;
                run.bus_data
            }
            n @ 0x50..=0x5F => CONSTANTS[n as usize - 0x50],
            n @ 0x60..=0x7F => self.long(R0 + (n as usize & 15) * 3),
            _ => 0,
        }
    }

    fn set_register(&mut self, run: &mut Run, number: u32, value: u32) {
        match number & 0x7F {
            0x00 => run.a = value,
            0x01 => run.product = run.product & 0xFF_FFFF | (value as u64) << 24,
            0x02 => run.product = run.product & !0xFF_FFFF | value as u64,
            0x03 => run.bus_data = value,
            0x08 => run.table_data = value,
            0x0C => run.ram_data = value,
            0x13 => run.bus_addr = value,
            0x1C => run.ram_addr = value,
            0x20 => run.pc = value & 0xFF,
            0x28 => run.next_page = value & 0x7FFF,
            n @ 0x60..=0x7F => self.set_long(R0 + (n as usize & 15) * 3, value),
            _ => {}
        }
    }
}

impl Run {
    /// 下一個指令；一頁 256 個，跑完接到下一頁
    fn next(&mut self) {
        self.pc += 1;
        if self.pc == 256 {
            (self.page, self.pc) = (self.next_page, 0);
        }
    }

    fn flags(&mut self, value: u32) -> u32 {
        self.zero = value & BITS_24 == 0;
        self.negative = value & 0x80_0000 != 0;
        value & BITS_24
    }

    /// 不夠減的時候進位是 0
    fn subtract(&mut self, a: u32, b: u32) -> u32 {
        let result = a.wrapping_sub(b);
        self.carry = a >= b;
        self.overflow = (a ^ b) & (a ^ result) & 0x80_0000 != 0;
        self.flags(result)
    }
}

fn signed(value: u32) -> i32 {
    (value << 8) as i32 >> 8
}

/// 3 KB，再往上重複最後 1 KB
fn ram_index(at: u32) -> usize {
    let at = at as usize & 0xFFF;
    if at < 0xC00 { at } else { at - 0x400 }
}

/// 卡帶每個區只有上半是 ROM，接起來是連續的
fn cartridge(rom: &[u8], address: u32) -> u8 {
    let at = (address >> 16 & 0x7F) << 15 | address & 0x7FFF;
    if rom.is_empty() { 0 } else { rom[at as usize % rom.len()] }
}

/// 用公式算出來的 1024 個數字和真的晶片一個不差（tests 裡有核對）
fn math_table() -> Vec<u32> {
    // 角度的一格是 90° 的 128 分之 1；都是無條件捨去，加一點點避免 1.0 被算成 0.999…
    let cut = |value: f64| ((value + 1e-6) as u32).min(BITS_24);
    let angle = |i: u32| FRAC_PI_2 * i as f64 / 128.0;
    let sizes = [256, 256, 128, 128, 128, 128];
    let mut table = Vec::with_capacity(1024);
    for (which, size) in sizes.into_iter().enumerate() {
        table.extend((0..size).map(|i| cut(match which {
            0 => 8388608.0 / i as f64,
            1 => 1048576.0 * (i as f64).sqrt(),
            2 => 16777216.0 * angle(i).sin(),
            3 => 8388608.0 / FRAC_PI_2 * (i as f64 / 128.0).asin(),
            4 => 65536.0 * angle(i).tan(),
            _ => 16777216.0 * angle(i).cos(),
        })));
    }
    table
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn math_table_is_the_same_as_the_real_chip() {
        let table = math_table();
        // 真晶片內容的 SHA-256 是 ae8d4d19…7ef18；這裡用 FNV-1a 記同一份內容
        let sum = table.iter().flat_map(|v| v.to_le_bytes().into_iter().take(3)).fold(0x811C_9DC5u32, |sum, byte| (sum ^ byte as u32).wrapping_mul(0x0100_0193));
        assert_eq!((table.len(), sum), (1024, 0xF602_10A3));
    }

    // 測試用到的指令
    const JUMP: u16 = 0x02;
    const SKIP_IF: u16 = 0x09;
    const CALL: u16 = 0x0A;
    const RETURN: u16 = 0x0F;
    const COMPARE_WITH: u16 = 0x15;
    const LOAD: u16 = 0x18;
    const LOAD_NUMBER: u16 = 0x19;
    const READ_RAM: u16 = 0x1A;
    const ADD: u16 = 0x20;
    const ADD_NUMBER: u16 = 0x21;
    const MULTIPLY: u16 = 0x26;
    const STORE: u16 = 0x38;
    const STOP: u16 = 0x3F;
    // 暫存器
    const PRODUCT_HIGH: u16 = 0x01;
    const PRODUCT_LOW: u16 = 0x02;
    const RAM_DATA: u16 = 0x0C;
    const R: [u16; 4] = [0x60, 0x61, 0x62, 0x63];

    /// 把一小段程式放進卡帶，從頭開始跑
    fn run(program: &[(u16, u16)], prepare: impl Fn(&mut Cx4)) -> Cx4 {
        let rom: Vec<u8> = program.iter().flat_map(|(kind, operand)| (kind << 10 | operand).to_le_bytes()).chain([0; 512]).collect();
        let mut chip = Cx4::new();
        prepare(&mut chip);
        chip.write(PROGRAM_START as u16, 0, &rom);
        chip
    }

    #[test]
    fn multiplies_signed_numbers_and_keeps_48_bits() {
        let program = [
            (LOAD, R[0]), (MULTIPLY, R[1]), (0, 0),
            (LOAD, PRODUCT_HIGH), (STORE, R[2]), (LOAD, PRODUCT_LOW), (STORE, R[3]), (STOP, 0),
        ];
        let chip = run(&program, |chip| {
            chip.set_long(R0, 0xFF_FFFE); // -2
            chip.set_long(R0 + 3, 0x40_0001);
        });
        assert_eq!((chip.long(R0 + 6), chip.long(R0 + 9)), (0xFF_FFFF, 0x7F_FFFE));
    }

    #[test]
    fn loops_calls_and_reads_its_own_memory() {
        // 把記憶體開頭 4 個位元組加起來：R0 是總和，R1 是第幾個
        let zero_is_set = 2 << 8 | 1;
        let program = [
            (LOAD_NUMBER, 0), (STORE, R[0]), (STORE, R[1]),
            (CALL, 9), (LOAD, R[1]), (COMPARE_WITH, 4), (SKIP_IF, zero_is_set), (JUMP, 3), (STOP, 0),
            (LOAD, R[1]), (READ_RAM, 0), (LOAD, RAM_DATA), (ADD, R[0]), (STORE, R[0]),
            (LOAD, R[1]), (ADD_NUMBER, 1), (STORE, R[1]), (RETURN, 0),
        ];
        let chip = run(&program, |chip| chip.ram[..4].copy_from_slice(&[10, 20, 30, 40]));
        assert_eq!((chip.long(R0), chip.long(R0 + 3)), (100, 4));
    }

    #[test]
    fn a_program_that_never_stops_does_not_hang_the_page() {
        run(&[(JUMP, 0)], |_| {});
    }
}
