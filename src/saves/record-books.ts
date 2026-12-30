/**
 * 滿級紀錄怎麼放進各款遊戲的存檔：哪幾格是空的、放進去、記住放過了。
 *
 * 「空的」照遊戲自己的判斷，看不準的一律當作有人用。放過了記在存檔裡遊戲用不到的地方，
 * 所以跟著備份、帳號同步和即時存檔走；玩家之後刪掉或蓋掉，也不會再放一次。
 */
export interface Book {
  /** 存檔裡有幾格 */
  slots: number;
  /** 遊戲裡怎麼叫這一格 */
  slotName(slot: number): string;
  used(save: Uint8Array, slot: number): boolean;
  /** 只動這一格（和遊戲自己記的總帳），別格原封不動 */
  put(save: Uint8Array, slot: number, record: Uint8Array): void;
  /** 放過哪幾份：第 n 份是位元 n */
  given(save: Uint8Array): number;
  remember(save: Uint8Array, given: number): void;
}

const word = (b: Uint8Array, at: number): number => b[at] << 8 | b[at + 1];
const setWord = (b: Uint8Array, at: number, value: number): void => { b[at] = value >> 8; b[at + 1] = value; };
const sum = (b: Uint8Array, from: number, to: number): number => { let total = 0; for (let i = from; i < to; i++) total += b[i]; return total & 0xFFFF; };
const text = (b: Uint8Array, at: number, wanted: string): boolean => [...wanted].every((letter, i) => b[at + i] === letter.charCodeAt(0));

const MARK = 'H5R';

/** 在用不到的地方記四個位元組：「H5R」和放過哪幾份。 */
export const readMark = (b: Uint8Array, at: number): number => text(b, at, MARK) ? b[at + 3] : 0;
export function writeMark(b: Uint8Array, at: number, given: number): void {
  for (let i = 0; i < MARK.length; i++) b[at + i] = MARK.charCodeAt(i);
  b[at + 3] = given;
}

const numbered = (slot: number): string => `第 ${slot + 1} 格`;


// ---- 薩爾達傳說 時之笛（SRAM 32 KB，核心每四個位元組反過來存） ----

const OOT_SLOT = 0x1450, OOT_SUM = 0x1352, OOT_USED = 0x1C, OOT_MARK = 0x7FF0;
/** 檔頭：聲音、鎖定方式、語言，後面是遊戲認得這份存檔的記號。 */
const OOT_HEAD = [0x98, 0x09, 0x10, 0x21, 0x5A, 0x45, 0x4C, 0x44, 0x41];
const ootAt = (slot: number): number => 0x20 + slot * OOT_SLOT;

function turned(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i ^ 3] = b[i];
  return out;
}

export const OCARINA: Book = {
  slots: 3,
  slotName: numbered,
  // 每格另有一份備份；哪一份寫著 ZELDAZ 都算有人用，檢查碼不對的也不去動它。
  used: (save, slot) => { const b = turned(save); return [slot, slot + 3].some((copy) => text(b, ootAt(copy) + OOT_USED, 'ZELDAZ')); },
  put(save, slot, record) {
    const b = turned(save);
    OOT_HEAD.forEach((value, i) => { b[3 + i] = value; });
    for (const copy of [slot, slot + 3]) { b.fill(0, ootAt(copy), ootAt(copy) + OOT_SLOT); b.set(record, ootAt(copy)); }
    save.set(turned(b));
  },
  given: (save) => readMark(turned(save), OOT_MARK),
  remember(save, given) { const b = turned(save); writeMark(b, OOT_MARK, given); save.set(turned(b)); },
};

/** 時之笛的檢查碼：兩個位元組一組全部加起來。 */
export function ootSum(record: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < OOT_SUM + 2; i += 2) if (i !== OOT_SUM) total += word(record, i);
  return total & 0xFFFF;
}


// ---- 超級瑪利歐 64（EEPROM 512 位元組：四格各兩份，後面是兩份選單資料） ----

const SM64_FILE = 0x38, SM64_FLAGS = 0x08, SM64_MENU = 0x1C0, SM64_MENU_SIZE = 0x20, SM64_SPARE = 0x12;
const FILE_MAGIC = 0x4441, MENU_MAGIC = 0x4849;
/** 每段最後四個位元組是記號和檢查碼。 */
const sealed = (b: Uint8Array, at: number, size: number, magic: number): boolean => word(b, at + size - 4) === magic && word(b, at + size - 2) === sum(b, at, at + size - 2);
function seal(b: Uint8Array, at: number, size: number, magic: number): void {
  setWord(b, at + size - 4, magic);
  setWord(b, at + size - 2, sum(b, at, at + size - 2));
}
const menus = [SM64_MENU, SM64_MENU + SM64_MENU_SIZE];
const goodMenu = (b: Uint8Array): number | undefined => menus.find((at) => sealed(b, at, SM64_MENU_SIZE, MENU_MAGIC));

export const MARIO64: Book = {
  slots: 4,
  slotName: (slot) => `MARIO ${'ABCD'[slot]}`,
  used: (save, slot) => [0, 1].some((copy) => { const at = (slot * 2 + copy) * SM64_FILE; return sealed(save, at, SM64_FILE, FILE_MAGIC) && (save[at + SM64_FLAGS + 3] & 1) === 1; }),
  put(save, slot, record) { for (const copy of [0, 1]) save.set(record, (slot * 2 + copy) * SM64_FILE); },
  // 整個 512 位元組都有人用，只有選單資料裡留了十個空的。
  given(save) { const at = goodMenu(save); return at === undefined ? 0 : readMark(save, at + SM64_SPARE); },
  remember(save, given) {
    const from = goodMenu(save);
    // 全新的卡帶：四格的金幣紀錄誰先誰後，照遊戲自己的初值。
    const menu = from === undefined ? new Uint8Array(SM64_MENU_SIZE) : save.slice(from, from + SM64_MENU_SIZE);
    if (from === undefined) [0x3FFFFFFF, 0x2AAAAAAA, 0x15555555, 0].forEach((ages, i) => { setWord(menu, i * 4, ages >>> 16); setWord(menu, i * 4 + 2, ages & 0xFFFF); });
    writeMark(menu, SM64_SPARE, given);
    seal(menu, 0, SM64_MENU_SIZE, MENU_MAGIC);
    for (const at of menus) save.set(menu, at);
  },
};


// ---- 超任的四款：電池存檔 32 KB，遊戲只看得到前 8 KB，記號放在它看不到的最後面 ----

const SFC_MARK = 0x7FF0;
const given = (save: Uint8Array): number => readMark(save, SFC_MARK);
const remember = (save: Uint8Array, which: number): void => writeMark(save, SFC_MARK, which);
/** 超任的低位元組在前面。 */
const low = (b: Uint8Array, at: number): number => b[at] | b[at + 1] << 8;
const setLow = (b: Uint8Array, at: number, value: number): void => { b[at] = value; b[at + 1] = value >> 8; };


// 太空戰士 6：三格，檢查碼在每格最後。四個記號一個都不在，遊戲開機就把整片清掉。

const FF6_SLOT = 0xA00, FF6_SUM = 0x9FE, FF6_SEEN = 0x2000, FF6_MARKS = [0x1FF8, 0x1FFA, 0x1FFC, 0x1FFE], SQUARE_MARK = 0xE41B;
const ff6Kept = (b: Uint8Array): boolean => FF6_MARKS.some((at) => low(b, at) === SQUARE_MARK);

export const FINAL6: Book = {
  slots: 3,
  slotName: numbered,
  // 檢查碼不對的，遊戲會說是空的；裡面有東西就不去動它。
  used: (save, slot) => ff6Kept(save) && save.subarray(slot * FF6_SLOT, (slot + 1) * FF6_SLOT).some((value) => value !== 0),
  put(save, slot, record) {
    if (!ff6Kept(save)) {
      save.fill(0, 0, FF6_SEEN);
      for (const at of FF6_MARKS) setLow(save, at, SQUARE_MARK);
    }
    const at = slot * FF6_SLOT;
    save.set(record, at);
    setLow(save, at + FF6_SUM, sum(save, at, at + FF6_SUM));
  },
  given, remember,
};


// 超時空之鑰：三格，檢查碼和記號另外放在一起。

const CT_SLOT = 0xA00, CT_SUMS = 0x1FF0, CT_MARKS = 0x1FF8, CT_SHARED = 0x1FE0;

/** 從最後一個字往前加，進位加到下一次。 */
function ctSum(b: Uint8Array, slot: number): number {
  let total = 0, carry = 0;
  for (let at = (slot + 1) * CT_SLOT - 2; at >= slot * CT_SLOT; at -= 2) {
    total += low(b, at) + carry;
    carry = total >> 16;
    total &= 0xFFFF;
  }
  return total;
}

export const CHRONO: Book = {
  slots: 3,
  slotName: numbered,
  used: (save, slot) => low(save, CT_MARKS + slot * 2) === SQUARE_MARK,
  put(save, slot, record) {
    // 還沒有人存過：游標、第幾輪、破關過沒有都還不算數，和遊戲第一次存檔一樣先清掉。
    if (![0, 1, 2].some((one) => CHRONO.used(save, one))) save.fill(0, CT_SHARED, CT_SHARED + 3);
    save.set(record, slot * CT_SLOT);
    setLow(save, CT_SUMS + slot * 2, ctSum(save, slot));
    setLow(save, CT_MARKS + slot * 2, SQUARE_MARK);
  },
  given, remember,
};


// 聖劍傳說 2：四格，每格在 0x1000 之後另有一份備份；前後各一個記號，檢查碼緊接在前面那個之後。

const SOM_SLOT = 0x400, SOM_COPY = 0x1000, SOM_START = 0xC5, SOM_LAST = 0x2BB, SOM_END = 0x3A, SOM_NEWEST = 0x2B8, SOM_CURSOR = 0x1FFF;
const somCopies = (slot: number): number[] => [slot * SOM_SLOT, slot * SOM_SLOT + SOM_COPY];
const somUsed = (b: Uint8Array, at: number): boolean => b[at] === SOM_START && b[at + SOM_LAST] === SOM_END;

export const MANA2: Book = {
  slots: 4,
  slotName: numbered,
  used: (save, slot) => somCopies(slot).some((at) => somUsed(save, at)),
  put(save, slot, record) {
    // 每格都記著「整片卡帶存到第幾次」，照玩家那幾格的寫，遊戲才會接著數。
    const other = [0, 1, 2, 3].flatMap((one) => one === slot ? [] : somCopies(one)).find((at) => somUsed(save, at));
    const newest = other === undefined ? record[SOM_NEWEST] : save[other + SOM_NEWEST];
    // 還沒有人存過：讀檔畫面的游標停在放進去的這一格。
    if (other === undefined) save[SOM_CURSOR] = slot;
    for (const at of somCopies(slot)) {
      save.set(record, at);
      save[at + SOM_NEWEST] = newest;
      setLow(save, at + 1, sum(save, at + 3, at + SOM_LAST));
    }
  },
  given, remember,
};


// 聖劍傳說 3：三格。視窗樣式和「上次用哪一格」每格都有，但遊戲只看第一格的。

const SD3_SLOT = 0x800, SD3_USED = 'exist   ', SD3_BODY = 0x70, SD3_SUM = 0x7FE, SD3_STYLE = 0x2E, SD3_CURSOR = 0x4E;

export const MANA3: Book = {
  slots: 3,
  slotName: numbered,
  used: (save, slot) => text(save, slot * SD3_SLOT, SD3_USED),
  put(save, slot, record) {
    const at = slot * SD3_SLOT;
    // 還沒有人存過：讀檔畫面的游標停在放進去的這一格。
    if (![0, 1, 2].some((one) => MANA3.used(save, one))) setLow(save, SD3_CURSOR, slot);
    const style = low(save, SD3_STYLE), cursor = low(save, SD3_CURSOR);
    save.set(record, at);
    setLow(save, at + SD3_STYLE, style);
    setLow(save, at + SD3_CURSOR, cursor);
    setLow(save, at + SD3_SUM, sum(save, at + SD3_BODY, at + SD3_SUM));
  },
  given, remember,
};


/** 每一款怎麼放。名字和 preset-records.ts、tools/records/games.json 裡的一樣。 */
export const BOOKS: Record<string, Book> = { ocarina: OCARINA, mario64: MARIO64, ff6: FINAL6, chrono: CHRONO, mana2: MANA2, mana3: MANA3 };
