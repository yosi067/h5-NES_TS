/**
 * 遊戲畫面上的小東西：正在等誰、朋友敲門、互丟表情。都不擋按鈕，也不會讓遊戲停下來。
 */
import { getSafeStorage } from '../app/storage';
import { gameHold } from '../session/auto-pause';
import { showToast } from '../ui/dialogs';
import { escapeHtml } from '../ui/html';
import type { Knock } from './party';

export const EMOJI = ['👍', '😂', '😱', '🎉', '😭', '❤️'];
const HINT_KEY = 'h5emu.emoji-hint.v1';

let pill: HTMLElement | null = null;

/** 畫面上方的一行字；null 就收起來。 */
export function showWaiting(text: string | null): void {
  if (!text) { pill?.remove(); pill = null; return; }
  if (!pill) {
    pill = document.createElement('div');
    pill.className = 'online-wait';
    pill.setAttribute('role', 'status');
    document.body.append(pill);
  }
  if (pill.textContent !== text) pill.textContent = text;
}

/** 朋友想加入：好，或先不要。過 25 秒沒理他就當作先不要。 */
export function showKnock({ id, name, want }: Knock, answer: (id: number, yes: boolean) => void): void {
  document.querySelector('.online-knock')?.remove();
  const banner = document.createElement('div');
  banner.className = 'resume-banner online-knock';
  banner.setAttribute('role', 'alert');
  banner.innerHTML = `<b>${escapeHtml(name)} ${want === 'play' ? '想一起玩' : '想看你玩'}</b><button type="button" class="resume-banner-go">好啊</button><button type="button" class="resume-banner-close" aria-label="先不要">✕</button>`;
  const done = (yes: boolean): void => { if (!banner.isConnected) return; window.clearTimeout(timer); banner.remove(); answer(id, yes); };
  const timer = window.setTimeout(() => done(false), 25_000);
  banner.querySelector('.resume-banner-go')!.addEventListener('click', () => done(true));
  banner.querySelector('.resume-banner-close')!.addEventListener('click', () => done(false));
  document.body.append(banner);
}

// ---- 表情 ----

/** 遊戲畫面在哪裡；3D 房間裡用整個視窗。 */
function pictureBox(): DOMRect {
  const box = document.body.classList.contains('room3d-live') ? null : document.querySelector('.screen-bezel')?.getBoundingClientRect();
  return box && box.width > 0 ? box : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
}

/** 從畫面底下飄上來。 */
export function floatEmoji(emoji: string, name: string): void {
  const box = pictureBox(), bubble = document.createElement('div');
  bubble.className = 'online-emoji';
  bubble.innerHTML = `<b>${escapeHtml(emoji)}</b><span>${escapeHtml(name)}</span>`;
  bubble.style.left = `${box.left + box.width * (0.2 + Math.random() * 0.6)}px`;
  bubble.style.top = `${box.bottom - 70}px`;
  bubble.style.setProperty('--rise', `${Math.round(Math.min(box.height * 0.6, 220))}px`);
  bubble.addEventListener('animationend', () => bubble.remove());
  document.body.append(bubble);
}

export function emojiButtons(send: (emoji: string) => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'online-emoji-row';
  for (const emoji of EMOJI) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = emoji;
    button.setAttribute('aria-label', `送出 ${emoji}`);
    button.addEventListener('click', () => send(emoji));
    row.append(button);
  }
  return row;
}

/** 點一下遊戲畫面，底下出現一排表情；過幾秒自己收起來。 */
export function setupEmojiBar(canUse: () => boolean, send: (emoji: string) => void): void {
  let bar: HTMLElement | null = null, timer = 0;
  const hide = (): void => { window.clearTimeout(timer); bar?.remove(); bar = null; };
  document.addEventListener('click', (event) => {
    const target = event.target as Element | null;
    if (bar?.contains(target)) return;
    if (bar) { hide(); return; }
    if (!target?.closest('.screen-bezel') || target.closest('button, a, input') || !canUse() || gameHold.paused) return;
    const box = pictureBox();
    bar = emojiButtons((emoji) => { hide(); send(emoji); });
    bar.classList.add('online-emoji-bar');
    bar.style.left = `${box.left + box.width / 2}px`;
    bar.style.bottom = `${window.innerHeight - box.bottom + 10}px`;
    bar.style.maxWidth = `${box.width - 12}px`;
    document.body.append(bar);
    timer = window.setTimeout(hide, 5000);
  });
}

/** 第一次和朋友一起時說一聲。 */
export function hintEmoji(): void {
  const storage = getSafeStorage();
  try {
    if (storage?.getItem(HINT_KEY)) return;
    storage?.setItem(HINT_KEY, '1');
  } catch { return; }
  window.setTimeout(() => showToast('點一下遊戲畫面，可以丟表情', true), 6000);
}
