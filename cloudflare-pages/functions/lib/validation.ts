/** 复用原 Node 后端的校验规则：用户名规范化、API 哈希格式、密文格式 */

export function normalizedUsername(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function validUsername(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 254;
}

/** 接口密码是浏览器派生的 API 哈希，URL 安全 base64（32 字节 → 43 字符） */
export function validApiHash(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export interface ValidVault {
  iv: string;
  ciphertext: string;
  updatedAt: number;
  [key: string]: unknown;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export function validVault(body: Record<string, unknown>): body is ValidVault {
  const { iv, ciphertext, updatedAt } = body;
  return (
    typeof iv === 'string' && BASE64.test(iv) && iv.length >= 16 && iv.length <= 128 &&
    typeof ciphertext === 'string' && BASE64.test(ciphertext) && ciphertext.length <= 4 * 1024 * 1024 &&
    typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0
  );
}

export function readIdentity(request: Request): { username: string; apiHash: string } | null {
  const username = request.headers.get('X-Username');
  const authorization = request.headers.get('Authorization');
  if (!validUsername(username) || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return null;
  }
  const apiHash = authorization.slice(7).trim();
  if (!validApiHash(apiHash)) return null;
  return { username: normalizedUsername(username), apiHash };
}
