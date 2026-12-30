type Runtime = {
  invoke<T>(command: string, args?: Record<string, string>): Promise<T>;
};

function runtime() {
  return typeof window === "undefined"
    ? undefined
    : (window as Window & { __TAURI_INTERNALS__?: Runtime }).__TAURI_INTERNALS__;
}

export const isDesktop = () => !!runtime();

export async function configureDesktop(server: string, token: string, proxy?: Pick<import("./servers").ServerProfile, "proxyMode" | "proxyUrl">) {
  const ipc = runtime();
  if (!ipc) return;
  await ipc.invoke("configure_server", {
    server, token, proxyMode: proxy?.proxyMode ?? "direct",
    ...(proxy?.proxyUrl && { proxyUrl: proxy.proxyUrl }),
  });
}

export async function clearDesktop() {
  await runtime()?.invoke("clear_server_config");
}

export async function desktopMedia(relativePath: string, signal: AbortSignal) {
  const ipc = runtime();
  if (!ipc) return;
  signal.throwIfAborted();
  const src = await ipc.invoke<string>("issue_media_ticket", { relativePath });
  signal.throwIfAborted();
  if (!/^http:\/\/127\.0\.0\.1:\d+\/media\?ticket=[a-f0-9]{32}$/.test(src))
    throw Error("无效的桌面媒体地址");
  return src;
}
