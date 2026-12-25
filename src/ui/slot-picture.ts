/**
 * 存檔格最左邊的小圖（手機 ☰ 與電腦選單共用）。
 */
export interface SlotLook {
  /** 這一格有存檔。 */
  saved: boolean;
  /** 存檔當時的畫面；舊的存檔沒有拍到就是 null。 */
  picture: string | null;
}

/** @returns 更新這一格的圖；傳 null 代表這款遊戲沒有即時存檔，整個圖框收起來。 */
export function mountSlotPicture(row: HTMLElement): (look: SlotLook | null) => void {
  const box = document.createElement('span');
  box.className = 'slot-picture';
  const image = document.createElement('img');
  image.alt = '';
  image.draggable = false;
  box.append(image);
  row.prepend(box);
  const show = (look: SlotLook | null): void => {
    row.classList.toggle('has-picture', look !== null);
    box.hidden = look === null;
    box.dataset.look = look?.picture ? 'picture' : look?.saved ? 'saved' : 'empty';
    image.hidden = !look?.picture;
    if (look?.picture) image.src = look.picture;
    else image.removeAttribute('src');
  };
  show(null);
  return show;
}
