/**
 * 3D 收藏室：逛房間 → 從架上拿卡帶 → 插進主機 → 在電視上玩，隨時可切換成掌機模式。
 *
 * 遊戲載入、存檔、按鍵與返回大廳全部沿用原本的流程；
 * 這裡只觀察結果（body 的 game-active），再把模擬器畫布貼到 3D 電視上。
 */
import * as THREE from 'three';
import { lobbyPrefs } from '../app/preferences';
import { runtime } from '../app/runtime';
import { isNativeCoreActive } from '../backends/active';
import type { RomInfo, SystemKey } from '../app/types';
import { MACHINES, LOBBY_MARIO_ROM_FILE, detectRomSystem, getRomCoverUrl, getRomDisplayName } from '../catalog/machines';
import { getRomMagazineMeta } from '../data/rom-metadata';
import { rankSearchResults, sortFavoritesFirst } from '../features/lobby-prefs';
import { setLobbyCrtPreviewPacer } from '../lobby/crt-preview';
import { romCatalog } from '../lobby/lobby-view';
import { confirmReturnToMachineMenu, loadRomFromServer } from '../session/game-loader';
import { desktopStage } from '../ui/desktop-controls';
import { showToast } from '../ui/dialogs';
import { isEditableTarget } from '../ui/mobile-tools';
import { CameraRig, fitDistance, type Pose, pose } from './camera-rig';
import { Dust } from './dust';
import type { DrinkSpot } from './drinks';
import { CART_MODEL, CartridgeWall, cartScale, type HeroCart } from './cartridges';
import { type EmulatorScreen, emulatorNeedsTap, findEmulatorScreen, FrameClock, FrameSource } from './emulator-screen';
import { Hud, type Place } from './hud';
import { MOODS, type SwitchKey, withSwitches } from './lighting';
import { LofiPlayer } from './lofi';
import type { MonitorAction } from './monitor';
import { loadRoomModels, type RoomModels } from './models';
import { Pipeline } from './pipeline';
import { CONTROLS, QuickToggle } from './quick-toggle';
import { chooseQuality, QUALITY, type QualityProfile, type QualityTier, ResolutionGovernor } from './quality';
import { type Pickable, LAMP_LIGHT, RoomScene, TV_LIGHT } from './room-scene';
import type { CrtScreen } from './screen';
import { sfx } from './sfx';
import { layoutShelf, neighbour, SHELF, type ShelfZone, slotAt } from './shelf-layout';
import { RoomToys } from './toys';
import './room3d.css';

type State = 'room' | 'shelf' | 'spot' | 'card' | 'insert' | 'loading' | 'play' | 'eject';
interface Pick { system: SystemKey; index: number; rom: RomInfo }
interface Options {
  onProgress(ratio: number, text: string): void;
  /** 回到原本的雜誌大廳；broken 代表 3D 畫面已失效，下次要重新建立。 */
  onExit(broken?: boolean): void;
  /** 遊戲開始顯示在電視上。 */
  onPlay(): void;
  /** 原本就用掌機介面在玩，要換到 3D 畫面。 */
  onReturn(): void;
}

const MOOD_KEY = 'h5emu.room3d-mood.v1';
const VIEW_KEY = 'h5emu.room3d-view.v1';
const SYSTEM_TITLES = new Map<SystemKey, string>([...MACHINES.map((m) => [m.key, m.title] as const), ['sms', 'Master System']]);
const SHELF_FOV = 36;
/** 房間裡可以走過去的地方。 */
const PLACES: Record<Place, { title: string; detail: string; hint: string }> = {
  sofa: { title: '沙發', detail: '坐著看電視', hint: '點茶几上的飲料可以喝，點霓虹燈或吊燈可以開關' },
  desk: { title: '電腦桌', detail: 'lo-fi 播放中', hint: '點螢幕上的按鍵換歌，點椅子轉一圈' },
  vending: { title: '販賣機', detail: '挑一瓶', hint: '點一瓶想喝的' },
};
/** 滑鼠指到時的說明。 */
const TAGS: Record<string, [string, string]> = {
  monitor: ['電腦', '正在播放 lo-fi'], pc: ['電腦主機', '點一下換燈光顏色'], chair: ['電腦椅', '點一下轉一圈'], vending: ['飲料販賣機', '點一下買飲料'], sofa: ['沙發', '坐下來看電視'],
  neonA: ['霓虹燈', '點一下開關'], neonB: ['霓虹燈', '點一下開關'], neonC: ['霓虹燈', '點一下開關'], lounge: ['吊燈', '點一下開關'], tv: ['超級瑪利歐示範中', '點一下立刻開玩'],
};
const DESK_TINTS = ['#ff3fd0', '#35d0ff', '#66ff8a', '#ffb347', '#a06bff'];

interface Rect { x: number; y: number; w: number; h: number }

const ease = (t: number) => t * t * (3 - 2 * t);
const easeOut = (t: number) => 1 - (1 - t) ** 3;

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
  private readonly music = new LofiPlayer();
  private readonly dust = new Dust();
  private readonly toys: RoomToys;
  private readonly quick: QuickToggle;
  /** 換燈光時蓋在上面淡出的前一張畫面。 */
  private readonly veil = document.createElement('canvas');
  private readonly clock = new FrameClock((now) => this.tick(now));
  private readonly governor = new ResolutionGovernor();
  private readonly raycaster = new THREE.Raycaster();
  private readonly reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly cleanup: Array<() => void> = [];

  private state: State = 'room';
  private zone: ShelfZone | null = null;
  private pan = { x: 0, y: 0, distance: 3 };
  private focus = -1;
  private place: Place | null = null;
  private drink: DrinkSpot | null = null;
  private switches: Partial<Record<SwitchKey, boolean>> = {};
  private deskTint = 0;
  private afterDraw: (() => void) | null = null;
  private pick: Pick | null = null;
  private hero: HeroCart | null = null;
  private heroFloats = false;
  private heroSpin = 0;
  /** 輕輕擺動的起點，從正面開始擺。 */
  private heroPhase = 0;
  private console = '';
  private source: FrameSource | null = null;
  private relayed: Window | null = null;
  private nextDemo = 0;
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
  private moodIndex = 0;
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

  static async create(options: Options): Promise<RoomApp> {
    options.onProgress(0.05, '開燈中');
    const models = await loadRoomModels((ratio) => options.onProgress(0.05 + ratio * 0.45, '搬進主機與傢俱'));
    for (let waited = 0; romCatalog.length === 0 && waited < 15000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    if (romCatalog.length === 0) throw new Error('遊戲清單尚未就緒');
    options.onProgress(0.6, '把卡帶排上架');
    await new Promise((r) => setTimeout(r));
    const app = new RoomApp(models, options);
    options.onProgress(0.85, '接上電視');
    await app.warmUp();
    options.onProgress(1, '歡迎回來');
    return app;
  }

  private constructor(models: RoomModels, private readonly options: Options) {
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
    this.quality = QUALITY[tier];
    // 正式版不逐一詢問著色器的編譯結果，才不會卡住主執行緒。
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.room = new RoomScene(this.renderer, models, this.quality);
    this.active = this.room.tv;
    this.pipeline = new Pipeline(this.renderer, this.quality, this.room.overlays);
    if (this.room.reflection) this.pipeline.beforeScene = (scene, camera) => this.room.reflection!.render(scene, camera);

    const favorites = lobbyPrefs.favorites();
    const order: SystemKey[] = [...MACHINES.map((machine) => machine.key), 'sms'];
    for (const system of order) this.roms.set(system, sortFavoritesFirst(romCatalog.filter((rom) => detectRomSystem(rom) === system), favorites));
    const present = order.filter((system) => this.roms.get(system)!.length > 0);
    this.zones = layoutShelf(present.map((system) => ({ system, count: this.roms.get(system)!.length })));
    this.wall = new CartridgeWall(this.zones, this.roms, models.carts, this.quality, this.room.lighting, this.renderer.capabilities.maxTextureSize);
    this.room.scene.add(this.wall.group);

    this.hud = new Hud({
      openSystem: (system) => this.openShelf(system),
      back: () => this.openRoom(),
      pickMood: (index) => this.melt(() => { this.switches = {}; this.setMood(index); }),
      openPlace: (place) => this.openPlace(place),
      music: (action) => this.playMusic({ kind: action }),
      musicVolume: (value) => this.music.setVolume(value),
      openClassic: () => this.options.onExit(),
      openFile: () => document.getElementById('rom-file-input')?.click(),
      search: (query) => this.search(query),
      openRom: (file) => this.openRom(file),
      insert: () => { void this.insert(false); },
      insertHandheld: () => { void this.insert(true); },
      toggleFavorite: () => (this.pick ? lobbyPrefs.toggleFavorite(this.pick.rom.file) : false),
      blow: () => { void this.blow(); },
      putBack: () => { void this.putBack(); },
      handheld: () => this.toggleHandheld(),
      cycleView: () => this.cycleView(),
      menu: () => desktopStage?.toggleDrawer(),
      leaveGame: () => { void confirmReturnToMachineMenu(); },
    });
    this.hud.setMoods(MOODS);
    this.hud.setConsoles(present.map((system) => ({ system, label: SYSTEM_TITLES.get(system) ?? system, count: this.roms.get(system)!.length })));
    this.veil.className = 'r3-veil';
    this.root.append(this.view, this.veil, this.hud.root);
    document.body.appendChild(this.root);
    this.room.scene.add(this.dust.points);
    this.toys = new RoomToys({ room: this.room, camera: this.rig.camera, tween: (seconds, step) => this.tween(seconds, step), moved: () => this.shadows() });
    this.quick = new QuickToggle(() => { if (this.classicSelected) this.options.onReturn(); else this.toggleHandheld(); });
    this.music.onChange = () => this.showMusic();
    this.showMusic();

    const probe = document.createElement('canvas');
    probe.width = probe.height = 4;
    this.toneProbe = probe.getContext('2d', { willReadFrequently: true })!;
    this.viewIndex = Math.min(2, Math.max(0, Number(this.read(VIEW_KEY) ?? 1) || 0));
    const savedMood = MOODS.findIndex((mood) => mood.key === this.read(MOOD_KEY));
    this.moodIndex = savedMood >= 0 ? savedMood : MOODS.findIndex((mood) => mood.key === 'neon');
    this.listen();
    this.resize();
  }

  // ===== 生命週期 =====

  private async warmUp(): Promise<void> {
    this.showAttract();
    void this.rig.goTo(this.roomPose(), 0);
    this.rig.update(0.016);
    await this.pipeline.prepare(this.room.scene, this.rig.camera);
    this.setMood(this.moodIndex, true);
    this.pipeline.renderLive(this.room.scene, this.rig.camera);
    void this.wall.loadCovers(() => { this.dirty = true; });
  }

  /** 進場：從稍遠處緩緩走進房間。 */
  start(): void {
    document.body.classList.add('room3d-live');
    this.root.hidden = false;
    setLobbyCrtPreviewPacer((advance, now) => this.paceDemo(advance, now));
    this.clock.start();
    if (this.playing) { this.returnToGame(); return; }
    this.resize();
    if (this.state !== 'room') return;
    const goal = this.roomPose();
    const away = goal.position.clone().sub(goal.target).multiplyScalar(0.14);
    void this.rig.goTo({ ...goal, position: goal.position.clone().add(away) }, 0);
    void this.rig.goTo(goal, this.seconds(2.4));
    this.enterRoomState();
    this.view.focus({ preventScroll: true });
  }

  /** 暫時回到雜誌大廳；保留場景，再次進入不必重新載入。 */
  suspend(): void {
    this.clock.stop();
    this.music.hold(true);
    this.toys.stow();
    if (this.state === 'spot' || this.state === 'shelf') this.enterRoomState();
    setLobbyCrtPreviewPacer(null);
    this.root.hidden = true;
    document.body.classList.remove('room3d-live');
  }

  get suspended(): boolean { return this.root.hidden && !this.handheld; }

  dispose(): void {
    this.clock.stop();
    setLobbyCrtPreviewPacer(null);
    for (const undo of this.cleanup) undo();
    this.source?.dispose();
    this.hero?.dispose();
    this.music.dispose();
    this.dust.dispose();
    this.quick.dispose();
    this.hud.dispose();
    this.wall.dispose();
    this.pipeline.dispose();
    this.room.dispose();
    this.renderer.dispose();
    this.root.remove();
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
    const hush = () => this.music.background(document.hidden);
    document.addEventListener('visibilitychange', hush);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', hush));
    // 瀏覽器要等使用者碰過畫面才准出聲；iPhone 只認手指離開與點擊，不認按下。
    for (const type of ['pointerdown', 'pointerup', 'click']) this.root.addEventListener(type, () => this.music.unlock(), true);
    this.on(window, 'keydown', (event) => this.onKey(event), { capture: true });
    this.view.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.view.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.view.addEventListener('pointerup', (event) => this.onPointerUp(event));
    // 這塊畫面不捲動。不攔下來的話，瀏覽器會把快速一撥當成慣性捲動，撥完馬上點按鈕那一下會被吃掉。
    this.view.addEventListener('touchstart', (event) => event.preventDefault(), { passive: false });
    this.view.addEventListener('pointercancel', (event) => { this.pointers.delete(event.pointerId); });
    this.view.addEventListener('pointerleave', () => { if (!this.pointers.size) this.hover(null); });
    this.view.addEventListener('wheel', (event) => this.onWheel(event), { passive: false });
    this.view.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      // 顯示卡重置時不能中斷遊戲：退回原本的畫面繼續玩。
      showToast('3D 畫面中斷，已切回原本的介面');
      this.options.onExit(true);
    });
  }

  private get touch(): boolean { return document.body.classList.contains('touch-device-mode'); }
  private get landscapePhone(): boolean { return document.body.classList.contains('mobile-landscape-mode'); }
  private get playing(): boolean { return document.body.classList.contains('game-active'); }
  private seconds(value: number): number { return this.reduced.matches ? 0.001 : value; }

  private read(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  }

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
    this.dirty = true;
    if (this.state === 'room') { this.rig.retarget(this.roomPose()); this.limitYaw(); } else if (this.state === 'shelf') this.rig.retarget(this.shelfPose());
    else if (this.state === 'spot') { this.rig.retarget(this.spotPose()); void this.tween(0.05, () => {}).then(() => this.toys.follow()); }
    else if (this.state === 'card') { this.rig.retarget(this.cardPose()); this.placeHero(); } else if (this.state === 'loading' || (this.state === 'play' && !this.handheld && !this.settling)) this.rig.retarget(this.playPose());
  }

  private get aspect(): number { return this.rig.camera.aspect; }

  private roomPose(): Pose {
    if (this.aspect >= 1.15) return pose([-1.2, 1.6, 3.75], [0.62, 1.38, -3.2], Math.min(58, 51 + Math.max(0, 1.78 - this.aspect) * 14));
    return pose([-0.9, 1.6, 3.7], [-1.9, 1.25, -3.2], 62);
  }

  private shelfPose(): Pose {
    const { x, y, distance } = this.pan;
    return pose([this.aisle(x, distance), y + 0.04, SHELF.z + 0.1 + distance], [x, y, SHELF.z], SHELF_FOV);
  }

  /** 最右邊的櫃子旁邊就是街機：鏡頭退遠時改站到走道上，斜著看過去。 */
  private aisle(x: number, distance: number): number {
    return Math.min(x, THREE.MathUtils.lerp(5.4, 3.95, THREE.MathUtils.clamp((distance - 1.2) / 0.5, 0, 1)));
  }

  private cardPose(): Pose {
    const slot = this.zone!.slots[this.pick!.index];
    return pose([this.aisle(slot.x, 2), slot.y + 0.16, SHELF.z + 2.1], [slot.x, slot.y + 0.1, SHELF.z], SHELF_FOV);
  }

  /** 走到房間裡某個地方的視角。 */
  private spotPose(): Pose {
    const tall = this.aspect < 1;
    if (this.place === 'vending') {
      const distance = tall ? fitDistance(1.02, 1.2, 44, this.aspect) : fitDistance(1.1, 1.66, 40, this.aspect);
      return pose([Math.max(1.6, 4.95 - distance), 1.22, 1.1], [4.95, 0.98, 1.1], tall ? 44 : 40);
    }
    if (this.place === 'desk') return tall ? pose([-3.75, 1.72, 0.3], [-5.32, 0.8, 1.52], 58) : pose([-3.55, 1.62, 0.92], [-5.35, 0.9, 1.36], 35);
    return tall ? pose([-2.85, 1.5, 0.72], [-2.85, 0.72, -3.4], 58) : pose([-2.85, 1.42, 0.62], [-2.85, 0.72, -3.4], 52);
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
    this.zone = null;
    this.focus = -1;
    this.place = null;
    this.selectDrink(null);
    this.wall.setLifted('nes', null);
    this.hud.setActiveConsole(null);
    this.hud.setMode('room');
    this.limitYaw();
    this.rig.pitchLimit = 0.2;
    this.rig.parallax = this.touch ? 0 : 0.09;
    this.hud.showHint(this.touch ? '左右滑動看看四周，房間裡的東西都可以點' : '拖曳看看四周，房間裡的東西都可以點');
    this.showAttract();
  }

  /** 可以一路轉到看見書桌與販賣機，但看不到房間沒有牆的那一側。 */
  private limitYaw(): void {
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.rig.destination.fov / 2)) * this.aspect);
    this.rig.yawLimit = Math.max(0.3, 1.36 - half);
  }

  // ===== 沙發、電腦桌、販賣機 =====

  private openPlace(place: Place): void {
    if ((this.state !== 'room' && this.state !== 'spot' && this.state !== 'shelf') || this.toys.busy) return;
    if (this.state === 'spot' && this.place === place) return;
    this.toys.stow();
    this.selectDrink(null);
    this.state = 'spot';
    this.place = place;
    this.zone = null;
    this.rig.yaw = this.rig.pitch = 0;
    this.rig.yawLimit = place === 'sofa' ? 0.6 : place === 'desk' ? 0.06 : 0.2;
    this.rig.pitchLimit = place === 'sofa' ? 0.24 : 0.1;
    this.rig.parallax = this.touch ? 0 : 0.03;
    this.hud.setMode('spot');
    this.hud.setPlace(place);
    this.hud.setTitle(PLACES[place].title, PLACES[place].detail);
    this.hud.showHint(PLACES[place].hint, 5);
    this.showAttract();
    sfx.switch();
    void this.rig.goTo(this.spotPose(), this.seconds(1.5));
  }

  private showMusic(): void {
    const { music } = this;
    this.hud.setMusic({ title: music.track.title, detail: music.track.detail, color: music.track.color, playing: music.playing, muted: music.muted, volume: music.volume });
  }

  private playMusic(action: MonitorAction): void {
    const { music } = this;
    if (action.kind === 'toggle') music.toggle();
    else if (action.kind === 'next') music.next();
    else if (action.kind === 'previous') music.previous();
    else if ('index' in action) music.select(action.index);
    else music.toggleMute();
    this.hud.announce(action.kind === 'mute' ? (music.muted ? '音樂靜音' : '音樂開啟') : `${music.playing ? '播放' : '暫停'}：${music.track.title}`);
  }

  private selectDrink(spot: DrinkSpot | null): void {
    if (this.toys.busy) return;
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
    if (!spot || this.state !== 'spot' || this.toys.busy || this.toys.held) return;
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
    ]);
  }

  private async finishDrink(): Promise<void> {
    this.hud.hideOffer();
    const name = await this.toys.drink();
    if (name) this.hud.showHint(`${name}喝完了，透心涼`, 3);
  }

  private async shelveDrink(): Promise<void> {
    if (this.toys.busy || !this.toys.held) return;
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
    const lit = this.switches[key] ?? MOODS[this.moodIndex].groups[key] > 0.35;
    this.switches[key] = !lit;
    sfx.lamp();
    this.melt(() => this.setMood(this.moodIndex, true));
    this.hud.announce(`${TAGS[key][0]}${lit ? '關掉了' : '打開了'}`);
  }

  /** 點到主機、電視以外的東西。@returns 是否有反應 */
  private useProp(id: string, event: { clientX: number; clientY: number }): boolean {
    if (id === 'chair') { this.toys.spinChair(); return true; }
    if (id === 'neonA' || id === 'neonB' || id === 'neonC' || id === 'lounge') { this.toggleSwitch(id); return true; }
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
    if (id === 'vending' || id === 'sofa') { this.openPlace(id); return true; }
    return false;
  }

  private openRoom(): void {
    if ((this.state !== 'shelf' && this.state !== 'spot') || this.toys.busy) return;
    this.toys.stow();
    this.enterRoomState();
    void this.rig.goTo(this.roomPose(), this.seconds(1.2));
  }

  private openShelf(system: SystemKey, index?: number): void {
    if ((this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot') || this.toys.busy) return;
    const zone = this.zones.find((item) => item.system === system);
    if (!zone) return;
    this.toys.stow();
    this.place = null;
    this.selectDrink(null);
    const from = this.state;
    this.state = 'shelf';
    this.zone = zone;
    this.focus = -1;
    this.wall.setLifted(system, null);
    this.rig.yaw = this.rig.pitch = 0;
    this.rig.yawLimit = this.rig.pitchLimit = 0;
    this.rig.parallax = this.touch ? 0 : 0.05;

    const w = zone.max[0] - zone.min[0], h = zone.max[1] - zone.min[1];
    const fit = fitDistance(w * 1.06, h * 1.22, SHELF_FOV, this.aspect);
    // 直向手機一次只看約一公尺寬，標題才讀得到；其餘用滑的。
    const readable = fitDistance(0.98, 0.1, SHELF_FOV, this.aspect);
    const distance = THREE.MathUtils.clamp(this.aspect < 1 ? Math.min(fit, readable) : fit, 1.15, 5);
    const slot = index !== undefined ? zone.slots[index] : null;
    this.pan = { distance, x: (zone.min[0] + zone.max[0]) / 2, y: (zone.min[1] + zone.max[1]) / 2 };
    const half = this.halfView(distance);
    if (w > half.w * 2) this.pan.x = zone.min[0] + half.w * 0.98;
    if (h > half.h * 2) this.pan.y = zone.max[1] - half.h * 0.8;
    if (slot) { this.pan.x = slot.x; this.pan.y = slot.y + 0.1; this.focus = index!; }
    this.clampPan();
    this.hud.setMode('shelf');
    this.hud.setActiveConsole(system);
    this.hud.setTitle(SYSTEM_TITLES.get(system) ?? system, `${zone.slots.length} 款`);
    if (from !== 'shelf') this.hud.showHint(this.touch ? '滑動瀏覽，雙指縮放，點卡帶拿起來看' : '滾輪拉近，拖曳平移，點卡帶拿起來看', 5);
    sfx.switch();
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
    // 下方要留位置給標籤帶，上方留給標題。
    this.pan.y = limit(this.pan.y, zone.min[1] - half.h * 0.3, zone.max[1] + half.h * 0.24, half.h);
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
    if (index < 0 || this.toys.busy || (this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot')) return;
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
    this.hero = this.wall.createHero(system, rom);
    this.room.scene.add(this.hero.group);
    const slot = this.wall.slotTransform(system, index);
    this.hero.group.position.copy(slot.position);
    this.hero.group.scale.setScalar(slot.scale);
    this.wall.setLifted(system, null);
    this.wall.setHidden(system, index, true);
    this.heroSpin = 0;
    this.rig.parallax = 0;
    this.hud.setMode('card');
    const meta = getRomMagazineMeta(rom);
    this.hud.showCard({
      title: getRomDisplayName(rom), system: SYSTEM_TITLES.get(system) ?? '', year: meta.year, genre: meta.genre, players: meta.players,
      description: rom.description?.trim() || '這款遊戲還沒有中文簡介。', cover: getRomCoverUrl(rom), favorite: lobbyPrefs.isFavorite(rom.file),
    });
    sfx.pick();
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

  /** 把插卡口轉到自己面前，吹一口氣，再轉回來。 */
  private async blow(): Promise<void> {
    if (!this.hero || this.state !== 'card' || !this.heroFloats) return;
    const { hero, flow } = this, { group } = hero;
    const alive = () => this.flow === flow && this.state === 'card' && this.hero === hero;
    this.heroFloats = false;
    // 先轉向自己、再往上翻，翻過來才不會歪一邊。
    group.rotation.order = 'YXZ';
    const base = group.position.clone(), start = group.rotation.y, tilt = -1.42;
    // 原點在卡帶底部；繞著中心轉才不會甩出畫面。
    const pose = (angle: number, yaw: number, near: number) => {
      const half = hero.size.y * group.scale.x / 2;
      group.rotation.set(angle, yaw, 0);
      const toward = this.rig.camera.position.clone().sub(base).normalize();
      group.position.copy(base).add(new THREE.Vector3(0, half, 0)).sub(new THREE.Vector3(0, half, 0).applyEuler(group.rotation)).addScaledVector(toward, near * 0.1);
    };
    const facing = Math.atan2(this.rig.camera.position.x - base.x, this.rig.camera.position.z - base.z);
    sfx.pick();
    await this.tween(0.45, (t) => { if (alive()) pose(tilt * ease(t), THREE.MathUtils.lerp(start, facing, ease(t)), ease(t)); });
    if (!alive()) return;
    sfx.blow();
    const mouth = group.position.clone(), right = new THREE.Vector3(1, 0, 0).applyQuaternion(group.quaternion);
    this.dust.burst(mouth, right, this.rig.camera.position.clone().sub(mouth).normalize(), hero.size.x * group.scale.x * 0.7);
    await this.tween(0.8, (t) => { if (alive()) { pose(tilt, facing, 1); group.position.addScaledVector(right, Math.sin(t * 52) * 0.0022 * (1 - t)); } });
    if (!alive()) return;
    this.hud.announce('灰塵清掉了');
    await this.tween(0.45, (t) => { if (alive()) pose(tilt * (1 - ease(t)), THREE.MathUtils.lerp(facing, 0, ease(t)), 1 - ease(t)); });
    if (!alive()) return;
    this.heroSpin = 0;
    this.heroPhase = this.lastTick / 1000;
    this.heroFloats = true;
    this.placeHero();
  }

  private async putBack(): Promise<void> {
    if (this.state !== 'card' || !this.pick || !this.hero) return;
    const { pick, hero } = this;
    const flow = ++this.flow;
    this.heroFloats = false;
    this.state = 'shelf';
    this.hud.setMode('shelf');
    this.hud.setActiveConsole(pick.system);
    this.hud.setTitle(SYSTEM_TITLES.get(pick.system) ?? '', `${this.zone?.slots.length ?? 0} 款`);
    this.rig.parallax = this.touch ? 0 : 0.05;
    this.focus = pick.index;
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
    if (this.state !== 'card' || !this.pick || !this.hero) return;
    const { pick, hero } = this;
    const flow = ++this.flow;
    this.state = 'insert';
    this.heroFloats = false;
    this.wantHandheld = handheld;
    this.console = CART_MODEL[pick.system];
    this.hud.setMode('busy');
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

    void this.rig.goTo(this.consolePose(at), this.seconds(1.15));
    const { group } = hero;
    const from = group.position.clone(), fromTurn = group.quaternion.clone(), fromScale = group.scale.x;
    const middle = from.clone().lerp(approach, 0.5).add(new THREE.Vector3(0, 0.4, 0.35));
    await this.tween(1.15, (t) => {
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
    void this.rig.goTo(this.playPose(), this.seconds(1.5));
    this.active.setOsd(getRomDisplayName(pick.rom), '讀取卡帶中');
    this.hud.announce(`正在讀取 ${getRomDisplayName(pick.rom)}`);
    await loadRomFromServer(pick.rom.file);
    if (flow !== this.flow || this.state !== 'loading') return;
    // 載入流程結束仍沒有進到遊戲，代表失敗或被取消；原流程已顯示原因。
    await new Promise((r) => setTimeout(r, 600));
    if (flow === this.flow && this.state === 'loading' && !this.playing) void this.eject();
  }

  /** 原本的載入／返回流程改變 body 狀態後，3D 房間跟著切換。 */
  private syncGameState(): void {
    if (this.classicSelected) return;
    if (this.playing) {
      if (this.state !== 'play') this.enterPlay();
      else this.applyHandheld();
    } else if (this.state === 'play') {
      void this.eject();
    }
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
    this.quick.place();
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

  /** 沒有遊戲時，電視播放大廳原本的示範畫面。 */
  private showAttract(): void {
    if (this.state !== 'room' && this.state !== 'shelf' && this.state !== 'spot') return;
    if (this.active !== this.room.tv) {
      this.active = this.room.tv;
      this.room.lighting.aimTv(this.active.center, this.active.normal);
    }
    if (this.room.arcade) {
      this.room.arcade.setPower(true);
      this.room.arcade.setOsd('INSERT COIN', 'FREE PLAY');
    }
    this.room.tv.setPower(true);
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
      const demo = document.getElementById('lobby-crt-screen') as HTMLCanvasElement | null;
      const on = Boolean(demo && document.getElementById('lobby-crt')?.classList.contains('is-on'));
      this.room.tv.setSource(on ? demo : null, 4 / 3);
      this.room.tv.setSignal(on);
      this.room.tv.setOsd(on ? '' : 'H5-EMU', on ? '' : '選一片卡帶，插進主機');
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
    this.sampleTone(performance.now(), canvas);
  }

  /** 電視上的示範遊戲是真的在跑模擬器：看得到電視、又沒在轉動視角時才跑，最多用掉兩成運算。 */
  private paceDemo(advance: () => void, now: number): void {
    const watching = this.state === 'room' || (this.state === 'spot' && this.place === 'sofa');
    if (!watching || now < this.nextDemo || (this.touch && this.stillFor < 0.3)) return;
    const start = performance.now();
    advance();
    this.nextDemo = now + Math.max(32, (performance.now() - start) * 5);
  }

  private mirrorLoading(): void {
    const status = document.getElementById('game-loading-status')?.textContent?.replace(/\s*\d+%$/, '') ?? '';
    const value = document.getElementById('game-loading-progress')?.getAttribute('aria-valuenow');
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
    const resting = this.pipeline.frozen && state !== 'play' && state !== 'loading';
    if (resting && !this.resized && now - this.lastDraw < 1000 / this.quality.idleFps - 4) return;
    this.lastDraw = now;
    // 改變繪圖尺寸會清空畫布，所以固定在重畫之前做，不會閃一下黑。
    if (this.resized) { this.resized = false; this.resize(); }
    const gap = now - this.lastTick;
    const dt = Math.min(0.1, gap / 1000);
    this.lastTick = now;
    const time = now / 1000;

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
    moving = this.toys.update(dt) || moving;
    moving = this.dust.update(dt) || moving;
    moving = this.rig.update(dt) || moving;
    moving = this.wall.update(dt) || moving;
    moving = this.wall.flush() || moving;
    for (const screen of this.room.screens) screen.update(dt, time);
    this.drawMonitor(now);
    if (state === 'insert' || state === 'loading' || state === 'play') this.music.hold(true);
    else if (state !== 'eject') this.music.hold(false);
    const { canvas } = this.active;
    if (canvas !== (this.source?.canvas ?? null)) {
      this.source?.dispose();
      this.source = canvas ? new FrameSource(canvas, () => this.onFrame(canvas)) : null;
    }
    if (!canvas) this.sampleTone(now, null);
    else this.source!.poll();
    // 約兩秒才跟上：場景換了房間會慢慢變色，畫面閃爍時不會跟著閃。
    this.tone.lerp(this.toneTarget, 1 - Math.exp(-dt * 0.55));

    if (this.staleShadows && !moving) { this.staleShadows = false; this.renderer.shadowMap.needsUpdate = true; this.dirty = true; }
    if (moving || this.dirty) { this.stillFor = 0; this.dirty = false; this.pipeline.unfreeze(); } else this.stillFor += dt;
    const { scene, lighting } = this.room;
    const glow = this.active.power * (this.active.signal > 0 ? 1 : 0.35);
    // 只有遊戲顯示在電視或街機上時，房間的光才跟著畫面緩緩變化；其餘時候電視光是固定的。
    const follows = !this.onHandheld && (state === 'play' || state === 'loading' || state === 'eject');
    if (this.onHandheld) this.lamp();
    else {
      lighting.tvLight.color.copy(follows ? this.tone : this.steady);
      lighting.tvLight.intensity = TV_LIGHT * (follows ? glow : 1);
    }
    if (!this.pipeline.frozen && this.stillFor > 0.25) {
      this.pipeline.freeze(scene, this.rig.camera, follows ? (on) => {
        lighting.tvLight.color.setRGB(1, 1, 1);
        lighting.tvLight.intensity = on ? TV_LIGHT : 0;
      } : null);
    }
    if (this.pipeline.frozen) this.pipeline.renderFrozen(this.rig.camera, this.tint.copy(this.tone).multiplyScalar(follows ? glow : 0));
    else this.pipeline.renderLive(scene, this.rig.camera);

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

  private shadows(): void {
    // 手機上重畫影子很貴，等東西停下來那一刻再畫就好。
    if (this.quality.tier === 'high') this.renderer.shadowMap.needsUpdate = true; else this.staleShadows = true;
    this.dirty = true;
  }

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

  private setMood(index: number, silent = false): void {
    this.moodIndex = (index + MOODS.length) % MOODS.length;
    const mood = MOODS[this.moodIndex];
    this.steady.set(mood.tv);
    this.room.setMood(withSwitches(mood, this.switches, DESK_TINTS[this.deskTint]));
    this.wall.relight();
    this.pipeline.exposure = mood.exposure;
    this.pipeline.setBloom(mood.bloom);
    this.hud.setMood(this.moodIndex, mood.label);
    this.dirty = true;
    if (silent) return;
    this.write(MOOD_KEY, mood.key);
    sfx.switch();
    this.hud.announce(`燈光：${mood.label}`);
  }

  // ===== 操作 =====

  private rayFrom(event: { clientX: number; clientY: number }): THREE.Raycaster {
    const rect = this.view.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2), this.rig.camera);
    return this.raycaster;
  }

  /** 指到什麼：卡帶、主機、電視或某台主機的架位。 */
  private target(event: { clientX: number; clientY: number }): { kind: 'drink'; spot: DrinkSpot } | { kind: 'table'; index: number } | { kind: 'cart'; zone: ShelfZone; index: number } | { kind: 'object'; item: Pickable } | { kind: 'zone'; zone: ShelfZone } | null {
    const { ray } = this.rayFrom(event);
    if (this.place === 'vending') {
      const spot = this.toys.aim(ray);
      return spot ? { kind: 'drink', spot } : null;
    }
    if (this.place === 'sofa') {
      const index = this.toys.aimTable(ray);
      if (index >= 0) return { kind: 'table', index };
    }
    if (this.state === 'room' || this.state === 'spot') {
      let best: Pickable | null = null, nearest = Infinity;
      for (const item of this.room.pickables) {
        // 坐在沙發上時，沙發自己不算。
        if (this.place === 'sofa' && item.id === 'sofa') continue;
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
    const hit = event && !this.toys.held && !this.toys.busy ? this.target(event) : null;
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
    if (hit.kind === 'table') { this.hud.showTag(this.toys.nameOnTable(hit.index), x, y, '點一下拿起來'); return; }
    const system = hit.kind === 'zone' ? hit.zone.system : hit.item.system;
    if (!system) {
      const tag = TAGS[(hit as { item: Pickable }).item.id];
      if (tag && !(this.place === 'desk' && tag === TAGS.monitor)) this.hud.showTag(tag[0], x, y, tag[1]); else this.hud.showTag(null);
      return;
    }
    this.hud.showTag(SYSTEM_TITLES.get(system) ?? '', x, y, `${this.roms.get(system)?.length ?? 0} 款遊戲`);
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

  private placeTag(): void {
    if (this.state !== 'shelf' || !this.zone || this.focus < 0) { this.hud.showTag(null); return; }
    const slot = this.zone.slots[this.focus], rom = this.roms.get(this.zone.system)![this.focus];
    const at = new THREE.Vector3(slot.x, slot.y + 0.19, slot.z + 0.08).project(this.rig.camera);
    this.hud.showTag(getRomDisplayName(rom), (at.x + 1) / 2 * this.root.clientWidth, (1 - at.y) / 2 * this.root.clientHeight, getRomMagazineMeta(rom).year);
  }

  private activate(event: { clientX: number; clientY: number }): void {
    if (this.toys.held || this.toys.busy) return;
    const hit = this.target(event);
    if (!hit) return;
    if (hit.kind === 'drink') { if (this.drink === hit.spot) void this.buyDrink(); else this.selectDrink(hit.spot); return; }
    if (hit.kind === 'table') { void this.toys.pickUp(hit.index).then((name) => { if (name) this.offerHeld(name); }); return; }
    if (hit.kind === 'cart') { void this.pickUp(hit.zone.system, hit.index); return; }
    if (hit.kind === 'zone') { this.openShelf(hit.zone.system); return; }
    if (hit.item.system) { this.openShelf(hit.item.system); return; }
    if (hit.item.id === 'tv') this.openRom(LOBBY_MARIO_ROM_FILE); else this.useProp(hit.item.id, event);
  }

  private onPointerDown(event: PointerEvent): void {
    this.view.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, at: performance.now() });
    if (this.pointers.size === 1) this.dragged = false;
    this.pinch = 0;
    this.hud.hideHint();
  }

  private onPointerMove(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    const width = this.root.clientWidth, height = this.root.clientHeight;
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
      if (this.toys.held || this.toys.busy) return;
      this.rig.yaw += dx / width * (this.aspect < 1 ? 1.1 : 1.6);
      this.rig.pitch -= dy / height * 0.7;
      this.hud.showTag(null);
    } else if (this.state === 'shelf') {
      const half = this.halfView(this.pan.distance);
      this.pan.x -= dx / width * half.w * 2;
      this.pan.y += dy / height * half.h * 2;
      this.clampPan();
      this.setFocus(-1);
      this.rig.retarget(this.shelfPose());
    } else if (this.state === 'card') {
      this.heroSpin += dx / width * 7;
    }
  }

  private onPointerUp(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    this.pointers.delete(event.pointerId);
    this.view.classList.remove('is-drag');
    if (!pointer || this.dragged || event.button > 0) return;
    if (this.state === 'room' || this.state === 'shelf' || this.state === 'spot') this.activate(event);
    else if (this.state === 'play') this.hud.root.dispatchEvent(new PointerEvent('pointerdown'));
  }

  private onWheel(event: WheelEvent): void {
    if (this.state !== 'shelf') return;
    event.preventDefault();
    const step = event.deltaMode === 1 ? event.deltaY * 30 : event.deltaY;
    if (event.shiftKey) this.pan.y -= step * 0.0012 * this.pan.distance;
    else {
      // 往游標所在的位置拉近。
      const before = this.pan.distance;
      this.pan.distance *= Math.exp(step * 0.0011);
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

  /** SFC、MD 的核心在 iframe 裡，焦點在裡面時主畫面收不到按鍵；把 3D 模式的快捷鍵轉出來。 */
  private relayKeys(view: Window): void {
    if (view === window || view === this.relayed) return;
    this.relayed = view;
    view.addEventListener('keydown', (event) => {
      if (this.classicSelected || !this.playing || event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      const wanted = event.key === 'F8' || (!this.handheld && (event.key === 'F10' || event.code === 'KeyM' || event.key === 'Escape'));
      if (!wanted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      // 選單與離開遊戲沿用主畫面原本的處理；焦點要先回到主畫面，選單才能用鍵盤操作。
      if (event.code === 'KeyM' || event.key === 'Escape') window.focus();
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, code: event.code, bubbles: true, cancelable: true }));
    }, true);
  }

  private onKey(event: KeyboardEvent): void {
    if (document.body.classList.contains('binding-capture')) return;
    if (this.classicSelected) {
      if (!this.playing || event.key !== 'F8' || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      this.options.onReturn();
      return;
    }
    if (this.playing) {
      if (event.key === 'F8' && !event.repeat) { event.preventDefault(); event.stopPropagation(); this.toggleHandheld(); }
      if (event.key === 'F10' && !event.repeat && !this.handheld) { event.preventDefault(); event.stopPropagation(); this.cycleView(); }
      return;
    }
    const dialog = document.querySelector('#app-dialog-overlay:not([hidden])');
    if (this.root.hidden || dialog || isEditableTarget(event.target)) return;
    const take = () => { event.preventDefault(); event.stopPropagation(); };
    if (event.key === 'Escape') {
      take();
      if (this.hud.closePanels()) return;
      if (this.state === 'card') void this.putBack();
      else if (this.state === 'shelf' || this.state === 'spot') this.openRoom();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '/' && (this.state === 'room' || this.state === 'shelf' || this.state === 'spot')) { take(); this.hud.openSearch(); return; }
    if ((event.target as HTMLElement | null)?.closest?.('button')) return;
    const arrow = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] } as Record<string, [number, number]>)[event.key];
    if (this.state === 'spot' && this.place === 'vending') {
      if (arrow && !this.toys.held && !this.toys.busy) { take(); this.selectDrink(this.toys.neighbour(this.drink, arrow[0], arrow[1])); } else if (event.key === 'Enter' && this.drink) { take(); void this.buyDrink(); }
    } else if (this.state === 'spot' && this.place === 'desk') {
      const action = ({ ArrowLeft: 'previous', ArrowRight: 'next', ' ': 'toggle', m: 'mute', M: 'mute' } as Record<string, 'previous' | 'next' | 'toggle' | 'mute'>)[event.key];
      if (action) { take(); this.playMusic({ kind: action }); }
    } else if (this.state === 'room' && arrow) {
      take();
      if (arrow[0]) this.rig.yaw -= arrow[0] * 0.2; else this.rig.pitch -= arrow[1] * 0.06;
    } else if (this.state === 'room' && event.key === 'Enter') {
      take();
      if (this.zones[0]) this.openShelf(this.zones[0].system, 0);
    } else if (this.state === 'shelf' && this.zone) {
      if (arrow) {
        take();
        const next = this.focus < 0 ? 0 : neighbour(this.zone, this.focus, arrow[0], arrow[1]);
        const slot = this.zone.slots[next], half = this.halfView(this.pan.distance);
        this.pan.x = THREE.MathUtils.clamp(this.pan.x, slot.x - half.w * 0.75, slot.x + half.w * 0.75);
        this.pan.y = THREE.MathUtils.clamp(this.pan.y, slot.y - half.h * 0.55, slot.y + half.h * 0.55);
        this.clampPan();
        this.rig.retarget(this.shelfPose());
        this.setFocus(next);
        this.hud.announce(getRomDisplayName(this.roms.get(this.zone.system)![next]));
      } else if ((event.key === 'Enter' || event.key === ' ') && this.focus >= 0) {
        take();
        void this.pickUp(this.zone.system, this.focus);
      } else if (event.key === 'PageDown' || event.key === 'PageUp') {
        take();
        const at = this.zones.indexOf(this.zone) + (event.key === 'PageDown' ? 1 : -1);
        this.openShelf(this.zones[(at + this.zones.length) % this.zones.length].system, 0);
      }
    }
  }
}
