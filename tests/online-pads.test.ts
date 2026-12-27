import { beforeEach, describe, expect, it, vi } from 'vitest';
import { online } from '../src/app/online';
import type { GameInfo } from '../src/online/party';
import { FACE, padActions, padLook, SELECT, START } from '../src/online/pad-keys';
import { LAYOUT_ACTIONS } from '../src/ui/input-bindings';

const pressed = new Set<string>(), note = (player: number) => (_: string, action: string, down: boolean) => { if (down) pressed.add(`${player}P ${action}`); else pressed.delete(`${player}P ${action}`); };
vi.mock('../src/backends/active', () => ({ isFbNeoActive: () => false }));
vi.mock('../src/backends/fbneo/fbneo-backend', () => ({ fbneoCore: null }));
vi.mock('../src/input/actions', () => ({ performInputAction: (...all: [string, string, boolean]) => note(1)(...all) }));
vi.mock('../src/input/native-input', () => ({ performPlayer2Action: (...all: [string, string, boolean]) => note(2)(...all), supportsPlayerTwo: () => true }));
const { Pads } = await import('../src/online/pads');

const SYSTEMS = ['nes', 'gb', 'gg', 'sms', 'snes', 'genesis', 'arcade', 'n64'];

describe('手機手把的按鍵', () => {
  it.each(SYSTEMS)('%s：每顆都接到這台主機真的有的動作，而且不重複', (system) => {
    const look = padLook(system), actions = padActions(look).filter((action) => action !== null), known = LAYOUT_ACTIONS[look.layout].map(({ id }) => id);
    expect(known).toEqual(expect.arrayContaining(actions));
    expect(new Set(actions).size).toBe(actions.length);
    // 方向、開始、選擇（投幣）一定有。
    expect(actions.length).toBe(4 + look.faces.length + 2);
  });

  it('街機有幾顆按鈕就畫幾顆', () => {
    for (const buttons of [0, 1, 2, 3, 4, 6]) expect(padLook('arcade', buttons).faces).toHaveLength(buttons);
    expect(padActions(padLook('arcade', 2))).toMatchObject({ [FACE]: 'a', [FACE + 1]: 'b', [FACE + 2]: null, [START]: 'start', [SELECT]: 'coin' });
  });

  it('MD 的 A、B、C 和選單裡的標示一樣，接到超任手把的 Y、B、A', () => {
    const { layout, faces } = padLook('genesis');
    expect(layout).toBe('snes');
    expect(Object.fromEntries(faces.map(({ label, action }) => [label, action]))).toEqual({ A: 'y', B: 'b', C: 'a', X: 'l', Y: 'x', Z: 'r' });
  });
});

describe('手把分給誰', () => {
  const A = 1 << FACE + 1, B = 1 << FACE;
  let sent: Array<{ slot: number; data: { pad: { player: number; system: string; title: string } } }>, game: GameInfo | null, party: any, pads: InstanceType<typeof Pads>;
  const seats = (...slots: number[]): void => { party.room.members = [{ slot: 0, role: 'host' }, ...slots.map((slot) => ({ slot, role: 'pad' }))]; pads.sync(); };
  beforeEach(() => {
    pressed.clear(); sent = []; online.gate = null;
    game = { file: 'a.nes', title: '第一款', system: 'nes', alone: false };
    party = { hosting: true, path: null, room: { game, members: [] } };
    pads = new Pads({ send: (message: any) => { sent.push(message); return true; } } as any, party, () => game);
  });

  it('第一支是 1P、第二支是 2P；關掉的那一支按著的鍵會放開', () => {
    seats(1, 2);
    expect(sent.map(({ slot, data }) => [slot, data.pad.player])).toEqual([[1, 1], [2, 2]]);
    pads.press(1, A, 1); pads.press(2, B, 1);
    expect([...pressed]).toEqual(['1P a', '2P b']);
    seats(1);
    expect([...pressed]).toEqual(['1P a']);
  });

  it('晚到的舊封包不會蓋掉新的；編號繞一圈也沒問題', () => {
    seats(1);
    pads.press(1, A, 65_535); pads.press(1, 0, 0);
    expect([...pressed]).toEqual([]);
    pads.press(1, A, 65_535);
    expect([...pressed]).toEqual([]);
  });

  it('朋友加入之後 2P 是他的，手把都算 1P；按到一半也不會卡住', () => {
    seats(1, 2);
    pads.press(2, B, 1);
    online.gate = { next: () => null, done() {}, pace: 1 }; party.path = { ms: 1, direct: true };
    pads.sync();
    expect([...pressed]).toEqual([]);
    pads.press(2, B | A, 2);
    expect([...pressed].sort()).toEqual(['1P a', '1P b']);
  });

  it('換了一款：照著正在玩的變，就算房間還停在能連線的上一款；回大廳時先不變', () => {
    seats(1);
    game = { file: 'b.z64', title: '第二款', system: 'n64', alone: true }; pads.sync();
    expect(sent.at(-1)!.data.pad).toMatchObject({ system: 'n64', title: '第二款' });
    pads.press(1, 1 << START, 1);
    expect([...pressed]).toEqual(['1P start']);
    game = null; pads.sync();
    expect(sent).toHaveLength(2);
  });

  it('手把上按一下就換人', () => {
    seats(1);
    pads.press(1, A, 1); pads.swap(1);
    expect([...pressed]).toEqual([]);
    pads.press(1, A, 2);
    expect([...pressed]).toEqual(['2P a']);
    expect(sent.at(-1)!.data.pad.player).toBe(2);
  });
});
