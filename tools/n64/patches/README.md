# N64 核心的補丁

一個檔案對應一個子專案，檔名就是子專案的名字；`mupen64plus-web.patch` 是最外層。它們套在固定的上游版本上（版本寫在 [build-mupen.mjs](../build-mupen.mjs)）。

| 補丁 | 內容 |
| --- | --- |
| `mupen64plus-core-web-netplay` | 把常跑的程式編譯成 WebAssembly（`wasm_jit.c`，檢查用的部分在 `wasm_jit_test.h`；編譯交給網頁的背景執行緒）、一次跑一格並由網頁決定什麼時候跑和什麼時候交出畫面、給網頁的數字 |
| `mupen64plus-video-rice-web-netplay` | WebGL 的中間層（`RiceGLState.cpp`）：頂點一次送、不重複設定、不等顯示晶片、畫好的畫面可以先留著；著色器還沒編好時先用通用的那一支；《時之笛》暫停時把畫面交給遊戲；用不到的第二張貼圖不準備；《瑪利歐網球》畫在旁邊的小圖留在顯示晶片上（`RiceSurfaces.cpp`）；Safari 上貼圖的縮圖自己算、著色器一次編一支 |
| `mupen64plus-audio-sdl` | 把原始取樣直接送給網頁的播放端；沒有 AudioWorklet 時才由核心換取樣率、維持固定的延遲 |
| `mupen64plus-ui-console-web-netplay` | 聲音改走 AudioWorklet、可以不接畫面（測速用）、這一局結束時拿掉所有監聽 |
| `mupen64plus-web` | 記憶體大小、建置參數、不再把整顆核心印到主控台（印出去的東西瀏覽器會一直留著） |

## 修改核心

```bash
npm run n64:source    # 取得原始碼並套上補丁，放在 .cache/n64/mupen64plus-web
# 直接改那裡的檔案
npm run n64:patches   # 把修改存回這個資料夾
npm run n64:build     # 用 Docker 建好，放進 artifacts/n64

npm run n64:build -- --test   # 另外建一份測試版
npm run n64:check             # 用測試版比對動態編譯和直譯，約三分鐘
```

每次重建都要換 [runtime-assets.ts](../../../src/n64/runtime-assets.ts) 的 `N64_REBUILT_ASSET_VERSION`，否則玩家的瀏覽器會繼續用舊的核心。

Mupen64Plus 是 GPL-2.0，這些補丁也是。
