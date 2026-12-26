/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly BASE_URL: string;
  readonly MODE: string;
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly SSR: boolean;
  /** 自架版（有登入、雲端存檔和連線）是 '1'；GitHub Pages 沒有。 */
  readonly VITE_ONLINE?: string;
  /** 這一版網站的代號；兩邊一樣才能連線。 */
  readonly VITE_BUILD?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module '@mantou/fbneo/fbneo-arcade' {
  const initFbNeo: unknown;
  export default initFbNeo;
}

declare module '@mantou/fbneo/fbneo-arcade.wasm?url' {
  const url: string;
  export default url;
}
