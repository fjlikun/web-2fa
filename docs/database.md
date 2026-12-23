# 数据库：选型、切换与表结构

## 1. 背景与选型过程

用户要求后端引入数据库，并明确「用户名不存在自动注册、存在则校验密码、每个用户保存一条数据」，同时希望SQLite 与 PostgreSQL 之间能**只改配置串**就切换。

### 1.1 框架能力对比（结论）

| 框架 | 切换开关 | 能否只改配置串 | 关键限制 |
|---|---|---|---|
| **Knex** | `client: 'sqlite3' \| 'pg'` | ✅ 最轻 | 查询构建器，需避开方言特有 SQL；本项目仅两张表，完全够用 |
| **Sequelize** | `dialect: 'sqlite' \| 'postgres'` | ✅ 可以 | 模型定义共用，`sync()` 自动建表，比 Knex 重 |
| **TypeORM** | `type: 'better-sqlite3' \| 'postgres'` | ✅ 可以 | 实体共用，`synchronize: true` 自动建表；依赖与样板最多 |
| **Prisma** | `provider = "sqlite" \| "postgresql"` | ❌ 不行 | 官方明确「无法自动切换 provider」：需删迁移历史、重新 `prisma generate`、重建迁移，且新库无数据 |

「只改配置串」的准确边界（对前三者都成立）：

1. 两个驱动都要装进依赖，运行时由配置决定用哪个；
2. 连接参数形态不同（SQLite 是文件路径，PostgreSQL 是连接 URL）。本项目统一为一个 `DATABASE_URL`，用前缀区分并解析，做到**真正只改一个串**；
3. 字段类型取交集：用 `TEXT` / `INTEGER` / `VARCHAR`，避开 `json`、`uuid`、原生 `enum`；
4. 用自动建表而非维护方言绑定的迁移文件——Prisma 正是因为迁移文件绑定 provider 才做不到。

**最终选型：Knex + SQLite（默认）**，用户确认。理由：当前后端是零框架 Node 服务，仅两张表，Knex 增量最小，且切换确实只动一个环境变量。

### 1.2 为什么是 better-sqlite3 而不是 sqlite3

`sqlite3` npm 包自带旧的 `node-gyp` 构建链，安装后 `npm audit` 报 **10 个漏洞**（含 1 个 critical 的 `tar`，以及 `node-gyp`、`cacache`、`glob` 等间接依赖）。

改用 `better-sqlite3` 后：

- Knex 原生支持（`client: 'better-sqlite3'`），API 不变；
- 预编译二进制，无需本地编译工具链；
- `npm audit` **0 漏洞**。

注意：Knex 官方示例常写 `client: 'sqlite3'`，本项目的 SQLite 分支实际使用 `better-sqlite3`，两者行为对等。

## 2. 配置串切换

后端启动前读取环境变量 `DATABASE_URL`，由 `parseDatabaseConfig()`（`backend/index.mjs`）解析：

| `DATABASE_URL` | 结果 | Knex client |
|---|---|---|
| 未设置 / 空 | 默认 SQLite，文件 `backend/data/web2fa.db` | `better-sqlite3` |
| `sqlite:./data/custom.db` | SQLite，相对路径相对 `backend/` 目录 | `better-sqlite3` |
| `sqlite:D:/absolute/path.db` | SQLite，绝对路径 | `better-sqlite3` |
| `postgres://user:pass@host:5432/db` | PostgreSQL | `pg` |
| `postgresql://user:pass@host/db` | PostgreSQL（别名同样支持） | `pg` |
| 其他格式 | 启动报错并退出 | — |

SQLite 模式下，启动时会 `mkdirSync(..., {recursive: true})` 自动创建数据库所在目录；PostgreSQL 模式下假定数据库与权限已由运维准备好。

PostgreSQL 使用自签名/私有 CA 证书时，可设置 `PGSSLROOTCERT=<CA 证书路径>` 启用严格 TLS 校验：后端会把连接串解析为对象并附加 `ssl: { ca, rejectUnauthorized: true }`，避免连接串中的 `sslmode=require` 覆盖显式 `ssl` 配置；不设置时保持原串行为（由 `pg-connection-string` 自行解析 `sslmode`）。

`GET /api/health` 的响应字段 `database` 会回报当前实际使用的方言（`sqlite` / `postgres`），便于核对配置是否生效。

### 2.1 切换到 PostgreSQL 的示例

```bash
cd backend
DATABASE_URL="postgresql://2fa_user:strong_pass@127.0.0.1:5432/web2fa" npm start
```

表由 Knex 在首次启动时自动创建，无需手工执行迁移。切换数据库意味着**换一个空库**（原库数据不会自动迁移）。

## 3. 表结构

由 `initDatabase()` 在启动时以 `hasTable()` 幂等创建，已存在则不动。

### `users`（用户表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `id` | integer | primary key, autoincrement | 内部主键 |
| `username` | varchar(254) | not null, unique | 规范化为小写；登录时大小写不敏感 |
| `password_hash` | varchar(128) | not null | **接口哈希**（`PBKDF2(密码, web2fa-api:用户名)` 的 43 位 base64url），不是原始密码 |
| `created_at` | bigint | not null | 注册时间戳 |

### `vaults`（密文表）

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| `user_id` | integer | primary key, foreign key → `users.id` ON DELETE CASCADE | **一个用户只有一条记录** |
| `iv` | text | not null | AES-GCM 的 12 字节随机 IV（base64） |
| `ciphertext` | text | not null | 整包密文（base64），内含账户列表与墓碑 |
| `updated_at` | bigint | not null | 整包版本号，取包内所有记录的最大 `updatedAt` |

服务端数据库里**不存**：原始密码、AES 加密密钥、任何账户明文（邮箱、label、Base32 密钥、验证码参数）。

## 4. 注册 / 登录流程

`POST /api/auth` 的请求体为 `{username, password}`，其中 `password` 已经是浏览器派生好的 API 哈希：

1. 格式校验：用户名 1–254 字符；哈希严格 43 位 `[A-Za-z0-9_-]`；
2. 用户名转小写后查 `users` 表；
3. **不存在** → 插入新用户，`201 {created: true}`（自动注册）；
4. **存在且 `password_hash` 完全相等** → `200 {created: false}`（登录成功）；
5. **存在但不等** → `401 {error: "invalid_password"}`。

后续 `/api/vault` 的每次请求都带 `X-Username` 与 `Authorization: Bearer <apiHash>`，服务端重新查库比对，不匹配即 401。没有任何会话 token 或 Cookie——**API 哈希本身就是长期 bearer 凭据**，这一点在 [security.md](security.md) 中有风险说明。

## 5. 数据文件与忽略规则

- SQLite 数据文件位于 `backend/data/`，已被 `backend/.gitignore` 与根目录 `.gitignore` 忽略（`data/`、`*.db`、`*.db-journal`），不会被提交；
- 端到端验证使用独立的 `data/e2e-test.db`，验证结束后删除；
- 日志只打印错误消息与数据库方言，不打印密文、密码或派生凭据。
