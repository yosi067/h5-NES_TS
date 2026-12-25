/**
 * 每款遊戲的短代號與分享網址。打包設定（vite.config.ts）也用這一份，所以這裡只做計算，不碰瀏覽器。
 */
import { crc32 } from '../app/crc32';

/** 由檔名算出來的代號。檔名不變，代號就不會變，分享出去的連結一直有效。 */
export function gameId(file: string): string {
  return crc32(new TextEncoder().encode(file)).toString(36);
}

/** 這款遊戲的預覽頁放在網站的哪裡；打包時產生，見 share-page.ts。 */
export function sharePath(file: string): string {
  return `g/${gameId(file)}/`;
}

/** 從網址讀出代號：?g=代號；沒有網路時打開預覽頁會直接進大廳，所以 /g/代號/ 也認得。 */
export function idFromAddress(address: string): string | null {
  const { pathname, searchParams } = new URL(address);
  const id = searchParams.get('g') ?? /\/g\/([^/]+)\/(?:index\.html)?$/.exec(pathname)?.[1];
  return id && /^[0-9a-z]{1,8}$/.test(id) ? id : null;
}

/** 清單裡的名稱去掉最後的主機標記。 */
export function displayTitle(name: string): string {
  return name
    .replace(/\s*\((?:NES|FC|GB|GBC|GG|SMS|MD|Mega\s+Drive|Genesis|SFC|SNES|N64|FBNeo\s+Arcade|Arcade)\)\s*$/i, '')
    .trim();
}
