/** 核心每跑完一圈（通常是一個 VI）交出來的數字；舊核心只給得出前六個。 */
export interface N64LoopStats {
  recompiles: number;
  rspMs: number;
  dlistMs: number;
  rdpMs: number;
  presentMs: number;
  audioMs: number;
  /** 畫好了幾張畫面、送出幾個 WebGL 繪圖指令。 */
  pictures: number;
  glCommands: number;
  /** 瀏覽器來拿聲音的次數、其中拿不夠的次數、聲音斷掉幾次。從音效裝置打開後一直累加；裝置重開會歸零。 */
  audioCallbacks: number;
  audioShortCallbacks: number;
  audioGaps: number;
  audioMaxCallbackGapMs: number;
  /** 核心裡還有多少毫秒的聲音等著播放（平均）。 */
  audioBufferedMs: number;
}

/** 核心呼叫 endStats 時的參數順序。 */
export function readN64LoopStats(values: number[]): N64LoopStats {
  const at = (index: number): number => values[index] ?? 0;
  return {
    recompiles: at(0), rspMs: at(1), dlistMs: at(2), rdpMs: at(3), presentMs: at(4), audioMs: at(5),
    pictures: at(6), glCommands: at(7),
    audioCallbacks: at(8), audioShortCallbacks: at(9), audioGaps: at(10),
    audioMaxCallbackGapMs: at(11), audioBufferedMs: at(12),
  };
}

export interface N64TelemetryReport extends N64LoopStats {
  /** 主迴圈一秒幾圈。新核心一圈一個 VI；舊核心一圈是一次換畫面。 */
  loopsPerSecond: number;
  loops: number;
  averageLoopMs: number;
  longestLoopMs: number;
  /** 超過 25 毫秒的圈數。 */
  longLoops: number;
  elapsedMs: number;
  /** 扣掉畫面和聲音，剩下的就是主機本身。 */
  coreResidualMs: number;
  /** 來不及而沒畫的畫面。 */
  leftOutPictures: number;
  // 以下是核心自己數的 VI；null 表示這段時間沒有拿到完整的數字（舊核心不會給）。
  emulatedViCount: number | null;
  emulatedViPerSecond: number | null;
  viRefreshRate: number | null;
  /** 1 就是全速。 */
  emulationSpeed: number | null;
}

/** 核心放在 `globalThis.__n64WebCounters` 的累計數字。 */
export interface N64RuntimeCounters {
  viInterrupts: number;
  viRefreshRate: number;
}

export function readN64RuntimeCounters(raw: unknown): N64RuntimeCounters | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  if (data.version !== 2 || !finite(data.viInterrupts) || !finite(data.viRefreshRate)) return null;
  return { viInterrupts: data.viInterrupts, viRefreshRate: data.viRefreshRate };
}

declare global {
  var __n64WebCounters: unknown;
}

export interface N64Telemetry {
  beginStats(): void;
  endStats(...values: number[]): void;
  reset(): void;
}

interface TelemetryOptions {
  now?: () => number;
  reportIntervalMs?: number;
  readCounters?: () => N64RuntimeCounters | null;
  /** 到現在為止少畫了幾張。 */
  readLeftOut?: () => number;
  onReport: (report: N64TelemetryReport) => void;
}

const COUNTED_SINCE_START = ['audioCallbacks', 'audioShortCallbacks', 'audioGaps'] as const;

/** 核心每一圈前後會呼叫 beginStats 和 endStats；這裡只累加數字，每五秒交出一份報告。 */
export function createN64Telemetry({
  now = () => performance.now(),
  reportIntervalMs = 5000,
  readCounters = () => readN64RuntimeCounters(globalThis.__n64WebCounters),
  readLeftOut = () => 0,
  onReport,
}: TelemetryOptions): N64Telemetry {
  // undefined：重設後還沒讀過；null：這段時間開始時核心沒有給數字。
  let counterBaseline: N64RuntimeCounters | null | undefined;
  let leftOutBaseline = 0;
  let loopStart: number | null = null;
  let windowStart = now();
  let loops = 0;
  let totalLoopMs = 0;
  let longestLoopMs = 0;
  let longLoops = 0;
  let sum = readN64LoopStats([]);
  let last = readN64LoopStats([]);

  const resetWindow = (): void => {
    loopStart = null;
    windowStart = now();
    loops = totalLoopMs = longestLoopMs = longLoops = 0;
    sum = readN64LoopStats([]);
  };

  const counterDeltas = (elapsedMs: number) => {
    const current = readCounters();
    const baseline = counterBaseline;
    counterBaseline = current;
    // 沒有起點，或數字變小了，就表示中途換過核心。
    if (!current || !baseline || current.viInterrupts < baseline.viInterrupts) {
      return {
        emulatedViCount: null, emulatedViPerSecond: null, viRefreshRate: current?.viRefreshRate || null, emulationSpeed: null,
      };
    }
    const emulatedViCount = current.viInterrupts - baseline.viInterrupts;
    const emulatedViPerSecond = emulatedViCount * 1000 / elapsedMs;
    const viRefreshRate = current.viRefreshRate > 0 ? current.viRefreshRate : null;
    return {
      emulatedViCount,
      emulatedViPerSecond,
      viRefreshRate,
      emulationSpeed: viRefreshRate === null ? null : emulatedViPerSecond / viRefreshRate,
    };
  };

  return {
    beginStats() {
      if (counterBaseline === undefined) counterBaseline = readCounters();
      loopStart = now();
    },
    endStats(...values) {
      const endedAt = now();
      const loopMs = loopStart === null ? 0 : endedAt - loopStart;
      const stats = readN64LoopStats(values);
      loops++;
      totalLoopMs += loopMs;
      longestLoopMs = Math.max(longestLoopMs, loopMs);
      if (loopMs > 25) longLoops++;
      for (const key of ['recompiles', 'rspMs', 'dlistMs', 'rdpMs', 'presentMs', 'audioMs', 'pictures', 'glCommands'] as const) {
        sum[key] += stats[key];
      }
      for (const key of COUNTED_SINCE_START) {
        sum[key] += stats[key] >= last[key] ? stats[key] - last[key] : stats[key];
      }
      sum.audioMaxCallbackGapMs = Math.max(sum.audioMaxCallbackGapMs, stats.audioMaxCallbackGapMs);
      sum.audioBufferedMs = stats.audioBufferedMs;
      last = stats;

      const elapsedMs = endedAt - windowStart;
      if (elapsedMs < reportIntervalMs) return;

      const leftOut = readLeftOut();
      onReport({
        ...sum,
        loopsPerSecond: loops * 1000 / elapsedMs,
        loops,
        averageLoopMs: totalLoopMs / loops,
        longestLoopMs,
        longLoops,
        elapsedMs,
        coreResidualMs: Math.max(0, totalLoopMs - sum.rspMs - sum.presentMs - sum.audioMs),
        leftOutPictures: Math.max(0, leftOut - leftOutBaseline),
        ...counterDeltas(elapsedMs),
      });
      leftOutBaseline = leftOut;
      resetWindow();
    },
    reset() {
      counterBaseline = undefined;
      leftOutBaseline = 0;
      last = readN64LoopStats([]);
      resetWindow();
    },
  };
}
