import { randomBytes, randomUUID as uuid } from "node:crypto";
import { Setup, type RegistrationMode, type SourceInput } from "@murmur/shared";
import { encrypt, decrypt, hashPassword, randomToken, tokenDigest } from "../security/crypto.js";
import { Repository } from "./base.js";
export class Accounts extends Repository {
  needsSetup() {
    return !this.one("select 1 from users");
  }
  async setup(login: string, password: string) {
    Setup.parse({ login, password });
    if (!this.needsSetup()) throw Error("ALREADY_CONFIGURED");
    const hash = await hashPassword(password);
    return this.transaction(() => {
      if (!this.needsSetup()) throw Error("ALREADY_CONFIGURED");
      return this.addUser(login, hash, "admin");
    });
  }
  addUser(login: string, hash: string, role: "admin" | "user" = "user") {
    const id = uuid();
    this.run(
      "insert into users(id,login,password_hash,role,disabled,created_at) values(?,?,?,?,0,?)",
      id,
      login,
      hash,
      role,
      Date.now(),
    );
    return id;
  }
  user(login: string) {
    return this.one("select * from users where login=?", login);
  }
  disable(id: string) {
    this.transaction(() => {
      this.run("update users set disabled=1,updated_at=? where id=?", Date.now(), id);
      this.run("delete from sessions where user_id=?", id);
    });
  }
  createSession(
    user: string,
    device: string,
    expires: number,
    meta: { deviceName?: string | null; ip?: string | null } = {},
  ) {
    const token = randomToken(),
      now = Date.now();
    this.run(
      "insert into sessions(id,user_id,token_hash,device_id,expires_at,device_name,ip,created_at,last_seen_at) values(?,?,?,?,?,?,?,?,?)",
      uuid(),
      user,
      tokenDigest(token),
      device,
      expires,
      meta.deviceName || null,
      meta.ip || null,
      now,
      now,
    );
    return token;
  }
  session(token: string) {
    return this.one(
      "select s.id,user_id,login,role,device_id,expires_at,last_seen_at from sessions s join users u on u.id=user_id where disabled=0 and token_hash=? and revoked_at is null and expires_at>?",
      tokenDigest(token),
      Date.now(),
    );
  }
  /** Writes are throttled so every request does not hit the WAL. */
  touch(id: string, lastSeen: number | null, ip?: string) {
    const now = Date.now();
    if (lastSeen && now - lastSeen < 300_000) return;
    this.run(
      "update sessions set last_seen_at=?,ip=coalesce(?,ip) where id=?",
      now,
      ip || null,
      id,
    );
  }
  activeSession(id: string, user: string) {
    return this.one(
      "select 1 from sessions s join users u on u.id=s.user_id where s.id=? and s.user_id=? and u.disabled=0 and s.revoked_at is null and s.expires_at>?",
      id, user, Date.now(),
    );
  }
  logout(token: string) {
    this.run(
      "update sessions set revoked_at=?,updated_at=? where token_hash=?",
      Date.now(),
      Date.now(),
      tokenDigest(token),
    );
  }
  settings() {
    const r = this.one("select registration_mode,single_user_mode from auth_settings where id=1");
    return {
      registrationMode: (r?.registration_mode ?? "closed") as RegistrationMode,
      singleUserMode: !!r?.single_user_mode,
    };
  }
  updateSettings(patch: { registrationMode?: RegistrationMode; singleUserMode?: boolean }) {
    const next = { ...this.settings(), ...patch };
    this.run(
      "insert into auth_settings(id,registration_mode,single_user_mode,updated_at) values(1,?,?,?) on conflict(id) do update set registration_mode=excluded.registration_mode,single_user_mode=excluded.single_user_mode,updated_at=excluded.updated_at",
      next.registrationMode,
      +next.singleUserMode,
      Date.now(),
    );
    return next;
  }
  /** Oldest active administrator; single-user requests act as this account. */
  owner() {
    return this.one(
      "select id,login,role from users where role='admin' and disabled=0 order by coalesce(created_at,0),rowid limit 1",
    );
  }
  userById(id: string) {
    return this.one("select * from users where id=?", id);
  }
  users() {
    return this.all(
      "select u.id,u.login,u.role,u.disabled,u.updated_at,u.created_at,(select count(*) from sessions s where s.user_id=u.id and s.revoked_at is null and s.expires_at>?) active_sessions from users u order by coalesce(u.created_at,0),u.rowid",
      Date.now(),
    );
  }
  private activeAdmins() {
    return Number(this.one("select count(*) n from users where role='admin' and disabled=0")!.n);
  }
  createUser(login: string, hash: string, role: "admin" | "user") {
    return this.transaction(() => {
      if (this.user(login)) throw Error("LOGIN_EXISTS");
      return this.addUser(login, hash, role);
    });
  }
  /**
   * Applies admin edits atomically. Returns the session ids that were revoked so
   * callers can drop in-memory media tickets.
   */
  updateUser(
    id: string,
    actor: string,
    patch: { role?: "admin" | "user"; disabled?: boolean; hash?: string },
    keepSession?: string,
  ) {
    return this.transaction(() => {
      const row = this.userById(id);
      if (!row) throw Error("NOT_FOUND");
      if (id === actor && patch.disabled) throw Error("CANNOT_MODIFY_SELF");
      const activeAdmin = row.role === "admin" && !row.disabled;
      const stillAdmin =
        (patch.role ?? row.role) === "admin" && !(patch.disabled ?? !!row.disabled);
      if (activeAdmin && !stillAdmin && this.activeAdmins() <= 1) throw Error("LAST_ADMIN");
      const now = Date.now();
      this.run(
        "update users set role=?,disabled=?,password_hash=?,updated_at=? where id=?",
        patch.role ?? String(row.role),
        +(patch.disabled ?? !!row.disabled),
        patch.hash ?? String(row.password_hash),
        now,
        id,
      );
      let revoked: string[] = [];
      if (patch.disabled) {
        revoked = this.all("select id from sessions where user_id=?", id).map((r) => String(r.id));
        this.run("delete from sessions where user_id=?", id);
      } else if (patch.hash) revoked = this.revokeAll(id, keepSession);
      return revoked;
    });
  }
  deleteUser(id: string, actor: string) {
    this.transaction(() => {
      const row = this.userById(id);
      if (!row) throw Error("NOT_FOUND");
      if (id === actor) throw Error("CANNOT_MODIFY_SELF");
      if (row.role === "admin" && !row.disabled && this.activeAdmins() <= 1)
        throw Error("LAST_ADMIN");
      this.run("delete from users where id=?", id);
    });
  }
  setPassword(id: string, hash: string, keepSession?: string) {
    return this.transaction(() => {
      this.run("update users set password_hash=?,updated_at=? where id=?", hash, Date.now(), id);
      return this.revokeAll(id, keepSession);
    });
  }
  private revokeAll(user: string, keep?: string) {
    const now = Date.now();
    const ids = this.all(
      "select id from sessions where user_id=? and id<>? and revoked_at is null",
      user,
      keep ?? "",
    ).map((r) => String(r.id));
    this.run(
      "update sessions set revoked_at=?,updated_at=? where user_id=? and id<>? and revoked_at is null",
      now,
      now,
      user,
      keep ?? "",
    );
    return ids;
  }
  sessions(user: string) {
    return this.all(
      "select id,device_id,device_name,ip,created_at,last_seen_at,expires_at from sessions where user_id=? and revoked_at is null and expires_at>? order by coalesce(last_seen_at,created_at,0) desc,id",
      user,
      Date.now(),
    );
  }
  revokeSession(user: string, id: string) {
    const now = Date.now();
    return this.run(
      "update sessions set revoked_at=?,updated_at=? where id=? and user_id=? and revoked_at is null and expires_at>?",
      now,
      now,
      id,
      user,
      now,
    );
  }
  revokeOthers(user: string, keep: string) {
    return this.transaction(() => this.revokeAll(user, keep));
  }
  invites() {
    return this.all("select * from invites order by created_at desc,id");
  }
  createInvite(
    input: { role: "admin" | "user"; maxUses: number; expiresAt: number | null; note: string | null },
    by: string | null,
  ) {
    const code = inviteCode(),
      id = uuid();
    this.run(
      "insert into invites(id,code_hash,code_prefix,role,note,max_uses,used_count,expires_at,created_by,created_at) values(?,?,?,?,?,?,0,?,?,?)",
      id,
      tokenDigest(canonicalInvite(code)),
      code.slice(0, 8),
      input.role,
      input.note,
      input.maxUses,
      input.expiresAt,
      by,
      Date.now(),
    );
    return { id, code };
  }
  invite(id: string) {
    return this.one("select * from invites where id=?", id);
  }
  /** Revokes an active invite; a second call removes the revoked record. */
  removeInvite(id: string) {
    const row = this.invite(id);
    if (!row) throw Error("NOT_FOUND");
    if (row.revoked_at === null) this.run("update invites set revoked_at=? where id=?", Date.now(), id);
    else this.run("delete from invites where id=?", id);
  }
  /**
   * Re-reads the registration mode inside the write transaction so a concurrent
   * settings change or the last invite use cannot be raced past.
   */
  register(login: string, hash: string, code?: string) {
    return this.transaction(() => {
      if (this.needsSetup()) throw Error("SETUP_REQUIRED");
      const { registrationMode } = this.settings();
      if (registrationMode === "closed") throw Error("REGISTRATION_CLOSED");
      let role: "admin" | "user" = "user";
      if (registrationMode === "invite") {
        const now = Date.now();
        const invite = code
          ? this.one(
              "select id,role from invites where code_hash=? and revoked_at is null and (expires_at is null or expires_at>?) and used_count<max_uses",
              tokenDigest(canonicalInvite(code)),
              now,
            )
          : undefined;
        if (
          !invite ||
          !this.run(
            "update invites set used_count=used_count+1 where id=? and used_count<max_uses",
            String(invite.id),
          )
        )
          throw Error("INVALID_INVITE");
        role = invite.role === "admin" ? "admin" : "user";
      }
      if (this.user(login)) throw Error("LOGIN_EXISTS");
      return { id: this.addUser(login, hash, role), role };
    });
  }
}
const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
function inviteCode() {
  const bytes = randomBytes(12);
  const chars = Array.from(bytes, (b) => alphabet[b & 31]).join("");
  return "MRM-" + chars.slice(0, 4) + "-" + chars.slice(4, 8) + "-" + chars.slice(8);
}
export function canonicalInvite(code: string) {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
function publicConfig(source: Omit<SourceInput, "credentials">) {
  function validateUrl(value: string) {
    if (!/^https?:/i.test(value)) return;
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) throw Error("UNSAFE_SOURCE_URL");
  }
  validateUrl(source.root);
  return JSON.stringify(source.config, (key, value) => {
    if (
      /^(?:password|directoryPassword|bearer|authorization|token|accessToken|refreshToken|clientSecret|credentials)$/i.test(
        key.replaceAll("_", ""),
      )
    )
      throw Error("USE_SECRET_STORE");
    if (typeof value === "string") validateUrl(value);
    return value;
  });
}
export class Sources extends Repository {
  onInvalidate?: (id: string) => void;
  create(s: Omit<SourceInput, "credentials">) {
    const id = uuid();
    this.run(
      "insert into sources(id,kind,name,root,config_json,enabled,delivery) values(?,?,?,?,?,1,?)",
      id,
      s.kind,
      s.name,
      s.root,
      publicConfig(s),
      s.delivery,
    );
    return id;
  }
  get(id: string) {
    return this.one("select * from sources where id=?", id);
  }
  list() {
    return this.all("select * from sources order by name,id");
  }
  update(id: string, s: Omit<SourceInput, "credentials">) {
    const changed = this.run(
      "update sources set name=?,root=?,config_json=?,delivery=?,updated_at=? where id=? and kind=? and not exists(select 1 from scans where source_id=? and state in ('queued','running'))",
      s.name,
      s.root,
      publicConfig(s),
      s.delivery,
      Date.now(),
      id,
      s.kind,
      id,
    );
    if (changed) this.onInvalidate?.(id);
    return changed;
  }
  withCounts(id?: string) {
    return this.all("select s.*, (select count(*) from works w where w.source_id=s.id and w.state='available') work_count from sources s " +
      (id === undefined ? "order by name,id" : "where s.id=?"), ...(id === undefined ? [] : [id]));
  }
  remove(id: string) {
    this.run("delete from sources where id=?", id);
    this.onInvalidate?.(id);
  }
  setEnabled(id: string, enabled: boolean) {
    this.transaction(() => {
      this.run("update sources set enabled=?,updated_at=? where id=?", +enabled, Date.now(), id);
      if (!enabled) this.run(
        "update scans set state='cancelled',finished_at=?,updated_at=? where source_id=? and state in ('queued','running')",
        Date.now(), Date.now(), id,
      );
    });
    this.onInvalidate?.(id);
  }
  disable(id: string) {
    this.transaction(() => {
      this.run("update sources set enabled=0,updated_at=? where id=?", Date.now(), id);
      this.clearSecret(id);
      this.run(
        "update scans set state='cancelled',finished_at=?,updated_at=? where source_id=? and state in ('queued','running')",
        Date.now(),
        Date.now(),
        id,
      );
    });
  }
  clearSecret(id: string) {
    this.run("delete from source_secrets where source_id=?", id);
    this.onInvalidate?.(id);
  }
  saveSecret(id: string, key: Buffer, version: number, value: object, rotating = false, allowDisabled = false) {
    const s = encrypt(key, id, version, JSON.stringify(value));
    this.transaction(() => {
      if (!allowDisabled && !this.get(id)?.enabled) throw Error("SOURCE_DISABLED");
      this.run(
        "insert into source_secrets(id,source_id,key_version,nonce,ciphertext,auth_tag) values(?,?,?,?,?,?) on conflict(source_id) do update set key_version=excluded.key_version,nonce=excluded.nonce,ciphertext=excluded.ciphertext,auth_tag=excluded.auth_tag,updated_at=excluded.updated_at",
        uuid(),
        id,
        version,
        s.nonce,
        s.ciphertext,
        s.authTag,
      );
      this.run(
        "update sources set secret_ref=(select id from source_secrets where source_id=?),updated_at=? where id=?",
        id,
        Date.now(),
        id,
      );
    });
    if (!rotating) this.onInvalidate?.(id);
  }
  secret(id: string, keys: Map<number, Buffer>): unknown {
    const r = this.one("select * from source_secrets where source_id=?", id);
    if (!r) return null;
    const keyVersion = Number(r.key_version),
      key = keys.get(keyVersion);
    if (!key) throw Error("KEY_UNAVAILABLE");
    return JSON.parse(
      decrypt(key, id, {
        keyVersion,
        nonce: r.nonce as Uint8Array,
        ciphertext: r.ciphertext as Uint8Array,
        authTag: r.auth_tag as Uint8Array,
      }),
    );
  }
}
