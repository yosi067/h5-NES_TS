/**
 * 疊在畫面上的卡片：邀請、加入、求救、帳號。樣子和朋友分享連結的卡片一樣（.invite），開著的時候遊戲先停著。
 */
import { online } from '../app/online';
import { getRomCatalogEntry, getRomCoverUrl } from '../catalog/machines';
import { romCatalog } from '../lobby/lobby-view';
import { largeCover, loadCoverList } from '../room3d/covers';
import { gameHold } from '../session/auto-pause';
import { syncBackButton } from '../session/back-button';
import { escapeHtml } from '../ui/html';

export interface CardAction { label: string; main?: boolean; run(card: Card): void | Promise<void> }
export interface CardOptions {
  kicker: string;
  title: string;
  about?: string;
  /** 封面：這款遊戲的盒裝圖、一張圖片，或一段 SVG。 */
  cover?: { file: string } | { image: string } | { svg: string };
  actions: CardAction[];
  /** 額外的內容，放在按鈕上面。 */
  body?: HTMLElement;
  /** 關掉的時候。 */
  closed?(): void;
}

export interface Card { element: HTMLElement; close(): void }

let open: Card | null = null;

export const isCardOpen = (): boolean => open !== null;
export const closeCard = (): void => open?.close();
online.card = { isOpen: isCardOpen, close: closeCard };

function showCover(box: HTMLElement, cover: NonNullable<CardOptions['cover']>): void {
  if ('svg' in cover) { box.classList.add('is-code'); box.innerHTML = cover.svg; return; }
  const put = (url: string): void => {
    const image = new Image();
    image.alt = '';
    image.addEventListener('error', () => image.remove());
    image.src = url;
    if (url) box.append(image);
  };
  if ('image' in cover) { box.classList.add('is-screen'); put(cover.image); return; }
  void loadCoverList().then(() => {
    const rom = romCatalog.find(({ file }) => file === cover.file) ?? getRomCatalogEntry(cover.file);
    put(largeCover(rom)?.url ?? getRomCoverUrl(rom));
  });
}

/** 同時只有一張；開新的就收掉舊的。 */
export function openCard({ kicker, title, about, cover, actions, body, closed }: CardOptions): Card {
  open?.close();
  const element = document.createElement('div');
  element.className = 'invite online-card';
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-modal', 'true');
  element.setAttribute('aria-labelledby', 'online-card-title');
  element.tabIndex = -1;
  element.innerHTML = `
    <div class="invite-card">
      ${cover ? '<div class="invite-cover"></div>' : ''}
      <div class="invite-copy">
        <div class="invite-kicker">${escapeHtml(kicker)}</div>
        <h2 class="invite-title" id="online-card-title">${escapeHtml(title)}</h2>
        ${about ? `<p class="invite-about">${escapeHtml(about)}</p>` : ''}
        <div class="invite-actions"></div>
      </div>
    </div>`;
  const before = document.activeElement as HTMLElement | null, letGo = gameHold.hold();
  const card: Card = {
    element,
    close() {
      if (open !== card) return;
      open = null;
      element.remove();
      letGo();
      before?.focus?.({ preventScroll: true });
      closed?.();
      syncBackButton();
    },
  };
  if (cover) showCover(element.querySelector<HTMLElement>('.invite-cover')!, cover);
  const box = element.querySelector<HTMLElement>('.invite-actions')!;
  if (body) box.before(body);
  for (const { label, main, run } of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (main) button.className = 'invite-start';
    button.addEventListener('click', () => {
      button.disabled = true;
      void Promise.resolve(run(card)).finally(() => { button.disabled = false; });
    });
    box.append(button);
  }
  element.addEventListener('keydown', (event) => { event.stopPropagation(); if (event.key === 'Escape') card.close(); });
  element.addEventListener('click', (event) => { if (event.target === element) card.close(); });
  open = card;
  document.body.append(element);
  element.focus({ preventScroll: true });
  syncBackButton();
  return card;
}
