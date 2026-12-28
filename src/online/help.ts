/**
 * 「幫我過這關」：把遊戲的這一刻丟給朋友，朋友從同一個地方接著玩，過關了再還回來。
 */
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { getActiveBackend } from '../backends/registry';
import { gamePicture } from '../features/game-picture';
import { pictureUrl } from '../features/save-pictures';
import { hideResumeBanner } from '../saves/autosave';
import { showToast } from '../ui/dialogs';
import { api, type Moment } from './api';
import { currentGame, loadBorrowed, loadOwn } from './play';

/** 求救的時候用的核心，現在這顆讀不讀得懂；有些超任、FC 遊戲以前用備用核心（都標成 snes9x），自製核心也讀得懂。 */
const canRead = (core: string, now = getActiveBackend().saveKeyTag()): boolean => core === now || (core === 'snes9x' && ['snes', 'nes'].includes(now));

export class Help {
  moments: Moment[] = [];
  /** 正在幫誰過關。 */
  helping: Moment | null = null;

  constructor(private readonly me: () => number | null, private readonly changed: () => void) {}

  async refresh(): Promise<void> {
    try { this.moments = await api.moments(); this.changed(); } catch { /* 離線時就先不顯示 */ }
  }

  get mine(): Moment[] { return this.moments.filter(({ user, parent }) => user === this.me() && !parent); }
  /** 朋友在求救的。 */
  get calls(): Moment[] { return this.moments.filter(({ user, parent }) => user !== this.me() && !parent); }
  /** 朋友幫我過了的。 */
  get answers(): Moment[] {
    const mine = new Set(this.mine.map(({ id }) => id));
    return this.moments.filter(({ user, parent }) => user !== this.me() && parent && mine.has(parent));
  }

  get canAsk(): boolean { return currentGame() !== null && getActiveBackend().supportsSaveStates; }

  /** 丟出去；正在幫人過關的話，就是還給他。沒送成是 null。 */
  async send(): Promise<{ id: string; picture: string } | null> {
    const game = currentGame(), backend = getActiveBackend(), { helping } = this;
    if (!game || !backend.supportsSaveStates) return null;
    try {
      const picture = pictureUrl(await gamePicture() ?? document.createElement('canvas')), state = backend.captureSnapshot();
      if (!state) throw new Error('拿不到遊戲狀態');
      const id = await api.addMoment({ file: game.file, core: backend.saveKeyTag(), picture, parent: helping?.id ?? null }, state);
      this.helping = null;
      this.changed();
      return { id, picture };
    } catch (error) {
      console.warn('[求救] 沒有送出去:', error);
      showToast('沒有送出去，等一下再試');
      return null;
    }
  }

  /** 從那一刻開始玩。朋友幫我過的，就接回自己的進度。 */
  async open(moment: Moment): Promise<void> {
    const back = this.answers.includes(moment), loaded = await (back ? loadOwn : loadBorrowed)(moment.file);
    online.borrowNext = false;
    if (!loaded) return;
    hideResumeBanner();
    try {
      const state = await api.momentData(moment.id);
      if (runtime.currentCatalogFile !== moment.file || !canRead(moment.core) || !getActiveBackend().restoreSnapshot(state)) throw new Error('遊戲讀不了這個狀態');
      if (!back) this.helping = moment;
      showToast(back ? `${moment.name} 幫你過了，接著玩吧` : `過了之後打開選單，交給 ${moment.name}`, true);
      this.changed();
    } catch (error) {
      console.warn('[求救] 打不開:', error);
      showToast('這一關打不開了');
    }
  }

  async remove(moment: Moment): Promise<void> {
    await api.removeMoment(moment.id).catch(() => undefined);
    await this.refresh();
  }

  ended(): void { if (this.helping) { this.helping = null; this.changed(); } }
}
