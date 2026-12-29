import { useState } from "react";
import type { TranslationProvider as Provider, TranslationProviders, TranslationTest } from "@murmur/shared";
import { api, notify, report } from "./api";
import { Accordion, Action, Modal, Select, useData } from "./ui";
import { languages } from "./translation";

const path = "/admin/translation/providers";
const templates = [
  ["OpenAI", "https://api.openai.com/v1", "gpt-4o-mini"],
  ["DeepSeek", "https://api.deepseek.com", "deepseek-chat"],
  ["Anthropic", "https://api.anthropic.com", "claude-3-5-haiku-latest"],
  ["OpenRouter", "https://openrouter.ai/api/v1", "openai/gpt-4o-mini"],
  ["本地 Ollama", "http://localhost:11434/v1", "qwen2.5"],
] as const;

export function ProviderForm({ provider: p, done, close }: {
  provider?: Provider; done: () => void; close: () => void;
}) {
  const [protocol, setProtocol] = useState<string>(p?.protocol ?? "openai");
  const [baseUrl, setUrl] = useState(p?.baseUrl ?? "");
  const [model, setModel] = useState(p?.model ?? "");
  const [enabled, enable] = useState(p?.enabled ?? true);
  const [busy, setBusy] = useState(false);
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const apiKey = field("apiKey");
    if (p && !apiKey && p.baseUrl !== baseUrl &&
        !confirm("接口地址已更改，确认将原有密钥用于新地址？")) return;
    setBusy(true);
    try {
      await api(p ? path + "/" + p.id : path, p ? "PATCH" : "POST", {
        name: field("name"), protocol, baseUrl, model, ...(apiKey && { apiKey }),
        targetLang: field("targetLang"), enabled, isDefault: enabled && data.has("isDefault"),
        batchSize: Number(field("batchSize")), temperature: Number(field("temperature")),
        systemPrompt: field("systemPrompt") || null,
      });
      done();
      close();
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }
  return <Modal title={p ? "编辑翻译提供商" : "新建翻译提供商"} close={close}>
    <form className="stack provider-form" onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
      <div className="row">{templates.map(([name, url, model]) =>
        <button type="button" key={name} onClick={() => {
          setProtocol(name === "Anthropic" ? "anthropic" : "openai");
          setUrl(url);
          setModel(model);
        }}>{name}</button>)}</div>
      <label>提供商名称<input name="name" required defaultValue={p?.name} placeholder="例如 DeepSeek" /></label>
      <div>协议类型<Select aria-label="协议类型" value={protocol} onChange={setProtocol}>
        <option value="openai">OpenAI 兼容协议 (Chat Completions)</option>
        <option value="anthropic">Anthropic 协议 (Messages API)</option>
      </Select></div>
      <label>API Base URL<input required type="url" value={baseUrl} onChange={e => setUrl(e.target.value)}
        placeholder="https://api.openai.com/v1" /></label>
      <label>API Key<input required={!p} name="apiKey" type="password" autoComplete="new-password"
        placeholder={p ? "已加密保存，留空不修改" : "输入 API Key"} /></label>
      <label>模型名<input required value={model} onChange={e => setModel(e.target.value)} placeholder="gpt-4o-mini" /></label>
      <div>默认目标语言<Select aria-label="默认目标语言" name="targetLang" defaultValue={p?.targetLang}>
        {Object.entries(languages).map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
        {p && !languages[p.targetLang] && <option value={p.targetLang}>{p.targetLang}</option>}
      </Select></div>
      <div className="row">
        <label><input type="checkbox" role="switch" checked={enabled} onChange={e => enable(e.target.checked)} /> 启用</label>
        <label><input type="checkbox" name="isDefault" disabled={!enabled} defaultChecked={p?.isDefault} /> 设为默认</label>
      </div>
      <Accordion title="高级参数">
        <div className="stack">
          <label>批量句数<input type="number" name="batchSize" required min={1} max={100} defaultValue={p?.batchSize ?? 35} /></label>
          <label>温度<input type="number" name="temperature" required min={0} max={2} step="any" defaultValue={p?.temperature ?? 0.2} /></label>
          <label>ASMR 系统提示词<textarea rows={4} name="systemPrompt" defaultValue={p?.systemPrompt ?? ""} placeholder="留空使用内置提示词" /></label>
        </div>
      </Accordion>
      <button className="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</button>
    </form>
  </Modal>;
}

export function TranslationAdmin() {
  const { value, refresh, placeholder } = useData<TranslationProviders>(path);
  const [editing, edit] = useState<Provider | "new">();
  return <div className="grouped">
    <div className="row"><h2 className="grow">字幕翻译</h2>
      <button className="primary" onClick={() => edit("new")}>新建提供商</button>
    </div>
    {placeholder}
    {value?.items.length === 0 && <p>添加并启用提供商后，即可在播放器中翻译字幕。</p>}
    {value?.items.map(p => {
      const url = path + "/" + p.id;
      const base = new URL(p.baseUrl);
      return <section className="block-card provider" key={p.id}>
        <div className="row"><strong>{p.name}</strong>
          <mark>{p.protocol === "openai" ? "OpenAI 兼容" : "Anthropic"}</mark>
          <mark data-state={p.enabled ? "succeeded" : undefined}>{p.enabled ? "已启用" : "已停用"}</mark>
          {p.isDefault && <mark className="default-provider">默认</mark>}
        </div>
        <p>{p.model} · {languages[p.targetLang] ?? p.targetLang} · {base.origin}{base.pathname !== "/" && "/…"}</p>
        <div className="row">
          <Action run={async () => {
            const test = await api<TranslationTest>(url + "/test", "POST", {});
            notify(test.latencyMs + " ms · おやすみなさい → " + test.sampleOutput);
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
