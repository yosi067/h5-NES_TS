/**
 * 收藏室的 2D 介面：主機展示列、燈光與音樂面板、遊戲資訊卡、搜尋與遊戲中的控制列。
 */
import { pageAssetUrl } from './asset-url';
import type { SystemKey } from '../app/types';
import { escapeHtml } from '../ui/html';
import { dailyHtml, type DailyView } from './daily-panel';

export interface ConsoleItem { system: SystemKey; label: string; count: number }
export interface MoodItem { label: string; swatch: [string, string] }
export interface MusicState { title: string; detail: string; color: string; playing: boolean; muted: boolean; volume: number; /** 有幾卷錄音帶。 */ tapes: number; /** 正在放錄音帶，不是 lo-fi。 */ onTape: boolean }
/** 貓會到處換地方睡，電視和街機本來就很顯眼：這三個沒有固定的按鈕，點它們才會走過去。 */
export type Place = 'sofa' | 'desk' | 'vending' | 'gacha' | 'corner' | 'cat' | 'tv' | 'arcade';
type Stop = Exclude<Place, 'cat' | 'tv' | 'arcade'>;
/** 走過去之後，下方會有自己的選項列的地方。 */
const OFFERS: Array<Place | null> = ['vending', 'gacha', 'corner', 'tv', 'arcade'];
/** 有 icon 的是附帶的小工具，和主要的選項分開放；直拿的手機上只留圖示。 */
export interface Choice { text: string; icon?: 'save' | 'share'; primary?: boolean; disabled?: boolean; run(): void }

/** 展示列的主機圖（由 tools/room3d 從 3D 模型拍下），一張圖橫向排列。 */
const SHOTS: SystemKey[] = ['nes', 'gb', 'snes', 'arcade', 'gg', 'genesis', 'n64'];
const SHORT: Partial<Record<SystemKey, string>> = { nes: 'FC', gb: 'GB', snes: 'SFC', arcade: '街機', gg: 'GG', genesis: 'MD', n64: 'N64', sms: 'SMS' };

/** 資訊卡上的封面。原圖四周可能有補邊，crop 是真正圖面的範圍（佔整張圖的比例）。 */
export interface CardCover { url: string; aspect: number; crop: [x: number, y: number, w: number, h: number] }

export interface GameCard {
  title: string;
  system: string;
  year: string;
  genre: string;
  players: string;
  description: string;
  cover: CardCover | null;
  favorite: boolean;
  /** 從扭蛋裡轉到的：收集進度。 */
  note: string;
  /** 這款遊戲自己的示範畫面，直接在卡片上播。 */
  demo: HTMLCanvasElement | null;
}

export interface SearchHit { file: string; title: string; system: string; cover: string }

export interface HudActions {
  openSystem(system: SystemKey): void;
  back(): void;
  /** 直立手機：走到第幾站。 */
  station(index: number): void;
  pickMood(index: number): void;
  pickWeather(index: number): void;
  toggleFestive(): void;
  pickSort(index: number): void;
  /** 每日小挑戰：去做這一題、換一題、面板打開了。 */
  dailyGo(): void;
  dailySwap(): void;
  dailyOpened(): void;
  openPlace(place: Place): void;
  resume(): void;
  music(action: 'toggle' | 'next' | 'previous' | 'mute' | 'shelf'): void;
  dropTape(): void;
  record(): void;
  musicVolume(value: number): void;
  ambienceVolume(value: number): void;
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
  /** 把卡帶換成它的盒子來看。 */
  openBox(): void;
  handheld(): void;
  cycleView(): void;
  menu(): void;
  leaveGame(): void;
  cancelLoad(): void;
}

const icon = (path: string) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICONS = {
  back: icon('<path d="M15 5l-7 7 7 7"/>'),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'),
  light: icon('<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.2.9 2V16h5.4v-.2c0-.8.3-1.5.9-2A6 6 0 0 0 12 3z"/>'),
  sort: icon('<path d="M4 6h9M4 12h6M4 18h3M17 5v14M13.500 15.500L17 19l3.500-3.500"/>'),
  corner: icon('<rect x="3.500" y="4" width="17" height="16" rx="1.500"/><path d="M3.500 12.500h17M7 12.500V9.500h3v3M14.500 20v-3.500h3V20M13 12.500l2-4 2 4"/>'),
  magazine: icon('<path d="M4 5h7v14H4zM13 5h7v14h-7z"/>'),
  file: icon('<path d="M12 16V4M7 9l5-5 5 5M5 20h14"/>'),
  save: icon('<path d="M12 4v12M7 11l5 5 5-5M5 20h14"/>'),
  daily: icon('<rect x="4" y="5" width="16" height="15.500" rx="2"/><path d="M4 10h16M8.500 2.500v4M15.500 2.500v4M12 12.800l.9 1.800 2 .3-1.450 1.400.350 2-1.800-.95-1.800.95.350-2-1.450-1.400 2-.3z"/>'),
  done: icon('<rect x="4" y="5" width="16" height="15.500" rx="2"/><path d="M4 10h16M8.500 2.500v4M15.500 2.500v4M8.500 15l2.500 2.500 4.500-4.500"/>'),
  share: icon('<path d="M12 14.500V3M8 6.500L12 3l4 3.500M8 10H5.500v10.500h13V10H16"/>'),
  handheld: icon('<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><rect x="8.5" y="5" width="7" height="6"/><path d="M9 15.5h3M10.5 14v3M15 15.5h.01"/>'),
  box: icon('<path d="M4 7.500L12 3.500l8 4v9l-8 4-8-4z"/><path d="M4 7.500l8 4 8-4M12 11.500v9"/>'),
  view: icon('<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/>'),
  menu: icon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  music: icon('<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>'),
  sound: icon('<path d="M4 10v4h3l5 4V6L7 10H4z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.4 7.4 0 0 1 0 10.4"/>'),
  tape: icon('<rect x="2.500" y="5" width="19" height="14" rx="2"/><circle cx="8" cy="11.500" r="2"/><circle cx="16" cy="11.500" r="2"/><path d="M10 11.500h4M7 19l1.200-3.200h7.600L17 19"/>'),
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

const PLACES: Array<[Stop, string]> = [['sofa', '沙發'], ['desk', '電腦桌'], ['vending', '販賣機'], ['gacha', '扭蛋機'], ['corner', '收藏角']];
/** 天氣的選項；第一個是照日期決定。 */
const WEATHERS = ['自動', '晴', '雨', '雪'];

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
  private readonly stations = make('nav', 'r3-stations');
  private stationNames: readonly string[] = [];
  private readonly moods = make('div', 'r3-panel r3-moods');
  private readonly moodRow = make('div', 'r3-mood-row');
  private readonly weatherRow = make('div', 'r3-weather');
  private readonly sorts = make('div', 'r3-panel r3-sorts');
  private readonly daily = make('section', 'r3-panel r3-daily');
  private dailyButton!: HTMLButtonElement;
  private readonly music = make('section', 'r3-panel r3-music');
  private readonly offer = make('section', 'r3-panel r3-offer');
  private readonly tools = make('div', 'r3-tools');
  private readonly title = make('div', 'r3-title');
  private readonly card = make('section', 'r3-card');
  private readonly play = make('div', 'r3-play');
  private readonly tag = make('div', 'r3-tag');
  private readonly souvenir = make('button', 'r3-souvenir');
  private souvenirTimer = 0;
  private readonly hint = make('p', 'r3-hint');
  private readonly status = make('div', 'r3-status');
  private readonly searchPanel = make('section', 'r3-search');
  private readonly searchInput = make('input', 'r3-search-input');
  private readonly searchList = make('div', 'r3-search-list');
  private moodButton!: HTMLButtonElement;
  private musicButton!: HTMLButtonElement;
  private sortButton!: HTMLButtonElement;
  private festiveButton!: HTMLButtonElement;
  private readonly musicParts = {} as Record<'title' | 'detail' | 'toggle' | 'mute' | 'tape' | 'drop' | 'record', HTMLElement> & { volume: HTMLInputElement; ambience: HTMLInputElement };
  private favoriteButton!: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private hintTimer = 0;
  private playTimer = 0;
  private searchReturn: HTMLElement | null = null;

  constructor(private readonly actions: HudActions) {
    this.dock.setAttribute('aria-label', '選擇主機');
    this.dock.style.setProperty('--shots', `url("${pageAssetUrl('assets/room3d/consoles.webp')}")`);
    this.places.setAttribute('aria-label', '房間裡的地方');
    this.stations.setAttribute('aria-label', '走到另一面牆');
    this.offer.setAttribute('aria-label', '選項');
    this.card.setAttribute('aria-label', '遊戲資訊');
    this.status.setAttribute('role', 'status');
    this.status.className = 'r3-status r3-sr';
    this.buildDaily();
    this.buildTools();
    this.buildMusic();
    for (const [place, label] of PLACES) this.button(this.places, 'r3-btn r3-place', ICONS[place], label, () => this.actions.openPlace(place)).dataset.place = place;
    this.resume.type = 'button';
    this.resume.addEventListener('click', () => this.actions.resume());
    this.deck.append(this.resume, this.places);
    this.buildPlay();
    this.buildSearch();
    for (const node of [this.resume, this.keys, this.card, this.searchPanel, this.tag, this.play, this.title, this.moods, this.music, this.sorts, this.daily, this.dailyButton, this.offer, this.souvenir]) node.hidden = true;
    this.souvenir.type = 'button';
    this.root.append(this.title, this.tools, this.tag, this.hint, this.keys, this.stations, this.deck, this.dock, this.offer, this.sorts, this.moods, this.music, this.daily, this.souvenir, this.card, this.searchPanel, this.play, this.status);
    this.cancel = this.button(this.root, 'r3-btn r3-cancel', '', '取消', () => this.actions.cancelLoad());
    this.cancel.hidden = true;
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
    const asked = this.offer.classList.contains('is-hand') ? [this.offer] : [];
    const scope = [this.searchPanel, this.card, this.moods, this.music, this.sorts, this.daily, ...asked].find((node) => !node.hidden && !node.classList.contains('is-docked')) ?? this.root;
    return [...scope.querySelectorAll<HTMLButtonElement>('button')].filter((node) => node.offsetParent !== null && !node.disabled);
  }

  get usingPad(): boolean { return this.root.classList.contains('is-pad'); }

  /** 有沒有打開的浮動面板或搜尋。 */
  get modal(): boolean { return !this.searchPanel.hidden || this.panels.some(([panel]) => !panel.hidden && !panel.classList.contains('is-docked')); }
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
    this.root.classList.toggle('has-resume', Boolean(game));
    if (!game) return;
    this.resume.innerHTML = `${game.cover ? `<img src="${escapeHtml(game.cover)}" alt="">` : ''}<span><small>繼續玩　${escapeHtml(game.detail)}</small><b>${escapeHtml(game.title)}</b></span>`;
    this.resume.setAttribute('aria-label', `繼續玩 ${game.title}，${game.detail}玩過`);
  }

  // ===== 直立手機的站位 =====

  /** @param names 由左到右每一站的名稱 */
  setStations(names: readonly string[]): void { this.stationNames = names; }

  /** 直立的畫面才有站位列。 */
  setTall(tall: boolean): void { this.root.classList.toggle('is-tall', tall); }

  /** 中間寫現在在哪，兩邊寫再滑過去會是哪一面牆，也可以直接點。 */
  setStation(index: number): void {
    if (this.stations.dataset.at === String(index)) return;
    this.stations.dataset.at = String(index);
    const { stationNames: names } = this;
    const side = (at: number, arrow: string) => {
      const button = make('button', 'r3-station', names[at] ? arrow.replace('*', escapeHtml(names[at])) : '');
      button.type = 'button';
      button.disabled = !names[at];
      button.addEventListener('click', () => { this.release(button); this.actions.station(at); });
      return button;
    };
    const now = make('div', 'r3-station-now', `<b>${escapeHtml(names[index] ?? '')}</b><span>${names.map((_, i) => `<i${i === index ? ' class="is-on"' : ''}></i>`).join('')}</span>`);
    this.stations.replaceChildren(side(index - 1, '‹ *'), now, side(index + 1, '* ›'));
  }

  /** 浮動面板與叫出它的按鈕。 */
  private get panels(): Array<[HTMLElement, HTMLButtonElement]> { return [[this.moods, this.moodButton], [this.music, this.musicButton], [this.sorts, this.sortButton], [this.daily, this.dailyButton]]; }

  private buildTools(): void {
    this.sortButton = this.button(this.tools, 'r3-btn is-shelf', ICONS.sort, '排列', () => this.togglePanel(this.sorts, this.sortButton));
    this.button(this.tools, 'r3-btn', ICONS.search, '搜尋', () => this.openSearch());
    this.moodButton = this.button(this.tools, 'r3-btn', ICONS.light, '燈光', () => this.togglePanel(this.moods, this.moodButton));
    this.musicButton = this.button(this.tools, 'r3-btn', ICONS.music, '音樂', () => this.togglePanel(this.music, this.musicButton));
    for (const [, button] of this.panels) button.setAttribute('aria-expanded', 'false');
    this.buildAtmosphere();
    this.button(this.tools, 'r3-btn is-extra', ICONS.file, '讀取 ROM', () => this.actions.openFile());
    this.button(this.tools, 'r3-btn is-extra', ICONS.magazine, '雜誌大廳', () => this.actions.openClassic());
  }

  private readonly onOutside = (event: Event): void => {
    const target = event.target as Node;
    for (const [panel, button] of this.panels) {
      if (!panel.hidden && !panel.classList.contains('is-docked') && !panel.contains(target) && !button.contains(target)) this.closePanel(panel, button);
    }
  };

  private togglePanel(panel: HTMLElement, button: HTMLButtonElement): void {
    if (!panel.hidden) { this.closePanel(panel, button); return; }
    this.closePanels();
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    (panel.querySelector<HTMLElement>('[aria-pressed="true"]') ?? panel.querySelector('button'))?.focus({ preventScroll: true });
  }

  private closePanel(panel: HTMLElement, button: HTMLButtonElement): void {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  }

  /** @returns 是否真的收起了什麼（Esc 先收面板，再離開）。 */
  closePanels(): boolean {
    let closed = false;
    for (const [panel, button] of this.panels) {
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
    parts.drop = this.button(copy, 'r3-drop', '', '丟掉', () => this.actions.dropTape());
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
    parts.tape = this.button(row, 'r3-btn r3-round r3-tape', ICONS.tape, '錄音帶', () => this.actions.music('shelf'));
    const ambience = make('label', 'r3-ambience', '<span>環境音</span>');
    parts.ambience = make('input', 'r3-volume');
    Object.assign(parts.ambience, { type: 'range', min: '0', max: '100' });
    parts.ambience.addEventListener('input', () => { this.showAmbience(Number(parts.ambience.value) / 100); this.actions.ambienceVolume(Number(parts.ambience.value) / 100); });
    ambience.append(parts.ambience);
    this.music.append(copy, row, ambience);
  }

  /** 雨聲、車聲、販賣機的壓縮機：0 是關掉。 */
  showAmbience(value: number): void {
    const level = Math.round(value * 100), { ambience } = this.musicParts;
    ambience.value = String(level);
    ambience.style.setProperty('--level', `${level}%`);
  }

  // ===== 每日小挑戰 =====

  private buildDaily(): void {
    this.daily.setAttribute('aria-label', '今天的小挑戰');
    this.dailyButton = this.button(this.root, 'r3-btn r3-daily-chip', '', '', () => { if (this.daily.hidden) this.openDaily(); else this.closePanel(this.daily, this.dailyButton); });
    this.dailyButton.setAttribute('aria-expanded', 'false');
  }

  /** 左上角的按鈕和面板照著寫；null 代表架上沒有遊戲，不出題。 */
  setDaily(view: DailyView | null): void {
    const { daily, dailyButton: chip } = this;
    chip.hidden = !view;
    if (!view) { this.closePanel(daily, chip); return; }
    const text = `今天的小挑戰：${view.goal}，${view.done ? '完成了' : view.note}`, inside = daily.contains(document.activeElement);
    chip.classList.toggle('is-done', view.done);
    chip.style.setProperty('--done', `${Math.round(view.ratio * 100)}%`);
    chip.innerHTML = `${view.done ? ICONS.done : ICONS.daily}<span>今日挑戰</span>`;
    chip.title = text;
    chip.setAttribute('aria-label', text);
    daily.innerHTML = dailyHtml(view);
    const row = make('div', 'r3-daily-row');
    if (view.go) this.button(row, 'r3-btn r3-primary', '', view.go, () => this.actions.dailyGo());
    if (view.swap) this.button(row, 'r3-btn', '', '換一題', () => this.actions.dailySwap());
    if (row.childElementCount) daily.append(row);
    if (inside) daily.querySelector('button')?.focus({ preventScroll: true });
  }

  openDaily(): void {
    if (this.dailyButton.hidden || !this.daily.hidden) return;
    this.togglePanel(this.daily, this.dailyButton);
    this.actions.dailyOpened();
  }

  // ===== 天氣、節日與卡帶排列 =====

  private buildAtmosphere(): void {
    this.weatherRow.setAttribute('role', 'group');
    this.weatherRow.setAttribute('aria-label', '天氣');
    this.weatherRow.append(make('span', '', '天氣'));
    WEATHERS.forEach((label, index) => this.button(this.weatherRow, 'r3-chip', '', label, () => this.actions.pickWeather(index)));
    this.festiveButton = this.button(this.weatherRow, 'r3-chip is-festive', '', '節日布置', () => this.actions.toggleFestive());
    this.moods.append(this.moodRow, this.weatherRow);
    this.sorts.setAttribute('role', 'group');
    this.sorts.setAttribute('aria-label', '卡帶排列');
  }

  /** @param weather 選了第幾種天氣 @param festive 有沒有掛上節日布置；null 代表現在不是節日 */
  setAtmosphere(weather: number, festive: boolean | null): void {
    [...this.weatherRow.querySelectorAll('.r3-chip:not(.is-festive)')].forEach((node, i) => { node.classList.toggle('is-on', i === weather); node.setAttribute('aria-pressed', String(i === weather)); });
    this.festiveButton.hidden = festive === null;
    this.festiveButton.classList.toggle('is-on', festive === true);
    this.festiveButton.setAttribute('aria-pressed', String(festive === true));
  }

  setSorts(labels: readonly string[]): void {
    this.sorts.replaceChildren();
    labels.forEach((label, index) => this.button(this.sorts, 'r3-chip', '', label, () => { this.closePanel(this.sorts, this.sortButton); this.actions.pickSort(index); }));
  }

  setSort(index: number, label: string): void {
    this.sortButton.querySelector('span')!.textContent = index ? label : '排列';
    this.sortButton.title = `卡帶排列：${label}`;
    this.sortButton.setAttribute('aria-label', `卡帶排列：${label}，點一下更換`);
    [...this.sorts.children].forEach((node, i) => { node.classList.toggle('is-on', i === index); node.setAttribute('aria-pressed', String(i === index)); });
  }

  setMusic(state: MusicState): void {
    const { title, detail, toggle, mute, volume, tape, drop } = this.musicParts;
    title.textContent = state.title;
    detail.textContent = state.detail;
    this.music.style.setProperty('--track', state.color);
    const swap = (node: HTMLElement, iconHtml: string, text: string) => { node.innerHTML = `${iconHtml}<span>${text}</span>`; node.setAttribute('aria-label', text); node.title = text; };
    swap(toggle, state.playing ? ICONS.playing : ICONS.paused, state.playing ? '暫停' : '播放');
    swap(mute, state.muted ? ICONS.silent : ICONS.sound, state.muted ? '取消靜音' : '靜音');
    mute.setAttribute('aria-pressed', String(state.muted));
    const shelf = state.onTape ? '換回 lo-fi' : state.tapes ? `聽遊戲錄音帶（${state.tapes} 卷）` : '遊戲錄音帶（還沒有）';
    tape.title = shelf;
    tape.setAttribute('aria-label', shelf);
    tape.classList.toggle('is-on', state.onTape);
    drop.hidden = !state.onTape;
    const level = Math.round((state.muted ? 0 : state.volume) * 100);
    volume.value = String(level);
    volume.style.setProperty('--level', `${level}%`);
    this.musicButton.classList.toggle('is-off', state.muted || !state.playing);
  }

  setMoods(items: MoodItem[]): void {
    this.moodRow.setAttribute('role', 'group');
    this.moodRow.setAttribute('aria-label', '房間燈光');
    this.moodRow.replaceChildren(...items.map((item, index) => {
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
    if (!OFFERS.includes(place)) this.hideOffer();
  }

  /**
   * 選好飲料或拿在手上時的說明與選項。
   * @param kind aside：寬螢幕上靠左放，不擋住正在看的東西；hand：手上拿著東西或要回答問題，手把先選在這裡面
   */
  showOffer(title: string, detail: string, choices: Choice[], kind: 'aside' | 'hand' | '' = ''): void {
    const hand = kind === 'hand';
    // 內容換了但還是同一組按鈕時（一台一台轉電視），手把的選取框留在原本那一顆。
    const kept = hand === this.offer.classList.contains('is-hand') ? [...this.offer.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement) : -1;
    this.offer.hidden = false;
    this.offer.classList.toggle('is-aside', kind === 'aside');
    this.offer.classList.toggle('is-hand', hand);
    this.hideHint();
    this.offer.replaceChildren(make('div', 'r3-offer-copy', `<b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small>`));
    const row = make('div', 'r3-offer-row'), tools = make('div', 'r3-offer-tools');
    for (const choice of choices) this.button(choice.icon ? tools : row, `r3-btn${choice.primary ? ' r3-primary' : ''}`, choice.icon ? ICONS[choice.icon] : '', choice.text, choice.run).disabled = Boolean(choice.disabled);
    this.offer.classList.toggle('has-tools', tools.childElementCount > 0);
    this.offer.append(row, ...(tools.childElementCount ? [tools] : []));
    const buttons = [...this.offer.querySelectorAll('button')], open = buttons.filter((node) => !node.disabled);
    const first = hand && (kept >= 0 || this.usingPad) ? open.find((node) => node.classList.contains('r3-primary')) ?? open[0] : null;
    (buttons[kept] ?? first)?.focus({ preventScroll: true });
    this.announce(`${title}，${detail}`);
  }

  hideOffer(): void { this.offer.hidden = true; }

  /** 下方的選項從畫面的哪裡開始（像素）。 */
  get offerTop(): number { return this.offer.getBoundingClientRect().top - this.root.getBoundingClientRect().top; }

  /** 玩完遊戲帶回來的東西：剛拍好的照片、得到的遊戲幣。過一會兒自己收起來，點了就去收藏角。 */
  showSouvenir(picture: Blob | null, title: string, detail: string, open: () => void): void {
    this.hideSouvenir();
    const image = picture ? URL.createObjectURL(picture) : '';
    this.souvenir.innerHTML = `${image ? `<i><img src="${image}" alt=""></i>` : ''}<span><b>${escapeHtml(title)}</b><small>${escapeHtml(detail)}</small></span>`;
    this.souvenir.setAttribute('aria-label', `${title}，${detail}，到收藏角看看`);
    this.souvenir.onclick = () => { this.release(this.souvenir); this.hideSouvenir(); open(); };
    this.souvenir.hidden = false;
    this.announce(`${title}，${detail}`);
    this.souvenirTimer = window.setTimeout(() => this.hideSouvenir(), 9000);
  }

  private hideSouvenir(): void {
    window.clearTimeout(this.souvenirTimer);
    this.souvenir.hidden = true;
    const image = this.souvenir.querySelector('img');
    if (image) URL.revokeObjectURL(image.src);
    this.souvenir.replaceChildren();
  }

  private buildPlay(): void {
    this.button(this.play, 'r3-btn r3-desktop-only', ICONS.handheld, '掌機模式', () => this.actions.handheld(), 'F8');
    this.button(this.play, 'r3-btn', ICONS.view, '換視角', () => this.actions.cycleView(), 'F10');
    this.musicParts.record = this.button(this.play, 'r3-btn r3-record', ICONS.tape, '錄音', () => this.actions.record(), 'F6');
    this.button(this.play, 'r3-btn r3-desktop-only', ICONS.menu, '選單', () => this.actions.menu(), 'M');
    this.button(this.play, 'r3-btn', ICONS.back, '退出卡帶', () => this.actions.leaveGame(), 'Esc');
    // 滑過或點一下畫面就叫出控制列，三秒後自動收起，不擋遊戲。
    this.root.addEventListener('pointermove', () => this.wakePlay());
    this.root.addEventListener('pointerdown', () => this.wakePlay());
  }

  setRecording(on: boolean): void {
    const { record } = this.musicParts, text = on ? '停止錄音' : '錄音';
    record.classList.toggle('is-on', on);
    record.querySelector('span')!.textContent = text;
    record.title = `${text}（F6）`;
    record.setAttribute('aria-label', text);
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
    [...this.moodRow.children].forEach((node, i) => { node.classList.toggle('is-on', i === index); node.setAttribute('aria-pressed', String(i === index)); });
  }

  /** 架上標題與返回鈕；傳 null 代表回到房間全景。 */
  /** @param link 標題旁邊的小按鈕 */
  setTitle(title: string | null, detail = '', link?: { text: string; run: () => void }): void {
    this.title.hidden = !title;
    this.title.replaceChildren();
    if (!title) return;
    this.button(this.title, 'r3-btn r3-back', ICONS.back, '回房間', () => this.actions.back());
    this.title.append(make('strong', '', escapeHtml(title)), make('span', '', escapeHtml(detail)));
    if (link) this.button(this.title, 'r3-btn r3-link', '', link.text, link.run);
  }

  /** 讀取卡帶時可以反悔；換到別的模式就自己收起來。 */
  offerCancel(on: boolean): void { this.cancel.hidden = !on; }

  setMode(mode: 'room' | 'shelf' | 'spot' | 'card' | 'busy' | 'play'): void {
    this.root.dataset.mode = mode;
    this.offerCancel(false);
    this.play.hidden = mode !== 'play';
    this.dock.hidden = mode !== 'room' && mode !== 'shelf';
    this.places.hidden = mode !== 'room' && mode !== 'spot';
    this.deck.hidden = this.places.hidden;
    this.tools.hidden = mode === 'busy' || mode === 'play' || mode === 'card';
    this.closePanels();
    if (mode !== 'spot') this.setPlace(null);
    if (mode === 'card' || mode === 'busy' || mode === 'play') this.hideSouvenir();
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
      ${card.demo ? '<figure class="is-live" role="img" aria-label="這款遊戲的示範畫面"></figure>' : card.cover ? Hud.coverHtml(card.cover) : ''}
      <div class="r3-card-copy">
        <p class="r3-card-system">${escapeHtml(card.system)}${card.note ? `<span>${escapeHtml(card.note)}</span>` : ''}</p>
        <h2>${escapeHtml(card.title)}</h2>
        <dl><div><dt>年份</dt><dd>${escapeHtml(card.year)}</dd></div><div><dt>類型</dt><dd>${escapeHtml(card.genre)}</dd></div><div><dt>人數</dt><dd>${escapeHtml(card.players)}</dd></div></dl>
        <p class="r3-card-text">${escapeHtml(card.description)}</p>
      </div>
      <div class="r3-card-actions"></div>`;
    if (card.demo) this.card.querySelector('.is-live')!.append(card.demo);
    const row = this.card.querySelector<HTMLElement>('.r3-card-actions')!;
    const primary = this.button(row, 'r3-btn r3-primary', '', '插進主機', () => this.actions.insert());
    this.button(row, 'r3-btn', ICONS.handheld, '用掌機模式玩', () => this.actions.insertHandheld());
    this.button(row, 'r3-btn r3-box', ICONS.box, '看盒子', () => this.actions.openBox());
    if (card.note) this.button(row, 'r3-btn r3-again', ICONS.gacha, '再轉一顆', () => this.actions.again());
    this.favoriteButton = this.button(row, 'r3-btn r3-plain', '', '', () => this.setFavorite(this.actions.toggleFavorite()));
    this.setFavorite(card.favorite);
    this.button(row, 'r3-btn r3-plain', '', '吹一下', () => this.actions.blow());
    this.button(row, 'r3-btn r3-plain', '', '放回架上', () => this.actions.putBack());
    primary.focus({ preventScroll: true });
    this.announce(`${card.title}，${card.system}`);
  }

  /** 看盒子的時候資訊卡先收起來，看完再回來；焦點回到剛剛按的那一顆。 */
  tuckCard(away: boolean): void {
    this.card.hidden = away;
    if (!away) this.card.querySelector<HTMLElement>('.r3-box')?.focus({ preventScroll: true });
  }

  /**
   * 載入畫面還蓋著時，先把資訊卡上那種圓角裁切的封面畫一次：瀏覽器第一次畫要準備約 0.1 秒，不要留到拿起卡帶的那一刻。
   * @returns shown 是已經畫過了（圖片下載不到，或分頁在背景沒有在畫，最多等一秒半）；全部準備好再呼叫 remove 收走
   */
  static rehearse(cover: CardCover): { shown: Promise<unknown>; remove(): void } {
    const card = document.createElement('div'), frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); });
    card.className = 'r3-card r3-rehearsal';
    card.setAttribute('aria-hidden', 'true');
    card.innerHTML = `${Hud.coverHtml(cover)}<figure class="is-live"><canvas width="8" height="6"></canvas></figure>`;
    document.body.append(card);
    const drawn = card.querySelector('img')!.decode().then(frame).then(frame).then(frame).catch(() => undefined);
    return { shown: Promise.race([drawn, new Promise((resolve) => { setTimeout(resolve, 1500); })]), remove: () => card.remove() };
  }

  private static coverHtml({ url, aspect, crop: [x, y, w, h] }: CardCover): string {
    const size = `width:${100 / w}%;height:${100 / h}%;left:${-x / w * 100}%;top:${-y / h * 100}%`;
    return `<figure class="${aspect > 1 ? 'is-wide' : ''}" style="aspect-ratio:${aspect.toFixed(3)}"><img src="${escapeHtml(url)}" alt="" style="${size}"></figure>`;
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
    const half = this.tag.offsetWidth / 2 + 8, tall = this.tag.offsetHeight, at = Math.min(Math.max(x, half), this.root.clientWidth - half), { left, top } = this.root.getBoundingClientRect();
    const under = (node: HTMLElement) => { const r = node.getBoundingClientRect(); return !node.hidden && at + half > r.left - left && at - half < r.right - left ? r.bottom - top + 6 : 0; };
    // 不蓋到上方的按鈕與標題；剛好在紀念卡片後面時先不顯示。
    const down = Math.max(y, 48, under(this.tools) + tall, under(this.title) + tall, under(this.dailyButton) + tall);
    this.tag.style.visibility = down - tall < under(this.souvenir) ? 'hidden' : '';
    this.tag.style.transform = `translate(${Math.round(at)}px, ${Math.round(down)}px) translate(-50%, -100%)`;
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

  /** 站在某個地方時，上方按鈕和下方地點列各佔掉幾個像素。 */
  edges(): { top: number; bottom: number } {
    const box = this.root.getBoundingClientRect(), tools = this.tools.getBoundingClientRect(), deck = this.deck.getBoundingClientRect();
    return { top: tools.height ? tools.bottom - box.top : 0, bottom: deck.height ? box.bottom - deck.top : 0 };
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
