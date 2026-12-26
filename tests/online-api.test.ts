import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 每次都用全新的模組：登出之後網頁會重新載入，狀態不會留著。 */
const load = async () => { vi.resetModules(); return import('../src/online/api'); };
const answer = (status: number): Promise<Response> => Promise.resolve(new Response('{}', { status }));

describe('登入狀態', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => answer(401))); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('登入過期：只說一次', async () => {
    const { api, session, SignedOut } = await load(), expired = vi.fn();
    session.expired = expired;
    await expect(api.moments()).rejects.toBeInstanceOf(SignedOut);
    await expect(api.moments()).rejects.toBeInstanceOf(SignedOut);
    expect(expired).toHaveBeenCalledTimes(1);
  });

  it('自己按登出：背景的工作剛好問到「沒有登入」，不會閃出「登入過期了」', async () => {
    const { api, cloudServer, session } = await load(), expired = vi.fn(), settled = vi.fn();
    session.expired = expired;
    vi.mocked(fetch).mockImplementation((url) => answer(url === '/api/logout' ? 200 : 401));
    // 一個在登出前就送出去，一個在登出後、重新載入前才開始。
    void cloudServer.list().finally(settled);
    await api.logout();
    void cloudServer.list().finally(settled);
    await new Promise((done) => { setTimeout(done, 20); });
    expect(expired).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
  });
});
