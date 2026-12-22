/**
 * 收藏室的 2D 介面：主機標籤帶、遊戲資訊卡、搜尋與遊戲中的控制列。
 */
import type { SystemKey } from '../app/types';
import { escapeHtml } from '../ui/html';

export interface TapeItem { system: SystemKey; label: string; count: number }

export interface GameCard {
  title: string;
  system: string;
  year: string;
  genre: string;
  players: string;
  description: string;
  cover: string;
  favorite: boolean;
}

export interface SearchHit { file: string; title: string; system: string; cover: string }

export interface HudActions {
  openSystem(system: SystemKey): void;
  back(): void;
  cycleMood(): void;
  openClassic(): void;
  openFile(): void;
  search(query: string): SearchHit[];
  openRom(file: string): void;
  insert(): void;
  insertHandheld(): void;
  toggleFavorite(): boolean;
  blow(): void;
  putBack(): void;
  handheld(): void;
  cycleView(): void;
  menu(): void;
  leaveGame(): void;
}

const icon = (path: string) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  back: icon('<path d="M15 5l-7 7 7 7"/>'),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  light: icon('<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.2.9 2V16h5.4v-.2c0-.8.3-1.5.9-2A6 6 0 0 0 12 3z"/>'),
  magazine: icon('<path d="M4 5h7v14H4zM13 5h7v14h-7z"/>'),
  file: icon('<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>'),
  handheld: icon('<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><rect x="8.5" y="5" width="7" height="6"/><path d="M9 15.5h3M10.5 14v3M15 15.5h.01"/>'),
  view: icon('<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>'),
  menu: icon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
};

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (html) node.innerHTML = html;
  return node;
}

export class Hud {
  readonly root = make('div', 'r3-hud');
  private readonly tapes = make('nav', 'r3-tapes');
  private readonly tools = make('div', 'r3-tools');
  private readonly title = make('div', 'r3-title');
  private readonly card = make('section', 'r3-card');
  private readonly play = make('div', 'r3-play');
  private readonly tag = make('div', 'r3-tag');
  private readonly hint = make('p', 'r3-hint');
  private readonly status = make('div', 'r3-status');
  private readonly searchPanel = make('section', 'r3-search');
  private readonly searchInput = make('input', 'r3-search-input');
  private readonly searchList = make('div', 'r3-search-list');
  private moodButton!: HTMLButtonElement;
  private favoriteButton!: HTMLButtonElement;
  private hintTimer = 0;
  private playTimer = 0;
  private searchReturn: HTMLElement | null = null;

  constructor(private readonly actions: HudActions) {
    this.tapes.setAttribute('aria-label', '選擇主機');
    this.card.setAttribute('aria-label', '遊戲資訊');
    this.status.setAttribute('role', 'status');
    this.status.className = 'r3-status r3-sr';
    this.buildTools();
    this.buildPlay();
    this.buildSearch();
    for (const node of [this.card, this.searchPanel, this.tag, this.play, this.title]) node.hidden = true;
    this.root.append(this.title, this.tools, this.tag, this.hint, this.tapes, this.card, this.searchPanel, this.play, this.status);
  }

  private button(parent: HTMLElement, className: string, iconHtml: string, text: string, onClick: () => void, key = ''): HTMLButtonElement {
    const button = make('button', className, `${iconHtml}<span>${escapeHtml(text)}</span>${key ? `<kbd>${key}</kbd>` : ''}`);
    button.type = 'button';
    button.title = key ? `${text}（${key}）` : text;
    button.setAttribute('aria-label', text);
    button.addEventListener('click', () => { button.blur(); onClick(); });
    parent.appendChild(button);
    return button;
  }

  private buildTools(): void {
    this.button(this.tools, 'r3-btn', ICONS.search, '搜尋', () => this.openSearch());
    this.moodButton = this.button(this.tools, 'r3-btn', ICONS.light, '燈光', () => this.actions.cycleMood());
    this.button(this.tools, 'r3-btn', ICONS.file, '讀取 ROM', () => this.actions.openFile());
    this.button(this.tools, 'r3-btn', ICONS.magazine, '雜誌大廳', () => this.actions.openClassic());
  }

  private buildPlay(): void {
    this.button(this.play, 'r3-btn', ICONS.handheld, '掌機模式', () => this.actions.handheld(), 'F8');
    this.button(this.play, 'r3-btn', ICONS.view, '換視角', () => this.actions.cycleView(), 'F10');
    this.button(this.play, 'r3-btn r3-desktop-only', ICONS.menu, '選單', () => this.actions.menu(), 'M');
    this.button(this.play, 'r3-btn', ICONS.back, '退出卡帶', () => this.actions.leaveGame(), 'Esc');
    // 滑過或點一下畫面就叫出控制列，三秒後自動收起，不擋遊戲。
    this.root.addEventListener('pointermove', () => this.wakePlay());
    this.root.addEventListener('pointerdown', () => this.wakePlay());
  }

  private buildSearch(): void {
    this.searchPanel.setAttribute('role', 'dialog');
    this.searchPanel.setAttribute('aria-label', '搜尋卡帶');
    this.searchInput.type = 'search';
    this.searchInput.placeholder = '遊戲名稱、主機或關鍵字';
    this.searchInput.setAttribute('aria-label', '搜尋卡帶');
    this.searchInput.addEventListener('input', () => this.renderHits());
    this.searchPanel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); this.closeSearch(); return; }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const hits = [...this.searchList.querySelectorAll<HTMLButtonElement>('button')];
      const at = hits.indexOf(document.activeElement as HTMLButtonElement);
      const next = at + (event.key === 'ArrowDown' ? 1 : -1);
      if (next < 0) this.searchInput.focus(); else hits[Math.min(next, hits.length - 1)]?.focus();
    });
    const head = make('div', 'r3-search-head');
    head.append(this.searchInput);
    this.button(head, 'r3-btn r3-plain', '', '關閉', () => this.closeSearch());
    this.searchPanel.append(head, this.searchList);
  }

  setTapes(items: TapeItem[]): void {
    this.tapes.replaceChildren(...items.map((item) => {
      const tape = make('button', 'r3-tape', `<b>${escapeHtml(item.label)}</b><small>${item.count}</small>`);
      tape.type = 'button';
      tape.dataset.system = item.system;
      tape.setAttribute('aria-label', `${item.label}，${item.count} 款`);
      tape.addEventListener('click', () => { tape.blur(); this.actions.openSystem(item.system); });
      return tape;
    }));
  }

  setActiveTape(system: SystemKey | null): void {
    this.tapes.querySelectorAll<HTMLElement>('.r3-tape').forEach((tape) => {
      const on = tape.dataset.system === system;
      tape.classList.toggle('is-on', on);
      tape.setAttribute('aria-pressed', String(on));
      if (on) tape.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    });
  }

  setMood(label: string): void {
    this.moodButton.querySelector('span')!.textContent = label;
    this.moodButton.title = `燈光：${label}`;
    this.moodButton.setAttribute('aria-label', `燈光：${label}，點一下切換`);
  }

  /** 架上標題與返回鈕；傳 null 代表回到房間全景。 */
  setShelfTitle(title: string | null, detail = ''): void {
    this.title.hidden = !title;
    this.title.replaceChildren();
    if (!title) return;
    this.button(this.title, 'r3-btn r3-back', ICONS.back, '回房間', () => this.actions.back());
    this.title.append(make('strong', '', escapeHtml(title)), make('span', '', escapeHtml(detail)));
  }

  setMode(mode: 'room' | 'shelf' | 'card' | 'busy' | 'play'): void {
    this.root.dataset.mode = mode;
    this.play.hidden = mode !== 'play';
    this.tapes.hidden = mode === 'busy' || mode === 'play' || mode === 'card';
    this.tools.hidden = mode === 'busy' || mode === 'play' || mode === 'card';
    if (mode !== 'room' && mode !== 'shelf') { this.showTag(null); this.closeSearch(); }
    if (mode !== 'shelf') this.title.hidden = true;
    if (mode !== 'card') this.card.hidden = true;
    if (mode === 'play') this.wakePlay();
  }

  private wakePlay(): void {
    if (this.root.dataset.mode !== 'play') return;
    this.play.classList.remove('is-idle');
    window.clearTimeout(this.playTimer);
    this.playTimer = window.setTimeout(() => this.play.classList.add('is-idle'), 3000);
  }

  showCard(card: GameCard): void {
    this.card.hidden = false;
    this.card.innerHTML = `
      ${card.cover ? `<img src="${escapeHtml(card.cover)}" alt="">` : ''}
      <div class="r3-card-copy">
        <p class="r3-card-system">${escapeHtml(card.system)}</p>
        <h2>${escapeHtml(card.title)}</h2>
        <dl><div><dt>年份</dt><dd>${escapeHtml(card.year)}</dd></div><div><dt>類型</dt><dd>${escapeHtml(card.genre)}</dd></div><div><dt>人數</dt><dd>${escapeHtml(card.players)}</dd></div></dl>
        <p class="r3-card-text">${escapeHtml(card.description)}</p>
      </div>
      <div class="r3-card-actions"></div>`;
    const row = this.card.querySelector<HTMLElement>('.r3-card-actions')!;
    const primary = this.button(row, 'r3-btn r3-primary', '', '插進主機', () => this.actions.insert());
    this.button(row, 'r3-btn', ICONS.handheld, '用掌機模式玩', () => this.actions.insertHandheld());
    this.favoriteButton = this.button(row, 'r3-btn r3-plain', '', '', () => this.setFavorite(this.actions.toggleFavorite()));
    this.setFavorite(card.favorite);
    this.button(row, 'r3-btn r3-plain', '', '吹一下', () => this.actions.blow());
    this.button(row, 'r3-btn r3-plain', '', '放回架上', () => this.actions.putBack());
    primary.focus({ preventScroll: true });
    this.announce(`${card.title}，${card.system}`);
  }

  private setFavorite(on: boolean): void {
    this.favoriteButton.querySelector('span')!.textContent = on ? '★ 最愛' : '☆ 加入最愛';
    this.favoriteButton.setAttribute('aria-pressed', String(on));
    this.favoriteButton.setAttribute('aria-label', on ? '從最愛移除' : '加入最愛');
    this.favoriteButton.classList.toggle('is-on', on);
  }

  /** 跟著 3D 物件走的小標籤。 */
  showTag(text: string | null, x = 0, y = 0, detail = ''): void {
    this.tag.hidden = !text;
    if (!text) return;
    const html = `<b>${escapeHtml(text)}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ''}`;
    if (this.tag.innerHTML !== html) this.tag.innerHTML = html;
    const half = this.tag.offsetWidth / 2 + 8;
    this.tag.style.transform = `translate(${Math.round(Math.min(Math.max(x, half), this.root.clientWidth - half))}px, ${Math.round(Math.max(y, 48))}px) translate(-50%, -100%)`;
  }

  showHint(text: string, seconds = 6): void {
    this.hint.textContent = text;
    this.hint.classList.add('is-on');
    window.clearTimeout(this.hintTimer);
    this.hintTimer = window.setTimeout(() => this.hint.classList.remove('is-on'), seconds * 1000);
  }

  hideHint(): void { this.hint.classList.remove('is-on'); }

  announce(text: string): void { this.status.textContent = text; }

  get searching(): boolean { return !this.searchPanel.hidden; }

  openSearch(): void {
    this.searchReturn = document.activeElement as HTMLElement | null;
    this.searchPanel.hidden = false;
    this.searchInput.value = '';
    this.renderHits();
    this.searchInput.focus();
  }

  closeSearch(): void {
    if (this.searchPanel.hidden) return;
    this.searchPanel.hidden = true;
    this.searchReturn?.focus?.({ preventScroll: true });
  }

  private renderHits(): void {
    const query = this.searchInput.value.trim();
    const hits = this.actions.search(query);
    if (!hits.length) {
      this.searchList.innerHTML = `<p>${query ? '架上找不到這款遊戲，換個關鍵字試試。' : '輸入名稱找卡帶；玩過和加入最愛的遊戲會先列在這裡。'}</p>`;
      return;
    }
    this.searchList.replaceChildren(...hits.map((hit) => {
      const row = make('button', 'r3-hit', `${hit.cover ? `<img src="${escapeHtml(hit.cover)}" alt="" loading="lazy">` : '<i></i>'}<span><b>${escapeHtml(hit.title)}</b><small>${escapeHtml(hit.system)}</small></span>`);
      row.type = 'button';
      row.addEventListener('click', () => { this.closeSearch(); this.actions.openRom(hit.file); });
      return row;
    }));
  }
}
