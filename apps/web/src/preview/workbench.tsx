import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BatteryFull, ExternalLink, RotateCw, Signal, Wifi } from "lucide-react";
import { Select, SegmentedTabs } from "../ui";
import "../style.css";
import "./workbench.css";

const scenes = [
  ["首页","home"],["在线发现","discover"],["媒体库","library"],["作品详情","work"],
  ["全屏播放 · 封面","home","cover"],["全屏播放 · 双语字幕","home","lyrics"],
  ["我的与错误诊断","me"],["源管理","sources"],["管理后台","admin"],["用户与权限","users"],["代理与网络","proxies"],["账号、设备与服务器","settings"],
  ["登录页","auth"],["登录报错态","auth-error"],["邀请码注册","register"],
  ["播放器报错态","home","error"],
];
const phone = [390,844];
const modes = [
  {name:"双端对比",sizes:[phone,[1280,820]]},
  {name:"手机 App",sizes:[phone]},
  {name:"平板",sizes:[[820,1080]]},
  {name:"桌面",sizes:[[1440,900]]},
];
function sceneUrl(index:number, theme:string, mobile?:boolean) {
  const [,scene,player="mini"] = scenes[index];
  const params = new URLSearchParams({preview:"1",scene,player,theme});
  if (mobile!==undefined) params.set("mobile",mobile?"1":"0");
  if(!mobile&&scene==="settings")params.set("desktop","1");
  return "/?"+params;
}

function Device({size,index,theme}:{size:number[];index:number;theme:string}) {
  const [width,height] = size;
  const mobile = width===390;
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [scale,setScale] = useState(1);
  const [src] = useState(()=>sceneUrl(index,theme,mobile));
  const sync = () => frame.current?.contentWindow?.postMessage({type:"preview-theme",theme},location.origin);
  useLayoutEffect(sync,[theme]);
  useLayoutEffect(()=>{
    const observer = new ResizeObserver(([{contentRect:r}])=>{
      setScale(Math.min(1,(r.width-4)/(width+16),(r.height-4)/(height+(mobile?68:16))));
    });
    observer.observe(host.current!);
    return ()=>observer.disconnect();
  },[width,height,mobile]);
  return <section className="device">
    <div ref={host} className="viewport">
      <div className={mobile?"shell phone":"shell"} style={{transform:`translate(-50%,-50%) scale(${scale})`}}>
        {mobile && <div className="status">9:41 <i/><Signal/><Wifi/><BatteryFull/></div>}
        <iframe title={width+" × "+height} src={src} ref={frame} onLoad={sync} style={{width,height}}/>
        {mobile && <div className="indicator"/>}
      </div>
    </div>
    <small>{mobile?"手机 App":width===820?"平板":"桌面"}　{width} × {height}　·　{Math.round(scale*100)}%</small>
  </section>;
}

function Workbench() {
  const [index,scene] = useState(0);
  const [mode,view] = useState(0);
  const [theme,setTheme] = useState("dark");
  const [version,reload] = useState(0);
  useLayoutEffect(()=>{document.documentElement.dataset.theme=theme},[theme]);
  return <div className="bench">
    <header>
      <div className="brand"><img src="/icon.svg" alt=""/>Murmur <small>实时预览</small></div>
      <Select aria-label="场景" value={index} onChange={v=>scene(Number(v))}>
        {scenes.map(([title],i)=><option key={title} value={i}>{title}</option>)}
      </Select>
      <Select aria-label="视口" value={mode} onChange={v=>view(Number(v))}>
        {modes.map(({name,sizes},i)=><option key={name} value={i}>{name} · {sizes.map(s=>s.join("×")).join(" + ")}</option>)}
      </Select>
      <SegmentedTabs label="主题" items={["深色","浅色"]} value={theme==="dark"?"深色":"浅色"}
        onChange={v=>setTheme(v==="深色"?"dark":"light")}/>
      <button aria-label="刷新预览" title="刷新预览" onClick={()=>reload(version+1)}><RotateCw/></button>
      <a href={sceneUrl(index,theme)} target="_blank" rel="noopener" className="popout"><ExternalLink/>新窗口打开</a>
    </header>
    <div className="devices" data-dual={mode===0}>
      {modes[mode].sizes.map(size=><Device key={[index,mode,version,size[0]].join("-")} size={size} index={index} theme={theme}/>)}
    </div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Workbench/>);
