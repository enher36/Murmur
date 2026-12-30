import { Sources } from "./Sources";
export { SourceForm, onlineConfig } from "./Sources";
import { ProxyAdmin } from "./ProxyAdmin";
import { AsrAdmin } from "./AsrAdmin";
import { TranslationAdmin } from "./TranslationAdmin";
import { UsersAdmin } from "./UsersAdmin";
import { Accordion, SegmentedTabs } from "./ui";
import { useState } from "react";
import type { ScrapeJob, Work } from "@murmur/shared";
import { api, all, notify } from "./api";
import { Action, useData } from "./ui";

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
const tabs = ["存储源","刮削任务","字幕翻译","语音识别","用户与权限","代理与网络"];
export function Admin({ me, tab: initial }: { me?: string; tab?: string } = {}) {
  const jobs = useData("/scrape-jobs", () => all<ScrapeJob>("/scrape-jobs"), 5000);
  const [tab, switchTab] = useState(initial === "proxies" ? "代理与网络" : initial === "users" ? "用户与权限" : "存储源");
  return (
    <>
      <h1>管理<span>中心</span></h1>
      <SegmentedTabs label="管理" items={tabs} value={tab} onChange={switchTab} />
      {tab === "用户与权限" && <UsersAdmin me={me} />}
      {tab === "代理与网络" && <ProxyAdmin />}
      {tab === "语音识别" && <AsrAdmin />}
      {tab === "字幕翻译" && <TranslationAdmin />}
      {tab === "存储源" && <Sources embedded />}
      <div className="grouped" hidden={tab !== "刮削任务"}>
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
