import { useState } from "react";
import type { AsrProvider as Provider, AsrProviders, AsrTest } from "@murmur/shared";
import { api, notify, report } from "./api";
import { Accordion, Action, Modal, Select, useData } from "./ui";
import { SpeechLanguage, speechLanguages } from "./AsrControl";

const path = "/admin/asr/providers";
const templates = [
  ["Groq Whisper", "https://api.groq.com/openai/v1", "whisper-large-v3-turbo", 25],
  ["OpenAI Whisper", "https://api.openai.com/v1", "whisper-1", 25],
  ["硅基流动 SenseVoice", "https://api.siliconflow.cn/v1", "FunAudioLLM/SenseVoiceSmall", 25],
  ["本地 faster-whisper", "http://127.0.0.1:8000/v1", "Systran/faster-whisper-large-v3", 200],
] as const;

export function ProviderForm({ provider: p, done, close }: {
  provider?: Provider; done: () => void; close: () => void;
}) {
  const [name, setName] = useState(p?.name ?? "");
  const [limit, setLimit] = useState(String((p?.maxFileBytes ?? 26214400) / 1048576));
  const [language, setLanguage] = useState(p?.language ?? "");
  const [baseUrl, setUrl] = useState(p?.baseUrl ?? "");
  const [model, setModel] = useState(p?.model ?? "");
  const [enabled, enable] = useState(p?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const apiKey = field("apiKey");
    if (p?.hasApiKey && !apiKey && p.baseUrl !== baseUrl &&
        !confirm("接口地址已更改，确认将原有密钥用于新地址？")) return;
    setBusy(true);
    try {
      await api(p ? path + "/" + p.id : path, p ? "PATCH" : "POST", {
        name, baseUrl, model, ...(apiKey && { apiKey }), language: language || null,
        maxFileBytes: Math.round(Number(limit) * 1048576), enabled, isDefault: enabled && data.has("isDefault"),
        responseFormat: field("responseFormat"), prompt: field("prompt") || null,
      });
      done();
      close();
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }
  return <Modal title={p ? "编辑语音识别提供商" : "新建语音识别提供商"} close={close}>
    <form className="stack provider-form" onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
      <div className="row">{templates.map(([name, url, model, mb]) =>
        <button type="button" key={name} onClick={() => {
          setName(name);
          setLimit(String(mb));
          setUrl(url);
          setModel(model);
        }}>{name}</button>)}</div>
      <label>提供商名称<input required value={name} onChange={e => setName(e.target.value)} /></label>
      <label>API Base URL<input required type="url" value={baseUrl} onChange={e => setUrl(e.target.value)}
        placeholder="https://api.openai.com/v1" /></label>
      <label>API Key<input name="apiKey" type="password" autoComplete="new-password"
        placeholder={p ? "已加密保存，留空不修改" : "本地服务可留空"} /></label>
      <label>模型名<input required value={model} onChange={e => setModel(e.target.value)} placeholder="whisper-1" /></label>
      <div>默认识别语言<SpeechLanguage value={language} onChange={setLanguage} /></div>
      <label>单文件上限 MB<input type="number" required min={1} max={512} step="any" value={limit} onChange={e => setLimit(e.target.value)} /></label>
      <div className="row">
        <label><input type="checkbox" role="switch" checked={enabled} onChange={e => enable(e.target.checked)} /> 启用</label>
        <label><input type="checkbox" role="switch" name="isDefault" disabled={!enabled} defaultChecked={p?.isDefault} /> 设为默认</label>
      </div>
      <Accordion title="高级参数">
        <div className="stack">
          <div>响应格式<Select aria-label="响应格式" name="responseFormat" defaultValue={p?.responseFormat ?? "verbose_json"}>
            {["verbose_json","vtt","srt","json"].map(f => <option key={f} value={f}>{f}</option>)}
          </Select></div>
          <label>识别提示词<textarea rows={4} name="prompt" defaultValue={p?.prompt ?? ""} /></label>
        </div>
      </Accordion>
      <button className="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</button>
    </form>
  </Modal>;
}

export function AsrAdmin() {
  const { value, refresh, placeholder } = useData<AsrProviders>(path);
  const [editing, edit] = useState<Provider | "new">();
  return <div className="grouped">
    <div className="row"><h2 className="grow">语音识别</h2>
      <button className="primary" onClick={() => edit("new")}>新建提供商</button>
    </div>
    {placeholder}
    {value?.items.length === 0 && <p>添加并启用提供商后，即可在播放器中识别字幕。</p>}
    {value?.items.map(p => {
      const url = path + "/" + p.id;
      return <section className="block-card provider" key={p.id}>
        <div className="row"><strong>{p.name}</strong>
          <mark data-state={p.enabled ? "succeeded" : undefined}>{p.enabled ? "已启用" : "已停用"}</mark>
          {p.isDefault && <mark className="default-provider">默认</mark>}
        </div>
        <p className="tabular-nums">{p.model} · {speechLanguages[p.language ?? ""] ?? p.language} · {p.responseFormat} · {p.maxFileBytes / 1048576} MB</p>
        <div className="row">
          <Action run={async () => {
            const test = await api<AsrTest>(url + "/test", "POST", {});
            notify("连接成功 · " + test.latencyMs + " ms · " + test.model);
          }}>测试连接</Action>
          <Action disabled={!p.enabled || p.isDefault} run={async () => {
            await api(url, "PATCH", { isDefault: true });
            refresh();
          }}>设为默认</Action>
          <button onClick={() => edit(p)}>编辑</button>
          <Action run={async () => {
            if (!confirm("确认删除提供商「" + p.name + "」？")) return;
            await api(url, "DELETE");
            refresh();
          }}>删除</Action>
        </div>
      </section>;
    })}
    {editing && <ProviderForm provider={editing === "new" ? undefined : editing} done={refresh} close={() => edit(undefined)} />}
  </div>;
}
