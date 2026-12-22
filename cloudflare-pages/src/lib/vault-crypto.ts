import type { Account } from '../types';
import { parseAccounts, parseTombstones, type Tombstone } from './storage';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface UserCredentials {
  /** 后端服务根地址，例如 http://127.0.0.1:8787 */
  serviceUrl: string;
  username: string;
  /** 用户自设密码：仅存于本机，用于派生加密密钥与接口密码 */
  password: string;
}

/** 整包加密后的数据体：服务端只看到这一坨密文 */
export interface EncryptedVault {
  iv: string;
  ciphertext: string;
  /** 包内所有记录的最大更新时间，作为整包版本 */
  updatedAt: number;
}

/** 解密后的完整数据体 */
export interface VaultPlaintext {
  accounts: Account[];
  /** 删除墓碑，使跨设备删除也能参与逐条对比 */
  tombstones: Tombstone[];
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveBits(password: string, salt: string, iterations: number): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: encoder.encode(salt), iterations, hash: 'SHA-256' },
    material,
    256,
  );
  return new Uint8Array(bits);
}

export function normalizedUsername(username: string): string {
  return username.trim().toLowerCase();
}

let cachedApiHash: { signature: string; value: string } | null = null;
let cachedKey: { signature: string; key: CryptoKey } | null = null;

function signatureOf(credentials: UserCredentials): string {
  return `${credentials.serviceUrl}|${normalizedUsername(credentials.username)}|${credentials.password}`;
}

/**
 * 送给服务端的「接口密码」。由用户名 + 用户密码派生，服务端只存这个哈希，
 * 拿不到原始密码，因此无法解密 2FA 数据。
 */
export async function deriveApiHash(credentials: UserCredentials): Promise<string> {
  const signature = signatureOf(credentials);
  if (cachedApiHash?.signature === signature) return cachedApiHash.value;

  const bits = await deriveBits(
    credentials.password,
    `web2fa-api:${normalizedUsername(credentials.username)}`,
    100_000,
  );
  const value = toBase64(bits).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  cachedApiHash = { signature, value };
  return value;
}

/** 本地数据加密密钥，与接口密码使用不同 salt 和迭代次数，互不通用 */
async function deriveEncryptionKey(credentials: UserCredentials): Promise<CryptoKey> {
  const signature = signatureOf(credentials);
  if (cachedKey?.signature === signature) return cachedKey.key;

  const bits = await deriveBits(
    credentials.password,
    `web2fa-enc:${normalizedUsername(credentials.username)}`,
    210_000,
  );
  const key = await crypto.subtle.importKey('raw', bits, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  cachedKey = { signature, key };
  return key;
}

function latestTime(payload: VaultPlaintext): number {
  let latest = 0;
  for (const account of payload.accounts) if (account.updatedAt > latest) latest = account.updatedAt;
  for (const tombstone of payload.tombstones) if (tombstone.updatedAt > latest) latest = tombstone.updatedAt;
  return latest;
}

/** 把整个账户列表（含删除墓碑）加密成一个密文包 */
export async function encryptVault(
  payload: VaultPlaintext,
  credentials: UserCredentials,
): Promise<EncryptedVault> {
  const key = await deriveEncryptionKey(credentials);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify({ accounts: payload.accounts, tombstones: payload.tombstones }));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const updatedAt = latestTime(payload) || Date.now();

  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    updatedAt,
  };
}

/** 解密整包；解密失败（密码错误或数据损坏）会抛错 */
export async function decryptVault(
  vault: EncryptedVault,
  credentials: UserCredentials,
): Promise<VaultPlaintext> {
  const key = await deriveEncryptionKey(credentials);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(vault.iv) },
    key,
    fromBase64(vault.ciphertext),
  );
  const parsed: unknown = JSON.parse(decoder.decode(plaintext));
  if (!parsed || typeof parsed !== 'object') throw new Error('解密后的数据格式不正确');

  const record = parsed as Record<string, unknown>;
  return {
    accounts: parseAccounts(record.accounts),
    tombstones: parseTombstones(record.tombstones),
  };
}

/** 按 id 与 updatedAt 逐条对比，取最新；墓碑时间戳不小于账户时视为已删除 */
export function mergeVaults(
  localAccounts: Account[],
  localTombstones: Tombstone[],
  remote: VaultPlaintext | null,
): VaultPlaintext {
  const accounts = new Map(localAccounts.map((account) => [account.id, account]));
  const tombstones = new Map(localTombstones.map((tombstone) => [tombstone.id, tombstone.updatedAt]));

  if (remote) {
    for (const account of remote.accounts) {
      const previous = accounts.get(account.id);
      if (!previous || account.updatedAt > previous.updatedAt) accounts.set(account.id, account);
    }
    for (const tombstone of remote.tombstones) {
      if (tombstone.updatedAt > (tombstones.get(tombstone.id) ?? 0)) {
        tombstones.set(tombstone.id, tombstone.updatedAt);
      }
    }
  }

  for (const [id, deletedAt] of tombstones) {
    const account = accounts.get(id);
    if (account && account.updatedAt <= deletedAt) accounts.delete(id);
  }

  return {
    accounts: [...accounts.values()],
    tombstones: [...tombstones].map(([id, updatedAt]) => ({ id, updatedAt })),
  };
}
