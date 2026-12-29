import { randomUUID as uuid } from "node:crypto";
import { Setup, type SourceInput } from "@murmur/shared";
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
      "insert into users(id,login,password_hash,role,disabled) values(?,?,?,?,0)",
      id,
      login,
      hash,
      role,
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
  createSession(user: string, device: string, expires: number) {
    const token = randomToken();
    this.run(
      "insert into sessions(id,user_id,token_hash,device_id,expires_at) values(?,?,?,?,?)",
      uuid(),
      user,
      tokenDigest(token),
      device,
      expires,
    );
    return token;
  }
  session(token: string) {
    return this.one(
      "select s.id,user_id,login,role,device_id,expires_at from sessions s join users u on u.id=user_id where disabled=0 and token_hash=? and revoked_at is null and expires_at>?",
      tokenDigest(token),
      Date.now(),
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
  saveSecret(id: string, key: Buffer, version: number, value: object, rotating = false) {
    const s = encrypt(key, id, version, JSON.stringify(value));
    this.transaction(() => {
      if (!this.get(id)?.enabled) throw Error("SOURCE_DISABLED");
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
