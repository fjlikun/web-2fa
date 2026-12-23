import type { Account } from '../types';
import { base32Decode } from './base32.ts';
import { buildOtpAuthUri, parseOtpAuthUri } from './otpauth.ts';

const STORAGE_KEY = 'web2fa.accounts.v1';
const TOMBSTONE_KEY = 'web2fa.tombstones.v1';

/** 导入/导出可选格式：json = 本应用完整备份；otpauth = 每行一条 otpauth://totp 链接 */
export type ImportExportFormat = 'json' | 'otpauth';

export interface ExportFile {
  content: string;
  filename: string;
  mime: string;
}

export interface Tombstone {
  id: string;
  updatedAt: number;
}

interface BackupFile {
  version: 1;
  exportedAt: string;
  accounts: Account[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 容错解析：跳过损坏或旧版格式的条目 */
function normalize(value: unknown): Account | null {
  if (!isRecord(value)) return null;
  const { id, issuer, label, secret, algorithm, digits, period, createdAt, updatedAt } = value;

  if (typeof id !== 'string' || typeof label !== 'string' || typeof secret !== 'string') return null;
  if (!label.trim() || !secret.trim()) return null;

  try {
    base32Decode(secret);
  } catch {
    return null;
  }

  const validAlgorithm = algorithm === 'SHA-256' || algorithm === 'SHA-512' ? algorithm : 'SHA-1';

  return {
    id,
    issuer: typeof issuer === 'string' ? issuer.trim() : '',
    label: label.trim(),
    secret: secret.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, ''),
    algorithm: validAlgorithm,
    digits: typeof digits === 'number' && digits >= 6 && digits <= 10 ? Math.floor(digits) : 6,
    period: typeof period === 'number' && period >= 1 && period <= 120 ? Math.floor(period) : 30,
    createdAt: typeof createdAt === 'number' ? createdAt : Date.now(),
    updatedAt: typeof updatedAt === 'number' ? updatedAt : Date.now(),
  };
}

/** 把任意来源（备份/解密结果）的账户列表规范化 */
export function parseAccounts(value: unknown): Account[] {
  const list = isRecord(value) && 'accounts' in value ? value.accounts : value;
  if (!Array.isArray(list)) throw new Error('账户数据格式不正确');
  return list.map(normalize).filter((item): item is Account => item !== null);
}

export function parseTombstones(value: unknown): Tombstone[] {
  const list = Array.isArray(value) ? value : [];
  return list
    .filter(isRecord)
    .filter((item) => typeof item.id === 'string' && typeof item.updatedAt === 'number')
    .map((item) => ({ id: item.id as string, updatedAt: item.updatedAt as number }));
}

export function loadAccounts(): Account[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    return parseAccounts(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveAccounts(accounts: Account[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));
  } catch (error) {
    console.warn('[web-2fa] 无法写入本地存储', error);
  }
}

export function loadTombstones(): Tombstone[] {
  try {
    const raw = localStorage.getItem(TOMBSTONE_KEY);
    if (!raw) return [];
    return parseTombstones(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveTombstones(tombstones: Tombstone[]): void {
  try {
    localStorage.setItem(TOMBSTONE_KEY, JSON.stringify(tombstones));
  } catch (error) {
    console.warn('[web-2fa] 无法写入墓碑', error);
  }
}

export function exportBackup(accounts: Account[]): string {
  const backup: BackupFile = {
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts,
  };
  return JSON.stringify(backup, null, 2);
}

export function importBackup(json: string): Account[] {
  return parseAccounts(JSON.parse(json));
}

/** 导出为 otpauth://totp 链接列表，兼容 Google Authenticator 等常见验证器的文本格式 */
export function exportOtpauthList(accounts: Account[]): string {
  return `${accounts.map(buildOtpAuthUri).join('\n')}\n`;
}

/** 逐行解析 otpauth 链接列表；跳过空行、注释与无效行 */
export function importOtpauthList(text: string): Account[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const accounts: Account[] = [];
  const now = Date.now();
  let skipped = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    try {
      const draft = parseOtpAuthUri(line);
      const secret = draft.secret.replace(/[\s-]/g, '').replace(/=+$/, '');
      base32Decode(secret);
      accounts.push({ ...draft, secret, id: createId(), createdAt: now, updatedAt: now });
    } catch {
      skipped += 1;
    }
  }

  if (accounts.length === 0 && skipped > 0) {
    throw new Error('未找到有效的 otpauth://totp 链接，请检查文件内容');
  }
  if (skipped > 0) console.warn(`[web-2fa] 导入时跳过 ${skipped} 行无效内容`);
  return accounts;
}

/** 按所选格式生成导出内容与建议文件名 */
export function buildExport(accounts: Account[], format: ImportExportFormat): ExportFile {
  const date = new Date().toISOString().slice(0, 10);
  if (format === 'otpauth') {
    return {
      content: exportOtpauthList(accounts),
      filename: `web-2fa-otpauth-${date}.txt`,
      mime: 'text/plain;charset=utf-8',
    };
  }
  return {
    content: exportBackup(accounts),
    filename: `web-2fa-backup-${date}.json`,
    mime: 'application/json;charset=utf-8',
  };
}

/** 按所选格式解析导入文件内容 */
export function parseImport(text: string, format: ImportExportFormat): Account[] {
  return format === 'otpauth' ? importOtpauthList(text) : importBackup(text);
}

export function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
