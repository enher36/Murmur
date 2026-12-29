import { useShell } from "./mobile";
import { useMemo, useState } from "react";
import { ArrowLeft, Captions, Play, Search } from "lucide-react";
import type { DiscoverDetail, DiscoverPage } from "@murmur/shared";
import { Accordion, Cover, Select, useData } from "./ui";
import { SourceForm } from "./Admin";
import { notify, time } from "./api";
import { player } from "./player/engine";
import { trackSpotlight } from "./spotlight";
import { directory, relativePath, searchLink, type Directory } from "./discovery";

const endpoint = "/discover/asmrone/works";
const orders = {
  release: "发售日期", dl_count: "销量排行", rate_average_2dp: "评分",
  create_date: "最新入库", random: "随机",
};

function Tree({ dir }: { dir: Directory }) {
  return <div className="discovery-tree">
    {dir.queue.map(({ track }, i) =>
      <button className="item" key={track.id} onClick={() => player.start(dir.queue, i)}>
        <Play size={16} /><span>{track.title}</span>
        {!!track.subtitles.length && <Captions aria-label="带字幕" size={18} />}
      </button>)}
    {dir.folders.map(({ title, dir }, i) =>
      <Accordion key={i} title={<span>{title} · {dir.all.length} 首</span>}>
        <Tree dir={dir} />
      </Accordion>)}
  </div>;
}

function Detail({ code, admin, query }: Props) {
  const { value: w, placeholder } = useData<DiscoverDetail>(endpoint + "/" + code);
  const [creating, set] = useState(false);
  const dir = useMemo(() => w && directory(w, w.tracks), [w]);
  if (!w || !dir) return placeholder;
  return <>
    <a className="mb-6 discover-back" href={"#discover" + (query ? "?" + query : "")}><ArrowLeft /> 在线发现</a>
    <section className="detail">
      <Cover id={w.code} path={relativePath(w.coverPath)} />
      <div>
        <small className="tabular-nums">{[w.releaseDate, w.rating, w.duration != null && time(w.duration)].filter(Boolean).join(" · ")}</small>
        <h1>{w.title} <span>{w.code}</span></h1>
        {([["circle", "社团", w.circle ? [w.circle] : []], ["va", "声优", w.vas], ["tag", "标签", w.tags]] as const)
          .map(([key, label, names]) => names.length > 0 && <div key={key} className="row">
            <small>{label}</small>
            {names.map(name => <a key={name} href={searchLink(key, name)}>{name}</a>)}
          </div>)}
        <div className="row mt-5">
          <button className="primary" disabled={!dir.all.length} onClick={() => player.start(dir.all)}>
            <Play /> 播放全部
          </button>
          {admin && <button onClick={() => set(true)}>导入为在线源</button>}
        </div>
      </div>
    </section>
    <h2>音轨 <small className="tabular-nums">{dir.all.length}</small></h2>
    {dir.all.length ? <section className="grouped"><Tree dir={dir} /></section> : <p>暂无可播放音轨</p>}
    {admin && creating && <SourceForm code={w.code} close={() => set(false)}
      done={() => notify("在线源已创建，请在管理页扫描入库")} />}
  </>;
}

type Props = { code?: string; admin: boolean; query: string };
export function Discover(props: Props) {
  return props.code && /^RJ\d{6,10}$/.test(props.code) ? <Detail {...props} /> : <Browse query={props.query} />;
}

function Browse({ query }: { query: string }) {
  const params = new URLSearchParams(query);
  const [q, set] = useState(params.get("q") ?? "");
  const shell = useShell();
  const order = params.get("order") ?? (params.get("q") ? "dl_count" : "release");
  const asc = params.get("sort")==="asc";
  const subtitle = params.get("subtitle") === "1";
  const { value, placeholder } = useData<DiscoverPage>(endpoint + "?" + params);
  function change(key: string, next: string) {
    if (key !== "page") params.delete("page");
    if (q.trim()) params.set("q", q.trim());
    else params.delete("q");
    params.set(key, next);
    location.hash = "discover?" + params;
  }
  return <>
    <h1>在线发现 <span>ASMR.one</span></h1>
    <form className={shell ? "capsule" : "row filters mb-6 discovery-filters"}
      onSubmit={e => { e.preventDefault(); change("page", "1"); }}>
      <input type="search" aria-label="搜索在线作品" placeholder="关键词、$va:声优$ 或 $tag:标签$"
        maxLength={512} value={q} onChange={e => set(e.target.value)} />
      <button aria-label="搜索"><Search /></button>
      {!shell && <><Select aria-label="排序" value={params.get("order") ?? (params.get("q") ? "dl_count" : "release")}
        onChange={v => change("order", v)}>
        {Object.entries(orders).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </Select>
      <Select aria-label="方向" value={params.get("sort") ?? "desc"} onChange={v => change("sort", v)}>
        <option value="desc">降序</option><option value="asc">升序</option>
      </Select>
      <button type="button" className="subtitle-pill" aria-pressed={subtitle}
        onClick={() => change("subtitle", subtitle ? "0" : "1")}><Captions />仅看带字幕</button></>}
    </form>
    {shell && <div className="chips">
      <button aria-pressed={subtitle} onClick={()=>change("subtitle",subtitle?"0":"1")}>仅看字幕</button>
      {[["dl_count","热门"],["release","最新"],["rate_average_2dp","评分"],["random","随机"],["create_date","入库"]].map(([key,label])=>
        <button key={key} aria-pressed={order===key} onClick={()=>change("order",key)}>{label}</button>)}
      <button aria-label={asc?"升序":"降序"} onClick={()=>change("sort",asc?"desc":"asc")}>{asc?"↑":"↓"}</button>
    </div>}
    {placeholder}
    {value && <>
      {!value.items.length && <p>没有找到匹配的作品</p>}
      <div className="cards discovery-cards">
        {value.items.map(w => <article key={w.id} className="vm-spotlight" onPointerMove={trackSpotlight}>
          <a href={"#discover/" + w.code + (query ? "?" + query : "")}>
            <Cover id={w.code} path={relativePath(w.coverPath)} />
            <div className="row tabular-nums"><b>{w.code}</b>
              {w.hasSubtitle && <Captions size={18} aria-label="带字幕" />}</div>
            <strong>{w.title}</strong>
            <small>{[w.circle, ...w.vas].filter(Boolean).join(" · ")}</small>
            <small>{w.rating}</small>
          </a>
        </article>)}
      </div>
      <div className="row justify-center tabular-nums">
        <button disabled={value.page <= 1} onClick={() => change("page", String(value.page - 1))}>上一页</button>
        第 {value.page} 页 {value.total != null && "· 共 " + value.total + " 部"}
        <button disabled={value.total == null ? value.items.length < value.pageSize : value.page * value.pageSize >= value.total}
          onClick={() => change("page", String(value.page + 1))}>下一页</button>
      </div>
    </>}
  </>;
}
