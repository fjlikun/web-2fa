# Cloudflare Pages 一体化部署版

把前端与后端集成在**一个工程**中，部署到 Cloudflare Pages：静态资源由 Pages 托管，API 由 Pages Functions（`functions/api/*.ts`）提供，数据存 D1（SQLite）。前端与 API **同源**，因此无需 CORS 配置，也无需单独运行 Node 后端。

零知识模型与仓库根版本完全一致：密码只存本机浏览器，服务端只见到 API 哈希与 AES-GCM 整包密文，无法解密 2FA 数据。

> **部署指南（推荐方式）见 [docs/deploy-cloudflare-pages.md](../docs/deploy-cloudflare-pages.md)**：包含本地开发、手动部署、GitHub Actions 自动部署、Secrets/Token 权限配置与 `database_id` 自动校验机制。

## 与原有工程的代码复用关系

| 部分 | 复用情况 |
|---|---|
| `../frontend/src/**` | **整体复制复用**。TOTP、Base32、otpauth 解析/生成、二维码解码、双格式导入导出、整包加解密、逐条合并、UI 组件均未改动 |
| `sync.config.json` | 构建时默认服务地址配置，默认留空（同源当前 Pages 站点，无需额外配置） |
| `vite.config.ts` | 读取 `sync.config.json`（支持 `VITE_SYNC_SERVICE_URL` 覆盖），构建时注入 `__DEFAULT_SERVICE_URL__` |
| `src/lib/sync.ts` | 在此基础上适配：服务地址留空时使用 `/api/...` 同源相对路径，并导出 `defaultServiceUrl()` / `currentOrigin()` |
| `src/components/SyncConfigDialog.vue` | 默认值取构建注入地址或留空，并提示当前站点域名 |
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

## 本地开发速查

```bash
cd cloudflare-pages
npm install
npm run db:migrate:local   # 生成本地 D1 数据库（.wrangler/ 已忽略）
npm run build              # 前端类型检查 + 构建到 dist/
npm run cf:dev             # 启动 Pages 本地预览，默认 http://localhost:8788
```

页面右上角「同步配置」中**不需要配置服务地址**：默认使用浏览器当前访问的 Pages 域名（同源 `/api/*`），只填用户名与密码即可同步。单独检查 Functions 类型用 `npm run typecheck:functions`。完整部署步骤见 [docs/deploy-cloudflare-pages.md](../docs/deploy-cloudflare-pages.md)。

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
- GitHub Actions 自动部署实测全绿，详见 [部署指南](../docs/deploy-cloudflare-pages.md)。
