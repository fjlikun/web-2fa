# 自建服务器部署（nginx + systemd）

适用于 `frontend/` + `backend/` 的前后端分离形态：前端构建为静态文件交给 nginx，后端作为常驻 Node 进程运行，nginx 把 `/api/` 同源反向代理到后端。

> **推荐优先使用 [Cloudflare Pages 部署](deploy-cloudflare-pages.md)**：无需维护进程、不用自己配 HTTPS 与备份。只有在必须用自有服务器、需接入内网或已有基础设施时，才采用本文方案。

## 部署形态总览

| 场景 | 需要什么 | 数据存放 |
|---|---|---|
| 仅本机使用，不跨设备同步 | 只部署前端静态文件，后端完全不用启动 | 浏览器 `localStorage` |
| 跨设备同步（推荐 Pages） | Cloudflare Pages + D1，见 [部署文档](deploy-cloudflare-pages.md) | Cloudflare D1 |
| 跨设备同步（自有服务器） | 前端 nginx + 后端 systemd + `/api/` 反代（本文） | SQLite 文件或 PostgreSQL |

## 前置条件

- Node.js ≥ 18（建议 20+，与 Cloudflare Pages 的 CI 一致可用 22）
- nginx，且已为域名配置 HTTPS 证书
- 后端用 SQLite 时需要 C/C++ 编译工具链（`build-essential`、`python3`、`make`），因为 `better-sqlite3` 是原生模块；用 PostgreSQL 时不需要
- 一个专用的系统用户运行后端（本文用 `web2fa`）

## 一、部署前端

### 1. 构建

在**开发机或服务器上**任选其一执行：

```bash
cd frontend
npm ci                 # 或 npm install
npm run build          # = vue-tsc --noEmit && vite build
```

产物在 `frontend/dist/`，把它整体放到服务器的 Web 目录，例如 `/srv/web-2fa/dist/`：

```bash
sudo mkdir -p /srv/web-2fa
sudo cp -r dist /srv/web-2fa/dist
```

### 2. nginx 配置

新建 `/etc/nginx/conf.d/web-2fa.conf`：

```nginx
server {
    listen 443 ssl;
    server_name 2fa.example.com;
    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    root /srv/web-2fa/dist;
    index index.html;

    # Vue 单页应用刷新兜底
    location / {
        try_files $uri $uri/ /index.html;
    }

    # 同源反向代理到 Node 后端，浏览器无需直连 8787
    location /api/ {
        proxy_pass http://127.0.0.1:8787;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}

# HTTP 强制跳转 HTTPS
server {
    listen 80;
    server_name 2fa.example.com;
    return 301 https://$host$request_uri;
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

两个必须注意的点：

1. **必须 HTTPS**。`localhost` 之外，Web Crypto（TOTP 的 HMAC 与 AES 加解密）只在安全上下文可用；用 http 打开域名会直接失效。
2. **服务地址无需在构建时写死**。默认留空即走同源 `/api/*`（当前站点域名），也可在 `frontend/sync.config.json` 写入 `serviceUrl` 或用 `VITE_SYNC_SERVICE_URL` 在构建时固化默认值；页面「同步配置」中仍可手动覆盖。采用上面的同源反代后无需填写即可同步，同一份 `dist/` 换域名不用重新打包。

## 二、部署后端

### 1. 准备目录与用户

```bash
sudo useradd --system --home /srv/web-2fa --shell /usr/sbin/nologin web2fa
sudo mkdir -p /srv/web-2fa/backend
sudo cp -r backend/index.mjs backend/package.json backend/package-lock.json /srv/web-2fa/backend/
sudo chown -R web2fa:web2fa /srv/web-2fa
```

### 2. 安装依赖

```bash
cd /srv/web-2fa/backend
sudo -u web2fa npm ci --omit=dev
```

> `better-sqlite3` 会在安装时编译原生模块，缺少编译工具链会失败。若只想用 PostgreSQL，可改为设置 `DATABASE_URL` 后安装（驱动是纯 JS）。Node 跨大版本升级后需执行 `sudo -u web2fa npm rebuild better-sqlite3`。

后端没有构建步骤，入口就是 `index.mjs`；表在首次启动时自动创建，无需手工迁移。

### 3. systemd 服务

新建 `/etc/systemd/system/web-2fa.service`：

```ini
[Unit]
Description=web-2fa encrypted sync service
After=network.target

[Service]
Type=simple
User=web2fa
WorkingDirectory=/srv/web-2fa/backend
Environment=NODE_ENV=production
Environment=PORT=8787
# 使用 PostgreSQL 时，替换为下面这一行（删掉上一行的注释即可）：
# Environment=DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/web2fa
ExecStart=/usr/bin/node index.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

`WorkingDirectory` 决定 SQLite 默认库文件的位置：`backend/data/web2fa.db`（相对路径基于 `index.mjs` 所在目录，会自动创建 `data/`）。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now web-2fa
sudo systemctl status web-2fa
```

### 4. 验证

```bash
curl http://127.0.0.1:8787/api/health
# 期望：{"ok":true,"service":"web-2fa-vault","database":"sqlite"}

curl https://2fa.example.com/api/health
# 经过 nginx 反代应返回同样的 JSON
```

浏览器打开站点，在「同步配置」中服务地址留空（默认即当前站点 `https://2fa.example.com`），填写用户名、自设密码，保存后会自动注册/登录并执行一次完整同步。另用一台设备以相同用户名与密码登录，能拉到同一份密文即部署成功。

## 三、环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8787` | 后端监听端口，改端口时同步改 nginx 的 `proxy_pass` |
| `DATABASE_URL` | 空（SQLite `backend/data/web2fa.db`） | `sqlite:<路径>` 或 `postgres(ql)://…` |

切换 PostgreSQL 只需改一个串，表结构相同但**数据不会自动迁移**，等于换一个空库。细节见 [数据库选型与切换](database.md)。

## 四、运维与安全

- **备份 `backend/data/`**：SQLite 下这是全部密文的唯一存储。建议用 `sqlite3 web2fa.db ".backup ..."` 或定时复制文件；PostgreSQL 用常规 `pg_dump`。
- **收窄 CORS**：后端当前返回 `Access-Control-Allow-Origin: *`。采用同源反代后前端不会跨域，可在 `backend/index.mjs` 的 `corsHeaders()` 中改成本站点域名，或直接移除。
- **加限流**：后端目前没有速率限制，`/api/auth` 可被匿名调用。公网部署建议在 nginx 层对 `/api/auth` 做 `limit_req`，或前置 WAF。
- **保持 HTTPS**：证书续期后确认 `systemctl reload nginx`；Web Crypto 失效时页面会给出错误提示。
- **升级前端**：重新 `npm run build` 并覆盖 `/srv/web-2fa/dist/` 即可，后端与数据库不用动。
- **升级后端**：替换 `index.mjs` 后 `sudo systemctl restart web-2fa`；若改了依赖，先 `npm ci` 再重启。

完整的密钥派生、零知识边界与风险清单见 [安全设计](security.md)。

## 五、常见问题

| 现象 | 原因与处理 |
|---|---|
| 页面能打开，但验证码不生成或同步报错 | 不是 HTTPS，Web Crypto 不可用 |
| `/api/health` 经 nginx 返回 502 | 后端未启动或端口不符；查 `systemctl status web2fa` 与 `ss -lntp \| grep 8787` |
| 后端启动报数据库错误 | 检查 `data/` 目录权限是否属于 `web2fa` |
| `npm ci` 编译 `better-sqlite3` 失败 | 安装 `build-essential python3 make`，或改用 PostgreSQL 配置串 |
| 换了域名后同步失败 | 若构建时通过 `sync.config.json` / `VITE_SYNC_SERVICE_URL` 写死了旧域名，需重新 build；未写死时留空即可用新域名同源同步 |
