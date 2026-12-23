/**
 * 3D 收藏室的入口。這個檔案會進主程式，所以保持很小；Three.js 與模型只在真的要用時才下載。
 *
 * 打開網頁一律是雜誌大廳，點了首頁的入口才開始載入 3D。
 * 網址加上 ?lobby=3d 可以直接進房間（自己加的書籤用）。
 */
import { pageAssetUrl } from './asset-url';
import { setLobbyCrtPreviewPacer } from '../lobby/crt-preview';
import { showToast } from '../ui/dialogs';
import type { RoomApp } from './room-app';

let app: RoomApp | null = null;
let opening = false;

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

function showCurtain(): { progress(ratio: number, text: string): void; lift(): void } {
  const curtain = document.createElement('div');
  curtain.setAttribute('role', 'status');
  curtain.style.cssText = 'position:fixed;inset:0;z-index:1200;display:grid;place-content:center;justify-items:center;gap:18px;background:#0b090d;color:#d9cbb8;font:15px/1.6 "Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif;transition:opacity 900ms';
  const title = document.createElement('strong');
  title.textContent = '3D 電玩收藏室';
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
  document.body.appendChild(curtain);
  return {
    progress(ratio, label) {
      cells.forEach((cell, i) => { cell.style.background = i < Math.round(ratio * cells.length) ? '#ff4d97' : '#2c2431'; });
      text.textContent = label;
    },
    lift() {
      curtain.style.opacity = '0';
      curtain.style.pointerEvents = 'none';
      window.setTimeout(() => curtain.remove(), 950);
    },
  };
}

function exitToClassic(broken = false): void {
  if (!app) return;
  app.classicSelected = true;
  app.suspend();
  if (!broken) return;
  app.dispose();
  app = null;
  document.body.classList.remove('room3d-ready');
}

export async function openRoom3d(): Promise<void> {
  if (opening) return;
  if (app) {
    app.classicSelected = false;
    app.start();
    return;
  }
  opening = true;
  const curtain = showCurtain();
  curtain.progress(0.02, '開門中');
  // 載入期間暫停大廳電視的示範遊戲，把運算讓給載入。
  setLobbyCrtPreviewPacer(() => {});
  try {
    const { RoomApp: Room } = await import('./room-app');
    app = await Room.create({ onProgress: curtain.progress, onExit: exitToClassic, onPlay: mountToolsToggle, onReturn: () => { void openRoom3d(); } });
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
    showToast('3D 收藏室無法啟動，請繼續使用雜誌大廳');
  } finally {
    curtain.lift();
    opening = false;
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
}

/** 在 3D 與掌機畫面之間切換；從雜誌大廳開的遊戲也可以換到房間裡繼續玩。 */
function switchView(): void {
  if (!app) return;
  if (app.classicSelected) void openRoom3d(); else app.toggleHandheld();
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
  if (new URLSearchParams(window.location.search).get('lobby') === '3d') void openRoom3d();
}
