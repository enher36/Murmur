import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import { Me, MobileNav } from "../src/Shell";
import { Stage, PlayerDrawer, MobilePlayer } from "../src/player/Panel";
import type { Song } from "../src/player/engine";
import { syncStatusBar } from "../src/mobile";
import { Discover } from "../src/Discover";
import { Library } from "../src/Library";

vi.mock("../src/player/engine",()=>({
  player:{audio:{currentTime:1,duration:10,paused:true},queue:[{track:{title:"海风"}},{track:{title:"潮汐"}}],
    index:1,rate:1,fadeSeconds:10,fx:{values:[0,0,0,0,1]}},
}));
vi.mock("../src/ui", async original=>({
  ...await original<typeof import("../src/ui")>(),
  useData:(path:string)=>({value:path==="/discover/sources" ? {hasConfigured:false,items:[]} : path.endsWith("/cues") ?
    {cues:[{startMs:0,endMs:2000,text:"浪花"}]}:undefined}),
}));
afterEach(()=>vi.unstubAllGlobals());

it("keeps four destinations and routes secondary pages back to their tab",()=>{
  const nav=render(<MobileNav page="admin"/>);
  expect([...nav.matchAll(/href="#(\w+)"/g)].map(m=>m[1])).toEqual(["home","discover","library","me"]);
  expect(nav).toContain('href="#me" aria-current="true"');
  expect(nav).toContain("返回");
  expect(render(<MobileNav page="discover"/>)).not.toContain("返回");
  const props={login:"listener",server:"https://music.example",appearance:"深色",logout:vi.fn()};
  const guest=render(<Me {...props} admin={false}/>);
  for(const text of ["#favorites","#lists","#settings","退出登录","外观主题",props.server]) expect(guest).toContain(text);
  expect(guest).not.toContain("#admin");
  expect(render(<Me {...props} admin/>)).toContain("#admin");
});

it("renders mutually exclusive artwork and timed lyrics stages",()=>{
  const song={work:{id:"a",title:"海岸",vas:[{name:"Alice"}]},track:{id:"t",title:"海风",subtitles:[{id:"sub"}]}} as unknown as Song;
  const props={song,expand:vi.fn(),status:"已暂停"};
  const mini=render(<MobilePlayer {...props} open={false}/>);
  expect(mini).toContain('aria-label="展开播放器"');
  expect(mini).not.toContain("上一曲");
  const full=render(<MobilePlayer {...props} open/>);
  for(const label of ["播放进度","上一曲","下一曲","字幕","音效","助眠","队列"]) expect(full).toContain(label);
  expect(full).not.toMatch(/<select\b|<dialog/);
  const cover=render(<Stage song={song} lyrics={false}/>);
  expect(cover).toContain("stage artwork");
  expect(cover).toContain("收藏");
  expect(cover).not.toContain("浪花");
  const lyrics=render(<Stage song={song} lyrics/>);
  expect(lyrics).toContain("stage lyrics");
  expect(lyrics).toContain('aria-current="true">浪花');
  expect(lyrics).not.toMatch(/<select\b|stage artwork/);
});

it.each([["音效","用户增益"],["助眠","A-B 循环"],["队列","潮汐"]] as const)("renders the %s sheet",(name,label)=>{
  const html=render(<PlayerDrawer name={name} close={vi.fn()}/>);
  expect(html).toContain("<dialog");
  expect(html).toContain(label);
  expect(html).not.toMatch(/<select\b/);
  if(name==="队列") expect(html).toContain('aria-current="true"');
  if(name==="音效") expect(html).toContain('aria-label="倍速"');
});

it("uses mobile filters on native devices and tolerates unavailable status bar methods",async()=>{
  const bar={setStyle:vi.fn(()=>Promise.reject(Error())),setBackgroundColor:vi.fn()};
  vi.stubGlobal("window",{Capacitor:{isNativePlatform:()=>true,Plugins:{StatusBar:bar}}});
  for(const page of [<Discover query="" admin={false}/>,<Library favorites={false} query=""/>]){
    const html=render(page);
    expect(html).toContain('class="chips"');
    expect(html).not.toMatch(/<select\b|role="combobox"/);
  }
  for(const theme of ["dark","light"]) syncStatusBar(theme);
  await Promise.resolve();
  expect(bar.setStyle.mock.calls).toEqual([[{style:"DARK"}],[{style:"LIGHT"}]]);
  expect(bar.setBackgroundColor.mock.calls).toEqual([[{color:"#0b0b0d"}],[{color:"#f5f5f7"}]]);
});

it("switches layouts at 760px and keeps wide Capacitor windows mobile",async()=>{
  let width=761;
  vi.stubGlobal("matchMedia",(query:string)=>({
    get matches(){return width<=Number(query.match(/(\d+)px/)?.[1])},
  }));
  vi.resetModules();
  const {shellActive}=await import("../src/mobile");
  for(width of [320,390,760,761,900,1440]) expect(shellActive()).toBe(width<=760);
  vi.stubGlobal("window",{Capacitor:{isNativePlatform:()=>true}});
  expect(shellActive()).toBe(true);
});
