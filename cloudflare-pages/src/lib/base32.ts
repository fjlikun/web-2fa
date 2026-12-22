/** RFC 4648 Base32 字母表（TOTP 密钥的标准编码） */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 去除常见的排版字符与填充符，统一为大写 */
export function normalizeBase32(input: string): string {
  return input.trim().toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
}

/**
 * 将 Base32 字符串解码为字节数组。
 * @throws 包含非 Base32 字符或为空时抛出错误
 */
export function base32Decode(input: string): Uint8Array<ArrayBuffer> {
  const clean = normalizeBase32(input);
  if (!clean) throw new Error('密钥不能为空');

  let buffer = 0;
  let bits = 0;
  const bytes: number[] = [];

  for (const char of clean) {
    const value = ALPHABET.indexOf(char);
    if (value === -1) throw new Error(`密钥包含无效字符「${char}」（仅允许 A-Z、2-7）`);

    buffer = (buffer << 5) | value;
    bits += 5;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }

  return new Uint8Array(bytes);
}
