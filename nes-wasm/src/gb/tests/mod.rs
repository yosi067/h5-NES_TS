// ============================================================
// Game Boy 核心的測試
// ============================================================
// 兩種寫法：
// - 直接當成匯流排：把時間撥到某一刻再讀寫，量硬體在那一刻的樣子（Screen、at）。
// - 自己寫的小程式：量 CPU 本身。
// 預期值來自公開的硬體文件（Pan Docs、Mooneye 的說明等）；程式都是自己寫的，沒有放別人的測試 ROM。
// ============================================================

use super::emulator::{GbEmulator, Mode};

mod cartridge;
mod cpu;
mod dma;
mod picture;
mod save;
mod sound;
mod stat;
mod timer;

const IF: u16 = 0xFF0F;
const LCDC: u16 = 0xFF40;
const STAT: u16 = 0xFF41;
const SCY: u16 = 0xFF42;
const SCX: u16 = 0xFF43;
const LY: u16 = 0xFF44;
const LYC: u16 = 0xFF45;
const DMA: u16 = 0xFF46;
const BGP: u16 = 0xFF47;
const WY: u16 = 0xFF4A;
const WX: u16 = 0xFF4B;
const IE: u16 = 0xFFFF;

/// 32 KB、沒有 MBC 的卡帶；從 $0100 直接跳到 $0150
fn rom(parts: &[(usize, &[u8])]) -> Vec<u8> {
    let mut rom = vec![0; 0x8000];
    rom[0x100..0x103].copy_from_slice(&[0xC3, 0x50, 0x01]);
    for (at, bytes) in parts {
        rom[*at..][..bytes.len()].copy_from_slice(bytes);
    }
    rom
}

fn machine(parts: &[(usize, &[u8])]) -> GbEmulator {
    let mut e = GbEmulator::new();
    assert!(e.load_rom(&rom(parts)));
    e
}

/// 從 $0150 開始跑，直到走到 end 這個位址
fn run_to(e: &mut GbEmulator, end: u16) {
    e.pc = 0x150;
    for _ in 0..1_000_000 {
        if e.pc == end && e.mode == Mode::Run {
            return;
        }
        e.run::<true>();
    }
    panic!("走不到 {end:04X}，停在 {:04X}", e.pc);
}

/// 用「第幾條線、第幾 T」指定時間的機器。螢幕一關一開，之後每條線的起點就都知道了。
struct Screen {
    e: GbEmulator,
    start: u64,
}

impl Screen {
    fn new(lcdc: u8) -> Self {
        Self::from(machine(&[]), lcdc)
    }

    fn from(mut e: GbEmulator, lcdc: u8) -> Self {
        e.write(LCDC, 0);
        let start = e.now - 8;
        e.write(LCDC, lcdc);
        Screen { e, start }
    }

    /// 線的編號一直往上數，第 154 條就是下一格的第 0 條
    fn at(&mut self, line: u64, dot: u64) -> &mut GbEmulator {
        let t = self.start + line * 456 + dot;
        assert!(t >= self.e.now && t % 4 == 0, "時間只能往前，而且要對齊 M-cycle");
        self.e.now = t;
        &mut self.e
    }

    fn read(&mut self, line: u64, dot: u64, a: u16) -> u8 {
        self.at(line, dot).read(a)
    }

    fn write(&mut self, line: u64, dot: u64, a: u16, v: u8) {
        self.at(line, dot).write(a, v);
    }

    /// 這一刻之前 STAT／VBlank 有沒有發過中斷（問完就清掉）
    fn interrupts(&mut self, line: u64, dot: u64) -> u8 {
        let e = self.at(line, dot);
        e.sync(e.now);
        std::mem::take(&mut e.iflag)
    }

    /// 那條線畫出來的色階
    fn row(&mut self, line: u64) -> [u8; 160] {
        self.at(line, 452).read(LY);
        shades(&self.e, (line % 154) as usize)
    }
}

fn shades(e: &GbEmulator, line: usize) -> [u8; 160] {
    let (low, high) = e.ppu.rows[line].split_at(20);
    std::array::from_fn(|x| low[x / 8] >> (7 - x % 8) & 1 | (high[x / 8] >> (7 - x % 8) & 1) << 1)
}

/// 每次都一樣的亂數
struct Random(u32);

impl Random {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(0x41C6_4E6D).wrapping_add(0x3039);
        self.0 >> 16
    }
    fn below(&mut self, n: u32) -> u32 {
        self.next() % n
    }
    fn byte(&mut self) -> u8 {
        self.next() as u8
    }
    fn chance(&mut self, percent: u32) -> bool {
        self.below(100) < percent
    }
    fn pick<T: Copy>(&mut self, all: &[T]) -> T {
        all[self.below(all.len() as u32) as usize]
    }
}
