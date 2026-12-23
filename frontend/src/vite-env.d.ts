/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue';
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>;
  export default component;
}

/** 构建时由 vite.config.ts 从 sync.config.json 或 VITE_SYNC_SERVICE_URL 注入 */
declare const __DEFAULT_SERVICE_URL__: string;
