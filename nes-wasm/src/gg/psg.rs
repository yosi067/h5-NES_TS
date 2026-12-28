// ============================================================
// 聲音晶片（SN76489，做在畫面晶片裡的那一版）
// ============================================================
// 三個方波加一個雜訊，每 16 T 動一次。輸出是「有」和「沒有」，不是正負，所以遊戲把頻率設成最高，
// 再快速改音量，就能放出人聲；這版晶片頻率寫 0 和寫 1 一樣，不會變成沒聲音。
//
// 這裡不是每一步都算，只記每個聲道下一次翻面的時間，翻的時候把音量的變化交給 synth.rs。
// ============================================================

use serde::{Deserialize, Serialize};

use super::synth::{Pending, Synth};
use super::vdp::FRAME;

/// 晶片走一步是幾個 T
const STEP: i32 = 16;
/// 一個聲道最大聲的時候高低差多少
const LOUDEST: f32 = 0.5;
/// 外面沒有來拿聲音的話，最多積這麼多
const LONGEST_QUEUE: usize = 8192;
const NOISE: usize = 3;

/// 晶片的完整狀態。欄位和順序就是存檔格式，不能改。
#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Chip {
    /// 三個方波的頻率（10 位元），翻一次面要幾步
    period: [u16; 3],
    /// 衰減：每級 2 dB，15 是沒聲音
    volume: [u8; 4],
    /// 雜訊：低 2 位元選頻率，第 2 位元選白雜訊
    noise: u8,
    /// 上次寫的是哪一個暫存器，後面的資料寫到同一個
    latch: u8,
    /// Game Gear 的埠 $06：高 4 位元是左邊有哪些聲道，低 4 位元是右邊
    stereo: u8,
    shift: u16,
    high: [bool; 4],
    /// 每個聲道下一次翻面的時間（從這一格開頭算，T）
    next: [i32; 4],
    /// 晶片做到什麼時候
    now: i32,
}

pub struct Psg {
    chip: Chip,
    synth: Synth,
    output: Vec<f32>,
}

/// 每級 2 dB
fn level(volume: u8) -> f32 {
    const LEVELS: [f32; 16] = [
        1.0, 0.794_328, 0.630_957, 0.501_187, 0.398_107, 0.316_228, 0.251_189, 0.199_526,
        0.158_489, 0.125_893, 0.1, 0.079_433, 0.063_096, 0.050_119, 0.039_811, 0.0,
    ];
    LEVELS[volume as usize & 15] * LOUDEST
}

impl Chip {
    /// 開機：頻率全部是 0，沒有聲音，暫存器停在第二個聲道的音量
    fn new() -> Self {
        Chip {
            period: [0; 3], volume: [15; 4], noise: 0, latch: 3, stereo: 0xFF, shift: 0x8000,
            high: [false; 4], next: [0; 4], now: 0,
        }
    }

    /// 存檔裡的值有沒有可能出現
    pub fn is_sane(&self) -> bool {
        self.latch < 8 && self.next.iter().chain([&self.now]).all(|t| (0..=FRAME).contains(t))
    }

    /// 這個聲道現在有沒有輸出
    fn on(&self, channel: usize) -> bool { if channel == NOISE { self.shift & 1 != 0 } else { self.high[channel] } }

    /// 左右各要多大聲。網站現在只放單聲道，取兩邊的平均
    fn loudness(&self, channel: usize) -> f32 {
        let sides = (self.stereo >> channel & 1) + (self.stereo >> (channel + 4) & 1);
        level(self.volume[channel]) * sides as f32 / 2.0
    }

    /// 翻一次面要多久
    fn half(&self, channel: usize) -> i32 {
        let steps = if channel < NOISE {
            self.period[channel]
        } else if self.noise & 3 == 3 {
            self.period[2]
        } else {
            0x10 << (self.noise & 3)
        };
        steps.max(1) as i32 * STEP
    }

    /// 做到 until 之前
    fn run(&mut self, until: i32, synth: &mut Synth) {
        if until <= self.now {
            return;
        }
        for channel in 0..4 {
            let (half, loudness) = (self.half(channel), self.loudness(channel));
            while self.next[channel] < until {
                let at = self.next[channel];
                self.next[channel] += half;
                self.high[channel] = !self.high[channel];
                let high = self.high[channel];
                if channel < NOISE {
                    if loudness != 0.0 {
                        synth.add(at, if high { loudness } else { -loudness });
                    }
                } else if high {
                    // 翻上去才換下一個，所以雜訊的頻率是方波的一半
                    let before = self.shift & 1;
                    let feedback = if self.noise & 4 != 0 { before ^ (self.shift >> 3 & 1) } else { before };
                    self.shift = self.shift >> 1 | feedback << 15;
                    if self.shift & 1 != before && loudness != 0.0 {
                        synth.add(at, if before == 0 { loudness } else { -loudness });
                    }
                }
            }
        }
        // 寫進來的值要等晶片走下一步才生效
        self.now += (until - self.now + STEP - 1) / STEP * STEP;
    }

    fn write(&mut self, value: u8) {
        if value & 0x80 != 0 {
            self.latch = value >> 4 & 7;
        }
        let channel = (self.latch >> 1) as usize;
        if self.latch & 1 != 0 {
            self.volume[channel] = value & 15;
        } else if channel < NOISE {
            let old = self.period[channel];
            self.period[channel] = if value & 0x80 != 0 {
                old & 0x3F0 | (value & 15) as u16
            } else {
                old & 0x00F | (value as u16 & 0x3F) << 4
            };
        } else {
            self.noise = value & 7;
            self.shift = 0x8000;
            if self.noise & 3 == 3 {
                // 跟著第三個方波走，連數到哪裡都一樣
                self.next[NOISE] = self.next[2];
            }
        }
    }
}

impl Psg {
    pub fn new() -> Self {
        let mut psg = Psg { chip: Chip::new(), synth: Synth::new(44_100.0), output: Vec::new() };
        psg.synth.begin();
        psg
    }

    /// 重新開機；播放裝置的取樣率留著
    pub fn reset(&mut self) {
        self.chip = Chip::new();
        self.set_sample_rate(self.synth.pending.rate);
    }

    /// 改設定，再把因此跳動的音量交出去
    fn change(&mut self, now: i32, change: impl FnOnce(&mut Chip)) {
        self.chip.run(now, &mut self.synth);
        let total = |chip: &Chip| -> f32 { (0..4).filter(|&n| chip.on(n)).map(|n| chip.loudness(n)).sum() };
        let before = total(&self.chip);
        change(&mut self.chip);
        let after = total(&self.chip);
        if after != before {
            self.synth.add(self.chip.now, after - before);
        }
    }

    /// 埠 $7F
    pub fn write(&mut self, value: u8, now: i32) { self.change(now, |chip| chip.write(value)); }

    /// 埠 $06（只有 Game Gear）
    pub fn write_stereo(&mut self, value: u8, now: i32) { self.change(now, |chip| chip.stereo = value); }

    /// 一格結束，把這一格的聲音算出來
    pub fn end_frame(&mut self) {
        self.chip.run(FRAME, &mut self.synth);
        self.chip.now -= FRAME;
        self.chip.next.iter_mut().for_each(|next| *next -= FRAME);
        let output = &mut self.output;
        self.synth.finish(FRAME, |v| if output.len() < LONGEST_QUEUE { output.push(v) });
        self.synth.begin();
    }

    // === 給外面拿聲音 ===

    pub fn set_sample_rate(&mut self, rate: f64) {
        self.synth = Synth::new(rate);
        self.synth.begin();
    }
    pub fn output(&self) -> &[f32] { &self.output }
    pub fn consume(&mut self) -> usize {
        let count = self.output.len();
        self.output.clear();
        count
    }

    // === 存檔 ===

    pub fn state(&self) -> (Chip, Pending) { (self.chip.clone(), self.synth.pending.clone()) }

    pub fn restore(&mut self, chip: Chip, pending: Pending) {
        self.chip = chip;
        self.synth.restore(pending);
        self.synth.begin();
        self.output.clear();
    }

    /// 舊存檔沒有聲音的狀態：先靜下來，等遊戲自己再寫（通常下一個音就會）
    pub fn quiet(&mut self) {
        self.chip = Chip::new();
        self.set_sample_rate(self.synth.pending.rate);
        self.output.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 照時間寫暫存器，跑到 until，回傳那時候的晶片
    fn chip_after(writes: &[(i32, u8)], until: i32) -> Chip {
        let (mut chip, mut synth) = (Chip::new(), Synth::new(44_100.0));
        for &(at, value) in writes {
            chip.run(at, &mut synth);
            chip.write(value);
        }
        chip.run(until, &mut synth);
        chip
    }

    #[test]
    fn a_data_byte_goes_to_the_register_written_last() {
        // 頻率分兩次寫：低 4 位元、高 6 位元；只補高 6 位元也可以
        let chip = chip_after(&[(0, 0x8E), (0, 0x0F), (0, 0x3F)], 16);
        assert_eq!(chip.period[0], 0x3FE);
        // 音量、雜訊也收後面的資料。以前雜訊會被忽略
        let chip = chip_after(&[(0, 0x9F), (0, 0x03), (0, 0xE0), (0, 0x05)], 16);
        assert_eq!((chip.volume[0], chip.noise), (3, 5));
    }

    #[test]
    fn noise_moves_once_every_two_flips() {
        // 頻率 0 是每 16 步翻一次面，翻上去才換：32 步走一格，16 格之後那個 1 走到底
        let mut chip = chip_after(&[(0, 0xE0)], 0);
        let mut synth = Synth::new(44_100.0);
        chip.run(STEP * 32 * 14 + 1, &mut synth);
        assert_eq!(chip.shift, 0x8000 >> 15);
        chip.run(STEP * 32 * 15 + 1, &mut synth);
        assert_eq!(chip.shift, 0x8000);
    }

    #[test]
    fn voices_are_played_by_changing_the_volume_of_a_very_high_note() {
        let mut psg = Psg::new();
        // 頻率 1，音量從最大聲改成沒聲音：聽得到一個「波」的一聲。以前頻率小於 2 就整個沒聲音
        for (at, value) in [(0, 0x81), (0, 0x00), (0, 0x90), (30_000, 0x9F)] {
            psg.write(value, at);
        }
        psg.end_frame();
        let (low, high) = psg.output().iter().fold((0f32, 0f32), |(low, high), &v| (low.min(v), high.max(v)));
        // 高低各半，平均是最大聲的一半
        assert!((0.2..0.3).contains(&high) && low < -0.05, "{low} {high}");
    }

    #[test]
    fn stereo_only_changes_the_sides_that_are_switched_off() {
        let mut psg = Psg::new();
        for value in [0x8E, 0x0F, 0x90] {
            psg.write(value, 0);
        }
        let loud = |psg: &mut Psg| {
            for _ in 0..8 { psg.end_frame(); }
            psg.consume();
            psg.end_frame();
            psg.output().iter().fold(0f32, |most, v| most.max(v.abs()))
        };
        let both = loud(&mut psg);
        psg.write_stereo(0x01, 0);
        let one = loud(&mut psg);
        psg.write_stereo(0x22, 0);
        assert!((one * 2.0 - both).abs() < 0.01 && both > 0.2, "{both} {one}");
        assert!(loud(&mut psg) < 0.01);
    }
}
