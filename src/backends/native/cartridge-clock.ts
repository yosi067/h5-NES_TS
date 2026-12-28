/**
 * 卡帶裡有時鐘的遊戲（天外魔境 ZERO）。
 *
 * 玩的時候時鐘照遊戲裡的時間走；關機、暫停、手機鎖住的那段時間，要由這裡告訴它現在幾點，它才追得上。
 * 沒有時鐘的遊戲不理會。
 */
import { online } from '../../app/online';
import { runtime } from '../../app/runtime';

/** 和朋友一起的時候不說：兩邊的時鐘要走得一模一樣。 */
export function tellClock(): void {
  if (!online.gate && !online.borrowed) runtime.nes?.setClock(Math.floor(Date.now() / 1000));
}
