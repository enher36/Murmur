import { AsrAdmin } from "./AsrAdmin";
import { TranslationAdmin } from "./TranslationAdmin";
import { Accordion, Select, SegmentedTabs } from "./ui";
import { useState } from "react";
import type { Source, Scan, ScrapeJob, Work, Probe, OAuthStart } from "@murmur/shared";
import { api, all, notify, report, base } from "./api";
import { Modal, Action, useData } from "./ui";

const kinds = { asmrone: "ASMR.one 在线源 (asmrone)", local: "本地目录", openlist: "OpenList", webdav: "WebDAV", onedrive: "OneDrive" };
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
  const [kind, choose] = useState(source?.kind ?? (code ? "asmrone" : "local"));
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
    <Modal title={source ? "编辑存储源" : "新建存储源"} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          save(e.currentTarget).catch(report);
        }}
      >
        <Select
          aria-label="来源类型"
          value={kind}
          disabled={!!source}
          onChange={choose}
        >
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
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
        <Select name="delivery" aria-label="传输策略" defaultValue={source?.delivery ?? "auto"}>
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
function ScanStatus({ id }: { id: string }) {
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
      set(["queued", "running"].includes(scan.state));
      return scan;
    },
    running ? 1500 : 0,
  );
  return (
    <div className="row">
      {placeholder}
      {s && (
        <p>
          {s.state === "running" && <i className="vm-beacon" />}{s.state}　已检查 {s.seen}　新增 {s.added}　错误 {s.errors} {s.errorCode}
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
function Storage({ source: s, refresh }: { source: Source; refresh: () => void }) {
  const [editing, edit] = useState(false);
  const path = "/sources/" + s.id;
  const [scan, start] = useState(sessionStorage.getItem(path));
  return (
    <section className="block-card">
      <div className="row">
        <strong>{s.name}</strong>
        <small>
          {s.kind} · {s.enabled ? "启用" : "已停用"}
        </small>
      </div>
      {s.enabled && (
        <div className="row mt-3">
          <button onClick={() => edit(true)}>编辑</button>
          <Action
            run={async () => {
              const probe = await api<Probe>(path + "/probe", "POST");
              notify("连接正常 · " + (probe.range ? "支持 Range" : "不支持 Range"));
            }}
          >
            测试连接
          </Action>
          <Action
            run={async () => {
              const next = await api<Scan>(path + "/scans", "POST", { mode: "full" });
              sessionStorage.setItem(path, next.id);
              start(next.id);
            }}
          >
            发起扫描
          </Action>
          {s.kind === "onedrive" && (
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
          <Action
            run={async () => {
              if (confirm("停用此来源并取消其扫描？")) {
                await api(path, "DELETE");
                refresh();
              }
            }}
          >
            停用 / 删除
          </Action>
        </div>
      )}
      {scan && <ScanStatus key={scan} id={scan} />}
      {editing && <SourceForm source={s} close={() => edit(false)} done={refresh} />}
    </section>
  );
}
function Job({ job: j, refresh }: { job: ScrapeJob; refresh: () => void }) {
  const path = "/works/" + j.workId;
  const active = ["queued", "running", "retry_wait"].includes(j.state);
  async function accept(candidate: unknown) {
    const work = await api<Work>(path);
    const lockedFields = work.lockedFields ?? [];
    const entries = Object.entries((candidate as { fields: Record<string, unknown> }).fields);
    const fields = Object.fromEntries(
      entries.filter(
        ([k]) =>
          [
            "title",
            "circles",
            "tags",
            "vas",
            "summary",
            "rating",
            "release_date",
            "releaseDate",
          ].includes(k) && !lockedFields.includes(k === "releaseDate" ? "release_date" : k),
      ),
    );
    if (!Object.keys(fields).length) throw Error("没有可写入的未锁定字段");
    await api(path + "/metadata", "PATCH", {
      fields,
      lockedFields,
      revision: work.revision,
      reviewJobId: j.id,
    });
    refresh();
    notify("审核结果已写入");
  }
  return (
    <section className="block-card">
      <div className="row">
        <mark data-state={j.state}>{j.state === "running" && <i className="vm-beacon" />}{j.state}</mark>
        <a href={"#work/" + j.workId}>作品 {j.workId.slice(0, 8)}</a>
        <small>
          尝试 {j.attempts} 次　{j.errorCode}
        </small>
        {active ? (
          <Action
            run={async () => {
              await api("/scrape-jobs/" + j.id + "/cancel", "POST");
              refresh();
            }}
          >
            取消
          </Action>
        ) : (
          <Action
            run={async () => {
              await api(path + "/scrape", "POST", {});
              refresh();
            }}
          >
            重试
          </Action>
        )}
      </div>
      {j.state === "needs_review" &&
        j.candidates?.map((c, i) => (
          <Accordion key={i} title={
            <strong>
              {String(c.provider)}　{String(c.code ?? "")} ·{" "}
              {Math.round(Number(c.confidence) * 100)}%
            </strong>}>
            <pre>{JSON.stringify(c.fields, null, 2)}</pre>
            <Action run={() => accept(c)}>确认写入未锁定字段</Action>
          </Accordion>
        ))}
    </section>
  );
}
export function Admin() {
  const sources = useData("/sources", () => all<Source>("/sources"));
  const jobs = useData("/scrape-jobs", () => all<ScrapeJob>("/scrape-jobs"), 5000);
  const [tab, switchTab] = useState("存储源");
  const [creating, set] = useState(false);
  return (
    <>
      <h1>管理<span>中心</span></h1>
      <SegmentedTabs label="管理" items={["存储源","刮削任务","字幕翻译","语音识别"]} value={tab} onChange={switchTab} />
      {tab === "语音识别" && <AsrAdmin />}
      {tab === "字幕翻译" && <TranslationAdmin />}
      <div className="grouped" hidden={tab !== "存储源"}>
      <div className="row">
        <h2 className="grow">存储源</h2>
        <button className="primary" onClick={() => set(true)}>
          新建存储源
        </button>
      </div>
      {sources.placeholder}
      {sources.value?.map((s) => (
        <Storage key={s.id} source={s} refresh={sources.refresh} />
      ))}
      {creating && <SourceForm done={sources.refresh} close={() => set(false)} />}
      </div><div className="grouped" hidden={tab !== "刮削任务"}>
      <h2>刮削任务与审核</h2>
      {jobs.placeholder}
      {jobs.value?.length === 0 && <p>暂无任务</p>}
      {jobs.value?.map((j) => (
        <Job key={j.id} job={j} refresh={jobs.refresh} />
      ))}
      </div>
    </>
  );
}
