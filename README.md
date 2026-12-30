# Murmur

Murmur 是自托管音频库和播放器。把本地目录、OpenList、WebDAV 或 OneDrive 接到同一台服务端，按作品浏览音轨、封面和字幕，在不同设备间同步进度、收藏与歌单。

- 播放器支持断点续播、变速、A/B 循环、睡眠定时和系统媒体控制。
- 管理员可探测存储源、扫描目录、管理元数据，并按需启用 DLsite、ASMR.one 在线刮削。
- Web 可与 API 同源部署。桌面端复用 Web 界面，通过本机媒体桥播放大文件。移动客户端可从 OpenAPI 生成 SDK。

## 架构

| 目录 | 职责 |
| --- | --- |
| `packages/shared` | Zod 模型、OpenAPI 3.1 契约与字幕解析 |
| `apps/server` | Node.js HTTP API、SQLite、扫描与刮削、存储适配和媒体代理 |
| `apps/web` | React、Vite、Web Audio、Media Session 与静态资源缓存 |
| `apps/desktop` | Tauri v2、内存会话与 Rust 回环流服务 |
| `apps/mobile` | Capacitor 6 Android / iOS 工程生成、同步与打包 |

详见 [设计文档](DESIGN.md)、[公网 VPS 生产部署指南](docs/DEPLOY.md) 和 [React Native / Flutter 接入指南](docs/MOBILE_API.md)。

## 快速开始

使用 Node.js 24 和 pnpm 10。以下命令在仓库根目录执行，示例使用 PowerShell。已有 `.env` 时直接编辑，保留原密钥。

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env -NoClobber
pnpm dev
```

另开终端执行 `pnpm --filter @murmur/web dev`，访问 Vite 输出的地址（默认 http://localhost:5173）。Vite 把 /api 转发至 127.0.0.1:3000。首次从本机创建管理员，也可以在启动前同时配置 `MURMUR_ADMIN_USER` 和 `MURMUR_ADMIN_PASSWORD`。已有用户时环境变量不会重置密码。

生产部署可运行 `pnpm build`，在 .env 设置 `MURMUR_WEB_DIST=apps/web/dist`，再运行 `node apps/server/dist/main.js`。健康检查位于 [/api/v1/health](http://127.0.0.1:3000/api/v1/health)。默认 SQLite 文件为 `data/murmur.sqlite`。

## 添加媒体

修改环境变量后重启服务。在管理页新建存储源，探测连接、浏览目录并启动扫描。建议每部作品单独放在一个目录，先用小目录验证音轨、封面和字幕。

| 来源 | 配置 |
| --- | --- |
| 本地 | `MURMUR_LOCAL_ROOTS=D:\Media;E:\Audio`，Linux 使用冒号分隔。源根目录必须是允许目录或其子目录的绝对路径。容器内填写 /media。 |
| OpenList | URL 填服务地址，根目录填挂载路径如 /Audio。按需填用户名和密码或 token，受保护目录另填 directoryPassword。 |
| WebDAV | URL 填 DAV 端点，如 https://dav.example.org/remote.php/dav/files/me/ ，根目录填 Audio。按需使用账号密码或 Bearer。 |
| OneDrive | 配置 tenant、clientId、driveId、redirectUri，根目录填 rootItemId。需要完成相应 OAuth 授权，不能用 Murmur 登录令牌替代网盘令牌。 |

保存远程凭据前生成 32 字节密钥，将结果写到 `MURMUR_MASTER_KEY`，或用 `MURMUR_MASTER_KEY_FILE` 指向只读密钥文件，二选一。

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

私网存储需在 `MURMUR_ALLOW_PRIVATE_HOSTS` 中逐个允许主机和端口，如 `nas.local:5244`。额外 HTTPS 端口由 `MURMUR_ALLOWED_HTTPS_PORTS` 配置。默认推荐 proxy。使用 auto 时还需按需在源的 config.directHosts 中列出可信直链主机。其他网盘可先挂载至 OpenList，原生适配可参考 `apps/server/src/storage/onedrive.ts`，实现 StorageProvider 并在 registry.ts 注册配置和能力，同步更新共享模型与管理表单。

## Docker Compose

1. 安装 Docker Compose v2。在根目录 .env 中设置强密码 `MURMUR_ADMIN_PASSWORD`，用户名默认 admin。使用远程凭据时同时设置上述主密钥。Compose 只传递模板中声明的变量。
2. 创建 data 和 media 目录。Linux 上确保 UID 1000 可写 data、可读取 media，例如在新安装时执行 `mkdir -p data media && sudo chown 1000:1000 data`。可修改只读挂载左侧指向已有媒体目录。
3. 运行 `docker compose up -d --build`，通过 `docker compose ps` 查看健康状态，访问 http://127.0.0.1:3000 。排障使用 `docker compose logs -f murmur`。
4. 同网络 OpenList 示例见 [docker-compose.yml](docker-compose.yml)。取消服务及私网允许项的注释，配置挂载后用服务名 openlist 连接。容器内 localhost 指向自身。

默认仅向宿主机回环发布端口。对外部署请使用 HTTPS 反代，保留 Host、Origin、Range 和 If-Range，设置 `MURMUR_ORIGIN` 为实际公开来源。避免把初始化接口代理给不可信访问者。停服后备份整个 data 目录，密钥分开保管。丢失密钥会导致已保存的凭据不可用。

## Tauri v2 桌面端

安装 [Tauri 系统依赖](https://v2.tauri.app/start/prerequisites/) 和稳定版 Rust。Windows 需要 MSVC C++ 构建工具和 WebView2。先完成管理员初始化并启动服务端。将下行加入服务端 .env，按目标平台删去不需要的来源并重启。

```dotenv
MURMUR_CORS_ORIGINS=http://tauri.localhost,tauri://localhost,http://localhost:5173
```

```sh
pnpm --filter @murmur/desktop dev
pnpm --filter @murmur/desktop build
```

dev 自动启动 5173 端口的 Vite，请先关闭独立 Vite。build 自动构建 Web，安装包位于 `apps/desktop/src-tauri/target/release/bundle/`。在登录页展开“服务器与认证”，填写服务端基础地址（如 http://127.0.0.1:3000，不含 /api/v1），保存后登录。开发时也可以留空走 Vite 代理。

桌面强制 Bearer。地址保存在 WebView 本地，令牌只在内存中，刷新后重新登录。Rust 仅监听 127.0.0.1 随机端口，签发五分钟媒体票据，切换绑定或退出时撤销。不要记录票据 URL。跨域白名单只允许完整来源，不带路径或末尾斜杠。Cookie 写入仍需同源及 CSRF 校验。不要将不可信站点加入白名单。

Windows 构建生成 NSIS 安装程序和 MSI，macOS 构建生成 DMG。首次构建前在仓库根目录执行 `pnpm install`。

## Android、iOS 与云端打包

使用 Node.js 24、pnpm 10。安装依赖后，Android 可用 JDK 17 和 Android SDK 执行 `pnpm --filter @murmur/mobile build:android`。iOS 需要 macOS、Xcode 和 CocoaPods。详见[移动端构建与签名指南](apps/mobile/README.md)。

服务端需将 `https://localhost`（Android）和 `capacitor://localhost`（iOS）按需追加到 `MURMUR_CORS_ORIGINS`，用英文逗号分隔并重启。手机登录后通过 `POST /api/v1/media/ticket` 换取单资源票据，播放器可在五分钟内多次发起 Range 请求。退出登录立即撤销。票据仅保存在服务进程内，多实例部署需会话粘性。请在反向代理日志中隐藏 URL 查询参数。

Push 和 PR 运行 CI。在 GitHub Actions 的 **Build apps** 中点击 **Run workflow** 或推送 `v*` 标签，可下载 Windows、macOS、Android 和未签名 iOS 产物。

## 检查

```sh
pnpm typecheck
pnpm test
pnpm build
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
docker compose config --quiet
```

桌面实测时用长 FLAC 拖动播放位置，确认媒体请求指向回环 /media，Range 命中返回 206，退出后旧票据返回 403。不要把 .env、SQLite、备份或访问令牌提交到仓库。
