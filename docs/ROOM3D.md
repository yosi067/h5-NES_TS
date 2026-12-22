# 3D 電玩收藏室

大廳的 3D 版本：在房間裡走動、從架上拿卡帶、插進主機就開始玩，隨時可切回原本的掌機介面。

遊戲會顯示在該有的地方：FC、超任、MD、N64 在電視上，大型電玩在街機上，Game Boy 與 Game Gear 在掌機自己的螢幕上。

## 進入方式

| 裝置 | 預設 | 切換 |
|---|---|---|
| 電腦 | 3D 收藏室 | 右上角「雜誌大廳」；雜誌大廳封面下方的「走進 3D 收藏室」 |
| 手機、平板 | 雜誌大廳 | 封面下方的「走進 3D 收藏室」 |

選擇會記住。網址加 `?lobby=3d` 或 `?lobby=classic` 可強制指定，`?quality=high|medium|low` 可固定畫質。

## 操作

| 情境 | 電腦 | 手機 |
|---|---|---|
| 看房間 | 拖曳，或方向鍵 | 左右滑動 |
| 選卡帶 | 點擊；方向鍵加 Enter；`/` 搜尋 | 滑動、雙指縮放、點選 |
| 遊玩中切換掌機介面／3D 畫面 | F8 | ☰ 選單第一項 |
| 換視角 | F10 | 點一下畫面後的控制列 |
| 功能選單、離開遊戲 | M、Esc（原本的功能） | ☰（原本的功能） |

手機橫向時使用原本的掌機畫面，因為橫向的空間放不下螢幕加按鍵。

## 架構

- `src/room3d/entry.ts`：進主程式的唯一入口。其餘程式、Three.js 與模型在進入 3D 時才下載。
- `src/room3d/room-app.ts`：流程（房間 → 架前 → 卡帶 → 插卡 → 遊玩 → 退卡）。
- `src/room3d/pipeline.ts`：畫面靜止時房間只畫一次並保留，之後每幀只更新遊戲螢幕。
- `src/room3d/emulator-screen.ts`：把模擬核心的畫面接到 3D 螢幕。
- `src/room3d/screen.ts`：映像管與液晶兩種螢幕的畫法。

載入遊戲、存檔、按鍵都呼叫原本的函式，3D 不另外存遊戲資料。它自己只寫三個 localStorage 偏好：`h5emu.lobby-mode.v1`、`h5emu.room3d-mood.v1`、`h5emu.room3d-view.v1`。

修改時請維持兩個前提：不改動存檔 key；3D 畫面不蓋住任何原有按鍵與 ☰。

## 模型

所有立體形狀都由 [Claude 3D Builds](https://claude.com/resources/articles/claude-3d-builds) 設計，匯出檔放在 `artifacts/room3d-cad/`（`hardware` 是主機與卡帶，`room` 是房間與傢俱）。標籤、海報、飲料包裝、機身印字與窗景是平面圖片；燈光、材質與動畫在網頁端處理。

更新模型：把新的匯出檔放進上述資料夾，執行

```bash
npm run room3d:models
```

它會簡化模型、計算環境遮蔽，並寫出 `public/assets/room3d/models.json` 與 `models.bin`。物件在房間裡的位置在 `src/room3d/placements.json`。
