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
import { api, base, session, report } from "./api";
import { Home, Library, Detail } from "./Library";
import { Lists } from "./Lists";
import { Admin } from "./Admin";
import { player } from "./player/engine";
import { Panel } from "./player/Panel";
import type { ErrorEntry } from "./errors";
import { Diagnostics, ErrorBox, ErrorBoundary, SegmentedTabs, Toast, Skeleton } from "./ui";
import "./style.css";

import { ServersPanel } from "./ServersPanel";
import { bestFallback, activate, native } from "./servers";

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
      if (native && !base) return;
      const fallback = await bestFallback();
      if (fallback) {
        activate(fallback.id);
        location.reload();
        return;
      }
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
          {native && !base ? <p>请先填写 Murmur 服务器地址并保存。</p> : error ? (
            <>
              <small>服务器 · {base || location.origin}</small>
              <ErrorBox error={error} retry={() => location.reload()} label="重新连接" />
            </>
          ) : status === undefined ? (
            <Skeleton />
          ) : (
            <AuthPage setup={status.needsSetup} login={login} registrationMode={status.registrationMode} />
          )}
          <ServersPanel />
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
            <ServersPanel />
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
