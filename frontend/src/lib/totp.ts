import type { TotpAlgorithm } from '../types';
import { base32Decode } from './base32.ts';

export interface TotpParams {
  digits?: number;
  algorithm?: TotpAlgorithm;
}

/** 当前时间对应的计数器（T = floor(unixTime / period)） */
export function counterAt(timestampMs: number, period = 30): number {
  return Math.floor(Math.floor(timestampMs / 1000) / period);
}

/** 当前周期内剩余毫秒数 */
export function remainingMs(timestampMs: number, period = 30): number {
  const cycle = period * 1000;
  return cycle - (timestampMs % cycle);
}

/**
 * RFC 6238 TOTP：HMAC(密钥, 8 字节大端计数器) → 动态截断 → 取模得到验证码。
 *
 * @param secretBase32 Base32 共享密钥
 * @param counter 时间计数器，由 counterAt() 计算
 */
export async function generateTotp(
  secretBase32: string,
  counter: number,
  params: TotpParams = {},
): Promise<string> {
  const { digits = 6, algorithm = 'SHA-1' } = params;

  // 计数器按大端序写入 8 字节
  const message = new Uint8Array(8);
  let value = counter;
  for (let i = 7; i >= 0; i -= 1) {
    message[i] = value & 0xff;
    value = Math.floor(value / 256);
  }

  const key = await crypto.subtle.importKey(
    'raw',
    base32Decode(secretBase32),
    { name: 'HMAC', hash: algorithm },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));

  // 动态截断：取最后一个字节的低 4 位作为偏移
  const offset = signature[signature.length - 1] & 0x0f;
  const binary =
    ((signature[offset] & 0x7f) << 24) |
    (signature[offset + 1] << 16) |
    (signature[offset + 2] << 8) |
    signature[offset + 3];

  const code = (binary >>> 0).toString().padStart(digits, '0');
  return code.slice(-digits);
}
