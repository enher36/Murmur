# React Native 与 Flutter 接入

## 从运行中的服务生成客户端

服务根地址示例为 https://music.example.org 。下载与部署版本一致的 OpenAPI 3.1 描述，使用支持 3.1 的 OpenAPI Generator CLI，固定已验证的生成器版本并在升级时检查差异。

```sh
curl -fsS https://music.example.org/api/v1/openapi.json -o murmur.json
openapi-generator-cli validate -i murmur.json
openapi-generator-cli generate -i murmur.json -g typescript-fetch -o generated/murmur-ts
openapi-generator-cli generate -i murmur.json -g dart-dio -o generated/murmur-dart
```

Dart 在生成目录执行 `dart pub get`，若模板使用 build_runner，再执行 `dart run build_runner build`。将 SDK 的 basePath 配置为绝对地址 https://music.example.org/api/v1，检查相对 servers URL 只拼接一次。下文路径均相对该前缀。真机上的 localhost 指手机自身。原生 HTTP 不依赖浏览器 CORS，WebView 则需显式允许应用来源。

## 会话与播放

1. 请求 GET /auth/status。若 needsSetup 为真，先由管理员在服务端本机初始化。
2. POST /auth/login，使用 application/json 和每次安装生成并保存的随机 deviceId。

```json
{"login":"alice","password":"<用户输入>","deviceId":"phone-82bc87","mode":"bearer"}
```

3. 保存返回的 token 和 expiresAt（Unix 毫秒），使用 Keychain 或 Android Keystore 支持的安全存储。只给绑定的 Murmur 服务发送 `Authorization: Bearer <token>`。启动时 GET /auth/me 校验，401 停止重试并重新登录。退出时 POST /auth/logout，再清除本地会话和播放队列。日志仅保留状态码和 X-Request-Id。
4. GET /works 获取作品，按 nextCursor 继续分页。GET /works/{id} 读取详情。封面使用 /works/{id}/cover。将音轨 URL 和鉴权头交给原生播放器，避免 SDK 把整段音频读入 JS 或 Dart 内存。

**优先使用代理**。GET /tracks/{trackId}/stream?delivery=proxy 由 Murmur 转发，适用于需要凭据的源、后台播放和断点续传。确认播放器对每次 seek、重连和后台请求都附加鉴权头。

**按需使用直链**。delivery=auto 在源允许、直链主机可信、有效期及探测符合要求时可能返回 302，否则继续代理。禁止向第三方转发 Murmur Authorization、Cookie 或其他私密头。若播放库无法控制跨主机重定向，固定使用 proxy。直链失效时回到原始接口重新取址，不保存签名 URL 到历史或日志。

## Range 与断流

对代理 URL 发 HEAD 查看长度、Accept-Ranges 与 ETag。已有前 1048576 字节且保存了强 ETag 时，使用以下请求头。

```http
Range: bytes=1048576-
If-Range: "原始强ETag"
```

- 206 时检查 Content-Range 起点、总长和实体标识再追加。只发送单段 Range。
- 200 表示完整实体，丢弃旧片段并从头读取。没有强 ETag 时避免拼接无法验证的旧内容。
- 416 时检查 Content-Range 的总长度，核对是否已完整，否则重新获取元信息。断网和 5xx 使用有上限的指数退避，切歌取消旧请求。

字节偏移用于传输恢复，播放位置用毫秒。可变码率文件由解码器执行时间定位。

## 后台与锁屏

React Native 可使用 react-native-track-player，在 playback service 注册远程播放、暂停、切歌和定位。Flutter 可用 just_audio 配合 audio_service 与 audio_session。iOS 启用 Audio 后台模式和 playback 音频会话，Android 声明媒体播放前台服务及目标 SDK 要求的权限。同步标题、封面、时长、速率和播放位置，处理耳机断开、音频焦点及来电中断。锁屏、切后台、暂停和切歌前保存进度，并限制周期性写入频率。

## 多设备冲突

GET /me/progress?workId={id} 返回 items 和 resume。按用户与作品串行提交 PUT /me/progress/{trackId}，首次无版本时使用 0。

```json
{"positionMs":12340,"completed":false,"trackVersion":0,"resumeVersion":0}
```

成功后同时更新 progress.version 和 resume.version。409 VERSION_CONFLICT 时暂停旧队列，读取 details.progress 和 details.resume 或重新拉取。让用户选择跟随云端或用最新版本提交本机位置，避免旧请求覆盖其他设备的切歌或重听。

修改歌单前 GET /me/playlists/{id}，在写请求携带用双引号包裹的 revision，如 `If-Match: "3"`。412 时重新拉取并按条目 ID 合并编辑，重排或删除发生歧义时提示用户确认。不要无限重放写请求。
