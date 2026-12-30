import { afterEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { bootstrap, loadConfig, openDatabase } from "../src/index.js";
import { createHttpServer } from "../src/http/server.js";
import { canonicalInvite } from "../src/db/accounts.js";

type Env = Record<string, string>;
const servers: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function start(env: Env = {}, setup = true) {
  const app = await bootstrap(
    loadConfig({ MURMUR_DB: ":memory:", MURMUR_CORS_ORIGINS: "tauri://localhost", ...env }),
  );
  const http = createHttpServer(app);
  servers.push(http);
  http.server.listen(0, "127.0.0.1");
  await once(http.server, "listening");
  const base = "http://127.0.0.1:" + (http.server.address() as { port: number }).port;
  async function call(
    path: string,
    method = "GET",
    body?: unknown,
    token = "",
    headers: Record<string, string> = {},
  ) {
    const r = await fetch(base + "/api/v1/" + path, {
      method,
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, headers: r.headers, body: r.status === 204 ? null : await r.json() };
  }
  async function api(path: string, method = "GET", body?: unknown, token = "", status = 200, headers?: Record<string, string>) {
    const r = await call(path, method, body, token, headers);
    expect(r.status, method + " " + path + " " + JSON.stringify(r.body)).toBe(status);
    return r.body;
  }
  const login = async (login: string, password: string, deviceName?: string) =>
    (await api("auth/login", "POST", { login, password, deviceId: "dev-" + login, deviceName })).token as string;
  let admin = "";
  if (setup) {
    await api("auth/setup", "POST", { login: "admin", password: "secret" }, "", 201);
    admin = await login("admin", "secret", "Murmur 桌面端");
  }
  return { app, base, call, api, login, admin };
}

it("throttles last-seen writes to once per five minutes", async () => {
  const db = await openDatabase();
  try {
    const user = db.accounts.addUser("t", "hash", "admin");
    const token = db.accounts.createSession(user, "d", Date.now() + 60_000, { deviceName: "App", ip: "10.0.0.2" });
    const first = db.accounts.session(token)!;
    db.accounts.touch(String(first.id), Number(first.last_seen_at), "10.0.0.3");
    expect(db.accounts.sessions(user)[0]).toMatchObject({ ip: "10.0.0.2", last_seen_at: first.last_seen_at });
    db.accounts.touch(String(first.id), Number(first.last_seen_at) - 301_000, "10.0.0.3");
    expect(db.accounts.sessions(user)[0].ip).toBe("10.0.0.3");
  } finally {
    db.close();
  }
});

it("keeps the defaults closed: no registration, no single-user access", async () => {
  const s = await start({}, false);
  expect(loadConfig({}).singleUser).toBe(false);
  await s.api("auth/register", "POST", { login: "a", password: "secret1", deviceId: "d" }, "", 409);
  await s.api("auth/setup", "POST", { login: "admin", password: "x" }, "", 201);
  expect(await s.api("auth/status")).toEqual({
    needsSetup: false,
    registrationMode: "closed",
    singleUserMode: false,
  });
  expect((await s.api("auth/register", "POST", { login: "a", password: "secret1", deviceId: "d" }, "", 403)).code)
    .toBe("REGISTRATION_CLOSED");
  await s.api("auth/me", "GET", undefined, "", 401);
  await s.api("admin/users", "GET", undefined, "", 401);
  const doc = await s.api("openapi.json");
  for (const path of ["/admin/users", "/admin/invites", "/me/sessions", "/auth/register", "/auth/password"])
    expect(doc.paths[path], path).toBeDefined();
});

it("manages users and protects the last administrator", async () => {
  const s = await start();
  await s.api("admin/users", "POST", { login: "bob", password: "123" }, s.admin, 400);
  const bob = await s.api("admin/users", "POST", { login: "bob", password: "bob-pass" }, s.admin, 201);
  expect(bob).toMatchObject({ login: "bob", role: "user", disabled: false, activeSessions: 0 });
  expect((await s.api("admin/users", "POST", { login: "bob", password: "bob-pass" }, s.admin, 409)).code)
    .toBe("LOGIN_EXISTS");
  const list = (await s.api("admin/users", "GET", undefined, s.admin)).items;
  expect(list.map((u: { login: string }) => u.login)).toEqual(["admin", "bob"]);
  expect(list[0].activeSessions).toBe(1);
  const bobToken = await s.login("bob", "bob-pass");
  await s.api("admin/users", "GET", undefined, bobToken, 403);
  await s.api("admin/invites", "GET", undefined, bobToken, 403);
  await s.api("admin/auth/settings", "GET", undefined, bobToken, 403);

  const me = list[0].id;
  expect((await s.api("admin/users/" + me, "PATCH", { disabled: true }, s.admin, 409)).code).toBe("CANNOT_MODIFY_SELF");
  expect((await s.api("admin/users/" + me, "PATCH", { role: "user" }, s.admin, 409)).code).toBe("LAST_ADMIN");
  expect((await s.api("admin/users/" + me, "DELETE", undefined, s.admin, 409)).code).toBe("CANNOT_MODIFY_SELF");
  await s.api("admin/users/00000000-0000-4000-8000-000000000000", "PATCH", { role: "user" }, s.admin, 404);

  // A second admin may demote the first, but never the last one standing.
  await s.api("admin/users/" + bob.id, "PATCH", { role: "admin" }, s.admin, 200);
  const bobAdmin = await s.login("bob", "bob-pass");
  expect((await s.api("admin/users/" + me, "PATCH", { role: "user" }, bobAdmin)).role).toBe("user");
  expect((await s.api("admin/users/" + bob.id, "PATCH", { role: "user" }, bobAdmin, 409)).code).toBe("LAST_ADMIN");
  await s.api("admin/users/" + me, "PATCH", { role: "admin" }, bobAdmin);

  await s.api("admin/users/" + bob.id, "DELETE", undefined, s.admin, 204);
  await s.api("auth/me", "GET", undefined, bobAdmin, 401);
  expect((await s.api("admin/users", "GET", undefined, s.admin)).items).toHaveLength(1);
});

it("disabling or resetting a user revokes sessions and media tickets", async () => {
  const s = await start();
  const user = await s.api("admin/users", "POST", { login: "carol", password: "carol-pass" }, s.admin, 201);
  const token = await s.login("carol", "carol-pass");
  const path = "/api/v1/tracks/00000000-0000-4000-8000-000000000001/stream";
  const { ticket } = await s.api("media/ticket", "POST", { path }, token);
  const stream = () => fetch(s.base + path + "?ticket=" + ticket).then((r) => r.status);
  expect(await stream()).toBe(404);
  await s.api("admin/users/" + user.id, "PATCH", { disabled: true }, s.admin);
  expect(await stream()).toBe(401);
  await s.api("auth/me", "GET", undefined, token, 401);
  await s.api("auth/login", "POST", { login: "carol", password: "carol-pass", deviceId: "x" }, "", 401);
  expect((await s.api("admin/users", "GET", undefined, s.admin)).items[1]).toMatchObject({ disabled: true, activeSessions: 0 });

  await s.api("admin/users/" + user.id, "PATCH", { disabled: false, password: "fresh-pass" }, s.admin);
  const again = await s.login("carol", "fresh-pass");
  const second = await s.login("carol", "fresh-pass");
  const grant = await s.api("media/ticket", "POST", { path }, again);
  await s.api("admin/users/" + user.id, "PATCH", { password: "newest-pass" }, s.admin);
  for (const t of [again, second]) await s.api("auth/me", "GET", undefined, t, 401);
  expect((await fetch(s.base + path + "?ticket=" + grant.ticket)).status).toBe(401);
  await s.login("carol", "newest-pass");
});

it("changes the own password and keeps only the current session", async () => {
  const s = await start();
  const other = await s.login("admin", "secret", "Murmur App");
  await s.api("auth/password", "POST", { currentPassword: "nope", newPassword: "another" }, s.admin, 400);
  await s.api("auth/password", "POST", { currentPassword: "secret", newPassword: "short" }, s.admin, 400);
  await s.api("auth/password", "POST", { currentPassword: "secret", newPassword: "better-pass" }, s.admin, 204);
  await s.api("auth/me", "GET", undefined, other, 401);
  expect((await s.api("auth/me", "GET", undefined, s.admin)).login).toBe("admin");
  await s.api("auth/login", "POST", { login: "admin", password: "secret", deviceId: "x" }, "", 401);
  await s.login("admin", "better-pass");
});

it("lists and revokes own device sessions", async () => {
  const s = await start();
  const phone = await s.login("admin", "secret", "Murmur App");
  const tablet = await s.login("admin", "secret");
  const { items } = await s.api("me/sessions", "GET", undefined, s.admin);
  expect(items).toHaveLength(3);
  const current = items.find((x: { current: boolean }) => x.current);
  expect(current).toMatchObject({ deviceName: "Murmur 桌面端", deviceId: "dev-admin" });
  expect(current.ip).toMatch(/127\.0\.0\.1/);
  expect(current.lastSeenAt).toBeGreaterThan(0);
  expect(current.createdAt).toBeGreaterThan(0);
  const app = items.find((x: { deviceName: string | null }) => x.deviceName === "Murmur App");

  const guest = await s.api("admin/users", "POST", { login: "dan", password: "dan-pass" }, s.admin, 201);
  const dan = await s.login("dan", "dan-pass");
  await s.api("me/sessions/" + app.id, "DELETE", undefined, dan, 404);
  expect(guest.id).toBeTruthy();

  await s.api("me/sessions/" + app.id, "DELETE", undefined, s.admin, 204);
  await s.api("auth/me", "GET", undefined, phone, 401);
  await s.api("me/sessions/" + app.id, "DELETE", undefined, s.admin, 404);
  expect(await s.api("me/sessions/revoke-others", "POST", undefined, s.admin)).toEqual({ revoked: 1 });
  await s.api("auth/me", "GET", undefined, tablet, 401);
  expect((await s.api("me/sessions", "GET", undefined, s.admin)).items).toHaveLength(1);

  // Revoking the cookie session in use clears the cookie as well.
  const r = await fetch(s.base + "/api/v1/auth/login", {
    method: "POST",
    headers: { origin: s.base },
    body: JSON.stringify({ login: "admin", password: "secret", deviceId: "web", mode: "cookie" }),
  });
  const cookie = r.headers.get("set-cookie")!.split(";")[0], { csrfToken } = await r.json();
  const mine = (await s.api("me/sessions", "GET", undefined, "", 200, { cookie })).items
    .find((x: { current: boolean }) => x.current);
  const del = await s.call("me/sessions/" + mine.id, "DELETE", undefined, "",
    { cookie, origin: s.base, "x-csrf-token": csrfToken });
  expect(del.status).toBe(204);
  expect(del.headers.get("set-cookie")).toContain("Max-Age=0");
  await s.api("auth/me", "GET", undefined, "", 401, { cookie });
});

it("issues single-use and multi-use invites with expiry and revocation", async () => {
  const s = await start();
  const settings = await s.api("admin/auth/settings", "PATCH", { registrationMode: "invite" }, s.admin);
  expect(settings).toEqual({ registrationMode: "invite", singleUserMode: false, envSingleUser: false });
  expect((await s.api("auth/status")).registrationMode).toBe("invite");
  const reg = (login: string, inviteCode?: string, status = 201) =>
    s.api("auth/register", "POST", { login, password: "pass-" + login, inviteCode, deviceId: "d", mode: "bearer" }, "", status);
  expect((await reg("nocode", undefined, 400)).code).toBe("INVALID_INVITE");
  expect((await reg("bad", "MRM-AAAA-AAAA-AAAA", 400)).code).toBe("INVALID_INVITE");

  const multi = await s.api("admin/invites", "POST", { role: "admin", maxUses: 2, note: "家人" }, s.admin, 201);
  expect(multi.code).toMatch(/^MRM-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  expect(multi).toMatchObject({ role: "admin", maxUses: 2, usedCount: 0, active: true, note: "家人" });
  expect(multi.codePrefix).toBe(multi.code.slice(0, 8));
  const auth = await reg("erin", multi.code.toLowerCase().replaceAll("-", " "));
  expect(auth.user).toMatchObject({ login: "erin", role: "admin" });
  expect(auth.token).toBeTruthy();
  expect((await s.api("auth/me", "GET", undefined, auth.token)).role).toBe("admin");
  expect((await reg("erin", multi.code, 409)).code).toBe("LOGIN_EXISTS");
  await reg("frank", multi.code);
  expect((await reg("gina", multi.code, 400)).code).toBe("INVALID_INVITE");
  const listed = (await s.api("admin/invites", "GET", undefined, s.admin)).items;
  expect(listed[0]).toMatchObject({ id: multi.id, usedCount: 2, active: false });
  expect(JSON.stringify(listed)).not.toContain(multi.code);
  expect(JSON.stringify(listed)).not.toContain(canonicalInvite(multi.code));

  // Concurrent registrations consume a single-use invite exactly once.
  const once = await s.api("admin/invites", "POST", {}, s.admin, 201);
  const results = await Promise.all(["h1", "h2", "h3", "h4"].map((login) =>
    s.call("auth/register", "POST", { login, password: "pass-" + login, inviteCode: once.code, deviceId: "d" })));
  expect(results.map((r) => r.status).sort()).toEqual([201, 400, 400, 400]);
  expect(results.find((r) => r.status === 201)!.body.user.role).toBe("user");

  const revoked = await s.api("admin/invites", "POST", { maxUses: 5 }, s.admin, 201);
  await s.api("admin/invites/" + revoked.id, "DELETE", undefined, s.admin, 204);
  expect((await reg("ivan", revoked.code, 400)).code).toBe("INVALID_INVITE");
  expect((await s.api("admin/invites", "GET", undefined, s.admin)).items.find((x: { id: string }) => x.id === revoked.id))
    .toMatchObject({ active: false, revokedAt: expect.any(Number) });
  await s.api("admin/invites/" + revoked.id, "DELETE", undefined, s.admin, 204);
  expect((await s.api("admin/invites", "GET", undefined, s.admin)).items.some((x: { id: string }) => x.id === revoked.id)).toBe(false);

  const expiring = await s.api("admin/invites", "POST", { expiresInHours: 1 }, s.admin, 201);
  expect(expiring.expiresAt).toBeGreaterThan(Date.now());
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * 3600_000 });
  expect((await reg("judy", expiring.code, 400)).code).toBe("INVALID_INVITE");
});

it("opens registration with cookie and bearer sessions and the CORS rules of login", async () => {
  const s = await start();
  await s.api("admin/auth/settings", "PATCH", { registrationMode: "open" }, s.admin);
  const body = { login: "kate", password: "kate-pass", deviceId: "d", deviceName: "Chrome · Windows" };
  await s.api("auth/register", "POST", { ...body, password: "12345" }, "", 400);
  const web = await s.call("auth/register", "POST", { ...body, mode: "cookie" }, "", { origin: s.base });
  expect(web.status).toBe(201);
  expect(web.body).toMatchObject({ user: { login: "kate", role: "user" }, csrfToken: expect.any(String) });
  expect(web.body.token).toBeUndefined();
  expect(web.headers.get("set-cookie")).toMatch(/^session=.+HttpOnly/);
  await s.api("auth/register", "POST", { ...body, login: "evil", mode: "cookie" }, "", 403, { origin: "tauri://localhost" });
  await s.api("auth/register", "POST", { ...body, login: "evil", mode: "bearer" }, "", 403, { origin: "https://evil.example" });
  const app = await s.api("auth/register", "POST", { ...body, login: "lee", mode: "bearer" }, "", 201, { origin: "tauri://localhost" });
  const sessions = (await s.api("me/sessions", "GET", undefined, app.token)).items;
  expect(sessions[0]).toMatchObject({ deviceName: "Chrome · Windows", current: true });
  await s.api("admin/auth/settings", "PATCH", { registrationMode: "closed" }, s.admin);
  await s.api("auth/register", "POST", { ...body, login: "mia" }, "", 403);
});

it("rate limits registration together with login", async () => {
  const s = await start({}, false);
  for (let i = 0; i < 20; i++)
    await s.api("auth/register", "POST", { login: "x", password: "secret1", deviceId: "d" }, "", 409);
  await s.api("auth/login", "POST", { login: "x", password: "x", deviceId: "d" }, "", 429);
});

it("binds anonymous requests to the owner only while single-user mode is on", async () => {
  const s = await start();
  await s.api("auth/me", "GET", undefined, "", 401);
  expect(await s.api("admin/auth/settings", "PATCH", { singleUserMode: true }, s.admin))
    .toMatchObject({ singleUserMode: true, envSingleUser: false });
  expect((await s.api("auth/status")).singleUserMode).toBe(true);
  expect(await s.api("auth/me")).toMatchObject({ login: "admin", role: "admin", singleUserMode: true });
  // A real session still wins over the single-user binding.
  expect((await s.api("auth/me", "GET", undefined, s.admin)).singleUserMode).toBeUndefined();
  expect((await s.api("admin/users")).items).toHaveLength(1);
  expect((await s.api("me/playlists", "POST", { name: "夜" }, "", 201)).name).toBe("夜");
  const path = "/api/v1/tracks/00000000-0000-4000-8000-000000000001/stream";
  const { ticket } = await s.api("media/ticket", "POST", { path });
  expect((await fetch(s.base + path + "?ticket=" + ticket)).status).toBe(404);
  expect((await s.api("me/sessions")).items.every((x: { current: boolean }) => !x.current)).toBe(true);
  await s.api("auth/logout", "POST", undefined, "", 204);

  for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[])
    expect((await s.api("me/playlists", "POST", { name: "x" }, "", 403, headers)).code).toBe("FORBIDDEN");
  await s.api("me/playlists", "POST", { name: "app" }, "", 201, { origin: "tauri://localhost" });
  await s.api("me/playlists", "POST", { name: "same" }, "", 201, { origin: s.base });

  await s.api("admin/auth/settings", "PATCH", { singleUserMode: false }, "");
  expect((await s.api("auth/status")).singleUserMode).toBe(false);
  await s.api("auth/me", "GET", undefined, "", 401);
  expect((await fetch(s.base + path + "?ticket=" + ticket)).status).toBe(401);
});

it("creates an owner on first start when MURMUR_SINGLE_USER is set", async () => {
  const s = await start({ MURMUR_SINGLE_USER: "true" }, false);
  expect(await s.api("auth/status")).toEqual({ needsSetup: false, registrationMode: "closed", singleUserMode: true });
  expect(await s.api("auth/me")).toMatchObject({ login: "owner", role: "admin", singleUserMode: true });
  expect(await s.api("admin/auth/settings")).toEqual({ registrationMode: "closed", singleUserMode: true, envSingleUser: true });
  expect((await s.api("admin/auth/settings", "PATCH", { singleUserMode: false }, "", 409)).code).toBe("ENV_SINGLE_USER");
  const [owner] = (await s.api("admin/users")).items;
  await s.api("admin/users/" + owner.id, "PATCH", { password: "owner-pass" });
  expect(await s.login("owner", "owner-pass")).toBeTruthy();
});

it("resolves client IP from reverse proxy headers only when MURMUR_TRUST_PROXY is enabled", async () => {
  // Default: ignore X-Forwarded-For spoofing.
  const untrusted = await start();
  const spoofed = await untrusted.api(
    "auth/login",
    "POST",
    { login: "admin", password: "secret", deviceId: "d1" },
    "",
    200,
    { "x-forwarded-for": "203.0.113.99" },
  );
  const s1 = (await untrusted.api("me/sessions", "GET", undefined, spoofed.token)).items;
  expect(s1.find((x: { current: boolean }) => x.current).ip).toBe("127.0.0.1");

  // Trusted proxy: extract rightmost untrusted IP, isolate rate-limit buckets, and still protect /auth/setup.
  const trusted = await start({ MURMUR_TRUST_PROXY: "true" }, false);
  await trusted.api(
    "auth/setup",
    "POST",
    { login: "admin", password: "pw" },
    "",
    403,
    { "x-forwarded-for": "198.51.100.7" },
  );
  await trusted.api("auth/setup", "POST", { login: "admin", password: "pw" }, "", 201);
  const logged = await trusted.api(
    "auth/login",
    "POST",
    { login: "admin", password: "pw", deviceId: "d2" },
    "",
    200,
    { "x-forwarded-for": "1.1.1.1, 198.51.100.25, 172.18.0.2" },
  );
  const s2 = (await trusted.api("me/sessions", "GET", undefined, logged.token)).items;
  expect(s2.find((x: { current: boolean }) => x.current).ip).toBe("198.51.100.25");

  // Exhaust rate limit for 198.51.100.30 without blocking 198.51.100.31.
  for (let i = 0; i < 20; i++)
    await trusted.api("auth/login", "POST", { login: "admin", password: "bad", deviceId: "x" }, "", 401, {
      "x-forwarded-for": "198.51.100.30",
    });
  await trusted.api("auth/login", "POST", { login: "admin", password: "bad", deviceId: "x" }, "", 429, {
    "x-forwarded-for": "198.51.100.30",
  });
  await trusted.api("auth/login", "POST", { login: "admin", password: "pw", deviceId: "y" }, "", 200, {
    "x-forwarded-for": "198.51.100.31",
  });

  // Docker Compose empty optional env defaults must not fail loadConfig.
  const empty = loadConfig({
    MURMUR_ORIGIN: "",
    MURMUR_PROXY_URL: "",
    MURMUR_MASTER_KEY: "",
    MURMUR_TRUST_PROXY: "127.0.0.1,172.16.0.0/12",
  });
  expect(empty.origin).toBeUndefined();
  expect(empty.proxy).toBeUndefined();
  expect(empty.trustProxy).toEqual(["127.0.0.1", "172.16.0.0/12"]);
});
