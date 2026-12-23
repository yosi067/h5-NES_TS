import { getPublicAssetUrl } from '../app/assets';

/** 給 CSS 變數用的完整網址；相對路徑寫在 CSS 變數裡，會以樣式檔的位置為準而找不到檔案。 */
export function pageAssetUrl(path: string): string {
  return new URL(getPublicAssetUrl(path), document.baseURI).href;
}
