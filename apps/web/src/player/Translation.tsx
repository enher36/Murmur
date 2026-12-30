import { preview } from "../preview/options";
import { useEffect, useRef, useState } from "react";
import type { TranslateInput, TranslationResult, TranslationStatus } from "@murmur/shared";
import { api, report } from "../api";
import { SegmentedTabs, Select, useData } from "../ui";
import { languages } from "../translation";

const modes = ["双语", "仅译文", "仅原文"];
const preference = "subtitleDisplayMode";

export function requestTranslation(id: string, online: boolean, options: TranslateInput, signal: AbortSignal) {
  if (online && /^\/asr\/jobs\/[^/]+\/cues$/.test(id))
    return api<TranslationResult>(id.replace(/cues$/, "translate"), "POST", options, undefined, signal);
  const params = new URLSearchParams(id.split("?")[1]);
  return api<TranslationResult>(
    online ? "/discover/asmrone/subtitle/translate" : "/subtitles/" + encodeURIComponent(id) + "/translate",
    "POST",
    online ? { ...options, sourceId: params.get("sourceId") ?? undefined, workId: params.get("workId"), hash: params.get("hash") } : options,
    undefined, signal,
  );
}

export function CueText({ text, translation, mode }: { text: string; translation?: string; mode: string }) {
  if (!translation || mode === "仅原文") return <>{text}</>;
  return <>{translation}{mode === "双语" && <small>{text}</small>}</>;
}

export function useTranslation(id: string, online: boolean, revision?: string) {
  const { value: status, placeholder } = useData<TranslationStatus>(id ? "/translation/status" : "");
  const [language, chooseLanguage] = useState<string>();
  const [provider, chooseProvider] = useState<string>();
  const [mode, setMode] = useState(() => {
    const saved = !preview && typeof window !== "undefined" && localStorage.getItem(preference);
    return saved && modes.includes(saved) ? saved : modes[0];
  });
  const targetLang = language ?? status?.defaultTargetLang;
  const providerId = provider ?? status?.defaultProviderId ?? undefined;
  const [cues, setCues] = useState<TranslationResult["cues"]>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  async function translate(cacheOnly: boolean) {
    active.current?.abort();
    const controller = active.current = new AbortController();
    const { signal } = controller;
    setBusy(!cacheOnly);
    try {
      const result = await requestTranslation(id, online, {
        targetLang, providerId, ...(cacheOnly ? { cacheOnly: true } : cues ? { force: true } : {}),
      }, signal);
      if (!signal.aborted) setCues(result.cues);
    } catch (error) {
      if (!signal.aborted && !cacheOnly) report(error, "字幕翻译");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    setCues(null);
    if (status?.configured && id) void translate(true);
    return () => active.current?.abort();
  }, [id, online, status, targetLang, providerId, revision]);

  const toolbar = !status ? placeholder : !status.configured ?
    <p>请管理员先在「管理 → 字幕翻译」配置并启用提供商。</p> :
    <div className="row translation-bar">
      <Select aria-label="翻译目标语言" value={targetLang} onChange={chooseLanguage}>
        {Object.entries(languages).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
        {targetLang && !languages[targetLang] && <option value={targetLang}>{targetLang}</option>}
      </Select>
      {status.providers.length > 1 &&
        <Select aria-label="翻译提供商" value={providerId} onChange={chooseProvider}>
          {status.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>}
      <button disabled={busy} aria-busy={busy} onClick={() => void translate(false)}>
        {busy ? "翻译中…" : cues ? "重新翻译" : "翻译字幕"}
      </button>
      {cues && <SegmentedTabs label="字幕显示模式" items={modes} value={mode} onChange={next => {
        setMode(next);
        if (!preview) localStorage.setItem(preference, next);
      }} />}
    </div>;
  return { toolbar, mode, cues, restore(target: string | null, provider: string | null) {
    chooseLanguage(target ?? undefined);
    chooseProvider(provider ?? undefined);
    setMode("双语");
  } };
}
