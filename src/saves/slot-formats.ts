/**
 * 各核心的玩家存檔用哪一種內容格式。
 * 存讀（native-saves、fbneo-adapter）與騰空間（local-space）共用這一份，兩邊的認定才會一致。
 */
import { BASE64_SLOT_FORMAT, type SlotFormat, textSlotFormat } from './persistent-slot';

/** 自製 FC 核心可跨重新整理的存檔開頭；沒有這個開頭的是更早的格式，現在讀不了。 */
const NES_PERSISTENT_STATE_PREFIX = 'NES-SAVE-1:';


export function isNesPersistentState(state: string | null): state is string {
  return Boolean(state?.startsWith(NES_PERSISTENT_STATE_PREFIX));
}


export const NES_SLOT_FORMAT = textSlotFormat(isNesPersistentState);

export const TEXT_SLOT_FORMAT = textSlotFormat();


/**
 * 由存檔 key 裡的核心標籤取得格式；不歸 persistent-slot 管的標籤回傳 null
 * （EmulatorJS 的 snes9x 先讀 IndexedDB，規則相反，讀檔時會自己搬）。
 */
export function slotFormatForTag(tag: string): SlotFormat<string> | SlotFormat<Uint8Array> | null {
  switch (tag) {
    case 'nes': return NES_SLOT_FORMAT;
    case 'gb':
    case 'gg':
    case 'snes': return TEXT_SLOT_FORMAT;
    case 'fbneo': return BASE64_SLOT_FORMAT;
    default: return null;
  }
}
