import { existsSync, readFileSync } from "node:fs";
import { delimiter, isAbsolute } from "node:path";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { parseProxy } from "./security/proxy.js";
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((v) => (typeof v === "string" && !v.trim() ? undefined : v), schema.optional());
const envSchema = z.object({
  MURMUR_DLSITE_BASE_URL: optional(z.url()),
  MURMUR_ASMRONE_BASE_URLS: optional(
    z
      .string()
      .transform((s) =>
        s
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).nonempty()),
  ),
  MURMUR_ASMRONE_BASE_URL: optional(z.url()),
  MURMUR_DATA_DIR: z.string().default("data"),
  MURMUR_WEB_DIST: optional(z.string()),
  MURMUR_HOST: z.string().default("127.0.0.1"),
  MURMUR_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  MURMUR_CORS_ORIGINS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url().refine((s) => /^(https?|tauri|capacitor):\/\/[^/?#@*\s]+$/.test(s)))),
  MURMUR_ORIGIN: optional(z.url()),
  MURMUR_ALLOWED_HTTPS_PORTS: z
    .string()
    .default("")
    .transform((s) => s.split(",").filter(Boolean).map(Number))
    .pipe(z.array(z.int().positive().max(65535))),
  MURMUR_DB: z.string().min(1).default("data/murmur.sqlite"),
  MURMUR_ADMIN_USER: optional(z.string().trim().min(1)),
  MURMUR_ADMIN_PASSWORD: optional(z.string().min(1)),
  MURMUR_PROXY_URL: optional(z.string()),
  MURMUR_MASTER_KEY: optional(z.string()),
  MURMUR_MASTER_KEY_FILE: optional(z.string()),
  MURMUR_KEY_VERSION: z.coerce.number().int().positive().default(1),
  MURMUR_ALLOW_PRIVATE_HOSTS: z.string().default(""),
  MURMUR_ALLOW_FAKE_IP: z.string().default("false").transform((s) => s === "1" || s === "true"),
  MURMUR_LOCAL_ROOTS: z.string().default(""),
  MURMUR_SINGLE_USER: z.string().default("false").transform((s) => s === "1" || s === "true"),
  MURMUR_TRUST_PROXY: z.string().default(""),
});
export function loadConfig(env?: NodeJS.ProcessEnv) {
  if (!env && existsSync(".env")) process.loadEnvFile();
  const result = envSchema.safeParse(env ?? process.env);
  if (!result.success) throw Error("INVALID_ENV");
  const e = result.data;
  if (!!e.MURMUR_ADMIN_USER !== !!e.MURMUR_ADMIN_PASSWORD) throw Error("INCOMPLETE_ADMIN");
  if (e.MURMUR_MASTER_KEY && e.MURMUR_MASTER_KEY_FILE) throw Error("MULTIPLE_KEYS");
  const raw =
    e.MURMUR_MASTER_KEY ??
    (e.MURMUR_MASTER_KEY_FILE ? readFileSync(e.MURMUR_MASTER_KEY_FILE, "utf8").trim() : undefined);
  const key = raw ? Buffer.from(raw, "base64") : undefined;
  if (key && (key.length !== 32 || key.toString("base64") !== raw)) throw Error("INVALID_KEY");
  const allowPrivateHosts = e.MURMUR_ALLOW_PRIVATE_HOSTS.split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const h of allowPrivateHosts)
    if (
      !/^(\[[0-9a-f:]+\]|[a-z0-9.-]+):[1-9]\d{0,4}$/.test(h) ||
      Number(h.split(":").pop()) > 65535
    )
      throw Error("INVALID_HOST");
  const roots = e.MURMUR_LOCAL_ROOTS.split(delimiter).filter(Boolean);
  if (!roots.every(isAbsolute)) throw Error("INVALID_ROOT");
  const trustRaw = e.MURMUR_TRUST_PROXY.trim().toLowerCase();
  let trustProxy: false | "private" | string[] = false;
  if (trustRaw && !["0", "false", "off", "no"].includes(trustRaw)) {
    if (["1", "true", "loopback", "private"].includes(trustRaw)) {
      trustProxy = "private";
    } else {
      const entries = trustRaw.split(",").map((s) => s.trim()).filter(Boolean);
      for (const entry of entries) {
        try {
          if (entry.includes("/")) ipaddr.parseCIDR(entry);
          else ipaddr.parse(entry);
        } catch {
          throw Error("INVALID_ENV");
        }
      }
      trustProxy = entries;
    }
  }
  return {
    proxy: e.MURMUR_PROXY_URL ? parseProxy(e.MURMUR_PROXY_URL) : undefined,
    dlsiteBaseUrl: e.MURMUR_DLSITE_BASE_URL,
    asmroneBaseUrls:
      e.MURMUR_ASMRONE_BASE_URLS ??
      (e.MURMUR_ASMRONE_BASE_URL ? [e.MURMUR_ASMRONE_BASE_URL] : undefined),
    asmroneBaseUrl: e.MURMUR_ASMRONE_BASE_URL,
    dataDir: e.MURMUR_DATA_DIR,
    webDist: e.MURMUR_WEB_DIST,
    host: e.MURMUR_HOST,
    port: e.MURMUR_PORT,
    corsOrigins: e.MURMUR_CORS_ORIGINS,
    origin: e.MURMUR_ORIGIN && new URL(e.MURMUR_ORIGIN).origin,
    allowedHttpsPorts: e.MURMUR_ALLOWED_HTTPS_PORTS,
    database: e.MURMUR_DB,
    admin: e.MURMUR_ADMIN_USER
      ? { login: e.MURMUR_ADMIN_USER, password: e.MURMUR_ADMIN_PASSWORD! }
      : undefined,
    key,
    keyVersion: e.MURMUR_KEY_VERSION,
    allowPrivateHosts,
    allowFakeIp: e.MURMUR_ALLOW_FAKE_IP,
    roots,
    singleUser: e.MURMUR_SINGLE_USER,
    trustProxy,
  };
}
