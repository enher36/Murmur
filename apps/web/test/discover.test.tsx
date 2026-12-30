import { expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { DiscoverNode, DiscoverWork } from "@murmur/shared";
import { directory, searchLink } from "../src/discovery";
import { Sources } from "../src/Sources";
import { Discover } from "../src/Discover";
import { onlineConfig, SourceForm } from "../src/Admin";
import { Transcript } from "../src/player/Panel";

const sources = vi.hoisted(()=>vi.fn(()=>({value:{items:[],hasConfigured:false}})));
const load = vi.hoisted(() => vi.fn());
vi.mock("../src/ui", async original => ({
  ...await original<typeof import("../src/ui")>(), useData: (path:string) => path==="/discover/sources" ? sources() : load(path),
}));
vi.mock("../src/player/engine", () => ({ player: { audio: { currentTime: 1 } } }));

const root = "/api/v1/discover/asmrone/";
const w: DiscoverWork = {
  id: 123456, code: "RJ123456", title: "雨", vas: ["A&B"], tags: ["耳语"], circle: "月",
  rating: "R15", duration: 60, hasSubtitle: true, releaseDate: null, coverPath: root + "cover/123456",
};
function node(type: DiscoverNode["type"], title: string, children: DiscoverNode[] = []): DiscoverNode {
  const query = "?workId=123456&hash=" + title.split(".")[0];
  return { type, title, children, hash: null, duration: null, size: null,
    streamPath: type === "audio" ? root + "stream" + query : null,
    subtitlePath: type === "text" ? root + "subtitle" + query : null };
}
const tracks = [node("audio", "01.wav"), node("folder", "B", [
  node("audio", "01.wav"), node("audio", "02.mp3"), node("text", "02.zh-CN.vtt"), node("text", "01.lrc"),
])];

it("isolates directory queues and renders cues from the selected proxy path", () => {
  const dir = directory(w, tracks);
  expect(dir.queue).toHaveLength(1);
  expect(dir.queue[0].track.subtitles).toEqual([]);
  expect(dir.all).toHaveLength(3);
  const [one, two] = dir.folders[0].dir.queue;
  expect(one.track.subtitles[0].format).toBe("lrc");
  expect(two).toMatchObject({ ephemeral: true, coverPath: "/discover/asmrone/cover/123456" });
  load.mockReturnValue({ value: { cues: [{ startMs: 0, endMs: 2000, text: "雨声" }] } });
  expect(render(<Transcript song={two} visible />)).toContain("雨声");
  expect(load).toHaveBeenLastCalledWith("/discover/asmrone/subtitle?workId=123456&hash=02");
});

it("shows filters, preserves search syntax and limits import to admins", () => {
  load.mockReturnValue({ value: { items: [w], page: 1, total: 1, pageSize: 20 } });
  const query = searchLink("va", "A&B").split("?")[1];
  const html = render(<Discover query={query} admin={false} />);
  expect(html).toContain("$va:A&amp;B$");
  expect(html).toContain("仅看带字幕");
  expect(html).not.toContain("<select");
  load.mockReturnValue({ value: { ...w, tracks } });
  const detail = (admin: boolean) => render(<Discover query="" code={w.code} admin={admin} />);
  expect(detail(false)).not.toContain("导入为在线源");
  expect(detail(true)).toContain("导入为在线源");
});

it("prefills online source fields and validates codes, limits and mirrors", () => {
  const html = render(<SourceForm code={w.code} close={vi.fn()} done={vi.fn()} />);
  expect(html).toContain('name="codes"');
  expect(html).toContain(w.code + "</textarea>");
  expect(html).not.toContain('name="root"');
  expect(html).toContain('name="autoSubtitles"');
  expect(html).toContain('name="titleSearch"');
  const f = new FormData();
  f.set("codes", "rj123456, RJ123456\nRJ654321");
  f.set("subtitleOnly", "on");
  expect(onlineConfig(f)).toMatchObject({ codes: [w.code, "RJ654321"], maxWorks: 20, subtitleOnly: true });
  f.set("maxWorks", "101");
  expect(() => onlineConfig(f)).toThrow();
  f.set("maxWorks", "1");
  f.set("baseUrls", "http://mirror.example");
  expect(() => onlineConfig(f)).toThrow();
});

it("renders source filters and switches actions with enabled state",()=>{
  for (const enabled of [true,false]) {
    load.mockReturnValue({value:[{id:"test",kind:"asmrone",name:"测试源",enabled,workCount:12,delivery:"proxy"}]});
    const html=render(<Sources/>);
    for (const label of ["在线浏览","扫描入库","测试连接","12 部作品","按类型筛选","WebDAV","OneDrive"])
      expect(html).toContain(label);
    expect(html).toContain(enabled ? ">停用<" : ">启用<");
    expect(html.includes("#discover?sourceId=test")).toBe(enabled);
  }
});
it("guides admins when all online sources are disabled",()=>{
  sources.mockReturnValueOnce({value:{items:[],hasConfigured:true}});
  const html=render(<Discover query="" admin/>);
  expect(html).toContain("当前未启用 ASMR.one 源");
  expect(html).toContain("前往源管理开启");
});
