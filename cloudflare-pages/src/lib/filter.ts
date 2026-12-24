import type { Account } from '../types';

/**
 * 按服务名称（issuer）或账户名称（label）筛选账户。
 * 大小写不敏感；空格分隔多个关键字时，每个关键字都需命中（可跨两个字段）。
 */
export function filterAccounts(accounts: Account[], query: string): Account[] {
  const keywords = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (keywords.length === 0) return accounts;
  return accounts.filter((account) => {
    const text = `${account.issuer} ${account.label}`.toLocaleLowerCase();
    return keywords.every((word) => text.includes(word));
  });
}
