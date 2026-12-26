/**
 * 手機當手把：把收到的按鍵接到目前的遊戲。第一支是 1P、第二支是 2P；和朋友連線時全部都是自己這一邊。
 */
import { online } from '../app/online';
import { isFbNeoActive } from '../backends/active';
import { fbneoCore } from '../backends/fbneo/fbneo-backend';
import { performInputAction } from '../input/actions';
import { performPlayer2Action, supportsPlayerTwo } from '../input/native-input';
import type { Link } from './link';
import { padActions, padLook, type PadLook } from './pad-keys';
import type { GameInfo, Party } from './party';

/** second：按鍵現在接在 2P；分到 2P 但遊戲只有一個手把、或位子讓給朋友時是 false。 */
interface Pad { player: 1 | 2; second: boolean; look: PadLook; keys: number; order: number; told: string }

export class Pads {
  private readonly pads = new Map<number, Pad>();
  /** 正在玩的這一款；回大廳挑遊戲時，手把還是上一款的樣子。 */
  private game: GameInfo | null = null;

  constructor(private readonly link: Link, private readonly party: Party, private readonly current: () => GameInfo | null) {}

  get count(): number { return this.pads.size; }

  /** 誰進來了、誰走了、換了哪一款：重新分配，並告訴每支手把該長什麼樣子。 */
  sync(): void {
    const { room } = this.party, slots = room && this.party.hosting ? room.members.filter(({ role }) => role === 'pad').map(({ slot }) => slot) : [];
    for (const [slot, pad] of [...this.pads]) if (!slots.includes(slot)) { this.apply(pad, 0); this.pads.delete(slot); }
    this.game = this.current() ?? this.game;
    const { system, title } = this.game ?? { system: 'nes', title: '' }, buttons = isFbNeoActive() ? fbneoCore?.getFireButtonCount() ?? 6 : 6;
    for (const slot of slots) {
      let pad = this.pads.get(slot);
      if (!pad) this.pads.set(slot, pad = { player: [...this.pads.values()].some(({ player }) => player === 1) ? 2 : 1, second: false, look: padLook(system, buttons), keys: 0, order: -1, told: '' });
      const second = pad.player === 2 && supportsPlayerTwo() && !(online.gate && this.party.path), player = second ? 2 : 1, told = JSON.stringify([player, system, buttons, title]);
      if (told === pad.told) continue;
      this.apply(pad, 0);
      Object.assign(pad, { second, look: padLook(system, buttons), told });
      this.link.send({ t: 'to', slot, data: { pad: { player, system, buttons, title } } });
    }
  }

  /** 手把上按了「1P／2P」。 */
  swap(slot: number): void {
    const pad = this.pads.get(slot);
    if (!pad) return;
    this.apply(pad, 0);
    pad.player = pad.player === 1 ? 2 : 1;
    this.sync();
  }

  press(slot: number, keys: number, order: number): void {
    const pad = this.pads.get(slot);
    // 直接相連的封包不保證先後：比現在還舊的不理。
    if (!pad || (pad.order >= 0 && ((order - pad.order) & 0xffff) > 0x8000)) return;
    pad.order = order;
    this.apply(pad, keys);
  }

  private apply(pad: Pad, keys: number): void {
    const changed = pad.keys ^ keys, { layout } = pad.look, press = pad.second ? performPlayer2Action : performInputAction;
    pad.keys = keys;
    padActions(pad.look).forEach((action, bit) => { if (action && changed >> bit & 1) press(layout, action, Boolean(keys >> bit & 1)); });
  }
}
