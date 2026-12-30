import { createHash } from "node:crypto";
import { z } from "zod";
import { SafeHttpClient, readText } from "../security/ssrf.js";
import { child, normalizeKey } from "../security/path-guard.js";
import { randomToken } from "../security/crypto.js";
import {
  check,
  asStream,
  readHeaders,
  type ReadOptions,
  type CloudDriveAdapter,
  type Entry,
} from "./types.js";
export const tokensSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.int(),
});
export type Tokens = z.infer<typeof tokensSchema>;
const item = z.object({
  id: z.string().min(1),
  name: z.string(),
  size: z.int().nonnegative(),
  folder: z.object({}).optional(),
  file: z.object({ mimeType: z.string().optional() }).optional(),
  eTag: z.string().optional(),
  remoteItem: z.unknown().optional(),
});
export interface DriveConfig {
  tenant: string;
  clientId: string;
  driveId: string;
  rootItemId: string;
  redirectUri: string;
  tokens?: Tokens;
  save?: (tokens: Tokens | null) => void;
  graphBase?: string;
  loginBase?: string;
}
function segment(s: string) {
  if (!s || s === "." || s === "..") throw Error("BAD_ID");
  return encodeURIComponent(s);
}
export class OneDriveCloudAdapter implements CloudDriveAdapter {
  private c: DriveConfig;
  private http: SafeHttpClient;
  private now: () => number;
  private auth: string;
  private graph: string;
  private tokens?: Tokens;
  private pending?: { state: string; session: string; verifier: string; until: number };
  private inflight?: Promise<void>;
  private epoch = 0;
  private ids = new Map<string, string>();
  constructor(c: DriveConfig, http = new SafeHttpClient(), now = Date.now) {
    this.c = { ...c, tokens: undefined };
    this.tokens = c.tokens;
    this.http = http;
    this.now = now;
    this.auth =
      (c.loginBase ?? "https://login.microsoftonline.com") + "/" + segment(c.tenant) + "/oauth2/v2.0/";
    this.graph =
      (c.graphBase ?? "https://graph.microsoft.com/v1.0") + "/drives/" + segment(c.driveId) + "/items/";
    this.ids.set("", c.rootItemId);
  }
  get tokenExpiresAt() {
    return this.tokens?.expiresAt ?? 0;
  }
  beginAuth(session: string) {
    const verifier = randomToken(),
      state = randomToken();
    this.pending = { state, session, verifier, until: this.now() + 600000 };
    return (
      this.auth +
      "authorize?" +
      new URLSearchParams({
        state,
        client_id: this.c.clientId,
        response_type: "code",
        redirect_uri: this.c.redirectUri,
        scope: "Files.Read offline_access",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      })
    );
  }
  async completeAuth(callback: string, session: string) {
    const p = this.pending,
      url = new URL(callback),
      params = url.searchParams;
    const code = params.get("code"),
      state = params.get("state");
    const clean = new URL(url);
    clean.search = "";
    if (
      !p ||
      !code ||
      !state ||
      p.state !== state ||
      p.session !== session ||
      p.until <= this.now() ||
      clean.href !== new URL(this.c.redirectUri).href
    )
      throw Error("INVALID_CALLBACK");
    this.pending = undefined;
    await this.exchange({
      grant_type: "authorization_code",
      redirect_uri: this.c.redirectUri,
      code,
      code_verifier: p.verifier,
    });
  }
  private async exchange(fields: Record<string, string>) {
    const epoch = this.epoch;
    const res = await this.http.request(this.auth + "token", { scope: "cloud",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: this.c.clientId, ...fields }).toString(),
    });
    const data = JSON.parse(await readText(res, 65536));
    if (epoch !== this.epoch) throw Error("REVOKED");
    if (data.error === "invalid_grant") {
      await this.revoke();
      throw Error("REAUTH_REQUIRED");
    }
    check(res);
    const t = z
      .object({
        access_token: z.string(),
        refresh_token: z.string().optional(),
        expires_in: z.int().positive(),
      })
      .parse(data);
    const tokens = tokensSchema.parse({
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? fields.refresh_token,
      expiresAt: this.now() + t.expires_in * 1000,
    });
    this.c.save?.(tokens);
    this.tokens = tokens;
  }
  async refresh(force = false) {
    if (!force && this.tokenExpiresAt > this.now() + 60000) return;
    if (!this.tokens) throw Error("REAUTH_REQUIRED");
    if (!this.inflight)
      this.inflight = this.exchange({
        grant_type: "refresh_token",
        refresh_token: this.tokens.refreshToken,
      }).finally(() => {
        this.inflight = undefined;
      });
    return this.inflight;
  }
  dispose() {
    this.epoch++;
    this.tokens = undefined;
    this.pending = undefined;
    this.ids.clear();
    this.ids.set("", this.c.rootItemId);
  }
  async revoke() {
    this.dispose();
    this.c.save?.(null);
  }
  private async get(url: string, signal?: AbortSignal, headers: Record<string, string> = {}) {
    await this.refresh();
    for (let i = 0; ; i++) {
      const token = this.tokens?.accessToken;
      if (!token) throw Error("REAUTH_REQUIRED");
      const r = await this.http.request(url, { scope: "cloud",
        headers: { ...headers, authorization: "Bearer " + token },
        signal,
      });
      if (i || r.statusCode !== 401) return r;
      r.destroy();
      if (this.tokens?.accessToken === token) await this.refresh(true);
    }
  }
  private async endpoint(key: string, signal?: AbortSignal) {
    normalizeKey(key);
    if (key.split("/").length > 128) throw Error("DEPTH_LIMIT");
    if (!this.ids.has(key)) {
      const parent = key.split("/").slice(0, -1).join("/");
      let cursor: string | undefined;
      const visited = new Set<string>();
      do {
        const page = await this.list(parent, cursor, 100, signal);
        cursor = page.nextCursor;
        if (cursor && visited.has(cursor)) throw Error("BAD_CURSOR");
        if (cursor) visited.add(cursor);
      } while (cursor && !this.ids.has(key));
    }
    const id = this.ids.get(key);
    if (!id) throw Error("NOT_FOUND");
    return this.graph + segment(id);
  }
  private entry(key: string, data: z.infer<typeof item>): Entry {
    if (data.remoteItem || (!data.file && !data.folder)) throw Error("INVALID_ITEM");
    this.ids.set(key, data.id);
    return {
      key,
      name: data.name,
      directory: !!data.folder,
      size: data.size,
      providerId: data.id,
      etag: data.eTag,
      mime: data.file?.mimeType,
    };
  }
  async list(key: string, cursor?: string, limit = 100, signal?: AbortSignal) {
    const path = (await this.endpoint(key, signal)) + "/children";
    const url = new URL(cursor ?? path + "?$top=" + limit),
      base = new URL(path);
    if (
      url.origin !== base.origin ||
      url.pathname !== base.pathname ||
      url.hash ||
      url.username ||
      url.password
    )
      throw Error("BAD_CURSOR");
    const page = z
      .object({ value: item.array(), "@odata.nextLink": z.string().optional() })
      .parse(JSON.parse(await readText(check(await this.get(url.href, signal)))));
    return {
      items: page.value.map((i) => this.entry(child(key, i.name), i)),
      nextCursor: page["@odata.nextLink"],
    };
  }
  async stat(key: string, signal?: AbortSignal) {
    const data = item.parse(
      JSON.parse(await readText(check(await this.get(await this.endpoint(key, signal), signal)))),
    );
    if (data.id !== this.ids.get(key)) throw Error("INVALID_ITEM");
    return this.entry(key, data);
  }
  async probe(signal?: AbortSignal) {
    if (!(await this.stat("", signal)).directory) throw Error("NOT_DIRECTORY");
    return { range: false, stableIds: true, directLink: false, requiresHeaders: true };
  }
  async openRead(key: string, o: ReadOptions = {}) {
    return asStream(
      await this.get((await this.endpoint(key, o.signal)) + "/content", o.signal, readHeaders(o)),
      o,
    );
  }
}
