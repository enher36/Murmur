import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { AdminUser, Invite } from "@murmur/shared";

const state = vi.hoisted(() => ({
  preview: undefined as undefined | { scene: string; mobile?: boolean; error: boolean },
  data: {} as Record<string, unknown>,
}));
vi.mock("../src/preview/options", () => ({
  get preview() { return state.preview; },
  parsePreview: () => undefined,
}));
vi.mock("../src/ui", async (original) => ({
  ...await original<typeof import("../src/ui")>(),
  useData: (path: string) => ({ value: state.data[path], refresh: vi.fn(), set: vi.fn(), placeholder: null }),
}));

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  state.preview = undefined;
  state.data = {};
});

const now = Date.now();
const users: AdminUser[] = [
  { id: "u1", login: "小夜", role: "admin", disabled: false, updatedAt: now, createdAt: now, activeSessions: 2 },
  { id: "u2", login: "雨宫", role: "user", disabled: true, updatedAt: now, createdAt: null, activeSessions: 0 },
];
const invite = (extra: Partial<Invite>): Invite => ({
  id: "i", codePrefix: "MRM-7K3Q", role: "user", note: null, maxUses: 1, usedCount: 0,
  expiresAt: null, revokedAt: null, createdAt: now, active: true, ...extra,
});

describe("persistent bearer login", () => {
  it("stores, forgets and names devices without touching storage in preview", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    const auth = await import("../src/auth");
    auth.rememberToken("abc", true);
    expect(auth.savedToken()).toBe("abc");
    auth.rememberToken("abc", false);
    expect(auth.savedToken()).toBe("");
    auth.rememberToken("abc", true);
    auth.forgetToken();
    expect(storage.map.has(auth.TOKEN_KEY)).toBe(false);
    expect(auth.deviceName("Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/140.0 Safari/537.36")).toBe("Chrome · Windows");
    expect(auth.deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1")).toBe("Safari · iOS");
    expect(auth.deviceName("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Firefox/130.0")).toBe("Firefox · Linux");

    vi.resetModules();
    state.preview = { scene: "auth", error: false };
    const previewAuth = await import("../src/auth");
    storage.setItem(previewAuth.TOKEN_KEY, "kept");
    previewAuth.rememberToken("new", true);
    previewAuth.forgetToken();
    expect(previewAuth.savedToken()).toBe("");
    expect(storage.getItem(previewAuth.TOKEN_KEY)).toBe("kept");
  });

  async function boot(responses: Record<string, Response>) {
    const storage = memoryStorage();
    storage.setItem("mode", "bearer");
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", { dispatchEvent: vi.fn(), localStorage: storage });
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.replace("/api/v1", "");
      return responses[path]?.clone() ?? Response.json({ code: "NOT_FOUND" }, { status: 404 });
    });
    vi.stubGlobal("fetch", fetch);
    const auth = await import("../src/auth");
    const api = await import("../src/api");
    return { storage, fetch, auth, api };
  }
  const status = (extra = {}) => Response.json({ needsSetup: false, registrationMode: "closed", singleUserMode: false, ...extra });

  it("restores a remembered token and verifies it with /auth/me", async () => {
    const me = { id: "u1", login: "小夜", role: "admin" };
    const { storage, fetch, auth, api } = await boot({ "/auth/status": status(), "/auth/me": Response.json(me) });
    storage.setItem(auth.TOKEN_KEY, "remembered");
    const result = await auth.restoreSession();
    expect(api.bearer).toBe(true);
    expect(result.user).toEqual(me);
    expect(api.session.token).toBe("remembered");
    const [, init] = fetch.mock.calls.find(([url]) => url.endsWith("/auth/me"))!;
    expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer remembered");
  });

  it("drops an expired remembered token and returns to the login page", async () => {
    const { storage, auth, api } = await boot({
      "/auth/status": status({ registrationMode: "invite" }),
      "/auth/me": Response.json({ code: "UNAUTHORIZED", message: "expired" }, { status: 401 }),
    });
    storage.setItem(auth.TOKEN_KEY, "stale");
    const result = await auth.restoreSession();
    expect(result).toEqual({ status: expect.objectContaining({ registrationMode: "invite" }) });
    expect(storage.getItem(auth.TOKEN_KEY)).toBeNull();
    expect(api.session.token).toBe("");
  });

  it("enters directly in single-user mode without any token", async () => {
    const { fetch, auth } = await boot({
      "/auth/status": status({ singleUserMode: true }),
      "/auth/me": Response.json({ id: "u1", login: "owner", role: "admin", singleUserMode: true }),
    });
    const result = await auth.restoreSession();
    expect(result.user?.singleUserMode).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("skips /auth/me in bearer mode when nothing is remembered", async () => {
    const { fetch, auth } = await boot({ "/auth/status": status() });
    expect((await auth.restoreSession()).user).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("auth page", () => {
  it("shows login only while registration is closed", async () => {
    const { AuthPage } = await import("../src/AuthPage");
    const closed = render(<AuthPage setup={false} login={vi.fn()} registrationMode="closed" />);
    expect(closed).not.toContain("注册");
    expect(closed).not.toContain("记住登录状态");
    const open = render(<AuthPage setup={false} login={vi.fn()} registrationMode="open" />);
    expect(open).toContain('aria-label="登录或注册"');
    expect(open).not.toContain('name="inviteCode"');
    expect(render(<AuthPage setup login={vi.fn()} registrationMode="open" />)).not.toContain("登录或注册");
  });

  it("renders the invite registration form with remember-me in the app shell preview", async () => {
    state.preview = { scene: "register", mobile: true, error: false };
    const { AuthPage } = await import("../src/AuthPage");
    const html = render(<AuthPage setup={false} login={vi.fn()} registrationMode="invite" />);
    for (const text of ['name="inviteCode"', 'name="confirm"', "记住登录状态", "注册并登录", 'aria-pressed="true">注册'])
      expect(html).toContain(text);
    expect(html).toMatch(/name="remember" checked=""/);
    expect(html).not.toMatch(/<select\b/);
    const open = render(<AuthPage setup={false} login={vi.fn()} registrationMode="open" />);
    expect(open).not.toContain('name="inviteCode"');
  });

  it("persists the token only when remember is ticked", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("location", { origin: "http://127.0.0.1:3000" });
    const { finishAuth } = await import("../src/AuthPage");
    const { TOKEN_KEY } = await import("../src/auth");
    const { session } = await import("../src/api");
    const user = { id: "u1", login: "a", role: "user" as const };
    expect(await finishAuth({ user, expiresAt: 1, token: "t1" }, true)).toEqual(user);
    expect(storage.getItem(TOKEN_KEY)).toBe("t1");
    expect(session.token).toBe("t1");
    await finishAuth({ user, expiresAt: 1, token: "t2" }, false);
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
    await finishAuth({ user, expiresAt: 1, csrfToken: "c" }, true);
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
    expect(session).toEqual({ token: "", csrfToken: "c" });
  });
});

describe("user and device management", () => {
  it("renders access settings, protected user rows and invites without native selects", async () => {
    state.data = {
      "/admin/auth/settings": { registrationMode: "invite", singleUserMode: true, envSingleUser: false },
      "/admin/users": { items: users },
      "/admin/invites": { items: [invite({}), invite({ id: "r", revokedAt: now, active: false }),
        invite({ id: "e", expiresAt: now - 1, active: false })] },
    };
    const { UsersAdmin, inviteState, InviteCode } = await import("../src/UsersAdmin");
    const html = render(<UsersAdmin me="u1" />);
    for (const text of ["访问与注册", "关闭注册", "邀请码", "开放注册", "单用户免登录模式", "单用户免登录已生效",
      "创建用户", "小夜", "你", "已禁用", "重置密码", "生成邀请码", "MRM-7K3Q-····", "可用", "已撤销", "已过期", "撤销", "删除"])
      expect(html, text).toContain(text);
    expect(html).toContain('aria-pressed="true">邀请码');
    // The only active admin can neither be demoted, disabled nor deleted.
    const self = html.slice(html.indexOf("小夜"), html.indexOf("雨宫"));
    expect(self.match(/disabled=""/g)).toHaveLength(3);
    expect(html).not.toMatch(/<select\b/);
    expect(html.match(/role="combobox"/g)?.length).toBeGreaterThanOrEqual(2);
    expect(inviteState(invite({ usedCount: 1 }))[0]).toBe("已用完");
    const code = render(<InviteCode code="MRM-7K3Q-W9PX-H4TD" close={vi.fn()} />);
    expect(code).toContain("仅显示这一次");
    expect(code).toContain("MRM-7K3Q-W9PX-H4TD");

    state.data["/admin/auth/settings"] = { registrationMode: "closed", singleUserMode: true, envSingleUser: true };
    expect(render(<UsersAdmin me="u1" />)).toContain("由 MURMUR_SINGLE_USER 环境变量启用");
  });

  it("renders the account card, password form and device list", async () => {
    state.data = { "/me/sessions": { items: [
      { id: "s1", deviceId: "d", deviceName: "Murmur 桌面端", ip: "192.168.1.20", createdAt: now, lastSeenAt: now, expiresAt: now + 1, current: true },
      { id: "s2", deviceId: "p", deviceName: "Murmur App", ip: null, createdAt: now - 7200_000, lastSeenAt: now - 600_000, expiresAt: now + 1, current: false },
    ] } };
    const { AccountSettings } = await import("../src/AccountSettings");
    const user = { id: "u1", login: "小夜", role: "admin" as const };
    const html = render(<AccountSettings user={user} server="http://nas:3000" logout={vi.fn()} />);
    for (const text of ["退出登录", "修改密码", "当前密码", "确认新密码", "已登录设备", "当前设备", "下线",
      "踢出其他全部设备", "192.168.1.20", "未知 IP", "10 分钟前", "http://nas:3000"])
      expect(html, text).toContain(text);
    expect(html.match(/>下线</g)).toHaveLength(1);
    const single = render(<AccountSettings user={{ ...user, singleUserMode: true }} server="" logout={vi.fn()} />);
    expect(single).toContain("单用户免登录模式");
    expect(single).not.toContain("退出登录<");
  });

  it("shows the single-user badge instead of logout on the mobile profile", async () => {
    const { Me } = await import("../src/Shell");
    const props = { login: "owner", admin: true, server: "http://nas", appearance: "深色", logout: vi.fn() };
    expect(render(<Me {...props} />)).toContain("退出登录");
    const single = render(<Me {...props} single />);
    expect(single).toContain("单用户免登录模式");
    expect(single).not.toContain("退出登录<");
  });

  it("mocks every account endpoint for the preview scenes", async () => {
    const { createMock } = await import("../src/preview/mock");
    const fallback = vi.fn<typeof fetch>();
    const mock = createMock({ scene: "register", theme: "dark", mobile: true, player: "none", error: false }, fallback);
    const call = async (path: string, method = "GET", body?: unknown) =>
      mock("http://localhost/api/v1" + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    expect(await (await call("/auth/status")).json()).toMatchObject({ registrationMode: "invite" });
    expect((await call("/auth/me")).status).toBe(401);
    expect((await call("/auth/register", "POST", { login: "新人" })).status).toBe(201);
    expect((await call("/auth/password", "POST", {})).status).toBe(204);
    const list = await (await call("/admin/users")).json();
    expect(list.items.length).toBeGreaterThanOrEqual(3);
    expect((await call("/admin/users", "POST", { login: "x", role: "user" })).status).toBe(201);
    expect((await (await call("/admin/users/" + list.items[2].id, "PATCH", { disabled: true })).json()).disabled).toBe(true);
    expect((await call("/admin/users/" + list.items[2].id, "DELETE")).status).toBe(204);
    expect((await (await call("/admin/auth/settings", "PATCH", { registrationMode: "open" })).json()).registrationMode).toBe("open");
    const created = await (await call("/admin/invites", "POST", { maxUses: 2 })).json();
    expect(created.code).toMatch(/^MRM-/);
    expect((await call("/admin/invites/" + created.id, "DELETE")).status).toBe(204);
    expect((await (await call("/me/sessions")).json()).items.length).toBe(3);
    expect(await (await call("/me/sessions/revoke-others", "POST")).json()).toEqual({ revoked: 2 });
    expect(fallback).not.toHaveBeenCalled();
  });
});
