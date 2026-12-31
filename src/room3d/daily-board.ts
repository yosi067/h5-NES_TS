/**
 * 每日小挑戰在房間裡的那一面：左上角的按鈕和面板、帶玩家去做得到的地方、完成時送遊戲幣。
 * 題目和進度怎麼算在 daily.ts。
 */
import type { RomInfo, SystemKey } from '../app/types';
import { genreGroupOf } from '../catalog/genre-groups';
import { getRomDisplayName } from '../catalog/machines';
import { getRomMagazineMeta } from '../data/rom-metadata';
import { countPlay, DAILY_KEY, type DailyGame, type DailyLog, dayOf, finish, parseDaily, progressOf, readyDay, type Shelf, stampsOf, swapGoal, type Way, waysTo, wouldFinish } from './daily';
import type { Hud } from './hud';
import { photoDate } from './photo-wall';
import { thump } from './room-pad';
import { sfx } from './sfx';

export interface DailyHost extends Shelf {
  hud: Hud;
  /** 以前玩過的；玩完一款就加進來。 */
  known: Set<string>;
  /** 從架上拿起這一款來看。 */
  show(file: string): void;
  visit(place: Way): void;
  award(coins: number): void;
  save(key: string, value: string): void;
  load(key: string): string | null;
}

export function dailyGame(system: SystemKey, rom: RomInfo): DailyGame {
  const { year, genre, players } = getRomMagazineMeta(rom);
  // N64 在這裡只有一支手把，寫著 1～4 人也找不了人一起玩。
  return { file: rom.file, title: getRomDisplayName(rom), system, year: Number(/\d{4}/.exec(year)?.[0] ?? 9999), genre: genreGroupOf(genre), duo: system !== 'n64' && /\D[2-9]/.test(players) };
}

const GO: Record<Way, string> = { gacha: '去扭蛋機', tv: '去看電視', arcade: '去街機區' };

export class DailyBoard {
  private log: DailyLog;
  /** 這一場已經告訴過他完成了。 */
  private told = false;
  private last = '';

  constructor(private readonly host: DailyHost) {
    this.log = parseDaily(host.load(DAILY_KEY), dayOf(new Date()));
    this.refresh();
  }

  private save(): void { this.host.save(DAILY_KEY, JSON.stringify(this.log)); }

  /** 過了半夜就換題目。 */
  turnPage(): void { if (this.log.day !== dayOf(new Date())) this.refresh(); }

  /** 照目前的紀錄重寫按鈕和面板。 */
  private refresh(): void {
    const { host } = this, { goal, day } = this.log, log = this.log = readyDay(this.log, dayOf(new Date()), host), progress = progressOf(log, host.games);
    if (log.goal !== goal || log.day !== day) this.save();
    if (!progress) { host.hud.setDaily(null); return; }
    const next = waysTo(log, host), go = log.done ? host.ways.has('gacha') ? '去轉扭蛋' : '' : 'way' in next ? GO[next.way] : !next.games.length ? '' : log.goal.startsWith('game:') ? '就玩這款' : '幫我挑一款';
    host.hud.setDaily({ date: photoDate(Date.now()), goal: progress.text, note: progress.note, ratio: progress.ratio, done: log.done, stamps: stampsOf(log), fresh: log.done && !log.seen, go, swap: !log.done && !log.swapped });
  }

  /** 面板打開了：剛完成的話，這時候才看著章蓋下去。 */
  opened(): void {
    if (!this.log.done || this.log.seen) return;
    this.log.seen = true;
    this.save();
    window.setTimeout(() => { sfx.tap(); thump(14); }, 380);
  }

  /** 面板上主要的那一顆：帶他去做得到這一題的地方。 */
  go(): void {
    const { host, log } = this, next = waysTo(log, host);
    if (log.done) { host.visit('gacha'); return; }
    if ('way' in next) { host.visit(next.way); return; }
    // 剛剛挑過又放回去的那一款，這次先不挑。
    const others = next.games.filter(({ file }) => file !== this.last), list = others.length ? others : next.games, pick = list[Math.floor(Math.random() * list.length)];
    if (!pick) return;
    this.last = pick.file;
    host.show(pick.file);
  }

  swap(): void {
    if (!swapGoal(this.log, this.host)) return;
    // 今天玩過的時間對新的題目也算數，有可能剛好已經完成。
    const prize = finish(this.log, this.host.games);
    if (prize) this.host.award(prize);
    this.save();
    this.refresh();
    if (prize) this.opened();
    this.host.hud.announce(progressOf(this.log, this.host.games)?.text ?? '');
  }

  /** 這一款是從扭蛋機、電視或街機區挑到的。 */
  came(way: Way, file: string): void {
    const list = this.log.via[way];
    if (list.includes(file)) return;
    list.push(file);
    this.save();
  }

  /** 玩了一段時間。@returns 剛好完成的話，送了幾枚遊戲幣 */
  settle(file: string, seconds: number): number {
    const { host } = this;
    this.log = readyDay(this.log, dayOf(new Date()), host);
    const prize = countPlay(this.log, host.games, file, seconds, !host.known.has(file));
    if (file) host.known.add(file);
    this.told = false;
    this.save();
    this.refresh();
    if (prize) host.award(prize);
    return prize;
  }

  /** 還在玩的時候隔幾秒看一次。@returns 剛剛完成了，要告訴他 */
  watch(file: string, seconds: number): boolean {
    if (this.told || !wouldFinish(this.log, this.host.games, file, seconds, !this.host.known.has(file))) return false;
    this.told = true;
    return true;
  }
}
