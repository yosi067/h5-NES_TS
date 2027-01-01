/**
 * 錄音帶的聲音：把模擬器送出來的取樣收成一卷。純計算。
 *
 * 每個取樣壓成一個位元組（μ-law：小聲的地方刻度細、大聲的地方刻度粗），一分鐘單聲道約 2.5 MB，是原本的四分之一。
 * 不用瀏覽器自己的錄音格式：每家支援的都不一樣，iPhone 錄的搬到別的裝置不一定放得出來。
 */

/** 一卷最長幾秒。 */
export const TAPE_SECONDS = 120;
/** 差不多這麼短就是按錯了，不留。 */
export const SHORTEST = 2;

const MU = 255, STEP = Math.log(1 + MU);
/** 上下起伏不到這麼多就是沒有聲音。 */
const QUIET = 0.004;
const BLOCK = 1 << 16;
/** 開頭和結尾各花這麼久漸強、漸弱，切在波形中間才不會「啪」一聲。 */
const EDGE = 0.012;

/** 讓每一卷差不多大聲：最大聲的地方放到這麼大，但太小聲的也不要放大太多倍。 */
const LOUD = 0.7, MOST = 4;
export const tapeGain = (peak: number): number => (peak > 0 ? Math.min(MOST, LOUD / peak) : 1);

export function squeeze(sample: number): number {
  const size = Math.min(1, Math.abs(sample));
  return 128 + Math.round(Math.sign(sample) * Math.log(1 + MU * size) / STEP * 127);
}

const LOOSE = Float32Array.from({ length: 256 }, (_, code) => {
  const level = (code - 128) / 127;
  return Math.sign(level) * (Math.exp(Math.min(1, Math.abs(level)) * STEP) - 1) / MU;
});

export interface TapeSound {
  /** 左右聲道交錯。 */
  data: Uint8Array;
  channels: number;
  rate: number;
  seconds: number;
  peak: number;
}

export class TapeWriter {
  private readonly blocks: Uint8Array[] = [];
  private used = BLOCK;
  private frames = 0;
  private peak = 0;
  private channels = 0;
  private rate = 0;
  /** 取樣率中途變了的時候，下一格落在來源的哪裡。 */
  private at = 0;

  get seconds(): number { return this.rate ? this.frames / this.rate : 0; }

  /**
   * 收一段聲音。開頭還沒有聲音的部分不錄，按下錄音到音樂響起之間才不會一片空白。
   * @param samples 多聲道時左右交錯，-1 到 1
   * @returns 錄滿了
   */
  push(samples: Float32Array, channels: number, rate: number): boolean {
    if (!this.rate) {
      let low = Infinity, high = -Infinity;
      for (const sample of samples) { if (sample < low) low = sample; if (sample > high) high = sample; }
      if (!(high - low > QUIET)) return false;
      this.channels = Math.min(2, channels);
      this.rate = rate;
    }
    const length = Math.floor(samples.length / channels), step = rate / this.rate, limit = TAPE_SECONDS * this.rate;
    for (; this.at < length && this.frames < limit; this.at += step) {
      const from = Math.floor(this.at), mix = this.at - from, to = Math.min(length - 1, from + 1);
      for (let channel = 0; channel < this.channels; channel++) {
        const c = Math.min(channel, channels - 1), sample = samples[from * channels + c] * (1 - mix) + samples[to * channels + c] * mix;
        this.write(Number.isFinite(sample) ? sample : 0);
      }
      this.frames++;
    }
    this.at = Math.max(0, this.at - length);
    return this.frames >= limit;
  }

  private write(sample: number): void {
    if (this.used === BLOCK) { this.blocks.push(new Uint8Array(BLOCK)); this.used = 0; }
    this.blocks[this.blocks.length - 1][this.used++] = squeeze(sample);
    if (Math.abs(sample) > this.peak) this.peak = Math.min(1, Math.abs(sample));
  }

  /** @returns 太短或都沒有聲音就是 null */
  finish(): TapeSound | null {
    const { seconds, channels, rate, peak } = this;
    if (seconds < SHORTEST) return null;
    const data = new Uint8Array(this.frames * channels);
    this.blocks.forEach((block, i) => data.set(block.subarray(0, Math.min(BLOCK, data.length - i * BLOCK)), i * BLOCK));
    return { data, channels, rate, seconds, peak };
  }
}

/** 還原成每個聲道各自的取樣。 */
export function unwind({ data, channels, rate }: Pick<TapeSound, 'data' | 'channels' | 'rate'>): Float32Array<ArrayBuffer>[] {
  const frames = Math.floor(data.length / channels), edge = Math.min(Math.round(EDGE * rate), frames >> 1);
  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) out[i] = LOOSE[data[i * channels + channel]];
    for (let i = 0; i < edge; i++) { out[i] *= i / edge; out[frames - 1 - i] *= i / edge; }
    return out;
  });
}

/** 0:42 這種寫法。 */
export const clockText = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
