/**
 * 3D 收藏室的入口。這個檔案會進主程式，所以保持很小；Three.js 與模型只在真的要用時才下載。
 *
 * 打開網頁一律是雜誌大廳，點了首頁的入口才開始載入 3D。
 * 網址加上 ?lobby=3d 可以直接進房間（自己加的書籤用）。
 *
 * 3D 與掌機畫面的切換也在這裡：顯示卡重置時房間會整個收掉，切換鈕、☰ 選單和 F8 都要留著，才能再把它叫回來。
 */
import { pageAssetUrl } from './asset-url';
import { fitCoverTitle } from '../lobby/cover-title';
import { setLobbyCrtPreviewPacer } from '../lobby/crt-preview';
import { gameHold } from '../session/auto-pause';
import { syncBackButton } from '../session/back-button';
import { showToast } from '../ui/dialogs';
import type { QuickToggle, RoomApp } from './room-app';

let app: RoomApp | null = null;
let quick: QuickToggle | null = null;
let opening = false;
/** 顯示卡收回 3D 畫面的次數。 */
let losses = 0;

const playing = (): boolean => document.body.classList.contains('game-active');

function supportsRoom(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

function showCurtain(heading: string): { progress(ratio: number, text: string): void; lift(quick: boolean): void } {
  const curtain = document.createElement('div');
  curtain.setAttribute('role', 'status');
  curtain.style.cssText = 'position:fixed;inset:0;z-index:1200;display:grid;place-content:center;justify-items:center;gap:18px;background:#0b090d;color:#d9cbb8;font:15px/1.6 "Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif;transition:opacity 900ms';
  const title = document.createElement('strong');
  title.textContent = heading;
  title.style.cssText = 'color:#fff;font-size:22px';
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;gap:5px';
  const cells = Array.from({ length: 16 }, () => {
    const cell = document.createElement('i');
    cell.style.cssText = 'width:13px;height:20px;background:#2c2431;transition:background 200ms';
    bar.appendChild(cell);
    return cell;
  });
  const text = document.createElement('span');
  curtain.append(title, bar, text);
  // 全螢幕時只看得到全螢幕的那一塊。
  (document.fullscreenElement ?? document.body).appendChild(curtain);
  return {
    progress(ratio, label) {
      cells.forEach((cell, i) => { cell.style.background = i < Math.round(ratio * cells.length) ? '#ff4d97' : '#2c2431'; });
      text.textContent = label;
    },
    lift(quick) {
      if (quick) curtain.style.transitionDuration = '250ms';
      curtain.style.opacity = '0';
      curtain.style.pointerEvents = 'none';
      window.setTimeout(() => curtain.remove(), 950);
    },
  };
}

/** 顯示卡重置常發生在切到別的 App 的時候，等他回來再說。 */
function tell(message: string): void {
  if (document.hidden) document.addEventListener('visibilitychange', () => showToast(message), { once: true });
  else showToast(message);
}

/** 正在房間裡；還在準備的那幾秒也算。 */
export const isRoomOpen = (): boolean => opening || Boolean(app && !app.classicSelected);

/** 返回鍵：在房間裡先退一步，已經在房間中央就回雜誌大廳；還在準備時先不理會。 */
export function stepOutOfRoom(): void {
  if (!opening && app && !app.stepBack()) exitToClassic();
}

function exitToClassic(broken = false): void {
  if (!app) return;
  app.classicSelected = true;
  app.suspend();
  syncBackButton();
  if (!broken) return;
  // 這間房間救不回來了，先收掉；遊戲留在原本的畫面，想回 3D 再重新準備一間。
  app.dispose();
  app = null;
  losses++;
  tell(playing() ? '3D 畫面中斷，先切回原本的畫面；點「3D」可以再回來' : '3D 畫面中斷，先回到大廳；點「進入房間」可以再進來');
}

export async function openRoom3d(): Promise<void> {
  if (opening) return;
  if (app) {
    app.classicSelected = false;
    app.start();
    syncBackButton();
    return;
  }
  opening = true;
  syncBackButton();
  // 玩到一半重新準備房間：這幾秒看不到遊戲，先暫停。
  const held = playing(), letGo = held ? gameHold.hold() : null;
  const curtain = showCurtain(held ? '回到 3D 收藏室，遊戲先暫停' : '3D 電玩收藏室');
  curtain.progress(0.02, '開門中');
  // 載入期間暫停大廳電視的示範遊戲，把運算讓給載入。
  setLobbyCrtPreviewPacer(() => {});
  try {
    const { RoomApp: Room, QuickToggle: Quick } = await import('./room-app');
    app = await Room.create({ onProgress: curtain.progress, onExit: exitToClassic, onPlay: () => { mountToolsToggle(); quick?.place(); }, gentle: losses > 1 });
    quick ??= new Quick(switchView);
    app.start();
    document.body.classList.add('room3d-ready');
    mountToolsToggle();
    if (import.meta.env.DEV) (window as unknown as { room3d: RoomApp }).room3d = app;
  } catch (error) {
    console.error('3D 收藏室啟動失敗:', error);
    document.querySelector('.room3d')?.remove();
    document.body.classList.remove('room3d-live');
    app = null;
    setLobbyCrtPreviewPacer(null);
    showToast(playing() ? '3D 畫面暫時打不開，遊戲會繼續' : '3D 收藏室無法啟動，請繼續使用雜誌大廳');
  } finally {
    letGo?.();
    // 遊戲已經在跑了，趕快讓他看到。
    curtain.lift(held);
    opening = false;
    syncBackButton();
  }
}

/** 雜誌大廳封面下方的一整列入口：排在正常版面裡，不會浮在任何按鈕上面。 */
function mountLobbyBanner(): void {
  const header = document.querySelector('#rom-selector .lobby-cover-header');
  if (!header || document.getElementById('room3d-banner')) return;
  const button = document.createElement('button');
  button.id = 'room3d-banner';
  button.type = 'button';
  button.className = 'room3d-banner';
  button.innerHTML = '<span class="room3d-banner-copy"><b>走進 3D 收藏室</b><span>從架上拿卡帶，插進主機，直接開玩</span></span><span class="room3d-banner-go">進入房間</span>';
  button.style.setProperty('--room3d-photo', `url("${pageAssetUrl('assets/room3d/banner.webp')}")`);
  button.addEventListener('click', () => { void openRoom3d(); });
  header.insertAdjacentElement('afterend', button);
  fitCoverTitle();
}

/** 在 3D 與掌機畫面之間切換；從雜誌大廳開的遊戲、房間收掉之後，也都可以換到房間裡繼續玩。 */
function switchView(): void {
  if (!app || app.classicSelected) void openRoom3d(); else app.toggleHandheld();
}

/** F8：桌機的切換鍵。沒進過房間時不碰它。 */
function onSwitchKey(event: KeyboardEvent): void {
  const { classList } = document.body;
  if (event.key !== 'F8' || event.repeat || !playing() || !classList.contains('room3d-ready') || classList.contains('binding-capture')) return;
  event.preventDefault();
  event.stopPropagation();
  switchView();
}

/** 桌機掌機模式中「回到 3D 電視」的按鈕：放在既有工具列最前面，其他按鈕位置不變。 */
function mountReturnButton(): void {
  const hud = document.querySelector('.stage-hud-buttons');
  if (hud) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stage-btn room3d-return';
    button.title = '回到 3D 畫面（F8）';
    button.innerHTML = '<span class="stage-btn-glyph">▣</span><span class="stage-btn-label">3D 畫面</span><kbd>F8</kbd>';
    button.addEventListener('click', () => { button.blur(); switchView(); });
    hud.prepend(button);
  }
}

/** 手機：放在 ☰ 功能選單的第一項。選單比較晚才建立，所以等遊戲開始時再掛上。 */
function mountToolsToggle(): void {
  const body = document.querySelector('.mobile-tools-body');
  if (!body || body.querySelector('.room3d-toggle')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'stage-action room3d-toggle';
  button.innerHTML = '<span class="room3d-when-tv">切換成掌機模式</span><span class="room3d-when-handheld">回到 3D 畫面</span>';
  button.addEventListener('click', () => {
    document.querySelector<HTMLButtonElement>('.mobile-tools-head-actions [aria-label="關閉功能選單"]')?.click();
    switchView();
  });
  body.prepend(button);
}

export function setupRoom3dEntry(): void {
  if (!supportsRoom()) return;
  mountLobbyBanner();
  mountReturnButton();
  window.addEventListener('keydown', onSwitchKey, true);
  if (new URLSearchParams(window.location.search).get('lobby') === '3d') void openRoom3d();
}
