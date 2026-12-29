import type { Cue } from "./index.js";
const code = /(?<![\p{L}\p{N}])(?:RJ|BJ|VJ)\d{6,10}(?![\p{L}\p{N}])/giu;
export function findCodes(s: string) {
  return [
    ...new Set(
      s
        .normalize("NFKC")
        .match(code)
        ?.map((x) => x.toUpperCase()),
    ),
  ];
}
export function identifyCode(s: string) {
  const codes = findCodes(s);
  return codes.length === 1 ? codes[0] : null;
}
export function cleanTitle(s: string) {
  return s
    .normalize("NFKC")
    .replace(/\.(flac|wav|mp3|m4a|ogg|opus|srt|vtt|lrc)$/i, "")
    .replace(code, "")
    .replace(
      /[\[【(]\s*(?:flac|wav|mp3|hi-res|lossless|\d+bit(?:\s*\d+(?:\.\d+)?khz)?)?\s*[\]】)]/gi,
      " ",
    )
    .replace(/^\s*(?:track\s*)?\d{1,3}[\s._-]+/i, "")
    .replace(/^[\s_-]+|[\s_-]+$/g, "")
    .replace(/\s+/g, " ");
}
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export function discNumber(s: string) {
  return (
    Number(s.normalize("NFKC").match(/(?:^|[ /_.-])(?:disc|cd|disk)[ _.-]*(\d{1,4})(?!\d)/i)?.[1]) || 1
  );
}
export function naturalOrder(a: string, b: string) {
  return discNumber(a) - discNumber(b) || collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
const ms = (s: string) =>
  Math.round(
    s
      .replace(",", ".")
      .split(":")
      .reduce((v, x) => v * 60 + Number(x), 0) * 1000,
  );
export function parseSubtitle(input: string, format: "lrc" | "vtt" | "srt"): Cue[] {
  if (input.length > 2_000_000) throw Error("SUBTITLE_LIMIT");
  const data = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"),
    result: Cue[] = [];
  if (format === "lrc") {
    const shift = Number(data.match(/\[offset:([+-]?\d{1,9})\]/i)?.[1] ?? 0);
    for (const line of data.split("\n")) {
      const re = /\[(\d{1,5}:[0-5]\d(?:\.\d{1,3})?)\]/g,
        text = line.replace(re, "").trim();
      if (text)
        for (const m of line.matchAll(re))
          result.push({ startMs: Math.max(0, ms(m[1]) + shift), endMs: 0, text });
    }
  } else
    for (const block of data.split(/\n[ \t]*\n+/)) {
      const lines = block.trim().split("\n");
      if (/^(NOTE|STYLE|REGION|WEBVTT)\b/.test(lines[0])) continue;
      if (!lines[0].includes("-->")) lines.shift();
      const match = lines
        .shift()
        ?.match(
          /^((?:\d{1,4}:)?\d\d:[0-5]\d[.,]\d{3})\s+-->\s+((?:\d{1,4}:)?\d\d:[0-5]\d[.,]\d{3})(?:\s|$)/,
        );
      const text = lines
        .join("\n")
        .replace(/<[^<>\n]*>/g, "")
        .trim();
      if (match && text && ms(match[2]) > ms(match[1]))
        result.push({
          startMs: ms(match[1]), endMs: ms(match[2]),
          text: format === "vtt"
            ? text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")
            : text,
        });
    }
  result.sort((a, b) => a.startMs - b.startMs);
  if (format === "lrc")
    for (let i = result.length - 1; i >= 0; i--) {
      const c = result[i],
        next = result[i + 1];
      c.endMs = next ? (next.startMs === c.startMs ? next.endMs : next.startMs) : c.startMs + 5000;
    }
  return result;
}
export const parseLrc = (s: string) => parseSubtitle(s, "lrc");
export const parseVtt = (s: string) => parseSubtitle(s, "vtt");
export const parseSrt = (s: string) => parseSubtitle(s, "srt");
