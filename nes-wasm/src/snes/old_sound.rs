// ============================================================
// 存檔裡「聲音」那一段的舊格式
// ============================================================
// 2026-12-27 以前的核心把整顆音效晶片照這裡的結構存進檔案。欄位和順序就是檔案格式，一個都不能改。
// 新的核心（sdsp.rs）用這裡轉換：讀得到以前的存檔，新存檔也照樣附上一份，舊核心才讀得到。
// 舊核心的聲音只有一半大小（少了最後一次乘 2），轉換時要補回來。
// ============================================================

use serde::{Deserialize, Serialize};
use serde_big_array::BigArray;

use super::sdsp::{Sdsp, SoundRam, Stage, Voice, COUNTER_RANGE};

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct DspVoice {
    src_addr: u16,
    brr_addr: u16,
    /// 最近 12 個取樣
    brr_buf: [i16; 12],
    buf_pos: usize,
    /// 這個區塊已經用掉幾個取樣（0–16）
    brr_block_offset: usize,
    pitch: u16,
    pitch_counter: u16,
    adsr1: u8,
    adsr2: u8,
    gain: u8,
    env_mode: Stage,
    env_level: i32,
    vol_l: i8,
    vol_r: i8,
    key_on: bool,
    key_off: bool,
    active: bool,
    brr_end: bool,
    output: i16,
    brr_old1: i32,
    brr_old2: i32,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct OldDsp {
    voices: [DspVoice; 8],
    #[serde(with = "BigArray")]
    regs: [u8; 128],
    mvol_l: i8,
    mvol_r: i8,
    evol_l: i8,
    evol_r: i8,
    kon: u8,
    koff: u8,
    flg: u8,
    esa: u8,
    edl: u8,
    efb: i8,
    fir: [i8; 8],
    dir: u8,
    pmon: u8,
    non: u8,
    eon: u8,
    endx: u8,
    /// 迴音走到第幾組取樣（每組 4 個位元組）
    echo_pos: usize,
    echo_length: usize,
    echo_hist_l: [i16; 8],
    echo_hist_r: [i16; 8],
    echo_hist_pos: usize,
    noise_lfsr: i16,
    counter: u32,
}

impl OldDsp {
    /// 存檔有可能壞掉：會拿來當陣列索引的值超出範圍，就不能用。
    pub(crate) fn is_sane(&self) -> bool {
        self.echo_hist_pos < 8 && self.voices.iter().all(|v| v.buf_pos < 12)
    }

    pub(crate) fn to_new(&self, ram: &SoundRam) -> Sdsp {
        let mut dsp = Sdsp::new();
        dsp.regs = self.regs;
        dsp.regs[0x7C] = self.endx;
        dsp.counter = (self.counter as i32).clamp(0, COUNTER_RANGE - 1);
        dsp.noise = self.noise_lfsr as i32 & 0x7FFF;
        dsp.echo_offset = (self.echo_pos * 4) as u16;
        dsp.echo_length = (self.echo_length & 0x7800) as u16;
        for i in 0..8 {
            dsp.echo_history[i] = [self.echo_hist_l[i], self.echo_hist_r[i]];
        }
        dsp.echo_newest = (self.echo_hist_pos as u8 + 7) & 7;
        dsp.echo_unplaced = self.esa == 0;
        for (i, old) in self.voices.iter().enumerate() {
            dsp.regs[i << 4 | 8] = (old.env_level >> 4) as u8;
            dsp.regs[i << 4 | 9] = (old.output >> 7) as u8;
            dsp.voices[i] = old.to_new(dsp.loop_point(i, ram), ram);
        }
        dsp.read_ahead();
        dsp
    }

    pub(crate) fn from_new(dsp: &Sdsp) -> Self {
        let r = &dsp.regs;
        OldDsp {
            voices: std::array::from_fn(|i| DspVoice::from_new(&dsp.voices[i], &r[i << 4..][..16])),
            regs: *r,
            mvol_l: r[0x0C] as i8, mvol_r: r[0x1C] as i8, evol_l: r[0x2C] as i8, evol_r: r[0x3C] as i8,
            kon: r[0x4C], koff: r[0x5C], flg: r[0x6C],
            esa: r[0x6D], edl: r[0x7D] & 15, efb: r[0x0D] as i8,
            fir: std::array::from_fn(|i| r[i << 4 | 0x0F] as i8),
            dir: r[0x5D], pmon: r[0x2D], non: r[0x3D], eon: r[0x4D], endx: r[0x7C],
            echo_pos: dsp.echo_offset as usize / 4,
            echo_length: (dsp.echo_length as usize).max(4),
            echo_hist_l: std::array::from_fn(|i| dsp.echo_history[i][0]),
            echo_hist_r: std::array::from_fn(|i| dsp.echo_history[i][1]),
            echo_hist_pos: (dsp.echo_newest as usize + 1) & 7,
            noise_lfsr: dsp.noise as i16,
            counter: dsp.counter as u32,
        }
    }
}

impl DspVoice {
    fn to_new(&self, loop_point: u16, ram: &SoundRam) -> Voice {
        let mut v = Voice { stage: self.env_mode, envelope: self.env_level.clamp(0, 0x7FF), ..Voice::NEW };
        if !self.active {
            v.stage = Stage::Release;
            v.envelope = 0;
        }
        v.next_envelope = v.envelope;
        v.envx = (v.envelope >> 4) as u8;

        // 新的一次解 4 個取樣，而且會先解好後面的：退回這一組的開頭，再往前解兩組。
        let used = self.brr_block_offset.min(16);
        let extra = used % 4;
        for i in 0..12 - extra {
            let sample = self.brr_buf[(self.buf_pos + i) % 12].saturating_mul(2);
            v.samples[extra + i] = sample;
            v.samples[extra + i + 12] = sample;
        }
        v.block = self.brr_addr;
        v.last_block = v.block;
        v.offset = 1 + (used / 4) as u8 * 2;
        v.finish_block(ram[v.block as usize], loop_point);
        v.decode_group(loop_point, ram);
        v.decode_group(loop_point, ram);
        v.position = (extra as i32) << 12 | (self.pitch_counter & 0xFFF) as i32;
        v
    }

    fn from_new(v: &Voice, regs: &[u8]) -> Self {
        let first = ((v.position >> 12) as usize & 7) + v.write_at as usize;
        let consumed: [i16; 12] = std::array::from_fn(|i| v.samples[(first + 4 + i) % 12] >> 1);
        // 新的多解了幾個還沒播的取樣，往回退
        let ahead = 8usize.saturating_sub((v.position >> 12) as usize & 7);
        let decoded = (v.offset as usize - 1) * 2;
        let (brr_addr, brr_block_offset) = if decoded >= ahead {
            (v.block, decoded - ahead)
        } else {
            (v.last_block, decoded + 16 - ahead)
        };
        DspVoice {
            src_addr: regs[4] as u16,
            brr_addr,
            brr_buf: consumed,
            buf_pos: 0,
            brr_block_offset,
            pitch: u16::from_le_bytes([regs[2], regs[3]]) & 0x3FFF,
            pitch_counter: (v.position & 0xFFF) as u16,
            adsr1: regs[5], adsr2: regs[6], gain: regs[7],
            env_mode: v.stage,
            env_level: v.envelope,
            vol_l: regs[0] as i8, vol_r: regs[1] as i8,
            key_on: false, key_off: false,
            active: v.envelope > 0 || v.stage != Stage::Release,
            brr_end: false,
            output: (regs[9] as i8 as i16) << 7,
            brr_old1: consumed[11] as i32,
            brr_old2: consumed[10] as i32,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_layout_never_changes() {
        let bytes = bincode::serialize(&OldDsp::from_new(&Sdsp::new())).unwrap();
        // 每個聲道 74 個位元組，加上 128 個暫存器和共用的部分
        assert_eq!(bytes.len(), 813);
    }

    #[test]
    fn a_playing_voice_continues_after_going_through_the_old_format() {
        // 一段三角波：循環播放，中途換成舊格式再換回來，聲音要接得上
        let mut ram: Box<SoundRam> = vec![0u8; 0x10000].into_boxed_slice().try_into().unwrap();
        ram[0x200..0x204].copy_from_slice(&[0x00, 0x03, 0x00, 0x03]);
        for (block, data) in [[0xB0, 0x01, 0x23, 0x45, 0x67, 0x76, 0x54, 0x32, 0x10], [0xB3, 0xFE, 0xDC, 0xBA, 0x98, 0x89, 0xAB, 0xCD, 0xEF]].iter().enumerate() {
            ram[0x300 + block * 9..][..9].copy_from_slice(data);
        }
        let mut dsp = Sdsp::new();
        for (register, value) in [(0x6C, 0x20), (0x0C, 0x7F), (0x1C, 0x7F), (0x5D, 0x02), (0x00, 0x7F), (0x01, 0x7F), (0x02, 0x00), (0x03, 0x05), (0x05, 0x8F), (0x06, 0xE0), (0x4C, 0x01)] {
            dsp.write(register, value);
        }
        let mut out = vec![];
        dsp.run(32 * 500, &mut ram, &mut out);
        assert!(out.iter().any(|s| s.abs() > 8000));

        for _ in 0..40 {
            let mut again = OldDsp::from_new(&dsp).to_new(&ram);
            let (mut a, mut b) = (vec![], vec![]);
            dsp.run(32 * 37, &mut ram, &mut a);
            again.run(32 * 37, &mut ram, &mut b);
            // 第一個取樣已經算到一半，只能很接近；後面要完全一樣
            assert!((a[0] as i32 - b[0] as i32).abs() < 700, "{} {}", a[0], b[0]);
            assert_eq!(a[2..], b[2..]);
        }
    }

    #[test]
    fn damaged_sound_state_is_recognised() {
        let mut old = OldDsp::from_new(&Sdsp::new());
        assert!(old.is_sane());
        old.echo_hist_pos = 8;
        assert!(!old.is_sane());
        old.echo_hist_pos = 0;
        old.voices[7].buf_pos = 12;
        assert!(!old.is_sane());
    }
}
