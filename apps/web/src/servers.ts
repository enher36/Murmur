import { preview } from "./preview/options";
import { isDesktop } from "./desktop";
import { isMobile } from "./mobile";

export type ServerProfile = {
  id: string;
  name: string;
  url: string;
  mode: "cookie" | "bearer";
  proxyMode?: "direct" | "system" | "custom";
  proxyUrl?: string;
  lastLatencyMs?: number | null;
  lastCheckedAt?: number | null;
};
type State = { items: ServerProfile[]; active: string; autoSelect: boolean };
const key = "murmur.servers";
const storage =
  preview ||
  (typeof location !== "undefined" && location.pathname === "/preview.html") ||
  typeof localStorage === "undefined"
    ? undefined
    : localStorage;
export const newProfileId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) => v.toString(16).padStart(2, "0")).join(
    "",
  );
export const native = isDesktop() || isMobile();
// An old tab may finish authentication after the same profile has changed address.
export const tokenKey = ({ id, url }: Pick<ServerProfile, "id" | "url">) =>
  "murmur.session." + id + ":" + url;
export function cleanUrl(input: string, proxy = false) {
  if (!input.trim() && !proxy && !native) return "";
  const invalid = Error("请填写不含凭据、查询参数或片段的 HTTP(S) 地址");
  if (!/^https?:\/\//i.test(input.trim()) || !URL.canParse(input) || /[?#]/.test(input)) throw invalid;
  const u = new URL(input);
  if (!u.host || (proxy && u.pathname !== "/") || u.username || u.password) throw invalid;
  return u.href.replace(/\/+$/, "");
}
export function isCrossOrigin(url: string) {
  if (!url || typeof location === "undefined" || !/^https?:$/i.test(location.protocol)) return false;
  try {
    return new URL(url).origin !== location.origin;
  } catch {
    return false;
  }
}
function sanitizeState(raw: string): State | undefined {
  try {
    const parsed = JSON.parse(raw) as Partial<State>;
    if (!Array.isArray(parsed.items)) return undefined;
    const valid: ServerProfile[] = [];
    for (const item of parsed.items) {
      if (!item || typeof item.id !== "string" || typeof item.name !== "string" || !item.name.trim())
        continue;
      try {
        const url = item.url ? cleanUrl(String(item.url)) : "";
        if (native && !url && parsed.items.length > 1) continue;
        const mode: ServerProfile["mode"] =
          native || item.mode === "bearer" ? "bearer" : "cookie";
        const proxyMode =
          item.proxyMode === "system" || item.proxyMode === "custom" ? item.proxyMode : "direct";
        const proxyUrl =
          proxyMode === "custom" && item.proxyUrl ? cleanUrl(String(item.proxyUrl), true) : undefined;
        const clean: ServerProfile = {
          id: item.id,
          name: item.name.trim(),
          url,
          mode,
          ...(item.proxyMode ? { proxyMode } : {}),
          ...(proxyUrl ? { proxyUrl } : {}),
          lastLatencyMs: item.lastLatencyMs ?? null,
          lastCheckedAt: item.lastCheckedAt ?? null,
        };
        if (clean.mode === "cookie") storage?.removeItem?.(tokenKey(clean));
        valid.push(clean);
      } catch {
        /* Drop only the corrupted entry instead of wiping valid server profiles. */
      }
    }
    if (!valid.length) return undefined;
    const active = valid.some((p) => p.id === parsed.active) ? parsed.active! : valid[0].id;
    return { items: valid, active, autoSelect: !!parsed.autoSelect };
  } catch {
    return undefined;
  }
}
function initial(): State {
  const saved = storage?.getItem(key);
  if (saved) {
    const clean = sanitizeState(saved);
    if (clean) return clean;
  }
  let url = storage?.getItem("server") || "";
  if (saved) storage?.removeItem?.("murmur.session");
  if (url)
    try {
      url = cleanUrl(url);
    } catch {
      url = "";
      storage?.removeItem?.("murmur.session");
    }
  const first: ServerProfile = {
    id: "default",
    name: url ? "默认服务器" : "本机 / 当前站点",
    url,
    mode: native || storage?.getItem("mode") === "bearer" ? "bearer" : "cookie",
  };
  const legacy = storage?.getItem("murmur.session");
  if (legacy && first.mode === "bearer") storage?.setItem?.(tokenKey(first), legacy);
  storage?.removeItem?.("murmur.session");
  const items = [first];
  if (preview) {
    first.lastLatencyMs = 8;
    items.push(
      {
        id: "lan",
        name: "家庭局域网",
        url: "http://192.168.1.2:3000",
        mode: "bearer",
        lastLatencyMs: 16,
      },
      {
        id: "tail",
        name: "Tailscale",
        url: "https://music.example.ts.net",
        mode: "bearer",
        lastLatencyMs: 58,
      },
    );
  }
  const state = { active: first.id, items, autoSelect: false };
  storage?.setItem?.(key, JSON.stringify(state));
  return state;
}
export const servers = initial();
function syncFromStorage() {
  const saved = storage?.getItem(key);
  if (!saved) return;
  const fresh = sanitizeState(saved);
  if (!fresh) return;
  servers.items = fresh.items;
  servers.active = fresh.active;
  servers.autoSelect = fresh.autoSelect;
}
if (typeof window !== "undefined" && typeof window.addEventListener === "function" && storage) {
  window.addEventListener("storage", (e) => {
    if (e.key === key) syncFromStorage();
  });
}
export const current = () => servers.items.find((x) => x.id === servers.active) ?? servers.items[0];
// Keep the API origin and its token key fixed together until the page reloads.
export const startup = { ...current() };
export function canRemember() {
  const raw = storage?.getItem(key);
  if (!raw) return false;
  try {
    const state: State = JSON.parse(raw);
    return state.items.some(
      (p) => p.id === startup.id && p.url === startup.url && p.mode === startup.mode,
    );
  } catch {
    return false;
  }
}
function persist() {
  storage?.setItem(key, JSON.stringify(servers));
}
export function setAuto(value: boolean) {
  syncFromStorage();
  servers.autoSelect = value;
  persist();
}
export function saveProfile(input: ServerProfile) {
  syncFromStorage();
  const profile = { ...input, url: cleanUrl(input.url), name: input.name.trim() };
  if (!profile.name) throw Error("请填写名称");
  if (native || isCrossOrigin(profile.url)) profile.mode = "bearer";
  profile.proxyUrl = profile.proxyMode === "custom" ? cleanUrl(input.proxyUrl || "", true) : undefined;
  const index = servers.items.findIndex((x) => x.id === profile.id);
  const old = servers.items[index];
  if (old?.url !== profile.url) {
    profile.lastCheckedAt = profile.lastLatencyMs = null;
  }
  if (old && old.url !== profile.url) storage?.removeItem(tokenKey(old));
  if (profile.mode === "cookie" || old?.url !== profile.url) storage?.removeItem(tokenKey(profile));
  if (old) servers.items[index] = profile;
  else servers.items.push(profile);
  persist();
}
export function activate(id: string) {
  syncFromStorage();
  if (!servers.items.some((x) => x.id === id)) throw Error("找不到服务器");
  servers.active = id;
  persist();
}
export function removeProfile(id: string) {
  syncFromStorage();
  if (servers.items.length === 1) throw Error("请至少保留一个服务器");
  const profile = servers.items.find((p) => p.id === id);
  if (!profile) return;
  storage?.removeItem(tokenKey(profile));
  servers.items = servers.items.filter((x) => x.id !== id);
  if (servers.active === id) servers.active = servers.items[0].id;
  persist();
}
export async function probe(p: ServerProfile) {
  const start = performance.now();
  let latency: number | null = null,
    networkError = false;
  try {
    const signal = AbortSignal.timeout(5000);
    for (const path of ["health", "auth/status"]) {
      const res = await fetch(p.url + "/api/v1/" + path, {
        signal,
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
      });
      if (!res.ok) throw Error("HTTP");
      const data = await res.json();
      if (path === "health" ? data.ok !== true : typeof data.needsSetup !== "boolean")
        throw Error("INVALID");
    }
    latency = Math.round(performance.now() - start);
  } catch (e) {
    networkError = e instanceof TypeError || e instanceof DOMException;
  }
  const checkedAt = Date.now();
  syncFromStorage();
  const target = servers.items.find((x) => x.id === p.id && x.url === p.url);
  if (target) {
    target.lastLatencyMs = latency;
    target.lastCheckedAt = checkedAt;
    persist();
  }
  p.lastLatencyMs = latency;
  p.lastCheckedAt = checkedAt;
  return { latency, networkError };
}
export async function bestFallback() {
  syncFromStorage();
  if (preview || !servers.autoSelect || !(await probe(current())).networkError) return;
  const candidates = servers.items.filter((p) => p.id !== servers.active && !(native && !p.url));
  const results = await Promise.all(candidates.map(async (p) => ({ p, ...(await probe(p)) })));
  let best: ServerProfile | undefined;
  let bestLatency = Infinity;
  for (const r of results) {
    if (r.latency !== null && r.latency < bestLatency) {
      bestLatency = r.latency;
      best = r.p;
    }
  }
  return best;
}
