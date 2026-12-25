/**
 * 三台街機各自播一款遊戲的示範：事先錄好的連續小圖（tools/room3d/record-arcade.mjs），不必真的跑街機核心。
 * 每隔一陣子換一款，燈箱跟著換成那款遊戲；看不到街機時全部停著。
 */
import { getPublicAssetUrl } from '../app/assets';
import type { RomInfo } from '../app/types';
import type { CrtScreen } from './screen';
import { makeCanvas, SOLID } from './textures';

interface Clip { file: string; image: string; accent: string }
interface ClipList { frame: [number, number]; columns: number; rows: number; fps: number; clips: Clip[] }

/** 一款播多久換下一款、換的時候讓「INSERT COIN」停多久、兩台燈箱至少隔多久才接著換（毫秒）。 */
const STAY = 42_000, PAUSE = 2600, TURN = 300;

interface Stand {
  readonly id: string;
  readonly row: number;
  readonly screen: CrtScreen;
  readonly canvas: HTMLCanvasElement;
  readonly context: CanvasRenderingContext2D;
  sheet: ImageBitmap | null;
  rom: RomInfo | null;
  accent: string;
  /** 燈箱已經換成這一款。 */
  signed: boolean;
  shown: number;
  /** 這一款播到什麼時候。 */
  until: number;
  loading: boolean;
}

interface Host {
  find(file: string): RomInfo | undefined;
  /** 燈箱換成這款遊戲。 */
  sign(row: number, rom: RomInfo, accent: string): void;
}

export class ArcadeClips {
  private readonly stands: Stand[];
  private list: ClipList | null = null;
  private asked = false;
  private nextSign = 0;
  /** 還沒播過的，輪完一遍再重來。 */
  private queue: Clip[] = [];

  constructor(machines: Array<{ id: string; screen: CrtScreen }>, private readonly host: Host) {
    this.stands = machines.map(({ id, screen }, row) => {
      const [canvas, context] = makeCanvas(160, 120, SOLID);
      return { id, row, screen, canvas, context, sheet: null, rom: null, accent: '', signed: false, shown: -1, until: 0, loading: false };
    });
  }

  /** 那一台正在播哪一款。 */
  playing(id: string): RomInfo | null { return this.stands.find((stand) => stand.id === id)?.rom ?? null; }

  /**
   * @param visible 那台的螢幕看不看得到
   * @param taken 正在玩遊戲的那台，先不要動它
   */
  update(now: number, visible: (screen: CrtScreen) => boolean, taken: CrtScreen | null): void {
    for (const stand of this.stands) {
      if (stand.screen === taken || !visible(stand.screen)) continue;
      if (!this.list) { this.ask(); return; }
      if (now > stand.until && !stand.loading) void this.change(stand, now);
      if (!stand.sheet) continue;
      // 三台輪流換下一格，不會擠在同一幀。
      const { frame: [w, h], columns, rows, fps } = this.list, at = Math.floor(now / 1000 * fps + stand.row / this.stands.length) % (columns * rows);
      // 剛玩完遊戲的那台，畫面和燈箱都換回原本在播的這一款。
      if (stand.screen.canvas !== stand.canvas) { this.show(stand); stand.shown = -1; stand.signed = false; }
      if (!stand.signed && stand.rom && now > this.nextSign) { stand.signed = true; this.nextSign = now + TURN; this.host.sign(stand.row, stand.rom, stand.accent); }
      if (at === stand.shown) continue;
      stand.shown = at;
      stand.context.drawImage(stand.sheet, at % columns * w, Math.floor(at / columns) * h, w, h, 0, 0, stand.canvas.width, stand.canvas.height);
      stand.screen.refresh();
    }
  }

  private show({ screen, canvas }: Stand): void {
    screen.setPower(true);
    screen.setOsd('');
    screen.setSource(canvas, canvas.width / canvas.height);
    screen.setSignal(true, true);
  }

  private ask(): void {
    if (this.asked) return;
    this.asked = true;
    void fetch(getPublicAssetUrl('assets/room3d/arcade/clips.json')).then((response) => (response.ok ? response.json() as Promise<ClipList> : null)).then((list) => {
      if (!list) return;
      list.clips = list.clips.filter((clip) => this.host.find(clip.file));
      if (list.clips.length) this.list = list;
    }).catch(() => { this.asked = false; });
  }

  private next(): Clip | null {
    const busy = new Set(this.stands.map((stand) => stand.rom?.file));
    if (!this.queue.length) this.queue = [...this.list!.clips].sort(() => Math.random() - 0.5);
    const at = this.queue.findIndex((clip) => !busy.has(clip.file));
    return at < 0 ? null : this.queue.splice(at, 1)[0];
  }

  private async change(stand: Stand, now: number): Promise<void> {
    const clip = this.next();
    if (!clip) { stand.until = now + STAY; return; }
    stand.loading = true;
    const first = !stand.sheet;
    try {
      const response = await fetch(getPublicAssetUrl(`assets/room3d/arcade/${clip.image}`));
      if (!response.ok) throw new Error(clip.image);
      const sheet = await createImageBitmap(await response.blob());
      stand.sheet?.close();
      stand.sheet = null;
      if (!first) {
        // 換下一款之前，先回到等人投幣的畫面。
        stand.screen.setOsd('INSERT COIN', 'FREE PLAY');
        await new Promise((resolve) => setTimeout(resolve, PAUSE));
      }
      const rom = this.host.find(clip.file)!, { frame: [w, h] } = this.list!;
      stand.canvas.width = w;
      stand.canvas.height = h;
      stand.sheet = sheet;
      stand.rom = rom;
      stand.accent = clip.accent;
      stand.signed = false;
      stand.shown = -1;
      // 三台錯開，不會同時一起換。
      stand.until = performance.now() + STAY + stand.row * 9000;
      if (stand.screen.canvas === stand.canvas) stand.screen.setOsd('');
    } catch { stand.until = performance.now() + STAY; }
    stand.loading = false;
  }

  dispose(): void { for (const { sheet } of this.stands) sheet?.close(); }
}
