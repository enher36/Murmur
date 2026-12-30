import { useEffect, useState } from "react";
import type { AsrJob, AsrStatus, TranscribeInput, TranslationStatus, WorkTranscribeResult } from "@murmur/shared";
import { api, all, notify, report } from "./api";
import { Action, Modal, Select, useData } from "./ui";
import { languages } from "./translation";
import type { Song } from "./player/engine";

export const speechLanguages: Record<string,string> = { "": "自动检测", ja:"日本語", zh:"中文", en:"English", ko:"한국어" };
export function SpeechLanguage({value,onChange}: {value:string; onChange:(v:string)=>void}) {
  return <Select aria-label="识别语言" value={value} onChange={onChange}>
    {Object.entries(speechLanguages).map(([code,label]) => <option key={code} value={code}>{label}</option>)}
    {value && !speechLanguages[value] && <option value={value}>{value}</option>}
  </Select>;
}

const setup = "请先在「管理 → 语音识别」配置并启用提供商。";
export function RecognitionForm({status,batch,submit}: {
  status:AsrStatus; batch?:boolean; submit:(options:TranscribeInput,force:boolean)=>Promise<void>;
}) {
  const {value:translation} = useData<TranslationStatus>("/translation/status");
  const [providerId, provider] = useState(status.defaultProviderId ?? status.providers[0].id);
  const [lang, language] = useState<string>();
  const [target, choose] = useState<string>();
  const [auto, translate] = useState(false);
  const [force, overwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const selected = status.providers.find(p => p.id === providerId)!;
  const current = lang ?? selected.language ?? "";
  const targetLang = target ?? translation?.defaultTargetLang;
  return <form className="stack provider-form" onSubmit={e => {
    e.preventDefault();
    setBusy(true);
    const autoTranslate = auto && !!translation?.configured;
    void submit({providerId, language:current || null, autoTranslate,
      ...(autoTranslate && {targetLang, translationProviderId:translation?.defaultProviderId ?? undefined})},
      force).catch(report).finally(() => setBusy(false));
  }}>
    <div className="row">识别语言<SpeechLanguage value={current} onChange={language}/>
      {status.providers.length > 1 && <Select aria-label="识别提供商" value={providerId} onChange={provider}>
        {status.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </Select>}
    </div>
    <div className="row">
      <label><input type="checkbox" disabled={!translation?.configured} checked={auto}
        onChange={e=>translate(e.target.checked)}/> 识别后自动翻译</label>
      {translation?.configured && <Select aria-label="目标语言" value={targetLang} onChange={choose}>
        {Object.entries(languages).map(([key,label])=><option key={key} value={key}>{label}</option>)}
        {targetLang && !languages[targetLang] && <option value={targetLang}>{targetLang}</option>}
      </Select>}
    </div>
    {batch && <label><input type="checkbox" checked={force} onChange={e=>overwrite(e.target.checked)}/> 覆盖已有字幕</label>}
    <button disabled={busy} className="primary">{batch ? "开始批量识别" : "AI 识别生成字幕"}</button>
  </form>;
}

const phases:Record<string,string> = {queued:"排队中…",running:"语音识别中…",translating:"自动翻译中…"};
export function Beacon({job}:{job:AsrJob}) {
  return <mark role="status"><i className="vm-beacon"/>{phases[job.state]}</mark>;
}

export function BatchDialog({status,close,submit}:{
  status:AsrStatus; close:()=>void; submit:(options:TranscribeInput,force:boolean)=>Promise<void>;
}) {
  return <Modal title="AI 批量识别字幕" close={close}>
    <RecognitionForm status={status} batch submit={submit}/>
  </Modal>;
}

export function useWorkRecognition(id:string, refresh:()=>void) {
  const {value:status,placeholder} = useData<AsrStatus>("/asr/status");
  const [receipt, setReceipt] = useState("");
  useEffect(()=>{
    if (receipt) {
      notify(receipt);
      setReceipt("");
    }
  },[receipt]);
  const [open, show] = useState(false);
  const [watch, monitor] = useState(false);
  const path = "/asr/jobs?workId=" + encodeURIComponent(id);
  const jobs = useData(path, ()=>all<AsrJob>(path), watch ? 1500 : 0);
  const active = new Map(jobs.value?.filter(j=>j.workId===id && phases[j.state]).map(j=>[j.trackId,j]));
  useEffect(()=>{
    if (!jobs.value) return;
    if (active.size) monitor(true);
    else if (watch) {
      monitor(false);
      refresh();
    }
  },[jobs.value]);
  useEffect(()=>{
    const started = (event:Event)=>{
      const next = (event as CustomEvent<AsrJob>).detail;
      if (next.workId !== id) return;
      jobs.set(previous=>[next,...(previous ?? []).filter(j=>j.id!==next.id)]);
      monitor(true);
      jobs.refresh();
    };
    window.addEventListener("asrStarted",started);
    return ()=>window.removeEventListener("asrStarted",started);
  },[id]);
  const button = !status ? placeholder : <>
    <button onClick={()=>status.configured ? show(true) : notify(setup)}>AI 识别字幕</button>
    {open && status && <BatchDialog status={status} close={()=>show(false)} submit={async(options,force)=>{
      const result = await api<WorkTranscribeResult>("/works/"+id+"/transcribe","POST",{...options,force});
      setReceipt("已入队 "+result.jobs.length+" 条，跳过 "+result.skipped+" 条");
      show(false);
      if (result.jobs.length) {
        jobs.set(result.jobs);
        monitor(true);
        jobs.refresh();
      }
    }}/>}
  </>;
  return {button,active};
}

export function enqueueSong(song:Song, options:TranscribeInput) {
  if (!song.ephemeral) return api<AsrJob>("/tracks/"+song.track.id+"/transcribe","POST",options);
  const params = new URLSearchParams(song.streamPath.split("?")[1]);
  return api<AsrJob>("/discover/asmrone/transcribe","POST",{
    ...options, sourceId: params.get("sourceId") ?? undefined, workId:params.get("workId"),hash:params.get("hash"),
  });
}

const errors:Record<string,string> = {
  FILE_TOO_LARGE:"音频文件超过当前转写接口大小限制", ASR_AUTH_FAILED:"识别接口认证失败，请检查密钥",
  ASR_NO_SPEECH:"未检测到有效语音", ASR_INVALID_RESPONSE:"识别接口返回的字幕格式无效",
  UPSTREAM_TIMEOUT:"识别接口响应超时", NOT_FOUND:"找不到音频文件",
  SSRF_BLOCKED:"服务器安全设置禁止访问该地址", ASR_UPSTREAM_ERROR:"识别服务暂时不可用",
};
export function generatedSource(job:AsrJob) {
  return job.ephemeralKey ? "/asr/jobs/"+job.id+"/cues" : job.subtitleId!;
}

export const latest = new WeakMap<Song,AsrJob>();
export function AsrControl({song,done,back}:{song:Song;done:(job:AsrJob)=>void;back?:()=>void}) {
  const {value,placeholder} = useData<AsrStatus>("/asr/status");
  const [job,setJob] = useState(()=>latest.get(song));
  const pending = job && phases[job.state];
  const poll = useData<AsrJob>(pending ? "/asr/jobs/"+job.id : "",undefined,1200);
  useEffect(()=>{
    const next = poll.value;
    if (!next || !pending || next.id!==job?.id) return;
    latest.set(song,next);
    setJob(next);
    if (next.state==="failed" || (next.state==="succeeded" && next.errorCode)) {
      report({code:next.errorCode || "ASR_FAILED", path:"/asr/jobs/"+next.id},
        next.state==="failed" ? "语音识别" : "字幕自动翻译");
    }
    if (next.state==="succeeded") {
      done(next);
    }
  },[poll.value]);
  if (job && pending) return <div className="row">
    <Beacon job={job}/>
    <Action run={async()=>{await api("/asr/jobs/"+job.id+"/cancel","POST",{}); poll.refresh();}}>取消</Action>
    {poll.placeholder}
  </div>;
  const previous = back && <button onClick={back}>返回字幕</button>;
  if (!value) return <>{previous}{placeholder}</>;
  if (!value.configured) return <>{previous}<p>{setup}</p></>;
  return <section className="grouped">
    {previous}
    <h2>{song.track.subtitles.length || job?.state==="succeeded" ? "重新识别字幕" : "此音轨暂无字幕"}</h2>
    {job?.state==="failed" && <p role="alert">{errors[job.errorCode ?? ""] ?? "语音识别失败，请检查提供商设置后重试"}</p>}
    {job?.state==="cancelled" && <p>已取消识别</p>}
    <RecognitionForm status={value} submit={async options=>{
      const next = await enqueueSong(song,options);
      latest.set(song,next);
      if (next.workId) window.dispatchEvent(new CustomEvent("asrStarted",{detail:next}));
      setJob(next);
    }}/>
  </section>;
}
