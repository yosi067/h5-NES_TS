/**
 * 播放 N64 的聲音：核心每做好一小段（約 1/60 秒）就把原始取樣直接送來，在這裡換成瀏覽器的取樣率。
 *
 * 兩邊的步調都不平均。遊戲忙的時候下一段會晚到；瀏覽器來拿的方式每台裝置也不同，
 * 電腦一次拿幾毫秒，不支援低延遲音效的 Android 手機一次拿走 80 毫秒。
 * 所以不管現在剩多少，只看「最少的時候剩多少」，讓它保持在 SPARE 上下：
 * - 差一點點：播快或播慢千分之幾，聽不出來。
 * - 快沒了：退回幾毫秒前波形最像的地方，多放一小段，聽起來不會斷。
 * - 剩太多：跳到後面波形最像的地方，聲音才不會比畫面慢。
 */

const RING = 1 << 16; // 取樣率 32000 時約兩秒
const MASK = RING - 1;

// 換取樣率用的濾波器：每個輸出點看前後共 TAPS 個來源點。
const TAPS = 32;
const HALF = TAPS / 2;
const PHASES = 256;

// 以下的單位都是秒。
const SPARE = 0.03; // 最少的時候要剩這麼多
const EXTRA_START = 0.04; // 剛開遊戲時什麼都是第一次做，容易慢一下，先多留這麼多
const EXTRA_STEP = 0.01; // 差點斷過一次，就再多留這麼多
const EXTRA_MAX = 0.06;
const EXTRA_DECAY = 0.001; // 之後每秒收回這麼多
const LOW = 0.008; // 剩不到這麼多就要多放一小段；必須比 FADE 和 MATCH 長
const FADE = 0.005; // 接起來的地方，前後重疊這麼久
const MATCH = 0.006; // 用這麼長的波形比像不像
const HOLD = 0.04; // 一直沒有新的來，最多重放這麼久，然後淡出
const FADE_OUT = 0.02;
const WINDOW = 0.25; // 每隔這麼久調整一次
const TOO_MUCH = 0.035;
const TOO_LITTLE = 0.018;
const STALE = 0.1; // 多到這個程度就一次跳到該在的地方
const MAX_DRIFT = 0.004;

/** 零階修正貝索函數，Kaiser 窗要用。 */
function bessel0(x) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 30; k++) {
    term *= (x / 2 / k) ** 2;
    sum += term;
  }
  return sum;
}

class N64AudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.left = new Float32Array(RING);
    this.right = new Float32Array(RING);
    this.filter = new Float32Array((PHASES + 1) * TAPS);
    this.rate = 0;
    this.batch = 0.01;
    this.extra = EXTRA_START;
    this.running = true;
    this.muted = false;

    this.generation = null;
    this.beatFrames = 0;
    this.playback = { breaks: 0, silentMs: 0, stretches: 0, skips: 0 };
    this.leasts = [Infinity]; // 最近五秒，每一秒裡最少剩多少
    this.diagnostics = null;
    this.diagnosticRunning = true;
    this.diagnosticMuted = false;

    this.reset();
    this.port.onmessage = (event) => this.receive(event.data);
  }

  receive(message) {
    if (message.type === 'samples') {
      this.store(message);
    } else if (message.type === 'lifecycle') {
      this.generation = message.generation;
      if (message.batch > 0) this.batch = Math.min(message.batch, 0.25);
      this.beatFrames = sampleRate;
    } else if (message.type === 'state') {
      this.running = message.running === true;
      this.muted = message.muted === true;
      if (!this.running || this.muted) this.clear();
    } else if (message.type === 'clear') {
      this.clear();
    } else if (message.type === 'diagnostics') {
      if (message.enabled !== true) this.diagnostics = null;
      else this.diagnostics ??= {
        renderedFrames: 0, steadyFrames: 0, excludedFrames: 0,
        primingFrames: 0, pausedFrames: 0, mutedFrames: 0, clearEvents: 0,
        underflowFrames: 0, underflowEvents: 0, longestGapFrames: 0, gapFrames: 0,
        droppedFrames: 0, dropEvents: 0, stretchedFrames: 0, stretchEvents: 0,
        queueMinFrames: null, queueMaxFrames: null, sequence: 0,
      };
    } else if (message.type === 'diagnostics-state') {
      // 只影響統計，不改變播放。
      this.diagnosticRunning = message.running === true;
      this.diagnosticMuted = message.muted === true;
      if (this.diagnostics) this.diagnostics.gapFrames = 0;
    }
  }

  /** 丟掉所有聲音，從下一段重新開始。位置一律用來源的格數算，從 0 往上加。 */
  reset() {
    this.first = 0;
    this.written = 0;
    this.read = HALF;
    this.from = 0;
    this.joining = 0;
    this.joinLength = 1;
    this.playing = false;
    this.played = false;
    this.silentFrames = 0;
    this.volume = 0;
    this.repeated = 0;
    this.drift = 0;
    this.lows = [];
    this.low = Infinity;
    this.windowFrames = 0;
  }

  clear() {
    this.reset();
    if (this.diagnostics) {
      this.diagnostics.gapFrames = 0;
      this.diagnostics.clearEvents++;
    }
  }

  makeFilter() {
    const cutoff = 0.88 * Math.min(1, sampleRate / this.rate);
    for (let phase = 0; phase <= PHASES; phase++) {
      const row = phase * TAPS;
      let sum = 0;
      for (let tap = 0; tap < TAPS; tap++) {
        const x = tap - HALF + 1 - phase / PHASES;
        const angle = Math.PI * x * cutoff;
        const inside = Math.max(0, 1 - (x / HALF) ** 2);
        const value = (x === 0 ? 1 : Math.sin(angle) / angle) * bessel0(7 * Math.sqrt(inside));
        this.filter[row + tap] = value;
        sum += value;
      }
      for (let tap = 0; tap < TAPS; tap++) this.filter[row + tap] /= sum;
    }
  }

  /** samples 是左右交錯的 16 位元取樣；swapped 表示右聲道在前（核心記憶體裡的順序）。 */
  store({ samples, rate, gain, swapped }) {
    if (!this.running || this.muted || !(samples?.length >= 2) || !(rate > 0)) return;
    if (rate !== this.rate) {
      this.reset();
      this.rate = rate;
      this.makeFilter();
    }
    const frames = samples.length >> 1;
    const scale = gain / 32768;
    const leftAt = swapped ? 1 : 0;
    for (let frame = Math.max(0, frames - RING / 4); frame < frames; frame++) {
      const at = this.written++ & MASK;
      this.left[at] = samples[2 * frame + leftAt] * scale;
      this.right[at] = samples[2 * frame + 1 - leftAt] * scale;
    }
    this.first = Math.max(this.first, this.written - RING);
    this.repeated = 0;
    // 音效裝置暫停時沒有人來拿：還沒放的已經被蓋掉，重新開始。
    if (this.read - HALF < this.first || (this.joining > 0 && this.from - HALF < this.first)) this.stop();
  }

  /** 還沒放的有幾格（濾波器要多看 HALF 格）。 */
  level() {
    return this.written - HALF - this.read;
  }

  spare() {
    return SPARE + this.extra;
  }

  start() {
    const level = this.level();
    // 斷過的要趕快接上；第一次開始就等到留夠了。
    if (level < (this.batch + this.spare() / (this.played ? 2 : 1)) * this.rate) return false;
    this.read += Math.max(0, level - (this.batch + this.spare()) * this.rate);
    this.playing = true;
    this.volume = 0;
    this.repeated = 0;
    this.drift = 0;
    this.lows.length = 0;
    this.low = Infinity;
    this.windowFrames = 0;
    // 停很久是遊戲暫停，不算斷音。
    if (this.played && this.silentFrames < sampleRate) {
      this.playback.breaks++;
      this.playback.silentMs += this.silentFrames * 1000 / sampleRate;
    }
    this.played = true;
    this.silentFrames = 0;
    return true;
  }

  stop() {
    this.playing = false;
    this.joining = 0;
    this.read = Math.max(HALF, this.written - HALF);
  }

  /** 從 distance 格外接著放；原來的地方再放 FADE 秒，一邊淡出。 */
  jump(distance) {
    this.from = this.read;
    this.read += distance;
    this.joinLength = this.joining = Math.min(
      Math.round(FADE * sampleRate),
      Math.max(0, Math.floor((this.written - HALF - this.from) * sampleRate / this.rate / (1 + MAX_DRIFT))),
    );
    this.low -= distance;
    for (let index = 0; index < this.lows.length; index++) this.lows[index] -= distance;
  }

  /** 在 shortest～longest 格之間，找出接起來波形最像的距離；direction 為 -1 往回找、1 往後找。 */
  mostAlike(direction, shortest, longest) {
    const { left, right } = this;
    const here = Math.round(this.read);
    const length = Math.round(MATCH * this.rate);
    const score = (distance, stride) => {
      const there = here + direction * distance;
      let same = 0;
      let power = 1e-6;
      for (let index = 0; index < length; index += stride) {
        const a = left[(here + index) & MASK] + right[(here + index) & MASK];
        const b = left[(there + index) & MASK] + right[(there + index) & MASK];
        same += a * b;
        power += b * b;
      }
      return same / Math.sqrt(power);
    };
    let best = shortest;
    let top = -Infinity;
    for (let distance = shortest; distance <= longest; distance += 4) {
      const value = score(distance, 4);
      if (value > top) { top = value; best = distance; }
    }
    const around = best;
    top = -Infinity;
    for (let distance = Math.max(shortest, around - 3); distance <= Math.min(longest, around + 3); distance++) {
      const value = score(distance, 1);
      if (value > top) { top = value; best = distance; }
    }
    return best;
  }

  /** 退回去多放 shortest～longest 秒；前面沒有足夠的聲音可以重放就傳回 0。 */
  stretch(shortest, longest) {
    const least = Math.round(shortest * this.rate);
    const most = Math.min(Math.round(longest * this.rate), Math.floor(this.read) - HALF - this.first);
    if (most < least) return 0;
    const distance = this.mostAlike(-1, least, most);
    this.jump(-distance);
    this.playback.stretches++;
    if (this.diagnostics) {
      this.diagnostics.stretchEvents++;
      this.diagnostics.stretchedFrames += Math.round(distance * sampleRate / this.rate);
    }
    return distance / this.rate;
  }

  /** 往前跳過 shortest～longest 秒。 */
  skip(shortest, longest) {
    const distance = this.mostAlike(1, Math.round(shortest * this.rate), Math.round(longest * this.rate));
    this.jump(distance);
    this.playback.skips++;
    if (this.diagnostics) {
      this.diagnostics.dropEvents++;
      this.diagnostics.droppedFrames += Math.round(distance * sampleRate / this.rate);
    }
  }

  /** 看最近一秒裡最少剩多少，決定要不要調整。 */
  adjust() {
    const { lows, rate } = this;
    lows.push(this.low);
    if (lows.length > 4) lows.shift();
    this.low = Infinity;
    this.windowFrames = 0;
    this.extra = Math.max(0, this.extra - EXTRA_DECAY * WINDOW);
    const spare = this.spare();
    if (this.joining === 0) {
      const over = Math.min(...lows) / rate - spare;
      if (over > STALE) this.skip(over - 0.02, over);
      else if (over > TOO_MUCH) this.skip(0.005, 0.02);
      else if (lows.length > 1 && Math.max(lows.at(-1), lows.at(-2)) / rate < spare - TOO_LITTLE) this.stretch(0.005, 0.02);
    }
    const over = Math.min(...lows) / rate - spare;
    this.drift += (MAX_DRIFT * Math.max(-1, Math.min(1, over / SPARE)) - this.drift) / 4;
  }

  /** 從 position 起放 count 格，加進輸出；音量從 from 直線變到 to。傳回放到哪裡。 */
  add(left, right, offset, count, position, step, from, to) {
    const { filter, left: sourceLeft, right: sourceRight } = this;
    const slope = (to - from) / count;
    for (let index = 0; index < count; index++) {
      const whole = Math.floor(position);
      const phase = (position - whole) * PHASES;
      const row = Math.floor(phase);
      const blend = phase - row;
      let tap = row * TAPS;
      let sumLeft = 0;
      let sumRight = 0;
      for (let source = whole - HALF + 1; source <= whole + HALF; source++, tap++) {
        const weight = filter[tap] + blend * (filter[tap + TAPS] - filter[tap]);
        sumLeft += sourceLeft[source & MASK] * weight;
        sumRight += sourceRight[source & MASK] * weight;
      }
      const volume = from + slope * index;
      left[offset + index] += sumLeft * volume;
      right[offset + index] += sumRight * volume;
      position += step;
    }
    return position;
  }

  play(left, right) {
    const frames = left.length;
    const step = this.rate / sampleRate * (1 + this.drift);
    let fadeOut = this.repeated > HOLD ? FADE_OUT : 0;
    if (this.joining === 0 && this.level() < LOW * this.rate + frames * step) {
      if (this.repeated === 0) this.extra = Math.min(EXTRA_MAX, this.extra + EXTRA_STEP);
      const added = this.stretch(0.008, 0.032);
      this.repeated += added;
      if (added === 0) fadeOut = FADE;
    }
    const before = this.volume;
    this.volume = fadeOut > 0
      ? Math.max(0, before - frames / (fadeOut * sampleRate))
      : Math.min(1, before + frames / (FADE * sampleRate));

    let done = 0;
    if (this.joining > 0) {
      done = Math.min(this.joining, frames);
      const old = this.joining / this.joinLength;
      this.joining -= done;
      const oldEnd = this.joining / this.joinLength;
      this.from = this.add(left, right, 0, done, this.from, step, old, oldEnd);
      this.read = this.add(left, right, 0, done, this.read, step, 1 - old, 1 - oldEnd);
    }
    const rest = Math.min(frames - done, Math.max(0, Math.floor(this.level() / step)));
    if (rest > 0) this.read = this.add(left, right, done, rest, this.read, step, 1, 1);
    if (before < 1 || this.volume < 1) {
      const slope = (this.volume - before) / frames;
      for (let index = 0; index < frames; index++) {
        left[index] *= before + slope * index;
        right[index] *= before + slope * index;
      }
    }

    const level = this.level();
    this.leasts[0] = Math.min(this.leasts[0], level / this.rate);
    if (this.volume === 0 || rest < frames - done) {
      this.stop();
      return;
    }
    this.low = Math.min(this.low, level);
    this.windowFrames += frames;
    if (this.windowFrames >= WINDOW * sampleRate) this.adjust();
  }

  process(_inputs, outputs) {
    const left = outputs[0]?.[0];
    if (!left) return true;
    const right = outputs[0][1] ?? new Float32Array(left.length);
    left.fill(0);
    right.fill(0);
    const active = this.running && !this.muted;
    const sounding = active && (this.playing || this.start());
    const before = this.level();
    if (sounding) this.play(left, right);
    else this.silentFrames += left.length;
    this.beat(left.length);
    if (this.diagnostics) this.count(left.length, active, sounding, before);
    return true;
  }

  /** 每秒報一次平安，順便交出到現在為止的統計。 */
  beat(frames) {
    if (this.generation === null) return;
    this.beatFrames += frames;
    if (this.beatFrames < sampleRate) return;
    this.beatFrames = 0;
    const least = Math.min(...this.leasts);
    this.port.postMessage({
      type: 'n64-audio-heartbeat', generation: this.generation, sampleRate,
      playback: { ...this.playback, leastMs: Number.isFinite(least) ? least * 1000 : null },
    });
    this.leasts.unshift(Infinity);
    this.leasts.length = Math.min(5, this.leasts.length);
  }

  /** ?n64AudioDiagnostics=1 才有的詳細統計，單位是輸出的格數。 */
  count(frames, active, sounding, before) {
    const d = this.diagnostics;
    const measured = active && this.diagnosticRunning && !this.diagnosticMuted;
    const toFrames = this.rate > 0 ? sampleRate / this.rate : 0;
    d.renderedFrames += frames;
    if (measured && this.played) {
      d.steadyFrames += frames;
      if (sounding) {
        d.gapFrames = 0;
        const after = Math.max(0, Math.round(this.level() * toFrames));
        d.queueMinFrames = Math.min(d.queueMinFrames ?? after, after);
        d.queueMaxFrames = Math.max(d.queueMaxFrames ?? 0, Math.round(before * toFrames));
      } else {
        if (d.gapFrames === 0) d.underflowEvents++;
        d.underflowFrames += frames;
        d.gapFrames += frames;
        d.longestGapFrames = Math.max(d.longestGapFrames, d.gapFrames);
      }
    } else {
      d.excludedFrames += frames;
      if (!this.running || !this.diagnosticRunning) d.pausedFrames += frames;
      else if (this.muted || this.diagnosticMuted) d.mutedFrames += frames;
      else d.primingFrames += frames;
      d.gapFrames = 0;
    }
    // 每播放一秒最多報一次，內容是累計值。
    if (d.renderedFrames >= (d.sequence + 1) * sampleRate) {
      d.sequence = Math.floor(d.renderedFrames / sampleRate);
      this.port.postMessage({ type: 'n64-audio-output', version: 1, mode: 'audio-worklet', sampleRate, ...d });
    }
  }
}

registerProcessor('n64-audio-processor', N64AudioProcessor);
