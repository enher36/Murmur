import { preview } from "./preview/options";
import { AuthPage } from "./AuthPage";
import { Me, MobileNav } from "./Shell";
import { useShell, syncStatusBar, isMobile } from "./mobile";
import { clearDesktop, isDesktop } from "./desktop";
import { forgetToken, restoreSession } from "./auth";
import { AccountSettings } from "./AccountSettings";
import { useLayoutEffect, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { switchTheme } from "./theme";
import { Discover } from "./Discover";
import { Sources } from "./Sources";
import { HardDrive, Compass, House, LibraryBig, Heart, ListMusic, Server, Settings } from "lucide-react";
import type { AuthStatus, User } from "@murmur/shared";
import { api, base, bearer, session, notify, report } from "./api";
import { Home, Library, Detail } from "./Library";
import { Lists } from "./Lists";
import { Admin } from "./Admin";
import { player } from "./player/engine";
import { Panel } from "./player/Panel";
import type { ErrorEntry } from "./errors";
import { Diagnostics, ErrorBox, ErrorBoundary, Accordion, SegmentedTabs, Toast, Skeleton } from "./ui";
import "./style.css";

function Connection() {
  const shell = useShell();
  const form = (
      <form
        className="stack mt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview) return;
          const data = new FormData(e.currentTarget),
            value = String(data.get("url")).trim();
          if (value) {
            if (!URL.canParse(value)) return notify("服务器地址无效");
            const url = new URL(value);
            if (
              !/^https?:$/.test(url.protocol) ||
              url.username ||
              url.password ||
              url.search ||
              url.hash
            )
              return notify("请填写不含凭据和查询参数的 HTTP(S) 地址");
          }
          // A token belongs to one server/mode; never replay it after switching.
          const nextMode = isMobile() || isDesktop() || data.has("bearer") ? "bearer" : "cookie";
          if (value.replace(/\/+$/, "") !== base || nextMode !== "bearer") forgetToken();
          localStorage.setItem("server", value.replace(/\/+$/, ""));
          localStorage.setItem("mode", nextMode);
          location.reload();
        }}
      >
        <label>
          {shell ? "Murmur 服务器地址" : "Server Base URL"}
          <input type="url" name="url" defaultValue={base} required={isMobile()} placeholder={shell ? "http://192.168.1.2:3000" : "留空使用当前站点"} />
        </label>
        {shell && <button type="button" className="example" onClick={e=>{
          const input = e.currentTarget.form!.elements.namedItem("url") as HTMLInputElement;
          input.value="http://192.168.1.2:3000";
          input.focus();
        }}>填入局域网示例</button>}
        <label>
          <input type="checkbox" name="bearer" defaultChecked={bearer} disabled={isDesktop() || isMobile()} /> 使用 Bearer 模式
        </label>
        <small>跨域需要服务端允许当前来源。Bearer 模式下勾选「记住登录状态」会把令牌保存在本机，退出登录、令牌失效或更换服务器地址时自动清除；不勾选则只保存在内存中。</small>
        <button className={shell && !base && isMobile() ? "primary" : ""}>保存并重新加载</button>
      </form>
  );
  return shell ? form : <Accordion title="服务器与认证">{form}</Accordion>;
}
const nav = [
  ["home", "首页", House],
  ["discover", "发现", Compass],
  ["library", "作品库", LibraryBig],
  ["favorites", "收藏", Heart],
  ["lists", "歌单", ListMusic],
  ["sources", "源管理", HardDrive],
  ["admin", "管理", Server],
  ["settings", "设置", Settings],
] as const;
const logo = (
  <div className="brand">
    <img src="/icon.svg" alt="" />
    Murmur
  </div>
);
const root = document.documentElement;
root.dataset.theme = preview?.theme ?? (localStorage.getItem("theme") === "light" ? "light" : "dark");

if (preview?.mobile || isMobile()) root.dataset.mobile = "true";
history.replaceState({...history.state, murmurEntry:true}, "");

function App() {
  const shell = useShell();
  useLayoutEffect(()=>{
    root.toggleAttribute("data-shell", shell);
    if (shell) root.dataset.platform = "ios";
    else delete root.dataset.platform;
  },[shell]);
  const [theme, changeTheme] = useState(root.dataset.theme!);
  useEffect(()=>syncStatusBar(theme),[theme]);
  useEffect(() => {
    if (!preview) return;
    function receive(e: MessageEvent) {
      if (e.origin !== location.origin || e.source !== parent || e.data?.type !== "preview-theme") return;
      if (e.data.theme === "dark" || e.data.theme === "light") {
        root.dataset.theme = e.data.theme;
        changeTheme(e.data.theme);
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, []);
  const appearance = <SegmentedTabs label="外观" items={["深色", "浅色"]}
    value={theme === "dark" ? "深色" : "浅色"} onChange={(item, button) => {
      const next = item === "深色" ? "dark" : "light";
      if (next === theme) return;
      switchTheme(button, () => {
        root.dataset.theme = next;
        flushSync(() => changeTheme(next));
        if (!preview) localStorage.setItem("theme", next);
      });
    }} />;
  const [user, login] = useState<User>(),
    [status, setStatus] = useState<AuthStatus>(),
    [error, fail] = useState<ErrorEntry>();
  const [hash, route] = useState(location.hash);
  const [path, query = ""] = hash.slice(1).split("?");
  const [page, id] = path.split("/");
  const admin = user?.role === "admin";
  function clear() {
    player.reset();
    void clearDesktop().catch(report);
    session.csrfToken = session.token = "";
    forgetToken();
    login(undefined);
    setStatus((s) => s && { ...s, needsSetup: false });
  }
  useEffect(() => {
    async function init() {
      if (isMobile() && !base) return;
      const { status: next, user: me } = await restoreSession();
      if (me) login(me);
      setStatus(next);
    }
    init().catch((e) => fail(report(e, "连接服务器")));
    const change = () => {
      if (!history.state?.murmurEntry) history.replaceState({murmurEntry:true,murmurBack:true},"");
      route(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", change);
    window.addEventListener("expired", clear);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("expired", clear);
    };
  }, []);
  async function logout() {
    await player.save();
    await api("/auth/logout", "POST");
    clear();
  }
  if (!user)
    return (
      <div className="auth">
        <section>
          {logo}
          {isMobile() && !base ? <p>请先填写 Murmur 服务器地址并保存。</p> : error ? (
            <>
              <small>服务器 · {base || location.origin}</small>
              <ErrorBox error={error} retry={() => location.reload()} label="重新连接" />
            </>
          ) : status === undefined ? (
            <Skeleton />
          ) : (
            <AuthPage setup={status.needsSetup} login={login} registrationMode={status.registrationMode} />
          )}
          <Connection />
        </section>
      </div>
    );
  return (
    <>
      {shell ? <MobileNav page={page} id={id}/> : <nav aria-label="主导航">
        {logo}
        {nav
          .filter(([key]) => !["admin","sources"].includes(key) || admin)
          .map(([key, title, Icon]) => (
            <a
              key={key}
              href={"#" + key}
              aria-current={(page === "work" ? "library" : page || "home") === key}
            >
              <Icon />
              {title}
            </a>
          ))}
        {appearance}
      </nav>}
      <main key={hash}>
        {page === "me" ? <Me login={user.login} admin={admin} single={user.singleUserMode} server={base || location.origin} appearance={appearance} logout={logout}/> : page === "discover" ? (
          <Discover code={id} query={query} admin={admin} />
        ) : page === "library" || page === "favorites" ? (
          <Library query={query} favorites={page === "favorites"} />
        ) : page === "work" && /^[a-f\d-]{36}$/i.test(id) ? (
          <Detail id={id} admin={admin} />
        ) : page === "lists" ? (
          <Lists />
        ) : page === "sources" && admin ? <Sources/> : page === "admin" && admin ? (
          <Admin me={user.id} tab={new URLSearchParams(query).get("tab") ?? undefined} />
        ) : page === "settings" ? (
          <>
            <h1>个人<span>设置</span></h1>{appearance}
            <AccountSettings user={user} server={base || location.origin} logout={logout} />
            <Connection />
            <Diagnostics />
          </>
        ) : (
          <Home />
        )}
      </main>
      <Panel />
    </>
  );
}
function mount() {
createRoot(document.getElementById("root")!).render(
  <>
    <Toast />
    <ErrorBoundary><App /></ErrorBoundary>
  </>,
);
}
const initialPreview = preview;
if (initialPreview) {
  void import("./preview/mock").then(({ activate }) => {
    activate(initialPreview, player);
    mount();
  });
} else mount();
if (!preview && !isDesktop() && !isMobile() && import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(report);
