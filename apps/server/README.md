# Murmur HTTP 服务

在仓库根目录运行 `pnpm dev`，或先运行 `pnpm build` 再执行 `node apps/server/dist/main.js`。Node 版本至少为 24。默认监听 `127.0.0.1:3000`。环境变量示例在仓库根目录的 `.env.example`。可用 `GET /api/v1/health` 检查服务，接口描述见 `GET /api/v1/openapi.json`。

## 首次启动

- 在本机查看 `GET /api/v1/auth/status`。当 `needsSetup` 为真时，向 `POST /api/v1/auth/setup` 提交 `login` 和 `password`。也可以在首次启动前设置管理员环境变量。应先完成初始化，再开放反向代理。
- 登录时再传 `deviceId`。有 Origin 的请求默认使用 Cookie，其他请求默认使用 Bearer，也可以显式传 `mode` 为 `cookie` 或 `bearer`。Cookie 写请求须携带同源 Origin 和 `X-CSRF-Token`，令牌来自登录或 `GET /api/v1/auth/me` 的 `csrfToken`。原生客户端使用 `Authorization: Bearer <token>`。
- 正式部署使用 HTTPS 反向代理，设置 `MURMUR_ORIGIN` 为对外的 HTTPS Origin 以启用 Secure Cookie。将 `MURMUR_WEB_DIST` 指向独立的前端构建目录，勿放入密钥、数据库、媒体库或其他私有文件。
- 设置 `MURMUR_LOCAL_ROOTS` 后才能创建本地源。多个绝对路径用系统路径分隔符连接。存储凭证前需设置 32 字节随机主密钥的 Base64 值或密钥文件。凭证只通过 `credentials` 提交。
- 公网 HTTPS 默认允许 443 和 8443。额外端口通过 `MURMUR_ALLOWED_HTTPS_PORTS` 指定，源自身的显式同源端口也可用。私网源另需按主机和端口配置 `MURMUR_ALLOW_PRIVATE_HOSTS`。跨域重定向不继承私网例外。

## 作品与刮削

向 `POST /api/v1/sources` 提交以下结构，随后用返回的 id 调用 `POST /api/v1/sources/{id}/scans`。全量扫描和增量扫描均遍历目录，增量扫描只刷新未变化音轨的扫描代次。浏览目录时将条目的 `key` 原样作为下级请求的 `parent`。目录键和分页游标在服务重启后失效。

```json
{
  "name": "Audio",
  "kind": "local",
  "root": "D:/Media",
  "delivery": "proxy",
  "config": { "autoScrape": true, "online": false }
}
```

- `autoScrape` 默认关闭。打开后新增作品或音轨输入发生变化时会入队。手动触发使用 `POST /api/v1/works/{id}/scrape`，可选 `providers` 和 `fields`。本地解析始终执行。远端插件名为 `dlsite`、`asmrone`。
- `online` 默认为真，刮削时仅按唯一的 RJ、BJ、VJ 编号查询远端。设为假可禁用在线查询。镜像可通过 `MURMUR_DLSITE_BASE_URL` 和 `MURMUR_ASMRONE_BASE_URL` 设置。封面存放在 `MURMUR_DATA_DIR/covers`，单张上限 8 MiB。
- 队列最多同时执行两个任务。暂时失败后最多重试三次。查看 `GET /api/v1/scrape-jobs` 中的 `needs_review` 候选，再通过元数据 PATCH 接口提交 `revision`、`fields` 和完整的 `lockedFields` 列表。
- 默认代理音轨。要启用临时直链，配置源的 `delivery` 为 `auto` 或 `redirect`，并将受信任、只读、客户端可达的 CDN 主机加入 `config.directHosts`。客户端显式请求 `?delivery=auto` 时，只有适配器允许公开、有效期在 5 秒到 15 分钟之间、无需私密请求头、通过 HTTPS HEAD 的 Range 和公开 CORS 检查的链接才可跳转。OpenList 识别跨源 raw_url 中的 sign 和 Unix 秒级 expires。其他情况回退到代理。
