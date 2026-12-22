import type { Env } from '../env';
import { findUser, getVault, putVault, type UserRow } from '../lib/db';
import { json, readJson } from '../lib/http';
import { readIdentity, validVault } from '../lib/validation';

async function requireUser(request: Request, db: D1Database): Promise<UserRow | null> {
  const identity = readIdentity(request);
  if (!identity) return null;
  const user = await findUser(db, identity.username);
  if (!user || user.password_hash !== identity.apiHash) return null;
  return user;
}

/** 拉取整包密文；无数据返回 404 */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.DB) return json(503, { error: 'unconfigured' });
  try {
    const user = await requireUser(request, env.DB);
    if (!user) return json(401, { error: 'invalid_credentials' });

    const vault = await getVault(env.DB, user.id);
    if (!vault) return json(404, { error: 'empty_vault' });

    return json(200, {
      iv: vault.iv,
      ciphertext: vault.ciphertext,
      updatedAt: Number(vault.updated_at),
    });
  } catch {
    return json(500, { error: 'internal_error' });
  }
};

/** 写入/覆盖整包密文；每个用户只保存一条记录 */
export const onRequestPut: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.DB) return json(503, { error: 'unconfigured' });
  try {
    const user = await requireUser(request, env.DB);
    if (!user) return json(401, { error: 'invalid_credentials' });

    const body = await readJson(request);
    if (!validVault(body)) return json(400, { error: 'invalid_vault' });

    await putVault(env.DB, user.id, body);
    return json(200, { ok: true, updatedAt: Math.floor(body.updatedAt) });
  } catch {
    return json(500, { error: 'internal_error' });
  }
};
