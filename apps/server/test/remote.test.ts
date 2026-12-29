import { it, expect, afterEach } from "vitest";
import { createServer, type RequestListener, type Server, type ServerResponse } from "node:http";
import { once } from "node:events";
import { SafeHttpClient, validateAddress, readText } from "../src/security/ssrf.js";
import { OneDriveCloudAdapter, OpenListStorageProvider, WebDAVStorageProvider } from "../src/index.js";
import { parseXml } from "../src/storage/xml.js";
const servers: Server[] = [];
async function mock(handler: RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  const host = "127.0.0.1:" + address.port;
  return { url: "http://" + host, http: new SafeHttpClient([host]), host };
}
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (s) =>
        new Promise<void>((ok) => {
          s.close(() => ok());
          s.closeAllConnections();
        }),
    ),
  );
});
const range = { start: 1, end: 2 };
function bytes(res: ServerResponse) {
  res.writeHead(206, { "Content-Range": "bytes 1-2/4", "Content-Length": "2" });
  res.end("bc");
}
it("rejects internal and reserved IPs, credentials and unsafe redirects", async () => {
  for (const a of [
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "192.168.1.1",
    "172.21.0.2",
    "10.0.0.1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "169.254.169.254",
    "100.100.100.200",
    "168.63.129.16",
    "224.0.0.1",
    "2001:db8::1",
  ])
    expect(() => validateAddress(a)).toThrow();
  expect(() => validateAddress("169.254.169.254", true)).toThrow();
  expect(() => validateAddress("192.168.1.1", true)).not.toThrow();
  expect(() => validateAddress("8.8.8.8")).not.toThrow();
  const server = await mock((req, res) => {
    if (req.url === "/ok") {
      res.end("ok");
      return;
    }
    res.writeHead(302, { location: req.url === "/loop" ? "/loop" : "http://127.0.0.1:1/" });
    res.end();
  });
  for (const u of [
    "file:///tmp",
    "https://user:password@example.org",
    "https://127.0.0.1",
    server.url,
    "https://[::ffff:7f00:1]",
  ])
    await expect(new SafeHttpClient().request(u)).rejects.toThrow("SSRF_BLOCKED");
  expect(await readText(await server.http.request(server.url + "/ok"))).toBe("ok");
  await expect(server.http.request(server.url + "/loop")).rejects.toThrow("REDIRECT_LIMIT");
  await expect(server.http.request(server.url + "/other")).rejects.toThrow("SSRF_BLOCKED");
});
it("logs in, retries expired tokens, pages, renews links and falls back to signed paths", async () => {
  let logins = 0,
    gets = 0;
  const requests: { path: string; auth?: string; range?: string; body: Record<string, unknown> }[] = [];
  const { url, http } = await mock(async (req, res) => {
    const path = req.url!,
      parts: Buffer[] = [];
    for await (const chunk of req) parts.push(chunk);
    const body = JSON.parse(Buffer.concat(parts).toString() || "{}");
    requests.push({ path, auth: req.headers.authorization, range: req.headers.range, body });
    const reply = (data: unknown, code = 200) => res.end(JSON.stringify({ code, data }));
    const item = { name: "a b.mp3", size: 4, is_dir: false };
    if (path === "/api/auth/login") reply({ token: "token" + ++logins });
    else if (path === "/api/fs/list") {
      if (logins === 1) reply(null, 401);
      else reply({ total: 2, content: [body.page === 1 ? item : { ...item, name: "b.wav" }] });
    } else if (path === "/api/fs/get") {
      gets++;
      reply({ ...item, ...(gets < 3 ? { raw_url: gets === 1 ? "/old" : "/new" } : { sign: "a&b" }) });
    } else if (path === "/old") {
      res.writeHead(403);
      res.end();
    } else bytes(res);
  });
  const provider = new OpenListStorageProvider(
    { url, username: "alice", password: "pass", directoryPassword: "dir", root: "/Music" },
    http,
  );
  const page = await provider.list("", undefined, 1);
  expect(page.nextCursor).toBe("2");
  expect((await provider.list("", page.nextCursor, 1)).items[0].key).toBe("b.wav");
  expect(logins).toBe(2);
  expect(requests.at(-1)).toMatchObject({
    auth: "token2",
    body: { password: "dir", path: "/Music", page: 2, per_page: 1 },
  });
  for (let i = 0; i < 2; i++) {
    const r = await provider.openRead("a b.mp3", { range });
    expect(Buffer.concat(await r.stream.toArray()).toString()).toBe("bc");
    expect(requests.at(-1)).toMatchObject({ auth: undefined, range: "bytes=1-2" });
  }
  expect(requests.at(-1)?.path).toBe("/d/Music/a%20b.mp3?sign=a%26b");
  expect(gets).toBe(3);
});
it("rejects mismatched partial content and preserves a full 200 response", async () => {
  const { http, url } = await mock((req, res) => {
    if (req.url === "/short") {
      res.writeHead(206, { "Content-Range": "bytes 1-2/4" });
      res.end("a");
      return;
    }
    if (req.url === "/bad") {
      res.writeHead(206, { "Content-Range": "bytes 0-1/4" });
      res.end("ab");
    } else res.end("abcd");
  });
  const provider = new WebDAVStorageProvider({ url }, http);
  await expect(provider.openRead("bad", { range })).rejects.toThrow("UPSTREAM_ERROR");
  const short = await provider.openRead("short", { range });
  await expect(short.stream.toArray()).rejects.toThrow();
  const full = await provider.openRead("full", { range });
  expect(full.status).toBe(200);
  expect(Buffer.concat(await full.stream.toArray()).toString()).toBe("abcd");
});
it("handles namespace prefixes, multi-status properties, relative href and Basic/Bearer", async () => {
  let href = "a%20b.wav",
    auth: string | undefined,
    depth: string | undefined;
  const response = (path: string, dir = false) =>
    "<D:response><D:href>" +
    path +
    "</D:href><D:propstat><D:prop><D:getetag>ignore</D:getetag></D:prop><D:status>HTTP/1.1 404 Missing</D:status></D:propstat><D:propstat><D:prop><D:resourcetype>" +
    (dir ? "<D:collection/>" : "") +
    "</D:resourcetype><D:getcontentlength>4</D:getcontentlength><D:getetag>&quot;v1&quot;</D:getetag><D:getlastmodified>Wed, 01 Jan 2025 00:00:00 GMT</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>";
  const { http, url } = await mock((req, res) => {
    auth = req.headers.authorization;
    depth = String(req.headers.depth);
    if (req.method === "GET") {
      bytes(res);
      return;
    }
    res.writeHead(207);
    res.end(
      '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">' +
        (depth === "1" ? response("/dav/", true) : "") +
        response(href) +
        "</D:multistatus>",
    );
  });
  const dav = new WebDAVStorageProvider({ url: url + "/dav", username: "u", password: "p" }, http);
  expect((await dav.list("")).items).toMatchObject([{ key: "a b.wav", size: 4, etag: '"v1"' }]);
  expect(depth).toBe("1");
  expect(auth).toBe("Basic dTpw");
  expect((await dav.stat("a b.wav")).mtime).toBe(Date.UTC(2025, 0, 1));
  expect(depth).toBe("0");
  const bearer = new WebDAVStorageProvider({ url: url + "/dav", bearer: "abc" }, http);
  const r = await bearer.openRead("a b.wav", { range });
  expect(Buffer.concat(await r.stream.toArray()).toString()).toBe("bc");
  expect(auth).toBe("Bearer abc");
  for (href of ["../secret", "/dav2/file", "/dav/%2e%2e/secret", "/dav/x%2Fy", "https://evil.org/dav/a"])
    await expect(dav.list("")).rejects.toThrow();
  for (const s of [
    '<!DOCTYPE a [<!ENTITY b SYSTEM "file:///etc/passwd">]><a>&b;</a>',
    "<a>&b;</a>",
    "<a></b>",
  ])
    expect(() => parseXml(s)).toThrow();
});
it("binds PKCE to session and callback, coalesces refresh, scopes Graph requests and revokes", async () => {
  let invalid = false,
    now = 1000,
    refreshes = 0,
    auth: string | undefined,
    form = new URLSearchParams(),
    saved: unknown;
  const { url, http } = await mock(async (req, res) => {
    auth = req.headers.authorization;
    if (req.url!.endsWith("/token")) {
      const data: Buffer[] = [];
      for await (const c of req) data.push(c);
      if (invalid) {
        res.writeHead(400);
        res.end(JSON.stringify({ error: "invalid_grant" }));
        return;
      }
      form = new URLSearchParams(Buffer.concat(data).toString());
      if (form.get("grant_type") === "refresh_token") refreshes++;
      res.end(
        JSON.stringify({
          access_token: "access" + refreshes,
          refresh_token: "refresh" + refreshes,
          expires_in: 120,
        }),
      );
    } else if (req.url!.endsWith("/content")) bytes(res);
    else
      res.end(
        JSON.stringify({
          value: [{ id: "file", name: "a.mp3", size: 4, file: { mimeType: "audio/mpeg" } }],
        }),
      );
  });
  const drive = new OneDriveCloudAdapter(
    {
      tenant: "common",
      clientId: "app",
      rootItemId: "root",
      driveId: "drive",
      redirectUri: "https://app.test/cb",
      loginBase: url,
      graphBase: url,
      save: (t) => {
        saved = t;
      },
    },
    http,
    () => now,
  );
  const params = new URL(drive.beginAuth("session")).searchParams;
  expect(params.get("code_challenge_method")).toBe("S256");
  const callback = "https://app.test/cb?code=123&state=" + params.get("state");
  await expect(drive.completeAuth(callback, "other")).rejects.toThrow();
  await expect(drive.completeAuth(callback.replace("/cb", "/wrong"), "session")).rejects.toThrow();
  await drive.completeAuth(callback, "session");
  expect(form.get("code_verifier")).toBeTruthy();
  await expect(drive.completeAuth(callback, "session")).rejects.toThrow();
  now += 61000;
  await Promise.all(Array.from({ length: 10 }, () => drive.refresh()));
  expect(refreshes).toBe(1);
  expect(saved).toMatchObject({ refreshToken: "refresh1" });
  expect((await drive.list("")).items[0].providerId).toBe("file");
  expect(auth).toBe("Bearer access1");
  await expect(drive.list("", "https://evil.test/children")).rejects.toThrow("BAD_CURSOR");
  const result = await drive.openRead("a.mp3", { range });
  expect(Buffer.concat(await result.stream.toArray()).toString()).toBe("bc");
  invalid = true;
  await expect(drive.refresh(true)).rejects.toThrow("REAUTH_REQUIRED");
  expect(drive.tokenExpiresAt).toBe(0);
  await drive.revoke();
  expect(saved).toBeNull();
  await expect(drive.refresh()).rejects.toThrow("REAUTH_REQUIRED");
});
