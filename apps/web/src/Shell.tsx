import { ChevronLeft, ChevronRight, User, House, Compass, LibraryBig, Heart, ListMusic, Server, Settings } from "lucide-react";
import type { ReactNode } from "react";
import { Action, Diagnostics } from "./ui";

const tabs = [["home","首页",House],["discover","发现",Compass],["library","媒体库",LibraryBig],["me","我的",User]] as const;
const links = [["favorites","我的收藏",Heart],["lists","我的歌单",ListMusic],["admin","管理后台",Server],["settings","服务器与账号",Settings]] as const;

export function MobileNav({page,id}:{page:string;id?:string}) {
  const child = links.find(([key])=>key===page);
  const parent = child ? "me" : page==="work" ? "library" : page || "home";
  const detail = page==="work" || (page==="discover" && id);
  function back() {
    if (history.state?.murmurBack) history.back();
    else location.replace("#"+parent);
  }
  return <>
    <header className="mobile-head">
      {(child || detail) && <button onClick={back}><ChevronLeft/>返回</button>}
      <strong>{child?.[1] ?? (detail ? "作品详情" : tabs.find(([key])=>key===parent)?.[1])}</strong>
    </header>
    <nav aria-label="主导航">{tabs.map(([key,title,Icon])=>
      <a key={key} href={"#"+key} aria-current={parent===key}><Icon/>{title}</a>)}</nav>
  </>;
}

export function Me({login,admin,server,appearance,logout}:{
  login:string;admin:boolean;server:string;appearance:ReactNode;logout:()=>Promise<void>
}) {
  const rows = links.map(([key,title,Icon])=> key==="admin" && !admin ? null :
    <a href={"#"+key} key={key}><Icon/><span>{title}
      {key==="admin" && <small>存储源 · 刮削 · 翻译 · 语音识别</small>}</span><ChevronRight/></a>);
  return <div className="account stack">
    <section className="profile"><User/><div><strong>{login}</strong> <mark>{admin?"管理员":"用户"}</mark><small>{server}</small></div></section>
    <section>{rows.slice(0,2)}</section>
    <section><div className="appearance">外观主题{appearance}</div>{rows.slice(2)}<Diagnostics/></section>
    <section><Action run={logout}>退出登录</Action></section>
  </div>;
}
