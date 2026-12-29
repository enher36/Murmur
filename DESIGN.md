# Murmur 系统设计

Phase 1 · 待审批 · 2026-12-29

Murmur 把本地磁盘和远端目录组织成一个自托管音声库。用户按作品浏览，按音轨播放，换设备时从上次听到的位置继续。首期采用单实例服务、共享媒体库、按用户隔离的收听记录。管理员配置源和刮削策略，普通用户只读媒体。默认不修改源文件，不转码，不向第三方发送目录清单。

## 1. 系统边界与工程布局

```mermaid
flowchart TB
  W[React Web / PWA] --> A[HTTPS REST /api/v1]
  D[Tauri v2 + WebView] --> A
  M[未来 RN / Flutter] --> A
  A --> G[身份认证与资源授权]
  G --> L[作品查询与用户同步]
  G --> J[扫描与重刮削任务]
  G --> P[媒体网关]
  L --> DB[(SQLite)]
  J --> DB
  J --> S[ScraperPipeline]
  S --> E[DLsite / ASMR.one / 本地解析]
  S --> C[(封面缓存)]
  S --> DB
  P --> C
  P --> R[StorageProviderRegistry]
  J --> R
  R --> F[Local / OpenList / WebDAV / Cloud]
  P --> B[代理返回字节或签发 302]
```

Node.js 24 + TypeScript 单体部署。HTTP 层处理鉴权、校验和流式响应，后台任务使用持久队列。同步的 node:sqlite 放在专用 Worker，串行短事务，网络请求与媒体解析在事务外完成。播放数据直接在源与响应之间流动，不经过数据库或 JSON。扫描和刮削失败时，已有索引仍可查询。

```text
Murmur/
├─ package.json · pnpm-workspace.yaml · pnpm-lock.yaml · tsconfig.base.json
├─ packages/shared/       运行时校验模型、DTO、错误码、OpenAPI 3.1 契约
├─ apps/server/
│  ├─ src/http/           路由、会话、鉴权、Range
│  ├─ src/db/             Worker、仓储、版本化迁移
│  ├─ src/storage/        注册表、源适配器、受控 HTTP 客户端
│  ├─ src/library/        扫描、作品聚合、字幕关联
│  └─ src/scraping/       识别、匹配、合并、封面与任务调度
├─ apps/web/              React + Vite + TypeScript + Tailwind CSS
│  ├─ src/                路由、API 客户端、播放器、PWA
│  └─ dist/               Web 与桌面共用构建产物
└─ apps/desktop/
   └─ src-tauri/          Tauri v2 配置、权限、原生集成
```

pnpm workspace 匹配 apps/* 和 packages/*。Web 与 server 只依赖 shared 的公共契约，数据库实体、凭证和上游 URL 留在服务端。由同一套校验模型生成 OpenAPI 和 TS 类型，CI 校验契约差异及示例响应。移动端按 OpenAPI 生成客户端，无需依赖 Node。

Windows/Linux 可直接运行 Node 服务，Docker 使用同一构建产物，媒体根只读挂载，数据目录持久化。优先采用 Node 内置模块及纯 JS 解析器，服务端安装无需本地 C++ 编译。桌面打包单独使用 Rust 工具链。生产环境推荐反向代理提供同源 HTTPS、静态文件和 API，关闭媒体响应缓冲与压缩。

## 2. SQLite 数据模型

以下为逻辑表结构。id 和外键为 TEXT UUID，时间戳和播放位置均为 INTEGER 毫秒，日期为 ISO 日历日期，布尔值为受约束的 0/1。PK 为主键，U 为唯一约束，? 表示可空。除特别说明外，单 id 表以 id 为 PK，关系字段按同名实体建立外键。可变实体带 updated_at。JSON 列需通过结构校验。

| 表 | 字段及约束 |
|---|---|
| users | id, login U, password_hash, role(admin/user), disabled |
| sessions | id, user_id, token_hash U, device_id, expires_at, revoked_at? |
| sources | id, name, kind, root, config_json, secret_ref?, enabled, delivery(auto/proxy/redirect), scan_generation, last_success_at? |
| source_secrets | id, source_id U, key_version, nonce, ciphertext, auth_tag。加密字段用 BLOB，sources.secret_ref 指向此表 |
| scans | id, source_id, generation, state, cursor_json?, counters_json, lease_until?, error_code?, started_at, finished_at?, U(source_id,generation) |
| works | id, source_id, root_key, external_code?, title, summary?, release_date?, rating?, cover_id?, confidence REAL, state, seen_generation, revision, U(source_id,root_key) |
| tracks | id, work_id, file_key, provider_id?, fingerprint?, title, disc_no, sort_no, mime, codec?, size_bytes, duration_ms?, etag?, mtime?, state, seen_generation, U(work_id,file_key), U(work_id,id) |
| subtitles | id, track_id, file_key, format(lrc/vtt/srt), lang?, offset_ms, etag?, U(track_id,file_key) |
| tags / circles / vas | 各含 id, name, normalized_name U。保留原始显示名 |
| work_tags / work_circles / work_vas | 分别以 (work_id,tag_id)、(work_id,circle_id)、(work_id,va_id) 为复合 PK |
| metadata_fields | work_id, field, value_json, provider, confidence REAL, locked, fetched_at, PK(work_id,field)。关系集合也按字段记录 |
| covers | id, content_hash U, relative_path U, mime, size_bytes, fetched_at, upstream_etag?。works.cover_id 引用此表 |
| scrape_jobs | id, work_id, policy_json, state, attempts, next_run_at, lease_until?, lease_token?, error_code?, created_at, finished_at? |
| playback_progress | user_id, work_id, track_id, position_ms, completed, version, device_id, updated_at, PK(user_id,track_id) |
| work_resume | user_id, work_id, track_id, version, updated_at, PK(user_id,work_id)。指向该用户最近主动收听的音轨进度 |
| favorites | user_id, work_id, created_at, PK(user_id,work_id) |
| playlists | id, user_id, name, revision, created_at |
| playlist_items | id, playlist_id, track_id, ordinal, U(playlist_id,ordinal)。同一音轨可重复加入 |

**一致性与查询**

- 启用 foreign_keys、WAL 和 busy_timeout，数据库放本机持久盘。启动前按 user_version 顺序迁移，迁移前使用 SQLite 在线备份，失败时不接受写请求。备份同时保留密钥的独立安全副本。缓存可重建。
- playback_progress 的 (work_id,track_id) 引用 tracks(work_id,id)，work_resume 通过 (user_id,track_id) 及 (work_id,track_id) 校验归属。位置非负，已知时长时不得超出时长。置信度限定在 0 到 1。用户删除级联清理其会话和个人数据，歌单删除级联清理条目。源停用或文件消失仅标记不可用，保留引用。
- 索引覆盖 works(state,release_date,id)、works(external_code)、tracks(work_id,disc_no,sort_no)、各关联表反向键、work_resume(user_id,updated_at)、scrape_jobs(state,next_run_at)。每个源最多一个活动扫描，每个作品最多一个排队或执行中的刮削任务，用部分唯一索引保证。
- 同一编号可有多个音质版本或来源，编号不作唯一键。默认以含编号的最近祖先目录聚合作品，无编号时以音频所在目录聚合，可为源指定作品目录深度。键为源根下规范相对路径，保留大小写语义。音轨按碟号和自然序排列。
- 扫描分页遍历，按批 upsert 并记录代次和游标。优先按原键复用 ID，移动时仅在源内稳定对象 ID 或可靠内容指纹唯一匹配后迁移引用。无法确认时保留旧记录。仅完整成功遍历后将未见项标为 missing，超时、目录拒绝访问、中断或取消均不得据此清库。恢复时游标失效则重扫，旧代次不得覆盖新结果。

## 3. 存储与媒体交付

### 3.1 StorageProvider 契约

StorageProviderRegistry 按 kind 注册工厂、配置校验模型和能力声明。启动时拒绝重复 kind，按源实例化并注入密钥访问器、受控网络客户端、时钟和取消信号。插件来自管理员部署的可信模块，禁止通过 API 上传执行代码。

| 操作 | 输入与返回语义 |
|---|---|
| probe | 验证根目录、鉴权和读取权限，报告稳定 ID、Range、直链、必需请求头等能力 |
| list | 目录键、游标、页大小 → 条目和下一游标。条目含键、类型、名称、可用的大小及版本 |
| stat | 文件键 → 大小、MIME、修改时间、ETag、对象 ID 等可用信息 |
| openRead | 文件键、可选闭区间、版本条件、AbortSignal → 状态、响应头与可取消字节流 |
| resolveLink | 可选。返回临时 URL、过期时间、必需请求头、是否允许暴露给客户端，仅供网关决策 |
| dispose | 关闭连接、清除内存令牌和临时链接 |

统一错误包括 UNAUTHORIZED、FORBIDDEN、NOT_FOUND、RATE_LIMITED、RANGE_UNSUPPORTED、UPSTREAM_TIMEOUT。保留可重试标记与 Retry-After。外部请求只传资源 ID，文件键由授权后的索引查询获得。

### 3.2 首期适配器与扩展示例

| 实现 | 浏览与详情 | 读取与认证 |
|---|---|---|
| LocalStorageProvider | 受限根目录下使用 opendir、stat，校验真实路径及文件类型 | 打开只读文件句柄，按起止偏移流式读取，关闭时释放句柄，始终代理 |
| OpenListStorageProvider | 兼容 OpenList / AList v3。POST /api/fs/list 传 path、page、per_page、可选目录密码，按 total 翻页。POST /api/fs/get 获取详情、raw_url 和可用签名 | 支持配置令牌或 POST /api/auth/login 取得 token，按实例协议写入 Authorization。检查 HTTP 状态和响应体 code。直链过期重新获取，需代理时使用受控 raw_url 或实例签名下载路径 /d/，不向第三方转发实例令牌 |
| WebDAVStorageProvider | PROPFIND Depth 1 枚举并排除自身，Depth 0 查询详情。解析 207 各 propstat 的 resourcetype、getcontentlength、getetag、getlastmodified，处理命名空间及相对 href | HTTPS Basic、应用密码或 Bearer。GET 透传单段 Range，按实际响应验证能力。禁用 XML 外部实体和 DTD，凭证仅发给指定源 |

**CloudDriveAdapter 扩展契约**沿用 StorageProvider，增加 beginAuth、completeAuth、refresh、revoke 和 tokenExpiresAt。以 OneDrive 为接口示例，后续 115、阿里云盘、夸克可按各自授权方式实现，首期不承诺这些服务已接通。

1. 注册 onedrive 工厂，配置 tenant、clientId、driveId 和 rootItemId。管理员授权使用 OAuth 授权码 + PKCE，校验 state、回调地址、会话和有效期。申请只读及必要的离线权限。
2. 使用 Microsoft Graph 的 /drives/{driveId}/items/{itemId}/children 和 item 详情，验证分页 nextLink 并维护根目录内 ID 映射。读取 /content 时手动处理跳转，下载域不携带 Graph Bearer。
3. 在过期前 60 秒按源合并并发刷新，事务替换轮换后的 refresh token。401 最多刷新重试一次，invalid_grant 标记需重新授权。撤销时清理令牌、缓存和待用链接。静态 Token 型插件可声明不支持刷新。

### 3.3 代理与 302 决策

默认 proxy。网关先校验用户、作品可用性和轨道归属，再 stat。代理为本地文件、私有 WebDAV、需 Cookie/Referer/特定 User-Agent 的上游及 Web Audio 提供统一同源入口。上游请求头由适配器白名单构造，客户端 Cookie、Authorization 和上游 Set-Cookie 均不可跨域透传。

auto 仅在管理员允许、客户端声明支持、链接为可信 HTTPS 短时只读地址、客户端可直达、无需私密头、支持目标 Range 且满足 CORS 与音频处理需求时采用 302。redirect 也必须通过相同安全检查，否则回退代理。浏览器和 Tauri 默认请求代理，原生客户端可显式选择 auto。302 返回 Cache-Control no-store、Referrer-Policy no-referrer。链接持有者在过期前可能复用，注销无法撤回已发出的链接。

直链失效后客户端用原轨道 ID 请求代理并恢复位置。代理仅在发送响应头前重取一次失效链接，已输出字节后断流由客户端依据版本和位置重新请求。使用背压、连接及空闲超时，客户端断开立即取消上游。Range 细则见第 7 节。

## 4. ScraperPipeline 与封面

扫描发现新作品或输入版本变化后入队。管线按识别、候选匹配、字段合并、封面本地化、提交或降级执行。插件声明支持的编号、可提供字段和速率限制，返回标准候选、来源、匹配依据及置信度。

1. **识别**。对目录和文件名做 Unicode NFKC、大小写归一，以非字母数字边界识别 RJ/VJ/BJ 后接 6 至 10 位数字，保留前导零。清除扩展名、重复编号、已知音质或轨号标记，保留原文与语义括号。编号冲突时转人工确认。
2. **本地解析**。读取同目录 .nfo、ID3、Vorbis Comment、MP4 标签和内嵌图。寻找 cover、folder、front 的 JPEG/PNG/WebP 图片。按音轨同名主干及可选语言后缀匹配 .lrc/.vtt/.srt，保留多语言、多格式，歧义时不自动绑定。远端解析限制读取量，无法局部读取时跳过昂贵字段。
3. **远端匹配**。按源启用在线查询，仅发送编号，标题搜索需另行开启。DLsite 优先解析公开结构化数据，再按页面字段提取封面、标题、社团、CV、标签、发售日、分级和简介。按编号及接口覆盖情况用 ASMR.one 或获授权的 HVDB 补缺。无可用接口、限流或访问受限时记录原因并降级。
4. **合并**。默认优先级为人工锁定、明确的本地 NFO、编号精确匹配的 DLsite、同编号备选源、内嵌标签、文件名。封面优先本地命名图片，再用内嵌图及远端图。空值不覆盖，实体按规范名去重，保留来源。初始评分为精确编号 1.0，标题和社团同时吻合 0.8，仅标题最高 0.6。远端自动写入要求至少 0.9 且无冲突，其他候选待确认。分数表示规则可信度。作品显示采用的主匹配分数，字段可单独追溯。
5. **封面缓存**。后端使用受控请求和来源允许的 Referer 下载，校验魔数、类型、体积和像素上限，拒绝 SVG。按 SHA-256 内容散列分目录，临时文件写完后原子改名，再事务更新引用。响应提供 ETag，支持 If-None-Match。失败保留旧图或显示占位图，后台清理超过宽限期的无引用文件。
6. **提交与降级**。提交前复核作品 revision 和任务租约，字段、关联表与作品摘要同事务更新。在线源全部失败仍可按本地标题播放。手动重刮可选来源和字段，默认保留锁定值。

任务状态为 queued → running → succeeded / needs_review / retry_wait / failed / cancelled。默认全局并发 2，每个远端域每秒最多 1 次，遵守更严格的来源限制。429、超时和 5xx 按 Retry-After 或带抖动的指数退避最多重试 3 次。租约过期可重新领取，旧执行者失去写入权。扫描、封面下载与播放使用独立并发预算，播放优先。

## 5. REST API 契约

统一前缀 /api/v1，GET /openapi.json 提供 OpenAPI 3.1 描述。除登录外均需有效会话。管理接口仅 admin 可用，个人资源从会话确定 user_id。JSON 成功响应为对象，列表返回 items、nextCursor，limit 默认 30、上限 100。游标绑定筛选和排序，以 id 作为最终排序键。时间位置统一为毫秒，ID 为字符串。媒体、图片和 302 直接按 HTTP 返回。

| 范围 | 方法与相对路径 | 请求和结果 |
|---|---|---|
| 会话 | POST /auth/login，GET /auth/me，POST /auth/logout | login、password、deviceId 换会话，返回用户、角色和过期时间。退出撤销当前会话 |
| 源管理 | GET /sources，POST /sources，GET /sources/{id}，PATCH /sources/{id}，DELETE /sources/{id} | 管理员提交 kind、name、root、config、credentials、delivery。创建返回 201，读取仅返回脱敏配置和连接状态。删除停用源、撤销凭证并保留索引 |
| 连通与浏览 | POST /sources/{id}/probe，GET /sources/{id}/entries?parent=… | 管理员验证能力，按服务端签发的目录键分页浏览，默认从源根开始 |
| 云授权扩展 | POST /sources/{id}/oauth/start，GET /oauth/callback，POST /sources/{id}/oauth/revoke | 管理员取得授权地址，回调以 code、state 和原会话完成绑定，撤销返回 204 |
| 扫描 | POST /sources/{id}/scans，GET /scans/{id}，POST /scans/{id}/cancel | 管理员指定 full 或 incremental，返回 202 和任务 ID。查询状态、已见数、新增数、错误数，重复提交复用活动任务 |
| 刮削 | POST /works/{id}/scrape，GET /scrape-jobs/{id}，POST /scrape-jobs/{id}/cancel | 管理员可传 providers、fields，返回 202 和任务 ID。详情含状态、候选、置信度和可重试原因 |
| 人工修订 | PATCH /works/{id}/metadata | 管理员提交 fields、lockedFields、revision，返回新版本和字段来源 |
| 作品库 | GET /works，GET /works/{id}，GET /tags，GET /circles，GET /vas | 列表支持 q、sourceId、tagId、circleId、vaId、favorite、sort、cursor、limit。同类多值取并集，跨类取交集。详情含简介、分级、关联实体、顺序音轨、字幕 ID、收藏和续播点 |
| 音频与图片 | GET 或 HEAD /tracks/{id}/stream?delivery=proxy，GET 或 HEAD /works/{id}/cover | 音轨支持 Range、If-Range 和可选 auto，封面仅按作品引用读取本地缓存，未缓存返回 404 |
| 字幕 | GET /subtitles/{id}/cues | 返回 lang、offsetMs、cues，每项为 startMs、endMs、text。纯文本按时间排序 |
| 进度 | GET /me/resume，GET /me/progress?workId=…，PUT /me/progress/{trackId} | 返回继续收听列表、作品内各轨进度及作品指针。写入规则见下 |
| 收藏 | GET /me/favorites，PUT 或 DELETE /me/favorites/{workId} | 分页读取，幂等增删返回 204 |
| 歌单 | GET 或 POST /me/playlists，GET、PATCH 或 DELETE /me/playlists/{id} | 按用户隔离。创建传 name，详情含 revision、条目及可用性 |
| 曲目编排 | POST /me/playlists/{id}/items，DELETE /me/playlists/{id}/items/{itemId}，PUT /me/playlists/{id}/order | 添加传 trackId，排序传完整 itemIds 排列。修改已有歌单使用 If-Match 校验 revision，事务内重排，返回新 ETag |

**进度并发约定**。PUT 提交 positionMs、completed、trackVersion、resumeVersion，首次版本为 0。服务端在同一事务内比较两处版本并更新音轨位置和作品指针，返回新版本及服务器时间。客户端每 15 秒、暂停、跳转、切轨和进入后台时尽力同步，按作品串行合并待发送快照。允许主动回退，不能用最大位置覆盖。旧设备写入冲突返回 409 和当前快照，暂停该设备自动上报，提示从云端继续或明确采用本机位置。离线恢复沿用原版本，禁止自动覆盖。自然结束保留完成状态，下一轨开始播放才切换作品指针。

**错误契约**。JSON 错误含 code、message、requestId、retryable 和可选 details。400 参数错误，401 会话失效，403 权限不足，404 不存在或无权查看的个人资源，409 数据版本冲突，412 歌单条件失败，416 范围无效，429 限流，502 上游响应异常，503 源暂不可用，504 上游超时。错误不回显文件路径、凭证或签名地址。

## 6. 客户端与播放器

### 信息架构

- 首页展示继续收听、最近入库和收藏。作品库提供搜索、标签、声优、社团及来源筛选。详情页整合封面、简介、曲目、字幕选择和续播入口。
- 我的页面管理收藏、歌单、历史与设备设置。管理员另有来源、扫描、任务失败重试和低置信度确认页面。
- 桌面侧栏与底部常驻播放器，手机底部导航与可展开的全屏播放页。深色低亮度界面支持大触控区域、键盘操作、清晰焦点、减少动画和字幕字号调节。路由切换不销毁音频实例。
- PWA 提供 manifest、图标和 Service Worker，仅预缓存应用外壳与版本化静态资源。会话、流、私有图片与 API 不进入共享离线缓存。离线可打开界面，首期不提供离线音频下载。

### 播放状态机

全局单一 HTMLAudioElement 承载播放，状态存储区分当前轨道、队列、期望播放状态和实际媒体事件。每次换轨递增加载序号，取消旧请求并忽略迟到事件。

| 当前状态与事件 | 下一状态及动作 |
|---|---|
| idle / 任意状态选择曲目 | loading，保存旧进度，清除旧 A-B 点，取得流和字幕 |
| loading 收到 loadedmetadata | 恢复合法位置，按意图调用 play 或进入 paused。被系统阻止时显示手动播放按钮 |
| 收到 playing / waiting | playing / buffering。缓冲期间保留播放意图，暂停后不得自行恢复 |
| playing 或 paused 执行 seek | seeking，完成后按意图恢复，刷新高亮和进度。超出循环区时解除循环 |
| 用户暂停、系统中断或睡眠到期 | paused，同步位置，释放相应定时器 |
| 自然结束 | ended，标记完成，按队列规则加载下一首或停止 |
| 网络、解码或授权失败 | error，保留位置。短暂断流有限重连，授权失效引导登录，格式不支持提示切换客户端 |

**音频与交互**

- 服务端原样传输 FLAC、WAV、MP3、M4A、OPUS、OGG。按容器与编码探测 canPlayType 并以真实解码结果为准，特别检查 Safari 和各平台 WebView。倍速默认 1×，建议 0.5–2×，支持时保留音高。
- 用户手势后初始化 Web Audio。媒体源 → 低架、峰值、高架 BiquadFilter → StereoPanner → 用户 Gain → 独立淡出 Gain → 输出。声像默认居中，EQ 默认平直，正增益限制上限并预留余量。不支持时保留原生播放。跨域媒体在设置 src 前配置 CORS，避免 Web Audio 输出静音。
- LRC 多时间戳展开，下一条起点作为前一条终点，末句用时长或开放终点。VTT/SRT 保留原区间。按播放时间减字幕偏移查找活动句，滚动高亮，点击按起点加偏移跳转。手动滚动暂时暂停跟随。
- A-B 要求 0 ≤ A < B ≤ 时长。播放中在临近 B 时检查媒体时钟并回跳 A，切轨清空。HTML 媒体寻址和后台调度存在误差，不承诺采样级无缝循环。
- 助眠使用绝对截止时间，最后可配置的若干秒按 AudioContext 时钟渐弱至零，到期暂停并恢复独立淡出增益。取消时撤销自动化。系统休眠或后台冻结后先复核截止时间再恢复，避免重新出声。
- Media Session API 发布作品、封面、轨道和位置，绑定播放、暂停、前后曲及跳转，所有入口共用同一状态机。平台缺失时隐藏对应能力。

### Tauri v2

frontendDist 指向 ../../web/dist，开发模式连接本地 Vite。桌面端首次配置服务器 HTTPS 地址，不内置独立媒体库。通过受限 IPC 和系统凭证库保存会话，原生层仅向已绑定服务器附加令牌。为 WebView 提供只绑定回环地址的临时媒体桥，使用随机、短时、绑定轨道的票据，校验 Host、允许的应用 Origin 及票据，透传 HEAD、Range 和取消。禁止任意 URL 转发。按实际平台验证 CSP、混合内容和 Web Audio，若平台禁止回环媒体则改用经验证支持 Range 的应用协议。最小化 Tauri capabilities，按需启用托盘、媒体键和窗口控制，不授予全盘读取或任意 shell 权限。

## 7. 安全性与稳定性

### 信任边界

- **身份**。首个管理员由部署者本机初始化。密码使用带随机盐的 Node scrypt，登录限速。Web 会话采用 Secure、HttpOnly、SameSite=Lax Cookie，写请求验证 Origin 与 CSRF 令牌。原生端使用可撤销的不透明 Bearer，会话只存摘要，设置有效期。跨域只允许明确来源，禁止凭证配合通配符。媒体请求与普通 API 同样授权。
- **路径穿越**。管理员只能在部署者允许的根目录内建源。拒绝绝对子路径、盘符、UNC、NUL、备用数据流、点段和编码分隔符。按协议逐段解码一次并重新编码，拒绝歧义输入。以真实路径和目录边界校验包含关系，默认拒绝符号链接与 Windows junction。打开后核对文件身份，根目录只读且不允许不可信进程改写。WebDAV href 必须属于同一授权根。缓存文件名仅由散列生成。
- **SSRF**。源、刮削、封面、OAuth 和临时下载共用受控出口。默认仅 HTTPS，限制域名、协议和端口，拒绝 URL 内凭证。解析全部 A/AAAA，检查 IPv4 映射 IPv6、回环、私网、链路本地、云元数据及保留地址。连接固定到已验证地址并保留 TLS 主机名校验，逐跳重新验证，最多 3 跳，跨域剥离凭证。自托管局域网 OpenList/WebDAV 须由部署者单独放行精确主机、端口和地址范围，例外不扩散到第三方链接。禁止任意 URL 代理。
- **密钥**。源密码、目录密码、OAuth 和刷新令牌使用 AES-256-GCM，每次写入独立随机 96 位 nonce，以源 ID 和密钥版本作附加认证数据。主密钥由环境密钥或独立只读 secret 文件提供，不进数据库、镜像或仓库。按版本渐进轮换，缺少密钥时禁用受影响源。日志过滤认证头、查询签名、Cookie、正文及敏感路径。
- **不可信媒体**。限制目录深度、条目数、解析字节数、XML 及图片开销。字幕和简介以纯文本呈现。为 API、刮削和流连接分别设置用户配额，记录脱敏请求 ID、首字节耗时、断流率、任务积压和缓存占用。

### HTTP Range 合规性

以下策略适用于代理路径。设当前表示长度为 N，区间端点均包含在内。固定 identity 编码，禁止透明压缩导致偏移变化。仅在源可靠支持随机读取且已知长度时声明 Accept-Ranges 为 bytes。

| 请求或上游行为 | 网关行为 |
|---|---|
| 普通 GET / HEAD | 200，给出正确 Content-Type、已知的 Content-Length 和可用验证器。HEAD 忽略 Range 且无正文 |
| 单段 bytes=a-b、bytes=a-、bytes=-k | 解析安全整数，末端截到 N−1，后缀最多取 N 字节。可满足时 206，Content-Range 为 bytes a-b/N，Content-Length 为 b−a+1 |
| 合法但不可满足，如 a ≥ N、零长度后缀或空文件上的范围 | 416，Content-Range 为 bytes */N |
| 语法错误、未知单位、多段请求 | 首期忽略 Range，返回完整 200，不拼装 multipart，不伪造 206。超长头在入口拒绝 |
| If-Range | 强 ETag 或可用的强日期验证器匹配才处理范围，否则回完整 200。弱 ETag 不作强匹配 |
| 上游忽略 Range 或长度未知且无法验证 | 不宣称可随机读取，返回完整 200 并标记拖动受限。收到上游 206 须核对 Content-Range、长度和版本，不一致则在出头前返回 502 |
| 上游途中断开 | 终止下游响应，禁止把残缺内容当成成功文件。重连时重新校验表示版本 |

## 8. Phase 2 验收依据

下列为计划验证项，当前阶段未运行实现测试。

| 场景 | 可观察结果 |
|---|---|
| Windows、Linux、Docker 启动与恢复 | Node 24 可安装、迁移、重启，备份恢复后个人数据和凭证可用 |
| 三类源与扩展契约 | 相同样本目录得到一致的作品、轨道和字幕。覆盖分页、207、令牌过期、临时链接失效和模拟 OAuth 并发刷新 |
| 重扫与故障 | 重扫不重复建档，唯一可识别的移动保留进度，部分扫描失败不误删，任务中断后可恢复 |
| 刮削与缓存 | 编号冲突待审、人工字段不被覆盖，远端限流按策略退避，外链失效后缓存仍可显示 |
| 流媒体 | 六类格式逐字节对比原文件。用 1000 字节样本验证 0-0 返回 1 字节、-100 返回末 100 字节、1000- 返回 416。覆盖 HEAD、If-Range、上游忽略范围及断开取消 |
| 多端同步 | 两设备并发写入仅一个同版本请求成功，另一端收到 409。不同用户无法读取彼此的歌单、收藏及进度 |
| Web、PWA、桌面 | 实测锁屏控制、换轨、字幕跳转、A-B、倍速、左右声像、EQ、渐弱和断点恢复，记录各 WebView 的格式与后台限制 |
| 安全回归 | 越界路径、跨根 href、未授权内网跳转和过期票据均被拒绝，日志和 API 无凭证明文 |

审批后建议按 shared 契约与迁移、Local 扫描到 Web 播放闭环、远端存储、刮削与同步、PWA 和 Tauri 的顺序交付。首期需尽早在目标设备验证 WebView 媒体桥、后台计时和编解码能力，并用实际 OpenList/WebDAV 实例确认签名与 Range 差异。
