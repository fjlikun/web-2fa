# Altare 沙箱部署（无 systemd 的容器）

适用于 Altare 这类提供 Linux 沙箱（proot 容器）的云服务商：有 root、文件跨重启保留、可 SSH 登录，但**没有 systemd**，服务不会自行启动，重启沙箱会停掉所有进程。本文把 web-2fa 部署成一个常驻 Node 服务 + nginx 反代，并通过 GitHub Actions 用 SSH 自动发布。

> 这与自建服务器方案（[deploy-selfhosted.md](deploy-selfhosted.md)）的核心差异只是**进程守护方式**：这里用 `/etc/profile.d/` 自启脚本 + `nohup/setsid` 代替 systemd；nginx 配置、同源反代、HTTPS 要求都一样。若无「必须用沙箱」的约束，仍推荐 [Cloudflare Pages 部署](deploy-cloudflare-pages.md)。

## 一、环境前提与限制

官方明确说明：沙箱与节点共享内核，root 仅在沙箱内；**无 systemd**，Docker、内核模块、挂载文件系统都不可用；主端口用于 SSH，Web 服务需在控制台 **Network → Add port** 新增端口，并可在同页为该端口绑定 HTTPS 名称。文件、软件包跨重启保留，快照可回滚。

| 约束 | 对策 |
|---|---|
| 无 systemd，`systemctl` 不可用 | 自启脚本放 `/etc/profile.d/`，进程用 `setsid nohup` 常驻 |
| 重启沙箱停掉所有进程 | 登录 shell（`/bin/bash -l`）加载 `profile.d/*.sh` 时重新拉起 |
| 主端口被 SSH 占用 | 控制台另加端口给 nginx，例如 `25826` |
| Web Crypto 需安全上下文 | 配置了域名时用平台的 HTTPS 名称（边缘终止 TLS）；无域名时仅建议本机/内网访问 |

脚本会**自动补齐运行环境**：nginx 不存在则安装，`/etc/profile.d/nginx-autostart.sh` 不存在则补写；两者已存在则原样保留、不覆盖。因此即使沙箱是全新镜像，也能一次初始化完成。

## 二、控制台准备（一次性）

1. 若还没有 Altare 账号，可通过[邀请链接注册](https://console.altare.gg/register?ref=VFCRXW)；然后创建沙箱，记下 Overview 页给出的 SSH 命令，例如 `ssh root@xxx.go.altare.global -p 25506`。
2. **Network → Add port**，分配一个对外端口（本文用 `25826`），并在同页为它添加 HTTPS 名称（如 `xxx.go.altare.global`）。证书由平台自动签发。
3. 把公钥加入团队（Team → Settings → SSH keys，或 `altr keys add`），确保 CI 能用私钥登录。
4. 若用 Altare 托管 PostgreSQL：在 **Storage → Postgres → <你的库> → Overview** 复制连接串，并点 **Download certificate** 下载 CA 证书，覆盖仓库中的 `deploy-altare/web-2fa.crt`（发布包会自动带上它，用于严格 TLS 校验）。

## 三、沙箱端初始化

`init` 和 `deploy` 走的是同一套幂等流程，区别只是语义：**CI 每次发布都调用 `deploy`，首次运行即完成初始化，无需手动干预**。若不用 CI，则按下文「手动部署」打一次发布包并调用 `init`。

想在沙箱单独检查或修正时：

```bash
cd /srv/web-2fa
WEB_PORT=25826 SERVER_NAME=xxx.go.altare.global bash deploy-altare.sh init   # 完整初始化/修复（有域名）
WEB_PORT=25826 bash deploy-altare.sh init                                   # 无域名：用 _ + default_server
WEB_PORT=25826 DATABASE_URL='postgres://user:pass@host:5432/web2fa' bash deploy-altare.sh deploy  # 用 PostgreSQL
bash deploy-altare.sh status                                                # 只读查看状态
```

`init`/`deploy` 会做：校验环境变量 → **检查并在缺失时安装 nginx、补写 nginx 自启** → 检查发布包就位 → 在沙箱内 `npm ci` 装后端依赖（`better-sqlite3` 原生模块必须在目标机编译，缺编译工具时自动装 `build-essential python3`）→ 写运行时 env（数据库配置）→ 写 `/etc/nginx/conf.d/web2fa.conf` → 写 `/etc/profile.d/web2fa-autostart.sh`（只管后端进程）→ reload nginx → 启动后端 → 本机与反代双重健康检查。

关键点：

- **运行环境自动补齐**：nginx 与 `nginx-autostart.sh` 缺失时自动安装/补写，已存在则跳过。工作区的 `Init-altare.sh` 不再是使用前提（但先跑它也没冲突）。
- **域名与端口（实测要点）**：Altare 边缘转发时会把 `Host` 改写为后端节点地址（如 `sg-sgp11.altare.global:25826`），原域名放在 `X-Forwarded-Host`，平台没有「保留 Host」的开关。因此**共享端口上的 `server_name` 精确匹配不会命中**，必须为 web-2fa 在控制台 **Network → Add port** 单独分配端口并把 HTTPS 名称绑定到该端口；该端口只有本应用的 server 块，nginx 自动将其视为默认 server。`SERVER_NAME` 可照常填写（用于 `web2fa.conf` 与 CI 的公开地址校验）；留空则用 `server_name _; default_server`。
- **自启职责分离**：已有的 `nginx-autostart.sh` 保持原样，本项目另写 `web2fa-autostart.sh`，两者互不影响。
- **数据不丢失**：发布包只含 `dist/` 与 `backend/*.mjs|json`，`backend/data/web2fa.db` 留在沙箱本地，解压不会覆盖。建议定期用 Altare 快照备份。

## 四、GitHub Actions 自动部署

仓库已内置 [`.github/workflows/deploy-altare.yml`](../.github/workflows/deploy-altare.yml)：推送到 `main` 且改动涉及 `frontend/`、`backend/`、`deploy-altare.sh` 或该 workflow 时触发，也可手动触发。与 Pages workflow 的触发路径和并发组完全隔离，互不干扰。

流程：`checkout → setup-node 22 → 前端 npm ci && npm run build（构建时把 ALTARE_SERVER_NAME 注入默认服务地址）→ 打包 dist+backend 源码 → scp 到沙箱 → 沙箱执行 deploy-altare.sh deploy → 公开地址健康检查（失败仅告警）`。

构建时前端读取 `frontend/sync.config.json` 的 `serviceUrl`，而 CI 用 `VITE_SYNC_SERVICE_URL=https://${ALTARE_SERVER_NAME}` 覆盖它并写进 `dist/`。因此打开页面后「同步配置」的服务地址默认是 `ALTARE_SERVER_NAME` 对应的 HTTPS 域名，只需填写用户名和密码；若 `ALTARE_SERVER_NAME` 留空，则默认地址也留空，运行时走同源 `/api/*`。

### 需要配置的 Secrets 与 Variables

在仓库 **Settings → Secrets and variables → Actions** 添加：

| 名称 | 类型 | 必填 | 示例 | 用途 |
|---|---|---|---|---|
| `ALTARE_SSH_HOST` | Secret | 是 | `xxx.go.altare.global` 或 `nl-ams01.altare.global` | SSH 主机 |
| `ALTARE_SSH_PORT` | Secret | 是 | `25506` | SSH 端口（非 22） |
| `ALTARE_SSH_USER` | Secret | 是 | `root` | SSH 用户 |
| `ALTARE_SSH_KEY` | Secret | 是 | 私钥全文 | CI 登录沙箱的私钥 |
| `ALTARE_WEB_PORT` | Variable | 是 | `25826` | nginx 对外监听端口 |
| `ALTARE_SERVER_NAME` | Variable | 否 | `xxx.go.altare.global` | 域名；留空则 nginx 用 `_` + `default_server`；非空时 CI 构建注入为前端默认同步服务地址 `https://<域名>` |
| `ALTARE_DATABASE_URL` | Secret | 否 | `postgresql://user:pass@host:5432/web2fa` | PostgreSQL 连接串；留空走默认 SQLite |

workflow 只强校验前五项（SSH 四项 + WEB_PORT）。域名和数据库串均可省略：`ALTARE_SERVER_NAME` 留空时不做公开地址验证；`ALTARE_DATABASE_URL` 留空时后端用 SQLite。用 Variables 存端口和域名是因为它们非敏感、便于在界面查看；数据库串含密码必须放 Secrets。

### 数据库配置（PostgreSQL / SQLite 自动选择）

后端 `index.mjs` 已支持单一配置串切换数据库，无需改代码。本方案把配置下沉到部署层：

- 沙箱端把 `DATABASE_URL` 写入 `/srv/web-2fa/.env.runtime`（权限 600），启动脚本和 `profile.d` 自启脚本都会加载它，因此**沙箱重启后仍生效**。
- `DATABASE_URL` 非空（如 `postgresql://…`）→ 走 `pg`；留空 → 走默认 SQLite（`backend/data/web2fa.db`）。
- CI 用 `ALTARE_DATABASE_URL` Secret 传入，workflow 会 base64 编码后经 SSH 传递，避免连接串中的 `& ? /` 等字符被 shell 破坏。
- **TLS 严格校验**：Altare 托管 PG 使用自签名证书。仓库 `deploy-altare/web-2fa.crt` 存放该 CA 证书，随发布包部署到沙箱 `${APP_ROOT}/web-2fa.crt`；脚本检测到它后会在 `.env.runtime` 写入 `PGSSLROOTCERT`，后端 `parseDatabaseConfig()` 据此把连接串拆成对象并设置 `ssl: { ca, rejectUnauthorized: true }`（不能只依赖 `sslmode=require`，否则 `pg-connection-string` 会生成 `ssl:{}` 覆盖掉 `ca`）。换库或重建数据库后需同步更新该证书文件。
- 切换数据库等于换一个空库，原库数据不会自动迁移；表在首次启动时自动创建。详见 [数据库选型与切换](database.md)。

> 安全提醒：`.env.runtime` 含数据库密码，权限已设为 600。status 命令只回显数据库类型，**不会打印连接串**；CA 证书是公钥证书，不含私钥，可随仓库发布。

### Node 版本

CI 使用 Node 22（与 Pages workflow 一致）；沙箱系统自带的 Node 若低于 18，需先升级——Web Crypto 与非对称加解密依赖较新的运行时。

## 五、手动部署（不用 CI 时）

在开发机打包后 scp 到沙箱：

```bash
cd web-2fa
# 先构建，产物在 frontend/dist/；把 ALTARE_SERVER_NAME 注入为默认服务地址
(cd frontend && npm ci && VITE_SYNC_SERVICE_URL="https://xxx.go.altare.global" npm run build)
STAGE=$(mktemp -d)
mkdir -p "$STAGE/backend"
cp -r frontend/dist "$STAGE/dist"
cp backend/index.mjs backend/package.json backend/package-lock.json "$STAGE/backend/"
cp deploy-altare.sh "$STAGE/"
tar -czf web2fa-release.tgz -C "$STAGE" .

scp -P 25506 web2fa-release.tgz root@xxx.go.altare.global:/srv/web-2fa/
# 有域名 + PostgreSQL：
ssh -p 25506 root@xxx.go.altare.global \
  'cd /srv/web-2fa && tar -xzf web2fa-release.tgz && \
   WEB_PORT=25826 SERVER_NAME=xxx.go.altare.global \
   DATABASE_URL="postgres://user:pass@host:5432/web2fa" bash deploy-altare.sh deploy'
# 无域名 + SQLite：把 SERVER_NAME 和 DATABASE_URL 两段去掉即可
```

## 六、运维与排错

```bash
# 查看状态（进程、nginx、本机健康、配置路径）
bash /srv/web-2fa/deploy-altare.sh status

# 只重启后端（不改配置）
bash /srv/web-2fa/deploy-altare.sh restart

# 查看后端日志
tail -f /var/log/web-2fa-backend.log

# nginx 配置与端口
nginx -t
ss -lntp | grep -E '25826|8787'
```

| 现象 | 原因与处理 |
|---|---|
| 重启沙箱后站点不可访问 | `profile.d` 自启未生效；确认 `bash -l` 会加载，或手动 `bash deploy-altare.sh init` |
| 反代返回别的站点 / `/api/health` 返回 404 | 边缘改写了 `Host`，共享端口上 `server_name` 不生效。需给本应用单独 Add port 并绑定域名，同时同步更新 GitHub Variable `ALTARE_WEB_PORT` 为该端口 |
| nginx 报重复 `default_server` | 同端口已有其它站点占用 `default_server`（如平台自带的 `xlab.conf`）；给本应用单独 Add port，使该端口只保留 `web2fa.conf` |
| 后端起不来 | 看日志；常见是 `npm ci` 失败（缺编译工具）或 8787 被占用 |
| CI 报 `另一个部署正在运行（锁文件 /tmp/web2fa-deploy.lock）` | 部署脚本用 `exec 9>` 持锁，若常驻 node 继承了 FD 9，后续所有 deploy/restart 都会被 `flock` 拒绝。脚本已用 `9>&-` 关闭继承；若历史遗留进程仍占锁，登录沙箱执行 `ps -eo pid,args \| grep index.mjs` 找到旧 node 终止后重试 |
| 数据库连不上（配了 pg） | 检查 `.env.runtime` 中的连接串是否正确、pg 是否允许沙箱 IP；status 只回显模式不显示串，需登录沙箱查看 |
| 后端日志 `self-signed certificate` | 未启用 CA 证书校验，或证书与当前数据库不匹配。确认 `deploy-altare/web-2fa.crt` 与该库一致（控制台 **Download certificate**），发布后 `.env.runtime` 应含 `PGSSLROOTCERT`。临时降级可把 `ALTARE_DATABASE_URL` 的 `sslmode=require` 改为 `sslmode=no-verify`（仍走 TLS 但不校验证书链），不推荐长期使用 |
| 后端日志 `password authentication failed for user` | `ALTARE_DATABASE_URL` 中的密码与数据库当前密码不一致。从 Altare 控制台 **Storage → Postgres → Overview** 或 `altr postgres url <db>` 重新获取完整连接串（重置密码会使旧密码立即失效） |
| 「同步配置」里的服务地址不对 | 服务地址在构建时固化：检查 GitHub Variable `ALTARE_SERVER_NAME` 是否更新并重跑部署；手动部署则需带 `VITE_SYNC_SERVICE_URL="https://<域名>" npm run build`。留空时走同源 `/api/*` |
| 验证码不生成 / 同步报 Web Crypto 错 | 没有走 HTTPS；配置了域名却仍用 http 访问，或控制台未为端口绑定 HTTPS 名称 |
| CI 报 SSH 认证失败 | 检查 `ALTARE_SSH_KEY` 私钥格式（含首尾 `-----BEGIN...END-----`）与团队公钥是否匹配 |

## 七、与 `altare-gg/deploy-action@v1` 的区别

官方提供两条 CI 通道，用途不同：

| 维度 | `altare-gg/deploy-action@v1` | 本文 SSH 直推 |
|---|---|---|
| 部署目标 | **App Hosting 应用**：平台从 GitHub 仓库自动构建、运行、给 HTTPS 域名、健康检查与回滚 | **沙箱**：一台你自己管理的 Linux 机器，自己装 nginx、跑进程 |
| 谁构建 | 平台按检测到的运行时/install/build/start 命令构建 | GitHub Actions runner 构建前端，沙箱内装后端依赖 |
| 进程管理 | 平台托管，监听 `$PORT` | 自己用 `profile.d` + `nohup` 守护，无 systemd |
| 数据持久化 | 平台没有承诺本地持久盘，文档引导用 Postgres/U3 等外部存储；SQLite 文件不保险 | 沙箱文件系统跨重启保留，可选 SQLite 落盘（配合快照备份）或配置 `DATABASE_URL` 走外部 PostgreSQL |
| 凭据 | `ALTARE_TOKEN`（团队 API Token，Deploy from CI 模板） | SSH 私钥 + host/port/user |
| 自定义 nginx 多站点 | 不支持，平台托管 | 完全自由 |
| 适用场景 | 无状态 Web 应用/API/bot，想省去运维 | 需要在沙箱内跑自定义服务、保留本地状态、复用已有 nginx |

本项目后端默认用 SQLite 且要求自定义 nginx 反代，**因此选择 SSH 直推**。`deploy-action` 只适合把应用改造成 App Hosting 形态（SQLite 换成平台 Postgres）的情况。若目标是免运维托管，Cloudflare Pages + D1 已经跑通，比 App Hosting 更简单。
