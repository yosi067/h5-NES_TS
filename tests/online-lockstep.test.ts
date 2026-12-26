import { describe, expect, it } from 'vitest';
import { Lockstep, MAX_DELAY, Replay } from '../src/online/lockstep';
import { decodeCheck, decodeInput, decodePad, decodeState, decodeWatch, encodeCheck, encodeInput, encodePad, encodePing, encodeState, encodeWatch, Kind, pingTime } from '../src/online/packet';

/** 固定的亂數，每次測試結果都一樣。 */
function dice(seed: number): () => number {
  let state = seed;
  return () => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return state / 2 ** 32; };
}

interface Net { latency: number; jitter: number; loss: number; ordered?: boolean }

/** 兩台裝置加一條會掉封包、會亂序、忽快忽慢的線路；每一格都把按鍵攪進各自的「遊戲」。 */
function duel({ net, seconds, delay = 3, late = 0, drift = [1, 1], pause, stuck = () => false }: { net: Net; seconds: number; delay?: number; late?: number; drift?: [number, number]; pause?: { from: number; to: number }; stuck?(now: number): boolean }) {
  const random = dice(7), wires: Array<{ at: number; to: 0 | 1; packet: Uint8Array }> = [];
  let now = 0;
  const last = [0, 0];
  const post = (to: 0 | 1) => (packet: Uint8Array) => {
    if (random() < net.loss) return;
    let at = now + net.latency + random() * net.jitter;
    // 走伺服器的那條路不會亂序，前面的塞住後面就跟著等。
    if (net.ordered) at = last[to] = Math.max(at, last[to]);
    wires.push({ at, to, packet });
  };
  const players = ([0, 1] as const).map((me) => ({
    me, next: me * late, held: 0, game: 1, log: [] as number[], stalls: 0, longest: 0, wait: 0,
    sync: new Lockstep({ me, epoch: 1, delay, send: post((1 - me) as 0 | 1), now: () => now }),
  }));
  for (; now < seconds * 1000; now += 1) {
    for (let i = wires.length - 1; i >= 0; i--) if (wires[i].at <= now) { const [{ to, packet }] = wires.splice(i, 1); if (now >= to * late) players[to].sync.receive(packet); }
    for (const player of players) {
      if (now < player.next || (player.me === 1 && (stuck(now) || (pause && now >= pause.from && now < pause.to)))) continue;
      if (random() < 0.2) player.held = Math.floor(random() * 4096);
      const pads = player.sync.step(player.held);
      player.next += (1000 / 60) * drift[player.me] * player.sync.pace;
      if (!pads) { player.stalls++; player.wait++; player.longest = Math.max(player.longest, player.wait); if (player.next < now - 50) player.next = now; continue; }
      player.wait = 0;
      player.game = Math.imul(player.game ^ pads[0] ^ (pads[1] << 12), 0x01000193) >>> 0;
      player.log.push(player.game);
    }
  }
  return players;
}

function expectSame(players: ReturnType<typeof duel>): number {
  const frames = Math.min(players[0].log.length, players[1].log.length);
  expect(players[0].log.slice(0, frames)).toEqual(players[1].log.slice(0, frames));
  return frames;
}

describe('兩邊一起跑', () => {
  it('網路很好：結果一樣，幾乎不停頓，延遲很短', () => {
    const players = duel({ net: { latency: 8, jitter: 4, loss: 0 }, seconds: 30 });
    expect(expectSame(players)).toBeGreaterThan(30 * 60 * 0.98);
    expect(players[0].sync.delay).toBeLessThanOrEqual(3);
  });

  it('掉兩成封包、還會亂序：結果還是一樣', () => {
    const players = duel({ net: { latency: 25, jitter: 30, loss: 0.2 }, seconds: 40 });
    expect(expectSame(players)).toBeGreaterThan(40 * 60 * 0.93);
  });

  it('繞伺服器那麼遠（單程 100 毫秒）：延遲會自己加長，之後就順', () => {
    const players = duel({ net: { latency: 100, jitter: 15, loss: 0, ordered: true }, seconds: 40 });
    const frames = expectSame(players);
    expect(frames).toBeGreaterThan(40 * 60 * 0.95);
    expect(players[0].sync.delay).toBeGreaterThanOrEqual(6);
    expect(players[0].sync.delay).toBeLessThanOrEqual(12);
    expect(players[1].sync.delay).toBe(players[0].sync.delay);
  });

  it('一開始延遲設太長，很快就縮短', () => {
    const players = duel({ net: { latency: 10, jitter: 5, loss: 0 }, seconds: 12, delay: 12 });
    expectSame(players);
    expect(players[0].sync.delay).toBeLessThan(6);
  });

  it('一台比另一台快一點點，或晚兩秒才開始，都不會一直卡', () => {
    const drifting = duel({ net: { latency: 20, jitter: 8, loss: 0.02 }, seconds: 40, drift: [1, 1.004] });
    expect(expectSame(drifting)).toBeGreaterThan(40 * 60 * 0.95);
    const late = duel({ net: { latency: 20, jitter: 8, loss: 0.02 }, seconds: 40, late: 2000 });
    expect(expectSame(late)).toBeGreaterThan(38 * 60 * 0.95);
  });

  it('一邊暫停五秒：另一邊等著，回來之後接著玩，延遲不會一直很長', () => {
    const players = duel({ net: { latency: 15, jitter: 5, loss: 0.01 }, seconds: 60, pause: { from: 10_000, to: 15_000 } });
    expect(expectSame(players)).toBeGreaterThan(55 * 60 * 0.93);
    expect(players[0].longest).toBeGreaterThan(100);
    expect(players[0].sync.delay).toBeLessThan(8);
  });

  it('朋友的手機載入時卡了好幾下：延遲不會被拉長很久', () => {
    const stuck = (now: number): boolean => [[300, 300], [900, 400], [1700, 250], [2600, 300]].some(([at, long]) => now >= at && now < at + long);
    const players = duel({ net: { latency: 95, jitter: 15, loss: 0, ordered: true }, seconds: 15, delay: 7, stuck });
    expectSame(players);
    expect(players[0].sync.delay).toBeLessThanOrEqual(10);
  });

  it('朋友的手機偶爾卡一下：等他一下就好，不會兩邊一直按得很鈍', () => {
    const players = duel({ net: { latency: 15, jitter: 6, loss: 0 }, seconds: 40, stuck: (now) => now % 8000 > 7750 });
    expect(expectSame(players)).toBeGreaterThan(40 * 60 * 0.95);
    expect(players[0].sync.delay).toBeLessThanOrEqual(5);
  });

  it('網路真的太糟，延遲也有上限', () => {
    const players = duel({ net: { latency: 600, jitter: 200, loss: 0.1 }, seconds: 30 });
    expect(expectSame(players)).toBeGreaterThan(300);
    expect(players[0].sync.delay).toBeLessThanOrEqual(MAX_DELAY);
  });

  it('上一輪晚到的封包不算數', () => {
    const packets: Uint8Array[] = [], sync = new Lockstep({ me: 0, epoch: 5, delay: 2, send: (packet) => packets.push(packet), now: () => 0 });
    sync.receive(encodeInput({ epoch: 4, start: 0, keys: [1, 1, 1], ack: 0, spare: 0, delay: 0 }));
    expect(sync.step(0)).toBeNull();
    expect(sync.started).toBe(false);
    sync.receive(encodeInput({ epoch: 5, start: 0, keys: [7], ack: 0, spare: 0, delay: 0 }));
    expect(sync.step(3)).toEqual([0, 7]);
    expect(decodeInput(packets[0])).toMatchObject({ epoch: 5, start: 0, keys: [0, 0, 0], ack: 0, delay: 2 });
  });
});

describe('觀戰', () => {
  it('照順序播，重複的不算，缺了一段會知道', () => {
    const replay = new Replay(3, 100);
    replay.receive(3, 96, [[0, 0], [0, 0], [0, 0], [0, 0], [1, 2], [3, 4]]);
    replay.receive(3, 98, [[9, 9], [9, 9]]);
    replay.receive(2, 102, [[9, 9]]);
    expect([replay.step(), replay.step(), replay.step()]).toEqual([[1, 2], [3, 4], null]);
    expect(replay.broken).toBe(false);
    replay.receive(3, 105, [[5, 5]]);
    expect(replay.broken).toBe(true);
  });

  it('落後太多就播快一點，快沒了就慢一點', () => {
    const replay = new Replay(1, 0), feed = (count: number) => replay.receive(1, replay.frame + replay.ahead, Array.from({ length: count }, (): [number, number] => [0, 0]));
    expect(replay.pace).toBeGreaterThan(1);
    feed(15);
    expect(replay.pace).toBe(1);
    feed(200);
    expect(replay.pace).toBeLessThan(0.5);
  });
});

describe('封包', () => {
  it('寫進去和讀出來一樣；長度不對的不收', () => {
    const input = { epoch: 255, start: 70_000, keys: [0, 65535, 4095], ack: 69_999, spare: -3, delay: 7 }, bytes = encodeInput(input);
    expect(decodeInput(bytes)).toEqual(input);
    expect(decodeInput(bytes.slice(0, -1))).toBeNull();
    expect(decodeWatch(encodeWatch(2, 9, [[1, 2], [3, 4]]))).toEqual({ epoch: 2, start: 9, pads: [[1, 2], [3, 4]] });
    expect(decodeCheck(encodeCheck(2, 3, 0xdeadbeef))).toEqual({ epoch: 2, frame: 3, print: 0xdeadbeef });
    const state = decodeState(encodeState(2, 3, Uint8Array.of(9, 8, 7)))!;
    expect([state.epoch, state.frame, ...state.zipped]).toEqual([2, 3, 9, 8, 7]);
    expect(pingTime(encodePing(Kind.Ping, 4_000_000_000))).toBe(4_000_000_000);
    expect(decodePad(encodePad(0xabcd, 65_537))).toEqual({ keys: 0xabcd, order: 1 });
    expect(decodePad(encodePad(1, 1).slice(0, 4))).toBeNull();
  });
});
