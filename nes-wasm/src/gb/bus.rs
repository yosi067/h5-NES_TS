// ============================================================
// Game Boy 記憶體
// ============================================================
// read／write 一次就是一個 M-cycle。ROM 和 WRAM 直接讀寫；其他的先把那個硬體補到現在再處理。
// ============================================================

use super::emulator::GbEmulator;

pub(super) const IRQ_JOYPAD: u8 = 16;
/// 從寫 $FF46 到 DMA 不再占用匯流排
pub(super) const DMA_LENGTH: u64 = 648;

/// DMG 有兩條匯流排：VRAM 自己一條，ROM、卡帶 RAM、WRAM 共用一條
fn on_vram_bus(page: u8) -> bool {
    page >> 5 == 4
}

impl GbEmulator {
    #[inline(always)]
    pub(super) fn read(&mut self, a: u16) -> u8 {
        let v = if self.now < self.dma_end {
            self.read_slow(a)
        } else if a < 0x8000 {
            self.cartridge.rom(a)
        } else if a & 0xE000 == 0xC000 {
            self.wram[(a & 0x1FFF) as usize]
        } else {
            self.read_slow(a)
        };
        self.now += 4;
        v
    }

    #[inline(always)]
    pub(super) fn write(&mut self, a: u16, v: u8) {
        if a & 0xE000 == 0xC000 && self.now >= self.dma_end {
            self.wram[(a & 0x1FFF) as usize] = v;
        } else {
            self.write_slow(a, v);
        }
        self.now += 4;
    }

    /// 所有會發中斷的硬體都補到 t
    pub(super) fn sync(&mut self, t: u64) {
        self.ppu.run(t);
        self.iflag |= std::mem::take(&mut self.ppu.irq) | self.timer.run(t);
        if self.joypad.run(t) {
            self.iflag |= IRQ_JOYPAD;
        }
    }

    /// OAM DMA 正在用同一條匯流排：回傳正在搬第幾個位元組
    fn dma_conflict(&self, a: u16) -> Option<usize> {
        let dma = &self.ppu.dma;
        let page = (a >> 8) as u8;
        if self.now >= self.dma_end || page >= 0xFE || on_vram_bus(page) != on_vram_bus(dma.source) {
            return None;
        }
        match (self.now - dma.start) / 4 {
            0 => None,
            1 => dma.leftover.map(usize::from),
            n => Some(n as usize - 2),
        }
    }

    #[inline(never)]
    fn read_slow(&mut self, a: u16) -> u8 {
        if let Some(i) = self.dma_conflict(a) {
            return self.ppu.dma.data[i];
        }
        match a >> 8 {
            0x00..=0x7F => self.cartridge.rom(a),
            0x80..=0x9F if self.now <= self.ppu.vram_free => self.ppu.vram[(a & 0x1FFF) as usize],
            0x80..=0x9F => self.ppu.read_vram(self.now, a),
            0xA0..=0xBF => self.cartridge.read_ram(a).unwrap_or_else(|| self.open_bus()),
            0xC0..=0xFD => self.wram[(a & 0x1FFF) as usize],
            0xFE => self.ppu.read_oam(self.now, a),
            _ => self.read_io(a as u8),
        }
    }

    /// 沒有東西回應時，匯流排上留著剛才讀的指令
    fn open_bus(&self) -> u8 {
        match self.pc.wrapping_sub(1) {
            a @ 0..=0x7FFF => self.cartridge.rom(a),
            a @ 0xC000..=0xFDFF => self.wram[(a & 0x1FFF) as usize],
            _ => 0xFF,
        }
    }

    fn read_io(&mut self, a: u8) -> u8 {
        let t = self.now;
        match a {
            0x80..=0xFE => self.hram[a as usize - 0x80],
            0xFF => self.ie,
            0x00 => {
                self.sync(t);
                self.joypad.read()
            }
            0x01 | 0x02 | 0x04..=0x07 => {
                self.iflag |= self.timer.run(t);
                match a {
                    0x01 => self.timer.sb,
                    0x02 => self.timer.sc,
                    0x04 => (self.timer.counter(t) >> 8) as u8,
                    0x05 => self.timer.tima,
                    0x06 => self.timer.tma,
                    _ => self.timer.tac | 0xF8,
                }
            }
            0x0F => {
                self.sync(t);
                self.iflag | 0xE0
            }
            0x10..=0x3F => {
                self.apu.run(t, self.timer.base);
                self.apu.read(a as u16)
            }
            0x40..=0x4B => self.ppu.read(t, a as u16),
            _ => 0xFF,
        }
    }

    #[inline(never)]
    fn write_slow(&mut self, a: u16, v: u8) {
        if let Some(i) = self.dma_conflict(a) {
            // 兩邊同時推資料線，結果只有 OAM 那一格會變
            let t = self.now;
            self.ppu.run(t);
            self.ppu.scan(t);
            self.ppu.run_dma(t);
            let wram = self.ppu.dma.source >= 0xC0;
            self.ppu.oam[i] = if wram { self.ppu.oam[i] & v } else { v };
            return;
        }
        match a >> 8 {
            0x00..=0x7F => self.cartridge.write_rom(a, v, self.now),
            0x80..=0x9F if self.now <= self.ppu.vram_free => self.ppu.vram[(a & 0x1FFF) as usize] = v,
            0x80..=0x9F => self.ppu.write_vram(self.now, a, v),
            0xA0..=0xBF => self.cartridge.write_ram(a, v, self.now),
            0xC0..=0xFD => self.wram[(a & 0x1FFF) as usize] = v,
            0xFE => self.ppu.write_oam(self.now, a, v),
            _ => self.write_io(a as u8, v),
        }
    }

    fn write_io(&mut self, a: u8, v: u8) {
        let t = self.now;
        if let 0x80..=0xFE = a {
            self.hram[a as usize - 0x80] = v;
            return;
        }
        if let 0x10..=0x3F = a {
            self.apu.run(t, self.timer.base);
            self.apu.write(a as u16, v, self.pc, self.timer.counter(t));
            return;
        }
        // 其他的都可能改變下一次中斷的時間
        self.alarm = 0;
        match a {
            0xFF => self.ie = v,
            0x00 => {
                self.sync(t);
                if self.joypad.write(t, v) {
                    self.iflag |= IRQ_JOYPAD;
                }
            }
            0x01 | 0x02 | 0x05..=0x07 => {
                self.iflag |= self.timer.run(t);
                match a {
                    0x01 => self.timer.sb = v,
                    0x02 => self.iflag |= self.timer.write_sc(v),
                    0x05 => self.timer.write_tima(t, v),
                    0x06 => self.timer.write_tma(t, v),
                    _ => self.timer.write_tac(t, v),
                }
            }
            0x04 => {
                self.apu.run(t, self.timer.base);
                self.iflag |= self.timer.run(t);
                let (irq, high) = self.timer.write_div(t);
                self.iflag |= irq;
                if high {
                    self.apu.clock(true);
                }
            }
            0x0F => {
                self.ppu.run_with_hblank(t);
                self.sync(t);
                self.iflag = v & 0x1F;
            }
            0x46 => {
                let from = (v as u16) << 8;
                let data = std::array::from_fn(|i| self.dma_source(from | i as u16));
                self.ppu.start_dma(t, v, data);
                self.dma_end = t + DMA_LENGTH;
            }
            0x40..=0x4B => self.ppu.write(t, a as u16, v),
            _ => {}
        }
    }

    fn dma_source(&self, a: u16) -> u8 {
        match a >> 13 {
            0..=3 => self.cartridge.rom(a),
            4 => self.ppu.vram[(a & 0x1FFF) as usize],
            5 => self.cartridge.read_ram(a).unwrap_or(0xFF),
            // $E000 以上也接在 WRAM
            _ => self.wram[(a & 0x1FFF) as usize],
        }
    }

    pub(super) fn pause_dma(&mut self) {
        self.ppu.pause_dma(self.now);
    }

    pub(super) fn resume_dma(&mut self) {
        self.ppu.resume_dma(self.now);
        if self.ppu.dma.active() {
            self.dma_end = self.ppu.dma.start + DMA_LENGTH;
        }
    }
}
