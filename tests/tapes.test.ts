import { beforeEach, describe, expect, it } from 'vitest';
import { LofiPlayer, type Tape } from '../src/room3d/lofi';
import { tapeLabels } from '../src/room3d/tape-deck';
import { clockText, SHORTEST, squeeze, TAPE_SECONDS, tapeGain, TapeWriter, unwind } from '../src/tapes/tape-sound';
import { TAPE_LIMIT, TapeStore } from '../src/tapes/tape-store';

const tone = (seconds: number, rate: number, channels = 1, level = 0.3) => Float32Array.from({ length: Math.round(seconds * rate) * channels }, (_, i) => Math.sin(Math.floor(i / channels) / rate * 2 * Math.PI * 440) * level * (i % channels ? 0.5 : 1));

describe('錄音帶的聲音', () => {
  it('錄下來再放出來，聲音和原本幾乎一樣', () => {
    const writer = new TapeWriter(), rate = 32000, source = tone(3, rate, 2);
    writer.push(source, 2, rate);
    const sound = writer.finish()!, [left, right] = unwind(sound);
    expect(sound).toMatchObject({ channels: 2, rate, seconds: 3 });
    expect(sound.data).toHaveLength(3 * rate * 2);
    let worst = 0;
    for (let i = rate; i < rate * 2; i++) worst = Math.max(worst, Math.abs(left[i] - source[i * 2]), Math.abs(right[i] - source[i * 2 + 1]));
    expect(worst).toBeLessThan(0.008);
    // 頭尾漸強漸弱，不會「啪」一聲。
    expect([left[0], left.at(-1)]).toEqual([0, 0].map((n) => expect.closeTo(n, 5)));
  });

  it('音樂響起之前的空白不錄，太短或沒聲音就不留', () => {
    const writer = new TapeWriter();
    for (let i = 0; i < 50; i++) writer.push(new Float32Array(3200), 1, 32000);
    expect(writer.seconds).toBe(0);
    expect(writer.finish()).toBeNull();
    writer.push(tone(SHORTEST - 0.5, 32000), 1, 32000);
    expect(writer.finish()).toBeNull();
    writer.push(tone(1, 32000), 1, 32000);
    expect(writer.finish()!.seconds).toBeCloseTo(SHORTEST + 0.5, 3);
  });

  it('滿了就停，不會超過一卷的長度', () => {
    const writer = new TapeWriter(), second = tone(1, 8000);
    let full = false, pushed = 0;
    while (!full && pushed < TAPE_SECONDS + 10) { full = writer.push(second, 1, 8000); pushed++; }
    expect(full).toBe(true);
    expect(writer.finish()!.seconds).toBe(TAPE_SECONDS);
  });

  it('中途換了取樣率，音高和長度都不變', () => {
    const writer = new TapeWriter();
    writer.push(tone(2, 32000), 1, 32000);
    for (let i = 0; i < 20; i++) writer.push(tone(0.1, 48000), 1, 48000);
    const sound = writer.finish()!;
    expect(sound.rate).toBe(32000);
    expect(sound.seconds).toBeCloseTo(4, 2);
  });

  it('壞掉的取樣不會弄壞整卷，小聲的會放大但有上限', () => {
    expect([squeeze(0), squeeze(1), squeeze(-1), squeeze(9)]).toEqual([128, 255, 1, 255]);
    const writer = new TapeWriter(), source = tone(2.5, 8000);
    source[100] = NaN;
    writer.push(source, 1, 8000);
    expect(unwind(writer.finish()!)[0].every(Number.isFinite)).toBe(true);
    expect(tapeGain(0.7)).toBe(1);
    expect(tapeGain(0.01)).toBe(4);
    expect(tapeGain(0)).toBe(1);
  });

  it('時間寫成 0:42', () => { expect([0, 42.9, 60, 119.9].map(clockText)).toEqual(['0:00', '0:42', '1:00', '1:59']); });
});

describe('錄音帶的架子', () => {
  const sound = () => { const writer = new TapeWriter(); writer.push(tone(2.5, 8000), 1, 8000); return writer.finish()!; };
  it('新的排在前面；放滿就要先丟一卷；不能存的瀏覽器只留在記憶體裡', async () => {
    const store = new TapeStore();
    await store.open();
    let told = 0;
    store.watch(() => { told++; });
    for (let i = 0; i < TAPE_LIMIT; i++) expect((await store.add({ ...sound(), file: `${i}.nes`, title: String(i), at: i }))?.kept).toBe(false);
    expect(store.full).toBe(true);
    expect(told).toBeGreaterThanOrEqual(TAPE_LIMIT);
    expect(store.list[0].title).toBe(String(TAPE_LIMIT - 1));
    const { id } = store.list[3];
    expect((await store.sound(id))!.length).toBe(20000);
    await store.remove(id);
    expect(store.full).toBe(false);
    expect(await store.sound(id)).toBeNull();
  });

  it('同一款錄了好幾卷，照先後編號；只有一卷就不編', () => {
    const info = (id: number, file: string) => ({ id, file, title: '自己的遊戲', at: 0, seconds: 42, channels: 1, rate: 1, peak: 1 });
    const list = tapeLabels([info(4, 'a.nes'), info(3, ''), info(2, 'b.nes'), info(1, 'a.nes')], (file) => ({ name: `遊戲 ${file[0]}`, file }));
    expect(list.map(({ number }) => number)).toEqual([2, 0, 0, 1]);
    expect(list[0].detail).toBe('第 2 卷　0:42');
    expect(list[1]).toMatchObject({ title: '自己的遊戲', detail: '0:42' });
  });
});

describe('電腦桌的播放器', () => {
  const tape = (id: number): Tape => ({ id, seconds: 5, title: `第 ${id} 卷`, detail: '', color: '#fff', day: '', number: 0 });
  let player: LofiPlayer;
  beforeEach(() => { player = new LofiPlayer(async () => null); });

  it('沒有錄音帶就換不過去，留在 lo-fi', () => {
    expect(player.switchShelf()).toBe(false);
    expect(player.tape).toBeNull();
  });

  it('前後換只在自己那一邊換，繞一圈回到頭', () => {
    player.setTapes([tape(3), tape(2), tape(1)]);
    expect(player.switchShelf()).toBe(true);
    expect(player.tape?.id).toBe(3);
    player.previous();
    expect(player.tape?.id).toBe(1);
    player.next();
    expect(player.tape?.id).toBe(3);
    player.next();
    expect(player.switchShelf()).toBe(true);
    expect(player.tape).toBeNull();
    // 換回來時接著剛剛那一卷。
    player.switchShelf();
    expect(player.tape?.id).toBe(2);
  });

  it('正在聽的那卷丟掉，就換到下一卷；一卷都不剩就回到 lo-fi', () => {
    player.setTapes([tape(3), tape(2), tape(1)]);
    player.playTape(1);
    player.setTapes([tape(3), tape(1)]);
    expect(player.tape?.id).toBe(1);
    player.setTapes([tape(3)]);
    expect(player.tape?.id).toBe(3);
    player.setTapes([]);
    expect(player.tape).toBeNull();
  });
});
