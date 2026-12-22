/** D1 数据访问层：表结构与原 Knex 版一致（users / vaults） */

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  created_at: number;
}

export interface VaultRow {
  user_id: number;
  iv: string;
  ciphertext: string;
  updated_at: number;
}

export async function findUser(db: D1Database, username: string): Promise<UserRow | null> {
  const { results } = await db
    .prepare('SELECT id, username, password_hash, created_at FROM users WHERE username = ? LIMIT 1')
    .bind(username)
    .all<UserRow>();
  return results?.[0] ?? null;
}

export async function insertUser(db: D1Database, username: string, passwordHash: string): Promise<void> {
  await db
    .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
    .bind(username, passwordHash, Date.now())
    .run();
}

export async function getVault(db: D1Database, userId: number): Promise<VaultRow | null> {
  const { results } = await db
    .prepare('SELECT user_id, iv, ciphertext, updated_at FROM vaults WHERE user_id = ? LIMIT 1')
    .bind(userId)
    .all<VaultRow>();
  return results?.[0] ?? null;
}

/** 每个用户一条整包密文；SQLite upsert 避免「先查后插」的竞态 */
export async function putVault(db: D1Database, userId: number, vault: { iv: string; ciphertext: string; updatedAt: number }): Promise<void> {
  await db
    .prepare(`
      INSERT INTO vaults (user_id, iv, ciphertext, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        iv = excluded.iv,
        ciphertext = excluded.ciphertext,
        updated_at = excluded.updated_at
    `)
    .bind(userId, vault.iv, vault.ciphertext, Math.floor(vault.updatedAt))
    .run();
}
