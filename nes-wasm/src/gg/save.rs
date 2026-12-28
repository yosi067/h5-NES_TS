// ============================================================
// Game Gear / Master System 的即時存檔
// ============================================================
// 檔案分兩段：
//   1. 固定順序的欄位，從第一版就沒變過，一個位元組都不能改。
//   2. EXCT：2026-12-29 核心重寫之後，處理器、畫面和聲音做到哪一個時脈的完整狀態。
//
// 舊版核心讀完第一段就停，所以新存檔它也打得開；沒有第二段的舊存檔，這裡從第一段推回去。
// 舊存檔是在第 193 條掃描線存的，新的在畫面剛掃完的時候。以後要多存東西，請在最後面再接一段。
// ============================================================

use serde::{Deserialize, Serialize};

use super::cpu::{Cpu, A, F};
use super::emulator::GgEmulator;
use super::joypad::Joypad;
use super::psg::Chip;
use super::synth::Pending;
use super::vdp::Live;

const MAGIC: &[u8; 4] = b"GGSW";
const EXACT_MAGIC: &[u8; 4] = b"EXCT";

/// 欄位和順序就是檔案格式，不能改（包括 Cpu、Live、Chip、Pending 和 Joypad）
#[derive(Serialize, Deserialize)]
struct Exact {
    time: i32,
    cpu: Cpu,
    video: Live,
    sound: Chip,
    pending: Pending,
    joypad: Joypad,
}

/// 存檔壞掉的話，寧可用第一段接著玩，也不要讀進奇怪的狀態
fn checksum(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0x811C_9DC5, |sum, byte| (sum ^ *byte as u32).wrapping_mul(0x0100_0193))
}

/// 照順序讀固定欄位
struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        if count > self.0.len() {
            return None;
        }
        let (bytes, rest) = self.0.split_at(count);
        self.0 = rest;
        Some(bytes)
    }
    fn array<const N: usize>(&mut self) -> Option<[u8; N]> { self.bytes(N)?.try_into().ok() }
    fn u16(&mut self) -> Option<u16> { self.array().map(u16::from_le_bytes) }
}

impl GgEmulator {
    pub fn export_save_state(&self) -> String {
        self.export_state_binary().iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn import_save_state(&mut self, hex: &str) -> bool {
        let digit = |c: u8| (c as char).to_digit(16);
        let bytes: Option<Vec<u8>> = hex.as_bytes().chunks(2)
            .map(|pair| Some((digit(pair[0])? << 4 | digit(*pair.get(1)?)?) as u8)).collect();
        bytes.is_some_and(|bytes| self.import_state_binary(&bytes))
    }

    pub fn export_state_binary(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(60 * 1024);
        self.write_fields(&mut out);
        let (sound, pending) = self.psg.state();
        let exact = Exact {
            time: self.time, cpu: self.cpu, video: self.vdp.live.clone(), sound, pending, joypad: self.joypad.clone(),
        };
        let exact = bincode::serialize(&exact).unwrap_or_default();
        out.extend_from_slice(EXACT_MAGIC);
        out.extend_from_slice(&(exact.len() as u32).to_le_bytes());
        out.extend_from_slice(&checksum(&exact).to_le_bytes());
        out.extend(exact);
        out
    }

    pub fn import_state_binary(&mut self, bytes: &[u8]) -> bool {
        let mut reader = Reader(bytes);
        if self.read_fields(&mut reader).is_none() {
            return false;
        }
        if let Some(exact) = Self::read_exact(reader.0) {
            self.time = exact.time;
            self.cpu = exact.cpu;
            self.vdp.restore(exact.video);
            self.psg.restore(exact.sound, exact.pending);
            self.joypad.restore(exact.joypad);
        }
        true
    }

    // === 第一段 ===

    fn write_fields(&self, out: &mut Vec<u8>) {
        let (cpu, vdp, cart) = (&self.cpu, &self.vdp, &self.cartridge);
        out.extend_from_slice(MAGIC);
        out.push(1);
        // A F B C D E H L，然後是另一組
        for bank in [&cpu.r[..8], &cpu.shadow[..]] {
            out.extend_from_slice(&[bank[A], bank[F]]);
            out.extend_from_slice(&bank[..6]);
        }
        for wide in [cpu.ix(), cpu.iy(), cpu.sp, cpu.pc] {
            out.extend_from_slice(&wide.to_le_bytes());
        }
        out.extend_from_slice(&[cpu.i, cpu.refresh, cpu.iff1 as u8, cpu.iff2 as u8, cpu.im, cpu.halted as u8]);
        out.extend_from_slice(&self.ram[..]);
        out.extend_from_slice(&vdp.regs);
        out.extend_from_slice(&[vdp.status, vdp.line_to_run() as u8, vdp.line_counter, vdp.live.irq as u8]);
        out.extend_from_slice(&vdp.vram[..]);
        out.extend_from_slice(&vdp.cram);
        out.extend_from_slice(&cart.page);
        out.push(cart.ram_control);
        out.extend_from_slice(&(cart.ram.len() as u32).to_le_bytes());
        out.extend_from_slice(&cart.ram);
        out.push(self.is_game_gear as u8);
    }

    /// 全部讀得出來才套用。內部狀態先用推的，有第二段再換成確實的
    fn read_fields(&mut self, reader: &mut Reader) -> Option<()> {
        if reader.bytes(4)? != MAGIC || reader.array()? != [1] {
            return None;
        }
        let mut cpu = Cpu::new();
        for bank in [&mut cpu.r[..8], &mut cpu.shadow[..]] {
            [bank[A], bank[F]] = reader.array()?;
            bank[..6].copy_from_slice(reader.bytes(6)?);
        }
        cpu.set_ix(reader.u16()?);
        cpu.set_iy(reader.u16()?);
        cpu.sp = reader.u16()?;
        cpu.pc = reader.u16()?;
        let [i, refresh, iff1, iff2, im, halted] = reader.array()?;
        (cpu.i, cpu.refresh, cpu.im) = (i, refresh, im);
        (cpu.iff1, cpu.iff2, cpu.halted) = (iff1 != 0, iff2 != 0, halted != 0);
        let ram = reader.array()?;
        let regs = reader.array()?;
        let [status, line, line_counter, irq] = reader.array()?;
        let (vram, cram) = (reader.array()?, reader.array()?);
        let page = reader.array()?;
        let [ram_control] = reader.array()?;
        let length = u32::from_le_bytes(reader.array()?) as usize;
        let battery = reader.bytes(length)?;
        // 機種由遊戲檔決定，最後這個位元組只有舊版核心會看
        let _ = reader.bytes(1);

        self.cpu = cpu;
        *self.ram = ram;
        self.vdp.regs = regs;
        self.vdp.status = status;
        self.vdp.line_counter = line_counter;
        *self.vdp.vram = vram;
        self.vdp.cram = cram;
        self.time = self.vdp.resume(line as u16, irq != 0);
        self.psg.quiet();
        self.cartridge.page = page;
        self.cartridge.ram_control = ram_control;
        self.cartridge.remap();
        if battery.len() == self.cartridge.ram.len() {
            self.cartridge.ram.copy_from_slice(battery);
        }
        Some(())
    }

    // === 第二段 ===

    fn read_exact(bytes: &[u8]) -> Option<Exact> {
        let mut reader = Reader(bytes.strip_prefix(EXACT_MAGIC)?);
        let length = u32::from_le_bytes(reader.array()?) as usize;
        let sum = u32::from_le_bytes(reader.array()?);
        let body = reader.bytes(length)?;
        if checksum(body) != sum {
            return None;
        }
        // 連線時的狀態是別人送來的，不可能出現的值會讓遊戲停掉
        bincode::deserialize(body).ok().filter(|exact: &Exact| exact.cpu.is_sane() && exact.video.is_sane(exact.time) && exact.sound.is_sane())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gg::emulator::tests::busy;

    /// 第一段有多長：從第一版就沒變過
    const FIRST: usize = 57_467;

    /// 跑到遊戲中間
    fn playing(is_game_gear: bool) -> GgEmulator {
        let mut emu = GgEmulator::new();
        assert!(if is_game_gear { emu.load_rom(&busy()) } else { emu.load_rom_sms(&busy()) });
        emu.set_audio_sample_rate(48_000.0);
        for frame in 0..50 {
            emu.set_button(0, 3, frame % 7 == 0);
            emu.frame();
            emu.consume_audio_samples();
        }
        emu
    }

    #[test]
    fn neither_section_ever_changes() {
        // 位置寫死在這裡：只要動到，玩家以前的存檔就讀不回來
        let mut emu = playing(true);
        let cpu = &mut emu.cpu;
        (cpu.r, cpu.shadow) = ([3, 4, 5, 6, 7, 8, 2, 1, 17, 18, 19, 20], [11, 12, 13, 14, 15, 16, 10, 9]);
        (cpu.sp, cpu.pc, cpu.i, cpu.refresh, cpu.im) = (0x2221, 0x2423, 25, 26, 1);
        (cpu.iff1, cpu.iff2, cpu.halted) = (false, true, true);
        emu.ram[0] = 31;
        emu.ram[0x1FFF] = 32;
        emu.vdp.regs = [33, 0, 0, 0, 0, 0, 0, 0, 0, 0, 34];
        (emu.vdp.status, emu.vdp.line_counter, emu.vdp.live.irq) = (35, 36, true);
        (emu.vdp.vram[0], emu.vdp.vram[0x3FFF], emu.vdp.cram[0], emu.vdp.cram[63]) = (37, 38, 39, 40);
        (emu.cartridge.page, emu.cartridge.ram_control) = ([41, 42, 43], 44);
        (emu.cartridge.ram[0], emu.cartridge.ram[0x7FFF]) = (45, 46);
        let bytes = emu.export_state_binary();
        assert_eq!(bytes[..5], *b"GGSW\x01");
        let registers: Vec<u8> = (1..=16).chain([17, 18, 19, 20, 0x21, 0x22, 0x23, 0x24, 25, 26, 0, 1, 1, 1]).collect();
        // IX、IY 是低位元組在前
        let registers = [&registers[..16], &[18, 17, 20, 19], &registers[20..]].concat();
        assert_eq!(bytes[5..35], registers);
        assert_eq!([bytes[35], bytes[8226], bytes[8227], bytes[8237]], [31, 32, 33, 34]);
        assert_eq!(bytes[8238..8242], [35, 192, 36, 1]);
        assert_eq!([bytes[8242], bytes[24_625], bytes[24_626], bytes[24_689]], [37, 38, 39, 40]);
        assert_eq!(bytes[24_690..24_698], [41, 42, 43, 44, 0x00, 0x80, 0, 0]);
        assert_eq!([bytes[24_698], bytes[57_465], bytes[57_466]], [45, 46, 1]);
        assert_eq!(bytes[FIRST..FIRST + 4], *b"EXCT");
        // 第二段連標記、長度和總和一起算
        assert_eq!(bytes.len(), FIRST + 288);
    }

    #[test]
    fn playing_on_from_a_save_is_identical() {
        // 倒帶和連線靠這個：放進另一台全新的主機，畫面、聲音和之後的存檔都要一模一樣
        for is_game_gear in [true, false] {
            let mut original = playing(is_game_gear);
            let mut copy = GgEmulator::new();
            assert!(if is_game_gear { copy.load_rom(&busy()) } else { copy.load_rom_sms(&busy()) });
            copy.set_audio_sample_rate(48_000.0);
            let save = original.export_state_binary();
            assert!(copy.import_state_binary(&save));
            assert!(copy.export_state_binary() == save);
            for frame in 0..60 {
                for emu in [&mut original, &mut copy] {
                    emu.consume_audio_samples();
                    emu.set_button(0, 3, frame % 5 == 0);
                    emu.set_button(0, 6, frame % 3 == 0);
                    emu.frame();
                }
                assert!(original.vdp.frame == copy.vdp.frame, "第 {frame} 格的畫面");
                assert!(original.psg.output() == copy.psg.output() && !copy.psg.output().is_empty(), "第 {frame} 格的聲音");
                assert!(original.export_state_binary() == copy.export_state_binary(), "第 {frame} 格的狀態");
            }
            // 畫面真的有在動，不是兩邊都一片黑
            assert!(copy.vdp.frame.iter().any(|&color| color != copy.vdp.frame[0]));
        }
    }

    #[test]
    fn saves_from_before_the_rewrite_still_open() {
        let original = playing(true);
        let mut old = original.export_state_binary();
        old.truncate(FIRST);
        // 舊的核心存檔時，下一條要跑的是第 193 條線
        old[8239] = 193;
        let mut emu = GgEmulator::new();
        assert!(emu.load_rom(&busy()) && emu.import_state_binary(&old));
        assert_eq!((emu.time, emu.vdp.live.line, emu.vdp.live.next_line), (228, 193, 456));
        assert_eq!((emu.cpu.pc, emu.cpu.sp, &emu.ram), (original.cpu.pc, original.cpu.sp, &original.ram));
        assert!(emu.vdp.vram == original.vdp.vram && emu.vdp.cram == original.vdp.cram);
        // 沒有聲音的狀態，先靜下來，遊戲再寫就有了
        let count = emu.ram[2];
        for _ in 0..3 { emu.frame(); }
        assert!(emu.ram[2] != count && emu.psg.output().iter().any(|v| v.abs() > 0.01));
        assert!(emu.vdp.frame.iter().any(|&color| color != emu.vdp.frame[0]));
    }

    #[test]
    fn a_damaged_second_section_is_ignored() {
        let save = playing(true).export_state_binary();
        let open = |bytes: &[u8]| {
            let mut emu = GgEmulator::new();
            emu.set_audio_sample_rate(48_000.0);
            assert!(emu.load_rom(&busy()) && emu.import_state_binary(bytes));
            emu.export_state_binary()
        };
        let first_only = open(&save[..FIRST]);
        assert!(open(&save) == save && first_only != save);
        // 壞掉一個位元、少一截，都當作沒有第二段
        let mut bad = save.clone();
        bad[FIRST + 40] ^= 0x10;
        assert!(open(&bad) == first_only && open(&save[..save.len() - 1]) == first_only);
        // 連線時的狀態是別人送來的：總和對、內容卻不可能出現，也不能讓遊戲停掉
        let mut emu = playing(true);
        for at in FIRST + 12..save.len() {
            for value in [0x7F, 0xFF] {
                let mut forged = save.clone();
                forged[at] = value;
                // 測試遊戲的計數器歸零，接下來寫的聲音就要靠存檔裡記的「上次寫哪個暫存器」
                forged[35 + 2] = 0;
                let sum = checksum(&forged[FIRST + 12..]);
                forged[FIRST + 8..FIRST + 12].copy_from_slice(&sum.to_le_bytes());
                assert!(emu.import_state_binary(&forged));
                emu.frame();
                emu.consume_audio_samples();
            }
        }
        // 第一段就不完整的話整個不讀，原本的遊戲不受影響
        let mut emu = playing(true);
        let before = emu.export_state_binary();
        assert!(!emu.import_state_binary(&save[..FIRST - 2]) && !emu.import_state_binary(b"GGSW\x02"));
        assert!(emu.export_state_binary() == before);
        // 文字格式是同一份內容
        assert!(emu.import_save_state(&playing(false).export_save_state()) && !emu.import_save_state("4g"));
    }
}
