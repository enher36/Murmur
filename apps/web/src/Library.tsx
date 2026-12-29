import { useShell } from "./mobile";
import { useEffect, useState } from "react";
import { Beacon, useWorkRecognition } from "./AsrControl";
import { Heart, Play, ListPlus, Captions, Search, ArrowRight } from "lucide-react";
import type { Work, Tag, WorkResume, Track } from "@murmur/shared";
import { api, all, type Page, type HistoryData, notify, report, time } from "./api";
import { Select, Action, Cover, Modal, useData } from "./ui";
import { player, songs } from "./player/engine";
import { AddToList } from "./Lists";
import { trackSpotlight } from "./spotlight";

function Favorite({ work, refresh }: { work: Work; refresh: () => void }) {
  return (
    <Action
      run={async () => {
        await api("/me/favorites/" + work.id, work.favorite ? "DELETE" : "PUT");
        refresh();
      }}
    >
      <Heart
        aria-label={work.favorite ? "取消收藏" : "收藏"}
        className={work.favorite ? "favorite fill-current" : ""}
      />
    </Action>
  );
}
function Cards({ works, refresh }: { works: Work[]; refresh: () => void }) {
  if (!works.length) return <p>这里还没有作品</p>;
  return (
    <div className="cards">
      {works.map((w) => (
        <article key={w.id} className="vm-spotlight" onPointerMove={trackSpotlight}>
          <a href={"#work/" + w.id}>
            <Cover id={w.id} />
            {w.externalCode && <b>{w.externalCode}</b>}
            <strong>{w.title}</strong>
            <small>
              {w.circles.map((c) => c.name).join("、")}　{w.vas.map((v) => v.name).join("、")}
            </small>
          </a>
          <Favorite work={w} refresh={refresh} />
        </article>
      ))}
    </div>
  );
}
function play(work: Work, resume = true) {
  const queue = songs(work);
  player.start(
    queue,
    resume
      ? Math.max(
          0,
          queue.findIndex((s) => s.track.id === work.resume?.trackId),
        )
      : 0,
    resume,
  );
}
function Continue({ entry }: { entry: WorkResume }) {
  const { value: w, placeholder } = useData<Work>("/works/" + entry.workId);
  const t = w?.tracks?.find((t) => t.id === entry.trackId);
  if (!w) return placeholder;
  if (!t) return null;
  return (
    <button className="continue vm-spotlight" onPointerMove={trackSpotlight} onClick={() => play(w)}>
      <Cover id={w.id} />
      <span>
        <strong>{w.title}</strong>
        <small>{t.title}</small>
      </span>
      <Play />
    </button>
  );
}
export function Home() {
  const recent = useData<Page<Work>>("/works?sort=added&limit=12");
  const saved = useData<Page<Work>>("/works?favorite=true&limit=6");
  const resume = useData<Page<WorkResume>>("/me/resume?limit=6");
  useEffect(() => {
    window.addEventListener("progressSaved", resume.refresh);
    return () => window.removeEventListener("progressSaved", resume.refresh);
  }, []);
  return (
    <>
      <header className="row">
        <h1 className="grow">今晚，<span>想听什么？</span></h1>
        <a href="#library" aria-label="搜索作品"><Search /></a>
      </header>
      <h2>继续收听</h2>
      {resume.placeholder}
      {resume.value?.items.length === 0 && <p>播放一首音轨后，就能在这里继续收听。</p>}
      <div className="rail">
        {resume.value?.items.map((r) => (
          <Continue key={r.workId + r.updatedAt} entry={r} />
        ))}
      </div>
      <div className="row">
        <h2 className="grow">最近入库</h2>
        <a href="#library?sort=added">
          查看全部 <ArrowRight />
        </a>
      </div>
      {recent.placeholder}
      {recent.value && <Cards works={recent.value.items} refresh={() => { recent.refresh(); saved.refresh(); }} />}
      <div className="row">
        <h2 className="grow">我的收藏</h2>
        <a href="#favorites">查看全部 <ArrowRight /></a>
      </div>
      {saved.placeholder}
      {saved.value && <Cards works={saved.value.items} refresh={() => { recent.refresh(); saved.refresh(); }} />}
    </>
  );
}
const filters = [
  ["sourceId", "来源", "work-sources"],
  ["tagId", "标签", "tags"],
  ["circleId", "社团", "circles"],
  ["vaId", "声优", "vas"],
];
function Filter({ item, query, deferred }: { deferred:boolean; item: string[]; query: URLSearchParams }) {
  const [key, label, path] = item;
  const data = useData(path, () => all<Tag>("/" + path));
  return (
    <Select
      aria-label={label}
      name={key}
      defaultValue={query.get(key) ?? ""}
      submit={!deferred}
    >
      <option value="">全部{label}</option>
      {data.value?.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </Select>
  );
}
export function Library({ query, favorites }: { query: string; favorites: boolean }) {
  const params = new URLSearchParams(query);
  if (favorites) params.set("favorite", "true");
  const path = "/works?" + params;
  const data = useData<Page<Work>>(path);
  const shell = useShell();
  const [sheet, show] = useState(false);
  const [term, setTerm] = useState(params.get("q") ?? "");
  const route = favorites ? "#favorites" : "#library";
  function update(key?:string, value?:string) {
    const next = new URLSearchParams(params);
    next.delete("page");
    if (key) value ? next.set(key,value) : next.delete(key);
    if (term.trim()) next.set("q",term.trim());
    else next.delete("q");
    location.hash = route+"?"+next;
    show(false);
  }
  const fields = <>
        {filters.map((item) => (
          <Filter key={item[0]} item={item} query={params} deferred={shell} />
        ))}
        <Select submit={!shell} name="sort" aria-label="排序" defaultValue={params.get("sort") ?? "updatedAt"}>
          <option value="updatedAt">最近更新</option>
          <option value="added">最近入库</option>
          <option value="releaseDate">发售日期</option>
          <option value="title">标题升序</option>
          <option value="-title">标题降序</option>
        </Select>
  </>;
  function search(form: HTMLFormElement) {
    const q = new URLSearchParams();
    new FormData(form).forEach((v, k) => {
      if (v) q.set(k, String(v));
    });
    location.hash = (favorites ? "favorites" : "library") + "?" + q;
  }
  return (
    <>
      <h1>{favorites ? "我的" : "作品"}<span>{favorites ? "收藏" : "库"}</span></h1>
      {shell ? <>
        <form className="capsule" onSubmit={e=>{e.preventDefault();update()}}>
          <input type="search" aria-label="搜索作品" placeholder="搜索标题或作品编号" value={term} onChange={e=>setTerm(e.target.value)}/>
          <button aria-label="搜索"><Search/></button>
        </form>
        <div className="chips">
          <button onClick={()=>{setTerm("");location.hash=route}}>全部</button>
          {!favorites && <button aria-pressed={params.has("favorite")} onClick={()=>update("favorite",params.has("favorite")?"":"true")}>仅看收藏</button>}
          <button aria-pressed={params.get("sort")==="added"} onClick={()=>update("sort","added")}>最新</button>
          <button aria-pressed={filters.some(([key])=>params.has(key))} onClick={()=>show(true)}>筛选…</button>
        </div>
        {sheet && <Modal title="筛选作品" close={()=>show(false)}>
          <form className="stack refine" onSubmit={e=>{e.preventDefault();search(e.currentTarget);show(false)}}>
            <input type="hidden" name="q" value={term}/>
            {params.has("favorite") && <input type="hidden" name="favorite" value="true"/>}
            {fields}
            <div className="row"><button type="button" onClick={()=>{setTerm("");location.hash=route;show(false)}}>重置</button>
            <button className="primary grow">应用筛选</button></div>
          </form>
        </Modal>}
      </> : <form
        className="row filters mb-6"
        onSubmit={(e) => {
          e.preventDefault();
          search(e.currentTarget);
        }}
        onChange={(e) => {
          if (
            (e.target instanceof HTMLInputElement && e.target.name === "favorite")
          )
            search(e.currentTarget);
        }}
      >
        <div className="row w-full">
          <input
            className="grow"
            type="search"
            name="q"
            placeholder="搜索标题或 RJ / VJ / BJ 编号"
            defaultValue={params.get("q") ?? ""}
          />
          <button className="primary">
            <Search />
            搜索
          </button>
        </div>
        {fields}
        {!favorites && (
          <label>
            <input
              type="checkbox"
              name="favorite"
              value="true"
              defaultChecked={params.get("favorite") === "true"}
            />{" "}
            仅看收藏
          </label>
        )}
        <a href={favorites ? "#favorites" : "#library"}>重置</a>
      </form>}
      {data.placeholder}
      {data.value && <Cards works={data.value.items} refresh={data.refresh} />}
      {data.value?.nextCursor && (
        <Action
          run={async () => {
            const next = await api<Page<Work>>(
              path + "&cursor=" + encodeURIComponent(data.value!.nextCursor!),
            );
            data.set({ items: [...data.value!.items, ...next.items], nextCursor: next.nextCursor });
          }}
        >
          加载更多
        </Action>
      )}
    </>
  );
}
function Edit({ work, close, refresh }: { work: Work; close: () => void; refresh: () => void }) {
  const fields = { title: "标题", circles: "社团", vas: "声优", tags: "标签", summary: "简介" };
  const keys = Object.keys(fields) as (keyof typeof fields)[];
  const locks = work.lockedFields ?? [];
  const initial = (k: keyof typeof fields) =>
    k === "title" || k === "summary" ? (work[k] ?? "") : work[k].map((t) => t.name).join("、");
  return (
    <Modal title="编辑元数据" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const changes: Record<string, string | string[]> = {};
          for (const k of keys) {
            const v = String(form.get(k)).trim();
            if (v !== initial(k))
              changes[k] =
                k === "summary" || k === "title"
                  ? v
                  : v
                      .split(/[,，、]/)
                      .map((s) => s.trim())
                      .filter(Boolean);
          }
          const lockedFields = [...locks.filter((k) => !(k in fields)), ...form.getAll("lock")];
          api("/works/" + work.id + "/metadata", "PATCH", {
            fields: changes,
            lockedFields,
            revision: work.revision,
          })
            .then(() => {
              refresh();
              close();
            })
            .catch(report);
        }}
      >
        <p>多个名称用顿号分隔。锁定后自动刮削将跳过该字段。</p>
        {keys.map((k) => (
          <div className="row my-3" key={k}>
            <label className="grow">
              {fields[k]}
              <textarea
                rows={k === "summary" ? 5 : 1}
                required={k === "title"}
                name={k}
                defaultValue={initial(k)}
              />
            </label>
            <label>
              <input type="checkbox" name="lock" value={k} defaultChecked={locks.includes(k)} />{" "}
              锁定
            </label>
          </div>
        ))}
        <button className="primary">保存修改</button>
      </form>
    </Modal>
  );
}
export function Detail({ id, admin }: { id: string; admin: boolean }) {
  const path = "/works/" + id;
  const { value: w, refresh, placeholder } = useData<Work>(path);
  const recognition = useWorkRecognition(id, refresh);
  const history = useData<HistoryData>("/me/progress?workId=" + id);
  const [edit, toggle] = useState(false),
    [add, set] = useState<Track>();
  useEffect(() => {
    const update = () => {
      history.refresh();
      refresh();
    };
    window.addEventListener("progressSaved", update);
    return () => window.removeEventListener("progressSaved", update);
  }, [id]);
  if (!w) return placeholder;
  const groups: Record<number, Track[]> = {};
  for (const track of w.tracks ?? []) (groups[track.discNo] ??= []).push(track);
  const queue = songs(w);
  return (
    <>
      <section className="detail">
        <Cover id={id} />
        <div>
          <small>
            {w.releaseDate}　{w.rating}　置信度 {Math.round(w.confidence * 100)}%
          </small>
          <h1>{w.title} <span>{w.externalCode || w.vas[0]?.name}</span></h1>
          {(["circles", "vas", "tags"] as const).map((k, i) => (
            <div className="row" key={k}>
              <small>{["社团", "声优", "标签"][i]}</small>
              {w[k].map((t) => (
                <a key={t.id} href={"#library?" + ["circleId", "vaId", "tagId"][i] + "=" + t.id}>
                  {t.name}
                </a>
              ))}
            </div>
          ))}
          <div className="row mt-5">
            {w.resume && (
              <button className="primary" onClick={() => play(w)}>
                <Play />
                继续播放
              </button>
            )}
            <button onClick={() => play(w, false)}>全部播放</button>
            {recognition.button}
            <Favorite work={w} refresh={refresh} />
          </div>
        </div>
      </section>
      <p className="whitespace-pre-wrap">{w.summary}</p>
      {admin && (
        <div className="row">
          <Action
            run={async () => {
              await api(path + "/scrape", "POST", {});
              notify("已加入刮削队列");
            }}
          >
            立即重刮削
          </Action>
          <button onClick={() => toggle(true)}>手动编辑元数据</button>
        </div>
      )}
      {edit && <Edit work={w} close={() => toggle(false)} refresh={refresh} />}
      {add && <AddToList track={add} close={() => set(undefined)} />}
      {!w.tracks?.length && <p>暂无音轨</p>}
      {Object.entries(groups).map(([disc, tracks]) => (
        <section className="grouped" key={disc}>
          <h2>Disc {disc}</h2>
          {tracks?.map((t, i) => {
            const progress = history.value?.items.find((p) => p.trackId === t.id);
            return (
              <div className="item" key={t.id}>
                <button
                  className="grow text-left"
                  disabled={t.state === "missing"}
                  onClick={() =>
                    player.start(
                      queue,
                      queue.findIndex((s) => s.track.id === t.id),
                    )
                  }
                >
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <span className="grow">
                    {t.title}
                    {recognition.active.has(t.id) && <Beacon job={recognition.active.get(t.id)!} />}
                    {t.state === "missing" && " · 缺失"}
                    <progress
                      max={t.durationMs || 1}
                      value={
                        progress?.completed
                          ? t.durationMs || 1
                          : t.durationMs
                            ? (progress?.positionMs ?? 0)
                            : 0
                      }
                    />
                  </span>
                  {!!t.subtitles.length && <Captions />}
                  <small>{t.durationMs ? time(t.durationMs / 1000) : "--:--"}</small>
                </button>
                <button aria-label="加入歌单" onClick={() => set(t)}>
                  <ListPlus />
                </button>
              </div>
            );
          })}
        </section>
      ))}
    </>
  );
}
