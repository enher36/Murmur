export interface ErrorEntry {
  id: number;
  time: number;
  title: string;
  detail: string;
  code?: string;
  status?: number;
  requestId?: string;
  path?: string;
  source?: string;
}

const hints: Record<string, string> = {
  UNAUTHORIZED: "账号或密码错误，或登录已过期。请核对后重新登录。",
  FORBIDDEN: "没有访问权限。请检查账号权限及服务端 MURMUR_CORS_ORIGINS 是否放行当前来源。",
  NOT_FOUND: "资源不存在，请刷新列表后重试。",
  RATE_LIMITED: "请求过于频繁，请稍后再试。",
  UPSTREAM_ERROR: "上游网盘或接口响应异常，请检查上游服务和代理。",
  UPSTREAM_TIMEOUT: "上游连接超时，请检查网络或稍后重试。",
  SSRF_BLOCKED: "目标地址被服务端安全策略拦截。局域网或代理环境请检查 MURMUR_ALLOW_PRIVATE_HOSTS 或 MURMUR_ALLOW_FAKE_IP。",
  FILE_TOO_LARGE: "音频超过当前转写接口大小限制，请缩短音频或更换接口。",
  ASR_NOT_CONFIGURED: "尚未配置语音识别，请联系管理员配置转写接口。",
  ASR_AUTH_FAILED: "语音识别认证失败，请检查接口地址和密钥。",
  ASR_NO_SPEECH: "未识别到语音，请检查音频内容。",
  ASR_INVALID_RESPONSE: "识别接口返回的字幕格式无效，请检查提供商设置。",
  ASR_UPSTREAM_ERROR: "识别服务响应异常，请检查提供商状态。",
  TRANSLATION_INVALID_RESPONSE: "翻译接口返回格式异常，请检查模型配置。",
  TRANSLATION_UPSTREAM_ERROR: "翻译服务响应异常，请检查提供商状态。",
  TRANSLATION_NOT_CONFIGURED: "尚未配置翻译服务，请联系管理员配置翻译接口。",
  TRANSLATION_AUTH_FAILED: "翻译认证失败，请检查接口地址和密钥。",
  SOURCE_DISABLED: "存储源已停用，请联系管理员启用。",
  PROXY_CONNECT_FAILED:"无法连接代理，请检查地址和端口。",
  PROXY_AUTH_FAILED:"代理认证失败，请检查用户名和密码。",
  PROXY_NOT_FOUND:"代理已删除，请重新选择。",
  PROXY_UNAVAILABLE:"请启用指定代理或配置可用的默认代理。",
  INVALID_PROXY:"代理地址无效，请填写主机名或 IP。",
  KEY_UNAVAILABLE: "密钥不可用，请检查服务端密钥配置。",
  VERSION_CONFLICT: "其他设备已更新播放进度，请确认要保留的进度。",
  REVISION_CONFLICT: "内容已在其他设备更改，请刷新后重试。",
  ALREADY_CONFIGURED: "管理员已创建，请刷新后登录。",
  LOGIN_EXISTS: "该用户名已被占用，请更换后重试。",
  LAST_ADMIN: "系统至少需要保留一位启用的管理员，无法执行此操作。",
  CANNOT_MODIFY_SELF: "不能禁用或删除当前正在使用的管理员账号。",
  SETUP_REQUIRED: "请先完成首位管理员初始化。",
  ENV_SINGLE_USER: "单用户免登录模式由环境变量 MURMUR_SINGLE_USER 启用，无法在界面中关闭。",
  INVALID_PASSWORD: "当前密码不正确，请核对后重试。",
  INVALID_INVITE: "邀请码无效、已过期或已达到使用上限。",
  REGISTRATION_CLOSED: "服务器当前未开放注册，请联系管理员创建账号或提供邀请码。",
  REAUTH_REQUIRED: "请重新验证身份后再试。",
  RANGE_UNSUPPORTED: "上游不支持分段读取，请检查存储源。",
  INVALID_INPUT: "提交内容有误，请检查输入。",
  BODY_LIMIT: "请求内容过大，请减小后重试。",
  INTERNAL_ERROR: "服务器内部错误，请凭请求编号检查服务端日志。",
};
const codes: Record<number,string> = {
  401:"UNAUTHORIZED", 403:"FORBIDDEN", 404:"NOT_FOUND", 412:"REVISION_CONFLICT",
  429:"RATE_LIMITED", 500:"INTERNAL_ERROR", 502:"UPSTREAM_ERROR", 503:"UPSTREAM_ERROR", 504:"UPSTREAM_TIMEOUT",
};

type Context = { path?: string; url?: string; source?: string; title?: string };
let sequence = 0;
// Media URLs can contain short-lived credentials. Keep only the endpoint.
function clean(text: string) {
  return text.replace(/(https?:\/\/)[^/\s@]+@/gi, "$1").replace(/[?#][^\s]+/g, "")
    .replace(/Bearer\s+\S+/gi, "Bearer [已隐藏]");
}

export function formatError(err: unknown, context: Context = {}): ErrorEntry {
  const e = (err ?? {}) as Context & {
    status?: number; message?: string; code?: string; requestId?: string;
    data?: { code?: string; message?: string; requestId?: string };
  };
  const data = e.data ?? e;
  const status = e.status;
  const code = typeof data.code === "string" ? data.code : undefined;
  const requestId = data.requestId;
  const path = clean(context.path || e.path || "") || undefined;
  let target = clean(context.url || e.url || path || "");
  if (target && typeof location !== "undefined") {
    try { target = new URL(target, location.href).href; } catch { /* retain invalid address */ }
  }
  const message = clean(String(data.message ?? (typeof err === "object" ? "" : err ?? "未知错误")));
  const network = /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(message)
    || (err instanceof TypeError && !!target && !status);
  let title = context.title || (code && Object.hasOwn(hints, code) && hints[code]) || hints[codes[status ?? 0]];
  if (code?.startsWith("MEDIA_") && message) title = message;
  if (!title && network)
    title = "无法连接到服务器" + (target ? "（" + target + "）" : "") +
      "，请检查服务是否启动、局域网防火墙是否放行 3000 端口及跨域配置。";
  if (!title && code?.startsWith("ASR_")) title = "语音识别失败，请检查转写服务及音频格式。";
  if (!title && code?.startsWith("TRANSLATION_")) title = "翻译失败，请检查翻译服务与模型配置。";
  if (!title && code?.startsWith("BAD_")) title = "请求参数有误，请检查输入后重试。";
  const detail = [status && "HTTP " + status, code, requestId && "req: " + requestId, target, message]
    .filter(Boolean).join(" · ");
  return { id: ++sequence, time: Date.now(), code, status, requestId, path, source: context.source,
    title: title || (/[\u3400-\u9fff]/.test(message) ? message : "操作失败，请查看技术详情后重试。"), detail };
}

let entries: ErrorEntry[] = [];
const listeners = new Set<() => void>();
export const getErrors = () => entries;
export function subscribeErrors(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function publish(next: ErrorEntry[]) {
  entries = next;
  listeners.forEach(listener => listener());
}
export function recordError(entry: ErrorEntry) {
  publish([entry, ...entries.slice(0, 29)]);
  return entry;
}
export function clearErrors() { publish([]); }
export function exportErrorsText() {
  return entries.map(e => [new Date(e.time).toISOString(), e.source, e.title, e.detail]
    .filter(Boolean).join(" · ")).join("\n");
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("error", e => recordError(formatError(e.error ?? e.message, { source: "运行时", path: e.filename })));
  window.addEventListener("unhandledrejection", e => recordError(formatError(e.reason, { source: "未处理的异步异常" })));
}
