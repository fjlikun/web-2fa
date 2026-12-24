# Web 2FA

基于 TOTP（RFC 6238）的身份验证器 Web 程序。默认纯本地使用，可选开启**端到端加密同步**：浏览器把整个账户列表加密成一个密文包上传，服务端只保存密文与密码哈希，**无法解密你的 2FA 数据**。

单仓库、双工程：`frontend/`（前端）+ `backend/`（可选后端）。

## 功能

- 手动填写 Base32 共享密钥，或粘贴 `otpauth://totp/...` URI 自动解析录入
- **二维码解析**：上传二维码图片（也可拖入图片或 Ctrl+V 粘贴截图），在本机解码出配置链接并自动回填表单
- 6 位验证码实时生成与刷新，30 秒周期倒计时进度条（剩余 5 秒变红），一键复制
- 账户编辑 / 删除、**双格式导入导出**（「导入」「导出备份」右侧倒三角可切换：JSON 备份 `.json` / otpauth 链接列表 `.txt`）
- **账户筛选**：输入关键字实时匹配服务名称或账户名称（不区分大小写，可空格分隔多个关键字），Esc 或点击 × 清空；导出仍针对全部账户
- **可选同步**：同源部署自动使用当前站点域名（Altare 构建时注入 `ALTARE_SERVER_NAME`），也可手动填写服务地址；用户名不存在自动注册，存在则校验密码
- **自动同步与手动同步**：「自动同步」默认开启，新增/修改/删除账户后约 600ms 自动完整同步；页头「同步配置」旁的圆形同步图标按钮可随时手动同步；登录状态记录在本机，下次打开浏览器自动恢复并同步
- 同步采用整包 AES-GCM 加密，下载解密后按每条记录的更新时间逐条合并，删除用墓碑同步
- 响应式布局，桌面与手机自适应

## 目录结构

```
web-2fa/
├── frontend/          # Vite 6 + Vue 3 + TypeScript 前端
│   └── sync.config.json  # 构建时默认服务地址（留空 = 同源当前站点）
├── backend/           # Node HTTP + Knex 后端（默认 SQLite，可切 PostgreSQL）
├── cloudflare-pages/  # 前后端一体化部署版：Pages Functions + D1
│   └── sync.config.json  # 同上，默认留空
├── deploy-altare.sh   # Altare 沙箱部署脚本
├── docs/              # 架构、数据库、安全与部署文档
└── README.md
```

三种部署形态：

| 形态 | 目录 | 运行方式 | 服务地址来源 |
|---|---|---|---|
| Cloudflare Pages（推荐） | `cloudflare-pages/` | Pages Functions + D1，同源部署 | 自动取浏览器访问域名，无需配置 |
| Altare 沙箱 | `frontend/` + `backend/` | nginx 同源反代 + `deploy-altare.sh` | CI 构建时注入 `ALTARE_SERVER_NAME` |
| 自建服务器 / 本机开发 | `frontend/` + `backend/` | nginx + systemd，或 Vite dev | 构建配置或页面手动填写；留空走同源 |

各形态的数据格式、加密协议与业务规则完全一致，可互相同步；`cloudflare-pages/` 工程的代码复用关系见 [cloudflare-pages/README.md](cloudflare-pages/README.md)。

## 部署方式（推荐 Cloudflare Pages）

**推荐 [Cloudflare Pages 部署](docs/deploy-cloudflare-pages.md)**：前后端同源、原生 HTTPS、D1 托管数据库、推送即自动部署，无需维护服务器与后台进程。仓库已内置 GitHub Actions，配置好两个 Secret 后 push 即可上线。

如需部署在自有服务器（或只在本机离线使用），见 [自建服务器部署（nginx + systemd）](docs/deploy-selfhosted.md)：前端 `npm run build` 后把 `dist/` 交给 nginx，后端以 systemd 常驻运行并同源反代 `/api/`。

| 场景 | 选择 |
|---|---|
| 跨设备同步、希望免运维 | **Cloudflare Pages + D1**（推荐） |
| 使用 Altare 沙箱 | [Altare SSH 部署](docs/deploy-altare.md)（nginx 同源反代，自动发布） |
| 必须用自有服务器 / 内网 | nginx + systemd 自建部署 |
| 仅本机使用、不跨设备同步 | 只部署前端静态文件，后端不用启动 |

## 安装与运行

环境要求：**Node.js ≥ 18**（推荐 20+）。`localhost` 属于安全上下文，Web Crypto 可用；若部署到非 HTTPS 域名，验证码生成与加解密都会失效。

### 1. 安装依赖

两个工程各自安装（只需一次）：

```bash
cd web-2fa/frontend && npm install
cd ../backend && npm install
```

### 2. 只本地使用（不启用同步）

不需要启动后端：

```bash
cd web-2fa/frontend
npm run dev
```

打开 `http://localhost:5173`，添加账户后验证码立即生成。此时所有数据只在当前浏览器，不发起任何网络请求。

生产构建：

```bash
cd frontend
npm run build     # 产物在 frontend/dist/
```

### 3. 启用加密同步

先在一个终端启动后端：

```bash
cd web-2fa/backend
npm start         # 默认监听 0.0.0.0:8787，数据落盘 backend/data/web2fa.db
```

再启动前端（另一个终端）：

```bash
cd web-2fa/frontend
npm run dev
```

在页面右上角点击「**同步配置**」，填写：

| 字段 | 说明 |
|---|---|
| 服务地址 | 同源部署留空即可（自动使用当前站点域名）；连接独立后端时手动填写完整 URL，**默认不硬编码 `127.0.0.1:8787`** |
| 用户名 | 建议使用邮箱；不存在会自动注册，存在则校验密码 |
| 密码 | 用户自设；**只保存在本机浏览器，不同步**。用它派生加密密钥与接口密码 |

保存后会先注册/登录并记录登录状态，再自动执行一次完整同步：拉取整包密文 → 本机解密 → 与本地逐条按更新时间合并 → 重新加密上传。

登录成功后，「同步配置」弹窗会收起用户名和密码，只展示已登录状态、登录用户名与时间，右侧提供「退出登录」，并可展开「切换账号 / 修改密码」。弹窗内的「**自动同步**」复选框默认选中：

- **选中**：新增、修改、删除账户后约 600ms 自动执行一次完整同步（先拉取合并再上传，避免多设备互相覆盖）；下次打开浏览器时自动恢复登录态并同步。
- **不选中**：仅保留登录态，不自动同步；需要时点击页头「同步配置」旁边的**圆形同步图标按钮**手动同步（悬停提示「立即同步到服务器」，未登录时点击会引导配置）。

退出登录只删除本机保存的同步密码与登录时间，本地账户与远端密文均保留。在其他浏览器/设备上用**相同的服务地址、用户名、密码**登录，即可拉取同一份密文并解密还原。

### 默认服务地址（构建时配置）

两个前端工程都有 `sync.config.json`，`serviceUrl` 会在 `npm run build` 时由 Vite 注入产物，优先级为：

1. 环境变量 `VITE_SYNC_SERVICE_URL`（供 CI 按部署域名覆盖）
2. `sync.config.json` 中的 `serviceUrl`
3. 留空：运行时走同源 `/api/*`，即当前浏览器访问域名

因此 **Cloudflare Pages 无需填写服务地址**，Altare CI 构建时自动注入 `https://${ALTARE_SERVER_NAME}`，本地开发默认留空（如需连接本机独立后端，手动在弹窗填写即可）。同一份 `dist/` 换域名需重新构建，但用户仍可在弹窗中临时覆盖。

Altare 手动部署时构建命令示例：

```bash
cd frontend && VITE_SYNC_SERVICE_URL="https://xxx.go.altare.global" npm run build
```

### 4. 环境变量

后端支持两个环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `PORT` | `8787` | 后端监听端口 |
| `DATABASE_URL` | 空（即 SQLite `backend/data/web2fa.db`） | 数据库配置串；`sqlite:<路径>` 或 `postgres://…` / `postgresql://…` |

切换到 PostgreSQL 只需改一个串（两种驱动都已安装，Knex 按前缀自动选择）：

```bash
cd backend
DATABASE_URL="postgresql://user:pass@127.0.0.1:5432/web2fa" npm start
```

表会在首次启动时自动创建，无需手工迁移。切换数据库等于换一个空库，原库数据不会自动迁移。详见 [docs/database.md](docs/database.md)。

## 安全设计概要

- **零知识服务端**：服务端只见用户名、43 位派生哈希、AES-GCM 密文与版本号。原始密码、加密密钥、账户明文（含 Base32 密钥）永不离开浏览器，服务端无法解密。
- **一把密码、两把钥匙**：同一密码用不同 salt 与迭代次数派生出 AES 加密密钥（`web2fa-enc:`，21 万次）与接口鉴权哈希（`web2fa-api:`，10 万次），两者互不通用；接口哈希泄露也无法推出加密密钥。
- **整包加密 + 认证**：AES-256-GCM，每次随机 12 字节 IV，GCM 自带完整性校验；篡改密文会解密失败而非产出错数据。
- **逐条时间戳合并**：同一个账户以 `updatedAt` 大者为准；删除用带时间戳的墓碑参与对比，避免旧数据复活删除。
- **TOTP 标准实现**：RFC 6238，HMAC-SHA1/256/512 + 动态截断，已通过 RFC 6238 附录 B 全部 6 组测试向量。

**重要限制**（完整清单见 [docs/security.md](docs/security.md)）：

> ⚠️ **清除浏览器数据会删除全部账户和同步密码**。远端密文虽然保留，但密码只存于本机，丢失后无法解密还原。请离线保存账户备份与密码。
>
> 账户与密码以明文存于本机 `localStorage`，仅建议在个人设备使用；后端默认无速率限制、CORS 为 `*`，公网部署需加 HTTPS、限流与访问控制。

## 文档

- [架构与同步设计](docs/architecture.md) — 目录结构、TOTP 实现、整包加密与逐条合并流程、API 接口
- [数据库选型与切换](docs/database.md) — 框架对比、配置串、表结构、注册登录
- [安全设计](docs/security.md) — 零知识边界、密钥派生、风险与缓解、部署建议
- [Cloudflare Pages 部署指南（推荐）](docs/deploy-cloudflare-pages.md) — 本地开发、手动部署、GitHub Actions、Secrets/Token 权限、D1 绑定校验
- [Altare 沙箱部署](docs/deploy-altare.md) — 无 systemd 容器、nginx 同源反代、SSH 自动发布、`ALTARE_SERVER_NAME` 注入默认服务地址
- [自建服务器部署（nginx + systemd）](docs/deploy-selfhosted.md) — 前端静态托管、后端进程守护、同源反代与运维要点
- [Cloudflare Pages 工程说明](cloudflare-pages/README.md) — 代码复用关系、目录结构、安全与验证记录

## 验证

项目已通过：前端 `npm run build` 类型检查与构建；TOTP 全部 RFC 6238 测试向量；端到端 14 项检查（自动注册、登录校验、用户隔离、密文无明文、逐条合并、墓碑删除等）；前后端依赖 `npm audit` 0 漏洞。
