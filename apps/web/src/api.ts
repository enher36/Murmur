import { preview } from "./preview/options";
import { formatError, recordError } from "./errors";
import { clearDesktop, desktopMedia } from "./desktop";
import { startup, tokenKey } from "./servers";
import type { MediaTicket, ApiError, PlaybackProgress, WorkResume } from "@murmur/shared";

export type HistoryData = { items: PlaybackProgress[]; resume: WorkResume | null };
export type Page<T> = { items: T[]; nextCursor: string | null };
export const base = startup.url;
export const bearer = !preview && startup.mode === "bearer";
export const session = { csrfToken: "", token: "" };
export class Failure extends Error {
  constructor(
    public status: number,
    public data: ApiError,
    public path?: string,
    public url?: string,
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
async function request(path: string, options: RequestInit) {
  try {
    const res = await fetch(url(path), options);
    if (!preview && res.status === 401 && bearer) {
      if (typeof localStorage !== "undefined") localStorage.removeItem?.(tokenKey(startup));
      session.token = "";
      void clearDesktop().catch(() => {});
      if (!path.startsWith("/auth/")) window.dispatchEvent(new Event("expired"));
    }
    return res;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), { path, url: url(path) });
  }
}
async function failure(res: Response, path: string) {
  const data = await res.json().catch(() => null);
  return new Failure(res.status, {
    ...data, code: data?.code ?? "", message: data?.message || res.statusText,
    requestId: data?.requestId || res.headers?.get("x-request-id") || undefined,
  }, path, url(path));
}
export async function api<T = void>(
  path: string,
  method = "GET",
  body?: unknown,
  revision?: number,
  signal?: AbortSignal,
): Promise<T> {
  const h = headers(method, revision);
  if (body !== undefined) h.set("Content-Type", "application/json");
  const res = await request(path, {
    method,
    signal,
    headers: h,
    credentials: bearer ? "omit" : "same-origin",
    cache: "no-store",
    body: JSON.stringify(body),
    keepalive: path.startsWith("/me/progress/"),
  });
  if (!res.ok) {
    const error = await failure(res, path);
    if (!bearer && res.status === 401 && !path.startsWith("/auth/"))
      window.dispatchEvent(new Event("expired"));
    throw error;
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
  if (preview) return (await import("./preview/mock")).previewMedia(path);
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
      if (!(error instanceof Failure && [404, 405].includes(error.status))) throw error;
    }
  }
  // Compatibility with servers predating media tickets.
  const res = await request(path, {
    headers: headers("GET"),
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (!res.ok) throw await failure(res, path);
  return URL.createObjectURL(await res.blob());
}
export function release(src: string) {
  if (src.startsWith("blob:")) URL.revokeObjectURL(src);
}
export type Tone = "info" | "success" | "error";
export function notify(message: string, tone: Tone = "info") {
  window.dispatchEvent(new CustomEvent("notice", { detail: { message, tone } }));
}
export function report(error: unknown, source = "应用") {
  const entry = recordError(formatError(error, { source }));
  notify(entry.title, "error");
  return entry;
}
export const time = (seconds: number) =>
  Number.isFinite(seconds)
    ? Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0")
    : "--:--";
