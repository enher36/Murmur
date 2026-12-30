import { preview } from "./preview/options";
import type { AuthStatus, User } from "@murmur/shared";
import { api, base, bearer, session, Failure } from "./api";
import { clearDesktop, configureDesktop, isDesktop } from "./desktop";
import { canRemember, startup, tokenKey } from "./servers";
import { isMobile } from "./mobile";

/** Bearer token kept across restarts when the user ticks "remember me". */
export const TOKEN_KEY = tokenKey(startup);
const storage = () => (preview || typeof localStorage === "undefined" ? undefined : localStorage);

export function savedToken() {
  return storage()?.getItem(TOKEN_KEY) ?? "";
}
export function rememberToken(token: string | undefined, remember: boolean) {
  const s = storage();
  if (!s) return;
  if (token && remember && canRemember()) s.setItem(TOKEN_KEY, token);
  else s.removeItem(TOKEN_KEY);
}
export function forgetToken() {
  storage()?.removeItem(TOKEN_KEY);
}
/** Native shells keep users signed in by default; browsers ask. */
export const rememberByDefault = () => isDesktop() || isMobile();

export function deviceId() {
  const stored = preview ? "preview" : storage()?.getItem("deviceId");
  const id =
    stored ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, "0")).join("");
  if (!preview) storage()?.setItem("deviceId", id);
  return id;
}

export function deviceName(ua = typeof navigator === "undefined" ? "" : navigator.userAgent) {
  if (isDesktop()) return "Murmur 桌面端";
  if (isMobile()) return "Murmur App";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : "浏览器";
  const os = /Windows/.test(ua) ? "Windows" : /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android"
    : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return os ? browser + " · " + os : browser;
}

export type CurrentUser = User & { csrfToken?: string };
/**
 * Startup handshake: restores a remembered bearer token (and the desktop media
 * bridge) before asking the server who we are; stale tokens are dropped on 401.
 */
export async function restoreSession(): Promise<{ status: AuthStatus; user?: CurrentUser }> {
  if (isDesktop()) await clearDesktop();
  const saved = bearer ? savedToken() : "";
  async function drop() {
    forgetToken();
    session.token = "";
    if (isDesktop()) await clearDesktop();
  }
  if (saved) {
    session.token = saved;
    if (isDesktop()) await configureDesktop(base || location.origin, saved, startup);
  }
  const status = await api<AuthStatus>("/auth/status");
  if (status.needsSetup || !(!bearer || saved || status.singleUserMode)) {
    if (saved) await drop();
    return { status };
  }
  try {
    const user = await api<CurrentUser>("/auth/me");
    // A single-user answer means the saved token itself was not accepted.
    if (saved && user.singleUserMode) await drop();
    session.csrfToken = user.csrfToken ?? "";
    return { status, user };
  } catch (e) {
    if (!(e instanceof Failure && e.status === 401)) throw e;
    if (saved) await drop();
    return { status };
  }
}