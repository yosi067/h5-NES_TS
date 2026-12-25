/**
 * 遊戲幣與收藏玩具的紀錄：玩遊戲會得到遊戲幣，拿去扭蛋機轉收藏玩具。
 * 純計算，不碰 3D；只用自己的一筆紀錄，和遊戲存檔無關。
 */
export const COINS_KEY = 'h5emu.room3d-coins.v1';
/** 玩幾秒得一枚、一開始送幾枚、最多存幾枚。 */
export const COIN_SECONDS = 300, GIFT = 3, MOST = 99;
/** 一次最多算四小時：開著忘了關不算在玩。 */
const LONGEST = 4 * 3600;

export interface Purse {
  coins: number;
  /** 還沒滿一枚的秒數，下次接著算。 */
  seconds: number;
  /** 收集到的玩具，先拿到的在前面。 */
  toys: string[];
}

export interface ToyInfo { id: string; name: string; line: string; secret?: boolean }

/** 展示櫃由左到右、由上到下的順序。 */
export const TOYS: readonly ToyInfo[] = [
  { id: 'toy_console', name: '紅白小主機', line: '兩支手把，一定要搶一號那支' },
  { id: 'toy_handheld', name: '灰色小掌機', line: '四顆電池，玩一整個暑假' },
  { id: 'toy_stick', name: '大搖桿', line: '搓招專用，拍壞不賠' },
  { id: 'toy_cabinet', name: '迷你街機', line: '投幣口太小，零錢放不進去' },
  { id: 'toy_heart', name: '像素愛心', line: '補滿一格血' },
  { id: 'toy_coin', name: '幸運金幣', line: '不能拿去買飲料' },
  { id: 'toy_dino', name: '小恐龍', line: '會噴火，但是不好意思噴' },
  { id: 'toy_ufo', name: '飛碟', line: '它來地球只為了借卡帶' },
  { id: 'toy_robot', name: '鐵皮機器人', line: '背後的發條可以轉' },
  { id: 'toy_luckycat', name: '招財貓', line: '專招好遊戲' },
  { id: 'toy_duck', name: '黃色小鴨', line: '卡關的時候可以跟牠講' },
  { id: 'toy_onigiri', name: '飯糰君', line: '玩太久忘記吃飯時的救星' },
  { id: 'toy_pudding', name: '布丁', line: '冰箱裡最後一個，先說先贏' },
  { id: 'toy_octopus', name: '小章魚', line: '八隻腳，一個人玩四人對戰' },
  { id: 'toy_ghost', name: '小幽靈', line: '關燈之後才開始玩' },
  { id: 'toy_boba', name: '珍珠奶茶', line: '半糖少冰' },
  { id: 'toy_chest', name: '寶箱', line: '點一下可以打開' },
  { id: 'toy_goldcart', name: '黃金卡帶', line: '傳說中只出過這一片', secret: true },
];
/** 收集到這麼多件以後，神祕的那一件才會出現。 */
const SECRET_AFTER = 9;

export function parsePurse(raw: string | null): Purse {
  const fresh: Purse = { coins: GIFT, seconds: 0, toys: [] };
  try {
    const value = JSON.parse(raw ?? '') as Partial<Purse> | null;
    if (!value || typeof value !== 'object') return fresh;
    const number = (input: unknown, most: number, otherwise: number) => (typeof input === 'number' && Number.isFinite(input) ? Math.min(most, Math.max(0, input)) : otherwise);
    const known = new Set(TOYS.map((toy) => toy.id));
    return {
      coins: Math.floor(number(value.coins, MOST, GIFT)), seconds: number(value.seconds, COIN_SECONDS, 0),
      toys: Array.isArray(value.toys) ? [...new Set(value.toys)].filter((id): id is string => typeof id === 'string' && known.has(id)) : [],
    };
  } catch { return fresh; }
}

/** 玩了一段時間。@returns 多了幾枚 */
export function earn(purse: Purse, seconds: number): number {
  const total = purse.seconds + Math.min(LONGEST, Math.max(0, seconds)), coins = Math.floor(total / COIN_SECONDS);
  purse.seconds = total - coins * COIN_SECONDS;
  const added = Math.min(coins, MOST - purse.coins);
  purse.coins += added;
  return added;
}

/** 另外送的遊戲幣（每日小挑戰）；一樣最多存到 MOST 枚。 */
export function award(purse: Purse, coins: number): void { purse.coins = Math.min(MOST, purse.coins + Math.max(0, Math.floor(coins))); }

/** 還沒收集到的裡面挑一件，不會重複；全部收齊了回傳 null。 */
export function drawToy(purse: Purse, random: () => number = Math.random): ToyInfo | null {
  const left = TOYS.filter((toy) => !purse.toys.includes(toy.id)), open = left.filter((toy) => !toy.secret || purse.toys.length >= SECRET_AFTER);
  const from = open.length ? open : left;
  return from.length ? from[Math.min(from.length - 1, Math.floor(random() * from.length))] : null;
}

/** 計算真的在玩的時間：切到別的分頁時不算。 */
export class PlayTimer {
  private total = 0;
  private since: number | null = null;

  get running(): boolean { return this.since !== null; }
  start(now: number): void { this.total = 0; this.since = now; }
  pause(now: number): void { if (this.since === null) return; this.total += now - this.since; this.since = null; }
  resume(now: number): void { this.since ??= now; }
  /** 到目前為止玩了幾秒，繼續算。 */
  read(now: number): number { return (this.total + (this.since === null ? 0 : now - this.since)) / 1000; }
  /** @returns 總共玩了幾秒 */
  stop(now: number): number { this.pause(now); const { total } = this; this.total = 0; return total / 1000; }
}

/** 玩了多久，用平常說話的方式。 */
export function playedText(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return '不到 1 分鐘';
  return minutes < 60 ? `${minutes} 分鐘` : `${Math.floor(minutes / 60)} 小時${minutes % 60 ? ` ${minutes % 60} 分` : ''}`;
}
