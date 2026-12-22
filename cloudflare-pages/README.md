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

## GitHub Actions 自动部署

仓库已内置 `.github/workflows/deploy-cloudflare-pages.yml`：推送到 `main` 且改动涉及 `cloudflare-pages/` 时自动执行 **安装依赖 → Functions/前端类型检查与构建 → 校验 D1 绑定 → 应用远程迁移 → 确保 Pages 项目存在 → 部署 Pages → 验证部署后的绑定**。也可在 GitHub Actions 页面手动触发（`workflow_dispatch`）。

CI 使用 **Node.js 22**：Wrangler 4.x 要求至少 Node 22.19.0，Node 20 会在版本检查阶段直接失败。本地开发也建议同样版本。

Pages 项目在 CI 中**幂等创建**（`pages project list` 检查，不存在则 `pages project create web-2fa --production-branch main`）。虽然 Wrangler 文档说交互模式下 `pages deploy` 可同时创建项目，但**非交互 CI 环境不会自动创建**，必须显式建，否则报 `The Pages project "web-2fa" does not exist`。

> `*.pages.dev` 域名全局唯一。若项目名 `web-2fa` 已被其他 Cloudflare 用户占用，Cloudflare 会分配带随机后缀的域名，形如 `web-2fa-xxxx.pages.dev`。此时 `web-2fa.pages.dev` 可能是别人的站点；实际地址以 Cloudflare Dashboard 的部署详情页或 workflow 日志中 `wrangler production url` 输出为准。

### 需要配置的 Secrets

在 GitHub 仓库 **Settings → Secrets and variables → Actions** 添加：

| Secret | 获取位置 | 用途 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare 控制台 → My Profile → API Tokens → Create Token | Wrangler 查询 D1、执行迁移、部署 Pages 的凭据 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 控制台右侧栏 Account ID，或 `npx wrangler whoami` | 指定部署到哪个账户 |

`GITHUB_TOKEN` 由 GitHub 自动提供，workflow 中声明 `contents: read`、`deployments: write` 权限，无需手动创建。

### Token 权限在哪里设置（常见困惑）

创建 Token 页面上半部分的 **Policies** 是**模板列表**，不是单项权限列表。截图里那些 `Edit zone DNS`、`Edit Cloudflare Workers`、`Read all resources` 都是预设模板；单项权限要选择模板 **Start from scratch** 后，才在页面下方的 **Permissions** 区域逐项添加。

推荐两种做法：

1. **基于模板补充**：选 `Edit Cloudflare Workers`（含 `Workers Scripts: Write`、`Workers KV Storage: Write` 等），再点 **Add more** 补上 Pages 和 D1 权限；
2. **完全自定义**：选 **Start from scratch**，然后逐项添加下面的三条。

需要的权限（新旧名称对照，Dashboard 不同版本显示不同）：

| 用途 | 权限项 | 级别 |
|---|---|---|
| 创建/部署 Pages 项目 | `Cloudflare Pages`（新版角色名 `Pages`） | Edit / Write |
| 部署 Pages Functions | `Workers Scripts` | Edit / Write |
| 查询 D1、应用 migration | `D1` | Edit / Write |

> `Edit Cloudflare Workers` 模板本身**不含 Pages 和 D1 权限**（官方模板清单只有 Workers Routes / Scripts / KV / Tail / R2 等），所以必须额外补 `Pages` 和 `D1`，否则 CI 会在查询 D1 或创建 Pages 项目时报权限错误。
>
> `Read all resources` 模板虽然权限多，但**全是只读**，无法部署，不要用。

账户资源范围（Account resources）限制到目标账户即可；不要使用 Global API Key。

验证 Token 是否有效：

```bash
curl "https://api.cloudflare.com/client/v4/user/tokens/verify" \
  -H "Authorization: Bearer <你的TOKEN>"
```

该接口只验证 token 有效性与状态，具体权限是否够要靠首次 CI 运行确认。

### database_id 的自动校验机制

CI 不信任 `wrangler.toml` 里手写的 ID，流程如下：

1. 读取配置中的 `database_name`；
2. 用 `wrangler d1 info "<database_name>" --json` 查询云端真实 UUID，失败则回退到 `wrangler d1 list --json` 按名称匹配；
3. 比对配置里的 `database_id`：一致则通过；不一致或仍是占位符，会在**当前 runner 的工作副本中**自动替换为真实 UUID（不提交回仓库），并输出 warning；
4. 迁移与部署都基于修正后的配置执行；
5. 部署完成后请求 `<部署地址>/api/health`，断言返回 `{"ok":true,...,"database":"d1"}`。该接口在 `env.DB` 缺失时返回 503，因此这一步能验证**部署产物上的绑定确实可用**，而不只是配置文件写对。

因此仓库里 `database_id` 可以长期保留占位符 `REPLACE_WITH_YOUR_D1_DATABASE_ID`——只要 `database_name` 正确且云端库已创建，CI 会自动解析。若希望本地也免填，可把占位符一次性替换为真实 ID 提交，行为一致。

> 换数据库名时仍需同步改 `database_name` 与 package.json 的迁移参数；CI 校验以 `database_name` 为准，写错名字会导致查不到库而失败。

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
