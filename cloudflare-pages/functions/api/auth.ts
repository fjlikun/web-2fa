import type { Env } from '../env';
import { findUser, insertUser } from '../lib/db';
import { json, readJson } from '../lib/http';
import { normalizedUsername, validApiHash, validUsername } from '../lib/validation';

/** 注册或登录：用户名不存在则自动注册；存在则对比 API 哈希 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  if (!env.DB) return json(503, { error: 'unconfigured' });

  try {
    const body = await readJson(request);
    if (!validUsername(body.username) || !validApiHash(body.password)) {
      return json(400, { error: 'invalid_credentials_format' });
    }

    const username = normalizedUsername(body.username);
    const existing = await findUser(env.DB, username);

    if (!existing) {
      try {
        await insertUser(env.DB, username, body.password);
      } catch {
        // 并发注册时回查一次，避免误判
        const raced = await findUser(env.DB, username);
        if (!raced || raced.password_hash !== body.password) {
          return json(401, { error: 'invalid_password' });
        }
        return json(200, { created: false, username });
      }
      return json(201, { created: true, username });
    }

    if (existing.password_hash !== body.password) {
      return json(401, { error: 'invalid_password' });
    }
    return json(200, { created: false, username });
  } catch {
    // 不记录密码、哈希或任何请求内容
    return json(400, { error: 'bad_request' });
  }
};
