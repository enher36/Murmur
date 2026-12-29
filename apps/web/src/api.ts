import { desktopMedia, isDesktop } from "./desktop";
import { isMobile } from "./mobile";
import type { MediaTicket, ApiError, PlaybackProgress, WorkResume } from "@murmur/shared";

export type HistoryData = { items: PlaybackProgress[]; resume: WorkResume | null };
export type Page<T> = { items: T[]; nextCursor: string | null };
export const base = typeof window === "undefined" ? "" : localStorage.getItem("server") || "";
export const bearer = isDesktop() || isMobile() || (typeof window !== "undefined" && localStorage.getItem("mode") === "bearer");
export const session = { csrfToken: "", token: "" };
export class Failure extends Error {
  constructor(
    public status: number,
    public data: ApiError,
  ) {
    super(status === 412 ? "歌单已在其他设备更改，请刷新后重试" : data.code + " · " + data.message);
  }
  get conflict() {
    if (this.status === 409 && this.data.code === "VERSION_CONFLICT")
      return this.data.details as
        { progress: PlaybackProgress | null; resume: WorkResume | null } | undefined;
  }
}
export function headers(method: string, revision?: number) {
  const h = new Headers();
  if (session.token) h.set("Authorization", "Bearer " + session.token);
  else if (method !== "GET" && session.csrfToken) h.set("X-CSRF-Token", session.csrfToken);
  if (revision !== undefined) h.set("If-Match", '"' + revision + '"');
  return h;
}
export const url = (path: string) => base + "/api/v1" + path;
export async function api<T = void>(
  path: string,
  method = "GET",
  body?: unknown,
  revision?: number,
  signal?: AbortSignal,
): Promise<T> {
  const h = headers(method, revision);
  if (body !== undefined) h.set("Content-Type", "application/json");
  const res = await fetch(url(path), {
    method,
    signal,
    headers: h,
    credentials: bearer ? "omit" : "same-origin",
    cache: "no-store",
    body: JSON.stringify(body),
    keepalive: path.startsWith("/me/progress/"),
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({ code: res.status, message: res.statusText }));
    if (res.status === 401 && !path.startsWith("/auth/"))
      window.dispatchEvent(new Event("expired"));
    throw new Failure(res.status, error);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}
export async function all<T>(path: string) {
  const list: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await api(
      path + (path.includes("?") ? "&" : "?") + "limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    list.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return list;
}
export async function media(path: string, signal: AbortSignal) {
  if (!session.token) return new URL(url(path), location.href).href;
  // Never fall back to buffering a desktop track after an IPC error.
  const ticket = await desktopMedia("/api/v1" + path, signal);
  if (ticket) return ticket;
  signal.throwIfAborted();
  if (bearer) {
    try {
      const grant = await api<MediaTicket>("/media/ticket", "POST", {
        path: "/api/v1" + path,
      }, undefined, signal);
      signal.throwIfAborted();
      if (grant?.ticket) {
        const src = new URL(url(path), location.href);
        src.searchParams.set("ticket", grant.ticket);
        return src.href;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Failure && [401, 403].includes(error.status)) throw error;
    }
  }
  // Compatibility with servers predating media tickets.
  const res = await fetch(url(path), {
    headers: headers("GET"),
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (!res.ok) throw Error("媒体不可用 " + res.status);
  return URL.createObjectURL(await res.blob());
}
export function release(src: string) {
  if (src.startsWith("blob:")) URL.revokeObjectURL(src);
}
export function notify(message: string) {
  window.dispatchEvent(new CustomEvent("notice", { detail: message }));
}
export function report(error: unknown) {
  notify(error instanceof Error ? error.message : String(error));
}
export const time = (seconds: number) =>
  Number.isFinite(seconds)
    ? Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0")
    : "--:--";
