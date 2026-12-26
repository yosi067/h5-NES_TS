/**
 * 手機手把頁：掃了遊戲畫面上的圖就能用，不用登入。
 * 能直接連到遊戲那一台就直接送（延遲最短），不行就繞伺服器。
 */
import './pad.css';
import { type HitButton, hitTestButtons } from '../ui/controls/buttons';
import { classifyDirection } from '../ui/controls/direction';
import { triggerHaptic } from '../ui/controls/feedback';
import { Link } from '../online/link';
import { DIRECTIONS, FACE, padLook, SELECT, START } from '../online/pad-keys';
import { encodePad, encodePing, Kind, pingTime } from '../online/packet';
import { Peer } from '../online/peer';

const HOST = 0;
/** 直接相連的封包可能會掉：有變化時多送幾次，按著的時候也定期再送。 */
const REPEAT = [20, 60, 120, 240], HELD = 250;
/** 按到旁邊這麼多也算（像素），兩顆中間剛好兩顆都按到。 */
const REACH = 15;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const surface = $('surface'), stick = $('stick'), knob = stick.querySelector('b')!, faces = $('faces'), player = $<HTMLButtonElement>('player'), game = $('game'), state = $('state'), notice = $('notice');

const link = new Link(`${location.origin.replace(/^http/, 'ws')}/api/ws?pad=${encodeURIComponent(location.hash.slice(1))}`);
let peer: Peer | null = null, joined = false, failures = 0, ms: number | null = null;

// ---- 按鍵長什麼樣子 ----

interface Spot { label: string; bit: number; x: number; y: number; size: number; flat?: boolean; tone?: number }
type Place = [x: number, y: number];
/** 每顆在右邊那一區的位置，0 是左上、1 是右下。 */
const DIAGONAL: Place[] = [[0.24, 0.62], [0.76, 0.42]], DIAMOND: Place[] = [[0.5, 0.86], [0.86, 0.5], [0.14, 0.5], [0.5, 0.14]];
const ROWS: Place[] = [[0.14, 0.76], [0.5, 0.68], [0.86, 0.6], [0.14, 0.34], [0.5, 0.26], [0.86, 0.18]], SQUARE: Place[] = [[0.24, 0.76], [0.76, 0.68], [0.24, 0.3], [0.76, 0.22]];

let spots: Spot[] = [], look = { system: 'nes', buttons: 6 };

function layout(): void {
  const { system, buttons } = look, { faces: list, select } = padLook(system, buttons);
  const wide = innerWidth > innerHeight, css = getComputedStyle(surface), left = parseFloat(css.paddingLeft), right = innerWidth - parseFloat(css.paddingRight);
  const area = wide ? Math.min(innerHeight * 0.68, (right - left) * 0.38) : innerWidth * 0.46;
  const cx = right - area / 2 - innerWidth * (wide ? 0.04 : 0.03), cy = innerHeight * (wide ? 0.54 : 0.62);
  const diamond = system === 'snes', round = diamond ? list.slice(0, 4) : list;
  const places = diamond ? DIAMOND : round.length === 1 ? [[0.5, 0.5] as Place] : round.length === 2 ? DIAGONAL : round.length === 4 ? SQUARE : ROWS;
  const size = area * (round.length <= 2 ? 0.44 : diamond ? 0.34 : round.length === 4 ? 0.4 : 0.33);
  spots = round.map(({ label }, i) => ({ label, bit: FACE + i, size, tone: i % 4, x: cx + (places[i][0] - 0.5) * area, y: cy + (places[i][1] - 0.5) * area }));
  const middle = (left + right) / 2, low = innerHeight - (wide ? 34 : 60);
  spots.push({ label: select, bit: SELECT, size: 76, flat: true, x: middle - 48, y: low }, { label: 'START', bit: START, size: 76, flat: true, x: middle + 48, y: low });
  // 超任的 L、R 在兩邊上面，用食指或大拇指往上都按得到。
  if (diamond) for (const [i, x] of [[4, left + 70], [5, right - 70]] as const) spots.push({ label: list[i].label, bit: FACE + i, size: 112, flat: true, x, y: wide ? 40 : innerHeight * 0.3 });
  faces.replaceChildren(...spots.map(({ label, x, y, size: across, flat, tone }) => {
    const node = document.createElement('span');
    node.textContent = label;
    if (flat) node.className = 'is-flat'; else node.dataset.tone = String(tone);
    Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${across}px`, height: `${flat ? 44 : across}px` });
    return node;
  }));
  update();
}

// ---- 手指 ----

const fingers = new Map<number, { x: number; y: number; rx: number; ry: number; steering: boolean }>();
let keys = 0, order = 0, timers: number[] = [];

function read(): number {
  let next = 0, held = false;
  const box = stick.getBoundingClientRect(), points = [...fingers.values()].filter(({ steering }) => !steering);
  for (const { x, y, steering } of fingers.values()) {
    if (!steering) continue;
    const dx = x - (box.left + box.width / 2), dy = y - (box.top + box.height / 2), far = Math.max(1, Math.hypot(dx, dy) / (box.width * 0.33));
    const direction = classifyDirection(dx, dy, box.width * 0.11);
    DIRECTIONS.forEach((name, bit) => { if (direction[name]) next |= 1 << bit; });
    knob.style.transform = `translate(${dx / far}px, ${dy / far}px)`;
    held = true;
  }
  if (!held) knob.style.transform = '';
  stick.classList.toggle('is-held', (next & 15) !== 0);
  const round: HitButton[] = spots.filter(({ flat }) => !flat).map(({ bit, x, y, size }) => ({ id: String(bit), bitmask: 1 << bit, cx: x, cy: y, radius: size / 2 }));
  for (const id of hitTestButtons(points, round, [], REACH)) next |= 1 << Number(id);
  for (const { bit, x, y, size, flat } of spots) if (flat && points.some((point) => Math.abs(point.x - x) < size / 2 + REACH && Math.abs(point.y - y) < 22 + REACH)) next |= 1 << bit;
  return next;
}

function update(): void {
  const next = read();
  if (next === keys) return;
  if (next & ~keys) triggerHaptic(8);
  keys = next;
  order++;
  spots.forEach(({ bit }, i) => faces.children[i].classList.toggle('is-held', Boolean(keys >> bit & 1)));
  post();
  for (const timer of timers) window.clearTimeout(timer);
  timers = REPEAT.map((wait) => window.setTimeout(post, wait));
}

function post(): void { deliver(encodePad(keys, order)); }

function deliver(bytes: Uint8Array): void {
  if (!joined || peer?.send(bytes)) return;
  bytes[0] = HOST;
  link.sendBytes(bytes);
}

const letGo = (): void => { fingers.clear(); update(); };

surface.addEventListener('pointerdown', (event) => {
  // 從左半邊開始的手指管方向，滑過中線也還是它。
  const steering = event.clientX < innerWidth * 0.45 && !spots.some(({ flat, x, y, size }) => flat && Math.abs(event.clientX - x) < size / 2 && Math.abs(event.clientY - y) < 22);
  surface.setPointerCapture(event.pointerId);
  fingers.set(event.pointerId, { x: event.clientX, y: event.clientY, rx: event.width / 2, ry: event.height / 2, steering });
  update();
});
surface.addEventListener('pointermove', (event) => {
  const finger = fingers.get(event.pointerId);
  if (!finger) return;
  Object.assign(finger, { x: event.clientX, y: event.clientY, rx: event.width / 2, ry: event.height / 2 });
  update();
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) surface.addEventListener(type, (event) => { fingers.delete(event.pointerId); update(); });
// 手指很多時 iPhone 會跳出放大鏡或選取文字。
for (const type of ['touchstart', 'touchmove', 'gesturestart', 'contextmenu']) document.addEventListener(type, (event) => { if (event.target !== player) event.preventDefault(); }, { passive: false });
player.addEventListener('click', () => { letGo(); link.send({ t: 'to', slot: HOST, data: { swap: true } }); triggerHaptic(15); });

// ---- 連線 ----

function say(text: string | null): void { notice.hidden = text === null; notice.textContent = text ?? ''; }

function show(): void { state.textContent = !joined ? '連線中…' : ms === null ? '已連上' : `${Math.round(ms)} 毫秒`; }

link.onBytes = (bytes) => receive(bytes);
function receive(bytes: Uint8Array): void {
  if (bytes[1] !== Kind.Pong) return;
  const took = (performance.now() >>> 0) - pingTime(bytes);
  if (took >= 0 && took < 10_000) ms = ms === null ? took : ms + (took - ms) * 0.3;
  show();
}

link.on('room', (room: { game: { title: string } }) => {
  joined = true;
  failures = 0;
  ms = null;
  game.textContent = room.game.title;
  peer?.close();
  peer = new Peer(false, (rtc) => link.send({ t: 'to', slot: HOST, data: { rtc } }), receive);
  say(null);
  show();
  post();
});
link.on('from', ({ slot, data }: { slot: number; data: { rtc?: object; pad?: { player: 1 | 2; system: string; buttons: number; title: string } } }) => {
  if (slot !== HOST) return;
  if (data.rtc) void peer?.handle(data.rtc);
  if (!data.pad) return;
  player.hidden = false;
  player.textContent = `${data.pad.player}P`;
  player.classList.toggle('is-two', data.pad.player === 2);
  game.textContent = data.pad.title;
  look = data.pad;
  layout();
});
for (const type of ['closed', 'left']) link.on(type, () => { joined = false; say('遊戲那邊結束了。還要玩的話，再掃一次畫面上的圖'); });
link.on('sorry', () => { joined = false; say('手把滿了，最多四支'); });
link.on('down', () => {
  joined = false;
  peer?.close();
  peer = null;
  show();
  if (++failures >= 3) say('連不上遊戲。確認遊戲還開著，再掃一次畫面上的圖');
});

window.setInterval(() => { if (keys) post(); }, HELD);
window.setInterval(() => { if (joined) deliver(encodePing(Kind.Ping, performance.now())); }, 2000);

// ---- 手機本身 ----

/** 手把很久沒碰螢幕也不能變暗。 */
async function stayAwake(): Promise<void> { try { await navigator.wakeLock?.request('screen'); } catch { /* 省電模式不給，沒關係 */ } }

document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); else void stayAwake(); });
window.addEventListener('blur', letGo);
window.addEventListener('resize', layout);
// 安卓第一次碰到就變成全螢幕橫的；iPhone 沒有這個功能，自己轉過來就好。
surface.addEventListener('pointerup', () => {
  void stayAwake();
  void (async () => {
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      await (screen.orientation as ScreenOrientation & { lock?(to: string): Promise<void> }).lock?.('landscape');
    } catch { /* 不支援 */ }
  })();
}, { once: true });

layout();
if (location.hash.length > 1) link.connect(); else say('用手機相機掃遊戲畫面上的圖，就能當手把');
