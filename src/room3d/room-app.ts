/**
 * 3D 收藏室：逛房間 → 從架上拿卡帶 → 插進主機 → 在電視上玩，隨時可切換成掌機模式。
 *
 * 遊戲載入、存檔、按鍵與返回大廳全部沿用原本的流程；
 * 這裡只觀察結果（body 的 game-active），再把模擬器畫布貼到 3D 電視上。
 */
import * as THREE from 'three';
import { inputBindings, lobbyPrefs } from '../app/preferences';
import { getFirstGamepad } from '../input/gamepad';
import { runtime } from '../app/runtime';
import { opensOwnAudio, prepareAudio } from '../audio/early-audio';
import { isNativeCoreActive } from '../backends/active';
import type { RomInfo, SystemKey } from '../app/types';
import { MACHINES, detectRomSystem, getRomCoverUrl, getRomDisplayName } from '../catalog/machines';
import { getRomMagazineMeta } from '../data/rom-metadata';
import { playLog } from '../features/play-time';
import { rankSearchResults, sortFavoritesFirst } from '../features/lobby-prefs';
import { setLobbyCrtPreviewPacer } from '../lobby/crt-preview';
import { romCatalog } from '../lobby/lobby-view';
import { cancelGameDownload, confirmReturnToMachineMenu, loadRomFromServer } from '../session/game-loader';
import { padLook } from '../online/pad-keys';
import { isRecording, toggleRecording, watchRecorder } from '../tapes/recorder';
import { tapes } from '../tapes/tape-store';
import { desktopStage } from '../ui/desktop-controls';
import { showAppConfirm, showToast } from '../ui/dialogs';
import { canCancelLoad } from '../ui/loading-overlay';
import { isEditableTarget } from '../ui/mobile-tools';
import { Ambience } from './ambience';
import { ArcadeClips } from './arcade-clips';
import { ATMOSPHERE_KEY, type Atmosphere, parseAtmosphere, type Season, seasonAt, WEATHER_CHOICES, weatherAt, withWeather } from './atmosphere';
import { BLOW, blowPose } from './cart-blow';
import { RoomCat } from './cat';
import { CameraRig, fitDistance, type Pose, pose } from './camera-rig';
import { playedText } from './coins';
import { Corner } from './corner';
import type { BoxCover } from './box-art';
import { GameBox } from './game-box';
import { joinPlayed } from './manual';
import { PRIZE } from './daily';
import { DailyBoard, dailyGame } from './daily-board';
import { largeCover, loadCoverList } from './covers';
import { DemoPlayer } from './demo-player';
import { Dust } from './dust';
import type { DrinkSpot } from './drinks';
import { CART_MODEL, CartridgeWall, cartScale, type HeroCart, LABEL_ACCENT, shortTitle } from './cartridges';
import { type EmulatorScreen, emulatorNeedsTap, findEmulatorScreen, FrameClock, FrameSource } from './emulator-screen';
import { GachaMachine } from './gacha';
import { collected, drawGame, GACHA_KEY, noteDraw, parseLog } from './gacha-draw';
import { Hud, type Place } from './hud';
import { type Mood, moodAt, MOODS, type SwitchKey, TIME_MOOD, withSwitches } from './lighting';
import { LofiPlayer } from './lofi';
import { loadTape, tapeLabels } from './tape-deck';
import type { MonitorAction } from './monitor';
import { loadRoomModels, type RoomModels } from './models';
import { Pipeline } from './pipeline';
import { PlayDiary, type Session } from './play-diary';
import { CONTROLS } from '../ui/free-spot';
import { chooseQuality, gentler, QUALITY, type QualityProfile, type QualityTier, ResolutionGovernor } from './quality';
import { type Pickable, LAMP_LIGHT, RoomScene, TV_LIGHT } from './room-scene';
import type { CrtScreen } from './screen';
import { sfx } from './sfx';
import { STATIONS, type StationId, Stations } from './stations';
import type { Weather } from './skyline';
import { loadSurfaces, type Surfaces } from './surfaces';
import { recentGames, RecentCarts, type RecentGame, sinceText } from './recent-carts';
import { type PadButton, RoomPad, thump } from './room-pad';
import { layoutShelf, neighbour, SHELF, type ShelfSlot, type ShelfZone, slotAt } from './shelf-layout';
import { DRESSINGS } from './seasons';
import { firstOf, rearrange, shelfOrder, SORT_KEY, SORTS } from './shelf-sort';
import { RoomToys } from './toys';
import { RoomTv } from './tv';
import { WallClock } from './wall-clock';
import './room3d.css';

type State = 'room' | 'shelf' | 'spot' | 'card' | 'insert' | 'loading' | 'play' | 'eject';
interface Pick { system: SystemKey; index: number; rom: RomInfo }
/** 玩這一場帶回來的東西；prize 是完成每日小挑戰送的遊戲幣。 */
interface Earned { coins: number; prize: number; seconds: number; picture: Blob | null }
const NOTHING: Readonly<Earned> = { coins: 0, prize: 0, seconds: 0, picture: null };
interface Options {
  onProgress(ratio: number, text: string): void;
  /** 回到原本的雜誌大廳；broken 代表 3D 畫面已失效，下次要重新建立。 */
  onExit(broken?: boolean): void;
  /** 遊戲開始顯示在電視上。 */
  onPlay(): void;
  /** 顯示卡一再重置：畫質降一級，少用一點資源。 */
  gentle?: boolean;
}

const MOOD_KEY = 'h5emu.room3d-mood.v1';
const VIEW_KEY = 'h5emu.room3d-view.v1';
/** 玩過哪些遊戲；大廳的「最近玩過」只留三十筆，排「沒玩過」時不夠用。 */
const PLAYED_KEY = 'h5emu.room3d-played.v1';
const SYSTEM_TITLES = new Map<SystemKey, string>([...MACHINES.map((m) => [m.key, m.title] as const), ['sms', 'Master System']]);
const SHELF_FOV = 36;
/** 站在架子前面時一公尺要佔幾個像素，標題才讀得清楚。 */
const SHELF_SCALE = { desktop: 535, landscape: 415, portrait: 400 };
/** 房間裡可以走過去的地方。 */
const PLACES: Record<Place, { title: string; detail: string; hint: string }> = {
  sofa: { title: '沙發', detail: '坐著看電視', hint: '點茶几上的卡帶直接繼續玩，飲料可以拿起來喝' },
  desk: { title: '電腦桌', detail: '聽 lo-fi 或遊戲錄音帶', hint: '點螢幕上的按鍵換歌，右上角換成遊戲錄音帶' },
  vending: { title: '販賣機', detail: '挑一瓶', hint: '點一瓶想喝的' },
  gacha: { title: '扭蛋機', detail: '抽一款遊戲，或收集玩具', hint: '點一下扭蛋機，轉到什麼就玩什麼' },
  corner: { title: '收藏角', detail: '回憶牆和展示櫃', hint: '點照片回到那款遊戲，點玩具拿起來看' },
  cat: { title: '貓', detail: '睡著了，小聲一點', hint: '點一下摸摸牠' },
  tv: { title: '電視', detail: '', hint: '點電視轉台，喜歡就按「玩這款」' },
  arcade: { title: '街機區', detail: '三台都在示範', hint: '點一台，直接玩它正在播的那款' },
};
/** 滑鼠指到時的說明。 */
const TAGS: Record<string, [string, string]> = {
  monitor: ['電腦', '聽 lo-fi 或遊戲錄音帶'], pc: ['電腦主機', '點一下換燈光顏色'], chair: ['電腦椅', '點一下轉一圈'], vending: ['飲料販賣機', '點一下買飲料'], gacha: ['卡帶扭蛋機', '轉一顆，隨機挑一款'], cat: ['貓', '走近看看牠'], sofa: ['沙發', '坐下來看電視'],
  neonA: ['霓虹燈', '點一下開關'], neonB: ['霓虹燈', '點一下開關'], neonC: ['霓虹燈', '點一下開關'], lounge: ['吊燈', '點一下開關'],
  cabinet: ['展示櫃', '收藏玩具放在這裡'], board: ['回憶牆', '玩過的遊戲會貼在這裡'],
};
const DESK_TINTS = ['#ff3fd0', '#35d0ff', '#66ff8a', '#ffb347', '#a06bff'];

interface Rect { x: number; y: number; w: number; h: number }

const readStored = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const ease = (t: number) => t * t * (3 - 2 * t);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

const onlySwitchKey = (event: KeyboardEvent): boolean => event.key === 'F8';

/**
 * SFC、MD 的核心在 iframe 裡，焦點在裡面時主畫面收不到按鍵；把 3D 模式的快捷鍵轉出來。
 * 寫在類別外面，iframe 才不會一直抓著已經收掉的房間。
 */
function relayHotkeys(view: Window, relay: { wants(event: KeyboardEvent): boolean }): void {
  view.addEventListener('keydown', (event) => {
    if (!document.body.classList.contains('game-active') || event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !relay.wants(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // 選單與離開遊戲沿用主畫面原本的處理；焦點要先回到主畫面，選單才能用鍵盤操作。
    if (event.code === 'KeyM' || event.key === 'Escape') window.focus();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, code: event.code, bubbles: true, cancelable: true }));
  }, true);
}

export { QuickToggle } from './quick-toggle';

export class RoomApp {
  readonly root = document.createElement('div');
  private readonly view = document.createElement('canvas');
  private readonly renderer: THREE.WebGLRenderer;
  private readonly quality: QualityProfile;
  private readonly room: RoomScene;
  private readonly pipeline: Pipeline;
  private readonly wall: CartridgeWall;
  private readonly zones: ShelfZone[];
  private readonly roms = new Map<SystemKey, RomInfo[]>();
  private readonly hud: Hud;
  private readonly rig = new CameraRig();
  private readonly music = new LofiPlayer(loadTape);
  private readonly ambience = new Ambience();
  private readonly atmosphere: Atmosphere = parseAtmosphere(this.read(ATMOSPHERE_KEY));
  /** 現在是哪個節日；不是節日就沒有布置可以掛。 */
  private readonly season: Season | null = seasonAt(new Date());
  /** 正在下的是哪一種天氣（「自動」已經換算過）。 */
  private weather: Weather = 'clear';
  private readonly dust = new Dust();
  private readonly toys: RoomToys;
  private readonly recent: RecentCarts;
  private readonly gacha: GachaMachine | null;
  private readonly wallClock: WallClock;
  private readonly tv: RoomTv;
  /** 資訊卡上的示範畫面。 */
  private readonly sample = new DemoPlayer();
  /** 直立手機的站位。 */
  private readonly stations = new Stations();
  private readonly cat: RoomCat | null;
  private readonly corner: Corner;
  /** 手上這款遊戲的盒子和說明書。 */
  private readonly box: GameBox;
  private readonly daily: DailyBoard;
  private readonly arcades: ArcadeClips;
  /** 方向鍵選到第幾台街機（由左到右）。 */
  private machine = -1;
  /** 每台主機的格子原本由左到右、由上到下的順序。 */
  private readonly places = new Map<SystemKey, ShelfSlot[]>();
  private sortIndex = 0;
  /** 玩遊戲時記下時間和畫面。 */
  private readonly diary = new PlayDiary((session) => { void this.settleSession(session); }, (file, seconds) => { if (this.daily.watch(file, seconds)) showToast(`今日挑戰完成，回房間領 ${PRIZE} 枚遊戲幣`, true); });
  /** 這一場已經結算過的部分（中途切走過畫面）。 */
  private earned: Earned = { ...NOTHING };
  /** 貓的反應要顯示到什麼時候，期間滑鼠移動不會蓋掉。 */
  private petUntil = 0;
  private petText = '';
  /** 最後一次有人操作的時間；手機放著不動一陣子後，貓也休息，不耗電。 */
  private lastInput = 0;
  /** 畫面上只有貓在呼吸這種小動作，用較低的更新率就夠。 */
  private idling = false;
  /** 轉到過哪些遊戲。 */
  private readonly gachaLog = parseLog(this.read(GACHA_KEY));
  /** 手上這片是從扭蛋裡出來的。 */
  private drawn = false;
  private readonly pad = new RoomPad({ press: (button) => this.onPad(button), look: (x, y) => this.lookAround(x, y), leave: () => { void confirmReturnToMachineMenu(); } });
  /** 坐在沙發上時，方向鍵選到茶几上的第幾樣東西。 */
  private tablePick = -1;
  /** 換燈光時蓋在上面淡出的前一張畫面。 */
  private readonly veil = document.createElement('canvas');
  private readonly clock = new FrameClock((now) => this.tick(now));
  private readonly governor = new ResolutionGovernor();
  private readonly raycaster = new THREE.Raycaster();
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly cleanup: Array<() => void> = [];

  private state: State = 'room';
  private loadingSince = 0;
  private zone: ShelfZone | null = null;
  private pan = { x: 0, y: 0, distance: 3 };
  /** 手指放開後，架子順著原本的方向再滑一段（公尺／秒）。 */
  private glide = { x: 0, y: 0, at: 0 };
  /** 0 是房間的光，1 是站到架子前面把卡帶打亮。 */
  private browse = 0;
  /** 手上拿著東西時背景失焦的程度。 */
  private blur = 0;
  /** 換燈光要先等窗景下載；期間又換了別的就不理前一個。 */
  private moodTurn = 0;
  private focus = -1;
  private place: Place | null = null;
  private drink: DrinkSpot | null = null;
  private switches: Partial<Record<SwitchKey, boolean>> = {};
  private deskTint = 0;
  private afterDraw: (() => void) | null = null;
  private pick: Pick | null = null;
  private understudy: HeroCart | null = null;
  private hero: HeroCart | null = null;
  private heroFloats = false;
  private heroSpin = 0;
  /** 輕輕擺動的起點，從正面開始擺。 */
  private heroPhase = 0;
  private console = '';
  private source: FrameSource | null = null;
  private relayed: Window | null = null;
  /** 哪些按鍵要從遊戲的 iframe 轉出來；房間收掉以後只剩切換 3D 的那一顆。 */
  private readonly relay = { wants: (event: KeyboardEvent): boolean => onlySwitchKey(event) || (!this.handheld && !this.classicSelected && (event.key === 'F10' || event.key === 'F6' || event.code === 'KeyM' || event.key === 'Escape')) };
  /** 顯示卡把 3D 畫面收回去了，這間房間不能再用。 */
  private lost = false;
  private exitPath = { above: new THREE.Vector3(), approach: new THREE.Vector3(), seat: new THREE.Vector3() };
  private active: CrtScreen;
  private handheld = false;
  private wantHandheld = false;
  /** 手機遊戲中 3D 畫面要放在視窗的哪個範圍；null 代表整個畫面。 */
  private stage: Rect | null = null;
  private docked = false;
  /** 正在從整個房間收進遊戲版面。 */
  private settling = false;
  /** 每次切換 3D／掌機加一，讓進行到一半的轉場知道自己已經過期。 */
  private morph = 0;
  /** 0 是電視的畫面比例，1 是原本畫面的比例。 */
  private blend = 0;
  private frame = { w: 1, h: 1 };
  private viewIndex = 1;
  /** 燈光選單裡的第幾項；最後一項是跟著時間。 */
  private moodIndex = 0;
  private moodShown = '';
  private nextMoodCheck = 0;
  private tweens: Array<{ elapsed: number; seconds: number; step(t: number): void; done(): void }> = [];
  private flow = 0;
  private lastTick = 0;
  private lastDraw = 0;
  private stillFor = 0;
  private dirty = true;
  private nextScreenPoll = 0;
  private nextToneSample = 0;
  private readonly tone = new THREE.Color('#5d78c9');
  private readonly toneTarget = new THREE.Color('#5d78c9');
  private readonly steady = new THREE.Color();
  private readonly tint = new THREE.Color();
  private resized = false;
  private staleShadows = false;
  private readonly monitorAt = new THREE.Vector3();
  private readonly toneProbe: CanvasRenderingContext2D;
  private pointers = new Map<number, { x: number; y: number; startX: number; startY: number; at: number }>();
  private dragged = false;
  private pinch = 0;
  private stats = { frames: 0, frozen: 0, since: performance.now(), fps: 0 };

  /** 當季的節日布置；不是節日、收起來了或沒下載到，都是 null。 */
  private static dressing(wanted: boolean): Promise<RoomModels | null> {
    const season = wanted && seasonAt(new Date());
    return season ? loadRoomModels(undefined, `season-${season}`).catch(() => null) : Promise.resolve(null);
  }

  static async create(options: Options): Promise<RoomApp> {
    options.onProgress(0.05, '開燈中');
    void loadCoverList();
    // 節日布置跟著房間一起下載，走進來就已經掛好；沒下載到也不影響房間。
    const festive = RoomApp.dressing(parseAtmosphere(readStored(ATMOSPHERE_KEY)).festive);
    const [models, surfaces] = await Promise.all([loadRoomModels((ratio) => options.onProgress(0.05 + ratio * 0.45, '搬進主機與傢俱')), loadSurfaces()]);
    for (let waited = 0; romCatalog.length === 0 && waited < 15000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    if (romCatalog.length === 0) throw new Error('遊戲清單尚未就緒');
    options.onProgress(0.6, '把卡帶排上架');
    await new Promise((r) => setTimeout(r));
    const app = new RoomApp(models, surfaces, options);
    try {
      if (app.dress(await festive)) app.decorate();
      options.onProgress(0.85, '接上電視');
      await app.warmUp();
      if (app.lost) throw new Error('準備到一半，顯示卡把畫面收回去了');
    } catch (error) {
      // 蓋到一半的房間也要收乾淨，不然它會繼續接鍵盤。
      app.dispose();
      throw error;
    }
    options.onProgress(1, '歡迎回來');
    return app;
  }

  private constructor(models: RoomModels, surfaces: Surfaces, private readonly options: Options) {
    this.root.className = 'room3d';
    this.view.className = 'r3-view';
    this.view.tabIndex = 0;
    this.view.setAttribute('role', 'application');
    this.view.setAttribute('aria-label', '3D 電玩收藏室。方向鍵選卡帶，Enter 拿起，Esc 返回，斜線鍵搜尋。');

    this.renderer = new THREE.WebGLRenderer({ canvas: this.view, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
    const gl = this.renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const device = navigator as Navigator & { deviceMemory?: number };
    const forced = new URLSearchParams(location.search).get('quality') as QualityTier | null;
    const tier = forced && QUALITY[forced] ? forced : chooseQuality({
      touch: this.touch, deviceMemory: device.deviceMemory, cores: device.hardwareConcurrency,
      renderer: String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
    });
    this.quality = QUALITY[options.gentle ? gentler(tier) : tier];
    // 正式版不逐一詢問著色器的編譯結果，才不會卡住主執行緒。
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.room = new RoomScene(this.renderer, models, surfaces, this.quality);
    this.active = this.room.tv;
    this.pipeline = new Pipeline(this.renderer, this.quality, this.room.overlays);
    this.pipeline.spotlight = (focus, subject) => this.room.lighting.studio(focus, subject, this.rig.camera);
    if (this.room.reflection) this.pipeline.beforeScene = (scene, camera) => this.room.reflection!.render(scene, camera);

    const favorites = lobbyPrefs.favorites();
    const order: SystemKey[] = [...MACHINES.map((machine) => machine.key), 'sms'];
    for (const system of order) this.roms.set(system, sortFavoritesFirst(romCatalog.filter((rom) => detectRomSystem(rom) === system), favorites));
    const present = order.filter((system) => this.roms.get(system)!.length > 0);
    this.zones = layoutShelf(present.map((system) => ({ system, count: this.roms.get(system)!.length })));
    this.wall = new CartridgeWall(this.zones, this.roms, models.carts, this.quality, this.room.lighting, this.renderer);
    this.room.scene.add(this.wall.group);

    this.hud = new Hud({
      openSystem: (system) => this.openShelf(system),
      back: () => this.openRoom(),
      pickMood: (index) => { void this.changeMood(index); },
      station: (index) => this.goStation(index),
      openPlace: (place) => this.openPlace(place),
      resume: () => { void this.resume(0); },
      music: (action) => this.playMusic({ kind: action }),
      dropTape: () => { void this.dropTape(); },
      record: toggleRecording,
      musicVolume: (value) => this.music.setVolume(value),
      ambienceVolume: (value) => { this.ambience.volume = this.atmosphere.ambience = value; this.keepAtmosphere(); },
      pickWeather: (index) => this.pickWeather(index),
      toggleFestive: () => { void this.toggleFestive(); },
      pickSort: (index) => this.pickSort(index),
      dailyGo: () => this.daily.go(),
      dailySwap: () => this.daily.swap(),
      dailyOpened: () => this.daily.opened(),
      openClassic: () => this.options.onExit(),
      openFile: () => document.getElementById('rom-file-input')?.click(),
      search: (query) => this.search(query),
      openRom: (file) => this.openRom(file),
      again: () => { void this.drawAgain(); },
      insert: () => { void this.insert(false); },
      insertHandheld: () => { void this.insert(true); },
      toggleFavorite: () => (this.pick ? lobbyPrefs.toggleFavorite(this.pick.rom.file) : false),
      blow: () => { void this.blow(); },
      putBack: () => { void this.putBack(); },
      openBox: () => { void this.openBox(); },
      handheld: () => this.toggleHandheld(),
      cycleView: () => this.cycleView(),
      menu: () => desktopStage?.toggleDrawer(),
      leaveGame: () => { void confirmReturnToMachineMenu(); },
      cancelLoad: cancelGameDownload,
    });
    this.hud.setMoods([...MOODS, TIME_MOOD]);
    this.hud.setStations(STATIONS.map((station) => station.label));
    this.hud.setConsoles(present.map((system) => ({ system, label: SYSTEM_TITLES.get(system) ?? system, count: this.roms.get(system)!.length })));
    this.veil.className = 'r3-veil';
    this.root.append(this.view, this.veil, this.hud.root);
    document.body.appendChild(this.root);
    this.room.scene.add(this.dust.points);
    this.toys = new RoomToys({ room: this.room, camera: this.rig.camera, tween: (seconds, step) => this.tween(seconds, step), moved: () => this.shadows() });
    this.gacha = GachaMachine.create({ room: this.room, camera: this.rig.camera, tween: (seconds, step) => this.tween(seconds, step), moved: () => this.shadows() }, models.figures);
    this.wallClock = new WallClock(this.room);
    this.tv = new RoomTv(this.room.tv);
    this.cat = RoomCat.create({ scene: this.room.scene, lighting: this.room.lighting, camera: this.rig.camera, tween: (seconds, step) => this.tween(seconds, step), moved: () => this.shadows() }, models.figures);
    if (this.cat) this.room.pickables.push({ system: null, id: 'cat', box: this.cat.box });
    this.recent = new RecentCarts(this.room.scene, this.wall, () => this.shadows());
    this.corner = new Corner({
      room: this.room, camera: this.rig.camera, hud: this.hud, small: this.quality.tier !== 'high',
      tween: (seconds, step) => this.tween(seconds, step), moved: () => this.shadows(), held: () => this.showKeys(), pose: () => this.spotPose(), prepare: (what) => this.prepare(what),
      find: (file) => romCatalog.find((rom) => rom.file === file),
      play: (file) => { const at = this.locate(file); if (at) void this.summon(at.system, at.index); },
      walk: () => { this.arrive('corner'); return this.rig.goTo(this.spotPose(), this.seconds(2.3)); },
      space: () => ({ w: this.frame.w, h: this.frame.h, ...this.hud.edges() }), look: () => { void this.rig.goTo(this.spotPose(), this.seconds(0.9)); }, visitGacha: () => this.openPlace('gacha'), again: () => { void this.turnToy(); },
      save: (key, value) => this.write(key, value), load: (key) => this.read(key),
    }, models.figures.pin);
    this.box = new GameBox({
      scene: this.room.scene, camera: this.rig.camera, hud: this.hud, small: this.quality.tier !== 'high', studio: () => this.room.studio(),
      tween: (seconds, step) => this.tween(seconds, step), pose: () => this.cardPose(), frame: () => this.frame, calm: () => this.reduced.matches,
      prepare: async (what) => { this.upload(what); await this.prepare(what); }, closed: () => { void this.closeBox(); }, changed: () => this.showKeys(),
    });
    this.daily = new DailyBoard({
      hud: this.hud, known: this.played, games: [...this.roms].flatMap(([system, roms]) => roms.map((rom) => dailyGame(system, rom))),
      ways: new Set([...(this.gacha ? ['gacha' as const] : []), 'tv' as const, ...(this.room.arcades.length ? ['arcade' as const] : [])]),
      show: (file) => this.openRom(file), visit: (place) => this.openPlace(place), award: (coins) => this.corner.award(coins),
      save: (key, value) => this.write(key, value), load: (key) => this.read(key),
    });
    this.arcades = new ArcadeClips(this.room.arcades, {
      find: (file) => romCatalog.find((rom) => rom.file === file),
      sign: (row, rom, accent) => { this.room.setMarquee(row, shortTitle(rom), accent); this.dirty = true; },
    });
    this.room.clearShelf((column, row) => this.zones.some(({ slots }) => slots.some((slot) => Math.floor((slot.x - SHELF.x0) / SHELF.bayPitch) === column && Math.round((slot.y - SHELF.y0) / SHELF.rowPitch) === row)));
    this.music.onChange = () => this.showMusic();
    this.showMusic();
    const shelve = () => this.music.setTapes(tapeLabels(tapes.list, (file) => romCatalog.find((rom) => rom.file === file)));
    this.cleanup.push(tapes.watch(shelve), watchRecorder((on) => this.hud.setRecording(on)));
    this.hud.setRecording(isRecording());
    // 已經打開過的話不會再通知，自己放一次。
    void tapes.open().then(shelve);
    this.ambience.volume = this.atmosphere.ambience;
    this.hud.showAmbience(this.atmosphere.ambience);
    this.showAtmosphere();

    const probe = document.createElement('canvas');
    probe.width = probe.height = 4;
    this.toneProbe = probe.getContext('2d', { willReadFrequently: true })!;
    this.viewIndex = Math.min(2, Math.max(0, Number(this.read(VIEW_KEY) ?? 1) || 0));
    const savedMood = [...MOODS, TIME_MOOD].findIndex((mood) => mood.key === this.read(MOOD_KEY));
    this.moodIndex = savedMood >= 0 ? savedMood : MOODS.findIndex((mood) => mood.key === 'neon');
    for (const zone of this.zones) this.places.set(zone.system, [...zone.slots]);
    this.sortIndex = Math.max(0, SORTS.findIndex((sort) => sort.key === this.read(SORT_KEY)));
    this.hud.setSorts(SORTS.map((sort) => sort.label));
    this.hud.setSort(this.sortIndex, SORTS[this.sortIndex].label);
    this.sortShelves(true);
    this.listen();
    this.resize();
  }

  // ===== 生命週期 =====

  private async warmUp(): Promise<void> {
    await this.tv.prepare((file) => romCatalog.find((rom) => rom.file === file));
    this.showAttract();
    this.room.tv.setPower(true, true);
    this.room.tv.setSignal(this.tv.ready, true);
    void this.rig.goTo(this.roomPose(), 0);
    this.rig.update(0.016);
    const { scene } = this.room, hero = this.rehearse(), cover = romCatalog.map(getRomCoverUrl).find(Boolean);
    const card = cover ? Hud.rehearse({ url: cover, aspect: 1.2, crop: [0.05, 0.1, 0.9, 0.8] }) : null;
    if (hero) scene.add(hero.group);
    // 要用到的材質一次交給顯示卡同時準備；等畫到了才準備，就得一個一個排隊。網路慢的話，封面進房間後再慢慢貼上。
    const names = Promise.race([this.wall.printLabels(), new Promise((resolve) => { setTimeout(resolve, 1200); })]);
    const ready = Promise.all([this.prepare(scene), this.room.skyline.load(this.mood.sky).catch(() => undefined), card?.shown, names]);
    this.room.preload();
    // 音色和電腦螢幕的畫面也先做好，看見房間的那一刻才不會頓。
    this.music.prepare();
    this.ambience.prepare();
    this.drawMonitor(performance.now());
    await ready;
    this.setMood(this.moodIndex, true);
    this.pipeline.renderLive(scene, this.rig.camera);
    // 鏡頭停下來以後的畫法也先跑一次。
    this.pipeline.freeze(scene, this.rig.camera, null);
    this.pipeline.renderFrozen(this.rig.camera, this.tint);
    this.pipeline.unfreeze();
    if (hero) {
      this.pipeline.setSubjects([hero.group, this.dust.points]);
      this.pipeline.focus = 1;
      this.pipeline.renderLive(scene, this.rig.camera);
      this.pipeline.focus = 0;
      this.pipeline.setSubjects([]);
      // 畫過就收走。材質留著不丟，顯示卡才不會把準備好的程式也清掉。
      this.dust.update(99);
      this.dust.update(0);
      scene.remove(hero.group);
      this.understudy = hero;
      this.dirty = true;
    }
    this.wall.settle();
    card?.remove();
  }

  private prepare(what: THREE.Object3D): Promise<void> { return this.pipeline.prepare(what, this.rig.camera, this.room.scene); }

  /** 載入畫面還蓋著時，先把「拿起卡帶、吹灰塵」畫過一次；顯示卡第一次畫新東西會頓一下，不要留到玩家動手時。 */
  private rehearse(): HeroCart | null {
    const [system, roms] = [...this.roms].find(([, list]) => list.length) ?? [];
    if (!system || !roms) return null;
    const hero = this.wall.createHero(system, roms[0], undefined, this.room.studio());
    const { position, quaternion } = this.rig.camera, ahead = new THREE.Vector3(0, 0, -1).applyQuaternion(quaternion);
    hero.group.position.copy(position).add(ahead);
    hero.group.rotation.x = -1.44;
    this.dust.blow({ mouth: hero.group.position, right: new THREE.Vector3(1, 0, 0), up: THREE.Object3D.DEFAULT_UP, toward: ahead, lips: position, width: 0.1, height: 0.01, sweep: 0.1, force: 1, dirt: 1 });
    this.dust.update(0.15);
    hero.slot?.face.paint({ first: 0.5, second: 0.2, fogAt: 0.5, fog: 1, glint: 0.5 });
    return hero;
  }

  /** 進場：從稍遠處緩緩走進房間。 */
  start(): void {
    document.body.classList.add('room3d-live');
    this.root.hidden = false;
    // 人在 3D 房間裡時，雜誌大廳那台電視先停著，運算留給這邊的。
    setLobbyCrtPreviewPacer(() => {});
    this.clock.start();
    // 玩到一半才準備好的房間，電視還在播節目，先讓出來。
    if (this.playing) { this.tv.rest(); this.returnToGame(); return; }
    this.resize();
    if (this.state !== 'room') return;
    void this.rig.goTo(this.entrancePose(), 0);
    void this.rig.goTo(this.roomPose(), this.seconds(this.tall ? 2.6 : 3));
    this.enterRoomState();
    this.view.focus({ preventScroll: true });
  }

  /** 暫時回到雜誌大廳；保留場景，再次進入不必重新載入。 */
  suspend(): void {
    this.clock.stop();
    this.music.hold(true);
    this.ambience.hold(true);
    this.stow();
    if (this.state === 'spot' || this.state === 'shelf') this.enterRoomState();
    this.tv.rest();
    this.sample.stop();
    setLobbyCrtPreviewPacer(null);
    this.root.hidden = true;
    document.body.classList.remove('room3d-live');
  }

  get suspended(): boolean { return this.root.hidden && !this.handheld; }

  dispose(): void {
    this.clock.dispose();
    setLobbyCrtPreviewPacer(null);
    for (const undo of this.cleanup) undo();
    this.relay.wants = onlySwitchKey;
    // 玩到一半收掉的話，到現在為止的時間先記下來。
    if (this.diary.writing) void this.settleSession(this.diary.tally());
    this.source?.dispose();
    this.hero?.dispose();
    this.tv.rest();
    this.sample.stop();
    this.music.dispose();
    this.ambience.dispose();
    this.dust.dispose();
    this.understudy?.dispose();
    this.recent.dispose();
    this.gacha?.dispose();
    this.cat?.dispose();
    this.corner.dispose();
    this.box.dispose();
    this.arcades.dispose();
    this.diary.dispose();
    this.hud.dispose();
    this.wall.dispose();
    this.pipeline.dispose();
    this.room.dispose();
    this.renderer.dispose();
    this.root.remove();
    // 瀏覽器不一定馬上回收舊畫布，先縮到最小，把記憶體讓給下一間。
    this.view.width = this.view.height = 1;
    document.body.classList.remove('room3d-live', 'room3d-handheld');
  }

  private on<K extends keyof WindowEventMap>(target: Window, type: K, handler: (event: WindowEventMap[K]) => void, options?: AddEventListenerOptions): void {
    target.addEventListener(type, handler, options);
    this.cleanup.push(() => target.removeEventListener(type, handler, options));
  }

  private listen(): void {
    const observer = new MutationObserver(() => this.syncGameState());
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    const resizer = new ResizeObserver(() => { this.resized = true; });
    resizer.observe(this.root);
    this.cleanup.push(() => observer.disconnect(), () => resizer.disconnect());

    this.on(window, 'resize', () => { this.dock(); this.resized = true; if (!this.settling) this.applyHandheld(); });
    const hush = () => { this.music.background(document.hidden); this.ambience.background(document.hidden); };
    document.addEventListener('visibilitychange', hush);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', hush));
    // 瀏覽器要等使用者碰過畫面才准出聲；iPhone 只認手指離開與點擊，不認按下。
    for (const type of ['pointerdown', 'pointerup', 'click']) this.root.addEventListener(type, () => { this.music.unlock(); this.ambience.unlock(); }, true);
    this.on(window, 'keydown', (event) => this.onKey(event), { capture: true });
    this.view.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.view.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.view.addEventListener('pointerup', (event) => this.onPointerUp(event));
    // 這塊畫面不捲動。不攔下來的話，瀏覽器會把快速一撥當成慣性捲動，撥完馬上點按鈕那一下會被吃掉。
    this.view.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
    this.view.addEventListener('pointercancel', (event) => { this.pointers.delete(event.pointerId); this.stations.release(); });
    this.view.addEventListener('pointerleave', () => { if (!this.pointers.size) this.hover(null); });
    this.view.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.view.addEventListener('webglcontextlost', () => {
      if (this.lost) return;
      this.lost = true;
      // 顯示卡重置時不能中斷遊戲：退回原本的畫面繼續玩。
      this.options.onExit(true);
    });
  }

  /** 飲料或扭蛋的動作還沒做完，先不接受下一個指令。 */
  private get busy(): boolean { return this.toys.busy || this.corner.busy || Boolean(this.gacha?.busy); }
  private get touch(): boolean { return document.body.classList.contains('touch-device-mode'); }
  private get landscapePhone(): boolean { return document.body.classList.contains('mobile-landscape-mode'); }
  private get playing(): boolean { return document.body.classList.contains('game-active'); }
  private seconds(value: number): number { return this.reduced.matches ? 0.001 : value; }

  private read(key: string): string | null { return readStored(key); }

  private write(key: string, value: string): void {
    try { localStorage.setItem(key, value); } catch { /* 無痕模式下不保存偏好 */ }
  }

  // ===== 版面 =====

  /**
   * 遊戲中的位置：桌機放進遊戲外殼（原本的選單抽屜會疊在上面）；
   * 手機只佔原本螢幕框的範圍，品牌列、☰ 選單與按鍵一個都不移動、不遮住。
   */
  private dock(): void {
    const desktop = document.body.classList.contains('desktop-ui');
    const inGame = this.state === 'play' && this.playing;
    const parent = inGame && desktop && runtime.gameboyShell ? runtime.gameboyShell : document.body;
    if (this.root.parentElement !== parent) parent.appendChild(this.root);
    this.stage = inGame && !desktop ? this.dockRect() : null;
    this.docked = Boolean(this.stage) && !this.settling;
    this.root.classList.toggle('is-docked', this.docked);
    const { style } = this.root, stage = this.docked ? this.stage : null;
    style.left = stage ? `${stage.x}px` : '';
    style.top = stage ? `${stage.y}px` : '';
    style.width = stage ? `${stage.w}px` : '';
    style.height = stage ? `${stage.h}px` : '';
  }

  /** 手機上不碰到任何按鍵的畫面範圍：直向是上方整條，橫向是左右按鍵之間。太小就回傳 null，直接用原本的掌機畫面。 */
  private dockRect(): Rect | null {
    const boxes = [...document.querySelectorAll<HTMLElement>(`${CONTROLS}, .mobile-tools-trigger, .brand-area`)]
      .map((node) => node.getBoundingClientRect()).filter((rect) => rect.height > 0 && rect.width > 0);
    const { innerWidth: width, innerHeight: height } = window;
    if (!this.landscapePhone) {
      const bottom = Math.floor(Math.min(height, ...boxes.map((rect) => rect.top)) - 2);
      return bottom < 170 ? null : { x: 0, y: 0, w: width, h: bottom };
    }
    const bezel = document.querySelector('.screen-bezel')?.getBoundingClientRect();
    if (!bezel?.width) return null;
    let left = Math.max(0, bezel.left), right = Math.min(width, bezel.right);
    const top = Math.max(0, bezel.top), bottom = Math.min(height, bezel.bottom);
    for (const rect of boxes) {
      if (rect.right <= left || rect.left >= right || rect.bottom <= top || rect.top >= bottom) continue;
      if ((rect.left + rect.right) / 2 < width / 2) left = Math.max(left, rect.right + 2); else right = Math.min(right, rect.left - 2);
    }
    const rect = { x: Math.ceil(left), y: Math.ceil(top), w: Math.floor(right - left), h: Math.floor(bottom - top) };
    return rect.w < 220 || rect.h < 150 ? null : rect;
  }

  /** 鏡頭一律以整個視窗計算，收進遊戲版面時只是裁切，畫面不會跳動。 */
  private resize(): void {
    const width = this.root.clientWidth, height = this.root.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, this.quality.maxPixelRatio, Math.sqrt(this.quality.maxPixels / (width * height))) * this.governor.scale;
    this.pipeline.setSize(width, height, ratio);
    this.room.reflection?.setSize(this.pipeline.width, this.pipeline.height);
    const stage = this.docked ? this.stage : null;
    this.frame = stage ? { w: window.innerWidth, h: window.innerHeight } : { w: width, h: height };
    this.rig.setFrame(this.frame.w, this.frame.h, stage?.x ?? 0, stage?.y ?? 0, width, height);
    this.cat?.fit(this.frame.h < 480);
    this.hud.setTall(this.tall);
    this.dirty = true;
    if (this.state === 'room') { this.rig.retarget(this.roomPose()); this.limitYaw(); } else if (this.state === 'shelf') this.rig.retarget(this.shelfPose());
    else if (this.state === 'spot') { this.rig.retarget(this.spotPose()); this.corner.follow(); void this.tween(0.05, () => {}).then(() => this.toys.follow()); }
    else if (this.state === 'card') { this.rig.retarget(this.cardPose()); this.placeHero(); this.box.follow(); } else if (this.state === 'loading' || (this.state === 'play' && !this.handheld && !this.settling)) this.rig.retarget(this.playPose());
  }

  private get aspect(): number { return this.rig.camera.aspect; }
  /** 直立的畫面：房間拆成幾個站位，左右滑著走。 */
  private get tall(): boolean { return this.aspect < 1.15; }

  /** 站在房間右前方的角落：城市夜景、電視、霓虹、扭蛋機和卡帶牆一次入鏡。 */
  private roomPose(): Pose {
    // 下方留給選單，所以整個畫面往上移。
    if (this.tall) return this.stations.pose(this.frame.h * 0.05);
    // 很寬的螢幕收窄一點，左邊才不會看到房間外面。
    const widest = THREE.MathUtils.radToDeg(Math.atan(0.869 / this.aspect)) * 2;
    return pose([4.6, 1.8, 2.9], [-2.0, 1.2, -2.6], Math.min(widest, 58, 52 + Math.max(0, 1.78 - this.aspect) * 14));
  }

  /** 進場：手機從卡帶牆滑到電視前，桌機從房間中央退到角落。 */
  private entrancePose(): Pose {
    if (this.tall) { const { stations } = this, { at } = stations; stations.at = at + 0.6; const start = this.roomPose(); stations.at = at; return start; }
    return pose([2.6, 1.42, 3.2], [-2.7, 1.25, -2.9], 46);
  }

  private goStation(index: number): void {
    if (this.state !== 'room' || !this.tall) return;
    this.stations.go(index);
    sfx.switch();
    this.hud.hideHint();
    this.hud.announce(STATIONS[this.stations.current].label);
  }

  /** 離開某個地方後，手機回到離它最近的那一站。 */
  private nearStation(id: StationId): void { this.stations.place(id); }

  private shelfPose(): Pose {
    const { x, y, distance } = this.pan;
    return pose([this.aisle(x, distance), y + 0.04, SHELF.z + 0.1 + distance], [x, y, SHELF.z], SHELF_FOV);
  }

  /** 最右邊的櫃子旁邊就是街機：鏡頭退遠時改站到走道上，斜著看過去。 */
  private aisle(x: number, distance: number): number {
    return Math.min(x, THREE.MathUtils.lerp(5.4, 3.95, THREE.MathUtils.clamp((distance - 1.2) / 0.5, 0, 1)));
  }

  private cardPose(): Pose {
    if (this.drawn) return this.gachaPose();
    const slot = this.zone!.slots[this.pick!.index];
    return pose([this.aisle(slot.x, 2), slot.y + 0.16, SHELF.z + 2.1], [slot.x, slot.y + 0.1, SHELF.z], SHELF_FOV);
  }

  /** 站在扭蛋機前面：整台入鏡，取物口露在下方按鈕的上面。 */
  private gachaPose(): Pose {
    const tall = this.aspect < 1, fov = 40;
    const distance = Math.min(2.35, tall ? fitDistance(0.76, 1.3, fov, this.aspect) : fitDistance(0.7, 1.42, fov, this.aspect));
    const shift = { x: 0, y: -this.frame.h * (tall ? 0.05 : 0.06) };
    return { ...pose([-0.64, 0.98, -3.6 + distance], [-0.64, 0.58, -3.6], fov), shift };
  }

  /** 走到房間裡某個地方的視角。 */
  private spotPose(): Pose {
    const tall = this.aspect < 1;
    if (this.place === 'gacha') return this.gachaPose();
    if (this.place === 'cat' && this.cat) return this.catPose(this.cat);
    if (this.place === 'corner') return this.corner.view();
    if (this.place === 'arcade') {
      if (tall) return this.stations.pose(this.frame.h * 0.09);
      const fov = 38, front = 4.95, distance = fitDistance(2.75, 1.5, fov, this.aspect), short = this.frame.h < 480;
      return { ...pose([front - distance, 1.32, -1.05], [front, 1.2, -1.05], fov), shift: { x: 0, y: this.frame.h * (short ? 0.07 : -0.02) } };
    }
    if (this.place === 'vending') {
      const distance = tall ? fitDistance(1.02, 1.2, 44, this.aspect) : fitDistance(1.1, 1.66, 40, this.aspect);
      return pose([Math.max(1.6, 4.95 - distance), 1.22, 1.1], [4.95, 0.98, 1.1], tall ? 44 : 40);
    }
    if (this.place === 'desk') return tall ? pose([-3.75, 1.72, 0.3], [-5.32, 0.8, 1.52], 58) : pose([-3.55, 1.62, 0.92], [-5.35, 0.9, 1.36], 35);
    if (this.place === 'tv') {
      const { center } = this.room.tv, fov = tall ? 44 : 40, distance = tall ? fitDistance(1.32, 1.3, fov, this.aspect) : 2.25;
      return { ...pose([center.x, center.y + 0.1, center.z + distance], [center.x, center.y - 0.02, center.z], fov), shift: { x: 0, y: -this.frame.h * (tall ? 0.08 : 0.05) } };
    }
    // 茶几要完整露在下方的按鈕上面，才點得到桌上的卡帶與飲料。
    return tall ? pose([-2.85, 1.55, 1.0], [-2.85, 0.6, -3], 60) : pose([-2.85, 1.55, 0.95], [-2.85, 0.41, -3], 50);
  }

  /** 蹲下來看貓：從牠的臉那一側、稍微高一點的地方。 */
  private catPose({ box, perch }: RoomCat): Pose {
    const tall = this.aspect < 1, fov = 34, distance = tall ? fitDistance(0.5, 0.7, fov, this.aspect) : fitDistance(0.8, 0.46, fov, this.aspect);
    const turn = THREE.MathUtils.degToRad(perch.turn - 14), lift = THREE.MathUtils.degToRad(24), target = box.getCenter(new THREE.Vector3());
    const position = new THREE.Vector3(Math.sin(turn) * Math.cos(lift), Math.sin(lift), Math.cos(turn) * Math.cos(lift)).multiplyScalar(distance).add(target);
    return { position, target, fov, shift: { x: 0, y: -this.frame.h * 0.06 } };
  }

  /** 寬 w、高 h（公尺）的平面要佔滿畫面範圍的 fill 比例時，鏡頭該退多遠。 */
  private reach(w: number, h: number, fill: number, fov: number): number {
    const area = this.stage ?? this.frame;
    return Math.max(w / area.w, h / area.h) / fill * this.frame.h / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
  }

  /** 遊戲範圍的中心離視窗中心多遠。 */
  private stageShift(): { x: number; y: number } {
    const { stage } = this;
    return stage ? { x: stage.x + stage.w / 2 - this.frame.w / 2, y: stage.y + stage.h / 2 - this.frame.h / 2 } : { x: 0, y: 0 };
  }

  private playPose(): Pose {
    if (this.onHandheld) return this.handheldPose();
    const { center, normal, width, height } = this.active;
    const fov = 34;
    const fill = (this.stage ? [0.99, 0.9, 0.7] : [0.95, 0.72, 0.4])[this.viewIndex];
    const position = center.clone().addScaledVector(normal, this.reach(width, height, fill, fov));
    position.y += this.viewIndex === 2 ? 0.28 : this.viewIndex === 1 ? 0.05 : 0;
    // 沙發視角不能退到牆外。
    position.z = Math.min(position.z, 3.8);
    position.x = Math.max(position.x, -5.4);
    return { position, target: center.clone(), fov, shift: this.stageShift() };
  }

  /** 正對螢幕，讓 3D 裡的遊戲畫面和原本畫布的位置、大小完全重疊；兩者互相淡入淡出就看不出接縫。 */
  private matchPose(): Pose | null {
    const found = findEmulatorScreen();
    if (!found) return null;
    const box = found.canvas.getBoundingClientRect();
    const outer = found.view === window ? null : found.view.frameElement?.getBoundingClientRect();
    const origin = this.docked ? null : this.root.parentElement === document.body ? null : this.root.parentElement?.getBoundingClientRect();
    const aspect = this.shownAspect(found);
    const pictureHeight = Math.min(box.height, box.width / aspect);
    if (pictureHeight < 20) return null;
    const { center, normal, width, height, kind } = this.active;
    const fov = kind === 'lcd' ? 30 : 34;
    const meters = height * Math.min(1, width / height / aspect);
    const distance = meters / pictureHeight * this.frame.h / (2 * Math.tan(THREE.MathUtils.degToRad(fov / 2)));
    const x = box.left + box.width / 2 + (outer?.left ?? 0) - (origin?.left ?? 0), y = box.top + box.height / 2 + (outer?.top ?? 0) - (origin?.top ?? 0);
    return { position: center.clone().addScaledVector(normal, distance), target: center.clone(), fov, shift: { x: x - this.frame.w / 2, y: y - this.frame.h / 2 } };
  }

  /** 原本的畫面上遊戲實際呈現的比例；有些版面是照像素原始比例置中，不是 4:3。 */
  private shownAspect(found: EmulatorScreen): number {
    const { canvas, view } = found;
    const fit = view.getComputedStyle(canvas).objectFit;
    if (fit === 'contain' || fit === 'scale-down') return canvas.width / canvas.height;
    const box = canvas.getBoundingClientRect();
    return box.height > 20 ? box.width / box.height : found.aspect;
  }

  /** 切換掌機模式的途中，畫面比例也慢慢變成原本畫面的比例。 */
  private blendAspect(to: number, seconds: number): Promise<void> {
    const from = this.blend;
    return this.tween(seconds, (t) => {
      this.blend = THREE.MathUtils.lerp(from, to, ease(t));
      this.showSource();
    });
  }

  private showSource(): EmulatorScreen | null {
    const found = findEmulatorScreen();
    if (found) this.active.setSource(found.canvas, this.blend ? THREE.MathUtils.lerp(found.aspect, this.shownAspect(found), this.blend) : found.aspect);
    return found;
  }

  /** 遊戲顯示在掌機自己的螢幕上。 */
  private get onHandheld(): boolean { return this.active.kind === 'lcd'; }
  /** 遊戲正顯示在電視或街機上：房間的光跟著畫面緩緩變化。其餘時候電視光是固定的。 */
  private get tvLeads(): boolean { return !this.onHandheld && (this.state === 'play' || this.state === 'loading' || this.state === 'eject'); }

  /** 玩掌機的視角：只看螢幕、拿在手上的距離、整台放在桌上。 */
  private handheldPose(): Pose {
    const { center, normal, width, height } = this.active;
    const fov = 30, shift = this.stageShift();
    const box = this.room.anchors[this.console]?.box;
    if (this.viewIndex === 2 && box) {
      const w = box.max[0] - box.min[0], h = box.max[1] - box.min[1];
      const target = new THREE.Vector3((box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, center.z);
      const position = target.clone().addScaledVector(normal, this.reach(w, h, 0.86, fov));
      return { position, target, fov, shift };
    }
    const fill = (this.stage ? [0.97, 0.8] : [0.93, 0.6])[Math.min(1, this.viewIndex)];
    const target = center.clone();
    const distance = this.reach(width, height, fill, fov);
    // 標準距離往下帶一點，看得到十字鍵與按鈕。
    if (this.viewIndex === 1 && !this.stage) target.y -= height * 0.16;
    return { position: target.clone().addScaledVector(normal, distance), target, fov, shift };
  }

  private consolePose(at: THREE.Vector3): Pose {
    const arcade = this.console.startsWith('arcade');
    const back = this.aspect < 1 ? 1.7 : 1.15;
    if (arcade) return { position: at.clone().add(new THREE.Vector3(-back, 0.3, 0.45)), target: at.clone(), fov: 40 };
    return { position: at.clone().add(new THREE.Vector3(0.22, 0.42, back)), target: at.clone().add(new THREE.Vector3(0, 0.03, 0)), fov: 36 };
  }

  // ===== 房間與卡帶架 =====

  private enterRoomState(): void {
    this.state = 'room';
    this.lastInput = performance.now();
    this.zone = null;
    this.focus = -1;
    this.place = null;
    this.selectDrink(null);
    this.clearTable();
    this.hud.showTag(null);
    this.wall.setLifted('nes', null);
    this.hud.setActiveConsole(null);
    this.hud.setMode('room');
    this.rig.yaw = this.rig.pitch = 0;
    this.limitYaw();
    this.rig.pitchLimit = 0.2;
    this.hud.setStation(this.stations.current);
    this.rig.parallax = this.touch ? 0 : 0.09;
    this.hud.showHint(this.tall ? '左右滑動走到下一面牆，看到的東西都可以點' : this.touch ? '左右滑動看看四周，房間裡的東西都可以點' : '拖曳看看四周，房間裡的東西都可以點');
    this.showRecent();
    this.showAttract();
    this.showKeys();
    // 走進房間以後才下載玩具與照片，不拖慢開場。
    window.setTimeout(() => { if (this.root.isConnected) void this.corner.load(); }, 2500);
  }

  // ===== 最近玩的卡帶 =====

  private showRecent(): void {
    const games = recentGames(lobbyPrefs.recents(), this.roms);
    this.recent.show(games);
    const [last] = games;
    this.hud.setResume(last ? { title: getRomDisplayName(last.rom), detail: sinceText(last.at), cover: getRomCoverUrl(last.rom) } : null);
  }

  /** 架上的某一片自己飛過來，直接插進主機。 */
  private async summon(system: SystemKey, index: number): Promise<void> {
    const rom = this.roms.get(system)?.[index];
    if (!rom || (this.state !== 'room' && this.state !== 'spot') || this.busy) return;
    this.stow();
    this.selectDrink(null);
    this.place = null;
    this.hero?.dispose();
    const hero = this.hero = this.wall.createHero(system, rom, undefined, this.room.studio()), slot = this.wall.slotTransform(system, index);
    hero.group.position.copy(slot.position);
    hero.group.quaternion.copy(slot.quaternion);
    hero.group.scale.setScalar(slot.scale);
    this.room.scene.add(hero.group);
    this.pick = { system, index, rom };
    this.wall.setHidden(system, index, true);
    this.rig.yaw = this.rig.pitch = this.rig.parallax = 0;
    this.state = 'card';
    sfx.pick();
    await this.insert(false);
  }

  /** 某個檔案在架上的哪裡。 */
  private locate(file: string): { system: SystemKey; index: number } | null {
    for (const [system, roms] of this.roms) {
      const index = roms.findIndex((rom) => rom.file === file);
      if (index >= 0) return { system, index };
    }
    return null;
  }

  /** 從茶几上拿起來直接插進主機；進遊戲後，原本的「繼續上次進度」提示會照常出現。 */
  private async resume(index: number): Promise<void> {
    if ((this.state !== 'room' && this.state !== 'spot') || this.busy) return;
    const taken = this.recent.take(index);
    if (!taken) return;
    this.stow();
    this.selectDrink(null);
    this.place = null;
    const { system, index: slot, rom }: RecentGame = taken.game;
    this.hero?.dispose();
    this.hero = taken.hero;
    this.pick = { system, index: slot, rom };
    this.wall.setHidden(system, slot, true);
    this.rig.yaw = this.rig.pitch = this.rig.parallax = 0;
    this.state = 'card';
    sfx.pick();
    await this.insert(false);
  }

  /** 茶几上可以選的東西，由左到右。 */
  private tableItems(): Array<{ kind: 'recent' | 'table'; index: number; at: THREE.Vector3; name: string; detail: string }> {
    return [
      ...this.recent.items.map(({ game, middle }, index) => ({ kind: 'recent' as const, index, at: middle, name: getRomDisplayName(game.rom), detail: `${sinceText(game.at)}玩過，點一下繼續` })),
      ...this.toys.tableSpots().map((at, index) => ({ kind: 'table' as const, index, at, name: this.toys.nameOnTable(index), detail: '點一下拿起來' })),
    ].sort((a, b) => a.at.x - b.at.x);
  }

  private stepTable(direction: number): void {
    const items = this.tableItems();
    if (!items.length) return;
    this.tablePick = this.tablePick < 0 ? Math.max(0, items.findIndex((item) => item.kind === 'recent')) : THREE.MathUtils.clamp(this.tablePick + direction, 0, items.length - 1);
    const item = items[this.tablePick], { x, y } = this.project(item.at.clone().add(new THREE.Vector3(0, 0.12, 0)));
    this.recent.lift(item.kind === 'recent' ? item.index : -1);
    this.dirty = true;
    this.hud.showTag(item.name, x, y, item.detail);
    this.hud.announce(item.name);
    sfx.hover();
  }

  private useTable(): boolean {
    const item = this.tableItems()[this.tablePick];
    if (!item) return false;
    this.clearTable();
    if (item.kind === 'recent') void this.resume(item.index); else void this.toys.pickUp(item.index).then((name) => { if (name) this.offerHeld(name); });
    return true;
  }

  private clearTable(): void {
    if (this.tablePick < 0) return;
    this.tablePick = -1;
    this.recent.lift(-1);
    this.hud.showTag(null);
    this.dirty = true;
  }

  /** 世界座標 → 畫面上的像素。 */
  private project(at: THREE.Vector3): { x: number; y: number } {
    const p = at.project(this.rig.camera);
    return { x: (p.x + 1) / 2 * this.root.clientWidth, y: (1 - p.y) / 2 * this.root.clientHeight };
  }

  /** 可以一路轉到看見街機與販賣機，但看不到房間沒有牆的那一側。 */
  private limitYaw(): void {
    // 直立的手機左右滑是走到下一站，不轉頭。
    if (this.tall) { this.rig.yawLimit = 0; return; }
    const { fov, position, target } = this.roomPose();
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(fov / 2)) * this.aspect);
    // 往左為正；左邊讓畫面邊緣停在牆的盡頭之前。
    const facing = Math.atan2(position.x - target.x, position.z - target.z), end = Math.PI / 2 + Math.atan((4.1 - position.z) / (position.x + 5.75));
    this.rig.yawMax = Math.max(0, end - half - facing);
    this.rig.yawMin = -1.18;
  }

  // ===== 沙發、電腦桌、販賣機 =====

  private openPlace(place: Place): void {
    if ((this.state !== 'room' && this.state !== 'spot' && this.state !== 'shelf') || this.busy) return;
    if (this.state === 'spot' && this.place === place) return;
    this.stow();
    this.selectDrink(null);
    this.arrive(place);
    this.hud.showHint(PLACES[place].hint, 5);
    this.clearTable();
    this.hud.showTag(null);
    this.freeFocus();
    if (place === 'sofa') this.showRecent();
    if (place === 'tv') this.offerChannel();
    if (place === 'arcade') this.hud.showOffer('街機區', '點一台，直接玩它正在播的那款', [{ text: `看全部 ${this.roms.get('arcade')?.length ?? 0} 款`, run: () => this.openShelf('arcade') }], 'aside');
    if (place === 'corner') this.corner.low = false;
    if (place === 'corner' || place === 'gacha') {
      const offer = () => { if (place === 'corner') this.corner.offer(); else this.offerGacha(); };
      offer();
      // 玩具和照片到齊了，再照實際的數量寫一次。
      void this.corner.load().then(() => { if (this.place === place && !this.corner.holding && !this.busy) offer(); });
    }
    this.showAttract();
    this.showKeys();
    sfx.switch();
    void this.rig.goTo(this.spotPose(), this.seconds(1.5));
  }

  /** 換到某個地方：能轉多少視角、標題與按鈕。 */
  private arrive(place: Place): void {
    this.state = 'spot';
    this.place = place;
    this.machine = -1;
    this.nearStation(place === 'desk' ? 'window' : place === 'vending' || place === 'arcade' ? 'arcade' : place === 'corner' ? 'corner' : 'tv');
    this.zone = null;
    this.rig.yaw = this.rig.pitch = 0;
    this.rig.yawLimit = place === 'sofa' ? 0.6 : place === 'desk' || place === 'tv' ? 0.06 : place === 'cat' || place === 'corner' ? 0.12 : 0.2;
    this.rig.pitchLimit = place === 'sofa' ? 0.24 : 0.1;
    // 收藏角的右邊就是房間的盡頭，只能往左看。
    if (place === 'corner') this.rig.yawMin = 0;
    this.rig.parallax = this.touch ? 0 : 0.03;
    this.hud.setMode('spot');
    this.hud.setPlace(place);
    this.hud.setTitle(PLACES[place].title, PLACES[place].detail);
  }

  /** 手上的飲料、照片或玩具先放好，再去做別的事。 */
  private stow(): void {
    this.toys.stow();
    this.corner.stow();
  }

  // ===== 電視轉台 =====

  /** 現在這一台是什麼遊戲，可以直接玩或換下一台。 */
  private offerChannel(): void {
    const { rom, number, count } = this.tv;
    if (!rom) return;
    const meta = getRomMagazineMeta(rom);
    this.hud.setTitle(PLACES.tv.title, `${number}／${count} 台`);
    this.hud.showOffer(getRomDisplayName(rom), `CH ${String(number).padStart(2, '0')}　${SYSTEM_TITLES.get(detectRomSystem(rom)) ?? ''}　${meta.year}　${meta.genre}`, [
      { text: '上一台', run: () => this.turnChannel(-1) },
      { text: '玩這款', primary: true, run: () => { void this.playChannel(); } },
      { text: '下一台', run: () => this.turnChannel(1) },
    ]);
  }

  private turnChannel(way: number): void {
    if (this.state !== 'spot' || this.place !== 'tv') return;
    this.tv.turn(way);
    this.offerChannel();
  }

  private async playChannel(): Promise<void> {
    const at = this.place === 'tv' && this.tv.rom ? this.locate(this.tv.rom.file) : null;
    if (!at) return;
    this.daily.came('tv', this.tv.rom!.file);
    await this.summon(at.system, at.index);
  }

  /** 跑電視示範的背景執行緒最多忙幾成的時間；看不到電視時停著。 */
  private get demoShare(): number {
    const { state, place } = this;
    if (state === 'spot' && place === 'tv') return 0.8;
    const facing = state === 'room' ? !this.tall || STATIONS[this.stations.current].id === 'tv' : state === 'spot' && place === 'sofa';
    return facing ? 0.45 : 0;
  }

  // ===== 扭蛋機 =====

  private get allFiles(): string[] { return [...this.roms.values()].flatMap((roms) => roms.map((rom) => rom.file)); }

  private offerGacha(): void {
    const files = this.allFiles, { left, ready, note } = this.corner.stock;
    this.hud.showOffer('扭蛋機', `遊戲 ${collected(this.gachaLog, files)}／${files.length} 款　${note}`, [
      { text: '抽一款遊戲', primary: true, run: () => { void this.turnGacha(); } },
      { text: left ? '轉收藏玩具　1 枚' : '玩具收齊了', disabled: !ready, run: () => { void this.turnToy(); } },
    ]);
  }

  /** 投一枚遊戲幣，轉一件收藏玩具。 */
  private async turnToy(): Promise<void> {
    if (!this.gacha || this.busy || this.state !== 'spot' || this.place !== 'gacha') return;
    this.stow();
    const toy = this.corner.spend();
    if (!toy) { this.offerGacha(); return; }
    const flow = ++this.flow;
    this.rig.yaw = this.rig.pitch = 0;
    this.hud.setMode('busy');
    this.hud.setKeys([]);
    await this.gacha.turn((at) => {
      if (flow !== this.flow) return;
      this.arrive('gacha');
      void this.corner.unwrap(toy, at);
    });
  }

  private async turnGacha(): Promise<void> {
    if (!this.gacha || this.busy || this.state !== 'spot' || this.place !== 'gacha') return;
    this.stow();
    const file = drawGame(this.allFiles, this.gachaLog, lobbyPrefs.recents().map((entry) => entry.file));
    const [system, roms] = [...this.roms].find(([, list]) => list.some((rom) => rom.file === file)) ?? [];
    if (!file || !system || !roms) return;
    const flow = ++this.flow, index = roms.findIndex((rom) => rom.file === file);
    this.rig.yaw = this.rig.pitch = 0;
    this.hud.setMode('busy');
    this.hud.setKeys([]);
    await this.gacha.turn((at) => { if (flow === this.flow) void this.unwrap(system, index, at); });
  }

  /** 蛋打開了：卡帶從裡面轉出來，停在眼前。 */
  private async unwrap(system: SystemKey, index: number, at: THREE.Vector3): Promise<void> {
    const rom = this.roms.get(system)![index], { flow } = this;
    const first = noteDraw(this.gachaLog, rom.file);
    this.write(GACHA_KEY, JSON.stringify(this.gachaLog));
    this.daily.came('gacha', rom.file);
    this.state = 'card';
    this.place = null;
    this.zone = null;
    this.drawn = true;
    this.pick = { system, index, rom };
    this.hero?.dispose();
    const hero = this.hero = this.wall.createHero(system, rom, undefined, this.room.studio());
    this.room.scene.add(hero.group);
    this.wall.setHidden(system, index, true);
    this.heroSpin = this.rig.parallax = 0;
    const goal = this.heroGoal(), { group } = hero;
    await this.tween(1.05, (t) => {
      const e = easeOut(t);
      group.position.lerpVectors(at, goal.position, e);
      group.scale.setScalar(goal.scale * Math.max(0.02, e));
      group.rotation.y = (1 - e) * Math.PI * 3;
    });
    if (flow !== this.flow) return;
    const files = this.allFiles;
    this.hud.setMode('card');
    this.showCard(this.pick, `${first ? '第一次轉到！' : ''}已收集 ${collected(this.gachaLog, files)}／${files.length}`);
    this.showKeys();
    this.heroPhase = this.lastTick / 1000;
    this.heroFloats = true;
  }

  /** 不想玩這款：收掉，再轉一顆。 */
  private async drawAgain(): Promise<void> {
    const { hero, pick } = this;
    if (this.state !== 'card' || !this.drawn || !hero || !pick || !this.heroFloats) return;
    const flow = ++this.flow, { group } = hero, size = group.scale.x, from = group.position.y;
    this.heroFloats = false;
    this.pick = this.hero = null;
    this.drawn = false;
    this.state = 'spot';
    this.place = 'gacha';
    this.hud.setMode('busy');
    sfx.pick();
    await this.tween(0.28, (t) => { group.scale.setScalar(size * (1 - ease(t) * 0.98)); group.position.y = from - 0.1 * ease(t); });
    hero.dispose();
    this.wall.setHidden(pick.system, pick.index, false);
    if (flow === this.flow) await this.turnGacha();
  }

  private showMusic(): void {
    const { music } = this;
    const { title, detail, color } = music.song;
    this.hud.setMusic({ title, detail, color, playing: music.playing, muted: music.muted, volume: music.volume, tapes: music.tapes.length, onTape: music.tape !== null });
  }

  private playMusic(action: MonitorAction): void {
    const { music } = this;
    if (action.kind === 'toggle') music.toggle();
    else if (action.kind === 'next') music.next();
    else if (action.kind === 'previous') music.previous();
    else if (action.kind === 'shelf') { void this.switchShelf(); return; } else if (action.kind === 'track') { if (music.tape) music.playTape(action.index); else music.select(action.index); }
    else music.toggleMute();
    this.hud.announce(action.kind === 'mute' ? (music.muted ? '音樂靜音' : '音樂開啟') : `${music.playing ? '播放' : '暫停'}：${music.song.title}`);
  }

  private async switchShelf(): Promise<void> {
    const { music } = this;
    // 手機慢的時候，走到桌前錄音帶可能還沒讀完；不能說成沒有。
    await tapes.open();
    if (music.switchShelf()) this.hud.announce(`播放：${music.song.title}`);
    else this.hud.showHint(`還沒有錄音帶：玩遊戲時${this.touch ? '按「錄音」' : '按 F6'}，就能把音樂錄下來`, 7);
  }

  private async dropTape(): Promise<void> {
    const { tape } = this.music;
    if (tape && await showAppConfirm(`「${tape.title}」（${tape.detail}）丟掉就找不回來了。`, '要丟掉這卷錄音帶嗎？')) await tapes.remove(tape.id);
  }

  private selectDrink(spot: DrinkSpot | null): void {
    if (this.busy) return;
    this.toys.highlight(spot, this.drink);
    this.drink = spot;
    this.dirty = true;
    if (!spot) { this.hud.hideOffer(); return; }
    sfx.hover();
    this.room.setVendingDisplay(String(spot.price));
    this.hud.showOffer(spot.name, `${spot.sub}　$${spot.price}`, [{ text: '投幣買一瓶', primary: true, run: () => { void this.buyDrink(); } }]);
  }

  private async buyDrink(): Promise<void> {
    const spot = this.drink;
    if (!spot || this.state !== 'spot' || this.busy || this.toys.held) return;
    this.drink = null;
    this.hud.hideOffer();
    this.rig.yaw = this.rig.pitch = 0;
    if (await this.toys.buy(spot)) this.offerHeld(spot.name);
  }

  /** 手上有飲料時的選項。 */
  private offerHeld(name: string): void {
    if (this.state !== 'spot') { this.toys.stow(); return; }
    this.hud.showOffer(name, '冰的，剛拿到手', [
      { text: '喝掉', primary: true, run: () => { void this.finishDrink(); } },
      { text: '放到茶几上', run: () => { void this.shelveDrink(); } },
    ], 'hand');
  }

  private async finishDrink(): Promise<void> {
    this.hud.hideOffer();
    const name = await this.toys.drink();
    if (name) this.hud.showHint(`${name}喝完了，透心涼`, 3);
  }

  private async shelveDrink(): Promise<void> {
    if (this.busy || !this.toys.held) return;
    this.hud.hideOffer();
    if (this.place !== 'sofa') {
      // 走回沙發，看著它放上茶几。
      const { held } = this.toys;
      this.place = 'sofa';
      this.hud.setPlace('sofa');
      this.hud.setTitle(PLACES.sofa.title, PLACES.sofa.detail);
      this.rig.yawLimit = 0.6;
      this.rig.pitchLimit = 0.24;
      const offset = held!.mesh.position.clone().sub(this.rig.camera.position).applyQuaternion(this.rig.camera.quaternion.clone().invert());
      const { camera } = this.rig, turn = camera.quaternion.clone().invert().multiply(held!.mesh.quaternion);
      const arrive = this.rig.goTo(this.spotPose(), this.seconds(1.9));
      // 走過去的路上一直拿在手裡。
      await this.tween(1.9, () => { held!.mesh.position.copy(offset).applyQuaternion(camera.quaternion).add(camera.position); held!.mesh.quaternion.copy(camera.quaternion).multiply(turn); });
      await arrive;
      if (this.state !== 'spot' || this.toys.held !== held) return;
    }
    await this.toys.putOnTable();
  }

  private toggleSwitch(key: SwitchKey): void {
    const lit = this.switches[key] ?? this.mood.groups[key] > 0.35;
    this.switches[key] = !lit;
    sfx.lamp();
    this.melt(() => this.setMood(this.moodIndex, true));
    this.hud.announce(`${this.tagOf(key)?.[0] ?? ''}${lit ? '關掉了' : '打開了'}`);
  }

  /** 點到主機、電視以外的東西。@returns 是否有反應 */
  private useProp(id: string, event: { clientX: number; clientY: number }): boolean {
    if (id === 'chair') { this.toys.spinChair(); return true; }
    if (id === 'cat') { if (this.place === 'cat') this.petCat(); else this.openPlace('cat'); return true; }
    if (id === 'neonA' || id === 'neonB' || id === 'neonC' || id === 'lounge' || id === 'festive') { this.toggleSwitch(id); return true; }
    if (id === 'pc') {
      this.deskTint = (this.deskTint + 1) % DESK_TINTS.length;
      sfx.lamp();
      this.melt(() => this.setMood(this.moodIndex, true));
      return true;
    }
    if (id === 'monitor') {
      const uv = this.place === 'desk' && this.room.monitor ? this.rayFrom(event).intersectObject(this.room.monitor.mesh)[0]?.uv : null;
      const action = uv ? this.room.monitor!.hit(uv) : null;
      if (action) { sfx.hover(); this.playMusic(action); } else this.openPlace('desk');
      return true;
    }
    if (id === 'gacha' && this.place === 'gacha') { void this.turnGacha(); return true; }
    if (id === 'vending' || id === 'sofa' || id === 'gacha') { this.openPlace(id); return true; }
    if (id === 'cabinet' || id === 'board') { this.openPlace('corner'); return true; }
    return false;
  }

  private petCat(): void {
    if (!this.cat) return;
    const text = this.cat.pet();
    thump(12);
    this.petText = text;
    this.placePetTag();
    this.hud.announce(`貓：${text}`);
    this.petUntil = performance.now() + 1700;
    window.setTimeout(() => { if (performance.now() >= this.petUntil && this.focus < 0 && this.tablePick < 0) this.hud.showTag(null); }, 1750);
  }

  /** 呼嚕聲的字寫在貓的正上方；鏡頭還在走的時候跟著移動。 */
  private placePetTag(): void {
    const { box } = this.cat!, top = box.getCenter(new THREE.Vector3());
    top.y = box.max.y + 0.03;
    const { x, y } = this.project(top);
    this.hud.showTag(this.petText, x, y);
  }

  private openRoom(): void {
    if ((this.state !== 'shelf' && this.state !== 'spot') || this.busy) return;
    this.stow();
    this.enterRoomState();
    void this.rig.goTo(this.roomPose(), this.seconds(1.2));
  }

  private openShelf(system: SystemKey, index?: number): void {
    if ((this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot') || this.busy) return;
    const zone = this.zones.find((item) => item.system === system);
    if (!zone) return;
    this.stow();
    this.place = null;
    this.selectDrink(null);
    const from = this.state;
    // 最愛和玩過的紀錄可能變了，走過來之前先排好。
    if (from !== 'shelf') this.sortShelves(true);
    this.state = 'shelf';
    this.nearStation('shelf');
    this.zone = zone;
    this.focus = -1;
    this.wall.hurry(system);
    this.wall.setLifted(system, null);
    this.rig.yaw = this.rig.pitch = 0;
    this.rig.yawLimit = this.rig.pitchLimit = 0;
    this.rig.parallax = this.touch ? 0 : 0.05;
    this.glide.x = this.glide.y = 0;
    this.hud.setMode('shelf');

    const w = zone.max[0] - zone.min[0], h = zone.max[1] - zone.min[1];
    const { top, bottom } = this.hud.insets();
    const fit = fitDistance(w * 1.05, (h + 0.06) * this.frame.h / Math.max(80, this.frame.h - top - bottom), SHELF_FOV, this.aspect);
    // 標題讀得到比一次看完整面更重要；看不完的用滑的。
    const scale = this.aspect < 1 ? SHELF_SCALE.portrait : this.landscapePhone ? SHELF_SCALE.landscape : SHELF_SCALE.desktop;
    const readable = fitDistance(0.1, this.frame.h / scale, SHELF_FOV, this.aspect);
    const distance = THREE.MathUtils.clamp(Math.min(fit, readable), 1.15, 5);
    const slot = index !== undefined ? zone.slots[index] : null;
    this.pan = { distance, x: (zone.min[0] + zone.max[0]) / 2, y: zone.max[1] };
    const half = this.halfView(distance);
    if (w > half.w * 2) this.pan.x = zone.min[0];
    if (slot) { this.pan.x = slot.x; this.pan.y = slot.y + 0.1; this.focus = index!; }
    this.clampPan();
    this.hud.setActiveConsole(system);
    this.titleShelf(system);
    if (from !== 'shelf') this.hud.showHint(this.touch ? '上下滑動瀏覽，雙指縮放，點卡帶拿起來看' : '滾輪上下看，Ctrl＋滾輪縮放，點卡帶拿起來看', 5);
    sfx.switch();
    this.showKeys();
    this.freeFocus();
    this.slideLadder(zone);
    void this.rig.goTo(this.shelfPose(), this.seconds(from === 'shelf' ? 0.85 : 1.35));
  }

  /** 選好主機後，梯子沿滑軌讓到旁邊，不擋住要挑的卡帶。 */
  private slideLadder(zone: ShelfZone): void {
    const rail = this.room.anchors.ladder as { atX?: number; slideX?: number[] } | undefined;
    if (!rail?.atX || !rail.slideX) return;
    const min = rail.atX + rail.slideX[0], max = rail.atX + rail.slideX[1], clear = 0.42;
    const now = rail.atX + this.room.ladderX;
    if (now < zone.min[0] - clear || now > zone.max[0] + clear) return;
    const goal = zone.max[0] + clear + 0.02 <= max ? zone.max[0] + clear + 0.02 : Math.max(min, zone.min[0] - clear - 0.02);
    const from = this.room.ladderX, to = goal - rail.atX;
    void this.tween(1.1, (t) => { this.room.ladderX = THREE.MathUtils.lerp(from, to, ease(t)); });
  }

  // ===== 卡帶牆的排列 =====

  /** 依目前的排列方式換格子。@param instant 不演出，直接換好 */
  private sortShelves(instant: boolean): boolean {
    const { key } = SORTS[this.sortIndex], favorites = new Set(lobbyPrefs.favorites()), played = this.played;
    let moved = false;
    for (const zone of this.zones) {
      const facts = this.roms.get(zone.system)!.map((rom) => { const { year, genre } = getRomMagazineMeta(rom); return { year, genre, favorite: favorites.has(rom.file), played: played.has(rom.file) }; });
      const before = rearrange(zone, this.places.get(zone.system)!, shelfOrder(facts, key));
      if (!before) continue;
      moved = true;
      this.wall.fly(zone.system, before, instant || this.reduced.matches);
    }
    if (moved) this.dirty = true;
    return moved;
  }

  private pickSort(index: number): void {
    const sort = SORTS[index];
    if (!sort || this.state !== 'shelf') return;
    this.sortIndex = index;
    this.write(SORT_KEY, sort.key);
    this.hud.setSort(index, sort.label);
    this.setFocus(-1);
    const favorites = lobbyPrefs.favorites().length;
    this.hud.showHint(sort.key === 'favorite' && !favorites ? '還沒有最愛的遊戲；拿起卡帶按「加入最愛」就會排到前面' : sort.hint, 4);
    if (!this.sortShelves(false)) return;
    sfx.shuffle(1.1);
    // 回到這一區的最上面，看著它們排好。
    this.pan.y = this.zone!.max[1];
    this.clampPan();
    this.rig.retarget(this.shelfPose());
    void this.tween(1.9, () => undefined).then(() => this.shadows());
  }

  /** 玩過的遊戲：自己記的，加上大廳的最近玩過與回憶牆上的照片。 */
  private get played(): Set<string> {
    let own: unknown = [];
    try { own = JSON.parse(this.read(PLAYED_KEY) ?? '[]'); } catch { /* 從頭記起 */ }
    return new Set([...(Array.isArray(own) ? own.filter((file): file is string => typeof file === 'string') : []), ...lobbyPrefs.recents().map((entry) => entry.file), ...this.corner.photos.list.map((photo) => photo.file)]);
  }

  private halfView(distance: number): { w: number; h: number } {
    const h = Math.tan(THREE.MathUtils.degToRad(SHELF_FOV / 2)) * distance;
    return { h, w: h * this.aspect };
  }

  private clampPan(): void {
    const zone = this.zone!;
    this.pan.distance = THREE.MathUtils.clamp(this.pan.distance, 0.95, 5.4);
    const half = this.halfView(this.pan.distance);
    const limit = (value: number, min: number, max: number, room: number) => {
      const a = min + room, b = max - room;
      return a > b ? (min + max) / 2 : THREE.MathUtils.clamp(value, a, b);
    };
    this.pan.x = limit(this.pan.x, zone.min[0] - 0.05, zone.max[0] + 0.05, half.w);
    // 最上與最下一列都要能完整露出來，不被標題和主機列擋住。
    const { top, bottom } = this.hud.insets(), metres = half.h * 2 / this.frame.h;
    this.pan.y = limit(this.pan.y, zone.min[1] - 0.05 - bottom * metres, zone.max[1] + top * metres, half.h);
    // 卡帶不多時整區都看得到，別把一半畫面留給架子上面的磚牆。
    this.pan.y = Math.min(this.pan.y, SHELF.y0 + SHELF.rows * SHELF.rowPitch + 0.06 + top * metres - half.h);
  }

  /** 把架子往某個方向推（公尺）。 */
  private slide(x: number, y: number): void {
    this.pan.x += x;
    this.pan.y += y;
    this.clampPan();
    this.rig.retarget(this.shelfPose());
  }

  private search(query: string) {
    const recent = new Set([...lobbyPrefs.recents().map((entry) => entry.file), ...lobbyPrefs.favorites()]);
    const list = query
      ? rankSearchResults(romCatalog.map((rom) => ({ ...rom, systemLabel: SYSTEM_TITLES.get(detectRomSystem(rom)), displayName: getRomDisplayName(rom) })), query, 40)
      : [...recent].map((file) => romCatalog.find((rom) => rom.file === file)).filter((rom): rom is RomInfo => Boolean(rom)).slice(0, 20);
    return list.map((rom) => ({ file: rom.file, title: getRomDisplayName(rom), system: SYSTEM_TITLES.get(detectRomSystem(rom)) ?? '', cover: getRomCoverUrl(rom) }));
  }

  private openRom(file: string): void {
    const rom = romCatalog.find((item) => item.file === file);
    if (!rom) return;
    const system = detectRomSystem(rom);
    const index = this.roms.get(system)?.findIndex((item) => item.file === file) ?? -1;
    if (index < 0 || this.busy || (this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot')) return;
    this.openShelf(system, index);
    void this.pickUp(system, index);
  }

  // ===== 卡帶 =====

  private async pickUp(system: SystemKey, index: number): Promise<void> {
    if (this.state !== 'shelf') return;
    const rom = this.roms.get(system)![index];
    const flow = ++this.flow;
    this.state = 'card';
    this.pick = { system, index, rom };
    this.hero?.dispose();
    this.hero = this.wall.createHero(system, rom, undefined, this.room.studio());
    this.room.scene.add(this.hero.group);
    const slot = this.wall.slotTransform(system, index);
    this.hero.group.position.copy(slot.position);
    this.hero.group.scale.setScalar(slot.scale);
    this.wall.setLifted(system, null);
    this.wall.setHidden(system, index, true);
    this.heroSpin = 0;
    this.rig.parallax = 0;
    this.hud.setMode('card');
    this.showCard(this.pick);
    sfx.pick();
    this.showKeys();
    void this.rig.goTo(this.cardPose(), this.seconds(0.75));
    const from = this.hero.group.position.clone(), goal = this.heroGoal();
    await this.tween(0.75, (t) => {
      const e = easeOut(t);
      this.hero?.group.position.lerpVectors(from, goal.position, e);
      this.hero?.group.scale.setScalar(THREE.MathUtils.lerp(slot.scale, goal.scale, e));
    });
    if (flow !== this.flow) return;
    this.heroPhase = this.lastTick / 1000;
    this.heroFloats = true;
  }

  /** @param drawnText 從扭蛋裡轉到的才有：收集進度，並且多一顆「再轉一顆」。 */
  private showCard({ system, rom }: Pick, drawnText = ''): void {
    const meta = getRomMagazineMeta(rom), url = getRomCoverUrl(rom), large = largeCover(rom);
    // 會自己播示範的遊戲，卡片上直接看得到它動起來；封面已經在手上那片卡帶的標籤上。
    const channel = this.tv.channelOf(rom.file), { sample } = this;
    if (channel) void sample.tune(channel).then(() => this.tween(0.9, () => undefined)).then(() => { if (this.state === 'card' && sample.channel === channel) void sample.play(); });
    this.hud.showCard({
      title: getRomDisplayName(rom), system: SYSTEM_TITLES.get(system) ?? '', year: meta.year, genre: meta.genre, players: meta.players, note: drawnText,
      description: rom.description?.trim() || '這款遊戲還沒有中文簡介。', favorite: lobbyPrefs.isFavorite(rom.file),
      cover: large ? { ...large, crop: [0, 0, 1, 1] } : url ? { url, ...(this.wall.crops.get(rom.file) ?? { aspect: 0.75, crop: [0, 0, 1, 1] }) } : null,
      demo: channel ? sample.canvas : null,
    });
  }

  // ===== 盒子和說明書 =====

  /** 把圖先送進顯示卡。 */
  private upload(what: THREE.Object3D): void {
    what.traverse((node) => { const map = node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial ? node.material.map : null; if (map) this.renderer.initTexture(map); });
  }

  /** 手上的卡帶換成它的盒子。 */
  private async openBox(): Promise<void> {
    const { hero, pick, flow } = this;
    // 資訊卡比卡帶先出現；按得早的話，等卡帶飛到手上再換。
    for (let waited = 0; waited < 30 && !this.heroFloats && flow === this.flow; waited++) await this.tween(0.05, () => undefined);
    if (flow !== this.flow || this.state !== 'card' || !hero || !pick || !this.heroFloats || this.box.open) return;
    this.heroFloats = false;
    const { group, size } = hero, big = group.scale.x, centre = group.position.clone().add(new THREE.Vector3(0, size.y * big / 2, 0)), { rom, system } = pick;
    // 盒子封面常常已經下載過了；網路慢的話不等，先用片名代替。
    const [cover, picture] = await Promise.all([Promise.race([this.boxCover(rom), new Promise<null>((resolve) => { setTimeout(resolve, 1500, null); })]), this.lastPicture(rom.file)]);
    if (flow !== this.flow || this.state !== 'card' || this.hero !== hero) { picture?.close(); return; }
    this.hud.tuckCard(true);
    void this.tween(0.22, (t) => { group.scale.setScalar(big * (1 - ease(t) * 0.98)); group.position.copy(centre).y -= size.y * group.scale.x / 2; group.visible = t < 1; });
    const meta = getRomMagazineMeta(rom), photos = this.corner.photos.list.filter(({ file }) => file === rom.file), recent = lobbyPrefs.recents().find(({ file }) => file === rom.file);
    const played = joinPlayed(playLog.of(rom.file), photos.length ? { seconds: photos.reduce((sum, photo) => sum + photo.seconds, 0), at: photos[0].at } : null, recent && { seconds: 0, at: recent.at });
    await this.box.show({
      facts: {
        ...played, file: rom.file, title: shortTitle(rom), system, systemTitle: SYSTEM_TITLES.get(system) ?? '', year: meta.year, genre: meta.genre, players: meta.players,
        description: rom.description?.trim() || '這款遊戲還沒有中文簡介。', favorite: lobbyPrefs.isFavorite(rom.file), pictured: Boolean(picture), touch: this.touch, keys: inputBindings.layout(padLook(system).layout),
      },
      accent: LABEL_ACCENT[system], cover, picture,
    }, centre);
  }

  private async boxCover(rom: RomInfo): Promise<BoxCover | null> {
    const large = largeCover(rom), url = large?.url ?? getRomCoverUrl(rom);
    if (!url) return null;
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { return null; }
    const { aspect, crop } = large ? { aspect: large.aspect, crop: [0, 0, 1, 1] as BoxCover['crop'] } : this.wall.crops.get(rom.file) ?? { aspect: image.width / image.height, crop: [0, 0, 1, 1] as BoxCover['crop'] };
    return { image, aspect, crop };
  }

  /** 上次離開時的畫面。 */
  private async lastPicture(file: string): Promise<ImageBitmap | null> {
    const photo = this.corner.photos.list.find((item) => item.file === file);
    return photo ? createImageBitmap(new Blob([photo.bytes], { type: photo.type })).catch(() => null) : null;
  }

  /** 盒子收好了，卡帶回到手上。 */
  private async closeBox(): Promise<void> {
    const { hero, flow } = this;
    if (this.state !== 'card' || !hero) return;
    const goal = this.heroGoal(), { group } = hero;
    this.hud.tuckCard(false);
    this.showKeys();
    group.visible = true;
    group.rotation.y = this.heroSpin = 0;
    await this.tween(0.3, (t) => { const e = Math.max(0.02, easeOut(t)); group.scale.setScalar(goal.scale * e); group.position.copy(goal.position).y += hero.size.y * goal.scale * (1 - e) / 2; });
    if (flow !== this.flow || this.hero !== hero) return;
    this.heroPhase = this.lastTick / 1000;
    this.heroFloats = true;
    this.placeHero();
  }

  /** 拿在手上的位置：桌機在畫面左側，手機在上半部。 */
  private heroGoal(): { position: THREE.Vector3; scale: number } {
    const { position, target, fov } = this.cardPose();
    const forward = target.clone().sub(position).normalize();
    const right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward);
    const distance = 1.0;
    const h = Math.tan(THREE.MathUtils.degToRad(fov / 2)) * distance * 2, w = h * this.aspect;
    const wide = this.aspect >= 0.95;
    const size = this.hero!.size;
    const scale = Math.min((wide ? w * 0.36 : w * 0.72) / size.x, (wide ? h * 0.56 : h * 0.3) / size.y);
    const centre = position.clone().addScaledVector(forward, distance)
      .addScaledVector(right, wide ? -w * 0.2 : 0).addScaledVector(up, wide ? 0 : h * 0.21);
    return { position: centre.addScaledVector(up, -size.y * scale / 2), scale };
  }

  private placeHero(): void {
    if (!this.hero || !this.heroFloats) return;
    const goal = this.heroGoal();
    this.hero.group.position.copy(goal.position);
    this.hero.group.scale.setScalar(goal.scale);
  }

  /** 把插卡口湊到嘴邊，從左吹到右，再補一口，敲兩下轉回來。時間表在 cart-blow.ts。 */
  private async blow(): Promise<void> {
    if (!this.hero || this.state !== 'card' || !this.heroFloats) return;
    const { hero, flow, rig } = this, { group, slot } = hero;
    const alive = () => this.flow === flow && this.state === 'card' && this.hero === hero;
    if (this.reduced.matches) {
      sfx.blow();
      if (slot) { slot.face.clean = true; slot.face.paint(blowPose(0).look); }
      this.hud.announce('灰塵清掉了');
      this.dirty = true;
      return;
    }
    this.heroFloats = false;
    // 先轉向自己、再往上翻，翻過來才不會歪一邊。
    group.rotation.order = 'YXZ';
    const base = group.position.clone(), start = group.rotation.y, scale = group.scale.x, wide = this.aspect >= 0.95;
    const eye = rig.camera.position.clone(), toward = eye.clone().sub(base).normalize();
    const right = new THREE.Vector3().crossVectors(THREE.Object3D.DEFAULT_UP, toward).normalize(), up = new THREE.Vector3().crossVectors(toward, right);
    const facing = Math.atan2(eye.x - base.x, eye.z - base.z), half = new THREE.Vector3(0, hero.size.y * scale / 2, 0), hinge = new THREE.Vector3();
    const width = hero.size.x * scale, reach = wide ? 0.27 : 0.17;
    const dirt = slot && !slot.face.clean ? 1 : 0.25;
    this.dust.light('#e6d9c4', 0.35 + 0.3 * this.room.lighting.mood.exposure);
    const puff = (sweep: number, force: number, amount: number) => {
      group.updateMatrixWorld();
      const mouth = group.localToWorld(new THREE.Vector3(slot?.x ?? 0, 0.001, slot?.z ?? 0));
      const lips = eye.clone().addScaledVector(toward, -0.3).addScaledVector(up, -0.2).addScaledVector(right, mouth.clone().sub(eye).dot(right) * 0.55);
      this.dust.blow({ mouth, right, up, toward, lips, sweep, force, dirt: amount * dirt, width: (slot?.width ?? hero.size.x * 0.8) * scale, height: (slot?.height ?? 0.01) * scale });
    };
    // 到了時間就做一次的事：聲音、灰塵、震動。
    const cues: Array<[at: number, run: () => void]> = [
      [0, () => sfx.pick()],
      [BLOW.inhale - 0.4, () => sfx.inhale()],
      [BLOW.first[0], () => { sfx.blow(1.0, 0.85); puff(0.82, 0.8, 1); thump(30); }],
      [BLOW.second[0], () => { sfx.blow(0.55, 1); puff(-0.42, 1.05, 0.45); thump(22); }],
      ...BLOW.taps.map((at): [number, () => void] => [at, () => { sfx.tap(); thump(10); }]),
      [BLOW.back, () => { if (slot) slot.face.clean = true; this.hud.announce('灰塵清掉了'); }],
    ];
    await this.tween(BLOW.end, (t) => {
      if (!alive()) return;
      const s = t * BLOW.end, p = blowPose(s);
      while (cues.length && s >= cues[0][0]) cues.shift()![1]();
      slot?.face.paint(p.look);
      const shake = p.force * 0.0011;
      group.rotation.set(-1.44 * p.turned - 0.17 * p.tip + 0.05 * p.pushed - 0.035 * p.knock, THREE.MathUtils.lerp(start, facing, p.turned) * (s < BLOW.back ? 1 : p.turned) + p.yaw * 0.13, 0.02 * p.yaw + 0.012 * p.knock);
      // 原點在卡帶底部；繞著中心轉才不會甩出畫面。
      hinge.copy(half).applyEuler(group.rotation);
      group.position.copy(base).add(half).sub(hinge)
        .addScaledVector(toward, p.near * reach - p.pushed * 0.012)
        .addScaledVector(right, p.slide * width * 0.05 + Math.sin(s * 83) * shake)
        .addScaledVector(up, Math.sin(s * 97) * shake - p.knock * 0.011 - p.turned * 0.006);
    });
    if (!alive()) return;
    this.heroSpin = 0;
    this.heroPhase = this.lastTick / 1000;
    this.heroFloats = true;
    this.placeHero();
  }

  private async putBack(): Promise<void> {
    if (this.state !== 'card' || !this.pick || !this.hero || this.box.open) return;
    const { pick, hero } = this;
    const flow = ++this.flow;
    this.heroFloats = false;
    if (this.drawn) {
      // 從扭蛋裡來的：走到它在架上的位置放好，順便認得它住哪裡。
      this.drawn = false;
      this.pick = this.hero = null;
      this.state = 'room';
      this.openShelf(pick.system, pick.index);
      await this.flyHome(hero, pick);
      sfx.pick();
      return;
    }
    this.state = 'shelf';
    this.hud.setMode('shelf');
    this.hud.setActiveConsole(pick.system);
    this.titleShelf(pick.system);
    this.rig.parallax = this.touch ? 0 : 0.05;
    this.focus = pick.index;
    this.showKeys();
    this.pick = this.hero = null;
    void this.rig.goTo(this.shelfPose(), this.seconds(0.7));
    await this.flyHome(hero, pick);
    sfx.pick();
    if (flow === this.flow) this.view.focus({ preventScroll: true });
  }

  private async flyHome(hero: HeroCart, pick: Pick): Promise<void> {
    const slot = this.wall.slotTransform(pick.system, pick.index);
    const { group } = hero;
    const from = group.position.clone(), turn = group.quaternion.clone(), size = group.scale.x;
    await this.tween(0.6, (t) => {
      const e = ease(t);
      group.position.lerpVectors(from, slot.position, e);
      group.quaternion.slerpQuaternions(turn, slot.quaternion, e);
      group.scale.setScalar(THREE.MathUtils.lerp(size, slot.scale, e));
    });
    hero.dispose();
    this.wall.setHidden(pick.system, pick.index, false);
  }

  // ===== 插卡與遊戲 =====

  private async insert(handheld: boolean): Promise<void> {
    if (this.state !== 'card' || !this.pick || !this.hero || this.box.open) return;
    const { pick, hero } = this;
    const flow = ++this.flow;
    if (opensOwnAudio(pick.system)) prepareAudio(); // 插卡動畫要好幾秒，等它演完才開就來不及了。
    this.drawn = false;
    this.state = 'insert';
    this.heroFloats = false;
    this.wantHandheld = handheld;
    this.console = CART_MODEL[pick.system];
    this.tv.rest();
    this.sample.stop();
    this.hud.setMode('busy');
    this.hud.setKeys([]);
    this.view.focus({ preventScroll: true });

    const anchor = this.room.anchors[this.console];
    const box = anchor?.box;
    const at = anchor?.slot ? new THREE.Vector3(...anchor.slot.pos)
      : box ? new THREE.Vector3((box.min[0] + box.max[0]) / 2, box.max[1], (box.min[2] + box.max[2]) / 2) : this.room.tv.center.clone();
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(-THREE.MathUtils.degToRad(anchor?.slot?.tiltDeg ?? 0), THREE.MathUtils.degToRad(anchor?.rotY ?? 0), 0, 'YXZ'));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(turn);
    const scale = cartScale(pick.system);
    const lift = anchor?.slot?.maxLift;
    const above = at.clone().addScaledVector(up, lift ?? hero.size.y * scale * 1.35);
    // 街機的卡槽在操作台下方：上方空間有限，要從正面滑進去再往下插。
    const front = new THREE.Vector3(0, 0, 1).applyEuler(new THREE.Euler(0, THREE.MathUtils.degToRad(anchor?.rotY ?? 0), 0));
    const approach = lift ? above.clone().addScaledVector(front, 0.42) : above;
    this.exitPath = { above, approach, seat: at.clone() };

    const { group } = hero, view = this.consolePose(at);
    // 從房間另一頭過來時走久一點，鏡頭才不會用甩的。
    const travel = THREE.MathUtils.clamp(0.75 + Math.max(group.position.distanceTo(approach), this.rig.camera.position.distanceTo(view.position)) * 0.13, 1.15, 1.8);
    void this.rig.goTo(view, this.seconds(travel));
    const from = group.position.clone(), fromTurn = group.quaternion.clone(), fromScale = group.scale.x;
    const middle = from.clone().lerp(approach, 0.5).add(new THREE.Vector3(0, 0.4, 0.35));
    await this.tween(travel, (t) => {
      const e = ease(t);
      group.position.copy(from).multiplyScalar((1 - e) ** 2).addScaledVector(middle, 2 * e * (1 - e)).addScaledVector(approach, e * e);
      group.quaternion.slerpQuaternions(fromTurn, turn, e);
      group.scale.setScalar(THREE.MathUtils.lerp(fromScale, scale, e));
    });
    if (flow !== this.flow) return;
    if (lift) await this.tween(0.34, (t) => { group.position.lerpVectors(approach, above, ease(t)); });
    if (flow !== this.flow) return;
    sfx.insert();
    await this.tween(0.26, (t) => { group.position.lerpVectors(above, at, t * t); });
    if (flow !== this.flow) return;
    thump();
    this.renderer.shadowMap.needsUpdate = true;
    this.powerOn();
    await this.tween(0.22, () => undefined);
    if (flow === this.flow) await this.load(pick, flow);
  }

  private powerOn(instant = false): void {
    this.room.setLed(this.console, true);
    this.active = this.room.screenOf(this.console);
    // 掌機的液晶不會照亮房間，改開一盞閱讀燈。
    if (this.onHandheld) this.room.lighting.aimLamp(this.active.center, this.active.normal);
    else this.room.lighting.aimTv(this.active.center, this.active.normal);
    if (this.active !== this.room.tv) { this.room.tv.setOsd(''); this.room.tv.setPower(false); }
    this.active.setSource(null, 4 / 3);
    this.active.setSignal(false, true);
    this.active.setPower(instant, true);
    if (instant) return;
    this.active.setPower(true);
    sfx.power();
  }

  private async load(pick: Pick, flow: number): Promise<void> {
    this.state = 'loading';
    this.loadingSince = performance.now();
    void this.rig.goTo(this.playPose(), this.seconds(1.5));
    this.active.setOsd(getRomDisplayName(pick.rom), '讀取卡帶中');
    if (this.active === this.room.arcade) { this.room.setMarquee(0, shortTitle(pick.rom), '#e8375f'); this.dirty = true; }
    this.hud.announce(`正在讀取 ${getRomDisplayName(pick.rom)}`);
    await loadRomFromServer(pick.rom.file);
    if (flow !== this.flow || this.state !== 'loading') return;
    // 載入流程結束仍沒有進到遊戲，代表失敗或被取消；原流程已顯示原因。
    await new Promise((r) => setTimeout(r, 600));
    if (flow === this.flow && this.state === 'loading' && !this.playing) void this.eject();
  }

  /** 原本的載入／返回流程改變 body 狀態後，3D 房間跟著切換。 */
  private syncGameState(): void {
    void this.witness();
    if (this.classicSelected) { if (this.playing) this.relayFromClassic(); return; }
    if (this.playing) {
      if (this.state !== 'play') this.enterPlay();
      else this.applyHandheld();
    } else if (this.state === 'play') {
      void this.eject();
    }
  }

  /** 玩遊戲時記下時間和畫面；玩完換成遊戲幣，最後的畫面貼上回憶牆。 */
  private async witness(): Promise<void> {
    if (this.playing) { if (!this.diary.writing) { this.earned = { ...NOTHING }; this.diary.start(); } return; }
    if (!this.diary.writing) return;
    const { earned } = this;
    await this.settleSession(await this.diary.stop());
    const { coins, prize, seconds, picture } = earned, { short } = this.corner;
    if (!coins && !prize && !picture) return;
    // 等卡帶拔出來、飛回架上再告訴他。
    window.setTimeout(() => {
      if (this.suspended || (this.state !== 'shelf' && this.state !== 'room' && this.state !== 'spot')) return;
      const played = `玩了 ${playedText(seconds)}`;
      if (prize) this.hud.showSouvenir(picture, '今天的小挑戰完成了！', `得到 ${coins + prize} 枚遊戲幣，${prize > PRIZE ? '集點卡也集滿了' : '集點卡蓋了一格'}`, () => this.hud.openDaily());
      else this.hud.showSouvenir(picture, coins ? `得到 ${coins} 枚遊戲幣` : '貼上回憶牆了',
        coins ? picture ? `${played}，照片貼上回憶牆了` : played : `${played}，再玩 ${short} 分鐘多一枚遊戲幣`, () => this.openPlace('corner'));
      if (coins || prize) sfx.coin(); else sfx.photo();
    }, 2300);
  }

  private async settleSession(session: Session): Promise<void> {
    const { earned } = this;
    earned.prize += this.daily.settle(session.file, session.seconds);
    if (session.file) this.write(PLAYED_KEY, JSON.stringify([...this.played, session.file]));
    const { coins, picture } = await this.corner.remember(session);
    earned.seconds += session.seconds;
    earned.coins += coins;
    earned.picture = picture ?? earned.picture;
  }

  private enterPlay(): void {
    // 從裝置讀取的 ROM 沒有經過插卡動畫，直接開電視。
    const direct = this.state !== 'loading';
    if (direct) {
      this.flow++;
      this.discardHero();
      const core = isNativeCoreActive() ? runtime.nes?.getCoreType() : null;
      this.console = document.body.classList.contains('arcade-mode') ? 'arcade' : core === 'gb' || core === 'gg' ? core : '';
      this.powerOn(this.handheld);
    }
    this.state = 'play';
    this.rig.yawLimit = this.rig.pitchLimit = this.rig.parallax = 0;
    this.rig.yaw = this.rig.pitch = 0;
    this.music.hold(true);
    this.hud.setMode('busy');
    this.nextScreenPoll = 0;
    if (this.suspended) return;
    this.options.onPlay();
    if (!this.handheld) void this.settle(direct);
  }

  /** 原本用掌機介面玩到一半，換到房間裡的電視繼續。 */
  private returnToGame(): void {
    this.root.hidden = true;
    this.root.style.opacity = '0';
    this.handheld = true;
    this.wantHandheld = false;
    this.enterPlay();
    this.hud.setMode('play');
    this.applyHandheld();
  }

  /**
   * 從整個房間過渡到遊戲版面。手機上鏡頭會先對準螢幕框的位置，同時把房間的邊緣收進去、露出原本的按鍵，
   * 最後才真的換版面；因為鏡頭始終以整個視窗計算，換的那一刻畫面完全一樣。
   */
  private async settle(direct: boolean): Promise<void> {
    if (document.body.classList.contains('desktop-ui')) {
      this.dock();
      this.resize();
      if (direct) void this.rig.goTo(this.playPose(), this.seconds(1.4));
      this.hud.setMode('play');
      this.applyHandheld();
      if (!this.handheld) this.hud.showHint('F8 切換掌機模式，M 開選單，Esc 退出卡帶', 6);
      return;
    }
    const turn = ++this.morph;
    this.settling = true;
    // 按鍵的版面在遊戲開始後才定位。
    await this.tween(0.12, () => {});
    if (turn !== this.morph) return;
    this.dock();
    const { stage } = this;
    if (stage && !this.wantHandheld) {
      const seconds = this.seconds(0.75);
      this.clip(null, stage, seconds);
      await this.rig.goTo(this.playPose(), seconds);
      if (turn !== this.morph) return;
    }
    this.settling = false;
    this.hud.setMode('play');
    if (!this.wantHandheld) {
      this.dock();
      this.resize();
      this.root.style.clipPath = this.root.style.transition = '';
    }
    this.applyHandheld();
    if (!this.handheld) this.hud.showHint('點一下畫面會出現控制列', 4);
  }

  /** 把 3D 圖層的可見範圍從一塊慢慢變成另一塊（null 是整個畫面）。 */
  private clip(from: Rect | null, to: Rect | null, seconds: number): void {
    const { style } = this.root;
    const inset = (rect: Rect | null) => (rect ? `inset(${rect.y}px ${window.innerWidth - rect.x - rect.w}px ${window.innerHeight - rect.y - rect.h}px ${rect.x}px)` : 'inset(0px 0px 0px 0px)');
    style.transition = 'none';
    style.clipPath = inset(from);
    void this.root.offsetWidth;
    style.transition = `clip-path ${seconds}s cubic-bezier(0.45, 0, 0.2, 1)`;
    style.clipPath = inset(to);
  }

  toggleHandheld(): void {
    if (this.settling) return;
    this.wantHandheld = !this.wantHandheld;
    sfx.switch();
    this.applyHandheld();
  }

  /** 掌機模式就是原本的畫面：只把 3D 圖層收起來，不動任何原有元素。 */
  private applyHandheld(): void {
    if (this.state !== 'play' || this.settling) return;
    const cramped = !document.body.classList.contains('desktop-ui') && !this.dockRect();
    const next = this.wantHandheld || cramped;
    if (next === this.handheld) { if (!next) this.dock(); return; }
    this.handheld = next;
    document.body.classList.toggle('room3d-handheld', next);
    document.body.classList.toggle('room3d-live', !next);
    void (next ? this.becomeHandheld() : this.becomeRoom());
  }

  /** 鏡頭推近到 3D 裡的遊戲畫面和原本的畫面重疊，再淡出 3D 圖層。 */
  private async becomeHandheld(): Promise<void> {
    const turn = ++this.morph, { style } = this.root;
    const goal = this.root.hidden ? null : this.matchPose();
    if (goal) {
      void this.blendAspect(1, 0.5);
      await this.rig.goTo(goal, this.seconds(0.5));
    }
    if (turn !== this.morph) return;
    style.transition = 'opacity 0.24s linear';
    style.opacity = '0';
    await new Promise((resolve) => setTimeout(resolve, 260));
    if (turn !== this.morph) return;
    this.root.hidden = true;
    this.clock.stop();
    style.clipPath = '';
  }

  /** 反過來：先在同樣的位置淡入 3D，再往後退到看得見電視。 */
  private async becomeRoom(): Promise<void> {
    const turn = ++this.morph, { style } = this.root;
    this.root.hidden = false;
    this.dock();
    this.resize();
    const from = this.matchPose();
    void this.rig.goTo(from ?? this.playPose(), 0);
    this.blend = from ? 1 : 0;
    this.showSource();
    this.nextScreenPoll = 0;
    this.clock.start();
    // 等電視上真的有畫面再淡入。
    await new Promise((resolve) => setTimeout(resolve, 90));
    if (turn !== this.morph) return;
    style.transition = 'opacity 0.2s linear';
    style.opacity = '1';
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (turn !== this.morph) return;
    style.transition = style.opacity = '';
    if (!from) return;
    void this.blendAspect(0, 0.7);
    await this.rig.goTo(this.playPose(), this.seconds(0.7));
  }

  private cycleView(): void {
    this.viewIndex = (this.viewIndex + 1) % 3;
    this.write(VIEW_KEY, String(this.viewIndex));
    this.hud.showHint((this.onHandheld ? ['只看螢幕', '拿在手上', '放在桌上'] : ['貼近電視', '標準距離', '坐在沙發上'])[this.viewIndex], 1.6);
    void this.rig.goTo(this.playPose(), this.seconds(0.9));
  }

  private discardHero(): void {
    this.box.drop();
    this.hero?.dispose();
    if (this.pick) this.wall.setHidden(this.pick.system, this.pick.index, false);
    this.hero = this.pick = null;
    this.heroFloats = false;
  }

  /** 退出卡帶：關電視、拔卡、放回架上。 */
  private async eject(): Promise<void> {
    const flow = ++this.flow;
    const { hero, pick } = this;
    this.state = 'eject';
    this.morph++;
    this.blend = 0;
    this.handheld = this.wantHandheld = this.settling = false;
    document.body.classList.remove('room3d-handheld');
    const { style } = this.root, from = this.docked ? this.stage : null, hidden = this.root.hidden || style.opacity === '0';
    if (!this.classicSelected) { this.root.hidden = false; document.body.classList.add('room3d-live'); }
    this.clock.follow(window);
    this.dock();
    this.resize();
    // 從遊戲版面放大回整個房間；原本是掌機模式的話就淡入。
    style.transition = 'none';
    style.clipPath = '';
    style.opacity = hidden ? '0' : '';
    void this.root.offsetWidth;
    if (hidden) { style.transition = 'opacity 0.35s linear'; style.opacity = '1'; } else if (from) this.clip(from, null, this.seconds(0.6));
    window.setTimeout(() => { if (flow === this.flow) style.clipPath = style.opacity = style.transition = ''; }, 700);
    this.hud.setMode('busy');
    this.active.setOsd('');
    this.active.setSource(null, 4 / 3);
    this.active.setSignal(false, true);
    this.active.setPower(false);
    sfx.off();
    this.room.setLed(this.console, false);
    if (this.suspended) { this.discardHero(); this.enterRoomState(); return; }
    this.clock.start();
    if (hero && pick) {
      this.zone = this.zones.find((zone) => zone.system === pick.system) ?? null;
      const from = hero.group.position.clone();
      void this.rig.goTo(this.consolePose(from), this.seconds(0.9));
      await this.tween(0.85, () => undefined);
      if (flow !== this.flow) return;
      sfx.eject();
      const { above, approach, seat } = this.exitPath;
      await this.tween(0.28, (t) => { hero.group.position.lerpVectors(seat, above, easeOut(t)); });
      if (above !== approach) await this.tween(0.3, (t) => { hero.group.position.lerpVectors(above, approach, ease(t)); });
      if (flow !== this.flow) return;
      this.pick = this.hero = null;
      this.pipeline.releaseFrozen();
      this.state = 'room';
      this.openShelf(pick.system, pick.index);
      await this.flyHome(hero, pick);
      this.renderer.shadowMap.needsUpdate = true;
    } else {
      this.pipeline.releaseFrozen();
      void this.rig.goTo(this.roomPose(), this.seconds(1.2));
      this.enterRoomState();
    }
    this.showAttract();
    this.view.focus({ preventScroll: true });
  }

  /** 使用者已改用雜誌大廳；遊戲結束後不要自己跳回 3D。 */
  classicSelected = false;

  // ===== 電視 =====

  /** 沒有遊戲時，電視播 FC 遊戲自己的示範（見 tv.ts）。 */
  private showAttract(): void {
    if (this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot') return;
    if (this.active !== this.room.tv) {
      this.active = this.room.tv;
      this.room.lighting.aimTv(this.active.center, this.active.normal);
    }
    if (this.room.arcade && !this.arcades.playing('arcade')) {
      this.room.arcade.setPower(true);
      this.room.arcade.setOsd('INSERT COIN', 'FREE PLAY');
    }
    this.room.tv.setPower(true);
    this.tv.show();
    this.nextScreenPoll = 0;
  }

  private pollScreen(now: number): void {
    if (now < this.nextScreenPoll) return;
    this.nextScreenPoll = now + 400;
    if (this.state === 'play') {
      // 原本的版面會在載入後才定位完成，跟著它調整 3D 電視的高度。
      if (this.docked && !this.settling && !this.handheld) {
        const next = this.dockRect(), { stage } = this;
        if (!next || !stage || next.x !== stage.x || next.y !== stage.y || next.w !== stage.w || next.h !== stage.h) { this.applyHandheld(); this.resized = true; }
      }
      if (emulatorNeedsTap()) {
        if (!this.wantHandheld) { this.wantHandheld = true; this.applyHandheld(); showToast('請點一下畫面開始遊戲，之後可再切回 3D'); }
        return;
      }
      const found = this.showSource();
      if (!found) return;
      this.active.setOsd('');
      this.active.setSignal(true);
      this.clock.follow(found.view);
      this.relayKeys(found.view);
    } else if (this.state === 'room' || this.state === 'shelf' || this.state === 'spot' || this.state === 'card') {
      this.tv.show();
    }
  }

  /** 遊戲畫面的平均色 → 照在房間的光。 */
  private sampleTone(now: number, canvas: HTMLCanvasElement | null): void {
    if (now < this.nextToneSample) return;
    this.nextToneSample = now + 160;
    if (!canvas) { this.toneTarget.setRGB(0.1, 0.16, 0.34); return; }
    try {
      this.toneProbe.drawImage(canvas, 0, 0, 4, 4);
      const data = this.toneProbe.getImageData(0, 0, 4, 4).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < 64; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; }
      const f = 1 / (16 * 255);
      // 往平均亮度靠攏：全黑或全白的畫面只讓房間稍微變暗、變亮。
      const even = (value: number) => 0.09 + (value * f) ** 2 * 0.5;
      this.toneTarget.setRGB(even(r), even(g), even(b));
    } catch {
      this.toneTarget.setRGB(0.12, 0.16, 0.26);
    }
  }

  /** 模擬器剛畫好一張：立刻送進電視的貼圖。 */
  private onFrame(canvas: HTMLCanvasElement): void {
    if (this.root.hidden || this.active.canvas !== canvas) return;
    this.active.refresh();
    this.renderer.initTexture(this.active.gameTexture);
    // 取色要等顯示卡把手上的事做完，用不到的時候就不要取。
    if (this.tvLeads) this.sampleTone(performance.now(), canvas);
  }

  private mirrorLoading(): void {
    const status = document.getElementById('game-loading-status')?.textContent?.replace(/（\d+%）$|\s*\d+%$/, '') ?? '';
    const value = document.getElementById('game-loading-progress')?.getAttribute('aria-valuenow');
    // 小遊戲一下就讀完，按鈕不必閃一下。
    this.hud.offerCancel(canCancelLoad() && performance.now() - this.loadingSince > 900);
    this.active.setOsd(runtime.currentGameTitle || '讀取卡帶中', status, value ? Number(value) : null);
  }

  // ===== 每一幀 =====

  private tween(seconds: number, step: (t: number) => void): Promise<void> {
    return new Promise((resolve) => {
      this.tweens.push({ elapsed: 0, seconds: this.seconds(seconds), step, done: resolve });
    });
  }

  private tick(now: number): void {
    const { state } = this;
    // 沒有人操作時降低更新率；玩遊戲時一律全速。
    const resting = (this.pipeline.frozen || this.idling) && state !== 'play' && state !== 'loading';
    if (resting && !this.resized && now - this.lastDraw < 1000 / this.quality.idleFps - 4) return;
    this.lastDraw = now;
    // 改變繪圖尺寸會清空畫布，所以固定在重畫之前做，不會閃一下黑。
    if (this.resized) { this.resized = false; this.resize(); }
    const gap = now - this.lastTick;
    const dt = Math.min(0.1, gap / 1000);
    this.lastTick = now;
    const time = now / 1000;

    if (!this.handheld && !this.classicSelected) this.pad.update(getFirstGamepad(), now, this.playing);
    this.followTime(now);
    this.pollScreen(now);
    if (state === 'loading') this.mirrorLoading();

    let moving = this.tweens.length > 0;
    for (const tween of [...this.tweens]) {
      tween.elapsed += dt;
      const t = Math.min(1, tween.elapsed / tween.seconds);
      tween.step(t);
      if (t >= 1) { this.tweens.splice(this.tweens.indexOf(tween), 1); tween.done(); }
    }
    if (this.hero && this.heroFloats) {
      const { group } = this.hero;
      if (!this.pointers.size) this.heroSpin *= Math.exp(-dt * 2.2);
      group.rotation.y = this.heroSpin + (this.reduced.matches ? 0 : Math.sin((time - this.heroPhase) * 0.9) * 0.16);
      moving = true;
    }
    moving = this.box.update(dt, this.pointers.size > 0) || moving;
    // 走到書桌前，椅子讓到旁邊，不擋住螢幕和窗外。
    this.toys.rollChair((state === 'spot' && this.place === 'desk') || (state === 'room' && this.tall && STATIONS[this.stations.current].id === 'window'));
    moving = this.toys.update(dt) || moving;
    moving = this.corner.update(dt, this.pointers.size > 0, this.reduced.matches) || moving;
    if (state === 'room' && this.tall && this.stations.update(dt)) {
      this.rig.retarget(this.roomPose());
      this.hud.setStation(this.stations.current);
      moving = true;
    }
    moving = this.coast(dt) || moving;
    moving = this.gacha?.update(dt) || moving;
    this.runClock();
    moving = this.dust.update(dt) || moving;
    const panned = this.rig.update(dt);
    // 架子還在移動時，片名標籤跟著卡帶走。
    if (panned && state === 'shelf' && this.focus >= 0) this.placeTag();
    moving = panned || moving;
    moving = this.wall.update(dt) || moving;
    if (this.wall.flush()) this.dirty = true;
    for (const screen of this.room.screens) screen.update(dt, time);
    this.drawMonitor(now);
    if (state === 'insert' || state === 'loading' || state === 'play') { this.music.hold(true); this.ambience.hold(true); } else if (state !== 'eject') { this.music.hold(false); this.ambience.hold(false); }
    this.ambience.update(now, this.rig.camera);
    if (state === 'card' && !this.box.open) this.sample.step(now, 0.6);
    if (state === 'room' || state === 'spot' || state === 'shelf') this.arcades.update(now, this.sees, this.active === this.room.tv ? null : this.active);
    const fresh = this.tv.update(now, this.demoShare), { canvas } = this.active;
    // 示範畫面自己知道什麼時候換了一張；遊戲的畫布才需要另外盯著。
    const game = canvas === this.tv.canvas ? null : canvas;
    if (game !== (this.source?.canvas ?? null)) {
      this.source?.dispose();
      this.source = game ? new FrameSource(game, () => this.onFrame(game)) : null;
    }
    if (this.source) this.source.poll();
    else if (!canvas) this.sampleTone(now, null);
    else if (fresh) this.onFrame(canvas);
    const follows = this.tvLeads;
    // 約兩秒才跟上：場景換了房間會慢慢變色，畫面閃爍時不會跟著閃。
    if (follows) this.tone.lerp(this.toneTarget, 1 - Math.exp(-dt * 0.55)); else this.tone.copy(this.steady);

    const watched = state === 'room' || state === 'spot' || state === 'shelf' || state === 'card';
    const awake = this.quality.tier === 'high' || now - this.lastInput < 45_000;
    const breathing = Boolean(this.cat?.update(dt, watched)), falling = watched && awake && !this.reduced.matches && this.room.skyline.update(dt, this.rig.camera);
    const films = this.corner.play(dt, state === 'spot' && this.place === 'corner' && awake && !this.reduced.matches);
    const ambient = ((breathing || falling) && awake && !this.reduced.matches) || films;
    this.idling = ambient && !moving && !this.dirty;
    if (moving && this.place === 'cat' && now < this.petUntil) this.placePetTag();

    moving = this.softenRoom(dt) || moving;
    if (this.staleShadows && !moving) { this.staleShadows = false; this.renderer.shadowMap.needsUpdate = true; this.dirty = true; }
    if (moving || ambient || this.dirty) { this.stillFor = 0; this.dirty = false; this.pipeline.unfreeze(); } else this.stillFor += dt;
    const { scene, lighting } = this.room;
    const glow = this.active.power * (this.active.signal > 0 ? 1 : 0.35);
    if (this.onHandheld) this.lamp();
    else {
      lighting.tvLight.color.copy(follows ? this.tone : this.steady);
      lighting.tvLight.intensity = TV_LIGHT * (follows ? glow : 1);
    }
    if (!this.pipeline.frozen && this.stillFor > 0.25 && !this.blur) {
      this.pipeline.freeze(scene, this.rig.camera, follows ? (on) => {
        lighting.tvLight.color.setRGB(1, 1, 1);
        lighting.tvLight.intensity = on ? TV_LIGHT : 0;
      } : null);
    }
    if (this.pipeline.frozen) this.pipeline.renderFrozen(this.rig.camera, this.tint.copy(this.tone).multiplyScalar(follows ? glow : 0));
    else this.pipeline.renderLive(scene, this.rig.camera, !panned && this.blur === 1);

    const after = this.afterDraw;
    this.afterDraw = null;
    after?.();

    this.stats.frames++;
    if (this.pipeline.frozen) this.stats.frozen++;
    if (now - this.stats.since > 1000) {
      this.stats.fps = Math.round(this.stats.frames * 1000 / (now - this.stats.since));
      this.root.dataset.fps = String(this.stats.fps);
      this.root.dataset.frozen = String(this.stats.frozen);
      this.stats = { ...this.stats, frames: 0, frozen: 0, since: now };
    }
    if (!resting && !document.hidden && this.governor.sample(gap) !== null) this.resized = true;
  }

  /** 手上拿著東西端詳時，背後的房間慢慢失焦；要放回去或插卡時再變清楚。 */
  private softenRoom(dt: number): boolean {
    const held = this.state === 'card' && this.hero ? [...(this.box.open ? [this.box.root] : []), ...(this.hero.group.visible ? [this.hero.group] : []), this.dust.points] : this.corner.subject, goal = held ? 1 : 0;
    if (held) this.pipeline.setSubjects(held);
    if (this.blur === goal) return false;
    this.blur = goal ? Math.min(1, this.blur + dt / 0.5) : Math.max(0, this.blur - dt / 0.32);
    this.pipeline.focus = ease(this.blur);
    if (!this.blur) this.pipeline.setSubjects([]);
    return true;
  }

  /** 牆上的時鐘。手機只在畫面本來就在動時走秒針，靜止時每分鐘更新一次就好，比較省電。 */
  private runClock(): void {
    const moved = this.wallClock.update();
    if (moved === 'minute' || (moved === 'second' && this.quality.tier === 'high' && this.state === 'room')) this.dirty = true;
  }

  /** 架子的慣性滑動，以及靠近架子時把卡帶打亮。 */
  private coast(dt: number): boolean {
    const goal = this.state === 'shelf' || this.state === 'card' ? 1 : 0;
    const lit = this.browse !== goal;
    if (lit) {
      this.browse = goal > this.browse ? Math.min(1, this.browse + dt * 1.3) : Math.max(0, this.browse - dt * 1.3);
      this.wall.setBrowse(ease(this.browse));
    }
    const { glide } = this;
    if (this.state !== 'shelf' || this.pointers.size || Math.hypot(glide.x, glide.y) < 0.02) { if (!this.pointers.size) glide.x = glide.y = 0; return lit; }
    const { x, y } = this.pan;
    this.slide(glide.x * dt, glide.y * dt);
    // 撞到邊就停。
    if (this.pan.x === x) glide.x = 0;
    if (this.pan.y === y) glide.y = 0;
    const slow = Math.exp(-dt * 3.4);
    glide.x *= slow;
    glide.y *= slow;
    return true;
  }

  private shadows(): void {
    // 手機上重畫影子很貴，等東西停下來那一刻再畫就好。
    if (this.quality.tier === 'high') this.renderer.shadowMap.needsUpdate = true; else this.staleShadows = true;
    this.dirty = true;
  }

  /** 這台螢幕是不是在畫面裡、而且正面朝著鏡頭。 */
  private readonly sees = ({ center, normal }: CrtScreen): boolean => {
    const { camera } = this.rig, at = this.monitorAt.copy(center);
    if (at.clone().sub(camera.position).dot(normal) > 0) return false;
    at.project(camera);
    return at.z < 1 && Math.abs(at.x) < 1.15 && Math.abs(at.y) < 1.15;
  };

  /** 書桌螢幕看得到時才更新。 */
  private drawMonitor(now: number): void {
    const { monitor } = this.room;
    if (!monitor || this.state === 'play' || this.state === 'loading' || this.state === 'card') return;
    const at = this.monitorAt.set(-5.45, 1.08, 1.5).project(this.rig.camera);
    if (Math.abs(at.x) > 1.2 || Math.abs(at.y) > 1.2 || at.z > 1) return;
    monitor.update(this.music, now, this.place === 'desk' ? 24 : 12);
  }

  /** 換燈光：把現在的畫面留在上面慢慢淡掉，不會突然一閃。 */
  private melt(change: () => void): void {
    if (this.reduced.matches || this.root.hidden) { change(); return; }
    this.dirty = true;
    this.afterDraw = () => {
      const { veil, view } = this;
      veil.width = view.width;
      veil.height = view.height;
      veil.getContext('2d')!.drawImage(view, 0, 0);
      veil.style.transition = 'none';
      veil.style.opacity = '1';
      void veil.offsetWidth;
      change();
      this.afterDraw = () => {
        veil.style.transition = 'opacity 0.7s ease-in-out';
        veil.style.opacity = '0';
        window.setTimeout(() => { if (veil.style.opacity === '0') veil.width = veil.height = 0; }, 760);
      };
    };
  }

  private lamp(): void {
    const { tvLight } = this.room.lighting;
    tvLight.color.set('#ffe6c4');
    tvLight.intensity = LAMP_LIGHT * this.active.power;
  }

  /** 現在的燈光；選「跟著時間」時由時鐘決定。 */
  private get mood(): Mood {
    return MOODS[this.moodIndex] ?? MOODS.find((mood) => mood.key === moodAt(new Date()))!;
  }

  /** 換成另一種燈光：窗外的圖先到齊才換，畫面不會先黑一下。 */
  private async changeMood(index: number, silent = false): Promise<void> {
    const turn = ++this.moodTurn, next = MOODS[index] ?? MOODS.find((mood) => mood.key === moodAt(new Date()))!;
    await this.room.skyline.load(next.sky).catch(() => undefined);
    if (turn !== this.moodTurn) return;
    this.melt(() => { if (!silent) this.switches = {}; this.setMood(index, silent); });
  }

  /** 選了「跟著時間」：太陽下山時，房間的光也跟著換。 */
  private followTime(now: number): void {
    if (now < this.nextMoodCheck) return;
    this.nextMoodCheck = now + 20_000;
    this.daily.turnPage();
    if (this.state !== 'room') return;
    if (this.moodIndex === MOODS.length && this.mood.key !== this.moodShown) void this.changeMood(this.moodIndex, true);
    else if (this.atmosphere.weather === 'auto' && weatherAt(new Date()) !== this.weather) this.melt(() => this.setMood(this.moodIndex, true));
  }

  private setMood(index: number, silent = false): void {
    this.moodIndex = (index + MOODS.length + 1) % (MOODS.length + 1);
    const { mood } = this, choice = MOODS[this.moodIndex] ?? TIME_MOOD;
    this.moodShown = mood.key;
    this.steady.set(mood.tv);
    this.weather = this.atmosphere.weather === 'auto' ? weatherAt(new Date()) : this.atmosphere.weather;
    this.room.skyline.weather = this.weather;
    this.ambience.setWeather(this.weather);
    this.room.setMood(withSwitches(withWeather(mood, this.weather), this.switches, DESK_TINTS[this.deskTint]));
    this.wall.relight();
    this.cat?.relight();
    this.corner.relight();
    this.pipeline.exposure = mood.exposure;
    this.pipeline.setBloom(mood.bloom);
    this.hud.setMood(this.moodIndex, choice.label);
    this.pipeline.refreshBackdrop();
    this.dirty = true;
    if (silent) return;
    this.write(MOOD_KEY, choice.key);
    sfx.switch();
    this.hud.announce(`燈光：${choice.label}`);
  }

  // ===== 天氣與節日 =====

  private keepAtmosphere(): void { this.write(ATMOSPHERE_KEY, JSON.stringify(this.atmosphere)); }

  private showAtmosphere(): void { this.hud.setAtmosphere(WEATHER_CHOICES.indexOf(this.atmosphere.weather), this.season ? this.atmosphere.festive : null); }

  private pickWeather(index: number): void {
    this.atmosphere.weather = WEATHER_CHOICES[index] ?? 'auto';
    this.keepAtmosphere();
    this.showAtmosphere();
    this.melt(() => this.setMood(this.moodIndex, true));
    sfx.switch();
    this.hud.announce(`天氣：${['自動', '晴', '雨', '雪'][index]}`);
  }

  /** 節日布置的模型到了：配好材質，還沒掛上去。 */
  private dress(models: RoomModels | null): THREE.Object3D | null {
    return models && this.season && !this.room.dressed ? this.room.dress(models, DRESSINGS[this.season]) : null;
  }

  private async toggleFestive(): Promise<void> {
    const on = this.atmosphere.festive = !this.atmosphere.festive;
    this.keepAtmosphere();
    this.showAtmosphere();
    sfx.put();
    this.hud.announce(on ? '節日布置掛上了' : '節日布置收起來了');
    // 上次收起來了就沒有先下載，現在才拿。
    const fresh = on && !this.room.dressed ? this.dress(await RoomApp.dressing(true)) : null;
    if (fresh) await this.prepare(fresh);
    this.melt(() => { this.decorate(); this.setMood(this.moodIndex, true); });
    if (this.tall && this.state === 'room') void this.rig.goTo(this.roomPose(), this.seconds(0.9));
  }

  private decorate(): void {
    this.room.decorate(this.atmosphere.festive);
    this.stations.festive = this.room.dressed && this.atmosphere.festive ? this.season : null;
  }

  // ===== 操作 =====

  private rayFrom(event: { clientX: number; clientY: number }): THREE.Raycaster {
    const rect = this.view.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), this.rig.camera);
    return this.raycaster;
  }

  /** 指到什麼：卡帶、主機、電視或某台主機的架位。 */
  private target(event: { clientX: number; clientY: number }): { kind: 'drink'; spot: DrinkSpot } | { kind: 'recent'; index: number } | { kind: 'table'; index: number } | { kind: 'photo'; index: number } | { kind: 'toy'; index: number } | { kind: 'cart'; zone: ShelfZone; index: number } | { kind: 'object'; item: Pickable } | { kind: 'zone'; zone: ShelfZone } | null {
    const { ray } = this.rayFrom(event);
    if (this.place === 'vending') {
      const spot = this.toys.aim(ray);
      return spot ? { kind: 'drink', spot } : null;
    }
    if (this.place === 'corner') return this.corner.aim(ray);
    if (this.place === 'sofa') {
      const recent = this.recent.aim(ray);
      if (recent >= 0) return { kind: 'recent', index: recent };
      const index = this.toys.aimTable(ray);
      if (index >= 0) return { kind: 'table', index };
    }
    if (this.state === 'room' || this.state === 'spot') {
      let best: Pickable | null = null, nearest = Infinity;
      for (const item of this.room.pickables) {
        // 坐在沙發上時，沙發自己不算；看電視時視線會穿過茶几與沙發。
        if ((this.place === 'sofa' || this.place === 'tv') && item.id === 'sofa') continue;
        const hit = ray.intersectBox(item.box, new THREE.Vector3());
        const d = hit ? hit.distanceTo(ray.origin) : Infinity;
        if (d < nearest) { nearest = d; best = item; }
      }
      if (best) return { kind: 'object', item: best };
    }
    if (this.state === 'spot') return null;
    const at = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -(SHELF.z + 0.03)), new THREE.Vector3());
    if (!at) return null;
    const zones = this.zone && this.state === 'shelf' ? [this.zone, ...this.zones.filter((zone) => zone !== this.zone)] : this.zones;
    const zone = zones.find((item) => at.x > item.min[0] && at.x < item.max[0] && at.y > item.min[1] && at.y < item.max[1]);
    if (!zone) return null;
    if (this.state === 'shelf' && zone === this.zone) {
      const index = slotAt(zone, at.x, at.y);
      return index >= 0 ? { kind: 'cart', zone, index } : null;
    }
    return { kind: 'zone', zone };
  }

  private hover(event: PointerEvent | null): void {
    if (this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot') return;
    if (performance.now() < this.petUntil) return;
    const hit = event && !this.toys.held && !this.busy && !this.corner.holding ? this.target(event) : null;
    this.view.classList.toggle('is-hot', Boolean(hit));
    if (!hit || !event) {
      this.hud.showTag(null);
      if (this.zone) this.setFocus(-1);
      return;
    }
    if (hit.kind === 'cart') { this.setFocus(hit.index); return; }
    const rect = this.view.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top - 18;
    if (hit.kind === 'drink') { this.hud.showTag(hit.spot.name, x, y, `$${hit.spot.price}`); return; }
    if (hit.kind === 'recent') { const { game } = this.recent.items[hit.index]; this.hud.showTag(getRomDisplayName(game.rom), x, y, `${sinceText(game.at)}玩過，點一下繼續`); return; }
    if (hit.kind === 'table') { this.hud.showTag(this.toys.nameOnTable(hit.index), x, y, '點一下拿起來'); return; }
    if (hit.kind === 'photo' || hit.kind === 'toy') {
      const [name, detail] = this.corner.tag(hit.kind, hit.index);
      this.hud.showTag(name, x, y, detail);
      if (hit.kind === 'photo') this.corner.glance(hit.index);
      return;
    }
    const system = hit.kind === 'zone' ? hit.zone.system : hit.item.system;
    if (!system) {
      const tag = this.tagOf((hit as { item: Pickable }).item.id);
      if (tag) this.hud.showTag(tag[0], x, y, tag[1]); else this.hud.showTag(null);
      return;
    }
    const demo = hit.kind === 'object' ? this.arcades.playing(hit.item.id) : null;
    if (demo) this.hud.showTag(getRomDisplayName(demo), x, y, this.atArcade ? '點一下玩這款' : '走近一點看'); else this.hud.showTag(SYSTEM_TITLES.get(system) ?? '', x, y, `${this.roms.get(system)?.length ?? 0} 款遊戲`);
  }

  /** 已經站在三台街機前面，畫面看得清楚。 */
  private get atArcade(): boolean { return this.place === 'arcade' || (this.tall && this.state === 'room' && STATIONS[this.stations.current].id === 'arcade'); }

  /** 滑鼠指到時的說明；已經站在它前面就不必再寫。 */
  private tagOf(id: string): [string, string] | null {
    if (id === 'festive') return this.season && DRESSINGS[this.season].tag;
    if (id === 'tv') return this.place === 'tv' ? null : [this.tv.rom ? getRomDisplayName(this.tv.rom) : '電視', '走近電視，可以轉台'];
    return (id === 'monitor' && this.place === 'desk') || (id === 'cat' && this.place === 'cat') ? null : TAGS[id] ?? null;
  }

  private setFocus(index: number): void {
    if (!this.zone) return;
    if (index !== this.focus) {
      this.focus = index;
      this.wall.setLifted(this.zone.system, index);
      if (index >= 0) sfx.hover();
    }
    this.placeTag();
  }

  /** 街機在房間的另一邊，從這裡直接走過去；直向手機左右滑就會經過，不另外放按鈕。 */
  private titleShelf(system: SystemKey): void {
    this.hud.setTitle(SYSTEM_TITLES.get(system) ?? system, `${this.roms.get(system)?.length ?? 0} 款`, system === 'arcade' && !this.tall ? { text: '看街機示範', run: () => this.openPlace('arcade') } : undefined);
  }

  private placeTag(): void {
    if (this.state !== 'shelf' || !this.zone || this.focus < 0) { this.hud.showTag(null); return; }
    const slot = this.zone.slots[this.focus], rom = this.roms.get(this.zone.system)![this.focus];
    const at = new THREE.Vector3(slot.x, slot.y + 0.19, slot.z + 0.08).project(this.rig.camera);
    this.hud.showTag(getRomDisplayName(rom), (at.x + 1) / 2 * this.root.clientWidth, (1 - at.y) / 2 * this.root.clientHeight, getRomMagazineMeta(rom).year);
  }

  private activate(event: { clientX: number; clientY: number }): void {
    if (this.toys.held || this.busy) return;
    if (this.corner.holding) {
      // 點到手上的東西就跟它玩，點旁邊就放回去。
      if (this.corner.hits(this.rayFrom(event).ray)) this.corner.poke(); else if (this.place === 'corner') void this.corner.putBack();
      return;
    }
    const hit = this.target(event);
    if (!hit) return;
    if (hit.kind === 'drink') { if (this.drink === hit.spot) void this.buyDrink(); else this.selectDrink(hit.spot); return; }
    if (hit.kind === 'recent') { void this.resume(hit.index); return; }
    if (hit.kind === 'table') { void this.toys.pickUp(hit.index).then((name) => { if (name) this.offerHeld(name); }); return; }
    if (hit.kind === 'photo' || hit.kind === 'toy') { this.hud.showTag(null); void this.corner.pick(hit.kind, hit.index); return; }
    if (hit.kind === 'cart') { void this.pickUp(hit.zone.system, hit.index); return; }
    if (hit.kind === 'zone') { this.openShelf(hit.zone.system); return; }
    if (hit.item.system) {
      const rom = this.arcades.playing(hit.item.id);
      // 遠遠地點街機是走過去；站在它前面再點，就玩正在播的那一款。
      if (!this.room.arcades.some(({ id }) => id === hit.item.id)) this.openShelf(hit.item.system);
      else if (!this.atArcade) this.openPlace('arcade');
      else if (rom) this.playMachine(rom); else this.openShelf(hit.item.system);
      return;
    }
    if (hit.item.id === 'tv') { if (this.place === 'tv') this.turnChannel(1); else this.openPlace('tv'); } else this.useProp(hit.item.id, event);
  }

  private onPointerDown(event: PointerEvent): void {
    this.clearTable();
    this.hud.setPad(false);
    this.lastInput = performance.now();
    this.view.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, at: performance.now() });
    if (this.pointers.size === 1) this.dragged = false;
    this.glide.x = this.glide.y = 0;
    this.pinch = 0;
    this.hud.hideHint();
  }

  private onPointerMove(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    const width = this.root.clientWidth, height = this.root.clientHeight;
    this.hud.setPad(false);
    this.lastInput = performance.now();
    if (!pointer) {
      this.rig.setPointer(event.clientX / width * 2 - 1, 1 - event.clientY / height * 2);
      this.hover(event);
      return;
    }
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) > (event.pointerType === 'mouse' ? 5 : 11)) {
      this.dragged = true;
      this.view.classList.add('is-drag');
    }
    if (!this.dragged) return;
    if (this.pointers.size === 2 && this.state === 'shelf') {
      const [a, b] = [...this.pointers.values()];
      const span = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch) this.pan.distance *= this.pinch / span;
      this.pinch = span;
      this.clampPan();
      this.rig.retarget(this.shelfPose());
      return;
    }
    if (this.state === 'room' || this.state === 'spot') {
      if (this.toys.held || this.busy) return;
      if (this.corner.holding) { this.corner.turn(dx / width * 7); return; }
      if (this.tall && this.state === 'room') {
        const now = performance.now();
        this.stations.drag(dx / width, (now - this.glide.at) / 1000);
        this.glide.at = now;
      } else this.rig.yaw += dx / width * (this.aspect < 1 ? 1.1 : 1.6);
      this.rig.pitch -= dy / height * 0.7;
      this.hud.showTag(null);
    } else if (this.state === 'shelf') {
      const half = this.halfView(this.pan.distance), { glide } = this;
      const x = -dx / width * half.w * 2, y = dy / height * half.h * 2;
      const now = performance.now(), gap = Math.max(4, now - glide.at) / 1000;
      const mix = gap > 0.12 ? 1 : 0.35;
      glide.x += (x / gap - glide.x) * mix;
      glide.y += (y / gap - glide.y) * mix;
      glide.at = now;
      this.slide(x, y);
      this.setFocus(-1);
    } else if (this.state === 'card') {
      if (this.box.open) this.box.drag(dx / width * 7); else this.heroSpin += dx / width * 7;
    }
  }

  private onPointerUp(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    this.pointers.delete(event.pointerId);
    this.view.classList.remove('is-drag');
    this.stations.release((performance.now() - this.glide.at) / 1000);
    // 停住一下才放手，就不是要甩出去。
    if (performance.now() - this.glide.at > 90 || !this.dragged || this.reduced.matches) this.glide.x = this.glide.y = 0;
    if (pointer && event.button <= 0 && this.state === 'card' && this.box.open) {
      this.box.release(this.dragged ? (event.clientX - pointer.startX) / this.root.clientWidth : null, event.clientX / this.root.clientWidth, this.rayFrom(event).ray);
      return;
    }
    if (!pointer || this.dragged || event.button > 0) return;
    if (this.state === 'room' || this.state === 'shelf' || this.state === 'spot') this.activate(event);
    else if (this.state === 'play') this.hud.root.dispatchEvent(new PointerEvent('pointerdown'));
  }

  private onWheel(event: WheelEvent): void {
    if (this.state !== 'shelf') return;
    event.preventDefault();
    const step = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;
    // 觸控板兩指縮放時，瀏覽器會附上 ctrlKey。
    if (!event.ctrlKey && !event.metaKey) {
      this.pan.y -= step * 0.0009 * this.pan.distance;
      this.pan.x += (event.deltaMode === 1 ? event.deltaX * 30 : event.deltaX) * 0.0009 * this.pan.distance;
    } else {
      // 往游標所在的位置拉近。
      const before = this.pan.distance;
      this.pan.distance *= Math.exp(step * (event.deltaMode === 0 && Math.abs(step) < 40 ? 0.008 : 0.0016));
      const rect = this.view.getBoundingClientRect();
      const half = this.halfView(1);
      const nx = (event.clientX - rect.left) / rect.width * 2 - 1, ny = 1 - (event.clientY - rect.top) / rect.height * 2;
      this.pan.distance = THREE.MathUtils.clamp(this.pan.distance, 0.95, 5.4);
      this.pan.x += nx * half.w * (before - this.pan.distance);
      this.pan.y += ny * half.h * (before - this.pan.distance);
    }
    this.clampPan();
    this.rig.retarget(this.shelfPose());
  }

  /** 從雜誌大廳開的遊戲：等 iframe 裡的頁面準備好，F8 才切得到 3D。 */
  private relayFromClassic(tries = 40): void {
    const frame = document.getElementById('snes9x-screen');
    if (!(frame instanceof HTMLIFrameElement) || !this.classicSelected || !this.playing) return;
    if (frame.contentWindow && frame.contentDocument?.getElementById('game')) this.relayKeys(frame.contentWindow);
    else if (tries > 0) window.setTimeout(() => this.relayFromClassic(tries - 1), 250);
  }

  /** 每個遊戲頁面只掛一次。 */
  private relayKeys(view: Window): void {
    if (view === window || view === this.relayed) return;
    this.relayed = view;
    relayHotkeys(view, this.relay);
  }

  // ===== 手把 =====

  /** 手把按鍵說明，跟著目前在做的事換。 */
  private showKeys(): void {
    const { state, place } = this;
    const back: [string, string] = ['B', '回房間'], shoulder: [string, string] = ['LB RB', '換地方'];
    this.hud.setKeys(state === 'shelf' ? [['A', '拿起來看'], ['X', '換排列'], ['LB RB', '換主機'], back]
      : state === 'card' && this.box.open ? [['A', '確定'], ['LB RB', this.box.reading ? '翻頁' : '翻面'], ...(this.box.reading ? [] : [['右搖桿', '轉動'] as [string, string]]), ['B', this.box.reading ? '合上' : '收起來']]
      : state === 'card' ? [['A', '確定'], ['X', '吹一下'], ['Y', '加入最愛'], ['B', '放回架上']]
        : state !== 'spot' ? [['A', '確定'], ['START', '繼續玩'], shoulder, ['右搖桿', '看四周']]
          : place === 'desk' ? [['← →', '換歌'], ['A', '播放／暫停'], ['X', '換錄音帶'], shoulder, back]
            : this.corner.holding ? [['A', '確定'], ['右搖桿', '轉動'], ['B', '放回去']] : place === 'corner' ? [['方向鍵', '選照片或玩具'], ['A', '拿起來'], shoulder, back]
            : place === 'tv' ? [['← →', '轉台'], ['A', '玩這款'], shoulder, back] : place === 'gacha' ? [['A', '抽一款遊戲'], ['X', '轉玩具'], shoulder, back] : place === 'vending' ? [['A', '買一瓶'], shoulder, back] : place === 'cat' ? [['A', '摸一下'], shoulder, back] : place === 'arcade' ? [['← →', '選一台'], ['A', '玩這款'], shoulder, back] : [['← →', '選桌上的東西'], ['A', '拿起來'], shoulder, back]);
  }

  /** 換到新地方後，方向鍵先給房間用，不停在剛剛按的那顆按鈕上。 */
  private freeFocus(): void { if (this.hud.usingPad) this.view.focus({ preventScroll: true }); }

  private lookAround(x: number, y: number): void {
    this.hud.setPad(true);
    const step = 1 / 60;
    if (this.corner.holding) { this.corner.turn(x * step * 6); return; }
    if (this.state === 'room' || (this.state === 'spot' && !this.toys.held && !this.busy)) {
      this.rig.yaw -= x * step * 1.7;
      this.rig.pitch += y * step * 0.7;
    } else if (this.state === 'shelf') this.slide(x * step * 1.6, -y * step * 1.6);
    else if (this.state === 'card') { if (this.box.open) this.box.drag(x * step * 6); else this.heroSpin += x * step * 6; }
  }

  private onPad(button: PadButton): void {
    const dialog = document.querySelector<HTMLElement>('#app-dialog-overlay:not([hidden])');
    const [dx, dy] = ({ left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] } as Partial<Record<PadButton, [number, number]>>)[button] ?? [0, 0];
    if (dialog) {
      const [yes, no] = ['confirm', 'cancel'].map((id) => dialog.querySelector<HTMLButtonElement>(`#app-dialog-${id}`));
      if (dx) (document.activeElement === yes && !no?.hidden ? no : yes)?.focus();
      else if (button === 'accept') (document.activeElement === no ? no : yes)?.click();
      else if (button === 'back') (no?.hidden ? yes : no)?.click();
      return;
    }
    if (this.playing || this.root.hidden) return;
    this.hud.setPad(true);
    this.lastInput = performance.now();
    this.view.classList.remove('is-hot');
    const { state, hud } = this;
    if (state !== 'room' && state !== 'shelf' && state !== 'spot' && state !== 'card') return;
    if (button === 'back') {
      if (!this.stepBack()) this.openRoom();
      return;
    }
    if (hud.modal) { if (dx || dy) hud.step(dx, dy); else if (button === 'accept') hud.picked?.click(); return; }
    if (state === 'card') {
      if (dx || dy) hud.step(dx, dy);
      else if (button === 'accept') hud.picked?.click();
      else if (this.box.open) { if (button === 'next' || button === 'previous') this.box.arrow(button === 'next' ? 1 : -1); }
      else if (button === 'start') void this.insert(false);
      else if (button === 'extra') void this.blow();
      else if (button === 'more') hud.favorite();
      return;
    }
    if (button === 'previous' || button === 'next') {
      const way = button === 'next' ? 1 : -1;
      if (state === 'shelf') { this.turnShelf(way); return; }
      const stops: Array<Place | null> = [null, 'tv', ...hud.placeList, ...(this.room.arcades.length ? ['arcade' as const] : []), ...(this.cat ? ['cat' as const] : [])], at = stops.indexOf(this.place);
      const next = stops[(at + way + stops.length) % stops.length];
      if (next) this.openPlace(next); else this.openRoom();
      return;
    }
    if (state === 'shelf') {
      if (button === 'extra') { this.pickSort((this.sortIndex + 1) % SORTS.length); return; }
      if (dx || dy) this.stepShelf(dx, dy); else if (button === 'accept' && this.zone && this.focus >= 0) void this.pickUp(this.zone.system, this.focus);
      return;
    }
    if (button === 'start' && state === 'room') { void this.resume(0); return; }
    // 動作做到一半時按的鍵不算，免得選到不相干的按鈕。
    if (state === 'spot' && this.busy) return;
    // 已經選到某個按鈕，或手上拿著東西時，方向鍵留在按鈕之間。
    const free = state === 'spot' && !this.toys.held && !this.corner.holding && !this.busy && !hud.picked;
    if (free && this.place === 'corner' && (dx || dy)) { this.stepCorner(dx, dy); return; }
    if (free && this.place === 'corner' && button === 'accept' && this.corner.use()) { hud.showTag(null); return; }
    if (free && this.place === 'gacha' && button === 'extra') { void this.turnToy(); return; }
    if (free && this.place === 'vending' && (dx || dy)) { this.selectDrink(this.toys.neighbour(this.drink, dx, dy)); return; }
    if (free && this.place === 'vending' && button === 'accept') { void this.buyDrink(); return; }
    if (free && this.place === 'gacha' && button === 'accept') { void this.turnGacha(); return; }
    if (free && this.place === 'cat' && button === 'accept') { this.petCat(); return; }
    if (free && this.place === 'arcade' && dx) { this.stepArcade(dx); return; }
    if (free && this.place === 'arcade' && button === 'accept' && this.useMachine()) return;
    if (free && this.place === 'tv' && (dx || dy)) { this.turnChannel(dx || dy); return; }
    if (free && this.place === 'tv' && button === 'accept') { void this.playChannel(); return; }
    if (free && dx && this.place === 'desk') { this.playMusic({ kind: dx < 0 ? 'previous' : 'next' }); return; }
    if (free && this.place === 'desk' && button === 'extra') { this.playMusic({ kind: 'shelf' }); return; }
    if (free && this.place === 'desk' && button === 'accept') { this.playMusic({ kind: 'toggle' }); return; }
    if (free && dx && this.place === 'sofa') { this.stepTable(dx); return; }
    if (free && button === 'accept' && this.useTable()) return;
    if (dx || dy) { this.clearTable(); hud.step(dx, dy); } else if (button === 'accept') hud.picked?.click();
  }

  /** 在回憶牆和展示櫃上用方向鍵選。 */
  private stepCorner(dx: number, dy: number): void {
    const found = this.corner.step(dx, dy);
    if (!found) return;
    const { x, y } = this.project(found.at.clone());
    this.hud.showTag(found.tag[0], x, y, found.tag[1]);
    this.hud.announce(found.tag[0]);
  }

  /** 站在街機前用方向鍵選一台。 */
  private stepArcade(dx: number): void {
    this.machine = this.machine < 0 ? 1 : THREE.MathUtils.clamp(this.machine + dx, 0, this.room.arcades.length - 1);
    const { screen, title } = this.machineAt!, { x, y } = this.project(screen.center.clone().add(new THREE.Vector3(0, 0.27, 0)));
    this.hud.showTag(title, x, y, this.hud.usingPad ? '按 A 玩這款' : '按 Enter 玩這款');
    this.hud.announce(title);
    sfx.hover();
  }

  private get machineAt(): { screen: CrtScreen; title: string; rom: RomInfo | null } | null {
    const found = [...this.room.arcades].sort((a, b) => a.screen.center.z - b.screen.center.z)[this.machine];
    if (!found) return null;
    const rom = this.arcades.playing(found.id);
    return { screen: found.screen, rom, title: rom ? getRomDisplayName(rom) : '街機' };
  }

  /** @returns 有選到一台，而且它正在播某一款 */
  private useMachine(): boolean {
    const rom = this.machineAt?.rom;
    if (rom) this.playMachine(rom);
    return Boolean(rom);
  }

  private playMachine(rom: RomInfo): void {
    this.daily.came('arcade', rom.file);
    this.openRom(rom.file);
  }

  /** 在架上移動選取框，鏡頭跟著走。 */
  private stepShelf(dx: number, dy: number): void {
    if (!this.zone) return;
    const next = this.focus < 0 ? this.firstVisible() : neighbour(this.zone, this.focus, dx, dy);
    const slot = this.zone.slots[next], half = this.halfView(this.pan.distance);
    this.glide.x = this.glide.y = 0;
    this.pan.x = THREE.MathUtils.clamp(this.pan.x, slot.x - half.w * 0.75, slot.x + half.w * 0.75);
    this.pan.y = THREE.MathUtils.clamp(this.pan.y, slot.y - half.h * 0.55, slot.y + half.h * 0.55);
    this.clampPan();
    this.rig.retarget(this.shelfPose());
    this.setFocus(next);
    this.hud.announce(getRomDisplayName(this.roms.get(this.zone.system)![next]));
  }

  /** 還沒選過卡帶時，從畫面最上面那一列的第一片開始。 */
  private firstVisible(): number {
    const half = this.halfView(this.pan.distance), top = this.pan.y + half.h - this.hud.insets().top * half.h * 2 / this.frame.h;
    return firstOf(this.zone!, (slot) => slot.y + 0.1 < top && slot.x > this.pan.x - half.w);
  }

  private turnShelf(way: number): void {
    const zone = this.zones[(this.zones.indexOf(this.zone!) + way + this.zones.length) % this.zones.length], first = firstOf(zone);
    this.openShelf(zone.system, first);
    this.focus = -1;
    this.setFocus(first);
  }

  /**
   * 退一步（Esc、手把的返回、手機的返回鍵）：先收面板，再放下手上的東西，再走回房間中央。
   * @returns 已經在房間中央，沒有東西可退就是 false
   */
  stepBack(): boolean {
    const { hud, state } = this;
    if (hud.searching) hud.closeSearch();
    else if (hud.closePanels()) return true;
    else if (state === 'loading') cancelGameDownload();
    else if (state === 'card' && this.box.open) this.box.back();
    else if (state === 'card') void this.putBack();
    else if (this.corner.holding) void this.corner.putBack();
    else if (state === 'shelf' || state === 'spot') this.openRoom();
    else return state !== 'room';
    return true;
  }

  private onKey(event: KeyboardEvent): void {
    if (document.body.classList.contains('binding-capture')) return;
    if (this.classicSelected) return;
    if (this.playing) {
      if (event.key === 'F10' && !event.repeat && !this.handheld) { event.preventDefault(); event.stopPropagation(); this.cycleView(); }
      return;
    }
    const dialog = document.querySelector('#app-dialog-overlay:not([hidden])');
    if (this.root.hidden || dialog || isEditableTarget(event.target)) return;
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === 'Escape') {
      take();
      this.stepBack();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '/' && (this.state === 'room' || this.state === 'shelf' || this.state === 'spot')) { take(); this.hud.openSearch(); return; }
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[event.key];
    if (this.state === 'card' && this.box.open && arrow?.[0]) { take(); this.box.arrow(arrow[0] < 0 ? -1 : 1); return; }
    const button = (event.target as HTMLElement | null)?.closest?.('button');
    if (button) {
      // 模擬器把 Enter 當成 START，會擋掉瀏覽器原本「按下按鈕」的動作，在這裡補上。
      if (event.key === 'Enter' && event.defaultPrevented && !event.repeat && this.root.contains(button)) button.click();
      return;
    }
    if (this.state === 'card' && this.box.open) {
      if (event.key === 'Enter' && !event.repeat) { take(); this.box.enter(); }
    } else if (this.state === 'spot' && this.place === 'sofa' && !this.toys.held && !this.busy) {
      if (arrow?.[0]) { take(); this.stepTable(arrow[0]); } else if (event.key === 'Enter' && this.tablePick >= 0) { take(); this.useTable(); }
    } else if (this.state === 'spot' && this.place === 'corner') {
      if (this.corner.holding || this.busy) return;
      if (arrow) { take(); this.stepCorner(arrow[0], arrow[1]); } else if (event.key === 'Enter' && this.corner.use()) { take(); this.hud.showTag(null); }
    } else if (this.state === 'spot' && this.place === 'arcade') {
      if (arrow?.[0]) { take(); this.stepArcade(arrow[0]); } else if (event.key === 'Enter' && this.useMachine()) take();
    } else if (this.state === 'spot' && this.place === 'cat') {
      if (event.key === 'Enter') { take(); this.petCat(); }
    } else if (this.state === 'spot' && this.place === 'tv') {
      if (arrow) { take(); this.turnChannel(arrow[0] || arrow[1]); } else if (event.key === 'Enter') { take(); void this.playChannel(); }
    } else if (this.state === 'spot' && this.place === 'vending') {
      if (arrow && !this.toys.held && !this.busy) { take(); this.selectDrink(this.toys.neighbour(this.drink, arrow[0], arrow[1])); } else if (event.key === 'Enter' && this.drink) { take(); void this.buyDrink(); }
    } else if (this.state === 'spot' && this.place === 'desk') {
      const action = ({ ArrowLeft: 'previous', ArrowRight: 'next', ArrowUp: 'shelf', ArrowDown: 'shelf', ' ': 'toggle', m: 'mute', M: 'mute' } as Record<string, 'previous' | 'next' | 'toggle' | 'mute' | 'shelf'>)[event.key];
      if (action) { take(); this.playMusic({ kind: action }); }
    } else if (this.state === 'room' && arrow) {
      take();
      if (arrow[0] && this.tall) this.goStation(this.stations.current + arrow[0]);
      else if (arrow[0]) this.rig.yaw -= arrow[0] * 0.2; else this.rig.pitch -= arrow[1] * 0.06;
    } else if (this.state === 'room' && event.key === 'Enter') {
      take();
      if (this.zones[0]) this.openShelf(this.zones[0].system, firstOf(this.zones[0]));
    } else if (this.state === 'shelf' && this.zone) {
      if (arrow) {
        take();
        this.stepShelf(arrow[0], arrow[1]);
      } else if ((event.key === 'Enter' || event.key === ' ') && this.focus >= 0) {
        take();
        void this.pickUp(this.zone.system, this.focus);
      } else if (event.key === 'PageDown' || event.key === 'PageUp') {
        take();
        this.turnShelf(event.key === 'PageDown' ? 1 : -1);
      }
    }
  }
}
