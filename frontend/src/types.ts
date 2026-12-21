export type TotpAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512';

export interface Account {
  id: string;
  issuer: string;
  label: string;
  /** Base32 编码的共享密钥 */
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  /** 时间步长，单位秒 */
  period: number;
  createdAt: number;
  /** 同步用的最后更新时间；同一条记录以较大者为准 */
  updatedAt: number;
}

export type AccountDraft = Omit<Account, 'id' | 'createdAt' | 'updatedAt'>;
