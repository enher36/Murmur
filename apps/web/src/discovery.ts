import type { DiscoverNode, DiscoverWork, Subtitle } from "@murmur/shared";
import type { Song } from "./player/engine";

export const relativePath = (path: string) => path.replace(/^\/api\/v1\//, "/");
export const searchLink = (kind: string, name: string) =>
  "#discover?" + new URLSearchParams({ q: "$" + kind + ":" + name + "$" });

const stem = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\.[^.]+$/, "").trim();

export interface Directory {
  folders: { title: string; dir: Directory }[];
  queue: Song[];
  all: Song[];
}

export function directory(w: DiscoverWork, nodes: DiscoverNode[]): Directory {
  const work = { id: "asmrone:" + w.id, title: w.title,
    vas: w.vas.map(name => ({ id: name, name })) };
  const audio = nodes.filter(n => n.type === "audio" && n.streamPath);
  const texts = nodes.filter(n => n.subtitlePath);
  const byName = new Map(audio.map(a => [stem(a.title), a]));
  const matches = new Map<DiscoverNode, Subtitle[]>();
  for (const text of texts) {
    const name = stem(text.title);
    const format = text.title.split(".").pop()?.toLowerCase();
    if (format !== "lrc" && format !== "vtt" && format !== "srt") continue;
    const base = name.replace(/[. _-](zh(-cn|-tw)?|chs|cht|ja|en|简体|繁体)$/i, "");
    const match = byName.get(name) ?? byName.get(base) ??
      byName.get(base.replace(/\.(mp3|wav|flac|m4a|ogg|opus)$/, "")) ??
      (audio.length === 1 && texts.length === 1 ? audio[0] : undefined);
    if (!match) continue;
    const list = matches.get(match) ?? [];
    list.push({ id: relativePath(text.subtitlePath!), format, lang: null, offsetMs: 0 });
    matches.set(match, list);
  }
  const queue: Song[] = [], all: Song[] = [], folders: Directory["folders"] = [];
  for (const n of nodes) {
    if (n.type === "folder") {
      const dir = directory(w, n.children);
      if (dir.all.length) folders.push({ title: n.title, dir });
      all.push(...dir.all);
    } else if (n.type === "audio" && n.streamPath) {
      const subtitles = matches.get(n) ?? [];
      const streamPath = relativePath(n.streamPath);
      const song: Song = {
        work, ephemeral: true, streamPath, coverPath: relativePath(w.coverPath),
        track: { id: streamPath, title: n.title, subtitles },
      };
      queue.push(song);
      all.push(song);
    }
  }
  return { folders, queue, all };
}
