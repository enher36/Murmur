import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { parseSubtitle, type AsrProvider } from "@murmur/shared";
import { readText, type SafeHttpClient } from "../security/ssrf.js";
import { cleanAsrCues } from "./cleaner.js";

export function asrEndpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  let path = url.pathname.replace(/\/+$/, "");
  if (!/\/audio\/transcriptions$/i.test(path)) {
    if (!/\/(?:v\d+[a-z0-9-]*|openai)$/i.test(path)) path += "/v1";
    path += "/audio/transcriptions";
  }
  url.pathname = path;
  return url;
}

export function buildTestWav() {
  const wav = Buffer.alloc(44 + 9600);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

const types: Record<string, string> = {
  wav: "audio/wav", mp3: "audio/mpeg", mpeg: "audio/mpeg", mpga: "audio/mpeg",
  mp4: "audio/mp4", m4a: "audio/mp4", webm: "audio/webm", ogg: "audio/ogg",
  opus: "audio/ogg", flac: "audio/flac", aac: "audio/aac", wma: "audio/x-ms-wma",
};
function multipart(p: AsrProvider, audio: Buffer, filename: string) {
  const boundary = "murmur-" + randomUUID();
  const fields = [["model", p.model], ["response_format", p.responseFormat]];
  if (p.language) fields.push(["language", p.language]);
  if (p.prompt) fields.push(["prompt", p.prompt]);
  if (p.responseFormat === "verbose_json") fields.push(["timestamp_granularities[]", "segment"]);
  const prefix = "--" + boundary + '\r\nContent-Disposition: form-data; name="';
  const ext = extname(filename).slice(1).toLowerCase();
  const known = Object.hasOwn(types, ext);
  const header = fields.map(([k, v]) => prefix + k + '"\r\n\r\n' + v + "\r\n").join("") +
    prefix + 'file"; filename="audio.' + (known ? ext : "bin") + '"\r\nContent-Type: ' +
    (known ? types[ext] : "application/octet-stream") + "\r\n\r\n";
  return {
    contentType: "multipart/form-data; boundary=" + boundary,
    body: Buffer.concat([Buffer.from(header), audio, Buffer.from("\r\n--" + boundary + "--\r\n")]),
  };
}

const response = z.object({
  language: z.string().trim().min(1).nullish(),
  duration: z.number().positive().nullish(),
  text: z.string().optional(),
  segments: z.array(z.object({
    start: z.number(), end: z.number(), text: z.string(), no_speech_prob: z.number().optional(),
  })).nullish(),
});
function decode(raw: string, durationMs?: number, probe = false) {
  try {
    const data = raw.trim();
    if (data.startsWith("{")) {
      const r = response.parse(JSON.parse(data));
      if (!probe && !r.segments && r.text === undefined) throw Error();
      // Text-only models supply no timing. Use one cue covering the known duration.
      const segments = r.segments?.length ? r.segments : [{
        start: 0, end: r.duration ?? ((durationMs || 5000) / 1000), text: r.text ?? "",
      }];
      return { cues: cleanAsrCues(segments), language: r.language };
    }
    const vtt = data.startsWith("WEBVTT");
    const parsed = parseSubtitle(data, vtt ? "vtt" : "srt");
    if (!parsed.length && data && !vtt) throw Error();
    return { cues: cleanAsrCues(parsed), language: null };
  } catch {
    throw Error("ASR_INVALID_RESPONSE");
  }
}

export class AsrClient {
  constructor(private http: SafeHttpClient) {}

  async transcribe(p: AsrProvider, key: string, audio: Buffer, filename: string,
                   signal: AbortSignal, durationMs?: number, probe = false) {
    if (audio.length > p.maxFileBytes) throw Error("FILE_TOO_LARGE");
    const { contentType, body } = multipart(p, audio, filename);
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      const deadline = AbortSignal.timeout(180000);
      try {
        const res = await this.http.request(asrEndpoint(p.baseUrl), { scope: "asr",
          method: "POST", body, signal: AbortSignal.any([signal, deadline]),
          timeout: 180000, followRedirects: false,
          headers: {
            "content-type": contentType,
            ...(key ? { authorization: "Bearer " + key } : {}),
          },
        });
        const status = res.statusCode!;
        if (status === 200) return decode(await readText(res, 16 * 1024 * 1024), durationMs, probe);
        res.destroy();
        if (status === 401 || status === 403) throw Error("ASR_AUTH_FAILED");
        if (status === 413) throw Error("FILE_TOO_LARGE");
        if (status === 429 || status >= 500) throw Error("ASR_RETRY");
        throw Error("ASR_UPSTREAM_ERROR");
      } catch (error) {
        signal.throwIfAborted();
        const code = error instanceof Error ? error.message : "";
        if (["ASR_AUTH_FAILED", "FILE_TOO_LARGE", "ASR_INVALID_RESPONSE", "SSRF_BLOCKED"].includes(code))
          throw Error(code);
        const timeout = deadline.aborted || code === "UPSTREAM_TIMEOUT" || (error as NodeJS.ErrnoException)?.code === "ETIMEDOUT";
        if (attempt >= 2 || (!timeout && code !== "ASR_RETRY"))
          throw Error(timeout ? "UPSTREAM_TIMEOUT" : "ASR_UPSTREAM_ERROR");
        await sleep(250 * 2 ** attempt, undefined, { signal });
      }
    }
  }
}
