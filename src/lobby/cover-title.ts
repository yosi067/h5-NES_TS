/**
 * 封面的大標題：每台裝置的字型寬窄不同，量過實際寬度，放不下才縮小，
 * 免得右邊被切掉，或壓到旁邊的電視與「進入房間」。放得下就維持樣式表裡的大小。
 */
export function fitCoverTitle(): void {
  const title = document.querySelector<HTMLElement>('.lobby-cover-header .brand-name');
  if (!title) return;
  title.style.fontSize = '';
  const box = title.getBoundingClientRect();
  if (box.width === 0) return;

  // 手機橫放時「進入房間」和標題在同一列，標題只能用到它的左邊。
  const banner = document.getElementById('room3d-banner')?.getBoundingClientRect();
  const beside = banner !== undefined && banner.left > box.left && banner.top < box.bottom && banner.bottom > box.top;
  const room = (beside ? Math.min(box.right, banner.left - 10) : box.right) - box.left;

  const text = document.createRange();
  text.selectNodeContents(title);
  const width = text.getBoundingClientRect().width;
  if (width > room) title.style.fontSize = `${(Number.parseFloat(getComputedStyle(title).fontSize) * room / width).toFixed(1)}px`;
}


/** 視窗變寬變窄、手機轉向、從遊戲回到大廳都要重新量。 */
export function setupCoverTitle(): void {
  const title = document.querySelector<HTMLElement>('.lobby-cover-header .brand-name');
  if (!title || typeof ResizeObserver === 'undefined') return;
  let width = 0;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    fitCoverTitle();
  }).observe(title);
}
