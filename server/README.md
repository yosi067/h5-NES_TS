# H5-EMU 連線試玩站

放在自己的主機上，整站要登入，只給認識的人。GitHub Pages 的網站照舊，兩邊互不影響。

| | 哪些主機 |
|---|---|
| 兩個人一起玩 | FC、超任、街機 |
| 看朋友玩 | 上面三種，加上 GB、GG |
| 手機當手把、存檔上雲端 | 全部 |
| 幫我過這關 | N64 以外 |

少數 FC、超任遊戲跑的是備用核心或有中文字幕，不能連線，遊戲選單裡會寫。

## 平常會用到的

```bash
server/deploy/emu.sh invite admin   # 第一個人（你自己）：可以再邀請別人
server/deploy/emu.sh invite         # 邀請一個朋友；也可以在網站的帳號卡片上按
server/deploy/emu.sh people         # 有哪些人
server/deploy/emu.sh link 小華      # 小華換手機、進不來了：給他新的登入連結
server/deploy/emu.sh kick 小華      # 請小華出去，存檔留著
server/deploy/emu.sh update         # 更新到現在的 commit
server/deploy/emu.sh back           # 退回上一版
```

- **換遊戲**：[遊戲清單](../public/roms.json)上的都會放；有問題、先不放的寫在 [skip-games.json](skip-games.json)，附上原因。改完 commit 再 `update`。
- **更新前**：先跑 `npm run build:online && npm run test:online`，會用真的瀏覽器兩個人連線玩一遍。
- 更新時大約斷線兩三秒，正在一起玩的人會自己接回來。

## 在自己的電腦上試

```bash
npm run build:online
cd server && npm ci && npm start          # http://localhost:8787
npm start invite admin                    # 另一個視窗：拿邀請連結
```

## 主機

放在哪一台、什麼網址，寫在 `server/deploy/host.env`。這個檔案不進 git，換電腦要自己帶過去；第一次照 [host.env.example](deploy/host.env.example) 填。

主機要有 Docker，前面要有一個 HTTPS 入口把網址轉到 `EMU_PORT`，而且只收 Cloudflare 來的連線（伺服器相信它寫的來源位址）。容器叫 `h5-emu`，最多用一個核心、320 MB。

| 資料夾 | 內容 |
|---|---|
| `data/` | 帳號和存檔 `emu.db`，還有最近 14 天的備份 `backups/`。**不能刪** |
| `app/`、`site/`、`games/` | 伺服器程式、網站、遊戲檔，每次更新會換 |
| `.previous/` | 上一版 |
