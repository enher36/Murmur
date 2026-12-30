import { setTimeout as sleep } from "node:timers/promises";
import type { TranslationProvider } from "@murmur/shared";
import { readText, type SafeHttpClient } from "../security/ssrf.js";

export function endpoint(p: Pick<TranslationProvider, "baseUrl" | "protocol">) {
  const url = new URL(p.baseUrl);
  const suffix = p.protocol === "openai" ? "/chat/completions" : "/messages";
  const path = url.pathname.replace(/\/+$/, "");
  const versioned = /\/(?:v\d+[a-z0-9-]*|openai)$/.test(path);
  url.pathname = path.endsWith(suffix) ? path : path + (versioned ? "" : "/v1") + suffix;
  return url;
}

function retryDelay(header: string | undefined, attempt: number) {
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  return 500 * 2 ** attempt;
}

export async function complete(
  http: SafeHttpClient,
  p: TranslationProvider,
  key: string,
  system: string,
  content: string,
  signal: AbortSignal,
) {
  const anthropic = p.protocol === "anthropic";
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (anthropic) {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else headers.Authorization = "Bearer " + key;
  const user = { role: "user", content };
  const body = JSON.stringify({
    model: p.model,
    temperature: p.temperature,
    ...(anthropic
      ? { max_tokens: 4096, system, messages: [user] }
      : { messages: [{ role: "system", content: system }, user] }),
  });
  for (let attempt = 0; ; attempt++) {
    let delay = retryDelay(undefined, attempt);
    const timeout = AbortSignal.timeout(60000);
    try {
      const res = await http.request(endpoint(p), { scope: "translation",
        method: "POST",
        headers,
        body,
        signal: AbortSignal.any([signal, timeout]),
        followRedirects: false,
        timeout: 65000,
      });
      const status = res.statusCode!;
      if (status >= 200 && status < 300) {
        const data = JSON.parse(await readText(res));
        const parts = anthropic ? data.content : data.choices?.[0]?.message?.content;
        const text =
          !anthropic && typeof parts === "string"
            ? parts
            : Array.isArray(parts)
              ? parts
                  .filter((b) => typeof b?.text === "string" && (!anthropic || b.type === "text"))
                  .map((b) => b.text)
                  .join("")
              : "";
        if (!text.trim() || text.includes(key)) throw Error("TRANSLATION_INVALID_RESPONSE");
        return text as string;
      }
      res.destroy();
      if (status === 401 || status === 403) throw Error("TRANSLATION_AUTH_FAILED");
      if (status !== 429 && status < 500) throw Error("TRANSLATION_UPSTREAM_ERROR");
      delay = retryDelay(res.headers["retry-after"], attempt);
      if (attempt === 2 || delay > 60000)
        throw Error(status === 429 ? "RATE_LIMITED" : "TRANSLATION_UPSTREAM_ERROR");
    } catch (e) {
      signal.throwIfAborted();
      const message = e instanceof Error ? e.message : "";
      if (
        timeout.aborted ||
        message === "UPSTREAM_TIMEOUT" ||
        (e as NodeJS.ErrnoException)?.code === "ETIMEDOUT"
      ) {
        if (attempt === 2) throw Error("UPSTREAM_TIMEOUT");
      } else if (
        [
          "TRANSLATION_AUTH_FAILED",
          "TRANSLATION_UPSTREAM_ERROR",
          "RATE_LIMITED",
          "TRANSLATION_INVALID_RESPONSE",
          "SSRF_BLOCKED",
        ].includes(message)
      )
        throw Error(message);
      else
        throw Error(
          e instanceof SyntaxError ? "TRANSLATION_INVALID_RESPONSE" : "TRANSLATION_UPSTREAM_ERROR",
        );
    }
    await sleep(delay, undefined, { signal });
  }
}
