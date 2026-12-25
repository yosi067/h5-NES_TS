/**
 * 收藏室的電視：沒有人在玩的時候，播 FC 遊戲自己的示範，可以一台一台轉。
 * 轉台時先閃一下雜訊，角落出現頻道號碼；畫面由 demo-player 提供。
 */
import type { RomInfo } from '../app/types';
import { type Channel, DemoPlayer, loadChannels } from './demo-player';
import type { CrtScreen } from './screen';
import { sfx } from './sfx';

const KEY = 'h5emu.room3d-tv.v1';
/** 雜訊至少閃多久、頻道號碼停留多久（毫秒）。 */
const STATIC = 260, NUMBER = 2600;

export class RoomTv {
  private readonly player = new DemoPlayer();
  private list: Array<{ id: string; rom: RomInfo }> = [];
  private at = 0;
  /** 雜訊要閃到什麼時候；0 代表沒有在轉台。 */
  private changing = 0;
  private numberUntil = 0;
  private seen = -1;
  private starting = false;
  /** 下載不到的那一台，就停在靜止的畫面。 */
  private broken = '';

  constructor(private readonly screen: CrtScreen) {}

  get ready(): boolean { return this.list.length > 0; }
  get number(): number { return this.at + 1; }
  get count(): number { return this.list.length; }
  get rom(): RomInfo | null { return this.list[this.at]?.rom ?? null; }
  get canvas(): HTMLCanvasElement { return this.player.canvas; }

  /** 某一款遊戲在哪一台播；沒有就回傳 null。 */
  channelOf(file: string): Channel | null {
    const item = this.list.find(({ rom }) => rom.file === file);
    return item ? { id: item.id, file } : null;
  }

  /** 進房間之前先把上次那一台的畫面準備好，電視一開始就不是黑的。 */
  async prepare(find: (file: string) => RomInfo | undefined): Promise<void> {
    const channels = await loadChannels();
    this.list = channels.flatMap(({ id, file }) => { const rom = find(file); return rom ? [{ id, rom }] : []; });
    let last = '';
    try { last = localStorage.getItem(KEY) ?? ''; } catch { /* 讀不到就從第一台開始 */ }
    this.at = Math.max(0, this.list.findIndex((item) => item.rom.file === last));
    const first = this.list[this.at];
    if (first) await this.player.tune({ id: first.id, file: first.rom.file });
  }

  /** 把示範畫面接到電視上；隨時可以重複呼叫。 */
  show(): void {
    if (this.changing) return;
    const { screen, player } = this;
    screen.setSource(player.lit ? player.canvas : null, 4 / 3);
    screen.setSignal(player.lit);
    if (!this.ready) screen.setOsd('H5-EMU', '選一片卡帶，插進主機');
    else if (!screen.badged) screen.setOsd('');
  }

  /** 換到前後第幾台。 */
  turn(way: number): void {
    if (!this.ready) return;
    const now = performance.now();
    this.at = (this.at + way + this.list.length) % this.list.length;
    const { rom, id } = this.list[this.at];
    try { localStorage.setItem(KEY, rom.file); } catch { /* 無痕模式下不保存 */ }
    sfx.channel();
    this.changing = now + STATIC;
    this.numberUntil = now + NUMBER;
    this.screen.setSignal(false, true);
    this.screen.setChannel(this.number);
    void this.player.tune({ id, file: rom.file });
  }

  /**
   * 每一幀呼叫。模擬器是真的在跑，所以看得到電視時才播，並限制佔用多少運算。
   * @param share 最多用掉幾成運算；0 代表先停著
   * @returns 電視上的東西變了，要重新上傳並重畫
   */
  update(now: number, share: number): boolean {
    const { player } = this;
    let changed = false;
    if (this.numberUntil && now > this.numberUntil) { this.numberUntil = 0; this.screen.setChannel(null); changed = true; }
    if (this.changing) {
      // 網路慢的時候，雜訊多閃一會兒等畫面到。
      if (now < this.changing || (!player.lit && now < this.changing + 4000)) return true;
      this.changing = 0;
      this.show();
      changed = true;
    }
    if (share && this.ready) {
      if (player.live) player.step(now, share);
      else if (!this.starting && this.broken !== player.channel?.file) {
        // 第一次看到這一台才下載卡帶。
        const file = player.channel?.file ?? '';
        this.starting = true;
        void player.play().then((ok) => {
          this.starting = false;
          // 等待期間又轉走了就不算壞掉。
          if (!ok && player.channel?.file === file) this.broken = file;
        });
      }
    }
    if (player.version !== this.seen) { this.seen = player.version; changed = true; }
    return changed;
  }

  /** 開始玩遊戲或離開房間：釋放模擬器，畫面留著，回來再接。 */
  rest(): void {
    this.player.stop();
    this.changing = this.numberUntil = 0;
    this.screen.setChannel(null);
  }
}
