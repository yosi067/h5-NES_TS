/**
 * 玩家按得到的每一件事：邀請、加入、手機手把、求救、找回進度、帳號。大廳和遊戲選單共用。
 */
import { renderSVG } from 'uqr';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { getActiveBackend } from '../backends/registry';
import { shareGame, shareLink } from '../features/share-game';
import { mobileTools } from '../features/player-features';
import { formatSaveTime } from '../features/save-meta';
import { getSaveKey } from '../saves/save-keys';
import { loadStateForUser } from '../saves/save-states';
import { convertOldSave, oldSaveKey } from '../saves/old-core-saves';
import { showRomSelector } from '../session/game-loader';
import { desktopStage } from '../ui/desktop-controls';
import { showAppConfirm, showToast } from '../ui/dialogs';
import { api, type Moment } from './api';
import { type CardAction, openCard } from './cards';
import type { Cloud } from './cloud';
import { deviceSaves, gameSaveKeys } from './device-saves';
import type { Help } from './help';
import { showWaiting } from './hud';
import type { Pads } from './pads';
import type { Friend, Party } from './party';
import { canPlay, canWatch, currentGame, loadOwn, titleOf } from './play';

export interface Parts { party: Party; pads: Pads; help: Help; cloud: Cloud; sync(): Promise<void> }

const here = (path: string): string => new URL(path, `${location.origin}/`).href;
const qr = (link: string): { svg: string } => ({ svg: renderSVG(link, { ecc: 'M', border: 2 }) });
const close: CardAction = { label: '關閉', run: (card) => card.close() };

/** 選單收起來，遊戲才會接著跑。 */
export function closeMenus(): void {
  mobileTools?.close();
  desktopStage?.closeDrawer();
}

/** 雲端存檔現在怎麼樣，一句話。 */
export function cloudText({ state }: Cloud): string {
  if (state.error === 'full') return '雲端滿了，新的存檔只留在這台裝置';
  if (state.error === 'offline') return '現在連不上，等一下會自己補上';
  if (state.at === null) return '正在檢查雲端的存檔…';
  return state.count ? `${state.count} 份存檔都在雲端` : '玩過的進度會自動存到雲端';
}

export class Actions {
  constructor(private readonly parts: Parts) {}

  // ---- 一起玩 ----

  /** 開好房間，給朋友連結。 */
  async invite(): Promise<void> {
    const { party } = this.parts;
    if (!await party.open()) return;
    const { code, game } = party.room!, link = here(`?room=${code}`), two = canPlay(game);
    closeMenus();
    openCard({
      kicker: two ? '找朋友一起玩' : '讓朋友看你玩',
      title: `房間 ${code}`,
      about: `朋友掃一下，或打開連結就${two ? '能加入' : '看得到'}`,
      cover: qr(link),
      actions: [
        { label: '傳連結給朋友', main: true, run: () => shareLink(link, game.title, two ? `一起玩「${game.title}」` : `來看我玩「${game.title}」`) },
        { label: '先繼續玩', run: (card) => card.close() },
      ],
    });
  }

  /** 朋友給的房間代碼。 */
  async offerRoom(code: string): Promise<void> {
    const room = await api.room(code).catch(() => null);
    if (!room) { showToast('這個房間已經關了', true); return; }
    const { name, game, open } = room;
    if (name && name === this.parts.party.me?.name) return;
    const play = open && canPlay(game);
    openCard({
      kicker: `${name} 找你${play ? '玩' : '看'}`,
      title: game.title,
      cover: { file: game.file },
      actions: [...this.joinActions(code, play, canWatch(game)), { label: '先逛逛大廳', run: (card) => card.close() }],
    });
  }

  private joinActions(code: string, play: boolean, watch: boolean): CardAction[] {
    const join = (role: 'play' | 'watch'): CardAction['run'] => async (card) => { card.close(); await this.parts.party.join(code, role); };
    return [
      ...(play ? [{ label: '一起玩', main: true, run: join('play') }] : []),
      ...(watch ? [{ label: play ? '看他玩就好' : '看他玩', main: !play, run: join('watch') }] : []),
    ];
  }

  /** 點了線上的朋友。 */
  openFriend({ id }: Friend): void {
    const friend = this.parts.party.friends.find((item) => item.id === id);
    if (!friend) return;
    const { name, game, room } = friend;
    if (!game) { showToast(`${name} 還沒開始玩`); return; }
    const play = canPlay(game);
    if (!canWatch(game)) { openCard({ kicker: `${name} 正在玩`, title: game.title, about: '這款還不能連線', cover: { file: game.file }, actions: [close] }); return; }
    const knock = (want: 'play' | 'watch'): CardAction['run'] => async (card) => {
      card.close();
      showWaiting(`已經問 ${name} 了…`);
      const code = await this.parts.party.knock(friend, want).finally(() => showWaiting(null));
      if (code) await this.parts.party.join(code, want); else showToast(`${name} 現在不方便`);
    };
    openCard({
      kicker: `${name} 正在玩`,
      title: game.title,
      cover: { file: game.file },
      actions: [
        ...(room ? this.joinActions(room, play && friend.open, true) : [
          ...(play ? [{ label: '問他能不能一起玩', main: true, run: knock('play') }] : []),
          { label: '問他能不能看', main: !play, run: knock('watch') },
        ]),
        close,
      ],
    });
  }

  // ---- 手機手把 ----

  async usePhone(): Promise<void> {
    const { party, pads } = this.parts;
    if (!await party.open()) return;
    closeMenus();
    openCard({
      kicker: '手機當手把',
      title: pads.count ? '再加一支手把' : '用手機相機掃一下',
      about: pads.count ? '這一支會是 2P' : '不用登入。先連上的是 1P，再來是 2P',
      cover: qr(here(`pad.html#${party.room!.pad}`)),
      actions: [close],
    });
  }

  // ---- 幫我過這關 ----

  async askHelp(): Promise<void> {
    const helping = this.parts.help.helping, sent = await this.parts.help.send();
    if (!sent) return;
    closeMenus();
    if (helping) { showToast(`✅ 交給 ${helping.name} 了`); return; }
    const title = runtime.currentGameTitle, link = here(`?help=${sent.id}`);
    openCard({
      kicker: '幫我過這關',
      title: '已經丟給朋友了',
      about: '有人幫你過了，大廳會跳出來',
      cover: { image: sent.picture },
      actions: [
        { label: '傳連結給朋友', main: true, run: () => shareLink(link, title, `「${title}」我卡關了，幫我過`) },
        { label: '繼續玩', run: (card) => card.close() },
      ],
    });
  }

  openMoment(moment: Moment): void {
    const { help, party } = this.parts, mine = moment.user === party.me?.id, back = help.answers.includes(moment);
    const start: CardAction = { label: back ? '從這裡接著玩' : '幫他過', main: true, run: async (card) => { card.close(); await help.open(moment); } };
    openCard({
      kicker: mine ? '等人幫你過' : back ? `${moment.name} 幫你過了` : `${moment.name} 卡關了`,
      title: titleOf(moment.file),
      cover: { image: moment.picture },
      actions: mine ? [{ label: '不用了，收回來', run: async (card) => { card.close(); await help.remove(moment); } }, close] : [start, close],
    });
  }

  async offerMoment(id: string): Promise<void> {
    const moment = await api.moment(id).catch(() => null);
    if (moment) this.openMoment(moment); else showToast('這一關已經有人過了，或是收回去了', true);
  }

  // ---- 找回以前的進度 ----

  async showHistory(): Promise<void> {
    const game = currentGame(), backend = getActiveBackend();
    if (!game) return;
    const keys: Array<[key: string, label: string, slot: number | 'auto' | null]> = [
      ...(backend.supportsSaveStates ? [[getSaveKey('auto'), '離開時自動存的', 'auto'], ...[0, 1, 2, 3, 4].map((slot) => [getSaveKey(slot), `第 ${slot + 1} 格`, slot])] as Array<[string, string, number | 'auto']> : []),
      ...(await gameSaveKeys()).map((key): [string, string, null] => [key, '遊戲裡存的', null]),
    ];
    const historyOf = async (key: string): Promise<Array<{ id: number; key: string; at: number }>> => {
      const saves = await api.history(key), oldKey = backend.id === 'wasm' ? oldSaveKey(key) : null;
      if (!oldKey) return saves;
      // 以前用備用核心存的也找得回來；換成現在這一組之後的就不用再列一次。
      const first = Math.min(...saves.map(({ at }) => at));
      return [...saves, ...(await api.history(oldKey)).filter(({ at }) => at < first)];
    };
    closeMenus();
    let versions;
    try {
      await this.parts.sync();
      versions = (await Promise.all(keys.map(async ([key, label, slot]) => (await historyOf(key)).map((save) => ({ ...save, label, slot, to: key }))))).flat().sort((a, b) => b.at - a.at);
    } catch { showToast('現在連不上，等一下再試'); return; }
    if (!versions.length) { showToast('這款遊戲在雲端還沒有存檔'); return; }
    const list = document.createElement('div');
    list.className = 'online-history';
    const card = openCard({ kicker: '找回以前的進度', title: game.title, about: '', body: list, actions: [close] });
    for (const save of versions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.innerHTML = `<b>${formatSaveTime(save.at)}</b><span>${save.label}</span>`;
      button.addEventListener('click', () => { card.close(); void this.goBack(game.file, save); });
      list.append(button);
    }
  }

  /** 放回原來那一格再照平常的方式讀；被換掉的那一份也還在雲端。 */
  private async goBack(file: string, { id, key, slot, to }: { id: number; key: string; slot: number | 'auto' | null; to: string }): Promise<void> {
    try {
      const saved = await api.save(id), bytes = key === to ? saved : convertOldSave(key, saved);
      if (!bytes) throw new Error('讀不懂');
      // 遊戲裡存的要重新開機才會讀，而且要等現在這一局收好才能換。
      if (slot === null) await showRomSelector();
      if (!await deviceSaves.write(to, bytes, Date.now())) throw new Error('放不下');
      await this.parts.cloud.restored([to]);
      void this.parts.sync();
      if (slot === null) { await loadOwn(file); return; }
      const ok = slot === 'auto' ? getActiveBackend().restoreSnapshot(bytes) : await loadStateForUser(slot);
      if (ok && slot === 'auto') online.resync?.();
      showToast(ok ? '✅ 已經回到那時候' : '❌ 這一份讀不了');
    } catch (error) {
      console.warn('[雲端存檔] 找不回來:', error);
      showToast('❌ 這一份拿不回來，等一下再試');
    }
  }

  // ---- 帳號 ----

  openAccount(): void {
    const { party, cloud } = this.parts, { me } = party;
    if (!me) { showToast('現在連不上，等一下再試'); return; }
    openCard({
      kicker: '你的帳號',
      title: me.name,
      about: cloudText(cloud),
      actions: [
        { label: '在別的裝置接著玩', main: true, run: () => this.showCode('在別的裝置接著玩', '10 分鐘內，用那台裝置掃一下', api.deviceCode) },
        ...(me.admin ? [{ label: '邀請新朋友', run: () => this.showCode('邀請新朋友', '7 天內有效，只能給一個人', api.invite, 'H5-EMU 一起玩') }] : []),
        { label: '登出', run: async (card) => {
          if (!await showAppConfirm('登出後，這台裝置上的存檔還會留著', '要登出嗎？')) return;
          card.close();
          await this.parts.sync();
          await api.logout().catch(() => undefined);
          location.reload();
        } },
      ],
    });
  }

  private async showCode(kicker: string, about: string, get: () => Promise<string>, share = ''): Promise<void> {
    let code: string;
    try { code = await get(); } catch { showToast('現在連不上，等一下再試'); return; }
    const link = here(`?invite=${code}`);
    openCard({
      kicker,
      title: code.replace(/^(.{4,5})(.{4,5})$/, '$1 $2'),
      about,
      cover: qr(link),
      actions: [{ label: share ? '傳連結給他' : '複製連結', main: true, run: () => shareLink(link, 'H5-EMU', share || '登入連結') }, close],
    });
  }

  // ---- 其他 ----

  share(): void { void shareGame(runtime.currentCatalogFile, runtime.currentGameTitle); }
}
