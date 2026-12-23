import { readFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

interface SyncConfigFile {
  serviceUrl?: string;
}

/**
 * 构建时确定默认同步服务地址：
 * 1. 环境变量 VITE_SYNC_SERVICE_URL（优先级最高，供 CI 按部署域名注入）
 * 2. sync.config.json 中的 serviceUrl
 * 3. 留空：运行时使用当前浏览器访问域名（同源 /api/*）
 */
function resolveDefaultServiceUrl(mode: string): string {
  const file = JSON.parse(readFileSync(new URL('./sync.config.json', import.meta.url), 'utf8')) as SyncConfigFile;
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const raw = process.env.VITE_SYNC_SERVICE_URL ?? env.VITE_SYNC_SERVICE_URL ?? file.serviceUrl ?? '';
  return raw.trim().replace(/\/+$/, '');
}

export default defineConfig(({ mode }) => ({
  plugins: [vue()],
  define: {
    __DEFAULT_SERVICE_URL__: JSON.stringify(resolveDefaultServiceUrl(mode)),
  },
  server: {
    port: 5173,
    open: true,
  },
}));
