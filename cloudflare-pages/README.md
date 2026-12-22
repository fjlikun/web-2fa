# Cloudflare Pages 一体化部署版

把前端与后端集成在**一个工程**中，部署到 Cloudflare Pages：静态资源由 Pages 托管，API 由 Pages Functions（`functions/api/*.ts`）提供，数据存 D1（SQLite）。前端与 API **同源**，因此无需 CORS 配置，也无需单独运行 Node 后端。

零知识模型与仓库根版本完全一致：密码只存本机浏览器，服务端只见到 API 哈希与 AES-GCM 整包密文，无法解密 2FA 数据。

## 与原有工程的代码复用关系

| 部分 | 复用情况 |
|---|---|
| `../frontend/src/**` | **整体复制复用**。TOTP、Base32、otpauth 解析、二维码解码、整包加解密、逐条合并、UI 组件均未改动 |
| `src/lib/sync.ts` | 在此基础上适配：服务地址留空时使用 `/api/...` 同源相对路径 |
| `src/components/SyncConfigDialog.vue` | 服务地址提示改为「留空表示当前站点」 |
| 后端业务规则 | 复用：用户名规范化、自动注册/密码校验、API 哈希格式、密文格式校验、每用户一条记录、时间戳语义 |
| 后端运行层 | **重写**：`node:http` → Pages Functions 的 `onRequest*`；Knex + better-sqlite3/pg → D1 `env.DB.prepare().bind()`；`DATABASE_URL` → `wrangler.toml` 的 D1 binding；CORS 移除 |
| 表结构 | 复用：`users` / `vaults` 两表字段与根版本一致 |

> 注意：前端源码是**复制**而非引用，因此修改 `../frontend/src` 后需同步到本目录 `src/`。这样每个部署目标都能独立演进、独立构建。

## 目录结构

```
cloudflare-pages/
├── functions/
│   ├── env.ts                 # Env { DB: D1Database }
│   ├── api/health.ts          # GET  /api/health
│   ├── api/auth.ts            # POST /api/auth（注册/登录）
│   ├── api/vault.ts           # GET/PUT /api/vault（整包密文）
│   └── lib/                   # http / validation / db（D1 数据访问）
├── migrations/0001_init.sql   # D1 表结构
├── src/                       # 前端源码（复制自 frontend）
├── wrangler.toml              # Pages 项目 + D1 binding
├── tsconfig.functions.json    # Functions 单独类型检查
└── dist/                      # 前端构建产物（gitignore）
```

## 本地开发

```bash
cd cloudflare-pages
npm install
npm run db:migrate:local   # 生成本地 D1 数据库（.wrangler/ 已忽略）
npm run build              # 前端类型检查 + 构建到 dist/
npm run cf:dev             # 启动 Pages 本地预览，默认 http://localhost:8788
```

页面右上角「同步配置」中，服务地址**留空**即使用同源 API；填写用户名与密码后自动注册/登录并开始同步。

单独检查 Functions 类型：

```bash
npm run typecheck:functions
```

## 部署到 Cloudflare

1. 登录：`npx wrangler login`（或设置 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`）。
2. 创建 D1 数据库：`npx wrangler d1 create web-2fa`，记下返回的 `database_id`。
3. 把该 ID 填入 `wrangler.toml` 中 `database_id = "REPLACE_WITH_YOUR_D1_DATABASE_ID"` 的位置。
4. 应用远程迁移：`npm run db:migrate:remote`。
5. 构建并部署：`npm run build && npm run cf:deploy`。

关键配置注意事项：

- `pages_build_output_dir = "./dist"` **必须保留**，且位于 `[[d1_databases]]` 之前。否则 Wrangler 会把配置当作 Workers 项目处理，D1 绑定被静默忽略，接口返回 `503 {"error":"unconfigured"}`。
- D1 binding 名为 `DB`，Functions 中通过 `env.DB` 访问；Pages 项目中不再需要 CORS（同源）。
- 换数据库名时需同步修改 `wrangler.toml` 的 `database_name` 与 package.json 脚本中的迁移参数。

## 安全说明

- 服务端只见：用户名、43 位 API 哈希、一份 AES-GCM 密文、一个版本号；没有原始密码、加密密钥或账户明文。
- 一把密码派生两把钥匙：`web2fa-api:`（10 万次 PBKDF2）用于接口鉴权，`web2fa-enc:`（21 万次）用于 AES-256-GCM 加密，互不通用。
- 整包加密、下载后解密再逐条按 `updatedAt` 合并；删除用带时间戳的墓碑，避免旧数据复活。
- Pages 天生 HTTPS，满足 Web Crypto 安全上下文；同源部署后不再需要 `Access-Control-Allow-Origin: *`。
- 清除浏览器数据仍会同时失去账户与同步密码，远端密文无法解密——请离线保存备份与密码。

完整安全清单见仓库根的 [docs/security.md](../docs/security.md)。

## 验证记录

- `npm run build`、`npm run typecheck:functions` 通过；`npm audit` 0 漏洞。
- Wrangler 本地 Pages + D1 端到端 **12 项全部 PASS**：健康检查与 D1 绑定、401/404/400 状态、自动注册、大小写不敏感登录、错误密码拒绝、整包密文上传与还原、非法密文拒绝、用户隔离。
- D1 落盘检查：密文字段不含 Base32 密钥与账户标签，`password_hash` 为 43 位派生值。
