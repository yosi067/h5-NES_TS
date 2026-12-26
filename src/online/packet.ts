/**
 * 遊戲中傳來傳去的封包。
 *
 * 第一個位元組留給位子編號：送出去時寫「給誰」，經過伺服器會換成「誰送的」（server/src/rooms.ts）；
 * 直接相連時送的人自己寫好，兩條路收到的東西就一樣（party.ts 的 post）。
 */
export const enum Kind { Input = 1, State = 2, Watch = 3, Check = 4, Pad = 5, Ping = 6, Pong = 7 }

/** 從哪一格開始的按鍵，一格一個數字。 */
export interface InputPacket {
  epoch: number;
  /** keys[0] 是第幾格。 */
  start: number;
  keys: number[];
  /** 對方的按鍵已經收到第幾格（不含）。 */
  ack: number;
  /** 對方的按鍵最近都提早幾格到；負的是等了幾格。 */
  spare: number;
  /** 房主決定的延遲；另一邊送 0。 */
  delay: number;
}

export function encodeInput({ epoch, start, keys, ack, spare, delay }: InputPacket): Uint8Array {
  const bytes = new Uint8Array(14 + keys.length * 2), view = new DataView(bytes.buffer);
  bytes[1] = Kind.Input; bytes[2] = epoch;
  view.setInt8(3, Math.max(-127, Math.min(127, spare)));
  view.setUint32(4, start); view.setUint32(8, ack);
  bytes[12] = delay; bytes[13] = keys.length;
  keys.forEach((key, i) => view.setUint16(14 + i * 2, key));
  return bytes;
}

export function decodeInput(bytes: Uint8Array): InputPacket | null {
  if (bytes.length < 14 || bytes.length !== 14 + bytes[13] * 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return {
    epoch: bytes[2], spare: view.getInt8(3), start: view.getUint32(4), ack: view.getUint32(8), delay: bytes[12],
    keys: Array.from({ length: bytes[13] }, (_, i) => view.getUint16(14 + i * 2)),
  };
}

/** 給觀戰的人：兩位玩家每一格的按鍵。 */
export function encodeWatch(epoch: number, start: number, pads: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const bytes = new Uint8Array(7 + pads.length * 4), view = new DataView(bytes.buffer);
  bytes[1] = Kind.Watch; bytes[2] = epoch;
  view.setUint32(3, start);
  pads.forEach(([one, two], i) => { view.setUint16(7 + i * 4, one); view.setUint16(9 + i * 4, two); });
  return bytes;
}

export function decodeWatch(bytes: Uint8Array): { epoch: number; start: number; pads: Array<[number, number]> } | null {
  if (bytes.length < 7 || (bytes.length - 7) % 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { epoch: bytes[2], start: view.getUint32(3), pads: Array.from({ length: (bytes.length - 7) / 4 }, (_, i): [number, number] => [view.getUint16(7 + i * 4), view.getUint16(9 + i * 4)]) };
}

/** 某一格畫面的指紋，用來確認兩邊還一樣。 */
export function encodeCheck(epoch: number, frame: number, print: number): Uint8Array {
  const bytes = new Uint8Array(11), view = new DataView(bytes.buffer);
  bytes[1] = Kind.Check; bytes[2] = epoch;
  view.setUint32(3, frame); view.setUint32(7, print);
  return bytes;
}

export function decodeCheck(bytes: Uint8Array): { epoch: number; frame: number; print: number } | null {
  if (bytes.length !== 11) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { epoch: bytes[2], frame: view.getUint32(3), print: view.getUint32(7) };
}

/** 遊戲現在的狀態：從第 frame 格接著跑。 */
export function encodeState(epoch: number, frame: number, zipped: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(7 + zipped.length);
  bytes[1] = Kind.State; bytes[2] = epoch;
  new DataView(bytes.buffer).setUint32(3, frame);
  bytes.set(zipped, 7);
  return bytes;
}

export function decodeState(bytes: Uint8Array): { epoch: number; frame: number; zipped: Uint8Array } | null {
  if (bytes.length < 8) return null;
  return { epoch: bytes[2], frame: new DataView(bytes.buffer, bytes.byteOffset).getUint32(3), zipped: bytes.slice(7) };
}

/** 量兩邊來回多久：收到 Ping 就把同樣的時間送回去。 */
export function encodePing(kind: Kind.Ping | Kind.Pong, at: number): Uint8Array {
  const bytes = new Uint8Array(6);
  bytes[1] = kind;
  new DataView(bytes.buffer).setUint32(2, at >>> 0);
  return bytes;
}

export const pingTime = (bytes: Uint8Array): number => new DataView(bytes.buffer, bytes.byteOffset).getUint32(2);

/**
 * 手機手把現在按著哪些鍵，一個位元一顆（順序見 pad-keys.ts）。
 * @param order 第幾次變化：直接相連時不保證先後，晚到的舊封包不能蓋掉新的
 */
export function encodePad(keys: number, order: number): Uint8Array {
  const bytes = new Uint8Array(6), view = new DataView(bytes.buffer);
  bytes[1] = Kind.Pad;
  view.setUint16(2, keys); view.setUint16(4, order & 0xffff);
  return bytes;
}

export function decodePad(bytes: Uint8Array): { keys: number; order: number } | null {
  if (bytes.length !== 6) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { keys: view.getUint16(2), order: view.getUint16(4) };
}
