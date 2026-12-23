import type { Account, AccountDraft, TotpAlgorithm } from '../types';

const ALGORITHMS: Record<string, TotpAlgorithm> = {
  SHA1: 'SHA-1',
  'SHA-1': 'SHA-1',
  SHA256: 'SHA-256',
  'SHA-256': 'SHA-256',
  SHA512: 'SHA-512',
  'SHA-512': 'SHA-512',
};

function boundedInt(value: string | null, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`参数「${value}」超出允许范围（${min}–${max}）`);
  }
  return num;
}

/**
 * 解析 Key Uri Format：otpauth://totp/Issuer:Account?secret=...&issuer=...
 * 仅接受 totp 类型，HOTP 会被明确拒绝。
 */
export function parseOtpAuthUri(uri: string): AccountDraft {
  let url: URL;
  try {
    url = new URL(uri.trim());
  } catch {
    throw new Error('URI 格式不正确');
  }

  if (url.protocol !== 'otpauth:') throw new Error('仅支持 otpauth:// 开头的 URI');

  const type = url.hostname.toLowerCase();
  if (type !== 'totp') throw new Error(`仅支持 TOTP，不支持「${type}」`);

  const secret = url.searchParams.get('secret');
  if (!secret) throw new Error('URI 缺少 secret 参数');

  let rawLabel: string;
  try {
    rawLabel = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  } catch {
    throw new Error('账户名称编码无效');
  }

  let issuer = url.searchParams.get('issuer') ?? '';
  let label = rawLabel;
  const separator = rawLabel.indexOf(':');
  if (separator > 0) {
    const prefix = rawLabel.slice(0, separator).trim();
    if (!issuer) issuer = prefix;
    label = rawLabel.slice(separator + 1).trim();
  }
  if (!label) throw new Error('URI 缺少账户名称');

  const algorithmKey = (url.searchParams.get('algorithm') ?? 'SHA1').toUpperCase();

  return {
    issuer: issuer || '未命名服务',
    label,
    secret: secret.toUpperCase(),
    algorithm: ALGORITHMS[algorithmKey] ?? 'SHA-1',
    digits: boundedInt(url.searchParams.get('digits'), 6, 6, 10),
    period: boundedInt(url.searchParams.get('period'), 30, 1, 120),
  };
}

/** 把账户序列化为 otpauth://totp URI（Key Uri Format，可被其他验证器导入） */
export function buildOtpAuthUri(
  account: Pick<Account, 'issuer' | 'label' | 'secret' | 'algorithm' | 'digits' | 'period'>,
): string {
  const issuer = account.issuer.trim();
  const label = account.label.trim();
  const encodedLabel = issuer
    ? `${encodeURIComponent(issuer)}:${encodeURIComponent(label)}`
    : encodeURIComponent(label);
  const secret = account.secret.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();

  const params = [`secret=${encodeURIComponent(secret)}`];
  if (issuer) params.push(`issuer=${encodeURIComponent(issuer)}`);
  if (account.algorithm !== 'SHA-1') params.push(`algorithm=${account.algorithm.replace(/-/g, '')}`);
  if (account.digits !== 6) params.push(`digits=${account.digits}`);
  if (account.period !== 30) params.push(`period=${account.period}`);

  return `otpauth://totp/${encodedLabel}?${params.join('&')}`;
}
