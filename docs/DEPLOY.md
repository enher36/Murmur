# 公网 VPS 生产部署指南

Murmur 服务端是**单进程 Node 24** 应用（内置 `node:sqlite` + 托管 Web/PWA 前端，无外部数据库、无 C++ 原生编译依赖），适合直接部署在一台公网 VPS 上，作为 **Web、Windows/macOS 桌面端、Android/iOS App** 的统一多端核心服务端。

---

## 一、推荐架构（Docker Compose + Caddy 自动 HTTPS）

```text
Web / 桌面端 / 手机端 ──HTTPS──▶ Caddy / Nginx (443) ──HTTP──▶ Murmur (127.0.0.1:3000)
                                                                      ├── ./data/murmur.sqlite + 封面/字幕缓存
                                                                      ├── ./media (只读本地库，可选)
                                                                      └── 出站代理 / OpenList / WebDAV / ASMR.one / AI
```

---

## 二、快速部署步骤（Docker Compose）

### 1. 准备目录与权限

Murmur 容器以非 root 用户 `node`（UID `1000`）运行，请先确保 `data` 目录可写：

```bash
mkdir -p /opt/murmur/data /opt/murmur/media
cd /opt/murmur
sudo chown -R 1000:1000 data
```

下载或复制仓库根目录的 `docker-compose.yml` 与 `.env.example`（或 `git clone` 仓库）。

### 2. 配置 `.env`

先生成 32 字节加密主密钥（用于加密网盘、AI 翻译/ASR 与代理密码，**请务必异地备份**）：

```bash
openssl rand -base64 32
```

新建 `/opt/murmur/.env`：

```dotenv
# 管理员首次初始化账号（已有用户后不会覆盖密码）
MURMUR_ADMIN_USER=admin
MURMUR_ADMIN_PASSWORD=请替换为高强度密码

# 32 字节 Base64 主密钥（粘贴上面 openssl 生成的结果）
MURMUR_MASTER_KEY=请粘贴生成的32字节Base64密钥

# 公网 HTTPS 访问地址（不含末尾斜杠）
MURMUR_ORIGIN=https://music.example.com

# 位于 Caddy / Nginx 本机反代后务必开启，用于正确识别真实客户端 IP 与登录限流
MURMUR_TRUST_PROXY=true

# 放行桌面端（Tauri）与移动端（Capacitor）接入
MURMUR_CORS_ORIGINS=http://tauri.localhost,https://tauri.localhost,tauri://localhost,https://localhost,capacitor://localhost

# 公网部署必须保持关闭！
MURMUR_SINGLE_USER=false
```

### 3. 启动服务

使用 GitHub Container Registry 自动构建的多架构镜像（支持 `linux/amd64` 与 `linux/arm64`）：

```bash
docker compose pull
docker compose up -d
docker compose ps
```

检查健康状态：

```bash
curl http://127.0.0.1:3000/api/v1/health
# 返回 {"ok":true}
```

> 如需从本地源码构建，执行 `docker compose up -d --build`。

---

## 三、HTTPS 反向代理配置

### 方案 A：Caddy（推荐，自动申请续期 SSL 证书）

安装 Caddy 后编辑 `/etc/caddy/Caddyfile`：

```caddy
music.example.com {
    reverse_proxy 127.0.0.1:3000 {
        flush_interval -1
    }
}
```

重载生效：

```bash
sudo systemctl reload caddy
```

### 方案 B：Nginx

新建 `/etc/nginx/sites-available/murmur.conf`（关键在于关闭 `proxy_buffering`，确保 Range 音频拖动流式响应不卡顿，且放宽超时适配 ASR 音频转写）：

```nginx
server {
    listen 443 ssl http2;
    server_name music.example.com;

    ssl_certificate     /etc/letsencrypt/live/music.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/music.example.com/privkey.pem;

    # 隐藏 URL 查询参数中的短期媒体票据
    access_log /var/log/nginx/murmur.access.log;

    client_max_body_size 100m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 流式音频与 Range 拖动必须关闭缓冲
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

---

## 四、裸机 Node 24 + systemd 部署（无 Docker）

```bash
git clone https://github.com/enher36/Murmur.git /opt/murmur
cd /opt/murmur
corepack enable
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env
# 编辑 .env，设置 MURMUR_WEB_DIST=apps/web/dist 及上述公网必填项
```

创建 `/etc/systemd/system/murmur.service`：

```ini
[Unit]
Description=Murmur ASMR Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/murmur
ExecStart=/usr/bin/node /opt/murmur/apps/server/dist/main.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

启用并启动：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now murmur
sudo journalctl -u murmur -f
```

---

## 五、公网安全检查清单

1. **严禁公网开启单用户免登录**：确认 `.env` 中 `MURMUR_SINGLE_USER=false` 且后台「用户与权限」里未开启免登录模式。
2. **推荐注册策略**：在管理中心 →「用户与权限」保持「关闭注册」或「邀请码」模式，给家人/朋友发放一次性或限次邀请码。
3. **只把 3000 端口绑在 `127.0.0.1`**：公网流量只走 443 HTTPS 反代，防止明文传输令牌与 Cookie。
4. **独立备份密钥与数据**：
   - 停服（或 SQLite 空闲）后打包备份 `/opt/murmur/data`。
   - `MURMUR_MASTER_KEY` 单独保存在密码管理器中；丢失主密钥会导致已保存的网盘/AI/代理密码无法解密。
5. **出站代理分流**：如果 VPS 访问 ASMR.one / DLsite / AI 接口受限，直接在管理中心 →「代理与网络」添加 HTTP/HTTPS/SOCKS5 代理并按业务分流即可，无需折腾宿主机透明代理。

---

## 六、多端接入与日常升级

- **Web / PWA**：直接访问 `https://music.example.com`，登录即可（30 天 `HttpOnly` Cookie）。
- **Windows / macOS 桌面端 & Android / iOS App**：
  - 在登录页或「设置 → 服务器」新增档案，地址填 `https://music.example.com`（自动启用 Bearer 模式），勾选「记住登录状态」。
  - 如同时有家里局域网/Tailscale 节点，可添加多个档案并开启「故障自动切换」。
- **日常升级（Docker）**：

```bash
cd /opt/murmur
docker compose pull
docker compose up -d
```
