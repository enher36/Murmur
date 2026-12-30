import * as api from "@murmur/shared";
import type { ServerResponse } from "node:http";
import type { App } from "../scraping/types.js";
import { hashPassword, verifyPassword } from "../security/crypto.js";

type Row = Record<string, unknown>;
export const SINGLE_USER_SESSION = "single-user";
export interface Caller {
  user: string;
  session: string;
  role: string;
  /** Request bound to the owner by single-user mode, without a real session. */
  synthetic: boolean;
  bearer: boolean;
}
export interface TicketControl {
  sessions(ids: Iterable<string>): void;
  user(id: string): void;
}
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export function adminUser(r: Row) {
  return api.AdminUser.parse({
    id: r.id,
    login: r.login,
    role: r.role,
    disabled: !!r.disabled,
    updatedAt: Number(r.updated_at),
    createdAt: num(r.created_at),
    activeSessions: Number(r.active_sessions ?? 0),
  });
}
export function invite(r: Row, now = Date.now()) {
  const expiresAt = num(r.expires_at),
    revokedAt = num(r.revoked_at);
  return api.Invite.parse({
    id: r.id,
    codePrefix: r.code_prefix,
    role: r.role,
    note: r.note ?? null,
    maxUses: Number(r.max_uses),
    usedCount: Number(r.used_count),
    expiresAt,
    revokedAt,
    createdAt: Number(r.created_at),
    active:
      revokedAt === null &&
      (expiresAt === null || expiresAt > now) &&
      Number(r.used_count) < Number(r.max_uses),
  });
}
export function authSettings(app: App) {
  const s = app.db.accounts.settings();
  return api.AuthSettings.parse({
    registrationMode: s.registrationMode,
    singleUserMode: s.singleUserMode || app.config.singleUser,
    envSingleUser: app.config.singleUser,
  });
}
export const isUserRoute = (route: string) =>
  route === "auth/password" ||
  route === "me/sessions" ||
  route.startsWith("me/sessions/") ||
  route === "admin/users" ||
  route.startsWith("admin/users/") ||
  route === "admin/invites" ||
  route.startsWith("admin/invites/") ||
  route === "admin/auth/settings";

export async function userRoutes(
  app: App,
  method: string,
  route: string,
  body: unknown,
  res: ServerResponse,
  caller: Caller,
  tickets: TicketControl,
) {
  const a = app.db.accounts;
  const parts = route.split("/");
  const key =
    method + " " + route.replace(/^(admin\/users|admin\/invites|me\/sessions)\/(?!revoke-others$)[^/]+$/, "$1/:id");
  const id = parts.at(-1)!;
  switch (key) {
    case "POST auth/password": {
      const input = api.PasswordChange.parse(body);
      const row = a.userById(caller.user);
      if (!row || !(await verifyPassword(input.currentPassword, String(row.password_hash))))
        throw Error("INVALID_PASSWORD");
      const revoked = a.setPassword(caller.user, await hashPassword(input.newPassword), caller.session);
      tickets.sessions(revoked);
      return;
    }
    case "GET me/sessions":
      return api.DeviceSessions.parse({
        items: a.sessions(caller.user).map((r) => ({
          id: r.id,
          deviceId: r.device_id,
          deviceName: r.device_name ?? null,
          ip: r.ip ?? null,
          createdAt: num(r.created_at),
          lastSeenAt: num(r.last_seen_at),
          expiresAt: Number(r.expires_at),
          current: r.id === caller.session,
        })),
      });
    case "DELETE me/sessions/:id": {
      if (!a.revokeSession(caller.user, id)) throw Error("NOT_FOUND");
      tickets.sessions([id]);
      if (id === caller.session && !caller.bearer)
        res.setHeader("Set-Cookie", "session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
      return;
    }
    case "POST me/sessions/revoke-others": {
      const revoked = a.revokeOthers(caller.user, caller.session);
      tickets.sessions(revoked);
      return api.RevokeResult.parse({ revoked: revoked.length });
    }
  }
  if (caller.role !== "admin") throw Error("FORBIDDEN");
  switch (key) {
    case "GET admin/users":
      return { items: a.users().map(adminUser), nextCursor: null };
    case "POST admin/users": {
      const input = api.AdminUserInput.parse(body);
      const created = a.createUser(input.login, await hashPassword(input.password), input.role);
      res.statusCode = 201;
      return adminUser(a.users().find((r) => r.id === created)!);
    }
    case "PATCH admin/users/:id": {
      const input = api.AdminUserPatch.parse(body);
      const revoked = a.updateUser(
        id,
        caller.user,
        {
          role: input.role,
          disabled: input.disabled,
          hash: input.password ? await hashPassword(input.password) : undefined,
        },
        id === caller.user ? caller.session : undefined,
      );
      tickets.sessions(revoked);
      if (input.disabled) tickets.user(id);
      return adminUser(a.users().find((r) => r.id === id)!);
    }
    case "DELETE admin/users/:id":
      a.deleteUser(id, caller.user);
      tickets.user(id);
      return;
    case "GET admin/auth/settings":
      return authSettings(app);
    case "PATCH admin/auth/settings": {
      const input = api.AuthSettingsPatch.parse(body);
      if (app.config.singleUser && input.singleUserMode === false) throw Error("ENV_SINGLE_USER");
      a.updateSettings(input);
      return authSettings(app);
    }
    case "GET admin/invites":
      return { items: a.invites().map((r) => invite(r)), nextCursor: null };
    case "POST admin/invites": {
      const input = api.InviteInput.parse(body);
      const { id: created, code } = a.createInvite(
        {
          role: input.role,
          maxUses: input.maxUses,
          expiresAt: input.expiresInHours ? Date.now() + input.expiresInHours * 3600_000 : null,
          note: input.note || null,
        },
        caller.user,
      );
      res.statusCode = 201;
      return api.InviteCreated.parse({ ...invite(a.invite(created)!), code });
    }
    case "DELETE admin/invites/:id":
      a.removeInvite(id);
      return;
  }
  throw Error("NOT_FOUND");
}
