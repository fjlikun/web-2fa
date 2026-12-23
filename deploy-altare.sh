#!/usr/bin/env bash
# ============================================================================
# deploy-altare.sh —— web-2fa 在无 systemd 的 Altare 沙箱（proot 容器）上部署
#
# 设计原则（与已有 Init-altare.sh / nginx-autostart.sh 共存）：
#   1. nginx 不存在就安装；nginx-autostart.sh 不存在就补写，存在则原样保留。
#      本应用另有独立的 web2fa.conf 与 web2fa-autostart.sh（只管后端进程）。
#   2. nginx 站点：配置了域名就用 server_name 精确匹配；未配置则用 server_name _
#      + default_server，保证无域名时该端口也能命中。
#   3. 后端依赖在沙箱内 npm ci（better-sqlite3 原生模块须在目标机编译）；
#      CI 只上传源码与前端 dist，不上传 node_modules。
#   4. 数据库：DATABASE_URL 非空走 PostgreSQL，空则走默认 SQLite；
#      配置写入运行时 env 文件，由启动脚本和自启脚本共同加载。
#   5. 全程幂等：init / deploy 可重复执行；status 只读。
#
# 用法：
#   WEB_PORT=25826 SERVER_NAME=xxx.go.altare.global bash deploy-altare.sh init
#   WEB_PORT=25826 DATABASE_URL='postgres://...' bash deploy-altare.sh deploy
#   bash deploy-altare.sh status
#
# 说明：SERVER_NAME / DATABASE_URL 均可省略（省略 = 无域名 / SQLite）。
#       CI 传入 DATABASE_URL 时使用 base64（DATABASE_URL_B64），避免特殊字符被 shell 破坏。
# ============================================================================

set -euo pipefail

# ============================ 可配置区 ============================
APP_ROOT="${APP_ROOT:-/srv/web-2fa}"                                   # 应用根目录
BACKEND_DIR="${APP_ROOT}/backend"                                      # 后端源码（含 data/）
DIST_DIR="${APP_ROOT}/dist"                                            # 前端构建产物
NGINX_CONF="${NGINX_CONF:-/etc/nginx/conf.d/web2fa.conf}"              # 本应用专属 nginx 配置
AUTOSTART_NGINX="${AUTOSTART_NGINX:-/etc/profile.d/nginx-autostart.sh}" # 平台级 nginx 自启（缺失则补写）
AUTOSTART="${AUTOSTART:-/etc/profile.d/web2fa-autostart.sh}"           # 本应用自启（只管后端）
LOG_FILE="${LOG_FILE:-/var/log/web-2fa-backend.log}"                   # 后端日志
LOCK_FILE="${LOCK_FILE:-/tmp/web2fa-deploy.lock}"                      # 部署互斥锁
RUNTIME_ENV="${RUNTIME_ENV:-${APP_ROOT}/.env.runtime}"                 # 运行时 env（DATABASE_URL / PORT）
BACKEND_PORT="${BACKEND_PORT:-8787}"                                   # 后端监听端口（仅本机）
WEB_PORT="${WEB_PORT:-}"                                               # 必填：Altare 控制台分配的对外端口
SERVER_NAME="${SERVER_NAME:-}"                                         # 可选：绑定到该端口的 HTTPS 名称
DATABASE_URL="${DATABASE_URL:-}"                                       # 可选：pg 连接串；空 = SQLite
DATABASE_URL_B64="${DATABASE_URL_B64:-}"                               # 可选：CI 传入的 base64 形式
PG_CA_CERT="${PG_CA_CERT:-${APP_ROOT}/web-2fa.crt}"                    # 可选：PG CA 证书路径；存在则启用严格 TLS 校验
HEALTH_PATH="/api/health"
DEPS_STAMP="${APP_ROOT}/.backend-deps.sha256"                          # 依赖锁文件指纹
PROC_MATCH="node ${BACKEND_DIR}/index.mjs"                             # 用绝对路径启动，便于 pgrep 精确匹配
# =================================================================

log()  { echo "[INFO]  $*"; }
warn() { echo "[WARN]  $*"; }
ok()   { echo "[OK]    $*"; }
err()  { echo "[ERROR] $*" >&2; exit 1; }

usage() {
    cat <<EOF
用法: bash deploy-altare.sh <init|deploy|restart|status|help>

  init     首次初始化：补齐 nginx / 自启、装依赖、写配置、启动、校验
  deploy   发布新版本：与 init 同一套幂等流程（CI 每次调用）
  restart  仅重启后端进程并校验
  status   查看进程、nginx、数据库与健康检查状态（只读）
  help     显示本帮助

环境变量：
  WEB_PORT          必填，Altare 控制台分配的对外端口，如 25826
  SERVER_NAME       可选，绑定到该端口的 HTTPS 名称；留空则用 _ + default_server
  DATABASE_URL      可选，PostgreSQL 连接串；留空则后端走默认 SQLite
  DATABASE_URL_B64  可选，DATABASE_URL 的 base64 形式（CI 用，优先级更高）
  PG_CA_CERT        PostgreSQL CA 证书路径，默认 ${APP_ROOT}/web-2fa.crt；存在则写入 PGSSLROOTCERT
  BACKEND_PORT      后端本机端口，默认 8787
  APP_ROOT          应用根目录，默认 /srv/web-2fa
EOF
}

check_root() {
    [ "$(id -u)" -eq 0 ] || err "需要 root 权限运行（当前 UID=$(id -u)）"
    ok "当前为 root"
}

require_env() {
    case "$WEB_PORT" in
        ''|*[!0-9]*) err "WEB_PORT 未设置或不是数字：请填 Altare 控制台分配的对外端口" ;;
    esac
    [ "$WEB_PORT" -ge 1 ] && [ "$WEB_PORT" -le 65535 ] || err "WEB_PORT 超出 1-65535"
    if [ -n "$SERVER_NAME" ]; then
        ok "WEB_PORT=$WEB_PORT  SERVER_NAME=$SERVER_NAME（server_name 精确匹配）"
    else
        ok "WEB_PORT=$WEB_PORT  未配置域名（server_name _ + default_server）"
    fi
}

decode_database_url() {
    # CI 用 base64 传参，避免 URL 中的 & ? / 等字符被 shell 破坏
    if [ -n "$DATABASE_URL_B64" ]; then
        if command -v base64 >/dev/null 2>&1; then
            DATABASE_URL="$(printf '%s' "$DATABASE_URL_B64" | base64 -d)"
        else
            err "需要 base64 命令解码 DATABASE_URL_B64"
        fi
    fi
    if [ -n "$DATABASE_URL" ]; then
        ok "数据库：使用配置串（PostgreSQL）"
    else
        ok "数据库：未配置 DATABASE_URL，使用默认 SQLite"
    fi
}

acquire_lock() {
    if command -v flock >/dev/null 2>&1; then
        exec 9>"$LOCK_FILE"
        flock -n 9 || err "另一个部署正在运行（锁文件 $LOCK_FILE；若上次进程异常退出，可检查持有 FD 9 的进程并终止）"
    else
        warn "未找到 flock，跳过部署互斥"
    fi
}

# ---------- nginx：缺失则安装，已有则绕过 ----------
ensure_nginx() {
    if command -v nginx >/dev/null 2>&1; then
        ok "nginx 已存在，跳过安装：$(nginx -v 2>&1 | sed 's/^[^ ]* //')"
        return
    fi
    log "未检测到 nginx，开始安装 ..."
    # 沙箱常见遗留 apt 进程占 dpkg 锁，先检测告警（不自动 kill）
    local stuck
    stuck=$(ps -eo pid,etime,cmd 2>/dev/null | grep -E '[a]pt|[d]pkg' | awk '{print $1, $2}' || true)
    if [ -n "$stuck" ]; then
        warn "检测到 apt/dpkg 进程，若安装卡住请先处理："
        echo "$stuck" | sed 's/^/        /'
    fi
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq nginx
    command -v nginx >/dev/null 2>&1 || err "nginx 安装失败"
    # 无 systemd，policy-rc.d denied 属正常现象
    ok "nginx 安装完成"
}

# ---------- nginx 自启：缺失则补写，已有则保留 ----------
ensure_nginx_autostart() {
    if [ -f "$AUTOSTART_NGINX" ]; then
        ok "已有 nginx 自启脚本，原样保留：$AUTOSTART_NGINX"
        return
    fi
    log "未检测到 nginx 自启脚本，补写：$AUTOSTART_NGINX"
    mkdir -p "$(dirname "$AUTOSTART_NGINX")"
    cat > "$AUTOSTART_NGINX" <<'EOF'
#!/bin/sh
# 沙箱开机自启：若 nginx 未运行则拉起（幂等）。
# 沙箱启动时执行 /bin/bash -l 会加载 /etc/profile.d/*.sh；已运行则跳过。
if [ -x /usr/sbin/nginx ]; then
    if ! pgrep -x nginx >/dev/null 2>&1; then
        /usr/sbin/nginx >/dev/null 2>&1
    fi
fi
EOF
    chmod +x "$AUTOSTART_NGINX"
    ok "nginx 自启脚本已补写"
}

check_code() {
    [ -f "${BACKEND_DIR}/index.mjs" ] || err "未找到 ${BACKEND_DIR}/index.mjs：请先用 CI 上传发布包"
    [ -d "$DIST_DIR" ] || err "未找到前端目录 $DIST_DIR：请先用 CI 上传发布包"
    ok "发布包就位：backend + dist"
}

install_backend_deps() {
    [ -f "${BACKEND_DIR}/package-lock.json" ] || err "缺少 backend/package-lock.json"

    local current
    current="$(sha256sum "${BACKEND_DIR}/package-lock.json" | awk '{print $1}')"
    local need=1
    if [ -d "${BACKEND_DIR}/node_modules/better-sqlite3" ] && [ -f "$DEPS_STAMP" ]; then
        [ "$(cat "$DEPS_STAMP")" = "$current" ] && need=0
    fi

    if [ "$need" -eq 0 ]; then
        ok "后端依赖已是最新，跳过 npm ci"
        return
    fi

    log "安装后端依赖（原生模块需在沙箱本地编译）..."
    if ! command -v make >/dev/null 2>&1 || ! command -v g++ >/dev/null 2>&1; then
        log "安装编译工具链 build-essential python3 ..."
        export DEBIAN_FRONTEND=noninteractive
        apt-get update -qq
        apt-get install -y -qq build-essential python3
    fi
    ( cd "$BACKEND_DIR" && npm ci --omit=dev )
    printf '%s' "$current" > "$DEPS_STAMP"
    ok "后端依赖安装完成"
}

shell_quote() {
    # 生成可安全 source 的单引号字符串
    local s="${1//\'/\'\\\'\'}"
    printf "'%s'" "$s"
}

# 把 DATABASE_URL / PORT / PGSSLROOTCERT 写入运行时 env 文件；启动与自启都加载它
write_runtime_env() {
    mkdir -p "$(dirname "$RUNTIME_ENV")"
    local quoted_url quoted_port quoted_ca ca_line="" ca_note=""
    quoted_url="$(shell_quote "$DATABASE_URL")"
    quoted_port="$(shell_quote "$BACKEND_PORT")"
    if [ -n "$DATABASE_URL" ] && [ -f "$PG_CA_CERT" ]; then
        quoted_ca="$(shell_quote "$PG_CA_CERT")"
        ca_line="PGSSLROOTCERT=${quoted_ca}"
        ca_note="，严格 CA 证书校验"
    fi
    cat > "$RUNTIME_ENV" <<EOF
# 由 deploy-altare.sh 生成；DATABASE_URL 为空时后端使用默认 SQLite
DATABASE_URL=${quoted_url}
PORT=${quoted_port}
${ca_line}
EOF
    chmod 600 "$RUNTIME_ENV"
    # 只回显数据库类型，不打印连接串（避免密码进入 CI 日志）
    if [ -n "$DATABASE_URL" ]; then
        ok "运行时配置已写入：$RUNTIME_ENV（数据库：PostgreSQL${ca_note}）"
    else
        ok "运行时配置已写入：$RUNTIME_ENV（数据库：SQLite）"
    fi
}

write_nginx_conf() {
    mkdir -p "$(dirname "$NGINX_CONF")"
    local server_line default_mark
    if [ -n "$SERVER_NAME" ]; then
        server_line="server_name ${SERVER_NAME};"
        default_mark=""   # 不抢占 default_server，避免多站点冲突
    else
        server_line="server_name _;"
        default_mark=" default_server"
        warn "未配置域名：本端口使用 default_server；若同端口已有其它 default_server 将冲突"
    fi
    # HTTPS 由 Altare 边缘终止，nginx 内部监听明文端口
    cat > "$NGINX_CONF" <<EOF
# 由 deploy-altare.sh 生成；本应用独立配置，不影响其它站点。
server {
    listen 0.0.0.0:${WEB_PORT}${default_mark};
    listen [::]:${WEB_PORT}${default_mark};
    ${server_line}

    root ${DIST_DIR};
    index index.html;

    # SPA 刷新兜底
    location / {
        try_files \$uri \$uri/ /index.html;
    }

    # 同源反代后端；Web Crypto 要求 HTTPS，证书由平台边缘提供
    location /api/ {
        proxy_pass http://127.0.0.1:${BACKEND_PORT};
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
    nginx -t >/dev/null 2>&1 || err "nginx 配置校验失败：$NGINX_CONF（常见原因：同端口重复的 default_server）"
    ok "nginx 配置写入并通过校验：$NGINX_CONF"
}

write_autostart() {
    mkdir -p "$(dirname "$AUTOSTART")"
    # 只负责拉起后端进程；nginx 的自启由 AUTOSTART_NGINX 负责
    cat > "$AUTOSTART" <<EOF
#!/bin/sh
# web-2fa 后端自启（幂等）。沙箱启动执行 /bin/bash -l 加载 /etc/profile.d/*.sh。
# nginx 自启不在此脚本内；数据库配置从 ${RUNTIME_ENV} 加载。
if ! pgrep -f '${PROC_MATCH}' >/dev/null 2>&1; then
    if [ -f '${RUNTIME_ENV}' ]; then
        set -a
        . '${RUNTIME_ENV}'
        set +a
    fi
    cd '${BACKEND_DIR}' || exit 0
    nohup node '${BACKEND_DIR}/index.mjs' >> '${LOG_FILE}' 2>&1 9>&- &
fi
EOF
    chmod +x "$AUTOSTART"
    ok "后端自启脚本写入：$AUTOSTART（不影响 nginx 自启）"
}

reload_nginx() {
    if pgrep -x nginx >/dev/null 2>&1; then
        nginx -s reload
        ok "nginx 已 reload"
    else
        nginx
        ok "nginx 已启动"
    fi
}

stop_backend() {
    local pids
    pids="$(pgrep -f "$PROC_MATCH" || true)"
    if [ -n "$pids" ]; then
        log "停止后端进程：$pids"
        kill $pids 2>/dev/null || true
        for _ in 1 2 3 4 5; do
            pgrep -f "$PROC_MATCH" >/dev/null 2>&1 || break
            sleep 1
        done
    fi
}

start_backend() {
    log "启动后端：$PROC_MATCH"
    # 加载运行时配置（DATABASE_URL / PORT）
    set -a
    . "$RUNTIME_ENV"
    set +a
    cd "$BACKEND_DIR"
    # 关闭 FD 9：acquire_lock 打开的锁 FD 若被常驻 node 继承，
    # 会导致此后所有部署都被 flock 判定为「另一个部署正在运行」。
    if command -v setsid >/dev/null 2>&1; then
        setsid nohup node "$BACKEND_DIR/index.mjs" >> "$LOG_FILE" 2>&1 < /dev/null 9>&- &
    else
        nohup node "$BACKEND_DIR/index.mjs" >> "$LOG_FILE" 2>&1 < /dev/null 9>&- &
    fi
    sleep 1
}

verify_backend() {
    local code="" body=""
    for _ in 1 2 3 4 5 6 7 8 9 10; do
        body="$(curl -s --max-time 3 "http://127.0.0.1:${BACKEND_PORT}${HEALTH_PATH}" 2>/dev/null || true)"
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${BACKEND_PORT}${HEALTH_PATH}" 2>/dev/null || echo 000)"
        [ "$code" = "200" ] && break
        sleep 1
    done
    if [ "$code" != "200" ]; then
        err "后端健康检查失败（HTTP ${code}），请查看日志：$LOG_FILE"
    fi
    ok "后端健康检查通过：$body"
}

verify_nginx_route() {
    local host="${SERVER_NAME:-localhost}" code
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "Host: ${host}" "http://127.0.0.1:${WEB_PORT}${HEALTH_PATH}" 2>/dev/null || echo 000)"
    if [ "$code" = "200" ]; then
        ok "经 nginx 反代的健康检查通过（Host: $host）"
    else
        warn "经 nginx 反代健康检查返回 HTTP ${code}：检查端口 ${WEB_PORT} 与域名配置"
    fi
}

do_init_or_deploy() {
    check_root
    require_env
    decode_database_url
    acquire_lock
    ensure_nginx
    ensure_nginx_autostart
    check_code
    install_backend_deps
    write_runtime_env
    write_nginx_conf
    write_autostart
    reload_nginx
    stop_backend
    start_backend
    verify_backend
    verify_nginx_route
}

do_restart() {
    check_root
    acquire_lock
    check_code
    [ -f "$RUNTIME_ENV" ] || write_runtime_env
    stop_backend
    start_backend
    verify_backend
    verify_nginx_route
}

do_status() {
    echo "============================================================"
    echo " web-2fa 沙箱部署状态"
    echo "============================================================"
    if pgrep -f "$PROC_MATCH" >/dev/null 2>&1; then
        ok "后端进程运行中：$(pgrep -f "$PROC_MATCH" | tr '\n' ' ')"
    else
        warn "后端进程未运行"
    fi
    if pgrep -x nginx >/dev/null 2>&1; then
        ok "nginx 运行中"
    else
        warn "nginx 未运行"
    fi
    if [ -f "$RUNTIME_ENV" ]; then
        # 只回显模式，不打印连接串（避免泄露密码）
        if grep -Eq "^DATABASE_URL='postgres(ql)?://" "$RUNTIME_ENV"; then
            if grep -q "^PGSSLROOTCERT=" "$RUNTIME_ENV"; then
                echo "  数据库模式: PostgreSQL（严格 CA 证书校验）"
            else
                echo "  数据库模式: PostgreSQL"
            fi
        else
            echo "  数据库模式: SQLite"
        fi
    else
        echo "  数据库模式: 未生成运行时配置（默认 SQLite）"
    fi
    local code body
    body="$(curl -s --max-time 3 "http://127.0.0.1:${BACKEND_PORT}${HEALTH_PATH}" 2>/dev/null || true)"
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 "http://127.0.0.1:${BACKEND_PORT}${HEALTH_PATH}" 2>/dev/null || echo 000)"
    echo "  本机健康检查: HTTP $code $body"
    [ -f "$NGINX_CONF" ] && echo "  nginx 配置: $NGINX_CONF" || echo "  nginx 配置: 未生成"
    [ -f "$AUTOSTART" ] && echo "  后端自启:   $AUTOSTART" || echo "  后端自启:   未生成"
    echo "  日志:       $LOG_FILE"
    echo "============================================================"
}

main() {
    local action="${1:-help}"
    case "$action" in
        init|deploy) do_init_or_deploy ;;
        restart)     do_restart ;;
        status)      do_status ;;
        help|-h|--help) usage ;;
        *) usage; err "未知操作：$action" ;;
    esac
}

main "$@"
