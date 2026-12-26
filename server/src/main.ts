/**
 * 啟動。設定都從環境變數來，見 deploy/docker-compose.yml。
 *   node src/main.ts              開站
 *   node src/main.ts invite       產生一個邀請連結（加 admin：可以再邀請別人）
 *   node src/main.ts people       有哪些人、上次什麼時候來
 *   node src/main.ts link 名字    給進不來的人一個新的登入連結
 *   node src/main.ts kick 名字    把這個人請出去：每台裝置都登出，存檔留著
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Accounts } from './accounts.ts';
import { createApp } from './app.ts';
import { openDatabase } from './db.ts';

const env = process.env;
const root = join(import.meta.dirname, '..');
const data = env.DATA_DIR ?? join(root, 'data');
const port = Number(env.PORT ?? 8787);
const origin = env.ORIGIN ?? `http://localhost:${port}`;
const site = env.SITE_DIR ?? join(root, '../dist-online');
// 打包時寫好的版本代號（tools/build-online.mjs），網頁裡也有同一個。
const build = existsSync(join(site, 'build.txt')) ? readFileSync(join(site, 'build.txt'), 'utf8').trim() : 'dev';

const [command, value = ''] = process.argv.slice(2);
if (command) {
  const db = openDatabase(join(data, 'emu.db')), accounts = new Accounts(db), linkTo = (code: string): string => `${origin}/?invite=${code}`, nobody = `沒有「${value}」這個人`;
  const commands: Record<string, () => string> = {
    invite: () => linkTo(accounts.invite(value === 'admin')),
    people: () => accounts.people().map(({ name, admin, seen }) => `${name}${admin ? '（站長）' : ''}　${seen ? new Date(seen).toISOString().slice(0, 10) : '已登出'}`).join('\n') || '還沒有人',
    link: () => { const code = accounts.wayBack(value); return code ? linkTo(code) : nobody; },
    kick: () => accounts.signOut(value) ? `${value} 的每台裝置都登出了` : nobody,
  };
  console.log(commands[command]?.() ?? `沒有這個指令：${command}`);
  db.close();
} else {
  const app = createApp({
    data, origin, build, site,
    games: env.GAMES_DIR ?? join(root, '../roms'),
    login: join(root, 'pages/login.html'),
    ...(env.TLS_CERT && env.TLS_KEY ? { tls: { cert: env.TLS_CERT, key: env.TLS_KEY } } : {}),
  });
  app.server.listen(port, () => console.log(`H5-EMU ${build} ${origin} (:${port})`));

  const backup = (): void => { try { console.log('[備份]', app.backup()); } catch (error) { console.error('[備份] 失敗', error); } };
  const daily = setInterval(backup, 86_400_000);
  const first = setTimeout(backup, 60_000);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => {
    clearInterval(daily);
    clearTimeout(first);
    void app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
