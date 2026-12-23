import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import knexFactory from 'knex';

/**
 * web-2fa 加密同步服务（单仓库 backend 工程）。
 *
 * 零知识边界：
 * - 浏览器用「用户名 + 用户密码」派生 API 哈希作为接口密码；服务端数据库只存该哈希，
 *   永不接触用户原始密码，也接触不到用于加密数据的 AES 密钥。
 * - 服务端只保存每个用户一条「整包密文」记录（iv + ciphertext + updatedAt），
 *   逐条对比与合并由前端解密后在本地完成。
 *
 * 数据库切换：只改 DATABASE_URL 配置串
 * - 未设置或空：默认 sqlite:./data/web2fa.db
 * - sqlite:<文件路径>：SQLite（相对路径相对本文件目录）
 * - postgres://... 或 postgresql://...：PostgreSQL
 *   可选 PGSSLROOTCERT=<CA 证书路径>：对自签名/私有 CA 的 PostgreSQL 启用严格 TLS 证书校验。
 * 两个驱动（better-sqlite3 / pg）都需安装，运行时按配置串选择其一。
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 8787);
const maxBodyBytes = 4 * 1024 * 1024;

/** 把单一配置串解析成 Knex 配置；只改这个串即可切换数据库 */
export function parseDatabaseConfig(rawUrl) {
  const value = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!value) {
    return {
      client: 'better-sqlite3',
      connection: { filename: path.join(here, 'data', 'web2fa.db') },
      useNullAsDefault: true,
      label: 'sqlite',
    };
  }
  if (/^sqlite:/i.test(value)) {
    const filename = value.slice('sqlite:'.length);
    if (!filename) throw new Error('DATABASE_URL 的 sqlite: 后必须填写文件路径');
    return {
      client: 'better-sqlite3',
      connection: { filename: path.isAbsolute(filename) ? filename : path.resolve(here, filename) },
      useNullAsDefault: true,
      label: 'sqlite',
    };
  }
  if (/^postgres(ql)?:\/\//i.test(value)) {
    const caFile = (process.env.PGSSLROOTCERT || '').trim();
    if (!caFile) return { client: 'pg', connection: value, label: 'postgres' };

    // 设置了 PGSSLROOTCERT 时走严格证书校验：
    // 必须把连接串拆成对象再附加 ssl.ca，否则 pg-connection-string 会把
    // sslmode=require 解析成 ssl:{}，覆盖掉 ca / rejectUnauthorized。
    const url = new URL(value);
    const connection = {
      host: url.hostname,
      port: Number(url.port || 5432),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.replace(/^\//, '')),
      ssl: { ca: fs.readFileSync(caFile, 'utf8'), rejectUnauthorized: true },
    };
    return { client: 'pg', connection, label: 'postgres' };
  }
  throw new Error('DATABASE_URL 仅支持 sqlite:<文件路径> 或 postgres://<连接串>');
}

const dbConfig = parseDatabaseConfig(process.env.DATABASE_URL);
if (dbConfig.label === 'sqlite') fs.mkdirSync(path.dirname(dbConfig.connection.filename), { recursive: true });
const db = knexFactory(dbConfig);

/** 首次启动自动建表；已存在则不动 */
async function initDatabase() {
  if (!(await db.schema.hasTable('users'))) {
    await db.schema.createTable('users', (table) => {
      table.increments('id').primary();
      table.string('username', 254).notNullable().unique();
      table.string('password_hash', 128).notNullable();
      table.bigInteger('created_at').notNullable();
    });
  }
  if (!(await db.schema.hasTable('vaults'))) {
    await db.schema.createTable('vaults', (table) => {
      table.integer('user_id').primary().references('id').inTable('users').onDelete('CASCADE');
      table.text('iv').notNullable();
      table.text('ciphertext').notNullable();
      table.bigInteger('updated_at').notNullable();
    });
  }
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Username, Authorization',
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...corsHeaders(),
  });
  res.end(payload);
}

function normalizedUsername(value) {
  return value.trim().toLowerCase();
}

function validUsername(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 254;
}

/** 接口密码是浏览器派生的 API 哈希，URL 安全 base64（32 字节 → 43 字符） */
function validApiHash(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBodyBytes) throw new Error('请求体超过 4 MB 限制');
    chunks.push(chunk);
  }
  if (total === 0) throw new Error('请求体为空');
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function authenticate(req) {
  const username = req.headers['x-username'];
  const authorization = req.headers.authorization;
  if (!validUsername(username) || typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return null;
  }
  const apiHash = authorization.slice(7).trim();
  if (!validApiHash(apiHash)) return null;
  return { username: normalizedUsername(username), apiHash };
}

async function findUser(username) {
  const rows = await db('users').where({ username }).limit(1);
  return rows[0] ?? null;
}

/** 校验身份：用户不存在或哈希不匹配返回 401 */
async function requireUser(req, res) {
  const identity = authenticate(req);
  if (!identity) {
    sendJson(res, 401, { error: 'unauthorized' });
    return null;
  }
  const user = await findUser(identity.username);
  if (!user || user.password_hash !== identity.apiHash) {
    sendJson(res, 401, { error: 'invalid_credentials' });
    return null;
  }
  return { identity, user };
}

function validVault(body) {
  if (!body || typeof body !== 'object') return false;
  const { iv, ciphertext, updatedAt } = body;
  const base64 = /^[A-Za-z0-9+/]*={0,2}$/;
  return (
    typeof iv === 'string' && base64.test(iv) && iv.length >= 16 && iv.length <= 128 &&
    typeof ciphertext === 'string' && base64.test(ciphertext) && ciphertext.length <= maxBodyBytes &&
    typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0
  );
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, { ok: true, service: 'web-2fa-vault', database: dbConfig.label });
    return;
  }

  try {
    // 注册或登录：用户名不存在则自动注册；存在则对比密码哈希
    if (req.method === 'POST' && url.pathname === '/api/auth') {
      const body = await readJsonBody(req);
      if (!validUsername(body?.username) || !validApiHash(body?.password)) {
        sendJson(res, 400, { error: 'invalid_credentials_format' });
        return;
      }
      const username = normalizedUsername(body.username);
      const existing = await findUser(username);
      if (!existing) {
        await db('users').insert({
          username,
          password_hash: body.password,
          created_at: Date.now(),
        });
        sendJson(res, 201, { created: true, username });
        return;
      }
      if (existing.password_hash !== body.password) {
        sendJson(res, 401, { error: 'invalid_password' });
        return;
      }
      sendJson(res, 200, { created: false, username });
      return;
    }

    if (url.pathname !== '/api/vault') {
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    const session = await requireUser(req, res);
    if (!session) return;
    const userId = session.user.id;

    if (req.method === 'GET') {
      const rows = await db('vaults').where({ user_id: userId }).limit(1);
      if (rows.length === 0) {
        sendJson(res, 404, { error: 'empty_vault' });
        return;
      }
      sendJson(res, 200, {
        iv: rows[0].iv,
        ciphertext: rows[0].ciphertext,
        updatedAt: Number(rows[0].updated_at),
      });
      return;
    }

    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      if (!validVault(body)) {
        sendJson(res, 400, { error: 'invalid_vault' });
        return;
      }
      const row = {
        user_id: userId,
        iv: body.iv,
        ciphertext: body.ciphertext,
        updated_at: Math.floor(body.updatedAt),
      };
      const updated = await db('vaults').where({ user_id: userId }).update(row);
      if (updated === 0) {
        await db('vaults').insert(row);
      }
      sendJson(res, 200, { ok: true, updatedAt: Math.floor(body.updatedAt) });
      return;
    }

    sendJson(res, 405, { error: 'method_not_allowed' });
  } catch (error) {
    // 不记录密文、密码或任何派生凭据
    console.error('[web-2fa] 处理失败:', error.message);
    sendJson(res, 500, { error: 'internal_error' });
  }
});

initDatabase()
  .then(() => {
    server.listen(port, '0.0.0.0', () => {
      console.log(`[web-2fa] 加密同步服务已启动: http://0.0.0.0:${port}`);
      console.log(`[web-2fa] 数据库: ${dbConfig.label}；服务端只保存密文与密码哈希`);
    });
  })
  .catch((error) => {
    console.error('[web-2fa] 数据库初始化失败:', error.message);
    process.exit(1);
  });
