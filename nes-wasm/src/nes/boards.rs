// ============================================================
// FC 卡帶：標頭寫不清楚的接線，和 2026 年 12 月補上的晶片
// ============================================================
// 遊戲檔的標頭只記晶片的編號，有的檔案連編號都寫錯，同一個編號的卡帶接線也可能不同。
// 標頭會寫進存檔、讀檔時拿來核對，所以不改標頭，另外用遊戲內容的 CRC32 查 `BOARDS`。
//
// 資料出處：https://www.nesdev.org/wiki/Mapper 下各編號的頁面、VRC2_and_VRC4、VRC3、
// VRC6、VRC6_audio、Namco_163_audio、INES_Mapper_016、INES_Mapper_157
// ============================================================

use super::mappers::{
    halves, mirror4, pattern8, set_nibble, whole, Chip, Mapper4, MirrorMode, Timer, VrcIrq, NO_IRQ, SCREEN,
};
use super::sound::Sound;
use serde::{Deserialize, Serialize};
use std::array::from_fn;

/// 晶片以外的接線。
#[derive(Clone, Default, Serialize, Deserialize)]
pub enum Wiring {
    #[default]
    Plain,
    /// 背景畫面用哪一頁是由圖案編號的最高位決定，不看 $A000（TxSROM，118）。
    ScreensFromPatterns,
    /// 寫到程式區（$8000 以上）就換圖案，看最高位元（聖謙 SA-0036，149）。
    ProgramPicksPattern,
    /// MMC3 的前身：背景的排法焊死，沒有後半的暫存器，也不會數掃描線（206）。
    Namco118,
    /// $6000 只記得一個位元（VRC2）。有的遊戲開機時會檢查，讀回來不對就停住。
    Latch(bool),
    /// 存檔放在一顆小小的序列式記憶體裡（七龍珠 Z、Datach）；內容在 `prg_ram` 最前面。
    Eeprom(Eeprom),
    /// $6000 的記憶體關不掉（最早期的 MMC1，155）。
    AlwaysOn,
}

/// 一款遊戲真正的卡帶：晶片編號、同編號裡的哪一種（照 NES 2.0 的 submapper）、有沒有電池。
#[derive(Clone, Copy)]
pub struct BoardInfo { pub mapper: u8, pub variant: u8, pub battery: bool }

/// 標頭寫錯或寫不清楚的遊戲，用程式加圖案的 CRC32 認。
const BOARDS: [(u32, u8, u8, bool); 16] = [
    (0x0F14_1525, 152, 0, false), // 打磚塊 2
    (0x026C_5FCA, 152, 0, false), // 聖鬥士星矢 黃金傳說
    (0x6175_B9A0, 235, 0, false), // 260 合 1
    (0x985B_1D05, 87, 0, false),  // 兵蜂
    (0xCC86_8D4E, 149, 0, false), // 台灣 16 張麻將
    (0x37B6_2D04, 118, 0, true),  // 伊蘇國 3
    (0xDC45_A886, 4, 0, true),    // 熱血時代劇
    (0xA492_53C6, 206, 0, false), // 家庭網球
    (0xF51A_7F46, 157, 0, true),  // 幽遊白書 爆鬥暗黑武術會
    (0xA954_1452, 16, 5, true),   // 七龍珠 Z2
    (0xDC52_BF0C, 16, 5, true),   // 七龍珠 Z3
    (0x136C_A449, 16, 5, true),   // 七龍珠 Z 外傳
    (0x0CC9_FFEC, 23, 3, false),  // 大盜五右衛門 2
    (0x4912_3146, 23, 3, false),  // 月風魔傳
    (0xF554_B5F3, 23, 3, false),  // 魂斗羅（無限人散彈槍版）
    // 開機時先關掉記憶體，再去讀存檔裡的設定：原版卡帶關不掉，所以它一直不知道自己寫錯
    (0x788D_1272, 155, 0, false), // 半熟英雄
];

/// 標頭把背景的排法寫反的遊戲。這幾款的排法焊死在卡帶上，照錯的跑，五子棋重新開局後舊棋子還會留著。
const SOLDERED: [(u32, MirrorMode); 3] = [
    (0x2B46_2010, MirrorMode::Horizontal), // 氣球大戰
    (0xE492_D45A, MirrorMode::Horizontal), // 瘋狂賽車
    (0x4A99_B47E, MirrorMode::Horizontal), // 五子棋
];

/// 卡帶上真正焊的排法；表裡沒有的就照標頭。
pub fn soldered(crc: u32, header: MirrorMode) -> MirrorMode {
    SOLDERED.iter().find(|game| game.0 == crc).map_or(header, |game| game.1)
}

/// 查出真正的卡帶；表裡沒有的就照標頭。
pub fn identify(crc: u32, mapper: u8, battery: bool) -> BoardInfo {
    BOARDS.iter().find(|board| board.0 == crc)
        .map(|&(_, mapper, variant, saved)| BoardInfo { mapper, variant, battery: battery || saved })
        .unwrap_or(BoardInfo { mapper, variant: 0, battery })
}

impl Wiring {
    pub fn new(board: BoardInfo) -> Self {
        match (board.mapper, board.variant) {
            (118, _) => Wiring::ScreensFromPatterns,
            (149, _) => Wiring::ProgramPicksPattern,
            (206, _) => Wiring::Namco118,
            (22, _) | (23, 3) => Wiring::Latch(false),
            (157, _) | (16, 5) => Wiring::Eeprom(Eeprom::default()),
            (155, _) => Wiring::AlwaysOn,
            _ => Wiring::Plain,
        }
    }
}

/// zip 檔也用的那種 CRC32。
pub fn crc32(data: &[u8]) -> u32 {
    const TABLE: [u32; 256] = {
        let mut table = [0; 256];
        let mut index = 0;
        while index < 256 {
            let mut value = index as u32;
            let mut bit = 0;
            while bit < 8 {
                value = if value & 1 != 0 { value >> 1 ^ 0xEDB8_8320 } else { value >> 1 };
                bit += 1;
            }
            table[index] = value;
            index += 1;
        }
        table
    };
    !data.iter().fold(!0, |crc, byte| crc >> 8 ^ TABLE[(crc as u8 ^ byte) as usize])
}

// ============================================================
// 24C02：256 位元組的序列式 EEPROM
// ============================================================
// 只有兩條線：時脈和資料。時脈高的時候資料變了，表示開始或結束；其餘時候一個時脈傳一個位元，
// 每 8 個位元對方回一個「收到」。
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Eeprom {
    clock: bool,
    data: bool,
    /// 晶片放在資料線上的值（沒有要說話時放開，讀起來是 1）
    out: bool,
    stage: EepromStage,
    /// 這個位元組傳了幾個位元；第 9 個是「收到」
    bits: u8,
    byte: u8,
    address: u8,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
enum EepromStage { #[default] Idle, Select, Address, Write, Read }

impl Eeprom {
    pub fn output(&self) -> bool { self.stage == EepromStage::Idle || self.out }

    /// 處理器動了兩條線。
    pub fn drive(&mut self, clock: bool, data: bool, memory: &mut [u8]) {
        if self.clock && clock && self.data != data {
            // 往下是開始，往上是結束
            self.stage = if data { EepromStage::Idle } else { EepromStage::Select };
            self.bits = 0;
            self.out = true;
        } else if !self.clock && clock {
            self.rise(data);
        } else if self.clock && !clock {
            self.fall(memory);
        }
        self.clock = clock;
        self.data = data;
    }

    fn rise(&mut self, data: bool) {
        match self.stage {
            EepromStage::Idle => return,
            // 處理器收完一個位元組卻沒有回「收到」，就是不要再讀了
            EepromStage::Read => if self.bits == 8 && data { self.stage = EepromStage::Idle; },
            _ => if self.bits < 8 { self.byte = self.byte << 1 | data as u8; },
        }
        self.bits += 1;
    }

    fn fall(&mut self, memory: &mut [u8]) {
        if self.stage == EepromStage::Read {
            if self.bits == 9 {
                self.address = self.address.wrapping_add(1);
                self.bits = 0;
            }
            self.out = self.bits == 8 || memory[self.address as usize] << self.bits & 0x80 != 0;
            return;
        }
        match self.bits {
            8 => {
                self.out = false;
                match self.stage {
                    // 1010 是這種晶片的代號；最後一位是讀還是寫
                    EepromStage::Select if self.byte & 0xF0 != 0xA0 => self.stage = EepromStage::Idle,
                    EepromStage::Address => self.address = self.byte,
                    EepromStage::Write => {
                        memory[self.address as usize] = self.byte;
                        // 一次最多連續寫 8 個，超過就繞回這一段的開頭
                        self.address = self.address & 0xF8 | self.address.wrapping_add(1) & 7;
                    }
                    _ => {}
                }
            }
            9 => {
                self.bits = 0;
                self.out = true;
                self.stage = match self.stage {
                    EepromStage::Select if self.byte & 1 != 0 => {
                        self.out = memory[self.address as usize] & 0x80 != 0;
                        EepromStage::Read
                    }
                    EepromStage::Select => EepromStage::Address,
                    EepromStage::Address => EepromStage::Write,
                    stage => stage,
                };
            }
            _ => {}
        }
    }
}

// ============================================================
// 70、152：Bandai／Taito，一個暫存器（打磚塊 2、聖鬥士星矢 黃金傳說）
// ============================================================
#[derive(Clone, Serialize, Deserialize)]
pub struct Discrete { value: u8, picks_screen: bool }

impl Discrete {
    pub fn new(picks_screen: bool) -> Self { Discrete { value: 0, picks_screen } }
}

impl Chip for Discrete {
    fn program_banks(&self) -> [u32; 4] { halves((self.value >> 4 & if self.picks_screen { 7 } else { 15 }) as u32, 15) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8((self.value & 15) as u32) }
    fn write(&mut self, _addr: u16, data: u8) -> Option<MirrorMode> {
        self.value = data;
        self.picks_screen.then(|| mirror4(2 | data >> 7))
    }
}

// ============================================================
// 87：只換圖案，暫存器在 $6000（兵蜂、七寶奇謀）
// ============================================================
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct J87 { bank: u8 }

impl Chip for J87 {
    fn program_banks(&self) -> [u32; 4] { whole(0) }
    fn pattern_banks(&self) -> [u32; 8] { pattern8(self.bank as u32) }
    fn registers_from(&self) -> u16 { 0x6000 }
    fn ram(&self, _addr: u16, _write: bool) -> bool { false }
    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        // 兩個位元是反過來接的
        if addr < 0x8000 { self.bank = data >> 1 & 1 | data << 1 & 2; }
        None
    }
}

// ============================================================
// 22：Konami VRC2a（兵蜂 3）
// ============================================================
// 和編號 23 一樣，但兩條位址線對調，圖案編號少接最低一位
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Vrc2a { program: [u8; 2], pub(super) patterns: [u8; 8] }

impl Chip for Vrc2a {
    fn program_banks(&self) -> [u32; 4] { [self.program[0] as u32, self.program[1] as u32, 30, 31] }
    fn pattern_banks(&self) -> [u32; 8] { self.patterns.map(|bank| bank as u32 >> 1) }
    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr >> 12 {
            8 => self.program[0] = data & 0x1F,
            9 => return Some(mirror4(data & 1)),
            0xA => self.program[1] = data & 0x1F,
            page @ 0xB..=0xE => {
                let slot = (page - 0xB) * 2 + (addr & 1);
                set_nibble(&mut self.patterns[slot as usize], addr & 2 != 0, data);
            }
            _ => {}
        }
        None
    }
}

// ============================================================
// 73：Konami VRC3（沙羅曼蛇）
// ============================================================
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Vrc3 {
    pub(super) bank: u8,
    pub(super) latch: u16,
    pub(super) counter: u16,
    pub(super) control: u8,
    pub(super) enabled: bool,
    pub(super) pending: bool,
}

impl Vrc3 {
    /// 計數器有 16 位元，也可以只用低 8 位元。
    fn mask(&self) -> u16 { if self.control & 4 != 0 { 0xFF } else { 0xFFFF } }
}

impl Chip for Vrc3 {
    fn program_banks(&self) -> [u32; 4] { halves(self.bank as u32, 7) }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr >> 12 {
            page @ 8..=0xB => {
                let shift = (page - 8) * 4;
                self.latch = self.latch & !(0xF << shift) | (data as u16 & 0xF) << shift;
            }
            0xC => {
                self.control = data;
                self.enabled = data & 2 != 0;
                self.pending = false;
                if self.enabled { self.counter = self.latch; }
            }
            0xD => {
                self.enabled = self.control & 1 != 0;
                self.pending = false;
            }
            0xF => self.bank = data & 7,
            _ => {}
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.pending }

    fn cycles_until_irq(&self) -> u64 {
        if !self.enabled { return NO_IRQ; }
        (self.mask() - (self.counter & self.mask())) as u64 + 1
    }

    fn run_cycles(&mut self, cycles: u64) {
        if !self.enabled { return; }
        let mask = self.mask();
        let mut now = (self.counter & mask) as u64 + cycles;
        if now > mask as u64 {
            // 數過頭就通知，然後從設定的值重新數起
            self.pending = true;
            let start = (self.latch & mask) as u64;
            now = start + (now - mask as u64 - 1) % (mask as u64 + 1 - start);
        }
        self.counter = self.counter & !mask | now as u16;
    }
}

// ============================================================
// 24、26：Konami VRC6，多三個聲道（惡魔城傳說）
// ============================================================
#[derive(Clone, Serialize, Deserialize)]
pub struct Vrc6 {
    /// 26 的兩條位址線對調
    pub(super) swapped: bool,
    program: [u8; 2],
    patterns: [u8; 8],
    style: u8,
    pub(super) irq: VrcIrq,
    voices: [Vrc6Voice; 3],
    /// $9003：全部停住、快 16 倍、快 256 倍
    speed: u8,
    level: u8,
}

/// 前兩個是方波，第三個是鋸齒波。
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
struct Vrc6Voice { control: u8, period: u16, step: u8, sum: u8, next: u64 }

impl Vrc6 {
    pub fn new(swapped: bool) -> Self {
        Vrc6 {
            swapped, program: [0; 2], patterns: [0; 8], style: 0, irq: VrcIrq::default(),
            voices: Default::default(), speed: 0, level: 0,
        }
    }

    /// 測試用：聲音轉到哪裡都歸零，只留下遊戲寫進來的。
    #[cfg(test)]
    pub(super) fn forget_sound(&mut self) {
        self.level = 0;
        for voice in &mut self.voices { (voice.step, voice.sum, voice.next) = (0, 0, 0); }
    }

    fn update(&mut self, cycle: u64, sound: &mut Sound) {
        let [first, second, saw] = &self.voices;
        let pulse = |voice: &Vrc6Voice| {
            let on = voice.period & 0x8000 != 0 && (voice.control & 0x80 != 0 || voice.step <= voice.control >> 4 & 7);
            if on { voice.control & 15 } else { 0 }
        };
        let level = pulse(first) + pulse(second) + (saw.sum >> 3);
        if level != self.level {
            sound.change_extra(cycle, level as i32 - self.level as i32);
            self.level = level;
        }
    }

    fn set_voice(&mut self, voice: usize, register: u16, data: u8, saw: bool) {
        let voice = &mut self.voices[voice];
        match register {
            0 => voice.control = data,
            1 => voice.period = voice.period & 0xFF00 | data as u16,
            _ => {
                // 最高位元是開關；關掉時從頭開始
                voice.period = voice.period & 0x00FF | (data as u16 & 0x8F) << 8;
                if data & 0x80 == 0 {
                    voice.step = if saw { 0 } else { 15 };
                    voice.sum = 0;
                }
            }
        }
    }
}

impl Chip for Vrc6 {
    fn program_banks(&self) -> [u32; 4] {
        let first = (self.program[0] & 15) as u32 * 2;
        [first, first + 1, (self.program[1] & 31) as u32, 31]
    }

    fn pattern_banks(&self) -> [u32; 8] {
        let r = self.patterns.map(|bank| bank as u32);
        let pair = |bank: u32| [bank & !1, bank | 1];
        match self.style & 3 {
            0 => r,
            1 => from_fn(|slot| pair(r[slot / 2])[slot & 1]),
            _ => from_fn(|slot| if slot < 4 { r[slot] } else { pair(r[2 + slot / 2])[slot & 1] }),
        }
    }

    fn ram(&self, _addr: u16, _write: bool) -> bool { self.style & 0x80 != 0 }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        let register = if self.swapped { addr >> 1 & 1 | addr << 1 & 2 } else { addr & 3 };
        match addr >> 12 {
            8 => self.program[0] = data,
            0xC => self.program[1] = data,
            9 if register == 3 => self.speed = data,
            0xB if register == 3 => {
                self.style = data;
                return Some(mirror4(data >> 2));
            }
            page @ 9..=0xB => self.set_voice(page as usize - 9, register, data, page == 0xB),
            page @ 0xD..=0xE => self.patterns[(page as usize - 0xD) * 4 + register as usize] = data,
            _ => match register {
                0 => self.irq.latch = data,
                1 => self.irq.set_control(data),
                2 => self.irq.acknowledge(),
                _ => {}
            },
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.irq.pending }
    fn cycles_until_irq(&self) -> u64 { self.irq.cycles_until() }
    fn run_cycles(&mut self, cycles: u64) { self.irq.run(cycles); }

    fn run_sound(&mut self, cycle: u64, sound: &mut Sound) {
        loop {
            // 三個聲道裡誰先動就先算誰
            let index = (0..3).min_by_key(|&index| self.voices[index].next).unwrap();
            let voice = &mut self.voices[index];
            if voice.next >= cycle { break; }
            let at = voice.next;
            if voice.period & 0x8000 == 0 || self.speed & 1 != 0 {
                voice.next = cycle;
                continue;
            }
            let shift = if self.speed & 4 != 0 { 8 } else if self.speed & 2 != 0 { 4 } else { 0 };
            voice.next += ((voice.period & 0x0FFF) >> shift) as u64 + 1;
            if index < 2 {
                voice.step = voice.step.wrapping_sub(1) & 15;
            } else {
                // 每兩步加一次，加六次後歸零
                voice.step = (voice.step + 1) % 14;
                if voice.step == 0 { voice.sum = 0; } else if voice.step & 1 == 0 { voice.sum = voice.sum.wrapping_add(voice.control & 0x3F); }
            }
            self.update(at, sound);
        }
        self.update(cycle, sound);
    }

    fn resume(&mut self, cycle: u64) -> i32 {
        for voice in &mut self.voices {
            voice.step &= 15;
            voice.next = voice.next.clamp(cycle, cycle + 0x1000);
        }
        self.level as i32
    }
}

// ============================================================
// 19：Namco 163，最多八個聲道，波形放在晶片裡的 128 位元組（快樂鼠）
// ============================================================
#[derive(Clone, Serialize, Deserialize)]
pub struct N163 {
    pub(super) program: [u8; 3],
    /// 圖案八格，背景畫面四格
    pub(super) banks: [u8; 12],
    /// 位元 15 是開關，數到 0x7FFF 就停住並通知
    pub(super) counter: u16,
    pub(super) pending: bool,
    /// $F800：$6000 的寫入保護，也是晶片裡記憶體的位址
    pub(super) port: u8,
    #[serde(with = "serde_big_array::BigArray")]
    pub(super) memory: [u8; 128],
    outputs: [i16; 8],
    voice: u8,
    next: u64,
    level: i32,
}

impl N163 {
    pub fn new() -> Self {
        N163 {
            program: [0; 3], banks: [0; 12], counter: 0, pending: false, port: 0, memory: [0; 128],
            outputs: [0; 8], voice: 7, next: 0, level: 0,
        }
    }

    /// 測試用：聲音轉到哪裡都歸零，只留下遊戲寫進來的。
    #[cfg(test)]
    pub(super) fn forget_sound(&mut self) {
        (self.outputs, self.voice, self.next, self.level) = ([0; 8], 0, 0, 0);
        for voice in self.memory[0x40..].chunks_mut(8) { (voice[1], voice[3], voice[5]) = (0, 0, 0); }
    }

    fn step_port(&mut self) { if self.port & 0x80 != 0 && self.port != 0xFF { self.port += 1; } }

    fn silent(&self) -> bool { self.program[0] & 0x40 != 0 }

    /// 幾個聲道在用。
    fn voices(&self) -> u8 { (self.memory[0x7F] >> 4 & 7) + 1 }

    /// 一次只算得完一個聲道，15 個週期輪一個。
    fn step_voice(&mut self) {
        let voice = self.voice as usize;
        let r: &mut [u8; 8] = (&mut self.memory[0x40 + voice * 8..][..8]).try_into().unwrap();
        let frequency = u32::from_le_bytes([r[0], r[2], r[4] & 3, 0]);
        let length = (256 - (r[4] & 0xFC) as u32) << 16;
        let phase = (u32::from_le_bytes([r[1], r[3], r[5], 0]) + frequency) % length;
        let bytes = phase.to_le_bytes();
        (r[1], r[3], r[5]) = (bytes[0], bytes[1], bytes[2]);
        let (at, volume) = (bytes[2].wrapping_add(r[6]), (r[7] & 15) as i16);
        let sample = self.memory[at as usize / 2] >> (at & 1) * 4 & 15;
        self.outputs[voice] = (sample as i16 - 8) * volume;
        let first = 8 - self.voices();
        self.voice = if self.voice <= first { 7 } else { self.voice - 1 };
    }

    /// 真機是一個一個輪流放出來，快到聽起來就是平均；840 是 1 到 8 的公倍數。
    fn mixed(&self) -> i32 {
        if self.silent() { return 0; }
        let count = self.voices() as usize;
        self.outputs[8 - count..].iter().map(|&output| output as i32).sum::<i32>() * (840 / count as i32)
    }

    fn update(&mut self, cycle: u64, sound: &mut Sound) {
        let level = self.mixed();
        if level != self.level {
            sound.change_extra(cycle, level - self.level);
            self.level = level;
        }
    }
}

impl Chip for N163 {
    fn program_banks(&self) -> [u32; 4] {
        let [first, second, third] = self.program.map(|bank| (bank & 0x3F) as u32);
        [first, second, third, 0x3F]
    }

    fn pattern_banks(&self) -> [u32; 8] {
        from_fn(|slot| {
            // $E0 以上可以改用主機自己的背景記憶體，前後兩半各有一個開關
            let rom_only = self.program[1] >> (6 + slot / 4) & 1 != 0;
            let bank = self.banks[slot] as u32;
            if bank >= 0xE0 && !rom_only { SCREEN | bank & 1 } else { bank }
        })
    }

    fn writable_patterns(&self) -> u8 {
        self.pattern_banks().iter().enumerate().fold(0, |bits, (slot, bank)| bits | ((bank & SCREEN != 0) as u8) << slot)
    }

    fn screen_banks(&self) -> Option<[u32; 4]> {
        Some(from_fn(|slot| {
            let bank = self.banks[8 + slot] as u32;
            if bank >= 0xE0 { SCREEN | bank & 1 } else { bank }
        }))
    }

    fn registers_from(&self) -> u16 { 0x4800 }

    fn ram(&self, addr: u16, write: bool) -> bool {
        !write || self.port & 0xF0 == 0x40 && self.port >> (addr >> 11 & 3) & 1 == 0
    }

    fn read(&mut self, addr: u16) -> Option<u8> {
        match addr >> 11 {
            9 => {
                let value = self.memory[self.port as usize & 0x7F];
                self.step_port();
                Some(value)
            }
            10 => Some(self.counter as u8),
            11 => Some((self.counter >> 8) as u8 & 0x7F),
            _ => None,
        }
    }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr >> 11 {
            9 => {
                self.memory[self.port as usize & 0x7F] = data;
                self.step_port();
            }
            10 => { self.counter = self.counter & 0xFF00 | data as u16; self.pending = false; }
            11 => { self.counter = self.counter & 0x00FF | (data as u16) << 8; self.pending = false; }
            page @ 16..=27 => self.banks[page as usize - 16] = data,
            page @ 28..=30 => self.program[page as usize - 28] = data,
            31 => self.port = data,
            _ => {}
        }
        None
    }

    fn timer(&self) -> Timer { Timer::Cycles }
    fn irq_line(&self) -> bool { self.pending }

    fn cycles_until_irq(&self) -> u64 {
        if self.counter < 0x8000 || self.counter == 0xFFFF { NO_IRQ } else { (0xFFFF - self.counter) as u64 }
    }

    fn run_cycles(&mut self, cycles: u64) {
        if self.counter < 0x8000 || self.counter == 0xFFFF { return; }
        self.counter = (self.counter as u64 + cycles).min(0xFFFF) as u16;
        self.pending = self.counter == 0xFFFF;
    }

    fn run_sound(&mut self, cycle: u64, sound: &mut Sound) {
        if self.silent() { self.next = self.next.max(cycle); }
        while self.next < cycle {
            self.step_voice();
            self.update(self.next, sound);
            self.next += 15;
        }
        self.update(cycle, sound);
    }

    fn resume(&mut self, cycle: u64) -> i32 {
        self.voice &= 7;
        self.next = self.next.clamp(cycle, cycle + 15);
        self.level
    }
}

// ============================================================
// 115：卡聖 SFC-02B，MMC3 外面多一層（幽遊白書 魔界最強列傳）
// ============================================================
#[derive(Clone, Serialize, Deserialize)]
pub struct Sfc02 { pub(super) inner: Mapper4, mode: u8, outer: u8 }

impl Sfc02 {
    pub fn new(prg: u8, chr: u8) -> Self { Sfc02 { inner: Mapper4::new(prg, chr), mode: 0, outer: 0 } }
}

impl Chip for Sfc02 {
    fn program_banks(&self) -> [u32; 4] {
        let high = (self.mode >> 6 & 1) as u32;
        if self.mode & 0x80 == 0 { return self.inner.program_banks().map(|bank| bank & 0x1F | high << 5); }
        // 不聽 MMC3 的，直接指定
        let bank = (self.mode & 0x0F) as u32 | high << 4;
        if self.mode & 0x20 != 0 { whole(bank >> 1) } else { halves(bank, bank) }
    }

    fn pattern_banks(&self) -> [u32; 8] { self.inner.pattern_banks().map(|bank| bank | (self.outer as u32 & 1) << 8) }
    fn registers_from(&self) -> u16 { 0x6000 }
    fn ram(&self, _addr: u16, _write: bool) -> bool { false }

    fn write(&mut self, addr: u16, data: u8) -> Option<MirrorMode> {
        match addr & 0xE003 {
            0x6000 => self.mode = data,
            0x6001 => self.outer = data,
            0x8000.. => return self.inner.write(addr, data),
            _ => {}
        }
        None
    }

    fn timer(&self) -> Timer { Timer::A12 }
    fn irq_line(&self) -> bool { self.inner.irq_line() }
    fn a12_rise(&mut self) { self.inner.a12_rise(); }
    fn rises_until_irq(&self) -> u32 { self.inner.rises_until_irq() }
}

// ============================================================
// 235：黃金版 150 合 1、260 合 1，看的是寫到哪個位址
// ============================================================
#[derive(Clone, Serialize, Deserialize)]
pub struct Multi235 {
    prg: u8,
    address: u16,
    /// 照 FCEUmm 的插法，兩顆晶片放在相鄰的插座。選單開機時就把插法記在記憶體裡，
    /// 從它的存檔接著玩時不能換，不然會找不到遊戲
    pub(super) adjacent: bool,
}

impl Multi235 {
    pub fn new(prg: u8) -> Self { Multi235 { prg, address: 0, adjacent: false } }
}

impl Chip for Multi235 {
    fn program_banks(&self) -> [u32; 4] {
        // 四個插座可以各放一顆 1MB 的晶片；只放兩顆時，第二顆插在第三個插座。
        // 選單會自己找哪幾個插座有晶片，空的要接到 `Cartridge` 放在程式後面的那一段
        let socket = (self.address >> 8 & 3) as u32;
        let chip = if self.prg == 128 && !self.adjacent { if socket & 1 == 0 { socket >> 1 } else { 4 } } else { socket };
        if chip * 64 >= self.prg as u32 { return [0, 1, 2, 3].map(|slot| self.prg as u32 * 2 + slot); }
        let bank = chip * 32 + (self.address & 0x1F) as u32;
        if self.address & 0x800 == 0 { return whole(bank); }
        let half = bank * 2 + (self.address >> 12 & 1) as u32;
        halves(half, half)
    }

    fn write(&mut self, addr: u16, _data: u8) -> Option<MirrorMode> {
        self.address = addr;
        Some(if addr & 0x400 != 0 { MirrorMode::SingleScreenLow } else { mirror4((addr >> 13) as u8 & 1) })
    }
}
