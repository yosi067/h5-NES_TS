/** 自架伺服器的 API（server/src/app.ts）。 */
import type { CloudServer, Remote } from './cloud';
import type { GameInfo, Me } from './party';
import { zip } from './zip';

/** 登入過期了。 */
export class SignedOut extends Error {}

/** 登入過期時通知一次畫面。 */
export const session = { expired: null as (() => void) | null };

/** 正在登出：網頁馬上就會重新載入，這時其他工作問到「沒有登入」不用再說登入過期。 */
let leaving = false;

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`/api/${path}`, { cache: 'no-store', ...init });
  if (response.status === 401) {
    if (leaving) return new Promise(() => undefined);
    session.expired?.(); session.expired = null; throw new SignedOut('登入過期');
  }
  return response;
}

async function json<T>(path: string, method = 'GET', body?: BodyInit): Promise<T> {
  const response = await call(path, { method, body });
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json() as Promise<T>;
}

const bytesOf = async (path: string): Promise<Uint8Array> => {
  const response = await call(path);
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

export interface Moment { id: string; name: string; user: number; file: string; core: string; parent: string | null; picture: string; created: number }

export const api = {
  me: async () => (await json<{ me: Me }>('me')).me,
  logout: () => { leaving = true; return json('logout', 'POST'); },
  deviceCode: async () => (await json<{ code: string }>('device-code', 'POST')).code,
  invite: async () => (await json<{ code: string }>('invite', 'POST')).code,

  moments: async () => (await json<{ moments: Moment[] }>('moments')).moments,
  moment: async (id: string) => (await json<{ moment: Moment }>(`moment?id=${encodeURIComponent(id)}`)).moment,
  momentData: (id: string) => bytesOf(`moment/data?id=${encodeURIComponent(id)}`),
  async addMoment(info: { file: string; core: string; picture: string; parent: string | null }, state: Uint8Array): Promise<string> {
    const about = new TextEncoder().encode(JSON.stringify(info)), length = new Uint8Array(4), zipped = await zip(state);
    new DataView(length.buffer).setUint32(0, about.length);
    return (await json<{ id: string }>('moment', 'POST', new Blob([length, about as Uint8Array<ArrayBuffer>, zipped as Uint8Array<ArrayBuffer>]))).id;
  },
  removeMoment: (id: string) => json(`moment?id=${encodeURIComponent(id)}`, 'DELETE'),

  room: async (code: string) => (await json<{ room: { code: string; name: string; game: GameInfo; open: boolean } }>(`room?code=${encodeURIComponent(code)}`)).room,

  history: async (key: string) => (await json<{ saves: Remote[] }>(`saves/history?key=${encodeURIComponent(key)}`)).saves,
  save: (id: number) => bytesOf(`saves/data?id=${id}`),
};

export const cloudServer: CloudServer = {
  list: async () => (await json<{ saves: Remote[] }>('saves')).saves,
  get: api.save,
  async put(key, at, hash, bytes) {
    const zipped = await zip(bytes);
    const response = await call(`saves/data?${new URLSearchParams({ key, at: String(at), hash })}`, {
      method: 'PUT', body: zipped as Uint8Array<ArrayBuffer>,
      // 關掉網頁的那一刻也送得出去；瀏覽器規定這種最多 64 KB。
      keepalive: zipped.length < 60_000,
    });
    if (response.status === 507) return null;
    if (!response.ok) throw new Error(`存檔沒有送上去：${response.status}`);
    return (await response.json() as { current: Remote }).current;
  },
};
