import { randomUUID } from "node:crypto";
import {
  ProxyScope,
  ProxyRouting,
  ProxyServer,
  type ProxyRoutingPatch,
  type ProxyServerInput,
  type ProxyServerPatch,
} from "@murmur/shared";
import { Repository } from "./base.js";
import { encrypt, decrypt } from "../security/crypto.js";
import { proxyHost, type ResolvedProxy } from "../security/proxy.js";

type Keys = { key?: Buffer; keyVersion: number; proxy?: ResolvedProxy };
export class Proxies extends Repository {
  list() {
    return this.all(
      "SELECT id,name,protocol,host,port,username,updated_at AS updatedAt,enabled,is_default AS isDefault,key_version IS NOT NULL AS secret FROM proxy_servers ORDER BY is_default DESC,rowid",
    ).map(({ secret, ...p }) =>
      ProxyServer.parse({
        ...p,
        enabled: !!p.enabled,
        isDefault: !!p.isDefault,
        hasAuth: !!(secret || p.username),
      }),
    );
  }
  get(id: string) {
    const p = this.list().find((x) => x.id === id);
    if (!p) throw Error("PROXY_NOT_FOUND");
    return p;
  }
  create(input: ProxyServerInput, keys: Keys) {
    return this.save(randomUUID(), { enabled: true, isDefault: false, ...input }, keys);
  }
  update(id: string, input: ProxyServerPatch, keys: Keys) {
    const existing = this.get(id);
    const nextEnabled = input.enabled ?? existing.enabled;
    const nextDefault =
      input.isDefault !== undefined ? input.isDefault : nextEnabled ? existing.isDefault : false;
    return this.save(id, { ...existing, ...input, enabled: nextEnabled, isDefault: nextDefault }, keys);
  }
  private save(id: string, p: ProxyServerInput & { clearPassword?: boolean }, keys: Keys) {
    const host = proxyHost(p.host);
    if (p.isDefault && !p.enabled) throw Error("INVALID_PROXY");
    if (
      p.protocol === "socks5" &&
      (Buffer.byteLength(p.username ?? "") > 255 || Buffer.byteLength(p.password ?? "") > 255)
    )
      throw Error("INVALID_PROXY");
    return this.transaction(() => {
      const now = Date.now();
      const prev = this.one("SELECT is_default FROM proxy_servers WHERE id=?", id);
      if (p.isDefault)
        this.run("UPDATE proxy_servers SET is_default=0,updated_at=? WHERE is_default=1", now);
      this.run(
        `INSERT INTO proxy_servers(id,updated_at,name,protocol,host,port,username,enabled,is_default)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,name=excluded.name,
 protocol=excluded.protocol,host=excluded.host,port=excluded.port,username=excluded.username,
 enabled=excluded.enabled,is_default=excluded.is_default`,
        id,
        now,
        p.name,
        p.protocol,
        host,
        p.port,
        p.username || null,
        Number(!!p.enabled),
        Number(!!p.isDefault),
      );
      if (prev?.is_default && !p.isDefault && !keys.proxy) {
        const r = this.routing();
        for (const k of ProxyScope.options) if (r[k] === "default") r[k] = "direct";
        this.route(r);
      }
      if (p.clearPassword)
        this.run(
          "UPDATE proxy_servers SET key_version=NULL,nonce=NULL,ciphertext=NULL,auth_tag=NULL WHERE id=?",
          id,
        );
      else if (p.password) {
        if (!keys.key) throw Error("KEY_UNAVAILABLE");
        const s = encrypt(keys.key, id, keys.keyVersion, p.password);
        this.run(
          "UPDATE proxy_servers SET key_version=?,nonce=?,ciphertext=?,auth_tag=? WHERE id=?",
          s.keyVersion,
          s.nonce,
          s.ciphertext,
          s.authTag,
          id,
        );
      }
      return this.get(id);
    });
  }
  routing() {
    const r = this.one(
      "SELECT asmrone,dlsite,translation,asr,cloud,bypass_local FROM proxy_routing WHERE id=1",
    )!;
    const { bypass_local, ...rules } = r;
    return ProxyRouting.parse({ ...rules, bypassLocal: !!bypass_local });
  }
  route(patch: ProxyRoutingPatch) {
    const r = { ...this.routing(), ...patch };
    for (const k of ProxyScope.options) if (!["default", "direct"].includes(r[k])) this.get(r[k]);
    this.run(
      "UPDATE proxy_routing SET asmrone=?,dlsite=?,translation=?,asr=?,cloud=?,bypass_local=?,updated_at=? WHERE id=1",
      r.asmrone,
      r.dlsite,
      r.translation,
      r.asr,
      r.cloud,
      Number(r.bypassLocal),
      Date.now(),
    );
    return r;
  }
  remove(id: string, keys?: Keys) {
    this.transaction(() => {
      const existing = this.get(id);
      const r = this.routing();
      for (const k of ProxyScope.options) {
        if (r[k] === id || (existing.isDefault && !keys?.proxy && r[k] === "default")) r[k] = "direct";
      }
      this.route(r);
      this.run("DELETE FROM proxy_servers WHERE id=?", id);
    });
  }
  connection(id: string, keys: Keys): ResolvedProxy {
    const p = this.get(id);
    const s = this.one(
      "SELECT key_version,nonce,ciphertext,auth_tag FROM proxy_servers WHERE id=?",
      id,
    )!;
    let password: string | undefined;
    if (s.key_version != null) {
      if (!keys.key || s.key_version !== keys.keyVersion) throw Error("KEY_UNAVAILABLE");
      try {
        password = decrypt(keys.key, id, {
          keyVersion: keys.keyVersion,
          nonce: s.nonce as Uint8Array,
          ciphertext: s.ciphertext as Uint8Array,
          authTag: s.auth_tag as Uint8Array,
        });
      } catch {
        throw Error("KEY_UNAVAILABLE");
      }
    }
    return {
      protocol: p.protocol,
      host: p.host,
      port: p.port,
      username: p.username || undefined,
      password,
    };
  }
  resolve(scope: ProxyScope | undefined, keys: Keys, allowed = false): ResolvedProxy | null {
    if (!scope) return null;
    const r = this.routing(),
      rule = r[scope];
    if (rule === "direct" || (allowed && r.bypassLocal)) return null;
    const p = rule === "default" ? this.list().find((x) => x.isDefault && x.enabled) : this.get(rule);
    const proxy = p?.enabled ? this.connection(p.id, keys) : rule === "default" ? keys.proxy : null;
    if (!proxy) throw Error("PROXY_UNAVAILABLE");
    return { ...proxy, bypassLocal: r.bypassLocal };
  }
}
