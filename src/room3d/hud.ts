/**
 * 收藏室的 2D 介面：主機展示列、燈光與音樂面板、遊戲資訊卡、搜尋與遊戲中的控制列。
 */
import { pageAssetUrl } from './asset-url';
import type { SystemKey } from '../app/types';
import { escapeHtml } from '../ui/html';

export interface ConsoleItem { system: SystemKey; label: string; count: number }
export interface MoodItem { label: string; swatch: [string, string] }
export interface MusicState { title: string; detail: string; color: string; playing: boolean; muted: boolean; volume: number }
/** 貓會到處換地方睡，所以沒有固定的按鈕，點牠才會走過去。 */
export type Place = 'sofa' | 'desk' | 'vending' | 'gacha' | 'cat';
export interface Choice { text: string; primary?: boolean; run(): void }

/** 展示列的主機圖（由 tools/room3d 從 3D 模型拍下），一張圖橫向排列。 */
const SHOTS: SystemKey[] = ['nes', 'gb', 'snes', 'arcade', 'gg', 'genesis', 'n64'];
const SHORT: Partial<Record<SystemKey, string>> = { nes: 'FC', gb: 'GB', snes: 'SFC', arcade: '街機', gg: 'GG', genesis: 'MD', n64: 'N64', sms: 'SMS' };

export interface GameCard {
  title: string;
  system: string;
  year: string;
  genre: string;
  players: string;
  description: string;
  cover: string;
  favorite: boolean;
  /** 從扭蛋裡轉到的：收集進度。 */
  note: string;
}

export interface SearchHit { file: string; title: string; system: string; cover: string }

export interface HudActions {
  openSystem(system: SystemKey): void;
  back(): void;
  pickMood(index: number): void;
  openPlace(place: Place): void;
  resume(): void;
  music(action: 'toggle' | 'next' | 'previous' | 'mute'): void;
  musicVolume(value: number): void;
  openClassic(): void;
  openFile(): void;
  search(query: string): SearchHit[];
  openRom(file: string): void;
  again(): void;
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
  music: icon('<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'),
  sound: icon('<path d="M4 10v4h3l5 4V6L7 10H4z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4"/>'),
  silent: icon('<path d="M4 10v4h3l5 4V6L7 10H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>'),
  previous: icon('<path d="M18 6v12l-9-6z" fill="currentColor"/><path d="M6 6v12"/>'),
  next: icon('<path d="M6 6v12l9-6z" fill="currentColor"/><path d="M18 6v12"/>'),
  playing: icon('<path d="M8 5.5v13M16 5.5v13" stroke-width="3.4"/>'),
  paused: icon('<path d="M8 5.5v13l11-6.5z" fill="currentColor"/>'),
  sofa: icon('<path d="M5 11V8a2.5 2.5 0 0 1 2.5-2.5h9A2.5 2.5 0 0 1 19 8v3"/><path d="M3 13a2 2 0 0 1 4 0v1.500h10V13a2 2 0 0 1 4 0v5H3zM5.500 18v2M18.500 18v2"/>'),
  desk: icon('<rect x="4" y="4.500" width="16" height="10" rx="1.500"/><path d="M12 14.500v4M8 18.500h8"/>'),
  gacha: icon('<circle cx="12" cy="8.5" r="6"/><path d="M6 8.500h12M7 14l-1.500 7.500h13L17 14"/><circle cx="12" cy="17.500" r="1.600"/>'),
  vending: icon('<rect x="5" y="2.500" width="14" height="19" rx="1.500"/><path d="M8 6h5v8H8zM16 6.500h.01M16 9.500h.01M8 18h8"/>'),
};

const PLACES: Array<[Exclude<Place, 'cat'>, string]> = [['sofa', '沙發'], ['desk', '電腦桌'], ['vending', '販賣機'], ['gacha', '扭蛋機']];

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (html) node.innerHTML = html;
  return node;
}

export class Hud {
  readonly root = make('div', 'r3-hud');
  /** 房間裡最下面兩排：繼續玩，以及可以走過去的地方。 */
  private readonly deck = make('div', 'r3-deck');
  private readonly resume = make('button', 'r3-resume');
  private readonly keys = make('div', 'r3-keys');
  private readonly dock = make('nav', 'r3-dock');
  private readonly places = make('nav', 'r3-places');
  private readonly moods = make('div', 'r3-panel r3-moods');
  private readonly music = make('section', 'r3-panel r3-music');
  private readonly offer = make('section', 'r3-panel r3-offer');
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
  private musicButton!: HTMLButtonElement;
  private readonly musicParts = {} as Record<'title' | 'detail' | 'toggle' | 'mute', HTMLElement> & { volume: HTMLInputElement };
  private favoriteButton!: HTMLButtonElement;
  private hintTimer = 0;
  private playTimer = 0;
  private searchReturn: HTMLElement | null = null;

  constructor(private readonly actions: HudActions) {
    this.dock.setAttribute('aria-label', '選擇主機');
    this.dock.style.setProperty('--shots', `url("${pageAssetUrl('assets/room3d/consoles.webp')}")`);
    this.places.setAttribute('aria-label', '房間裡的地方');
    this.offer.setAttribute('aria-label', '選項');
    this.card.setAttribute('aria-label', '遊戲資訊');
    this.status.setAttribute('role', 'status');
    this.status.className = 'r3-status r3-sr';
    this.buildTools();
    this.buildMusic();
    for (const [place, label] of PLACES) this.button(this.places, 'r3-btn r3-place', ICONS[place], label, () => this.actions.openPlace(place)).dataset.place = place;
    this.resume.type = 'button';
    this.resume.addEventListener('click', () => this.actions.resume());
    this.deck.append(this.resume, this.places);
    this.buildPlay();
    this.buildSearch();
    for (const node of [this.resume, this.keys, this.card, this.searchPanel, this.tag, this.play, this.title, this.moods, this.music, this.offer]) node.hidden = true;
    this.root.append(this.title, this.tools, this.tag, this.hint, this.keys, this.deck, this.dock, this.offer, this.moods, this.music, this.card, this.searchPanel, this.play, this.status);
    // 點面板以外的地方就收起來。
    this.root.ownerDocument.addEventListener('pointerdown', this.onOutside, true);
  }

  private button(parent: HTMLElement, className: string, iconHtml: string, text: string, onClick: () => void, key = ''): HTMLButtonElement {
    const button = make('button', className, `${iconHtml}<span>${escapeHtml(text)}</span>${key ? `<kbd>${key}</kbd>` : ''}`);
    button.type = 'button';
    button.title = key ? `${text}（${key}）` : text;
    button.setAttribute('aria-label', text);
    button.addEventListener('click', () => { this.release(button); onClick(); });
    parent.appendChild(button);
    return button;
  }

  /** 滑鼠點完就放開焦點，方向鍵才會回到 3D 畫面；用手把時要留著，才知道選到哪裡。 */
  private release(button: HTMLElement): void { if (!this.usingPad) button.blur(); }

  // ===== 手把 =====

  /** 開始用手把時顯示按鍵說明與選取框；碰滑鼠或觸控就收起來。 */
  setPad(on: boolean): void {
    this.root.classList.toggle('is-pad', on);
    this.keys.hidden = !on || !this.keys.childElementCount;
  }

  setKeys(items: Array<[string, string]>): void {
    this.keys.replaceChildren(...items.map(([key, text]) => make('span', '', `<kbd>${escapeHtml(key)}</kbd>${escapeHtml(text)}`)));
    this.keys.hidden = !this.usingPad || !items.length;
  }

  /** 目前畫面上可以選的按鈕；有面板打開時只在面板裡移動。 */
  private choices(): HTMLElement[] {
    const scope = [this.searchPanel, this.card, this.moods, this.music].find((node) => !node.hidden && !node.classList.contains('is-docked')) ?? this.root;
    return [...scope.querySelectorAll<HTMLElement>('button')].filter((node) => node.offsetParent !== null);
  }

  get usingPad(): boolean { return this.root.classList.contains('is-pad'); }

  /** 有沒有打開的浮動面板或搜尋。 */
  get modal(): boolean { return !this.searchPanel.hidden || !this.moods.hidden || (!this.music.hidden && !this.music.classList.contains('is-docked')); }
  get placeList(): Place[] { return PLACES.map(([place]) => place); }
  favorite(): void { this.favoriteButton.click(); }

  /** 手把選到的按鈕。 */
  get picked(): HTMLElement | null {
    const node = document.activeElement as HTMLElement | null;
    return node && this.choices().includes(node) ? node : null;
  }

  /** 往某個方向找最近的按鈕（y 往上為正）。 */
  step(dx: number, dy: number): boolean {
    const list = this.choices(), from = this.picked;
    if (!list.length) return false;
    if (!from) {
      const first = ['.r3-card .r3-primary', '.r3-offer .r3-primary', '.r3-resume', '.r3-place.is-on', '.r3-place'].map((path) => this.root.querySelector<HTMLElement>(path)).find((node) => node && list.includes(node));
      (first ?? list[0]).focus({ preventScroll: true });
      return true;
    }
    const at = from.getBoundingClientRect();
    let best: HTMLElement | null = null, nearest = Infinity;
    for (const node of list) {
      if (node === from) continue;
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2 - at.left - at.width / 2, y = at.top + at.height / 2 - box.top - box.height / 2;
      const along = x * dx + y * dy, side = Math.abs(x * dy) + Math.abs(y * dx);
      if (along < 6 || side > along * 6) continue;
      const cost = along + side * 2;
      if (cost < nearest) { nearest = cost; best = node; }
    }
    best?.focus();
    return best !== null;
  }

  // ===== 繼續玩 =====

  setResume(game: { title: string; detail: string; cover: string } | null): void {
    this.resume.hidden = !game;
    if (!game) return;
    this.resume.innerHTML = `${game.cover ? `<img src="${escapeHtml(game.cover)}" alt="">` : ''}<span><small>繼續玩　${escapeHtml(game.detail)}</small><b>${escapeHtml(game.title)}</b></span>`;
    this.resume.setAttribute('aria-label', `繼續玩 ${game.title}，${game.detail}玩過`);
  }

  private buildTools(): void {
    this.button(this.tools, 'r3-btn', ICONS.search, '搜尋', () => this.openSearch());
    this.moodButton = this.button(this.tools, 'r3-btn', ICONS.light, '燈光', () => this.togglePanel(this.moods, this.moodButton));
    this.musicButton = this.button(this.tools, 'r3-btn', ICONS.music, '音樂', () => this.togglePanel(this.music, this.musicButton));
    for (const button of [this.moodButton, this.musicButton]) button.setAttribute('aria-expanded', 'false');
    this.button(this.tools, 'r3-btn is-extra', ICONS.file, '讀取 ROM', () => this.actions.openFile());
    this.button(this.tools, 'r3-btn is-extra', ICONS.magazine, '雜誌大廳', () => this.actions.openClassic());
  }

  private readonly onOutside = (event: Event): void => {
    const target = event.target as Node;
    for (const [panel, button] of [[this.moods, this.moodButton], [this.music, this.musicButton]] as const) {
      if (!panel.hidden && !panel.classList.contains('is-docked') && !panel.contains(target) && !button.contains(target)) this.closePanel(panel, button);
    }
  };

  private togglePanel(panel: HTMLElement, button: HTMLButtonElement): void {
    if (!panel.hidden) { this.closePanel(panel, button); return; }
    this.closePanels();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    panel.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus({ preventScroll: true });
  }

  private closePanel(panel: HTMLElement, button: HTMLButtonElement): void {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }

  /** @returns 是否真的收起了什麼（Esc 先收面板，再離開）。 */
  closePanels(): boolean {
    let closed = false;
    for (const [panel, button] of [[this.moods, this.moodButton], [this.music, this.musicButton]] as const) {
      if (panel.hidden || panel.classList.contains('is-docked')) continue;
      this.closePanel(panel, button);
      closed = true;
    }
    return closed;
  }

  private buildMusic(): void {
    this.music.setAttribute('aria-label', '音樂播放器');
    const copy = make('div', 'r3-music-copy');
    const { musicParts: parts } = this;
    copy.append(parts.title = make('b', ''), parts.detail = make('small', ''));
    const row = make('div', 'r3-music-row');
    this.button(row, 'r3-btn r3-round', ICONS.previous, '上一首', () => this.actions.music('previous'));
    parts.toggle = this.button(row, 'r3-btn r3-round r3-primary', ICONS.playing, '暫停', () => this.actions.music('toggle'));
    this.button(row, 'r3-btn r3-round', ICONS.next, '下一首', () => this.actions.music('next'));
    parts.mute = this.button(row, 'r3-btn r3-round', ICONS.sound, '靜音', () => this.actions.music('mute'));
    parts.volume = make('input', 'r3-volume');
    Object.assign(parts.volume, { type: 'range', min: '0', max: '100' });
    parts.volume.setAttribute('aria-label', '音樂音量');
    parts.volume.addEventListener('input', () => this.actions.musicVolume(Number(parts.volume.value) / 100));
    row.append(parts.volume);
    this.music.append(copy, row);
  }

  setMusic(state: MusicState): void {
    const { title, detail, toggle, mute, volume } = this.musicParts;
    title.textContent = state.title;
    detail.textContent = state.detail;
    this.music.style.setProperty('--track', state.color);
    const swap = (node: HTMLElement, iconHtml: string, text: string) => { node.innerHTML = `${iconHtml}<span>${text}</span>`; node.setAttribute('aria-label', text); node.title = text; };
    swap(toggle, state.playing ? ICONS.playing : ICONS.paused, state.playing ? '暫停' : '播放');
    swap(mute, state.muted ? ICONS.silent : ICONS.sound, state.muted ? '取消靜音' : '靜音');
    mute.setAttribute('aria-pressed', String(state.muted));
    const level = Math.round((state.muted ? 0 : state.volume) * 100);
    volume.value = String(level);
    volume.style.setProperty('--level', `${level}%`);
    this.musicButton.classList.toggle('is-off', state.muted || !state.playing);
  }

  setMoods(items: MoodItem[]): void {
    this.moods.setAttribute('role', 'group');
    this.moods.setAttribute('aria-label', '房間燈光');
    this.moods.replaceChildren(...items.map((item, index) => {
      const button = make('button', 'r3-mood', `<i style="background:linear-gradient(180deg, ${item.swatch[0]}, ${item.swatch[1]})"></i><span>${escapeHtml(item.label)}</span>`);
      button.type = 'button';
      button.addEventListener('click', () => { this.closePanel(this.moods, this.moodButton); this.actions.pickMood(index); });
      return button;
    }));
  }

  /** 目前站在哪個地方；null 代表房間中央。 */
  setPlace(place: Place | null): void {
    this.places.querySelectorAll<HTMLElement>('.r3-place').forEach((node) => {
      const on = node.dataset.place === place;
      node.classList.toggle('is-on', on);
      node.setAttribute('aria-pressed', String(on));
    });
    this.root.dataset.place = place ?? '';
    this.music.classList.toggle('is-docked', place === 'desk');
    this.music.hidden = place !== 'desk';
    this.musicButton.hidden = place === 'desk';
    this.musicButton.setAttribute('aria-expanded', 'false');
    if (place !== 'vending' && place !== 'gacha') this.hideOffer();
  }

  /** 選好飲料或拿在手上時的說明與選項。 */
  showOffer(title: string, detail: string, choices: Choice[]): void {
    this.offer.hidden = false;
    this.hideHint();
    this.offer.replaceChildren(make('div', 'r3-offer-copy', `<b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small>`));
    const row = make('div', 'r3-offer-row');
    for (const choice of choices) this.button(row, `r3-btn${choice.primary ? ' r3-primary' : ''}`, '', choice.text, choice.run);
    this.offer.append(row);
    this.announce(`${title}，${detail}`);
  }

  hideOffer(): void { this.offer.hidden = true; }

  private buildPlay(): void {
    this.button(this.play, 'r3-btn r3-desktop-only', ICONS.handheld, '掌機模式', () => this.actions.handheld(), 'F8');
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

  setConsoles(items: ConsoleItem[]): void {
    this.dock.style.setProperty('--count', String(items.length));
    this.dock.replaceChildren(...items.map((item) => {
      const button = make('button', 'r3-console', `<i></i><span class="r3-console-name"><b class="is-long">${escapeHtml(item.label)}</b><b class="is-short">${escapeHtml(SHORT[item.system] ?? item.label)}</b><small>${item.count}</small></span>`);
      button.type = 'button';
      button.dataset.system = item.system;
      button.style.setProperty('--shot', String(Math.max(0, SHOTS.indexOf(item.system === 'sms' ? 'genesis' : item.system))));
      button.setAttribute('aria-label', `${item.label}，${item.count} 款`);
      button.addEventListener('click', () => { this.release(button); this.actions.openSystem(item.system); });
      return button;
    }));
  }

  setActiveConsole(system: SystemKey | null): void {
    this.dock.querySelectorAll<HTMLElement>('.r3-console').forEach((node) => {
      const on = node.dataset.system === system;
      node.classList.toggle('is-on', on);
      node.setAttribute('aria-pressed', String(on));
    });
  }

  setMood(index: number, label: string): void {
    this.moodButton.querySelector('span')!.textContent = label;
    this.moodButton.title = `燈光：${label}`;
    this.moodButton.setAttribute('aria-label', `燈光：${label}，點一下更換`);
    [...this.moods.children].forEach((node, i) => { node.classList.toggle('is-on', i === index); node.setAttribute('aria-pressed', String(i === index)); });
  }

  /** 架上標題與返回鈕；傳 null 代表回到房間全景。 */
  setTitle(title: string | null, detail = ''): void {
    this.title.hidden = !title;
    this.title.replaceChildren();
    if (!title) return;
    this.button(this.title, 'r3-btn r3-back', ICONS.back, '回房間', () => this.actions.back());
    this.title.append(make('strong', '', escapeHtml(title)), make('span', '', escapeHtml(detail)));
  }

  setMode(mode: 'room' | 'shelf' | 'spot' | 'card' | 'busy' | 'play'): void {
    this.root.dataset.mode = mode;
    this.play.hidden = mode !== 'play';
    this.dock.hidden = mode !== 'room' && mode !== 'shelf';
    this.places.hidden = mode !== 'room' && mode !== 'spot';
    this.deck.hidden = this.places.hidden;
    this.tools.hidden = mode === 'busy' || mode === 'play' || mode === 'card';
    this.closePanels();
    if (mode !== 'spot') this.setPlace(null);
    if (this.tools.hidden) { this.showTag(null); this.closeSearch(); }
    if (mode !== 'shelf' && mode !== 'spot') this.title.hidden = true;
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
        <p class="r3-card-system">${escapeHtml(card.system)}${card.note ? `<span>${escapeHtml(card.note)}</span>` : ''}</p>
        <h2>${escapeHtml(card.title)}</h2>
        <dl><div><dt>年份</dt><dd>${escapeHtml(card.year)}</dd></div><div><dt>類型</dt><dd>${escapeHtml(card.genre)}</dd></div><div><dt>人數</dt><dd>${escapeHtml(card.players)}</dd></div></dl>
        <p class="r3-card-text">${escapeHtml(card.description)}</p>
      </div>
      <div class="r3-card-actions"></div>`;
    const row = this.card.querySelector<HTMLElement>('.r3-card-actions')!;
    const primary = this.button(row, 'r3-btn r3-primary', '', '插進主機', () => this.actions.insert());
    this.button(row, 'r3-btn', ICONS.handheld, '用掌機模式玩', () => this.actions.insertHandheld());
    if (card.note) this.button(row, 'r3-btn r3-again', ICONS.gacha, '再轉一顆', () => this.actions.again());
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

  /** 架子前面，上方標題與下方主機列各佔掉幾個像素。 */
  insets(): { top: number; bottom: number } {
    const box = this.root.getBoundingClientRect(), item = this.dock.querySelector('.r3-console')?.getBoundingClientRect();
    return { top: this.tools.getBoundingClientRect().bottom - box.top + 6, bottom: item?.height ? box.bottom - item.top + 4 : 0 };
  }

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

  dispose(): void { this.root.ownerDocument.removeEventListener('pointerdown', this.onOutside, true); }
}
