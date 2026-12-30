import { Select } from "./ui";
import { useState } from "react";
import type { Source, Scan, Probe, OAuthStart } from "@murmur/shared";
import { api, all, notify, report, base } from "./api";
import { Modal, Action, useData } from "./ui";

const kinds = { asmrone: "ASMR.one 在线源", local: "本地目录", openlist: "OpenList / AList", webdav: "WebDAV", onedrive: "OneDrive 网盘" };
export function onlineConfig(f: FormData) {
  const read = (key: string) => String(f.get(key) ?? "").trim();
  const list = (key: string) => read(key).split(/[,，\r\n]+/).map(s => s.trim()).filter(Boolean);
  const codes = [...new Set(list("codes").map(s => s.toUpperCase()))];
  if (codes.some(code => !/^RJ\d{6,10}$/.test(code))) throw Error("请输入有效的 RJ 编号");
  const baseUrls = list("baseUrls");
  for (const value of baseUrls) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw Error("镜像须为不含凭据的 HTTPS 地址");
  }
  const maxWorks = Number(read("maxWorks") || 20);
  if (!Number.isInteger(maxWorks) || maxWorks < 1 || maxWorks > 100) throw Error("最大拉取作品数应为 1–100");
  return { codes, query: read("query") || undefined, maxWorks,
    subtitleOnly: f.has("subtitleOnly"), baseUrls: baseUrls.length ? baseUrls : undefined };
}

export function SourceForm({
  code,
  source,
  close,
  done,
}: {
  code?: string;
  source?: Source;
  close: () => void;
  done: () => void;
}) {
  const [kind, choose] = useState(source?.kind ?? "asmrone");
  const [token, mode] = useState(false);
  const remote = kind === "asmrone", cfg = source?.config;
  const drive = kind === "onedrive",
    local = kind === "local",
    open = kind === "openlist";
  const secretKey = open ? "token" : "bearer";
  const field = (name: string, label: string, type = "text", required = !source, initial = "") => (
    <label key={name}>
      {label}
      <input
        name={name}
        type={type}
        defaultValue={initial}
        required={required}
        autoComplete={type === "password" ? "new-password" : "off"}
      />
    </label>
  );
  async function save(form: HTMLFormElement) {
    const f = new FormData(form);
    const read = (s: string) => String(f.get(s) ?? "");
    const subset = (keys: string[]) =>
      Object.fromEntries(keys.filter((k) => read(k)).map((k) => [k, read(k)]));
    const credentials = subset(["username", "password", "token", "bearer", "directoryPassword"]);
    const config = {
      ...subset(["url", "tenant", "clientId", "driveId", "redirectUri"]),
      ...(remote ? onlineConfig(f) : {}),
      titleSearch: f.has("titleSearch"),
      autoSubtitles: f.has("autoSubtitles"),
      autoScrape: f.has("autoScrape"),
      online: f.has("online"),
    };
    const body = {
      ...(source && remote ? { clearOptions: ["query", "baseUrls"].filter(key => !read(key).trim()) } : {}),
      kind,
      name: read("name"),
      delivery: read("delivery"),
      config,
      root: source && !read("root") ? undefined : read("root"),
      credentials: Object.keys(credentials).length ? credentials : undefined,
    };
    await api("/sources" + (source ? "/" + source.id : ""), source ? "PATCH" : "POST", body);
    done();
    close();
  }
  return (
    <Modal title={source ? "编辑存储源" : "添加源"} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save(e.currentTarget).catch(report);
        }}
      >
        {!source && <div className="source-types" role="group" aria-label="来源类型">
          {Object.entries(kinds).map(([key,label]) =>
            <button key={key} type="button" aria-pressed={kind===key} onClick={()=>choose(key)}>{label}</button>)}
        </div>}
        {field("name", "显示名称", "text", true, source?.name ?? (code ? "ASMR.one · " + code : ""))}
        {source && !remote && (
          <p>
            未回传的路径和连接参数留空即保留。填写任一凭据会替换整组凭据，变更连接地址时请重新填写凭据。
          </p>
        )}
        <div key={kind} className="stack">
          {remote ? <>
            <label>RJ 编号列表
              <textarea name="codes" placeholder="RJ243448, RJ416816" defaultValue={cfg?.codes?.join("\n") ?? code} />
            </label>
            <label>搜索条件（可选）
              <input name="query" placeholder="$va:加藤英美里$ 或关键词" defaultValue={cfg?.query} />
            </label>
            <small>填写编号时优先使用编号。两项留空时拉取最新作品。</small>
            <label>最大拉取作品数
              <input name="maxWorks" type="number" min={1} max={100} required defaultValue={cfg?.maxWorks ?? 20} />
            </label>
            <label><input type="checkbox" name="subtitleOnly" defaultChecked={cfg?.subtitleOnly} /> 仅包含带字幕作品</label>
            <label>自定义镜像列表（可选）
              <input name="baseUrls" placeholder="逗号分隔 HTTPS 地址，留空使用默认四镜像" defaultValue={cfg?.baseUrls?.join(", ")} />
            </label>
          </> : <>
          {drive ? (
            <>
              {["tenant", "clientId", "driveId"].map((k) => field(k, k))}
              {field(
                "redirectUri",
                "OAuth 回调地址",
                "url",
                !source,
                source ? "" : (base || location.origin) + "/api/v1/oauth/callback",
              )}
            </>
          ) : (
            !local && field("url", "服务 URL", "url")
          )}
          {field(
            "root",
            drive ? "rootItemId" : local ? "本地绝对路径" : "根目录",
            "text",
            !source && kind !== "webdav",
            !source && open ? "/" : "",
          )}
          {!local && !drive && (
            <>
              <Select
                aria-label="认证方式"
                value={token ? "token" : "password"}
                onChange={(value) => mode(value === "token")}
              >
                <option value="password">用户名和密码</option>
                <option value="token">{secretKey}</option>
              </Select>
              {token ? (
                field(secretKey, secretKey, "password")
              ) : (
                <>
                  {field("username", "用户名", "text", false)}
                  {field("password", "密码", "password", false)}
                </>
              )}
              {open && field("directoryPassword", "目录密码", "password", false)}
            </>
          )}
          </>}
        </div>
        <Select name="delivery" aria-label="传输策略" key={kind} defaultValue={source?.delivery ?? (remote ? "proxy" : "auto")}>
          <option value="auto">自动传输</option>
          <option value="proxy">代理</option>
          <option value="redirect">重定向</option>
        </Select>
        <div className="row">
          <label>
            <input
              type="checkbox"
              name="autoScrape"
              key={kind}
              defaultChecked={source ? !!cfg?.autoScrape : remote}
            />{" "}
            自动刮削
          </label>
          <label>
            <input
              type="checkbox"
              name="online"
              defaultChecked={source?.config?.online !== false}
            />{" "}
            在线刮削
          </label>
        </div>
        <label><input type="checkbox" name="titleSearch" defaultChecked={cfg?.titleSearch} /> 允许无 RJ 号时按标题搜索候选（仅进入审核队列）</label>
        <label><input type="checkbox" name="autoSubtitles" defaultChecked={cfg?.autoSubtitles !== false} /> 自动补全云端字幕</label>
        <button className="primary">保存存储源</button>
      </form>
    </Modal>
  );
}
function ScanStatus({ id, done }: { id: string; done: () => void }) {
  const [running, set] = useState(true);
  const path = "/scans/" + id;
  const {
    value: s,
    placeholder,
    refresh,
  } = useData(
    path,
    async () => {
      const scan = await api<Scan>(path);
      const active = ["queued", "running"].includes(scan.state);
      set(active);
      if (!active) {
        notify(scan.state === "succeeded" ? "扫描完成 · 新增 "+scan.added+" 部作品" :
          scan.state === "cancelled" ? "已取消扫描" : "扫描失败 · "+(scan.errorCode ?? "请检查来源"));
        done();
      }
      return scan;
    },
    running ? 1500 : 0,
  );
  return (
    <div className="row">
      {placeholder}
      {s && (
        <p>
          {s.state === "running" && <i className="vm-beacon" />}扫描中　已检查 {s.seen}　新增 {s.added}　错误 {s.errors} {s.errorCode}
        </p>
      )}
      {running && (
        <Action
          run={async () => {
            await api(path + "/cancel", "POST");
            refresh();
          }}
        >
          取消扫描
        </Action>
      )}
    </div>
  );
}
export function filterSources(sources: Source[], kind: string): Source[] {
  return sources.filter(s=>!kind || s.kind===kind);
}

export function toggleSource(source: Source) {
  return api("/sources/"+source.id,"PATCH",{enabled:!source.enabled});
}

function Storage({ source: s, refresh }: { source: Source; refresh: () => void }) {
  const [editing, edit] = useState(false);
  const path = "/sources/" + s.id;
  const [scan, start] = useState(() => typeof sessionStorage === "undefined" ? null : sessionStorage.getItem(path));
  const online = s.kind === "asmrone";
  const mirrors = s.config?.baseUrls?.length ?? s.mirrorCount;
  return (
    <section className="source-card">
      <div className="source-name">
        <strong>{s.name}</strong><small>{labels[s.kind] ?? s.kind}</small>
        <mark data-state={s.enabled ? "succeeded" : "paused"}>{s.enabled ? "已启用" : "已停用"}</mark>
      </div>
      <div className="source-info">
        <span>{online ? mirrors ? mirrors+" 个镜像" : "默认镜像" : s.rootLabel || "/"}</span>
        <span>{{proxy:"代理",auto:"自动传输",redirect:"重定向"}[s.delivery]}</span>
        <span>{s.workCount ?? 0} 部作品</span>
        <span>{s.lastSuccessAt ? "上次扫描 "+new Date(s.lastSuccessAt).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}) : "尚未扫描"}</span>
      </div>
      <div className="source-actions">
        {online && !s.enabled ? <button disabled>在线浏览</button> :
          <a href={(online ? "#discover" : "#library")+"?sourceId="+s.id}>{online ? "在线浏览" : "查看作品"}</a>}
        <Action disabled={!s.enabled} run={async () => {
          const start = performance.now();
          const probe = await api<Probe>(path + "/probe", "POST");
          notify("连接正常 · "+Math.round(performance.now()-start)+" ms · "+(probe.range ? "支持 Range" : "不支持 Range"));
        }}>测试连接</Action>
        <Action disabled={!s.enabled || !!scan}
            run={async () => {
              const next = await api<Scan>(path + "/scans", "POST", { mode: "full" });
              sessionStorage.setItem(path, next.id);
              start(next.id);
            }}
          >
            {online ? "扫描入库" : "扫描"}
          </Action>
          {s.enabled && s.kind === "onedrive" && (
            <Action
              run={async () => {
                const popup = window.open("about:blank", "_blank");
                if (popup) popup.opener = null;
                try {
                  const { url } = await api<OAuthStart>(path + "/oauth/start", "POST");
                  if (popup) popup.location.href = url;
                  else location.assign(url);
                } catch (e) {
                  popup?.close();
                  throw e;
                }
              }}
            >
              启动 OAuth 授权
            </Action>
          )}
        <Action run={async () => {
          await toggleSource(s);
          refresh();
        }}>{s.enabled ? "停用" : "启用"}</Action>
        <button onClick={() => edit(true)}>编辑</button>
        <Action run={async () => {
          if (confirm("删除「"+s.name+"」及其作品索引和关联记录？原文件会保留。")) {
            await api(path,"DELETE");
            sessionStorage.removeItem(path);
            refresh();
          }
        }}>删除</Action>
      </div>
      {scan && <ScanStatus key={scan} id={scan} done={()=>{
        sessionStorage.removeItem(path);
        start(null);
        refresh();
      }} />}
      {editing && <SourceForm source={s} close={() => edit(false)} done={refresh} />}
    </section>
  );
}

const labels:Record<string,string> = {asmrone:"ASMR.one",openlist:"OpenList",webdav:"WebDAV",local:"本地",onedrive:"OneDrive"};
export function Sources({embedded=false}:{embedded?:boolean}) {
  const {value=[],placeholder,refresh} = useData("/sources",()=>all<Source>("/sources"));
  const [creating,set] = useState(false);
  const [filter,choose] = useState("");
  const online = value.filter(s=>s.kind==="asmrone").length;
  const shown = filterSources(value,filter);
  const Heading = embedded ? "h2" : "h1";
  return <div className="sources">
    <div className="row">
      <div className="grow"><Heading>源管理</Heading><small>统一管理在线与网盘源</small></div>
      <button className="primary" onClick={()=>set(true)}>添加源</button>
    </div>
    <div className="source-stats">
      {Object.entries({"全部源":value.length,"已启用":value.filter(s=>s.enabled).length,"ASMR.one":online,"网盘 / 本地":value.length-online}).map(([label,count])=>
        <div key={label}><small>{label}</small><strong>{count}</strong></div>)}
    </div>
    <div className="source-types" role="group" aria-label="按类型筛选">
      {Object.entries({"":"全部",...labels}).map(([key,label])=>
        <button key={key} aria-pressed={filter===key} onClick={()=>choose(key)}>{label}</button>)}
    </div>
    {placeholder}
    {!placeholder && !shown.length && <p>暂无此类源</p>}
    {shown.map(source=><Storage key={source.id} source={source} refresh={refresh}/>)}
    {creating && <SourceForm done={()=>{choose("");refresh()}} close={()=>set(false)} />}
  </div>;
}
