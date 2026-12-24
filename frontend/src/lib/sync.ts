import type { UserCredentials, EncryptedVault } from './vault-crypto';
import { deriveApiHash, normalizedUsername } from './vault-crypto';

const CONFIG_KEY = 'web2fa.sync.config';
const AUTO_SYNC_KEY = 'web2fa.sync.auto-sync';

/** 读取自动同步开关；未设置时默认开启 */
export function loadAutoSync(): boolean {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function saveAutoSync(enabled: boolean): void {
  localStorage.setItem(AUTO_SYNC_KEY, String(enabled));
}

/** 读取本机记录的登录时间；兼容旧版不含该字段的配置 */
export function loadLoginAt(): number | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const value = (parsed as Record<string, unknown>).loggedInAt;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export interface AuthResult {
  /** true 表示用户名不存在，已自动注册；false 表示密码校验通过已登录 */
  created: boolean;
}

export function normalizeServiceUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** 构建时由 sync.config.json 或 VITE_SYNC_SERVICE_URL 注入的默认服务地址；空串表示同源 */
export function defaultServiceUrl(): string {
  return typeof __DEFAULT_SERVICE_URL__ === 'string' ? normalizeServiceUrl(__DEFAULT_SERVICE_URL__) : '';
}

/** 浏览器当前访问的站点根地址；同源部署时即为 API 服务地址 */
export function currentOrigin(): string {
  return typeof window === 'undefined' ? '' : normalizeServiceUrl(window.location.origin);
}

export function loadCredentials(): UserCredentials | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { serviceUrl, username, password } = parsed as Record<string, unknown>;
    if (
      typeof serviceUrl !== 'string' ||
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password
    ) {
      return null;
    }
    return { serviceUrl: normalizeServiceUrl(serviceUrl), username, password };
  } catch {
    return null;
  }
}

/** 密码与登录时间按用户要求保存在本机 localStorage，绝不同步到服务端 */
export function saveCredentials(credentials: UserCredentials): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ ...credentials, loggedInAt: Date.now() }));
}

export function clearCredentials(): void {
  localStorage.removeItem(CONFIG_KEY);
}

async function authHeaders(credentials: UserCredentials): Promise<Record<string, string>> {
  const apiHash = await deriveApiHash(credentials);
  return {
    'Content-Type': 'application/json',
    'X-Username': normalizedUsername(credentials.username),
    Authorization: `Bearer ${apiHash}`,
  };
}

function validateUrl(credentials: UserCredentials): string {
  const url = normalizeServiceUrl(credentials.serviceUrl);
  // 留空表示同源部署：走 /api/... 相对路径，即当前浏览器访问地址
  if (!url) return '';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('服务地址格式不正确');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('服务地址仅支持 http 或 https');
  }
  return url;
}

/** 注册或登录：用户名不存在时自动注册，存在时对比密码哈希 */
export async function authenticate(credentials: UserCredentials): Promise<AuthResult> {
  const url = validateUrl(credentials);
  const apiHash = await deriveApiHash(credentials);
  const response = await fetch(`${url}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: normalizedUsername(credentials.username), password: apiHash }),
  });
  if (response.status === 401) throw new Error('密码与已注册用户不匹配');
  if (!response.ok) throw new Error(`连接服务失败（HTTP ${response.status}）`);

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || typeof (payload as { created?: unknown }).created !== 'boolean') {
    throw new Error('服务返回格式不正确');
  }
  return { created: (payload as { created: boolean }).created };
}

function isVault(value: unknown): value is EncryptedVault {
  if (!value || typeof value !== 'object') return false;
  const vault = value as Record<string, unknown>;
  return (
    typeof vault.iv === 'string' &&
    typeof vault.ciphertext === 'string' &&
    typeof vault.updatedAt === 'number' &&
    Number.isFinite(vault.updatedAt)
  );
}

/** 拉取整包密文；服务端返回 404 表示该用户尚无数据 */
export async function fetchVault(credentials: UserCredentials): Promise<EncryptedVault | null> {
  const url = validateUrl(credentials);
  const response = await fetch(`${url}/api/vault`, { headers: await authHeaders(credentials) });
  if (response.status === 401) throw new Error('登录已失效，请重新配置密码');
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`拉取失败（HTTP ${response.status}）`);

  const payload: unknown = await response.json();
  if (!isVault(payload)) throw new Error('远端返回格式不正确');
  return payload;
}

/** 上传整包密文；服务端每个用户只保存一条记录 */
export async function pushVault(credentials: UserCredentials, vault: EncryptedVault): Promise<void> {
  const url = validateUrl(credentials);
  const response = await fetch(`${url}/api/vault`, {
    method: 'PUT',
    headers: await authHeaders(credentials),
    body: JSON.stringify(vault),
  });
  if (response.status === 401) throw new Error('登录已失效，请重新配置密码');
  if (!response.ok) throw new Error(`上传失败（HTTP ${response.status}）`);
}
