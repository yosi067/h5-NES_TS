import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { Cloud, type CloudServer, decide, hashOf, type Notes, type Remote, type SaveStore } from '../src/online/cloud';

if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

const text = (value: string): Uint8Array => new Uint8Array(new TextEncoder().encode(value));
const read = (value: Uint8Array | null | undefined): string | null => value ? new TextDecoder().decode(value) : null;
let clock = 1000;

/** 伺服器：每一格留著全部的版本，時間最新的是現在的。 */
class Server implements CloudServer {
  readonly all: Array<Remote & { bytes: Uint8Array }> = [];
  online = true;
  private check(): void { if (!this.online) throw new Error('離線'); }
  private latest(key: string) { return this.all.filter((item) => item.key === key).sort((a, b) => b.at - a.at || b.id - a.id)[0]; }
  async list() { this.check(); return [...new Set(this.all.map((item) => item.key))].map((key) => this.latest(key)); }
  async get(id: number) { this.check(); return this.all.find((item) => item.id === id)!.bytes; }
  async put(key: string, at: number, hash: string, bytes: Uint8Array) {
    this.check();
    if (this.latest(key)?.hash !== hash) this.all.push({ id: this.all.length + 1, key, at, hash, size: bytes.length, bytes });
    return this.latest(key);
  }
  now(key: string) { return read(this.latest(key)?.bytes); }
  versions(key: string) { return this.all.filter((item) => item.key === key).map((item) => read(item.bytes)); }
}

/** 一台裝置。 */
class Device implements SaveStore {
  readonly saves = new Map<string, Uint8Array>();
  readonly times = new Map<string, number>();
  readonly reads: string[] = [];
  playing = '';
  notes: Notes = {};
  arrived: string[] = [];
  readonly cloud: Cloud;
  constructor(server: Server) {
    this.cloud = new Cloud(this, server, { load: () => structuredClone(this.notes), save: (notes) => { this.notes = structuredClone(notes); } }, undefined, (keys) => this.arrived.push(...keys), () => clock);
  }
  async list() { return new Map([...this.saves].map(([key, bytes]) => [key, read(bytes)!])); }
  async read(key: string) { this.reads.push(key); return this.saves.get(key) ?? null; }
  async write(key: string, bytes: Uint8Array, at: number) { this.saves.set(key, bytes); if (key.startsWith('state')) this.times.set(key, at); return true; }
  time(key: string) { return this.times.get(key) ?? null; }
  busy(key: string) { return key === this.playing; }
  /** 即時存檔有記時間，遊戲內存檔沒有。 */
  save(key: string, value: string) { this.saves.set(key, text(value)); if (key.startsWith('state')) this.times.set(key, clock); }
  get(key: string) { return read(this.saves.get(key)); }
}

let server: Server, phone: Device, laptop: Device;
beforeEach(() => { clock = 1000; server = new Server(); phone = new Device(server); laptop = new Device(server); });
const later = (ms = 1000): void => { clock += ms; };

describe('該上傳還是下載', () => {
  const at = (hash: string, time: number | null) => ({ hash, at: time! });
  it.each([
    ['兩邊都沒有', null, null, null, 'none'],
    ['只有雲端有', null, at('a', 1), null, 'down'],
    ['只有這台有', at('a', 5), null, null, 'up'],
    ['一樣', at('a', 5), at('a', 1), null, 'agree'],
    ['只有雲端變了', at('a', 5), at('b', 1), 'a', 'down'],
    ['只有這台變了', at('b', 5), at('a', 9), 'a', 'up'],
  ])('%s', (_, local, remote, base, step) => { expect(decide(local, remote, base, 50).step).toBe(step); });

  it('只有這台變了，時鐘再慢也要排在後面', () => { expect(decide(at('b', 5), at('a', 9), 'a', 50).at).toBe(10); });
  it('兩邊都變了，舊的那份也要送上去留著', () => {
    expect(decide(at('b', 5), at('c', 9), 'a', 50)).toEqual({ step: 'up', at: 5, then: 'down' });
    expect(decide(at('b', 12), at('c', 9), 'a', 50)).toEqual({ step: 'up', at: 12 });
    expect(decide(at('b', null), at('c', 9), null, 50)).toEqual({ step: 'up', at: 1, then: 'down' });
    expect(decide(at('b', null), null, null, 50)).toEqual({ step: 'up', at: 50 });
  });
});

describe('兩台裝置', () => {
  it('手機存的，電腦打開就有；電腦接著玩，手機也會跟上', async () => {
    phone.save('state_0', '第一關');
    await phone.cloud.sync();
    await laptop.cloud.sync();
    expect(laptop.get('state_0')).toBe('第一關');
    expect(laptop.arrived).toEqual(['state_0']);
    expect(laptop.time('state_0')).toBe(1000);
    later();
    laptop.save('state_0', '第二關');
    await laptop.cloud.sync();
    await phone.cloud.sync();
    expect(phone.get('state_0')).toBe('第二關');
    // 都一樣了就不用再讀、再傳。
    phone.reads.length = 0;
    await phone.cloud.sync();
    expect(phone.reads).toEqual([]);
    expect(server.all).toHaveLength(2);
  });

  it('兩台都離線玩過：比較新的贏，另一份留在歷史裡', async () => {
    phone.save('state_0', '起點');
    await phone.cloud.sync();
    await laptop.cloud.sync();
    later(); laptop.save('state_0', '電腦的進度');
    later(); phone.save('state_0', '手機的進度');
    await phone.cloud.sync();
    await laptop.cloud.sync();
    expect([phone.get('state_0'), laptop.get('state_0'), server.now('state_0')]).toEqual(['手機的進度', '手機的進度', '手機的進度']);
    expect(server.versions('state_0')).toContain('電腦的進度');
  });

  it('遊戲內存檔：新裝置自己產生的空白存檔，不會蓋掉真的進度', async () => {
    phone.save('sram_a', '五十級');
    await phone.cloud.sync();
    // 電腦還沒同步過就開了遊戲，遊戲自己寫了一份空白的。
    later(); laptop.save('sram_a', '空白');
    await laptop.cloud.sync();
    expect(laptop.get('sram_a')).toBe('五十級');
    expect(server.now('sram_a')).toBe('五十級');
    expect(server.versions('sram_a')).toContain('空白');
  });

  it('遊戲內存檔沒有記時間：離線時存的，以發現的時候為準', async () => {
    phone.save('sram_a', '一');
    await phone.cloud.sync();
    await laptop.cloud.sync();
    later(); phone.save('sram_a', '手機離線玩'); await phone.cloud.look();
    later(); laptop.save('sram_a', '電腦後來玩'); await laptop.cloud.sync();
    later(100_000); await phone.cloud.sync();
    expect(phone.get('sram_a')).toBe('電腦後來玩');
    expect(server.versions('sram_a')).toContain('手機離線玩');
  });

  it('清掉瀏覽器資料之後，全部都補得回來', async () => {
    phone.save('state_0', '存檔'); phone.save('sram_a', '電池');
    await phone.cloud.sync();
    phone.saves.clear(); phone.times.clear(); phone.notes = {};
    await phone.cloud.sync();
    expect([phone.get('state_0'), phone.get('sram_a')]).toEqual(['存檔', '電池']);
  });

  it('從備份還原的進度，不會被雲端上的舊進度蓋掉', async () => {
    phone.save('sram_a', '雲端的'); await phone.cloud.sync();
    later(); laptop.save('sram_a', '備份裡的'); await laptop.cloud.restored(['sram_a']);
    await laptop.cloud.sync();
    expect([laptop.get('sram_a'), server.now('sram_a')]).toEqual(['備份裡的', '備份裡的']);
  });

  it('正在玩的那一款先不換，離開之後才換', async () => {
    phone.save('sram_a', '一'); await phone.cloud.sync(); await laptop.cloud.sync();
    later(); phone.save('sram_a', '二'); await phone.cloud.sync();
    laptop.playing = 'sram_a';
    await laptop.cloud.sync();
    expect(laptop.get('sram_a')).toBe('一');
    laptop.playing = '';
    await laptop.cloud.sync();
    expect(laptop.get('sram_a')).toBe('二');
  });

  it('離線時不會出事，網路回來就補上', async () => {
    server.online = false;
    phone.save('state_0', '離線存的');
    await phone.cloud.sync();
    expect(phone.cloud.state.error).toBe('offline');
    server.online = true;
    await phone.cloud.sync();
    expect(phone.cloud.state).toMatchObject({ error: '', count: 1, busy: false });
    expect(server.now('state_0')).toBe('離線存的');
  });

  it('同步到一半又存了一次：最後是新的那一份', async () => {
    phone.save('state_0', '舊');
    const job = phone.cloud.sync();
    later(); phone.save('state_0', '新');
    void phone.cloud.sync();
    await job;
    expect(server.now('state_0')).toBe('新');
  });

  it('下載的內容不對就不寫進來', async () => {
    phone.save('state_0', '好的'); await phone.cloud.sync();
    server.all[0].bytes = text('壞掉');
    await laptop.cloud.sync();
    expect(laptop.get('state_0')).toBeNull();
    expect(laptop.cloud.state.error).toBe('offline');
  });

  it('指紋是標準的 SHA-256', async () => { expect(await hashOf(text('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'); });
});
