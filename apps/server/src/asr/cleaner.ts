import type { Cue } from "@murmur/shared";

export type Segment = {
  text: string;
  no_speech_prob?: number;
} & ({ start: number; end: number } | { startMs: number; endMs: number });

const hallucination = /^(?:ご視聴ありがとうございました|チャンネル登録(?:を?お願いします)?|高評価(?:を?お願いします)?|字幕作成|thank(?:s| you) for watching|subtitles by|mbc 뉴스)[\s.!?。！？…]*$/i;

export function cleanAsrCues(segments: Segment[]): Cue[] {
  const cues: Cue[] = [];
  for (const s of segments) {
    const text = s.text.replace(/\r\n?/g, "\n").replace(/\n[ \t\n]+/g, "\n").trim();
    if (!text || hallucination.test(text)) continue;
    const startMs = Math.max(0, Math.round("start" in s ? s.start * 1000 : s.startMs));
    const endMs = Math.round("end" in s ? s.end * 1000 : s.endMs);
    if (!(endMs > startMs && endMs < 36000000000)) continue;
    if ((s.no_speech_prob ?? 0) > 0.85 &&
        (endMs - startMs < 500 || text.length <= 4 || /(.{1,16})\1{2,}/u.test(text))) continue;
    cues.push({ startMs, endMs, text });
  }
  return cues.sort((a, b) => a.startMs - b.startMs).filter(({ text }, i, all) =>
    text.length > 60 || text !== all[i - 1]?.text || text !== all[i - 2]?.text,
  );
}

function timestamp(ms: number) {
  const fields = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60];
  return fields.map((n) => String(n).padStart(2, "0")).join(":") + "." + String(ms % 1000).padStart(3, "0");
}

export function formatWebVtt(cues: Cue[]) {
  return "WEBVTT\n\n" + cues.map(({ startMs, endMs, text }) =>
    timestamp(startMs) + " --> " + timestamp(endMs) + "\n" +
    text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;") + "\n\n",
  ).join("");
}
