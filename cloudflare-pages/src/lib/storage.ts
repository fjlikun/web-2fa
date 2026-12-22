import type { Account } from '../types';
import { base32Decode } from './base32.ts';

const STORAGE_KEY = 'web2fa.accounts.v1';
const TOMBSTONE_KEY = 'web2fa.tombstones.v1';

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

export function createId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
