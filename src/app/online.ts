/**
 * 連線功能的接點。模擬迴圈和存檔只認得這裡，不知道網路的事。
 * 沒有開啟連線的版本（GitHub Pages）這裡永遠是空的，連線的程式也不會打包進去。
 */

/** 1P、2P 各自按著哪些鍵，一個位元一顆。 */
export type Pads = readonly [number, number];

/** 有朋友一起玩或觀戰時，每一格都要先問過它。 */
export interface FrameGate {
  /**
   * 下一格兩位玩家的按鍵；null 是還在等對方，先不要跑。
   * @param own 這台裝置上 1P、2P 現在按著的
   */
  next(own: Pads): Pads | null;
  /** 跑完一格了。 */
  done(): void;
  /** 一格的時間要乘多少：超前的一邊慢一點點，等另一邊。 */
  readonly pace: number;
}

export const online = {
  gate: null as FrameGate | null,
  /** 這一局是朋友的（一起玩、觀戰、幫忙過關）：不能寫進自己的存檔。 */
  borrowed: false,
  /** 接下來要載入的那一局是朋友的。 */
  borrowNext: false,
  /** 房主讀了檔或重置了遊戲：讓大家重新對齊。 */
  resync: null as (() => void) | null,
  /** 一局開始跑、快要結束的時候。 */
  onStart: null as (() => void) | null,
  onEnd: null as (() => void) | null,
  /** 從備份檔還原了哪幾格存檔。 */
  onRestore: null as ((keys: string[]) => void) | null,
  /** 疊在畫面上的卡片（邀請、好友、帳號），手機的返回鍵要能收起來。 */
  card: null as { isOpen(): boolean; close(): void } | null,
};

/** 這一局不能做的事；可以做就回傳 null。 */
export function onlineRefusal(what: 'save' | 'load'): string | null {
  if (!online.borrowed) return null;
  if (what === 'save') return '這一局是朋友的，不會存進你的存檔';
  return online.gate ? '一起玩的時候，由開房間的人讀檔' : null;
}
