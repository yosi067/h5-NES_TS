/** 每日小挑戰面板的內容：題目、進度，以及蓋紅色「甲上」章的集點卡。 */
import { escapeHtml } from '../ui/html';
import { CARD, CARD_PRIZE, PRIZE } from './daily';

export interface DailyView {
  /** 今天是幾月幾日。 */
  date: string;
  goal: string;
  note: string;
  /** 0 到 1。 */
  ratio: number;
  done: boolean;
  /** 集點卡蓋了幾格。 */
  stamps: number;
  /** 最後那一格是剛剛才蓋的，打開時要看著它蓋下去。 */
  fresh: boolean;
  /** 主要的那一顆按鈕寫什麼；空的代表不需要。 */
  go: string;
  /** 還可不可以換一題。 */
  swap: boolean;
}

/** 每一格的章歪的角度都不一樣，才像是真的蓋上去的。 */
const TILTS = [-9, 6, -4, 11, -7, 3, -12];

export function dailyHtml({ date, goal, note, ratio, done, stamps, fresh }: DailyView): string {
  const percent = Math.round(ratio * 100), coins = PRIZE + (done && stamps === CARD ? CARD_PRIZE : 0);
  const cells = Array.from({ length: CARD }, (_, i) => {
    const on = i < stamps, last = i === CARD - 1;
    return `<i class="${on ? 'is-on' : ''}${on && fresh && i === stamps - 1 ? ' is-new' : ''}" style="--tilt:${TILTS[i % TILTS.length]}deg">${last ? `+${CARD_PRIZE}` : i + 1}</i>`;
  }).join('');
  return `
    <p class="r3-daily-head"><b>今天的小挑戰</b><span>${escapeHtml(date)}</span></p>
    <strong class="r3-daily-goal">${escapeHtml(goal)}</strong>
    <div class="r3-daily-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${escapeHtml(note)}"><i style="width:${percent}%"></i></div>
    <p class="r3-daily-note"><span>${done ? '完成了，明天換新的題目' : escapeHtml(note)}</span><span>${done ? '得到' : '完成送'} ${coins} 枚遊戲幣</span></p>
    <div class="r3-daily-card" role="img" aria-label="集點卡蓋了 ${stamps} 格，集滿 ${CARD} 格再送 ${CARD_PRIZE} 枚遊戲幣"><div>${cells}</div><small>集滿 ${CARD} 格，再送 ${CARD_PRIZE} 枚遊戲幣</small></div>`;
}
