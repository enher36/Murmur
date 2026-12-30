import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import ipaddr from "ipaddr.js";
import { proxyRequest, type ResolvedProxy } from "./proxy.js";
import type { ProxyScope } from "@murmur/shared";
export type RequestOptions = {
  scope?: ProxyScope;
  proxy?: ResolvedProxy | null;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  signal?: AbortSignal;
  privateOrigin?: string;
  timeout?: number;
  followRedirects?: boolean;
};
// ipaddr.js classifies the IPv4 benchmarking block as "reserved".
const fakeIpV4 = ipaddr.IPv4.parseCIDR("198.18.0.0/15");
const fakeIpV6 = ipaddr.IPv6.parseCIDR("2001:2::/48");
export function validateAddress(address: string, allowed = false, allowFakeIp = false) {
  const ip = ipaddr.process(address),
    range = ip.range();
  if (allowFakeIp && (ip instanceof ipaddr.IPv4 ? ip.match(fakeIpV4) : ip.match(fakeIpV6))) return;
  if (
    range === "unicast" &&
    (ip.kind() === "ipv4" || (ip.toByteArray()[0] & 224) === 32) &&
    !["168.63.129.16", "192.0.0.192"].includes(ip.toString())
  )
    return;
  if (ip.toString() === "fd00:ec2::254") throw Error("SSRF_BLOCKED");
  if (
    allowed &&
    ["private", "loopback", "uniqueLocal"].includes(range) &&
    ip.toString() !== "100.100.100.200"
  )
    return;
  throw Error("SSRF_BLOCKED");
}
export class SafeHttpClient {
  private allow: Set<string>;
  constructor(
    allowPrivateHosts: string[] = [],
    private allowedHttpsPorts: number[] = [],
    private allowFakeIp = false,
    private resolveProxy?: (scope: ProxyScope | undefined, url: URL, allowed: boolean) => ResolvedProxy | null,
    private lookupHost: (host: string) => Promise<{ address: string; family: number }[]> = (host) =>
      lookup(host, { all: true, verbatim: true }),
  ) {
    this.allow = new Set(allowPrivateHosts.map((x) => x.toLowerCase()));
  }
  allowsPort(url: URL, privateOrigin?: string) {
    const port = Number(url.port || 443);
    return (
      url.protocol === "https:" &&
      (port === 443 ||
        port === 8443 ||
        this.allowedHttpsPorts.includes(port) ||
        url.origin === privateOrigin)
    );
  }
  async request(input: string | URL, opt: RequestOptions = {}): Promise<http.IncomingMessage> {
    let url = new URL(input),
      method = opt.method ?? "GET",
      body = opt.body;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(opt.headers ?? {})) {
      if (/^(proxy-authorization|host|connection|transfer-encoding|content-length|upgrade)$/i.test(k))
        throw Error("INVALID_HEADER");
      headers[k.toLowerCase()] = v;
    }
    const origin = opt.privateOrigin ?? url.origin;
    let privateAllowed = true;
    for (let hop = 0; hop <= 3; hop++) {
      opt.signal?.throwIfAborted();
      const host = url.hostname.replace(/^\[|\]$/g, ""),
        secure = url.protocol === "https:",
        port = url.port || (secure ? "443" : "80");
      const allowed =
        privateAllowed && url.origin === origin && this.allow.has(url.hostname + ":" + port);
      if (
        url.username ||
        url.password ||
        (!secure && !(allowed && url.protocol === "http:")) ||
        (!allowed && !this.allowsPort(url, privateAllowed ? opt.privateOrigin : undefined)) ||
        /^(metadata|metadata\.google\.internal)\.?$/i.test(host)
      )
        throw Error("SSRF_BLOCKED");
      const proxy = opt.proxy === undefined ? this.resolveProxy?.(opt.scope, url, allowed) : opt.proxy;
      const through = proxy && !(proxy.bypassLocal && allowed);
      const literal = ipaddr.isValid(host);
      if (literal) validateAddress(host, allowed);
      if (!allowed && /(^|\.)(localhost|local|internal)\.?$/i.test(host)) throw Error("SSRF_BLOCKED");
      // Always validate local DNS answers before tunnelling (blocks e.g. 127.0.0.1.nip.io
      // even through a local SOCKS5/HTTP proxy), then forward the hostname to the proxy.
      const addresses = literal ? [{ address: host, family: host.includes(":") ? 6 : 4 }] : await this.lookupHost(host);
      if (!addresses.length) throw Error("NO_ADDRESS");
      const allowFakeIp = this.allowFakeIp && secure && !literal;
      for (const a of addresses) validateAddress(a.address, allowed, allowFakeIp);
      const a = addresses[0];
      const res = through
        ? await proxyRequest(proxy, url, opt, headers, method, body)
        : await new Promise<http.IncomingMessage>((resolve, reject) => {
            const req = (secure ? https : http).request(
              url,
              {
                method,
                headers: { ...headers, "accept-encoding": "identity" },
                agent: false,
                signal: opt.signal,
                family: a.family,
                lookup: (_host, _options, cb) => cb(null, a.address, a.family),
              },
              resolve,
            );
            req.setTimeout(opt.timeout ?? 30000, () => req.destroy(Error("UPSTREAM_TIMEOUT")));
            req.on("error", reject);
            req.end(body);
          });
      if (
        opt.followRedirects === false ||
        ![301, 302, 303, 307, 308].includes(res.statusCode!) ||
        !res.headers.location
      )
        return res;
      res.destroy();
      const next = new URL(res.headers.location, url);
      if (next.origin !== url.origin) {
        privateAllowed = false;
        if (method !== "GET" && method !== "HEAD") throw Error("UNSAFE_REDIRECT");
        for (const key of Object.keys(headers))
          if (!["range", "if-range", "accept", "if-match"].includes(key)) delete headers[key];
      }
      if (res.statusCode === 303 && method !== "HEAD") {
        method = "GET";
        body = undefined;
      }
      url = next;
    }
    throw Error("REDIRECT_LIMIT");
  }
}
export async function readText(res: http.IncomingMessage, max = 4 * 1024 * 1024) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const chunk of res) {
    n += chunk.length;
    if (n > max) throw Error("BODY_LIMIT");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
