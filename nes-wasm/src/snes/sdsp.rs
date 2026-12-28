// ============================================================
// S-DSP：超任的音效晶片
// ============================================================
// 每 32 個時脈產生一組左右聲道的取樣（約每秒 32040 組）。真的晶片把八個聲道的工作錯開，
// 塞進這 32 個時脈裡：每個聲道分 9 步，迴音、雜訊和共用設定也各有固定的時間。
// 這裡照同樣的順序一步一步做，遊戲在取樣中途改設定時，聽到的結果才會和真機一樣。
//
// 聲音全程用 16 位元（BRR 解出來的 15 位元值乘 2），所以音量和溢位的樣子都和真機相同。
// ============================================================

use serde::{Deserialize, Serialize};
use serde_big_array::BigArray;

/// 音效晶片用的 64 KB 記憶體，和音效處理器共用
pub type SoundRam = [u8; 0x10000];

/// 高斯插值係數：取樣點之間的平滑曲線，燒在晶片裡
static GAUSS: [i16; 512] = [
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2,
    2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5,
    6, 6, 6, 6, 7, 7, 7, 8, 8, 8, 9, 9, 9, 10, 10, 10,
    11, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 15, 16, 16, 17, 17,
    18, 19, 19, 20, 20, 21, 21, 22, 23, 23, 24, 24, 25, 26, 27, 27,
    28, 29, 29, 30, 31, 32, 32, 33, 34, 35, 36, 36, 37, 38, 39, 40,
    41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56,
    58, 59, 60, 61, 62, 64, 65, 66, 67, 69, 70, 71, 73, 74, 76, 77,
    78, 80, 81, 83, 84, 86, 87, 89, 90, 92, 94, 95, 97, 99, 100, 102,
    104, 106, 107, 109, 111, 113, 115, 117, 118, 120, 122, 124, 126, 128, 130, 132,
    134, 137, 139, 141, 143, 145, 147, 150, 152, 154, 156, 159, 161, 163, 166, 168,
    171, 173, 175, 178, 180, 183, 186, 188, 191, 193, 196, 199, 201, 204, 207, 210,
    212, 215, 218, 221, 224, 227, 230, 233, 236, 239, 242, 245, 248, 251, 254, 257,
    260, 263, 267, 270, 273, 276, 280, 283, 286, 290, 293, 297, 300, 304, 307, 311,
    314, 318, 321, 325, 328, 332, 336, 339, 343, 347, 351, 354, 358, 362, 366, 370,
    374, 378, 381, 385, 389, 393, 397, 401, 405, 410, 414, 418, 422, 426, 430, 434,
    439, 443, 447, 451, 456, 460, 464, 469, 473, 477, 482, 486, 491, 495, 499, 504,
    508, 513, 517, 522, 527, 531, 536, 540, 545, 550, 554, 559, 563, 568, 573, 577,
    582, 587, 592, 596, 601, 606, 611, 615, 620, 625, 630, 635, 640, 644, 649, 654,
    659, 664, 669, 674, 678, 683, 688, 693, 698, 703, 708, 713, 718, 723, 728, 732,
    737, 742, 747, 752, 757, 762, 767, 772, 777, 782, 787, 792, 797, 802, 806, 811,
    816, 821, 826, 831, 836, 841, 846, 851, 855, 860, 865, 870, 875, 880, 884, 889,
    894, 899, 904, 908, 913, 918, 923, 927, 932, 937, 941, 946, 951, 955, 960, 965,
    969, 974, 978, 983, 988, 992, 997, 1001, 1005, 1010, 1014, 1019, 1023, 1027, 1032, 1036,
    1040, 1045, 1049, 1053, 1057, 1061, 1066, 1070, 1074, 1078, 1082, 1086, 1090, 1094, 1098, 1102,
    1106, 1109, 1113, 1117, 1121, 1125, 1128, 1132, 1136, 1139, 1143, 1146, 1150, 1153, 1157, 1160,
    1164, 1167, 1170, 1174, 1177, 1180, 1183, 1186, 1190, 1193, 1196, 1199, 1202, 1205, 1207, 1210,
    1213, 1216, 1219, 1221, 1224, 1227, 1229, 1232, 1234, 1237, 1239, 1241, 1244, 1246, 1248, 1251,
    1253, 1255, 1257, 1259, 1261, 1263, 1265, 1267, 1269, 1270, 1272, 1274, 1275, 1277, 1279, 1280,
    1282, 1283, 1284, 1286, 1287, 1288, 1290, 1291, 1292, 1293, 1294, 1295, 1296, 1297, 1297, 1298,
    1299, 1300, 1300, 1301, 1302, 1302, 1303, 1303, 1303, 1304, 1304, 1304, 1304, 1304, 1305, 1305,
];

/// 包絡和雜訊共用一個倒數計數器，32 種速度各在它走到固定位置時動一次。
pub(crate) const COUNTER_RANGE: i32 = 30_720;
const RATE_PERIOD: [i32; 32] = [
    COUNTER_RANGE + 1, 2048, 1536, 1280, 1024, 768, 640, 512,
    384, 320, 256, 192, 160, 128, 96, 80,
    64, 48, 40, 32, 24, 20, 16, 12,
    10, 8, 6, 5, 4, 3, 2, 1,
];
const RATE_OFFSET: [i32; 32] = [
    1, 0, 1040, 536, 0, 1040, 536, 0,
    1040, 536, 0, 1040, 536, 0, 1040, 536,
    0, 1040, 536, 0, 1040, 536, 0, 1040,
    536, 0, 1040, 536, 0, 1040, 0, 0,
];

// 聲道暫存器（位址的高四位是聲道編號）
const VOL_L: usize = 0;
const PITCH_L: usize = 2;
const PITCH_H: usize = 3;
const SRCN: usize = 4;
const ADSR1: usize = 5;
const ADSR2: usize = 6;
const GAIN: usize = 7;
const ENVX: usize = 8;
const OUTX: usize = 9;
// 共用暫存器
const MVOL_L: usize = 0x0C;
const EVOL_L: usize = 0x2C;
const KON: usize = 0x4C;
const KOFF: usize = 0x5C;
pub(crate) const FLG: usize = 0x6C;
const ENDX: usize = 0x7C;
const EFB: usize = 0x0D;
const PMON: usize = 0x2D;
const NON: usize = 0x3D;
const EON: usize = 0x4D;
const DIR: usize = 0x5D;
pub(crate) const ESA: usize = 0x6D;
const EDL: usize = 0x7D;
const FIR: usize = 0x0F;

/// 一個 BRR 區塊：1 個位元組的標頭加 8 個位元組的資料
const BRR_BLOCK: u8 = 9;

#[derive(Clone, Copy, PartialEq, Debug, Serialize, Deserialize)]
pub enum Stage {
    Release,
    Attack,
    Decay,
    Sustain,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub struct Voice {
    /// 解好的 12 個取樣，存兩份，讀的時候就不必繞回開頭
    pub(crate) samples: [i16; 24],
    /// 下一組（4 個）取樣要放的位置：0、4、8
    pub(crate) write_at: u8,
    /// 目前播到哪裡，從最舊的取樣算起；0x1000 是一個取樣
    pub(crate) position: i32,
    pub(crate) block: u16,
    /// 上一個區塊（轉成舊存檔格式時要退回去）
    pub(crate) last_block: u16,
    /// 在區塊裡的位置（1、3、5、7）
    pub(crate) offset: u8,
    /// 開始發聲前的準備，從 5 倒數到 0
    pub(crate) start_delay: u8,
    pub(crate) stage: Stage,
    pub(crate) envelope: i32,
    /// 上一次算出來、還沒決定要不要採用的包絡（「彎曲上升」模式看的是這個）
    pub(crate) next_envelope: i32,
    pub(crate) envx: u8,
}

impl Voice {
    pub(crate) const NEW: Voice = Voice {
        samples: [0; 24], write_at: 0, position: 0, block: 0, last_block: 0, offset: 1, start_delay: 0,
        stage: Stage::Release, envelope: 0, next_envelope: 0, envx: 0,
    };

    /// 區塊用完了就換下一個；標頭說結束的話回到循環點。回傳有沒有碰到結尾。
    #[inline(always)]
    pub(crate) fn finish_block(&mut self, header: u8, loop_point: u16) -> bool {
        if self.offset < BRR_BLOCK {
            return false;
        }
        self.offset = 1;
        self.last_block = self.block;
        let ended = header & 1 != 0;
        self.block = if ended { loop_point } else { self.block.wrapping_add(BRR_BLOCK as u16) };
        ended
    }

    /// 解出下一組取樣（轉換舊存檔時用；平常播放時標頭和資料是分開兩個時脈讀的）
    pub(crate) fn decode_group(&mut self, loop_point: u16, ram: &SoundRam) {
        let header = ram[self.block as usize];
        let byte = ram[self.block.wrapping_add(self.offset as u16) as usize];
        decode(self, header, byte, ram);
        self.offset += 2;
        self.finish_block(header, loop_point);
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Sdsp {
    #[serde(with = "BigArray")]
    pub(crate) regs: [u8; 128],
    pub(crate) voices: [Voice; 8],
    /// 下一個要做的時脈（0–31）
    pub(crate) step: u8,

    // 發聲與停止：每兩個取樣才看一次
    pub(super) second_sample: bool,
    pub(crate) pending_kon: u8,
    pub(super) kon: u8,
    pub(super) koff: u8,

    pub(crate) counter: i32,
    pub(crate) noise: i32,

    // 迴音
    pub(crate) echo_offset: u16,
    pub(crate) echo_length: u16,
    pub(crate) echo_history: [[i16; 2]; 8],
    pub(crate) echo_newest: u8,
    pub(super) echo_address: u16,
    pub(super) echo_flags: u8,
    pub(super) echo_page: u8,
    pub(super) echo_in: [i32; 2],
    pub(super) echo_out: [i32; 2],
    pub(super) main_out: [i32; 2],

    // 提早幾個時脈讀好、晚一點才用的值
    pub(super) pitch_mod: u8,
    pub(super) noise_on: u8,
    pub(super) echo_on: u8,
    pub(super) directory: u8,
    pub(super) source: u8,
    pub(super) entry: u16,
    pub(super) next_block: u16,
    pub(super) adsr: u8,
    pub(super) pitch: i32,
    pub(super) header: u8,
    pub(super) byte: u8,
    pub(super) output: i32,
    pub(super) looped: u8,

    // 這三個暫存器是晶片自己寫的，會先放在這裡一會兒才出現
    pub(super) endx: u8,
    pub(super) envx: u8,
    pub(super) outx: u8,

    /// 除錯用：不出聲的聲道
    #[serde(skip)]
    pub(crate) muted: u8,
    /// 讀到舊存檔、還不知道迴音區塊在哪裡：遊戲重新指定之前先不寫，免得蓋掉音效程式。
    pub(crate) echo_unplaced: bool,
}

#[inline(always)]
fn clamp16(v: i32) -> i32 {
    if v as i16 as i32 == v { v } else { (v >> 31) ^ 0x7FFF }
}

#[inline(always)]
fn word(ram: &SoundRam, addr: u16) -> u16 {
    u16::from_le_bytes([ram[addr as usize], ram[addr.wrapping_add(1) as usize]])
}

impl Sdsp {
    pub fn new() -> Self {
        let mut dsp = Sdsp {
            regs: [0; 128],
            voices: [Voice::NEW; 8],
            step: 0,
            second_sample: true, pending_kon: 0, kon: 0, koff: 0,
            counter: 0,
            noise: 0x4000,
            echo_offset: 0, echo_length: 0, echo_history: [[0; 2]; 8], echo_newest: 0,
            echo_address: 0, echo_flags: 0, echo_page: 0, echo_in: [0; 2], echo_out: [0; 2], main_out: [0; 2],
            pitch_mod: 0, noise_on: 0, echo_on: 0, directory: 0, source: 0, entry: 0, next_block: 0, adsr: 0, pitch: 0, header: 0, byte: 0, output: 0, looped: 0,
            endx: 0, envx: 0, outx: 0,
            muted: 0,
            echo_unplaced: false,
        };
        dsp.regs[FLG] = 0xE0;
        dsp
    }

    /// 存檔有可能壞掉：會拿來當陣列索引的值超出範圍，就不能用。
    pub fn is_sane(&self) -> bool {
        self.step < 32
            && self.echo_newest < 8
            && (0..COUNTER_RANGE).contains(&self.counter)
            && self.voices.iter().all(|v| {
                matches!(v.write_at, 0 | 4 | 8) && v.offset < BRR_BLOCK && (0..0x8000).contains(&v.position)
            })
    }

    /// 補上「提早讀好」的那些值，讓晶片可以從時脈 0 接著跑（轉換舊存檔時用）
    pub(crate) fn read_ahead(&mut self) {
        self.pitch_mod = self.regs[PMON] & 0xFE;
        self.noise_on = self.regs[NON];
        self.echo_on = self.regs[EON];
        self.koff = self.regs[KOFF];
        self.echo_flags = self.regs[FLG];
        self.echo_page = self.regs[ESA];
        self.directory = self.regs[DIR];
        self.source = self.reg(1, SRCN);
        self.v1(2);
        // 第 0 個聲道的左聲道在時脈 31 就先混進去了
        let first = &self.voices[0];
        let output = if self.noise_on & 1 != 0 { (self.noise << 1) as i16 as i32 } else { interpolate(first) };
        self.output = ((output * first.envelope) >> 11) & !1;
        self.mix(0, 0);
    }

    pub(crate) fn loop_point(&self, voice: usize, ram: &SoundRam) -> u16 {
        word(ram, ((self.regs[DIR] as u16) << 8).wrapping_add((self.reg(voice, SRCN) as u16) << 2).wrapping_add(2))
    }

    /// 除錯用
    pub fn describe(&self) -> String {
        let r = &self.regs;
        let mut out = format!(
            "MVOL={},{} EVOL={},{} KON={:02X} KOFF={:02X} FLG={:02X} ENDX={:02X}\nNON={:02X} PMON={:02X} EON={:02X} DIR={:02X} ESA={:02X} EDL={:02X} EFB={}\n",
            r[MVOL_L] as i8, r[MVOL_L + 16] as i8, r[EVOL_L] as i8, r[EVOL_L + 16] as i8, r[KON], r[KOFF], r[FLG], r[ENDX],
            r[NON], r[PMON], r[EON], r[DIR], r[ESA], r[EDL], r[EFB] as i8,
        );
        for (i, v) in self.voices.iter().enumerate() {
            let r = &r[i << 4..][..10];
            out += &format!(
                "V{i}: vol={},{} pitch={:02X}{:02X} src={:02X} adsr={:02X}{:02X} gain={:02X} env={:03X} {:?} block={:04X}\n",
                r[0] as i8, r[1] as i8, r[3], r[2], r[4], r[5], r[6], r[7], v.envelope, v.stage, v.block,
            );
        }
        out
    }

    pub fn read(&self, addr: u8) -> u8 {
        self.regs[(addr & 0x7F) as usize]
    }

    pub fn write(&mut self, addr: u8, value: u8) {
        let addr = (addr & 0x7F) as usize;
        self.regs[addr] = value;
        match addr & 0x0F {
            ENVX => self.envx = value,
            OUTX => self.outx = value,
            0x0C if addr == KON => self.pending_kon = value,
            // 寫什麼都一樣是清掉
            0x0C if addr == ENDX => {
                self.endx = 0;
                self.regs[ENDX] = 0;
            }
            0x0D if addr == ESA => self.echo_unplaced = false,
            _ => {}
        }
    }

    /// 往前跑幾個時脈；算好的取樣（左、右）接到 out 後面。
    pub fn run(&mut self, mut clocks: u32, ram: &mut SoundRam, out: &mut Vec<i16>) {
        while clocks > 0 {
            if self.step == 0 && clocks >= 32 {
                self.whole_sample(ram, out);
                clocks -= 32;
            } else {
                self.clock(self.step, ram, out);
                self.step = (self.step + 1) & 31;
                clocks -= 1;
            }
        }
    }

    fn whole_sample(&mut self, ram: &mut SoundRam, out: &mut Vec<i16>) {
        for step in 0..32 {
            self.clock(step, ram, out);
        }
    }

    /// 32 個時脈各做哪些事。聲道 v 的 9 步記作 v1–v9。
    #[inline(always)]
    fn clock(&mut self, step: u8, ram: &mut SoundRam, out: &mut Vec<i16>) {
        match step {
            0 => { self.v5(0); self.v2(1, ram); }
            1 => { self.v6(); self.v3(1, ram); }
            2 | 5 | 8 | 11 | 14 => {
                let v = (step as usize - 2) / 3;
                self.v7(v); self.v1(v + 3); self.v4(v + 1, ram);
            }
            3 | 6 | 9 | 12 | 15 | 18 => {
                let v = (step as usize - 3) / 3;
                self.v8(v); self.v5(v + 1); self.v2(v + 2, ram);
            }
            4 | 7 | 10 | 13 | 16 | 19 => {
                let v = (step as usize - 4) / 3;
                self.v9(v); self.v6(); self.v3(v + 2, ram);
            }
            17 => { self.v1(0); self.v7(5); self.v4(6, ram); }
            20 => { self.v1(1); self.v7(6); self.v4(7, ram); }
            21 => { self.v8(6); self.v5(7); self.v2(0, ram); }
            22 => { self.v3_pitch(0); self.v9(6); self.v6(); self.echo22(ram); }
            23 => { self.v7(7); self.echo23(ram); }
            24 => { self.v8(7); self.echo24(); }
            25 => { self.v3_fetch(0, ram); self.v9(7); self.echo25(); }
            26 => self.echo26(),
            27 => {
                // 聲道 0 沒有前一個聲道，不能用音高調變
                self.pitch_mod = self.regs[PMON] & 0xFE;
                self.echo27(out);
            }
            28 => {
                self.noise_on = self.regs[NON];
                self.echo_on = self.regs[EON];
                self.directory = self.regs[DIR];
                self.echo_flags = self.regs[FLG];
            }
            29 => {
                self.second_sample = !self.second_sample;
                if self.second_sample {
                    self.pending_kon &= !self.kon;
                }
                self.echo29(ram);
            }
            30 => {
                if self.second_sample {
                    self.kon = self.pending_kon;
                    self.koff = self.regs[KOFF] | self.muted;
                }
                self.count();
                self.v3_output(0);
                self.echo_write(1, ram);
            }
            _ => { self.v4(0, ram); self.v1(2); }
        }
    }

    // === 計數器與雜訊 ===

    fn count(&mut self) {
        self.counter -= 1;
        if self.counter < 0 {
            self.counter = COUNTER_RANGE - 1;
        }
        if self.fires(self.regs[FLG] & 0x1F) {
            let feedback = (self.noise << 13) ^ (self.noise << 14);
            self.noise = (feedback & 0x4000) ^ (self.noise >> 1);
        }
    }

    #[inline(always)]
    pub(crate) fn fires_at(counter: i32, rate: u8) -> bool {
        (counter + RATE_OFFSET[rate as usize & 31]) % RATE_PERIOD[rate as usize & 31] == 0
    }

    #[inline(always)]
    fn fires(&self, rate: u8) -> bool {
        Self::fires_at(self.counter, rate)
    }

    // === 聲道的 9 步 ===

    #[inline(always)]
    fn reg(&self, voice: usize, reg: usize) -> u8 {
        self.regs[((voice & 7) << 4) | reg]
    }

    /// 音色編號要早一步讀，位址在下一個聲道的第 1 步才算好
    #[inline(always)]
    fn v1(&mut self, voice: usize) {
        self.entry = ((self.directory as u16) << 8).wrapping_add((self.source as u16) << 2);
        self.source = self.reg(voice, SRCN);
    }

    /// 讀音色的起點；已經在播的話改讀循環點
    #[inline(always)]
    fn v2(&mut self, voice: usize, ram: &SoundRam) {
        let looping = if self.voices[voice & 7].start_delay == 0 { 2 } else { 0 };
        self.next_block = word(ram, self.entry.wrapping_add(looping));
        self.adsr = self.reg(voice, ADSR1);
        self.pitch = self.reg(voice, PITCH_L) as i32;
    }

    #[inline(always)]
    fn v3(&mut self, voice: usize, ram: &SoundRam) {
        self.v3_pitch(voice);
        self.v3_fetch(voice, ram);
        self.v3_output(voice);
    }

    #[inline(always)]
    fn v3_pitch(&mut self, voice: usize) {
        self.pitch += ((self.reg(voice, PITCH_H) & 0x3F) as i32) << 8;
    }

    #[inline(always)]
    fn v3_fetch(&mut self, voice: usize, ram: &SoundRam) {
        let v = &self.voices[voice & 7];
        self.byte = ram[v.block.wrapping_add(v.offset as u16) as usize];
        self.header = ram[v.block as usize];
    }

    fn v3_output(&mut self, voice: usize) {
        let bit = 1u8 << (voice & 7);
        if self.pitch_mod & bit != 0 {
            self.pitch += ((self.output >> 5) * self.pitch) >> 10;
        }

        let v = &mut self.voices[voice & 7];
        if v.start_delay != 0 {
            if v.start_delay == 5 {
                v.block = self.next_block;
                v.last_block = v.block;
                v.offset = 1;
                v.write_at = 0;
                self.header = 0;
            }
            v.envelope = 0;
            v.next_envelope = 0;
            v.position = 0;
            v.start_delay -= 1;
            // 最後三個取樣的時間用來先解好 12 個取樣
            if v.start_delay & 3 != 0 {
                v.position = 0x4000;
            }
            self.pitch = 0;
        }

        let mut output = interpolate(v);
        if self.noise_on & bit != 0 {
            output = (self.noise << 1) as i16 as i32;
        }
        self.output = ((output * v.envelope) >> 11) & !1;
        v.envx = (v.envelope >> 4) as u8;

        // 音色播完了，或是整顆晶片被重設：馬上沒聲音
        if self.regs[FLG] & 0x80 != 0 || self.header & 3 == 1 {
            v.stage = Stage::Release;
            v.envelope = 0;
        }
        if self.second_sample {
            if self.koff & bit != 0 {
                v.stage = Stage::Release;
            }
            if self.kon & bit != 0 {
                v.start_delay = 5;
                v.stage = Stage::Attack;
            }
        }
        if v.start_delay == 0 {
            self.run_envelope(voice & 7);
        }
    }

    #[inline(always)]
    fn v4(&mut self, voice: usize, ram: &SoundRam) {
        self.looped = 0;
        let v = &mut self.voices[voice & 7];
        if v.position >= 0x4000 {
            decode(v, self.header, self.byte, ram);
            v.offset += 2;
            if v.finish_block(self.header, self.next_block) {
                self.looped = 1 << (voice & 7);
            }
        }
        v.position = ((v.position & 0x3FFF) + self.pitch).min(0x7FFF);
        self.mix(voice, 0);
    }

    #[inline(always)]
    fn v5(&mut self, voice: usize) {
        self.mix(voice, 1);
        let mut endx = self.regs[ENDX] | self.looped;
        if self.voices[voice & 7].start_delay == 5 {
            endx &= !(1 << (voice & 7));
        }
        self.endx = endx;
    }

    #[inline(always)]
    fn v6(&mut self) {
        self.outx = (self.output >> 8) as u8;
    }

    #[inline(always)]
    fn v7(&mut self, voice: usize) {
        self.regs[ENDX] = self.endx;
        self.envx = self.voices[voice & 7].envx;
    }

    #[inline(always)]
    fn v8(&mut self, voice: usize) {
        self.regs[((voice & 7) << 4) | OUTX] = self.outx;
    }

    #[inline(always)]
    fn v9(&mut self, voice: usize) {
        self.regs[((voice & 7) << 4) | ENVX] = self.envx;
    }

    #[inline(always)]
    fn mix(&mut self, voice: usize, side: usize) {
        let amount = (self.output * self.reg(voice, VOL_L + side) as i8 as i32) >> 7;
        self.main_out[side] = clamp16(self.main_out[side] + amount);
        if self.echo_on & (1 << (voice & 7)) != 0 {
            self.echo_out[side] = clamp16(self.echo_out[side] + amount);
        }
    }

    fn run_envelope(&mut self, voice: usize) {
        let v = &self.voices[voice];
        let mut level = v.envelope;
        let mut stage = v.stage;
        if stage == Stage::Release {
            self.voices[voice].envelope = (level - 8).max(0);
            return;
        }

        let rate;
        let setting;
        if self.adsr & 0x80 != 0 {
            setting = self.reg(voice, ADSR2);
            if stage == Stage::Attack {
                rate = (self.adsr & 0x0F) * 2 + 1;
                level += if rate < 31 { 0x20 } else { 0x400 };
            } else {
                level -= 1;
                level -= level >> 8;
                rate = if stage == Stage::Decay { ((self.adsr >> 3) & 0x0E) + 0x10 } else { setting & 0x1F };
            }
        } else {
            setting = self.reg(voice, GAIN);
            let mode = setting >> 5;
            if mode < 4 {
                level = setting as i32 * 0x10;
                rate = 31;
            } else {
                rate = setting & 0x1F;
                match mode {
                    4 => level -= 0x20,
                    5 => { level -= 1; level -= level >> 8; }
                    6 => level += 0x20,
                    // 彎曲上升：前四分之三走快一點
                    _ => level += if (v.next_envelope as u32) < 0x600 { 0x20 } else { 0x08 },
                }
            }
        }

        if stage == Stage::Decay && level >> 8 == (setting >> 5) as i32 {
            stage = Stage::Sustain;
        }
        let next = level;
        if !(0..=0x7FF).contains(&level) {
            level = if level < 0 { 0 } else { 0x7FF };
            if stage == Stage::Attack {
                stage = Stage::Decay;
            }
        }
        let fires = self.fires(rate);
        let v = &mut self.voices[voice];
        v.stage = stage;
        v.next_envelope = next;
        if fires {
            v.envelope = level;
        }
    }

    // === 迴音 ===

    #[inline(always)]
    fn echo_read(&mut self, side: usize, ram: &SoundRam) {
        let sample = word(ram, self.echo_address.wrapping_add(side as u16 * 2)) as i16;
        self.echo_history[self.echo_newest as usize & 7][side] = sample >> 1;
    }

    /// 第幾個 FIR 係數乘上那麼久以前的取樣（0 最舊、7 最新）
    #[inline(always)]
    fn fir(&self, tap: usize, side: usize) -> i32 {
        let sample = self.echo_history[(self.echo_newest as usize + 1 + tap) & 7][side] as i32;
        (sample * self.regs[FIR + (tap << 4)] as i8 as i32) >> 6
    }

    fn echo22(&mut self, ram: &SoundRam) {
        self.echo_newest = (self.echo_newest + 1) & 7;
        self.echo_address = ((self.echo_page as u16) << 8).wrapping_add(self.echo_offset);
        self.echo_read(0, ram);
        self.echo_in = [self.fir(0, 0), self.fir(0, 1)];
    }

    fn echo23(&mut self, ram: &SoundRam) {
        for side in 0..2 {
            self.echo_in[side] += self.fir(1, side) + self.fir(2, side);
        }
        self.echo_read(1, ram);
    }

    fn echo24(&mut self) {
        for side in 0..2 {
            self.echo_in[side] += self.fir(3, side) + self.fir(4, side) + self.fir(5, side);
        }
    }

    /// 前七個相加溢位時會繞回去，只有加最後一個時才會停在最大值
    fn echo25(&mut self) {
        for side in 0..2 {
            let sum = (self.echo_in[side] + self.fir(6, side)) as i16 as i32;
            self.echo_in[side] = clamp16(sum + self.fir(7, side) as i16 as i32) & !1;
        }
    }

    #[inline(always)]
    fn final_output(&self, side: usize) -> i32 {
        let main = (self.main_out[side] * self.regs[MVOL_L + (side << 4)] as i8 as i32) >> 7;
        let echo = (self.echo_in[side] * self.regs[EVOL_L + (side << 4)] as i8 as i32) >> 7;
        clamp16(main as i16 as i32 + echo as i16 as i32)
    }

    fn echo26(&mut self) {
        self.main_out[0] = self.final_output(0);
        for side in 0..2 {
            let feedback = (self.echo_in[side] * self.regs[EFB] as i8 as i32) >> 7;
            self.echo_out[side] = clamp16(self.echo_out[side] + feedback as i16 as i32) & !1;
        }
    }

    fn echo27(&mut self, out: &mut Vec<i16>) {
        let (mut left, mut right) = (self.main_out[0], self.final_output(1));
        self.main_out = [0; 2];
        if self.regs[FLG] & 0x40 != 0 {
            (left, right) = (0, 0);
        }
        out.push(left as i16);
        out.push(right as i16);
    }

    fn echo29(&mut self, ram: &mut SoundRam) {
        self.echo_page = self.regs[ESA];
        // 長度只在繞回開頭時才換成新的
        if self.echo_offset == 0 {
            self.echo_length = ((self.regs[EDL] & 0x0F) as u16) << 11;
        }
        self.echo_offset += 4;
        if self.echo_offset >= self.echo_length {
            self.echo_offset = 0;
        }
        self.echo_write(0, ram);
        self.echo_flags = self.regs[FLG];
    }

    #[inline(always)]
    fn echo_write(&mut self, side: usize, ram: &mut SoundRam) {
        if self.echo_flags & 0x20 == 0 && !self.echo_unplaced {
            let at = self.echo_address.wrapping_add(side as u16 * 2);
            let [low, high] = (self.echo_out[side] as i16).to_le_bytes();
            ram[at as usize] = low;
            ram[at.wrapping_add(1) as usize] = high;
        }
        self.echo_out[side] = 0;
    }
}

/// 在四個取樣之間平滑地取一點
#[inline(always)]
fn interpolate(v: &Voice) -> i32 {
    let fraction = (v.position >> 4) as usize & 0xFF;
    let at = ((v.position >> 12) as usize & 7) + (v.write_at as usize & 12);
    let taps: &[i16] = &v.samples[at..at + 4];
    let part = |sample: usize, factor: usize| (GAUSS[factor & 511] as i32 * taps[sample] as i32) >> 11;
    let sum = part(0, 255 - fraction) + part(1, 511 - fraction) + part(2, 256 + fraction);
    clamp16(sum as i16 as i32 + part(3, fraction)) & !1
}

/// 解出下一組 4 個取樣
#[inline(always)]
fn decode(v: &mut Voice, header: u8, first: u8, ram: &SoundRam) {
    let second = ram[v.block.wrapping_add(v.offset as u16 + 1) as usize];
    let mut nibbles = u16::from_be_bytes([first, second]);
    let shift = header >> 4;
    let at = v.write_at as usize & 12;
    v.write_at = if at == 8 { 0 } else { at as u8 + 4 };

    let mut before = v.samples[at + 11] as i32;
    let mut older = v.samples[at + 10] as i32;
    for i in at..at + 4 {
        let mut s = (nibbles as i16 >> 12) as i32;
        nibbles <<= 4;
        // 位移 13–15 不合規定，真機只剩下正負號
        s = if shift <= 12 { (s << shift) >> 1 } else if s < 0 { -0x800 } else { 0 };
        let p2 = older >> 1;
        match (header >> 2) & 3 {
            0 => {}
            1 => s += (before >> 1) + (-before >> 5),
            2 => s += before - p2 + (p2 >> 4) + ((before * -3) >> 6),
            _ => s += before - p2 + ((before * -13) >> 7) + ((p2 * 3) >> 4),
        }
        let s = (clamp16(s) << 1) as i16;
        v.samples[i] = s;
        v.samples[i + 12] = s;
        older = before;
        before = s as i32;
    }
}
