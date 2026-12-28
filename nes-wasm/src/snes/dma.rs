// ============================================================
// 超任的資料傳輸：DMA 和 HDMA
// ============================================================
// 八個通道都能用在兩種地方：
//   DMA：遊戲寫 $420B 就馬上整批搬完，搬的時候主處理器停著等。
//   HDMA：每條掃描線畫完時自動搬幾個位元組進暫存器，漸層、波浪、半透明的光束都靠它。
// 一個通道的 $43x5/$43x6 在 DMA 是「還剩幾個位元組」，在 HDMA 是「資料放在哪裡」，同一個暫存器。
// ============================================================

use serde::{Deserialize, Serialize};

use super::board::Board;

/// 每次傳輸要先等處理器和傳輸的時脈對齊，實際是 12～24 個主時脈；Snes9x 取 18，所有遊戲都以它測過。
const SYNC: i32 = 18;
/// 每個位元組、每個通道的開頭都是 8 個主時脈，和存取的記憶體快慢無關
const BYTE: i32 = 8;

/// 各種傳輸模式輪流寫進哪幾個暫存器（相對於 $43x1），以及 HDMA 每條線搬幾個位元組
const OFFSETS: [[u8; 4]; 8] = [[0, 0, 0, 0], [0, 1, 0, 1], [0, 0, 0, 0], [0, 0, 1, 1], [0, 1, 2, 3], [0, 1, 0, 1], [0, 0, 0, 0], [0, 0, 1, 1]];
const LENGTHS: [usize; 8] = [1, 2, 2, 4, 4, 4, 2, 4];

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct DmaChannel {
    /// $43x0：方向、間接、位址怎麼動、模式
    pub control: u8,
    /// $43x1：畫面、聲音那一側的暫存器
    pub b_addr: u8,
    /// $43x2–$43x4：記憶體那一側
    pub a_addr: u16,
    pub a_bank: u8,
    /// $43x5/$43x6：DMA 還剩幾個位元組（0 是 65536），或 HDMA 間接模式的資料位址
    pub count: u16,
    pub hdma_bank: u8,
    /// $43x8/$43x9：HDMA 的表格讀到哪裡
    pub hdma_addr: u16,
    /// $43xA：低 7 位元是還有幾條線，最高位元是「每條線都搬」
    pub hdma_line_counter: u8,
    /// $43xB：沒有作用，但寫什麼就讀到什麼
    pub spare: u8,
    /// 這條線結束時要不要搬
    pub hdma_do_transfer: bool,
}

impl DmaChannel {
    pub fn new() -> Self {
        DmaChannel {
            control: 0xFF, b_addr: 0xFF, a_addr: 0xFFFF, a_bank: 0xFF, count: 0xFFFF, hdma_bank: 0xFF,
            hdma_addr: 0xFFFF, hdma_line_counter: 0xFF, spare: 0xFF, hdma_do_transfer: false,
        }
    }

    fn indirect(&self) -> bool { self.control & 0x40 != 0 }
    /// 從暫存器搬到記憶體（平常是反過來）
    fn backwards(&self) -> bool { self.control & 0x80 != 0 }
    fn mode(&self) -> usize { self.control as usize & 7 }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct DmaController {
    pub channels: [DmaChannel; 8],
    /// $420C：遊戲開了哪些 HDMA
    pub hdma_enable: u8,
    /// 這一格畫面裡還在動的 HDMA，以及表格已經讀完的
    pub hdma_active: u8,
    pub hdma_ended: u8,
    /// DMA 正在搬
    busy: bool,
    /// DMA 搬到一半插進來的 HDMA 用了哪些通道
    interrupted: u8,
}

impl DmaController {
    pub fn new() -> Self {
        DmaController { channels: [DmaChannel::new(); 8], hdma_enable: 0, hdma_active: 0, hdma_ended: 0, busy: false, interrupted: 0 }
    }

    pub fn write_register(&mut self, addr: u16, val: u8) {
        let c = &mut self.channels[(addr >> 4 & 7) as usize];
        let low = |old: u16| old & 0xFF00 | val as u16;
        let high = |old: u16| old & 0x00FF | (val as u16) << 8;
        match addr & 15 {
            0x0 => c.control = val,
            0x1 => c.b_addr = val,
            0x2 => c.a_addr = low(c.a_addr),
            0x3 => c.a_addr = high(c.a_addr),
            0x4 => c.a_bank = val,
            0x5 => c.count = low(c.count),
            0x6 => c.count = high(c.count),
            0x7 => c.hdma_bank = val,
            0x8 => c.hdma_addr = low(c.hdma_addr),
            0x9 => c.hdma_addr = high(c.hdma_addr),
            0xA => c.hdma_line_counter = val,
            0xB | 0xF => c.spare = val,
            _ => {}
        }
    }

    pub fn read_register(&self, addr: u16, open_bus: u8) -> u8 {
        let c = &self.channels[(addr >> 4 & 7) as usize];
        match addr & 15 {
            0x0 => c.control,
            0x1 => c.b_addr,
            0x2 => c.a_addr as u8,
            0x3 => (c.a_addr >> 8) as u8,
            0x4 => c.a_bank,
            0x5 => c.count as u8,
            0x6 => (c.count >> 8) as u8,
            0x7 => c.hdma_bank,
            0x8 => c.hdma_addr as u8,
            0x9 => (c.hdma_addr >> 8) as u8,
            0xA => c.hdma_line_counter,
            0xB | 0xF => c.spare,
            _ => open_bus,
        }
    }

    /// 寫 $420C。畫到一半才打開的通道從下一條線開始動，已經讀完表格的要等下一格。
    pub fn enable_hdma(&mut self, channels: u8) {
        self.hdma_enable = channels;
        self.hdma_active = channels & !self.hdma_ended;
    }
}

impl Board {
    /// 遊戲寫了 $420B
    pub(super) fn run_dma(&mut self, channels: u8) {
        if channels == 0 {
            return;
        }
        self.time.clock += SYNC;
        for i in 0..8 {
            if channels >> i & 1 != 0 {
                self.transfer(i);
            }
        }
    }

    fn transfer(&mut self, i: usize) {
        self.dma.busy = true;
        self.time.clock += BYTE;
        let c = self.dma.channels[i];
        let step = match c.control >> 3 & 3 {
            0 => 1,
            2 => 0xFFFF,
            _ => 0u16,
        };
        let offsets = OFFSETS[c.mode()];
        let bank = (c.a_bank as u32) << 16;
        // 有些卡帶的晶片會攔下來，搬到的是解壓縮之後的內容
        let unpacked = if c.backwards() { None } else { self.unpack_for_dma(i) };
        let mut n = 0;
        loop {
            let from = bank | self.dma.channels[i].a_addr as u32;
            let to = c.b_addr.wrapping_add(offsets[n & 3]);
            match &unpacked {
                Some(bytes) => self.write_b(to, bytes[n]),
                None => self.copy(from, to, c.backwards()),
            }
            n += 1;
            let now = &mut self.dma.channels[i];
            now.a_addr = now.a_addr.wrapping_add(step);
            now.count = now.count.wrapping_sub(1);
            let finished = now.count == 0;
            self.tick(BYTE);
            // 每條線結束時的 HDMA 剛好用到同一個通道：這次 DMA 就到此為止
            if std::mem::take(&mut self.dma.interrupted) >> i & 1 != 0 {
                self.dma.busy = false;
                return;
            }
            if finished {
                break;
            }
        }
        self.dma.busy = false;
        self.delay_nmi_after_dma();
    }

    /// 搬一個位元組。兩邊都是主記憶體的話晶片做不到，什麼都不會發生，只是時間照算。
    #[inline(always)]
    fn copy(&mut self, a: u32, b: u8, backwards: bool) {
        let clash = b == 0x80 && Self::is_wram(a);
        if backwards {
            let value = if clash { self.open_bus } else { self.read_b(b) };
            self.write_a(a, value);
        } else {
            let value = self.read_a(a);
            if !clash {
                self.write_b(b, value);
            }
        }
    }

    /// 一格畫面開始（V=0）：每個通道從表格開頭讀起
    pub(super) fn start_hdma(&mut self) {
        self.dma.hdma_active = self.dma.hdma_enable;
        self.dma.hdma_ended = 0;
        if self.dma.hdma_active != 0 {
            self.time.clock += SYNC;
        }
        for i in 0..8 {
            let on = self.dma.hdma_active >> i & 1 != 0;
            self.dma.channels[i].hdma_do_transfer = on;
            if on {
                self.dma.channels[i].hdma_addr = self.dma.channels[i].a_addr;
                self.next_entry(i);
            }
        }
        self.dma.interrupted = if self.dma.busy { self.dma.hdma_active } else { 0 };
    }

    /// 一條線畫完：先把每個通道的資料都搬完，再各自數線
    pub(super) fn run_hdma(&mut self) {
        let active = self.dma.hdma_active;
        self.dma.interrupted = if self.dma.busy { active } else { 0 };
        self.time.clock += SYNC;
        for i in 0..8 {
            let c = self.dma.channels[i];
            if active >> i & 1 == 0 || !c.hdma_do_transfer {
                continue;
            }
            let (bank, start) = if c.indirect() { (c.hdma_bank, c.count) } else { (c.a_bank, c.hdma_addr) };
            let length = LENGTHS[c.mode()];
            for (n, offset) in OFFSETS[c.mode()][..length].iter().enumerate() {
                let at = (bank as u32) << 16 | start.wrapping_add(n as u16) as u32;
                self.copy(at, c.b_addr.wrapping_add(*offset), c.backwards());
                self.time.clock += BYTE;
            }
            let c = &mut self.dma.channels[i];
            if c.indirect() { c.count = start.wrapping_add(length as u16) } else { c.hdma_addr = start.wrapping_add(length as u16) }
        }
        for i in 0..8 {
            if active >> i & 1 == 0 {
                continue;
            }
            let c = &mut self.dma.channels[i];
            c.hdma_line_counter = c.hdma_line_counter.wrapping_sub(1);
            c.hdma_do_transfer = c.hdma_line_counter & 0x80 != 0;
            if c.hdma_line_counter & 0x7F == 0 {
                c.hdma_do_transfer = true;
                self.next_entry(i);
            } else {
                // 還沒輪到下一筆，晶片還是會讀一次
                self.peek_table(i);
            }
        }
    }

    /// HDMA 表格現在這個位元組。它會留在資料線上，遊戲剛好在這時候讀暫存器的話看得到。
    fn peek_table(&mut self, i: usize) -> u8 {
        let c = &self.dma.channels[i];
        self.open_bus = self.read_a((c.a_bank as u32) << 16 | c.hdma_addr as u32);
        self.time.clock += BYTE;
        self.open_bus
    }

    fn read_table(&mut self, i: usize) -> u8 {
        let value = self.peek_table(i);
        let c = &mut self.dma.channels[i];
        c.hdma_addr = c.hdma_addr.wrapping_add(1);
        value
    }

    /// 讀表格的下一筆：幾條線，間接模式再加上資料的位址。讀到 0 這個通道就結束。
    fn next_entry(&mut self, i: usize) {
        let lines = self.read_table(i);
        self.dma.channels[i].hdma_line_counter = lines;
        if self.dma.channels[i].indirect() {
            // 最後一個還在動的通道結束時，晶片少讀一個位元組
            let last = lines == 0 && self.dma.hdma_active as u32 >> (i + 1) == 0;
            for _ in 0..if last { 1 } else { 2 } {
                let value = self.read_table(i) as u16;
                let c = &mut self.dma.channels[i];
                c.count = c.count >> 8 | value << 8;
            }
        }
        if lines == 0 {
            self.dma.channels[i].hdma_do_transfer = false;
            self.dma.hdma_active &= !(1 << i);
            self.dma.hdma_ended |= 1 << i;
        }
    }
}
