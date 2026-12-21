import type { Account } from '../types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface UserCredentials {
  /** 后端服务根地址，例如 http://127.0.0.1:8787 */
  serviceUrl: string;
  username: string;
  /** 用户自设密码：仅存于本机，用于派生加密密钥 */
  password: string;
}

export interface SyncRecord {
  id: string;
  iv: string;
  ciphertext: string;
  updatedAt: number;
  deleted?: boolean;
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
 * 送给服务端的 API 密码。由「用户名 + 用户密码」派生，
 * 服务端只能看到这个哈希，拿不到原始密码，因此无法解密 2FA 数据。
 */
export async function deriveApiHash(credentials: UserCredentials): Promise<string> {
  const signature = signatureOf(credentials);
  if (cachedApiHash?.signature === signature) return cachedApiHash.value;

  const bits = await deriveBits(
    credentials.password,
    `web2fa-api:${normalizedUsername(credentials.username)}`,
    100_000,
  );
  // 用 URL 安全字符集，便于作为 Bearer 凭据在请求头中传递
  const value = toBase64(bits).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  cachedApiHash = { signature, value };
  return value;
}

/** 本地数据加密密钥，与 API 哈希使用不同 salt 和迭代次数，互不通用 */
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

/** 每条账户记录单独加密，携带自己的 updatedAt */
export async function encryptAccount(account: Account, credentials: UserCredentials): Promise<SyncRecord> {
  const key = await deriveEncryptionKey(credentials);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(account));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  return {
    id: account.id,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    updatedAt: account.updatedAt,
  };
}

export async function decryptAccount(record: SyncRecord, credentials: UserCredentials): Promise<Account> {
  const key = await deriveEncryptionKey(credentials);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(record.iv) },
    key,
    fromBase64(record.ciphertext),
  );
  const parsed: unknown = JSON.parse(decoder.decode(plaintext));
  if (!parsed || typeof parsed !== 'object') throw new Error('解密后的记录格式不正确');
  return parsed as Account;
}

/** 删除也要带上时间戳，作为墓碑参与「最后更新时间决定最终数据」 */
export function tombstone(id: string, updatedAt: number): SyncRecord {
  return { id, iv: '', ciphertext: '', updatedAt, deleted: true };
}
