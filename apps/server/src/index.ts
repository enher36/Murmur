import { encoded, normalizeKey } from "./security/path-guard.js";
import { openDatabase } from "./db/index.js";
import { loadConfig } from "./config.js";
import { SafeHttpClient } from "./security/ssrf.js";
import { randomToken } from "./security/crypto.js";
import { builtins } from "./storage/registry.js";
export * from "./storage/asmrone.js";
export * from "./scraping/asmrone-client.js";
export { openDatabase, loadConfig };
export * from "./library/scanner.js";
export * from "./storage/types.js";
export * from "./storage/registry.js";
export * from "./storage/local.js";
export * from "./storage/openlist.js";
export * from "./storage/onedrive.js";
export * from "./storage/webdav.js";
export async function bootstrap(config = loadConfig(), initialize?: (db: Awaited<ReturnType<typeof openDatabase>>) => void) {
  const db = await openDatabase(config.database);
  try {
    initialize?.(db);
    if (config.admin && db.accounts.needsSetup())
      await db.accounts.setup(config.admin.login, config.admin.password);
    // Zero-friction start: the owner password is never shown; reset it from the admin UI.
    if (config.singleUser && db.accounts.needsSetup())
      await db.accounts.setup("owner", randomToken());
    const registry = builtins(config.roots, config.asmroneBaseUrls),
      http = new SafeHttpClient(
        config.allowPrivateHosts, config.allowedHttpsPorts, config.allowFakeIp,
        (scope, _url, allowed) => db.proxies.resolve(scope, config, allowed),
      );
    db.sources.onInvalidate = (id) => {
      void registry.dispose(id).catch(() => {});
    };
    const keys = new Map<number, Buffer>();
    if (config.key) keys.set(config.keyVersion, config.key);
    function optionsFor(kind: string, root: string, data: Record<string, unknown>) {
      const options = { ...data };
      for (const k of [
        "titleSearch",
        "autoSubtitles",
        "autoScrape",
        "online",
        "workDepth",
        "directHosts",
      ])
        delete options[k];
      if (kind === "local" || kind === "openlist") options.root = root;
      if (kind === "webdav") {
        if (options.url) {
          const base = new URL(String(options.url));
          base.pathname =
            base.pathname.replace(/\/+$/, "") +
            "/" +
            encoded(normalizeKey(root.replace(/^\/+|\/+$/g, "")));
          options.url = base.href;
        } else options.url = root;
      }
      if (kind === "onedrive") options.rootItemId = root;
      return options;
    }
    function provider(id: string, signal?: AbortSignal) {
      const row = db.sources.get(id);
      if (!row?.enabled) throw Error("SOURCE_DISABLED");
      if (row.secret_ref && !config.key) throw Error("KEY_UNAVAILABLE");
      const kind = String(row.kind),
        root = String(row.root),
        options = JSON.parse(String(row.config_json));
      return registry.open(id, kind, optionsFor(kind, root, options), {
        http,
        signal,
        now: Date.now,
        secret: () => db.sources.secret(id, keys),
        save: (value) => {
          if (!value) return db.sources.clearSecret(id);
          if (!config.key) throw Error("KEY_UNAVAILABLE");
          db.sources.saveSecret(id, config.key, config.keyVersion, value, true);
        },
      });
    }
    return { db, registry, provider, config, http, options: optionsFor };
  } catch (e) {
    db.close();
    throw e;
  }
}
