import type { Account } from '../types';
import {
  decryptAccount,
  deriveApiHash,
  encryptAccount,
  normalizedUsername,
  tombstone,
  type SyncRecord,
  type UserCredentials,
} from './vault-crypto.ts';

const CONFIG_KEY = 'web2fa.sync.config';

export function normalizeServiceUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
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
      !serviceUrl.trim() ||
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

/** 密码按用户要求保存在本机 localStorage，绝不同步到服务端 */
export function saveCredentials(credentials: UserCredentials): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(credentials));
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

export async function checkConnection(credentials: UserCredentials): Promise<void> {
  const url = validateUrl(credentials);
  const response = await fetch(`${url}/api/records`, { headers: await authHeaders(credentials) });
  if (response.status === 401) throw new Error('用户名或密码不匹配');
  if (!response.ok) throw new Error(`无法连接服务（HTTP ${response.status}）`);
}

function isRecord(value: unknown): value is SyncRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    typeof record.iv === 'string' &&
    typeof record.ciphertext === 'string' &&
    typeof record.updatedAt === 'number' &&
    (record.deleted === undefined || typeof record.deleted === 'boolean')
  );
}

export async function fetchRecords(credentials: UserCredentials): Promise<SyncRecord[]> {
  const url = validateUrl(credentials);
  const response = await fetch(`${url}/api/records`, { headers: await authHeaders(credentials) });
  if (response.status === 401) throw new Error('用户名或密码不匹配');
  if (!response.ok) throw new Error(`拉取失败（HTTP ${response.status}）`);

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { records?: unknown }).records)) {
    throw new Error('远端返回格式不正确');
  }
  return (payload as { records: unknown[] }).records.filter(isRecord);
}

export async function pushRecords(
  credentials: UserCredentials,
  records: SyncRecord[],
): Promise<SyncRecord[]> {
  const url = validateUrl(credentials);
  const response = await fetch(`${url}/api/records`, {
    method: 'PUT',
    headers: await authHeaders(credentials),
    body: JSON.stringify({ records }),
  });
  if (response.status === 401) throw new Error('用户名或密码不匹配');
  if (!response.ok) throw new Error(`上传失败（HTTP ${response.status}）`);

  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || !Array.isArray((payload as { records?: unknown }).records)) {
    throw new Error('远端返回格式不正确');
  }
  return (payload as { records: unknown[] }).records.filter(isRecord);
}

/** 逐条加密上传；服务端按每条记录的 updatedAt 决定是否采纳 */
export async function pushAccounts(accounts: Account[], credentials: UserCredentials): Promise<SyncRecord[]> {
  const records = await Promise.all(accounts.map((account) => encryptAccount(account, credentials)));
  return pushRecords(credentials, records);
}

export async function pushDeleted(id: string, credentials: UserCredentials): Promise<void> {
  await pushRecords(credentials, [tombstone(id, Date.now())]);
}

/** 本地与远端按 id 对齐，同一个 id 取 updatedAt 更大者 */
export async function mergeRecords(
  local: Account[],
  remote: SyncRecord[],
  credentials: UserCredentials,
): Promise<Account[]> {
  const byId = new Map(local.map((account) => [account.id, account]));

  for (const record of remote) {
    const existing = byId.get(record.id);
    if (existing && existing.updatedAt >= record.updatedAt) continue;
    if (record.deleted) {
      byId.delete(record.id);
      continue;
    }
    byId.set(record.id, await decryptAccount(record, credentials));
  }

  return [...byId.values()];
}
