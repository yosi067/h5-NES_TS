/**
 * 自架版才有的功能從這裡開始：和朋友連線、雲端存檔、手機手把、幫忙過關。
 * GitHub Pages 的版本不會載入，也不會打包到這些檔案。
 */
import './online.css';
import { online } from '../app/online';
import { runtime } from '../app/runtime';
import { getSafeStorage } from '../app/storage';
import { refreshToolsPanels } from '../features/player-features';
import { onSaveRecorded } from '../features/save-meta';
import { resetSpeedControls } from '../features/speed';
import { resyncNativeButtons } from '../input/native-input';
import { lobbyTools, romCatalog } from '../lobby/lobby-view';
import { isRoomOpen } from '../room3d/entry';
import { desktopStage } from '../ui/desktop-controls';
import { isAppDialogOpen, showToast } from '../ui/dialogs';
import { isGameLoading } from '../ui/loading-overlay';
import { Actions, closeMenus, type Parts } from './actions';
import { cloudServer, session } from './api';
import { closeCard, isCardOpen, openCard } from './cards';
import { Cloud, type Notes } from './cloud';
import { deviceSaves } from './device-saves';
import { Help } from './help';
import { floatEmoji, hintEmoji, setupEmojiBar, showKnock, showWaiting } from './hud';
import { Link } from './link';
import { currentMachine } from './machine';
import { Pads } from './pads';
import { renderPanels } from './panel';
import { Party } from './party';
import { currentGame, loadBorrowed } from './play';
import { renderShelf } from './shelf';

const VERSION = import.meta.env.VITE_BUILD ?? 'dev';
const NOTES_KEY = 'h5emu.cloud.v1', RELOADED_KEY = 'h5emu.reloaded';

/** 從連結來的（?room=、?help=）：拿出來並改回普通的網址，重新整理才不會再問一次。 */
function takeParam(name: string): string | null {
  const url = new URL(location.href), value = url.searchParams.get(name);
  if (value === null) return null;
  url.searchParams.delete(name);
  history.replaceState(history.state, '', url);
  return value;
}

function notesIn(storage: Storage | null): { load(): Notes; save(notes: Notes): void } {
  return {
    load() { try { return JSON.parse(storage?.getItem(NOTES_KEY) ?? '{}') as Notes; } catch { return {}; } },
    // 寫不進去也沒關係：下次當作第一次見面，照時間比。
    save(notes) { try { storage?.setItem(NOTES_KEY, JSON.stringify(notes)); } catch { /* 空間滿了 */ } },
  };
}

export function startOnline(): void {
  const link = new Link(`${location.origin.replace(/^http/, 'ws')}/api/ws`);
  let drawing = false;
  const changed = (): void => {
    if (drawing) return;
    drawing = true;
    window.setTimeout(() => { drawing = false; pads.sync(); renderShelf(parts, actions); renderPanels(parts, actions); }, 0);
  };
  const refreshPanels = (): void => { refreshToolsPanels(); desktopStage?.refresh(); changed(); };

  const party = new Party(link, {
    game: currentGame,
    machine: currentMachine,
    running: () => runtime.isRunning,
    load: loadBorrowed,
    tell: (message) => showToast(message, true),
    changed,
    react: floatEmoji,
    knocked: (knock) => showKnock(knock, (id, yes) => { void party.answer(id, yes); }),
    pad: (slot, keys, order) => pads.press(slot, keys, order),
    padSwap: (slot) => pads.swap(slot),
    joined() { closeCard(); closeMenus(); },
    aligned() { resetSpeedControls(); hintEmoji(); refreshPanels(); },
    released() { resyncNativeButtons(); refreshPanels(); },
  }, VERSION);
  const pads = new Pads(link, party, currentGame);
  const help = new Help(() => party.me?.id ?? null, changed);
  const cloud = new Cloud(deviceSaves, cloudServer, notesIn(getSafeStorage()), changed, (keys) => {
    lobbyTools?.refresh();
    refreshPanels();
    showToast(`☁️ 拿回 ${keys.length} 份在別處存的進度`, true);
  });

  // ---- 雲端存檔：開站、存檔後、離開遊戲、回到網頁時補齊 ----
  let queued: Promise<void> | null = null, timer = 0;
  /** 同時開兩個分頁時一次只有一頁在做。 */
  const sync = (): Promise<void> => queued ??= (async () => {
    const run = async (): Promise<void> => {
      queued = null;
      await cloud.sync();
      if (cloud.state.error === 'offline') syncSoon(30_000);
      renew();
    };
    await (navigator.locks ? navigator.locks.request('h5emu-cloud', run) : run());
  })();
  const syncSoon = (wait: number): void => { window.clearTimeout(timer); timer = window.setTimeout(() => { void sync(); }, wait); };
  onSaveRecorded(() => syncSoon(3000));
  link.on('saves', () => syncSoon(500));
  window.addEventListener('online', () => syncSoon(500));
  document.addEventListener('visibilitychange', () => syncSoon(document.hidden ? 300 : 0));
  window.addEventListener('pagehide', () => { void cloud.look(); });
  window.setInterval(() => { if (runtime.gameSessionActive && !document.hidden) void sync(); }, 60_000);

  const parts: Parts = { party, pads, help, cloud, sync };
  const actions = new Actions(parts);
  online.onStart = () => { party.started(); changed(); };
  online.onEnd = () => { party.ended(); help.ended(); syncSoon(1500); changed(); };
  online.onRestore = (keys) => { void cloud.restored(keys).then(sync); };

  setupEmojiBar(() => party.room?.members.some(({ slot, role }) => slot !== party.room!.slot && role !== 'pad') ?? false, (emoji) => party.react(emoji));
  let waited = false;
  window.setInterval(() => { const text = party.waiting; if (text || waited) showWaiting(text); waited = Boolean(text); }, 250);
  window.setInterval(() => { if (party.room) renderPanels(parts, actions); }, 1000);

  // 電腦的大廳要往下捲才看得到朋友：有人開房間就說一聲。
  let rooms = new Set<string>();
  link.on('friends', () => {
    const open = party.friends.filter(({ id, room, open: free }) => id !== party.me?.id && room && free), before = rooms;
    rooms = new Set(open.map(({ room }) => room!));
    const news = open.find(({ room }) => !before.has(room!));
    if (news && !runtime.gameSessionActive && !isCardOpen()) showToast(`${news.name} 開了房間，在玩「${news.game!.title}」`, true);
  });
  link.on('moments', () => { void help.refresh(); });
  /** 網站換了新版：在大廳就直接換過去；正在玩或在做別的事就先不打擾，回到大廳再換。每一版只試一次。 */
  const renew = (): void => {
    const { build } = party;
    if (VERSION === 'dev' || !build || build === VERSION || sessionStorage.getItem(RELOADED_KEY) === build) return;
    if (runtime.gameSessionActive || isGameLoading() || isRoomOpen() || isCardOpen() || isAppDialogOpen()) return;
    sessionStorage.setItem(RELOADED_KEY, build);
    location.reload();
  };
  link.on('hi', () => {
    void help.refresh();
    if (cloud.state.error) syncSoon(0);
    renew();
  });
  session.expired = () => {
    if (runtime.gameSessionActive) { showToast('登入過期了，離開遊戲後重新整理再登入', true); return; }
    openCard({ kicker: '登入過期了', title: '要再登入一次', about: '這台裝置上的存檔都還在', actions: [{ label: '重新登入', main: true, run: () => location.reload() }] });
  };

  const room = takeParam('room'), moment = takeParam('help');
  /** 遊戲清單到了才知道是哪一款。 */
  const ready = window.setInterval(() => {
    if (!romCatalog.length || !document.querySelector('.lobby-tools')) return;
    window.clearInterval(ready);
    changed();
    if (room) void actions.offerRoom(room); else if (moment) void actions.offerMoment(moment);
  }, 100);

  // 給瀏覽器檢查（tests/browser/online.mjs）和除錯用。
  Object.assign(window, { h5online: parts });
  link.connect();
  void sync();
}
