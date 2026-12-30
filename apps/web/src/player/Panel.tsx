import { preview } from "../preview/options";
import { useShell, usePullDown } from "../mobile";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AsrControl, latest, generatedSource } from "../AsrControl";
import type { Cues } from "@murmur/shared";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronDown,
  ChevronUp,
  Captions, AudioLines, Moon, ListMusic, Heart,
} from "lucide-react";
import { api, time } from "../api";
import { ErrorBox, Modal, Select, SegmentedTabs, Action, Cover, useData } from "../ui";
import { player as p, type Song } from "./engine";
import { presets } from "./effects";
import { cueIndex } from "./logic";
import { CueText, useTranslation } from "./Translation";

export function Transcript({ song, visible }: { song: Song; visible: boolean }) {
  const { track } = song;
  const [generated, setGenerated] = useState(() => {
    const saved = latest.get(song);
    return saved?.state === "succeeded" ? saved : undefined;
  });
  const [id, select] = useState(generated ? generatedSource(generated) : track.subtitles[0]?.id);
  const [recognizing, show] = useState(()=>["queued","running","translating"].includes(latest.get(song)?.state ?? ""));
  const translation = useTranslation(id, !!song.ephemeral, generated?.id);
  const [delay, shift] = useState(0),
    [size, font] = useState(26);
  const { value, placeholder } = useData<Cues>(id ? song.ephemeral ? id : "/subtitles/" + id + "/cues" : "");
  const offset = (value?.offsetMs ?? 0) + delay;
  const current = cueIndex(value?.cues ?? [], p.audio.currentTime * 1000, offset);
  const hold = useRef(0),
    box = useRef<HTMLDivElement>(null);
  const suspend = () => (hold.current = Date.now() + 4500);
  const following = Date.now() > hold.current;
  useEffect(() => {
    if (box.current && visible && current >= 0 && following) {
      const div = box.current!,
        line = div.children[current] as HTMLElement;
      if (line) div.scrollTo({top: line.offsetTop - div.clientHeight / 2 + line.offsetHeight / 2, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"});
    }
  }, [recognizing, current, following, size, id, visible, translation.cues, translation.mode]);
  useEffect(() => {
    if (generated?.autoTranslate) translation.restore(generated.targetLang, generated.translationProviderId);
  }, [generated]);
  if (!id || recognizing) return <>
    <AsrControl song={song} back={id ? ()=>show(false) : undefined} done={job=>{
      hold.current = 0;
      setGenerated(job);
      select(generatedSource(job));
      show(false);
    }}/>
  </>;
  return (
    <>
      <div className="row">
        <Select aria-label="字幕轨" value={id} onChange={select}>
          {generated && <option value={generatedSource(generated)}>AI · {generated.language ?? "自动检测"}</option>}
          {track.subtitles.filter(s=>!generated || s.id!==generatedSource(generated)).map((s, i) => (
            <option key={s.id} value={s.id}>
              {i + 1} · {s.lang} {s.format}
            </option>
          ))}
        </Select>
        <button onClick={() => shift(delay - 500)}>−0.5s</button>
        {offset / 1000}s<button onClick={() => shift(delay + 500)}>+0.5s</button>
        <button onClick={() => font(Math.max(14, size - 2))}>字−</button>
        <button onClick={() => font(Math.min(36, size + 2))}>字+</button>
      </div>
      <button onClick={()=>show(true)}>重新识别字幕</button>
      {translation.toolbar}
      {placeholder}
      <div
        className="lines"
        ref={box}
        style={{ fontSize: size }}
        onWheel={suspend}
        onPointerDown={suspend}
        onKeyDown={suspend}
      >
        {value?.cues.map((c, i) => (
          <button
            key={i}
            aria-current={current === i}
            onClick={() => {
              hold.current = 0;
              p.seek((c.startMs + offset) / 1000);
            }}
          >
            <CueText text={c.text} translation={translation.cues?.[i]?.translation} mode={translation.mode} />
          </button>
        ))}
      </div>
    </>
  );
}
function Controls() {
  const { audio: a, loop } = p;
  const duration = Number.isFinite(a.duration) ? a.duration : 0;
  const pos = a.currentTime;
  const percent = (n: number) => (100 * n) / (duration || 1) + "%";
  return (
    <>
      <div className="row justify-center">
        <button aria-label="上一曲" disabled={!p.index} onClick={() => p.skip(-1)}>
          <SkipBack />
        </button>
        <button
          className="primary round"
          aria-label={a.paused ? "播放" : "暂停"}
          onClick={() => p.toggle()}
        >
          {a.paused ? <Play /> : <Pause />}
        </button>
        <button aria-label="下一曲" disabled={!p.queue[p.index + 1]} onClick={() => p.skip(1)}>
          <SkipForward />
        </button>
      </div>
      <div className="row tabular-nums text-xs">
        {time(pos)}
        <div className="relative grow flex items-center">
          {loop && (
            <i
              className="absolute h-3 loop pointer-events-none"
              style={{
                left: percent(loop.a),
                width: loop.b === undefined ? 3 : percent(loop.b - loop.a),
              }}
            />
          )}
          <input
            type="range"
            aria-label="播放进度"
            max={duration}
            step=".1"
            value={Math.min(pos, duration)}
            onChange={(e) => p.seek(+e.target.value)}
          />
        </div>
        {time(duration)}
      </div>
    </>
  );
}
function Sound() {
  return (
    <>
      <div className="row">
        {Object.entries(presets).map(([name, values]) => (
          <button
            key={name} aria-pressed={values.every((v,i) => v === p.fx.values[i])}
            onClick={() => {
              p.fx.values.splice(0, 3, ...values);
              p.fx.apply();
              p.changed();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      {!p.fx.context && <p>当前使用原生音频，仅可调整音量</p>}
      {["低频 · 120 Hz", "人声 · 1 kHz", "齿音 · 8 kHz", "左 / 右平衡", "用户增益"].map(
        (label, i) => (
          <label className="block my-4" key={label}>
            {label}　{p.fx.values[i]}
            <input
              type="range"
              disabled={!p.fx.context && i !== 4}
              min={i < 3 ? -12 : i === 3 ? -1 : 0}
              max={i < 3 ? 12 : i === 3 || !p.fx.context ? 1 : 1.5}
              step={i < 3 ? 0.5 : 0.05}
              value={p.fx.values[i]}
              onChange={(e) => {
                p.fx.values[i] = +e.target.value;
                p.fx.apply();
                p.changed();
              }}
            />
          </label>
        ),
      )}
    </>
  );
}
function Sleep() {
  const pos = p.audio.currentTime;
  return (
    <>
      <h2>
        {p.stopAfter
          ? "本曲结束时停止"
          : p.deadline
            ? "剩余 " + time(Math.max(0, (p.deadline - Date.now()) / 1000))
            : "助眠定时"}
      </h2>
      <div className="row">
        {[15, 30, 45, 60, 90].map((n) => (
          <button key={n} onClick={() => p.sleep(n)}>
            {n} 分
          </button>
        ))}
      </div>
      <form
        className="row my-4"
        onSubmit={(e) => {
          e.preventDefault();
          p.sleep(Number(new FormData(e.currentTarget).get("minutes")));
        }}
      >
        <input
          type="number"
          required
          min=".1"
          step=".1"
          max="1440"
          placeholder="自定义分钟"
          name="minutes"
        />
        <button>开始计时</button>
      </form>
      <label>
        淡出秒数{" "}
        <input
          type="number"
          min="0"
          max="600"
          value={p.fadeSeconds}
          onChange={(e) => {
            p.fadeSeconds = Math.max(0, Math.min(600, +e.target.value));
            p.changed();
          }}
        />
      </label>
      <div className="row my-4">
        <button
          onClick={() => {
            p.loop = null;
            p.sleep(null, true);
          }}
        >
          本曲播完停止
        </button>
        <button onClick={() => p.sleep(null)}>取消定时</button>
      </div>
      <h2>A-B 循环</h2>
      <div className="row">
        <button
          onClick={() => {
            p.loop = { a: pos };
            p.changed();
          }}
        >
          A {p.loop && time(p.loop.a)}
        </button>
        <button
          disabled={!p.loop || pos < p.loop.a + 0.25}
          onClick={() => {
            p.loop!.b = pos;
            if (p.stopAfter) p.sleep(null);
            p.changed();
          }}
        >
          B {p.loop?.b && time(p.loop.b)}
        </button>
        <button
          onClick={() => {
            p.loop = null;
            p.changed();
          }}
        >
          清除
        </button>
      </div>
    </>
  );
}
function Rate() {
  return <Select
    aria-label="倍速"
    value={p.rate}
    onChange={(value) => {
      p.rate = p.audio.playbackRate = +value;
      p.changed();
    }}
  >
    {[0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2].map((v) => (
      <option value={v} key={v}>
        {v}×
      </option>
    ))}
  </Select>;
}

const tools = [["字幕",Captions],["音效",AudioLines],["助眠",Moon],["队列",ListMusic]] as const;
type Drawer = Exclude<typeof tools[number][0],"字幕">;

export function PlayerDrawer({name,close}:{name:Drawer;close:()=>void}) {
  return <Modal title={name} close={close}>
    {name==="音效" ? <><div className="row mb-4">播放倍速<Rate/></div><Sound/></> :
      name==="助眠" ? <Sleep/> : p.queue.map((item,i)=>
        <button key={i} className="queue-row" aria-current={i===p.index}
          onClick={()=>{p.start(p.queue,i);close()}}>{i+1}　{item.track.title}</button>)}
  </Modal>;
}

export function Stage({song,lyrics}:{song:Song;lyrics:boolean}) {
  const {work,track} = song;
  const artist = work.vas.map(v=>v.name).join("、") ||
    (!song.ephemeral && song.work.circles.map(c=>c.name).join("、")) || work.title;
  return <div className={lyrics?"stage lyrics":"stage artwork"}>
    <div className="identity">
      <Cover id={work.id} path={song.coverPath}/>
      <div className="metadata">
        <span><strong>{track.title}</strong><small>{artist}</small></span>
        {!song.ephemeral && <Action run={async()=>{
          const next = !song.work.favorite;
          await api("/me/favorites/"+work.id,next?"PUT":"DELETE");
          song.work.favorite=next;
          p.changed();
        }}><Heart aria-label={song.work.favorite?"取消收藏":"收藏"} className={song.work.favorite?"favorite fill-current":""}/></Action>}
      </div>
    </div>
    {lyrics && <div className="transcript"><Transcript key={track.id} song={song} visible/></div>}
  </div>;
}

function PlaybackError() {
  return p.errorEntry && <ErrorBox error={p.errorEntry} retry={() => p.play()} label="重试播放" />;
}

export function MobilePlayer({song,open,expand,status}:{song:Song;open:boolean;expand:(v:boolean)=>void;status:string}) {
  const [lyrics,toggle] = useState(preview?.player === "lyrics");
  const [drawer,show] = useState<Drawer>();
  const close = ()=>{show(undefined);expand(false)};
  const pull = usePullDown(close);
  const {audio,queue,index} = p;
  useEffect(()=>{ if (!open) show(undefined) },[open]);
  if (!open) return <footer className="mini" onClick={()=>expand(true)}>
    <button className="identity" aria-label="展开播放器">
      <Cover id={song.work.id} path={song.coverPath}/>
      <span><strong>{song.track.title}</strong><small data-error={p.state === "error"}>{status} · {song.work.title}</small></span>
    </button>
    <button aria-label={audio.paused?"播放":"暂停"} onClick={e=>{e.stopPropagation();p.toggle()}}>
      {audio.paused?<Play/>:<Pause/>}
    </button>
    <button aria-label="下一曲" disabled={!queue[index+1]} onClick={e=>{e.stopPropagation();p.skip(1)}}><SkipForward/></button>
    <i style={{width:Math.min(100,100*audio.currentTime/(audio.duration||Infinity))+"%"}}/>
  </footer>;
  return <footer className="expanded native-player" data-playing={p.state==="playing"}>
    <div className="player-head" {...pull}><button aria-label="收起" onClick={close}><ChevronDown/></button>
      <strong>{song.work.title}</strong></div>
    <div className="scene" {...(lyrics?{}:pull)}>{p.state === "error" ? <PlaybackError /> : <Stage song={song} lyrics={lyrics}/>}</div>
    <div className="transport"><Controls/></div>
    <div className="tool-row">{tools.map(([name,Icon])=>
      <button key={name} aria-pressed={name==="字幕"?lyrics:drawer===name}
        onClick={()=>name==="字幕"?toggle(!lyrics):show(name)}>
        <Icon/>{name}{name==="助眠" && !!(p.deadline || p.stopAfter) && <i className="vm-beacon"/>}
      </button>)}</div>
    {drawer && <PlayerDrawer name={drawer} close={()=>show(undefined)}/>}
  </footer>;
}

export function Panel() {
  const shell = useShell();
  useSyncExternalStore(p.subscribe, p.snapshot);
  const [open, expand] = useState(!!preview && ["cover","lyrics","error"].includes(preview.player)),
    [tab, select] = useState("同步字幕");
  useEffect(() => {
    if (!open || !p.song) return;
    const key = (e: KeyboardEvent) => {
      if (!document.querySelector("dialog[open]") && !e.defaultPrevented && e.key === "Escape") expand(false);
    };
    const background = document.querySelectorAll<HTMLElement>("main, nav, .mobile-head");
    background.forEach(el => el.inert = true);
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", key);
    return () => {
      background.forEach(el => el.inert = false);
      document.body.style.overflow = "";
      window.removeEventListener("keydown", key);
    };
  }, [open,shell,!!p.song]);
  const song = p.song;
  if (!song) return null;
  const { work, track } = song;
  const states = {
    idle: "就绪",
    loading: "载入中",
    playing: "播放中",
    paused: "已暂停",
    seeking: "定位中",
    ended: "已结束",
    buffering: "缓冲中",
    error: p.errorDetail || "播放失败 · 点击播放重试",
  };
  return (
    <>
      {shell ? <MobilePlayer song={song} open={open} expand={expand} status={states[p.state]}/> : <footer data-playing={p.state === "playing"} className={open ? "expanded" : ""}>
        <div className="deck">
          <button className="identity" onClick={() => expand(!open)}>
            <Cover id={work.id} path={song.coverPath} />
            <span>
              <strong>{track.title}</strong>
              <small data-error={p.state === "error"}>
                {p.state === "playing" && <i className="vm-beacon" />}{states[p.state]} · {work.vas.map(v => v.name).join("、") || work.title}
              </small>
            </span>
          </button>
          <div className="transport">
            <Controls />
          </div>
          <button
            className="unfold"
            aria-label={open ? "收起" : "展开播放器"}
            onClick={() => expand(!open)}
          >
            {open ? <ChevronDown /> : <ChevronUp />}
          </button>
        </div>
        {open && (
          <div className="tools">
            {p.state === "error" && <PlaybackError />}
            <div className="row">
              <Rate />
            </div>
            <SegmentedTabs label="播放工具" items={["同步字幕","ASMR 音效","助眠与 A-B","队列"]} value={tab} onChange={select} />
            <div hidden={tab !== "同步字幕"}>
              <Transcript key={track.id} song={song} visible={tab === "同步字幕"} />
            </div>
            {tab === "ASMR 音效" ? (
              <Sound />
            ) : tab === "助眠与 A-B" ? (
              <Sleep />
            ) : tab === "队列" ? (
              p.queue.map((s, i) => (
                <button
                  className="w-full"
                  key={i}
                  aria-current={i === p.index}
                  onClick={() => p.start(p.queue, i)}
                >
                  {s.track.title}
                </button>
              ))
            ) : null}
          </div>
        )}
      </footer>}
      {p.conflict && (
        <div role="alert" className="conflict row">
          「{p.conflict.song.track.title}」在其他设备有新进度，自动同步已暂停。
          <Action run={() => p.resolve(true)}>采用云端进度</Action>
          <Action run={() => p.resolve(false)}>保留本机位置</Action>
        </div>
      )}
    </>
  );
}
