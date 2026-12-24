# 架构与同步设计

## 1. 总体定位

web-2fa 是一个**本地优先（local-first）**的 TOTP 身份验证器。账户的明文数据默认只存于浏览器的 `localStorage`；同步是**可选**的增强能力，且采用端到端加密：服务端只能看到密文，无法解密任何 2FA 数据。

仓库为**单一 git 仓库**，内部包含两个彼此独立管理的工程：

```
web-2fa/                          # 仓库根
├── frontend/                     # 前端工程（Vite + Vue 3 + TypeScript）
│   ├── index.html
│   ├── package.json / package-lock.json
│   ├── tsconfig.json / tsconfig.node.json / vite.config.ts
│   ├── sync.config.json          # 构建时默认服务地址（默认留空 = 同源当前站点）
│   └── src/
│       ├── main.ts               # 应用入口，挂载 Vue
│       ├── App.vue               # 主界面与同步编排
│       ├── types.ts              # Account / AccountDraft 等类型
│       ├── style.css             # 全局样式（CSS 变量、响应式布局）
│       ├── vite-env.d.ts
│       ├── lib/
│       │   ├── base32.ts         # RFC 4648 Base32 解码
│       │   ├── totp.ts           # RFC 6238 TOTP 生成
│       │   ├── otpauth.ts        # otpauth:// URI 解析与序列化（拒绝 HOTP）
│       │   ├── storage.ts        # localStorage 仓储 + 双格式导入导出 + 墓碑
│       │   ├── filter.ts         # 服务名称 / 账户名称关键字筛选
│       │   ├── vault-crypto.ts   # 整包加解密、密钥派生、逐条合并
│       │   └── sync.ts           # 注册/登录、密文上传下载、凭据存取
│       ├── composables/
│       │   └── useNow.ts         # 250ms 统一时钟心跳
│       └── components/
│           ├── AccountCard.vue       # 验证码、倒计时、复制、编辑、删除
│           ├── AddAccountDialog.vue  # 手动密钥 / otpauth URI / 二维码录入
│           ├── QrScanPanel.vue       # 上传/拖入/粘贴二维码图片，jsQR 本机解码
│           └── SyncConfigDialog.vue  # 服务地址、用户名、密码配置
├── backend/                      # 后端工程（Node HTTP + Knex）
│   ├── index.mjs                 # HTTP 服务、鉴权、数据库读写、自动建表
│   ├── package.json / package-lock.json
│   └── data/                     # SQLite 数据文件（gitignore，运行时生成）
├── docs/                         # 本文档目录
└── README.md
```

两个工程**各自有独立的 `package.json` 与依赖树**，但共享同一个 git 仓库与提交历史。

## 2. 技术选型

| 层次 | 选型 | 理由 |
|---|---|---|
| 构建 | Vite 6 + TypeScript 5.7 | 快速热更新；TS 保证加密/存储层的类型安全 |
| UI | Vue 3（`<script setup>`） | 验证码、倒计时这类高频响应式更新写起来最简洁 |
| TOTP 算法 | 浏览器原生 Web Crypto API | HMAC-SHA1/256/512，零加密依赖 |
| Base32 | 自实现 RFC 4648 解码（约 30 行） | 体积极小，无需第三方包 |
| 本地存储 | `localStorage` + 类型化仓储层 | 带版本键、容错解析、备份导入导出 |
| 样式 | 原生 CSS（变量 / Grid / Flex） | 不引 UI 库，保持轻量可控 |
| 后端 | Node 内置 `http` + Knex 3 | 零框架；Knex 提供数据库方言抽象 |
| 数据库驱动 | `better-sqlite3`（默认）+ `pg` | 同一套代码，配置串切换 SQLite / PostgreSQL |

前端运行时依赖仅 `vue` 一个；后端依赖 `knex`、`better-sqlite3`、`pg` 三个。选择 `better-sqlite3` 而非 `sqlite3` 的原因见 [database.md](database.md)。

## 3. TOTP 生成流程（`frontend/src/lib/totp.ts`）

严格按 RFC 6238 实现：

1. `counterAt(timestampMs, period)` 计算时间计数器 `T = floor(unixSeconds / period)`；
2. 将计数器写成 **8 字节大端序**消息；
3. 用 Web Crypto 的 `HMAC` 对消息签名，密钥由 Base32 解码得到，哈希算法支持 `SHA-1` / `SHA-256` / `SHA-512`；
4. **动态截断**：取签名最后一个字节的低 4 位作为偏移量 `offset`，拼接 `signature[offset..offset+3]`（最高位清零）得到 31 位整数；
5. 转为十进制字符串，左侧补零到 `digits` 位，取末 `digits` 位。

实现已用 **RFC 6238 附录 B 的全部 6 组 SHA-1 测试向量**逐条验证通过（94287082、07081804、14050471、89005924、69279037、65353130）。

验证码刷新由 `useNow.ts` 提供的 **250ms 统一心跳**驱动：所有卡片共用一个时间源，避免各自开定时器造成偏差与性能浪费。剩余时间不足 5 秒时进度条变红。

## 4. 二维码解析（`frontend/src/components/QrScanPanel.vue`）

添加账户弹窗除「手动输入密钥」「粘贴 otpauth URI」外，还提供第三种录入方式：**二维码解析**。

- 解码库：前端依赖 `jsqr`（纯 JavaScript，无原生模块）；解码完全在浏览器本机完成，图片不会上传。
- 输入方式：点击选择图片文件、把图片拖入划定区域，或按 `Ctrl+V` 粘贴剪贴板中的截图。不依赖摄像头，也不读取其它标签页内容。
- 解码流程：图片 → 等比缩放（最长边不超过 1400px）→ 绘制到 `Canvas` → `getImageData()` → `jsQR()`（开启反色尝试）→ 得到文本。
- 文本必须是 `otpauth://` 开头的配置链接，否则提示错误；成功后复用 `parseOtpAuthUri()` 回填 issuer / label / secret / 算法 / 位数 / 周期，并切回手动页签供用户确认修改。
- 编辑账户时不显示该入口。

已用生成的真实二维码图片验证：解码出的 URI 与输入完全一致，回填字段正确；普通链接二维码与 HOTP 二维码均被拒绝。

## 5. 本地数据模型

账户记录 `Account` 的核心字段：

| 字段 | 说明 |
|---|---|
| `id` | 记录唯一标识（`crypto.randomUUID()`，失败时降级为时间戳+随机数） |
| `issuer` / `label` | 服务商与账户名 |
| `secret` | Base32 共享密钥（本地明文存储） |
| `algorithm` / `digits` / `period` | TOTP 参数 |
| `createdAt` | 创建时间 |
| `updatedAt` | **最后更新时间，同步冲突解决的关键字段** |

本地存储键：

| 键 | 内容 |
|---|---|
| `web2fa.accounts.v1` | 账户列表（明文 JSON） |
| `web2fa.tombstones.v1` | 删除墓碑列表 `{id, updatedAt}[]` |
| `web2fa.sync.config` | 服务地址、用户名、密码与 `loggedInAt` 登录时间（仅在用户登录后写入；兼容旧版无该字段的配置） |
| `web2fa.sync.auto-sync` | 自动同步开关，默认 `true`；关闭后仅保留登录态，不自动同步 |

`storage.ts` 的 `normalize()` 对读入数据逐条容错解析：跳过损坏条目、校验 Base32 合法性、为缺失字段补默认值。因此即使 `localStorage` 被人工篡改，也不会导致应用崩溃。

## 6. 同步模型：整包加密 + 解密后逐条对比

服务地址默认**不硬编码本地地址**，优先级为：构建时环境变量 `VITE_SYNC_SERVICE_URL`（Altare CI 注入 `https://${ALTARE_SERVER_NAME}`）→ `sync.config.json` 的 `serviceUrl` → 留空（运行时按当前浏览器域名走同源 `/api/*`）。Cloudflare Pages 与 nginx 同源反代部署均无需额外配置；用户已保存的配置优先于构建默认值。

### 5.1 为什么是「整包」

旧版本采用「每条账户单独加密、服务端按 `updatedAt` 决定每条记录的去留」。本版本按要求改为**整包模型**：

- 上传：把**整个账户列表 + 墓碑列表**序列化后，用 AES-GCM 一次性加密成一个密文包 `{iv, ciphertext, updatedAt}`；
- 存储：服务端为每个用户**只保存一条**记录，不再理解、也不再比较单条账户；
- 合并：**前端下载整包 → 用本机密码解密 → 在明文状态下逐条按 `updatedAt` 对比合并 → 把合并结果重新加密上传**。

这样服务端彻底退化为「密文存取桶」，不再参与任何业务语义。

### 5.2 密码的双层派生（`vault-crypto.ts`）

用户设置的**同一个密码**，通过不同 salt 与迭代次数派生出两把互不通用的钥匙：

| 用途 | 派生方式 | 去向 |
|---|---|---|
| 数据传输加密 | `PBKDF2(password, "web2fa-enc:" + 小写用户名, 210000, SHA-256)` → AES-GCM 256 位密钥 | 仅在本机内存中使用，永不联网 |
| 接口鉴权密码 | `PBKDF2(password, "web2fa-api:" + 小写用户名, 100000, SHA-256)` → 43 字符 base64url | 作为 `Bearer` 凭据发给服务端并落库 |

关键点：

- 两个 salt 前缀不同、迭代次数不同，因此**接口哈希不能反推出加密密钥**；
- 服务端只接触接口哈希，拿不到原始密码，也拿不到 AES 密钥；
- 密码本身按用户要求保存在本机 `localStorage`，**不同步、不上传**；
- 派生结果按「服务地址 + 用户名 + 密码」签名缓存，同一凭据不重复执行昂贵的 PBKDF2。

加密每次使用新的 12 字节随机 IV；`updatedAt` 取包内所有账户与墓碑的最大时间戳，作为整包版本号。

### 5.3 逐条合并规则（`mergeVaults()`）

解密后，本地与远端在明文状态下按 `id` 对齐：

1. 同一个 `id`：**`updatedAt` 大者胜**；
2. 远端独有的 `id` 直接加入；本地独有的保留；
3. 墓碑（删除标记）同样带 `updatedAt` 参与对比；当墓碑时间 **≥** 同 `id` 账户的时间时，该账户被删除——这样跨设备删除不会被旧数据「复活」；
4. 合并结果回写本地，并重新加密上传。

### 5.4 触发时机

| 场景 | 行为 |
|---|---|
| 再次打开、本机已记录登录态且自动同步开启 | 自动执行一次完整同步（拉取 → 解密 → 合并 → 上传）；同步状态与用户名直接恢复 |
| 点击「同步配置」并保存 | 先调用 `/api/auth` 注册或登录，记录登录时间，成功后再完整同步一次 |
| 增删改账户或产生墓碑 | 本地立即落盘；若已登录且「自动同步」开启，**600ms 防抖**后执行一次完整同步（先拉取合并再上传，避免多设备互相覆盖）；同步过程防重入 |
| 勾选「自动同步」 | 保存开关；若已登录立即执行一次完整同步；取消勾选则撤销待执行的同步任务 |
| 点击页头圆形同步图标按钮 | 手动执行一次完整同步；未登录时提示并打开同步配置弹窗；不受自动同步开关影响 |
| 未配置同步 | 完全不发起任何网络请求，纯本地使用 |

### 5.5 服务可选

服务不是必需项。用户未配置时，应用是一个纯本地 TOTP 工具；配置后才启用同步。配置弹窗位于页头「同步配置」按钮，主页面不再展示同步面板；旁边另设圆形同步图标按钮用于手动同步。

已登录时配置弹窗收起服务地址、用户名和密码输入框，仅展示「已登录」状态、登录用户名、登录时间与右侧「退出登录」按钮，并提供「切换账号 / 修改密码」入口与「自动同步」复选框（默认选中）。退出登录仅删除本机保存的密码与登录时间，本地账户与远端密文均保留。

## 7. 后端接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/health` | 无 | 健康检查，返回服务名与当前数据库类型 |
| `POST` | `/api/auth` | body 中的派生密码 | 用户名不存在→201 自动注册；存在且哈希匹配→200 登录；不匹配→401 |
| `GET` | `/api/vault` | `X-Username` + `Authorization: Bearer <apiHash>` | 返回该用户的整包密文；无数据→404；未登录→401 |
| `PUT` | `/api/vault` | 同上 | 写入/覆盖该用户的整包密文（每用户一条） |
| `OPTIONS` | 任意 | 无 | CORS 预检 |

服务端校验：用户名 1–254 字符；API 哈希必须严格为 43 位 URL 安全 base64；请求体上限 4 MB；`iv` / `ciphertext` 必须为合法 base64；`updatedAt` 必须为正的有限数。**不记录密文、密码或任何派生凭据到日志。**

数据库表结构、方言切换方式见 [database.md](database.md)；安全边界与风险见 [security.md](security.md)。

## 8. 账户筛选（`frontend/src/lib/filter.ts`）

账户列表上方提供筛选框，仅影响界面展示，不改变本地存储、同步与导出的数据：

- `filterAccounts()` 对 `issuer`（服务名称）与 `label`（账户名称）拼接串做不区分大小写的包含匹配；
- 支持空格分隔多个关键字，所有关键字均命中才显示（AND 关系，可跨服务名与账户名）；
- 标题栏显示 `命中数 / 总数`，无匹配时显示专用空状态与「清空筛选」按钮；点击输入框右侧 × 或按 Esc 也可清空。

## 9. 备份与恢复

「导入」与「导出备份」均为带倒三角的分裂按钮：主按钮按默认 JSON 格式执行，点击倒三角可在两种格式间切换。

| 格式 | 导出 | 导入 | 去重方式 |
|---|---|---|---|
| JSON 备份（`.json`） | `{version, exportedAt, accounts}`，含账户 ID 与全部元数据 | `parseAccounts()` 容错解析 | 按 `id` 去重 |
| otpauth 链接列表（`.txt`） | 每行一条 `otpauth://totp/...` URI（`buildOtpAuthUri()`），兼容 Google Authenticator 等常见验证器导出 | 逐行 `parseOtpAuthUri()` + Base32 校验，跳过空行、注释与无效行 | 按 `issuer\|label\|secret` 去重，重复导入同一文本不会产生重复账户 |

- **同步密码**：不会包含在任一导出格式中，需要用户另行离线保存。
- 由于密码只存本机，清除浏览器数据后即使远端密文仍在，也无法解密——因此界面有常驻高亮警示，并提供「导出备份」快捷入口。

## 10. Cloudflare Pages 部署变体

仓库根目录的 `cloudflare-pages/` 是前后端一体化的独立工程：前端源码复制自 `frontend/src`（仅把同步地址改为支持同源留空），后端从 `node:http` + Knex 改写为 Pages Functions + D1，接口路径与业务规则完全一致。

| 层 | 分离版 | Pages 版 |
|---|---|---|
| 前端 | `frontend/`（Vite 6 + Vue 3） | 同源前端，复制复用 |
| API | `backend/index.mjs`（Node HTTP，:8787） | `functions/api/*.ts` 的 `onRequest*` |
| 数据库 | Knex → SQLite / PostgreSQL（`DATABASE_URL`） | D1（`wrangler.toml` 的 `DB` binding） |
| 表结构 | `users` / `vaults` | 完全一致，`migrations/0001_init.sql` |
| CORS | `*` | 不需要（同源） |

关键配置：`pages_build_output_dir` 必须在 `[[d1_databases]]` 之前，否则 D1 绑定被静默忽略。部署、迁移与验证步骤见 [cloudflare-pages/README.md](../cloudflare-pages/README.md)。
