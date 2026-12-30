import { it, expect, afterEach } from "vitest";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";
import net from "node:net";
import { once } from "node:events";
import { bootstrap, loadConfig, openDatabase } from "../src/index.js";
import { createHttpServer } from "../src/http/server.js";
import { SafeHttpClient, readText } from "../src/security/ssrf.js";
import { parseProxy } from "../src/security/proxy.js";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const host = "127.0.0.1";
const servers: net.Server[] = [];
async function listen(s: net.Server) {
  servers.push(s);
  s.listen(0, host);
  await once(s, "listening");
  return (s.address() as net.AddressInfo).port;
}
afterEach(() => {
  for (const s of servers.splice(0)) if (s.listening) s.close();
});
const input = {
  protocol: "http" as const,
  host,
  port: 7890,
  name: "proxy",
  username: "alice",
  password: "secret-pass",
  isDefault: true,
};
const keys = { key: Buffer.alloc(32, 3), keyVersion: 1 };
it("encrypts a password, restores routing and clears deleted references", async () => {
  const dir = await mkdtemp(join(tmpdir(), "murmur-proxy-")),
    file = join(dir, "db");
  const db = await openDatabase(file);
  try {
    const repo = db.proxies;
    expect(() => repo.create(input, { keyVersion: 1 })).toThrow("KEY_UNAVAILABLE");
    const p = repo.create(input, keys);
    expect(p.hasAuth).toBe(true);
    const raw = new DatabaseSync(file);
    const row = raw.prepare("select * from proxy_servers").get()!;
    raw.close();
    expect(Buffer.from(row.ciphertext as Uint8Array).toString()).not.toBe(input.password);
    expect(row.nonce).toHaveLength(12);
    expect(row.auth_tag).toHaveLength(16);
    expect(repo.resolve("cloud", keys)).toBeNull();
    repo.route({ cloud: p.id, translation: "default" });
    expect(repo.resolve("cloud", keys)?.password).toBe(input.password);
    expect(repo.resolve("translation", keys)?.host).toBe(host);
    repo.update(p.id, { clearPassword: true }, keys);
    expect(repo.connection(p.id, keys).password).toBeUndefined();
    expect(() => repo.update(p.id, { enabled: false, isDefault: true }, keys)).toThrow("INVALID_PROXY");
    repo.remove(p.id, keys);
    expect(repo.routing().cloud).toBe("direct");
    expect(repo.routing().translation).toBe("direct");
    repo.route({ translation: "default" });
    expect(
      repo.resolve("translation", { ...keys, proxy: parseProxy("socks5://a:b@localhost:1080") })
        ?.password,
    ).toBe("b");
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
it("rejects unsafe targets and metadata proxies before connecting", async () => {
  const client = new SafeHttpClient();
  for (const h of [
    "169.254.169.254",
    "[fd00:ec2::254]",
    "100.100.100.200",
    "[::ffff:a9fe:a9fe]",
    "metadata.google.internal",
  ]) {
    expect(() => loadConfig({ MURMUR_PROXY_URL: "http://" + h })).toThrow("INVALID_ENV");
    await expect(client.request("https://" + h, { proxy: input })).rejects.toThrow("SSRF_BLOCKED");
  }
  for (const url of [
    "http://example.org",
    "https://user:pw@example.org",
    "https://example.org:81",
    "https://localhost",
    "https://10.1.1.1",
  ]) {
    await expect(client.request(url, { proxy: { ...input, protocol: "socks5" } })).rejects.toThrow(
      "SSRF_BLOCKED",
    );
  }
});
it("routes absolute requests, bypasses allowlisted hosts and restricts proxy management", async () => {
  const port = await listen(http.createServer((_, r) => r.end("direct")));
  const base = "http://" + host + ":" + port;
  const proxyPort = await listen(
    http.createServer((req, r) => {
      if (
        req.headers["proxy-authorization"] !==
        "Basic " + Buffer.from("alice:secret-pass").toString("base64")
      )
        return r.writeHead(407).end();
      if (req.url === base + "/redirect")
        return r.writeHead(302, { location: "https://169.254.169.254/" }).end();
      r.end(req.url);
    }),
  );
  const app = await bootstrap(
    loadConfig({
      MURMUR_DB: ":memory:",
      MURMUR_ALLOW_PRIVATE_HOSTS: host + ":" + port,
      MURMUR_MASTER_KEY: keys.key.toString("base64"),
    }),
  );
  const server = createHttpServer(app);
  const url = "http://" + host + ":" + (await listen(server.server)) + "/api/v1/admin/proxies";
  const accounts = app.db.accounts;
  const token = (role: "admin" | "user") =>
    accounts.createSession(accounts.addUser(role, "test", role), "web", Date.now() + 60000);
  const admin = token("admin");
  const call = (suffix = "", method = "GET", body?: unknown, key = admin) =>
    fetch(url + suffix, {
      method,
      body: JSON.stringify(body),
      headers: { authorization: "Bearer " + key },
    });
  try {
    expect((await call("", "GET", undefined, token("user"))).status).toBe(403);
    const created = await call("", "POST", { ...input, port: proxyPort });
    expect(created.status).toBe(201);
    const { id } = await created.json();
    expect(await (await call()).text()).not.toContain(input.password);
    expect(await (await call("/" + id + "/test", "POST", { targetUrl: base })).json()).toMatchObject({
      ok: true,
      status: 200,
    });
    await call("/routing", "PATCH", { cloud: "default" });
    const get = (suffix = "") => app.http.request(base + suffix, { scope: "cloud" });
    expect(await readText(await get())).toBe("direct");
    await call("/routing", "PATCH", { bypassLocal: false });
    expect(await readText(await get())).toBe(base + "/");
    await expect(get("/redirect")).rejects.toThrow("SSRF_BLOCKED");
    await call("/" + id, "PATCH", { password: "bad" });
    await expect(get()).rejects.toThrow("PROXY_AUTH_FAILED");
    expect((await call("/" + id, "DELETE")).status).toBe(204);
  } finally {
    await server.close();
  }
});
// Test-only localhost TLS identity.
const identity = {
  key: "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgbnV3cmiqlr+emroM\nLBF/c7RUX91xU6GTuJ4U2MaEUh2hRANCAAQOWPrhjf8ZnxUfWCUZy1m5MfKVNnVb\nM8hfuZHjv0Ynsg2fJVggc44z13RBUKdctIu1vkXjIRHoVXzIXrzyvWOE\n-----END PRIVATE KEY-----\n",
  cert: "-----BEGIN CERTIFICATE-----\nMIIBKzCB0qADAgECAgF7MAoGCCqGSM49BAMCMBQxEjAQBgNVBAMMCWxvY2FsaG9z\ndDAgFw0yMDAxMDEwMDAwMDBaGA8yMTIwMDEwMTAwMDAwMFowFDESMBAGA1UEAwwJ\nbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEDlj64Y3/GZ8VH1gl\nGctZuTHylTZ1WzPIX7mR479GJ7INnyVYIHOOM9d0QVCnXLSLtb5F4yER6FV8yF68\n8r1jhKMTMBEwDwYDVR0RBAgwBocEfwAAATAKBggqhkjOPQQDAgNIADBFAiAHejqa\nQxyhYMkLxAyi0bShDw1tDjUNenDDo5eqr173rwIhAJRAQEO1iIdlZJSp16xRqqyu\nkw/KgbrEsRFA9F0Agvlk\n-----END CERTIFICATE-----\n",
};
it.each(["http", "https"] as const)("tunnels TLS via authenticated %s CONNECT", async (protocol) => {
  const previous = tls.getCACertificates();
  tls.setDefaultCACertificates([identity.cert]);
  try {
    const port = await listen(
      https.createServer(identity, (req, r) => r.end(req.headers["proxy-authorization"] ?? "secure")),
    );
    const proxy = protocol === "http" ? http.createServer() : https.createServer(identity);
    let authority = "";
    proxy.on("connect", (req, s) => {
      authority = req.url!;
      if (
        req.headers["proxy-authorization"] !==
        "Basic " + Buffer.from("alice:secret-pass").toString("base64")
      )
        return s.end("HTTP/1.1 407 Unauthorized\r\n\r\n");
      const upstream = net.connect(port, host, () => {
        s.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(s);
        s.pipe(upstream);
      });
    });
    const p = { ...input, protocol, port: await listen(proxy) };
    const client = new SafeHttpClient([host + ":" + port]);
    const url = "https://" + host + ":" + port;
    expect(await readText(await client.request(url, { proxy: p }))).toBe("secure");
    expect(authority).toBe(host + ":" + port);
    await expect(client.request(url, { proxy: { ...p, password: "wrong" } })).rejects.toThrow(
      "PROXY_AUTH_FAILED",
    );
  } finally {
    tls.setDefaultCACertificates(previous);
  }
});
it.each([true, false])("SOCKS5 negotiates domain names and authentication (%s)", async (auth) => {
  const port = await listen(http.createServer((req, r) => r.end("ok")));
  let name = "";
  const proxy = net.createServer((s) => {
    let phase = 0;
    function next(data: Buffer) {
      if (phase === 0) {
        phase = auth ? 1 : 2;
        s.write(Buffer.from([5, auth ? 2 : 0]));
      } else if (phase === 1) {
        if (data.subarray(2, 7).toString() !== "alice" || data.subarray(8).toString() !== "secret-pass")
          return s.end(Buffer.from([1, 1]));
        phase = 2;
        s.write(Buffer.from([1, 0]));
      } else {
        s.off("data", next);
        if (data[3] !== 3) return s.destroy();
        name = data.subarray(5, 5 + data[4]).toString();
        const upstream = net.connect(data.readUInt16BE(data.length - 2), host, () => {
          s.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 1]));
          upstream.pipe(s);
          s.pipe(upstream);
        });
      }
    }
    s.on("data", next);
  });
  const p = {
    protocol: "socks5" as const,
    host,
    port: await listen(proxy),
    ...(auth ? { username: "alice", password: "secret-pass" } : {}),
  };
  const client = new SafeHttpClient(["remote.invalid:" + port], [], false, undefined, async () => [
    { address: host, family: 4 },
  ]);
  const url = "http://remote.invalid:" + port;
  expect(await readText(await client.request(url, { proxy: p }))).toBe("ok");
  expect(name).toBe("remote.invalid");
  if (auth)
    await expect(client.request(url, { proxy: { ...p, password: "wrong" } })).rejects.toThrow(
      "PROXY_AUTH_FAILED",
    );
});
it("blocks domains resolving to loopback/private IPs even through SOCKS5 and HTTP CONNECT (P0-1)", async () => {
  const client = new SafeHttpClient([], [], false, undefined, async () => [
    { address: "127.0.0.1", family: 4 },
  ]);
  await expect(
    client.request("https://evil-rebind.example", { proxy: { ...input, protocol: "socks5" } }),
  ).rejects.toThrow("SSRF_BLOCKED");
  await expect(
    client.request("https://evil-rebind.example", { proxy: { ...input, protocol: "http" } }),
  ).rejects.toThrow("SSRF_BLOCKED");
});
it("allows privateOrigin custom HTTPS ports when proxied (P1-1) and falls back across localhost proxy addresses (P1-3)", async () => {
  const previous = tls.getCACertificates();
  tls.setDefaultCACertificates([identity.cert]);
  try {
    const port = await listen(https.createServer(identity, (_, r) => r.end("custom-port-ok")));
    const proxy = http.createServer();
    proxy.on("connect", (_req, s) => {
      const upstream = net.connect(port, host, () => {
        s.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(s);
        s.pipe(upstream);
      });
    });
    const proxyPort = await listen(proxy);
    const url = "https://localhost:" + port;
    // Public IP lookup passes SSRF while proxy connects via localhost (may resolve ::1 then 127.0.0.1)
    const client = new SafeHttpClient([], [], false, undefined, async () => [
      { address: "93.184.216.34", family: 4 },
    ]);
    // With privateOrigin set to custom HTTPS port, non-443 port must not be blocked (P1-1)
    const target = "https://localhost:" + port;
    const allowedClient = new SafeHttpClient(["localhost:" + port], [], false, undefined, async () => [
      { address: host, family: 4 },
    ]);
    expect(
      await readText(
        await allowedClient.request(target, {
          privateOrigin: url,
          proxy: { protocol: "http", host: "localhost", port: proxyPort, bypassLocal: false },
        }),
      ),
    ).toBe("custom-port-ok");
    // Non-allowlisted custom HTTPS port with matching privateOrigin also passes port check
    expect(client.allowsPort(new URL("https://custom.example:5244"), "https://custom.example:5244")).toBe(
      true,
    );
  } finally {
    tls.setDefaultCACertificates(previous);
  }
});
