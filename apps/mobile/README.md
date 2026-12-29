# Murmur 移动端

所有命令从仓库根目录运行。使用 Node.js 24、pnpm 10，先执行 `pnpm install`。原生目录由 Capacitor 6 生成，已加入 Git 忽略列表。需要长期保留的原生修改请写入 `scripts/patch-native.mjs`。两个 add 脚本会自动应用补丁，已有工程可在 apps/mobile 内运行 `node scripts/patch-native.mjs` 重复应用。

## 连接服务器

先在服务端本机初始化管理员。将下列来源合并到服务端环境配置并重启。局域网访问还需配置监听地址和防火墙。

```dotenv
MURMUR_CORS_ORIGINS=https://localhost,capacitor://localhost
```

首次打开时填写 Murmur 服务器地址，例如 `https://music.example.com`，不带 `/api/v1`。保存后登录，Bearer 令牌仅驻留内存。手机上的 localhost 指手机本身。

建议始终使用 HTTPS。Android 已允许明文和混合内容，可信局域网可用 `http://192.168.1.2:3000`，明文会暴露密码、令牌及票据。iOS 保留系统 ATS 限制，优先使用受信任证书。请升级服务端以启用票据流播放，旧版回退会把整文件读入内存。

## Android Studio

安装 JDK 17、Android Studio、SDK Platform 34 和 Build Tools，配置 JAVA_HOME、ANDROID_HOME 并接受 SDK 许可。

```sh
pnpm --filter @murmur/mobile build:android
pnpm --filter @murmur/mobile open:android
```

首个命令构建 Web，按需创建工程，修补权限，同步并执行 Gradle。产物在 `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`。也可在 Android Studio 选择设备运行，或通过 Generate Signed Bundle / APK 使用自己的密钥签名。

## iOS 与 Xcode

在 macOS 安装 Xcode、命令行工具和 CocoaPods，首次执行以下命令。已有 ios 目录时跳过 add。

```sh
pnpm --filter @murmur/web build
pnpm --filter @murmur/mobile add:ios
pnpm --filter @murmur/mobile exec cap sync ios
pnpm --filter @murmur/mobile open:ios
```

在 App target 的 Signing & Capabilities 选择 Team，按需修改 Bundle Identifier。选择真机运行，或通过 Product → Archive → Distribute App 导出签名包。更新 Web 后执行 `pnpm --filter @murmur/mobile sync`，再从 IDE 运行。iOS 补丁声明后台音频模式，Android 补齐权限。锁屏、长时间后台播放和过期后拖动进度需在真机验证，Android 权限本身不会启动前台服务。

## GitHub Actions

在 Actions → Build apps → Run workflow 选择分支并运行，也可推送 v 开头的标签。完成后打开该次运行的 Artifacts。Android 默认生成 Debug APK。iOS 提供未签名的 App.app 压缩包和 Payload 格式 IPA，真机安装前需要有效的签名及描述文件。桌面安装包也在同一页下载。

需要 Release APK 时，在 Settings → Secrets and variables → Actions 下配置四个 Repository secrets。

| 名称 | 内容 |
| --- | --- |
| ANDROID_KEYSTORE_BASE64 | 签名 keystore 文件的单行 Base64 |
| ANDROID_KEYSTORE_PASSWORD | 密钥库密码 |
| ANDROID_KEY_ALIAS | 签名别名 |
| ANDROID_KEY_PASSWORD | 私钥密码 |

只在可信分支和标签上使用签名密钥。不要把密钥文件或密码提交到仓库。
