import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { AsrJob, AsrStatus, Cues } from "@murmur/shared";
import { AsrAdmin, ProviderForm } from "../src/AsrAdmin";
import { BatchDialog, enqueueSong, generatedSource, latest } from "../src/AsrControl";
import { requestTranslation, CueText } from "../src/player/Translation";
import type { Song } from "../src/player/engine";
import { Transcript } from "../src/player/Panel";
import { api } from "../src/api";

const status:AsrStatus = {configured:true,defaultProviderId:"p",providers:["p","q"].map(id=>({
  id,name:id,model:"whisper",isDefault:id==="p",maxFileBytes:26214400,language:null,
}))};
vi.mock("../src/player/engine",()=>({player:{audio:{currentTime:1}}}));
vi.mock("../src/ui",async importOriginal=>({
  ...await importOriginal<typeof import("../src/ui")>(),
  useData:(path:string)=>({value:path==="/asr/status" ? status : path==="/translation/status"
    ? {configured:true,defaultTargetLang:"zh-CN",providers:[]} : path.endsWith("/cues")
    ? {cues:[{text:path,startMs:0,endMs:2000}]} : path==="/admin/asr/providers" ? {items:status.providers} : undefined}),
}));
afterEach(()=>vi.unstubAllGlobals());

it("renders the provider list, templates and work dialog with custom controls",()=>{
  const admin = render(<AsrAdmin/>);
  const form = render(<ProviderForm done={vi.fn()} close={vi.fn()}/>);
  const batch = render(<BatchDialog status={status} close={vi.fn()} submit={vi.fn()}/>);
  expect(admin).toContain("测试连接");
  expect(admin).toContain("25 MB");
  expect(form).toContain("Groq Whisper");
  expect(form).toContain("响应格式");
  expect(batch).toContain("覆盖已有字幕");
  expect(batch.match(/role="combobox"/g)).toHaveLength(3);
  expect(admin+form+batch).not.toContain("<select");
});

it.each([false,true])("requests automatic translation and reads generated bilingual cues (online=%s)",async online=>{
  const song = {ephemeral:online,streamPath:"/discover/asmrone/stream?workId=12&hash=12%2Fa",
    track:{id:"t",subtitles:[]}} as unknown as Song;
  const html = render(<Transcript song={song} visible/>);
  expect(html).toContain("AI 识别生成字幕");
  expect(html).toContain("识别后自动翻译");
  expect(html).not.toContain("<select");
  const options = {autoTranslate:true,targetLang:"zh-TW",language:null};
  const fetch = vi.fn(async (_url:string,_init:RequestInit)=>Response.json({id:"j",state:"queued"}))
    .mockResolvedValueOnce(Response.json({id:"j",state:"queued"}))
    .mockResolvedValueOnce(Response.json({id:"j",state:"succeeded",subtitleId:online?null:"s",ephemeralKey:online?"asmrone:12:12/a":null}))
    .mockResolvedValueOnce(Response.json({cues:[{text:"雨"}]}))
    .mockResolvedValueOnce(Response.json({cues:[{translation:"下雨"}]}));
  vi.stubGlobal("fetch",fetch);
  const job = await enqueueSong(song,options);
  const done = await api<AsrJob>("/asr/jobs/"+job.id);
  expect(done.state).toBe("succeeded");
  const id = generatedSource(done);
  const original = await api<Cues>(online?id:"/subtitles/"+id+"/cues");
  const result = await requestTranslation(id,online,{cacheOnly:true,targetLang:options.targetLang},new AbortController().signal);
  const base = online?"/asr/jobs/j":"/subtitles/s";
  latest.set(song,done);
  const loaded = render(<Transcript song={song} visible/>);
  expect(loaded).toContain(base+"/cues");
  expect(loaded).toContain('aria-current="true"');
  expect(loaded).toContain("翻译字幕");
  expect(fetch.mock.calls.map(([url])=>url.slice(7))).toEqual([
    online?"/discover/asmrone/transcribe":"/tracks/t/transcribe","/asr/jobs/j",base+"/cues",base+"/translate",
  ]);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual(online?{...options,workId:"12",hash:"12/a"}:options);
  expect(JSON.parse(String(fetch.mock.calls[3][1].body))).toEqual({cacheOnly:true,targetLang:"zh-TW"});
  expect(render(<CueText mode="双语" text={original.cues[0].text} translation={result.cues?.[0].translation}/>)).toBe("下雨<small>雨</small>");
});
