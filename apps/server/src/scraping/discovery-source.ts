import type { App } from "./types.js";
import { AsmrOneClient, mirrors } from "./asmrone-client.js";

function rows(app: App) {
  return app.db.sources.list().filter(row => row.kind === "asmrone");
}
function settings(app: App, row?: ReturnType<typeof rows>[number]) {
  const config = row ? JSON.parse(String(row.config_json)) : {};
  const bases = config.baseUrls?.length ? config.baseUrls : app.config.asmroneBaseUrls ?? mirrors;
  return { bases, subtitleOnly: config.subtitleOnly === true };
}
export function discoverySources(app: App) {
  const all = rows(app);
  return { hasConfigured: !!all.length, items: all.filter(row => row.enabled).map(row => {
    const { bases, subtitleOnly } = settings(app, row);
    return { id: row.id, name: row.name, subtitleOnly, mirrorCount: Array.isArray(bases) ? bases.length : 1 };
  }) };
}
export function resolveSource(app: App, id?: string | null) {
  const all = rows(app);
  const row = id == null ? all.find(r => r.enabled) : all.find(r => r.id === id);
  if (id != null && !row) throw Error("NOT_FOUND");
  if (all.length && !row?.enabled) throw Error("SOURCE_DISABLED");
  const { bases, subtitleOnly } = settings(app, row);
  return { id: row?.id, subtitleOnly, client: new AsmrOneClient(app.http, bases) };
}
