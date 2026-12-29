import { AsmrOneConfig } from "@murmur/shared";
import { AsmrOneStorageProvider, capabilities } from "./asmrone.js";
import { z } from "zod";
import path from "node:path";
import { resolveInside } from "../security/path-guard.js";
import { SafeHttpClient } from "../security/ssrf.js";
import { LocalStorageProvider } from "./local.js";
import { OpenListStorageProvider } from "./openlist.js";
import { WebDAVStorageProvider } from "./webdav.js";
import { OneDriveCloudAdapter, tokensSchema } from "./onedrive.js";
import type { Capabilities, StorageProvider } from "./types.js";
export interface Context {
  http: SafeHttpClient;
  now: () => number;
  signal?: AbortSignal;
  secret: () => unknown;
  save: (value: object | null) => void;
}
interface Registration {
  schema: z.ZodType;
  capabilities: Capabilities;
  create: (config: unknown, ctx: Context) => Promise<StorageProvider>;
}
export class StorageProviderRegistry {
  private kinds = new Map<string, Registration>();
  private active = new Map<string, Promise<StorageProvider>>();
  register<T>(
    kind: string,
    schema: z.ZodType<T>,
    capabilities: Capabilities,
    factory: (config: T, ctx: Context) => StorageProvider | Promise<StorageProvider>,
  ) {
    if (this.kinds.has(kind)) throw Error("DUPLICATE_PROVIDER");
    this.kinds.set(kind, {
      schema,
      capabilities,
      create: async (c, ctx) => factory(schema.parse(c), ctx),
    });
  }
  describe(kind: string) {
    const r = this.kinds.get(kind);
    if (!r) throw Error("UNKNOWN_PROVIDER");
    return r;
  }
  open(id: string, kind: string, config: unknown, ctx: Context) {
    ctx.signal?.throwIfAborted();
    let instance = this.active.get(id);
    if (!instance) {
      instance = this.describe(kind)
        .create(config, ctx)
        .catch((e) => {
          if (this.active.get(id) === instance) this.active.delete(id);
          throw e;
        });
      this.active.set(id, instance);
    }
    return instance;
  }
  async dispose(id: string) {
    const instance = this.active.get(id);
    this.active.delete(id);
    (await instance)?.dispose();
  }
}
const url = z.url().refine((v) => {
  const u = new URL(v);
  return (
    ["http:", "https:"].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash
  );
});
export function builtins(roots: string[], bases?: string[]) {
  const registry = new StorageProviderRegistry();
  const remote = { stableIds: false, range: false, directLink: false, requiresHeaders: true };
  const credentials = { username: z.string().optional(), password: z.string().optional() };
  registry.register(
    "local",
    z.strictObject({ root: z.string() }),
    { range: true, stableIds: true, directLink: false, requiresHeaders: false },
    async (c) => {
      if (path.isAbsolute(c.root))
        for (const base of roots) {
          const rel = path.relative(base, c.root);
          if (!path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep))
            return new LocalStorageProvider(
              await resolveInside(base, rel.split(path.sep).join("/")),
            );
        }
      throw Error("OUTSIDE_ROOT");
    },
  );
  registry.register(
    "openlist",
    z.strictObject({ url, root: z.string() }),
    { ...remote, directLink: true },
    (c, x) =>
      new OpenListStorageProvider(
        {
          ...c,
          ...z
            .strictObject({
              ...credentials,
              token: z.string().optional(),
              directoryPassword: z.string().optional(),
            })
            .parse(x.secret() ?? {}),
        },
        x.http,
      ),
  );
  registry.register(
    "webdav",
    z.strictObject({ url }),
    remote,
    (c, x) =>
      new WebDAVStorageProvider(
        {
          ...c,
          ...z
            .strictObject({ ...credentials, bearer: z.string().optional() })
            .parse(x.secret() ?? {}),
        },
        x.http,
      ),
  );
  registry.register(
    "onedrive",
    z.strictObject({
      tenant: z.string(),
      clientId: z.string(),
      driveId: z.string(),
      rootItemId: z.string(),
      redirectUri: url,
    }),
    { ...remote, stableIds: true },
    (c, x) =>
      new OneDriveCloudAdapter(
        { ...c, tokens: tokensSchema.optional().parse(x.secret() ?? undefined), save: x.save },
        x.http,
        x.now,
      ),
  );
  registry.register(
    "asmrone",
    AsmrOneConfig.extend({ baseUrls: z.array(url).nonempty().optional() }),
    capabilities,
    (c, x) => new AsmrOneStorageProvider({ ...c, baseUrls: c.baseUrls ?? bases }, x.http),
  );
  return registry;
}
