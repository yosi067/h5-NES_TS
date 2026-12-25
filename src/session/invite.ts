/**
 * 朋友分享的連結（?g=代號）：大廳準備好之後先介紹這款遊戲，按了「開始玩」才載入。
 * 一定要先按一下，瀏覽器才肯放出聲音；也免得一點開連結就下載幾十 MB。
 */
import type { RomInfo } from '../app/types';
import { gameId, idFromAddress } from '../catalog/game-link';
import { detectRomSystem, getRomCoverUrl, getRomDisplayName, MACHINES } from '../catalog/machines';
import { getRomMagazineMeta } from '../data/rom-metadata';
import { largeCover, loadCoverList } from '../room3d/covers';
import { showToast } from '../ui/dialogs';
import { escapeHtml } from '../ui/html';
import { syncBackButton } from './back-button';

let card: HTMLElement | null = null;

export const isInviteOpen = (): boolean => card !== null;

export function closeInvite(): void {
  card?.remove();
  card = null;
  syncBackButton();
}

/** 網址帶著代號就拿出來，並改回普通的大廳網址，重新整理才不會再問一次。 */
function takeId(): string | null {
  const id = idFromAddress(location.href);
  if (!id) return null;
  const home = new URL(import.meta.env.BASE_URL, location.href);
  // 其他參數留著；base 是相對路徑時，/g/代號/ 要自己退回大廳。
  const url = /\/g\/[^/]+\/$/.test(home.pathname) ? new URL('../../', home) : home;
  url.search = location.search;
  url.searchParams.delete('g');
  history.replaceState(history.state, '', url);
  return id;
}

/** 大廳的遊戲清單準備好之後呼叫一次；不是從分享連結來的就什麼都不做。 */
export function offerInvite(catalog: readonly RomInfo[], start: (file: string) => void): void {
  const id = takeId();
  if (!id) return;
  const rom = catalog.find((item) => gameId(item.file) === id);
  if (!rom) {
    showToast('這款遊戲已經不在架上了，看看別的吧', true);
    return;
  }
  const machine = MACHINES.find((item) => item.key === detectRomSystem(rom)), { year } = getRomMagazineMeta(rom);
  card = document.createElement('div');
  card.className = 'invite';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-labelledby', 'invite-title');
  card.tabIndex = -1;
  card.innerHTML = `
    <div class="invite-card">
      <div class="invite-cover"></div>
      <div class="invite-copy">
        <div class="invite-kicker">朋友找你玩</div>
        <h2 class="invite-title" id="invite-title">${escapeHtml(getRomDisplayName(rom))}</h2>
        <p class="invite-meta">${escapeHtml([machine?.title, year].filter(Boolean).join('　'))}</p>
        <p class="invite-about">${escapeHtml(rom.description?.trim() ?? '')}</p>
        <div class="invite-actions">
          <button class="invite-start" type="button">開始玩</button>
          <button class="invite-later" type="button">先逛逛大廳</button>
        </div>
      </div>
    </div>`;
  const cover = card.querySelector<HTMLElement>('.invite-cover')!;
  void loadCoverList().then(() => {
    const image = new Image();
    image.alt = '';
    image.src = largeCover(rom)?.url ?? getRomCoverUrl(rom);
    image.addEventListener('error', () => image.remove());
    if (image.src) cover.append(image);
  });
  card.querySelector('.invite-start')!.addEventListener('click', () => { closeInvite(); start(rom.file); });
  card.querySelector('.invite-later')!.addEventListener('click', closeInvite);
  card.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeInvite(); });
  document.body.append(card);
  card.focus({ preventScroll: true });
  syncBackButton();
}
