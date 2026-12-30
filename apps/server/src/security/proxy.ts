import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import { once } from "node:events";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import type { RequestOptions } from "./ssrf.js";
export type ResolvedProxy = {
  protocol: "http" | "https" | "socks5";
  host: string;
  port: number;
  username?: string;
  password?: string;
  bypassLocal?: boolean;
};
export function proxyHost(input: string) {
  let host: string;
  try {
    const value = input.includes(":") && !input.startsWith("[") ? "[" + input + "]" : input;
    const u = new URL("http://" + value);
    if (!value || u.username || u.password || u.port || u.pathname !== "/" || u.search || u.hash)
      throw Error();
    host = u.hostname.replace(/^\[|\]$/g, "");
  } catch {
    throw Error("INVALID_PROXY");
  }
  if (
    /^(metadata|metadata\.google\.internal)\.?$/i.test(host) ||
    (ipaddr.isValid(host) &&
      ["169.254.169.254", "fd00:ec2::254", "100.100.100.200", "168.63.129.16", "192.0.0.192"].includes(
        ipaddr.process(host).toString(),
      ))
  )
    throw Error("SSRF_BLOCKED");
  return host;
}
export function parseProxy(value: string): ResolvedProxy {
  try {
    const u = new URL(value);
    const protocol = u.protocol.slice(0, -1);
    if (
      !/^(https?|socks5):\/\//i.test(value) ||
      !u.hostname ||
      !["", "/"].includes(u.pathname) ||
      u.search ||
      u.hash ||
      u.port === "0"
    )
      throw Error();
    return {
      protocol: protocol as ResolvedProxy["protocol"],
      host: proxyHost(u.hostname),
      port: Number(u.port || (protocol === "https" ? 443 : protocol === "http" ? 80 : 1080)),
      username: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
    };
  } catch {
    throw Error("INVALID_ENV");
  }
}
async function read(s: net.Socket, n: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total < n) {
    const data = s.read(n - total) as Buffer | null;
    if (data) {
      chunks.push(data);
      total += data.length;
      continue;
    }
    if (s.destroyed || s.readableEnded) throw Error("PROXY_CONNECT_FAILED");
    await new Promise<void>((resolve, reject) => {
      const done = (err?: Error) => {
        s.off("readable", onReadable);
        s.off("error", onError);
        s.off("end", onClose);
        s.off("close", onClose);
        if (err) reject(err);
        else resolve();
      };
      const onReadable = () => done();
      const onError = (err: Error) => done(err);
      const onClose = () => done(Error("PROXY_CONNECT_FAILED"));
      s.once("readable", onReadable);
      s.once("error", onError);
      s.once("end", onClose);
      s.once("close", onClose);
    });
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, n);
}
async function socks(s: net.Socket, p: ResolvedProxy, host: string, port: number) {
  const user = Buffer.from(p.username || ""),
    password = Buffer.from(p.password || "");
  const mode = user.length || password.length ? 2 : 0;
  if (user.length > 255 || password.length > 255) throw Error("PROXY_AUTH_FAILED");
  s.write(Buffer.from([5, 1, mode]));
  const hello = await read(s, 2);
  if (hello[0] !== 5 || hello[1] !== mode) throw Error("PROXY_AUTH_FAILED");
  if (mode) {
    s.write(Buffer.from([1, user.length, ...user, password.length, ...password]));
    if (!(await read(s, 2)).equals(Buffer.from([1, 0]))) throw Error("PROXY_AUTH_FAILED");
  }
  let addr: Buffer;
  const family = net.isIP(host);
  if (family === 4) {
    addr = Buffer.from([1, ...ipaddr.IPv4.parse(host).toByteArray()]);
  } else if (family === 6) {
    addr = Buffer.from([4, ...ipaddr.IPv6.parse(host).toByteArray()]);
  } else {
    const name = Buffer.from(host);
    if (name.length > 255) throw Error("PROXY_CONNECT_FAILED");
    addr = Buffer.from([3, name.length, ...name]);
  }
  s.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, Buffer.from([port >> 8, port & 255])]));
  const [v, result, , type] = await read(s, 4);
  const size = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? (await read(s, 1))[0] : 0;
  if (v !== 5 || result || !size) throw Error("PROXY_CONNECT_FAILED");
  await read(s, size + 2);
}
async function upgrade(socket: net.Socket, host: string) {
  const secure = tls.connect({ socket, host, servername: net.isIP(host) ? undefined : host });
  await once(secure, "secureConnect");
  return secure;
}
async function connectAny(
  addresses: { address: string; family: number }[],
  port: number,
  timeout: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  let lastError: unknown;
  for (const a of addresses) {
    signal?.throwIfAborted();
    const raw = net.connect({ host: a.address, port, family: a.family });
    const abort = () => raw.destroy(Error("PROXY_CONNECT_FAILED"));
    const timer = setTimeout(abort, timeout);
    signal?.addEventListener("abort", abort, { once: true });
    try {
      await once(raw, "connect");
      return raw;
    } catch (e) {
      lastError = e;
      raw.destroy();
      signal?.throwIfAborted();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  throw lastError ?? Error("PROXY_CONNECT_FAILED");
}
export async function proxyRequest(
  p: ResolvedProxy,
  url: URL,
  opt: RequestOptions,
  headers: Record<string, string>,
  method: string,
  body?: string | Buffer,
) {
  const proxy = proxyHost(p.host);
  const addresses = await lookup(proxy, { all: true }).catch(() => {
    throw Error("PROXY_CONNECT_FAILED");
  });
  if (!addresses.length) throw Error("PROXY_CONNECT_FAILED");
  for (const a of addresses) proxyHost(a.address);
  const host = url.hostname.replace(/^\[|\]$/g, ""),
    secure = url.protocol === "https:",
    port = Number(url.port || (secure ? 443 : 80));
  const absolute = !secure && p.protocol !== "socks5";
  const auth =
    p.username || p.password
      ? "Basic " + Buffer.from((p.username || "") + ":" + (p.password || "")).toString("base64")
      : "";
  opt.signal?.throwIfAborted();
  const timeout = opt.timeout ?? 30000;
  const raw = await connectAny(addresses, p.port, timeout, opt.signal);
  let socket: net.Socket = raw;
  let tunneled = false;
  let timedOut = false;
  const abort = () => {
    socket.destroy(Error(timedOut ? "UPSTREAM_TIMEOUT" : "PROXY_CONNECT_FAILED"));
    if (socket !== raw) raw.destroy();
  };
  const timer = setTimeout(() => {
    timedOut = true;
    abort();
  }, timeout);
  opt.signal?.addEventListener("abort", abort, { once: true });
  try {
    if (p.protocol === "https") socket = await upgrade(raw, proxy);
    if (p.protocol === "socks5") await socks(socket, p, host, port);
    else if (secure) {
      const authority = (net.isIPv6(host) ? "[" + host + "]" : host) + ":" + port;
      socket.write(
        "CONNECT " +
          authority +
          " HTTP/1.1\r\nHost: " +
          authority +
          "\r\n" +
          (auth ? "Proxy-Authorization: " + auth + "\r\n" : "") +
          "\r\n",
      );
      let reply = "";
      while (!reply.endsWith("\r\n\r\n")) {
        if (reply.length >= 16384) throw Error("PROXY_CONNECT_FAILED");
        reply += (await read(socket, 1)).toString("latin1");
      }
      const code = /^HTTP\/1\.[01] (\d{3})\b/.exec(reply)?.[1];
      if (code !== "200") throw Error(code === "407" ? "PROXY_AUTH_FAILED" : "PROXY_CONNECT_FAILED");
    }
    if (secure) socket = await upgrade(socket, host);
    tunneled = true;
    // A fresh one-use agent keeps tunnel credentials and sockets isolated.
    const agent = Object.assign(new http.Agent(), { createConnection: () => socket });
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(
        {
          agent,
          method,
          host,
          port,
          path: (absolute ? url.origin : "") + url.pathname + url.search,
          headers: {
            ...headers,
            host: url.host,
            "accept-encoding": "identity",
            connection: "close",
            ...(absolute && auth ? { "proxy-authorization": auth } : {}),
          },
          signal: opt.signal,
        },
        resolve,
      );
      req.on("error", reject);
      req.setTimeout(timeout, () => req.destroy(Error("UPSTREAM_TIMEOUT")));
      req.end(body);
    });
    if (res.statusCode === 407) {
      res.destroy();
      throw Error("PROXY_AUTH_FAILED");
    }
    return res;
  } catch (e) {
    socket.destroy();
    if (socket !== raw) raw.destroy();
    opt.signal?.throwIfAborted();
    if (timedOut) throw Error("UPSTREAM_TIMEOUT");
    if (e instanceof Error && ["PROXY_AUTH_FAILED", "UPSTREAM_TIMEOUT"].includes(e.message)) throw e;
    if (tunneled && e instanceof Error) throw e;
    throw Error("PROXY_CONNECT_FAILED");
  } finally {
    clearTimeout(timer);
    opt.signal?.removeEventListener("abort", abort);
  }
}
