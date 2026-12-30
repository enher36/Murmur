import { STATUS_CODES, createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { extname } from "node:path";
import ipaddr from "ipaddr.js";
import { ZodError } from "zod";
import * as api from "@murmur/shared";
import { resolveInside } from "../security/path-guard.js";
import { verifyPassword, hashPassword, randomToken, tokenDigest } from "../security/crypto.js";
import { StorageError } from "../storage/types.js";
import type { App } from "../scraping/types.js";
import { AsrQueue } from "../asr/queue.js";
import { Translator } from "../translation/translator.js";
import { asrRoutes } from "./asr.js";
import { translationRoutes } from "./translation.js";
import {proxyRoutes} from "./proxies.js";
import { Admin } from "./admin.js";
import { discover } from "./discover.js";
import { discoverySources, resolveSource } from "../scraping/discovery-source.js";
import { media } from "./media.js";
import { personalRoutes } from "./personal.js";
import { pagination, views, progress, resume } from "./views.js";
import { SINGLE_USER_SESSION, isUserRoute, userRoutes } from "./users.js";

async function json(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    n += chunk.length;
    if (n > 1024 * 1024) throw Error("BODY_LIMIT");
    chunks.push(chunk);
  }
  if (!n) return {};
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!data || Array.isArray(data) || typeof data !== "object") throw Error();
    return data;
  } catch {
    throw Error("BAD_JSON");
  }
}
const errors: Record<string, number> = {
  TRANSLATION_NOT_CONFIGURED: 503,
  ASR_NOT_CONFIGURED: 503,
  ASR_AUTH_FAILED: 502,
  ASR_UPSTREAM_ERROR: 502,
  ASR_INVALID_RESPONSE: 502,
  FILE_TOO_LARGE: 413,
  TRANSLATION_AUTH_FAILED: 502,
  TRANSLATION_UPSTREAM_ERROR: 502,
  TRANSLATION_INVALID_RESPONSE: 502,
  NOT_FOUND: 404,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  ALREADY_CONFIGURED: 409,
  LOGIN_EXISTS: 409,
  LAST_ADMIN: 409,
  CANNOT_MODIFY_SELF: 409,
  SETUP_REQUIRED: 409,
  ENV_SINGLE_USER: 409,
  INVALID_PASSWORD: 400,
  INVALID_INVITE: 400,
  REGISTRATION_CLOSED: 403,
  VERSION_CONFLICT: 409,
  REVISION_CONFLICT: 412,
  UNSATISFIABLE: 416,
  RATE_LIMITED: 429,
  SOURCE_DISABLED: 503,
  PROXY_NOT_FOUND:404, INVALID_PROXY:400, PROXY_AUTH_FAILED:502, PROXY_CONNECT_FAILED:502, PROXY_UNAVAILABLE:503,
  KEY_UNAVAILABLE: 503,
  UPSTREAM_TIMEOUT: 504,
  BODY_LIMIT: 413,
  INVALID_CALLBACK: 400,
  INVALID_ORDER: 400,
  OUTSIDE_ROOT: 400,
  UNKNOWN_PROVIDER: 400,
  USE_SECRET_STORE: 400,
  UNSAFE_SOURCE_URL: 400,
  UNSAFE_PATH: 400,
  UNSAFE_NAME: 400,
  LINK: 400,
  POSITION_OUT_OF_RANGE: 400,
  SSRF_BLOCKED: 400,
};
function respondError(res: ServerResponse, e: unknown, requestId: string) {
  if (res.headersSent || res.destroyed) {
    res.destroy();
    return;
  }
  const msg = e instanceof Error ? e.message : "";
  const code =
    e instanceof StorageError
      ? "UPSTREAM_ERROR"
      : e instanceof ZodError || /^BAD_[A-Z_]+$/.test(msg)
        ? "INVALID_INPUT"
        : Object.hasOwn(errors, msg)
          ? msg
          : (e as NodeJS.ErrnoException)?.code === "ENOENT"
            ? "NOT_FOUND"
            : "INTERNAL_ERROR";
  const status =
    e instanceof StorageError
      ? [404, 429, 504].includes(e.status)
        ? e.status
        : 502
      : code === "INVALID_INPUT"
        ? 400
        : (errors[code] ?? 500);
  const details =
    code === "VERSION_CONFLICT" && e && typeof e === "object" && "progress" in e
      ? {
          progress: progress(e.progress as Parameters<typeof progress>[0]),
          resume: resume((e as { resume?: Parameters<typeof resume>[0] }).resume),
        }
      : undefined;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      code,
      message: STATUS_CODES[status] ?? "Request failed",
      requestId,
      retryable: (status >= 500 && code !== "TRANSLATION_AUTH_FAILED") || status === 429,
      details,
    }),
  );
}
const types: Record<string, string> = {
  ".webmanifest": "application/manifest+json",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".wasm": "application/wasm",
};
async function serveWeb(root: string, path: string, res: ServerResponse, head: boolean) {
  let file: string;
  try {
    file = await resolveInside(root, decodeURIComponent(path.slice(1)) || "index.html");
    if (!(await stat(file)).isFile()) throw Error();
  } catch {
    file = await resolveInside(root, "index.html");
  }
  const s = await stat(file);
  res.writeHead(200, {
    "Content-Type": types[extname(file)] ?? "application/octet-stream",
    "Content-Length": s.size,
  });
  if (head) res.end();
  else await pipeline(createReadStream(file), res);
}
function normalizeIp(value: string) {
  const trimmed = value.trim().replace(/^\[|\]$/g, "");
  if (!trimmed || !ipaddr.isValid(trimmed)) return "";
  return ipaddr.process(trimmed).toString();
}
function isTrustedProxy(ip: string, rule: boolean | "private" | string[] | undefined) {
  if (!rule || !ip || !ipaddr.isValid(ip)) return false;
  const parsed = ipaddr.process(ip);
  if (rule === "private" || rule === true) {
    return ["loopback", "private", "uniqueLocal"].includes(parsed.range());
  }
  return rule.some((entry) => {
    try {
      if (entry.includes("/")) {
        const cidr = ipaddr.parseCIDR(entry);
        return parsed.kind() === cidr[0].kind() && parsed.match(cidr);
      }
      return parsed.toString() === ipaddr.process(entry).toString();
    } catch {
      return false;
    }
  });
}
export function clientIp(req: IncomingMessage, rule: boolean | "private" | string[] | undefined) {
  const raw = req.socket.remoteAddress ?? "";
  const remote = normalizeIp(raw) || raw;
  if (!rule || !isTrustedProxy(remote, rule)) return remote;
  const xff = req.headers["x-forwarded-for"];
  const list = (Array.isArray(xff) ? xff.join(",") : xff ?? "")
    .split(",")
    .map(normalizeIp)
    .filter(Boolean);
  for (let i = list.length - 1; i >= 0; i--) {
    if (!isTrustedProxy(list[i], rule)) return list[i];
  }
  if (list.length) return list[0];
  const real = req.headers["x-real-ip"];
  const realIp = normalizeIp(Array.isArray(real) ? real[0] ?? "" : real ?? "");
  return realIp || remote;
}
export function createHttpServer(app: App, admin = new Admin(app)) {
  const { accounts: a, library: l, metadata: m } = app.db;
  const translator = new Translator(app);
  const translation = translationRoutes(app, translator);
  const asrQueue = new AsrQueue(app, translator);
  const asr = asrRoutes(app, asrQueue);
  const tickets = new Map<string, {
    sessionId: string; userId: string; path: string; expiresAt: number;
  }>();
  const attempts = new Map<string, { until: number; count: number }>();
  const active = new Set<Promise<void>>();
  const csrf = (token: string) => tokenDigest("csrf:" + token);
  const dropTickets = {
    sessions(ids: Iterable<string>) {
      const set = new Set(ids);
      if (set.size) for (const [key, grant] of tickets) if (set.has(grant.sessionId)) tickets.delete(key);
    },
    user(id: string) {
      for (const [key, grant] of tickets) if (grant.userId === id) tickets.delete(key);
    },
  };
  /** The account unauthenticated requests act as, when single-user mode is on. */
  const singleUser = () =>
    app.config.singleUser || a.settings().singleUserMode ? a.owner() : undefined;
  async function handle(req: IncomingMessage, res: ServerResponse, signal: AbortSignal) {
    const method = req.method!,
      host = req.headers.host;
    if (!host || !req.url?.startsWith("/") || req.url.startsWith("//")) throw Error("BAD_URL");
    const origin = app.config.origin ?? "http://" + host,
      url = new URL(req.url, origin);
    if (url.origin !== origin) throw Error("BAD_URL");
    const path = url.pathname,
      get = method === "GET",
      head = method === "HEAD",
      write = !get && !head;
    if (!path.startsWith("/api/")) {
      if (app.config.webDist && !write) return serveWeb(app.config.webDist, path, res, head);
      throw Error("NOT_FOUND");
    }
    if (!path.startsWith("/api/v1/")) throw Error("NOT_FOUND");
    const route = path.slice(8),
      h = req.headers;
    res.setHeader("Cache-Control", "no-store");
    const allowed = !!h.origin && app.config.corsOrigins.includes(h.origin);
    if (allowed) {
      res.setHeader("Access-Control-Allow-Origin", h.origin!);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, If-Match, If-Range, Range, X-CSRF-Token",
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "ETag, Content-Range, Accept-Ranges, Content-Length, X-Request-Id",
      );
    }
    if (method === "OPTIONS") {
      if (!allowed) throw Error("FORBIDDEN");
      return;
    }
    if (url.searchParams.has("ticket")) {
      const key = url.searchParams.get("ticket")!;
      const grant = tickets.get(key);
      // Compare the raw target before URL normalization can hide traversal or duplicate keys.
      if ((!get && !head) || !grant || grant.expiresAt <= Date.now() ||
          req.url !== grant.path + (grant.path.includes("?") ? "&" : "?") + "ticket=" + key ||
          !(grant.sessionId === SINGLE_USER_SESSION
            ? singleUser()?.id === grant.userId
            : a.activeSession(grant.sessionId, grant.userId)))
        throw Error("UNAUTHORIZED");
      url.searchParams.delete("ticket");
      res.setHeader("Referrer-Policy", "no-referrer");
      return route.startsWith("discover/asmrone/")
        ? discover(resolveSource(app, url.searchParams.get("sourceId")), req, res, url, signal)
        : media(app, admin.queue.pipeline.covers, req, res, url, signal);
    }
    if (get && route === "health") return { ok: true };
    if (get && route === "openapi.json") return api.buildOpenApiDocument();
    if (get && route === "auth/status")
      return {
        needsSetup: a.needsSetup(),
        registrationMode: a.settings().registrationMode,
        singleUserMode: !!singleUser(),
      };
    const cross = !!h.origin && h.origin !== origin;
    const hasBearer = /^Bearer \S+$/i.test(h.authorization ?? "");
    const publicAuth = route === "auth/login" || route === "auth/register";
    if (
      write &&
      cross &&
      (!allowed ||
        route === "auth/setup" ||
        (!publicAuth && !hasBearer && !singleUser()))
    )
      throw Error("FORBIDDEN");
    if (method === "POST" && (route === "auth/setup" || publicAuth)) {
      const remote = req.socket.remoteAddress ?? "";
      const ip = clientIp(req, app.config.trustProxy);
      if (
        route === "auth/setup" &&
        (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote) ||
          !["127.0.0.1", "::1"].includes(normalizeIp(ip)) ||
          (!app.config.origin && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)))
      )
        throw Error("FORBIDDEN");
      const now = Date.now();
      for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k);
      const rate = attempts.get(ip) ?? { count: 0, until: now + 60000 };
      attempts.set(ip, rate);
      if (++rate.count > 20) throw Error("RATE_LIMITED");
      const body = await json(req);
      if (cross && body?.mode !== "bearer") throw Error("FORBIDDEN");
      if (route === "auth/setup") {
        const { login, password } = api.Setup.parse(body);
        const id = await a.setup(login, password);
        res.statusCode = 201;
        return { id, login, role: "admin" };
      }
      const issue = (row: Record<string, unknown>, deviceId: string, deviceName?: string) => {
        const expiresAt = now + 30 * 86400000,
          token = a.createSession(String(row.id), deviceId, expiresAt, { deviceName, ip });
        const web = body.mode === "cookie" || (!!h.origin && body.mode !== "bearer");
        if (web)
          res.setHeader(
            "Set-Cookie",
            "session=" +
              token +
              "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000" +
              (origin.startsWith("https:") ? "; Secure" : ""),
          );
        return {
          user: api.User.parse(row),
          expiresAt,
          ...(web ? { csrfToken: csrf(token) } : { token }),
        };
      };
      if (route === "auth/register") {
        // Cheap rejections first so closed servers never spend scrypt time.
        if (a.needsSetup()) throw Error("SETUP_REQUIRED");
        if (a.settings().registrationMode === "closed") throw Error("REGISTRATION_CLOSED");
        const input = api.Register.parse(body);
        const created = a.register(input.login, await hashPassword(input.password), input.inviteCode);
        res.statusCode = 201;
        return issue({ ...created, login: input.login }, input.deviceId, input.deviceName);
      }
      const { login, password, deviceId, deviceName } = api.Login.parse(body),
        row = a.user(login);
      if (!row || row.disabled || !(await verifyPassword(password, String(row.password_hash))))
        throw Error("UNAUTHORIZED");
      return issue(row, deviceId, deviceName);
    }
    if (h.authorization && !/^Bearer \S+$/i.test(h.authorization)) throw Error("UNAUTHORIZED");
    const bearer = h.authorization?.match(/^Bearer (\S+)$/i)?.[1],
      token = bearer ?? h.cookie?.match(/(?:^|;\s*)session=([^;]+)/)?.[1];
    let session = token ? a.session(token) : undefined;
    const synthetic = !session;
    if (session)
      a.touch(
        String(session.id),
        session.last_seen_at === null ? null : Number(session.last_seen_at),
        clientIp(req, app.config.trustProxy),
      );
    else {
      const owner = singleUser();
      if (!owner) throw Error("UNAUTHORIZED");
      // No CSRF token exists without a session; rely on Origin and Fetch Metadata instead.
      if (write && !allowed && (cross || h["sec-fetch-site"] === "cross-site")) throw Error("FORBIDDEN");
      session = { ...owner, user_id: owner.id, id: SINGLE_USER_SESSION, device_id: SINGLE_USER_SESSION };
    }
    if (!synthetic && write && !bearer && (h.origin !== origin || h["x-csrf-token"] !== csrf(token!)))
      throw Error("FORBIDDEN");
    const user = String(session.user_id);
    if (get && route === "auth/me")
      return {
        ...api.User.parse({ ...session, id: user }),
        ...(synthetic ? { singleUserMode: true } : !bearer ? { csrfToken: csrf(token!) } : {}),
      };
    if (isUserRoute(route))
      return userRoutes(app, method, route, write ? await json(req) : {}, res, {
        user,
        session: String(session.id),
        role: String(session.role),
        synthetic,
        bearer: !!bearer,
      }, dropTickets);
    if (/^asr\/jobs\/[^/]+\/translate$/.test(route))
      return translation(route, method, write ? await json(req) : {}, res, signal);
    if (route.startsWith("admin/proxies")) {
      if (session.role !== "admin") throw Error("FORBIDDEN");
      return proxyRoutes(app,route,method,write ? await json(req):{},res,signal)
    }
    if (route.startsWith("admin/asr/") || route.startsWith("asr/") || route.endsWith("/transcribe")) {
      if (route.startsWith("admin/") && session.role !== "admin") throw Error("FORBIDDEN");
      return asr(route, method, write ? await json(req) : {}, res, signal, url, user);
    }
    if (route.startsWith("admin/translation/") || route === "translation/status" ||
        /^subtitles\/[^/]+\/translate$/.test(route) || route === "discover/asmrone/subtitle/translate") {
      if (route.startsWith("admin/") && session.role !== "admin") throw Error("FORBIDDEN");
      return translation(route, method, write ? await json(req) : {}, res, signal);
    }
    if (get && route === "discover/sources") return discoverySources(app);
    if ((get || head) && route.startsWith("discover/asmrone/"))
      return discover(
        resolveSource(app, url.searchParams.get("sourceId")),
        req,
        res,
        url,
        signal,
      );
    if (method === "POST" && route === "media/ticket") {
      const { path } = api.MediaTicketInput.parse(await json(req));
      const now = Date.now();
      const sessionId = String(session.id);
      if (!synthetic && !a.activeSession(sessionId, user)) throw Error("UNAUTHORIZED");
      // Fixed TTL keeps insertion order equal to expiry order.
      for (const [key, grant] of tickets) {
        if (grant.expiresAt > now) break;
        tickets.delete(key);
      }
      if (tickets.size >= 16384) throw Error("RATE_LIMITED");
      const ticket = randomToken(), expiresAt = now + 300_000;
      tickets.set(ticket, { sessionId, userId: user, path, expiresAt });
      return { ticket, expiresAt };
    }
    if (method === "POST" && route === "auth/logout") {
      // Single-user requests have no session to end.
      if (synthetic) return;
      a.logout(token!);
      for (const [key, grant] of tickets)
        if (grant.sessionId === session.id) tickets.delete(key);
      if (!bearer)
        res.setHeader("Set-Cookie", "session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
      return;
    }
    if (
      ((get || head) && /^(tracks\/[^/]+\/stream|works\/[^/]+\/cover)$/.test(route)) ||
      (get && /^subtitles\/[^/]+\/cues$/.test(route))
    )
      return media(app, admin.queue.pipeline.covers, req, res, url, signal);
    if (route.startsWith("me/"))
      return personalRoutes(
        app,
        req,
        res,
        url,
        user,
        String(session.device_id),
        write ? await json(req) : {},
      );
    if (get) {
      const { page } = pagination(url, user),
        { work } = views(app, user);
      if (route === "work-sources")
        return page(
          app.db.sources.list().filter((r) => r.enabled),
          (r) => api.Tag.parse(r),
        );
      if (route === "works")
        return page(l.search(user, url.searchParams), (r) => work(String(r.id), false));
      if (/^works\/[^/]+$/.test(route)) return work(route.slice(6));
      if (route === "tags" || route === "circles" || route === "vas")
        return page(m.entities(route), (v) => api.Tag.parse(v));
    }
    if (session.role !== "admin") throw Error("FORBIDDEN");
    return admin.handle(
      method,
      url,
      res,
      user,
      String(session.id),
      write ? await json(req) : {},
      signal,
    );
  }
  const server = createServer((req, res) => {
    const requestId = randomUUID(),
      c = new AbortController();
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.on("close", () => {
      if (!res.writableFinished) c.abort();
    });
    const task = handle(req, res, c.signal)
      .then((value) => {
        if (res.writableEnded || res.destroyed) return;
        if (value === undefined) {
          res.writeHead(204);
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(value));
      })
      .catch((e) => respondError(res, e, requestId))
      .finally(() => active.delete(task));
    active.add(task);
  });
  server.on("listening", () => {
    admin.queue.start();
    asrQueue.start();
  });
  server.on("close", () => {
    void asrQueue.stop();
    void admin.stop();
  });
  async function close() {
    const done = new Promise<void>((resolve) => server.close(() => resolve()));
    const timeout = setTimeout(() => server.closeAllConnections(), 5000).unref();
    await done;
    clearTimeout(timeout);
    await Promise.allSettled(active);
    await Promise.all([admin.stop(), asrQueue.stop()]);
    await Promise.allSettled(app.db.sources.list().map((r) => app.registry.dispose(String(r.id))));
    app.db.close();
  }
  return { server, close, admin };
}
