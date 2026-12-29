import { Me, MobileNav } from "./Shell";
import { useShell, syncStatusBar, isMobile } from "./mobile";
import { clearDesktop, configureDesktop, isDesktop } from "./desktop";
import { useLayoutEffect, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { switchTheme } from "./theme";
import { Discover } from "./Discover";
import { Compass, House, LibraryBig, Heart, ListMusic, Server, Settings } from "lucide-react";
import type { Auth, User } from "@murmur/shared";
import { api, base, bearer, session, notify, report, Failure } from "./api";
import { Home, Library, Detail } from "./Library";
import { Lists } from "./Lists";
import { Admin } from "./Admin";
import { player } from "./player/engine";
import { Panel } from "./player/Panel";
import { Action, Accordion, SegmentedTabs, Toast, Skeleton } from "./ui";
import "./style.css";

function Connection() {
  const shell = useShell();
  const form = (
      <form
        className="stack mt-4"
        onSubmit={(e) => {
          e.preventDefault();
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
          localStorage.setItem("server", value.replace(/\/+$/, ""));
          localStorage.setItem("mode", isMobile() || isDesktop() || data.has("bearer") ? "bearer" : "cookie");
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
        <small>跨域需要服务端允许当前来源。Bearer 令牌只保存在内存中，刷新后需重新登录。</small>
        <button className={shell && !base && isMobile() ? "primary" : ""}>保存并重新加载</button>
      </form>
  );
  return shell ? form : <Accordion title="服务器与认证">{form}</Accordion>;
}
function AuthPage({ setup, login }: { setup: boolean; login: (u: User) => void }) {
  const [first, set] = useState(setup),
    [busy, wait] = useState(false);
  async function submit(form: HTMLFormElement) {
    wait(true);
    try {
      const data = Object.fromEntries(new FormData(form));
      if (first) {
        await api("/auth/setup", "POST", data);
        set(false);
        form.reset();
        notify("管理员已创建，请登录");
      } else {
        const deviceId =
          localStorage.getItem("deviceId") ||
          Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
            v.toString(16).padStart(2, "0"),
          ).join("");
        localStorage.setItem("deviceId", deviceId);
        const auth = await api<Auth>("/auth/login", "POST", {
          ...data,
          deviceId,
          mode: bearer ? "bearer" : "cookie",
        });
        if (auth.token) await configureDesktop(base || location.origin, auth.token);
        session.csrfToken = auth.csrfToken ?? "";
        session.token = auth.token ?? "";
        login(auth.user);
      }
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <h1>{first ? "创建" : "欢迎"}<span>{first ? "首位管理员" : "回来"}</span></h1>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit(e.currentTarget).catch(report);
        }}
      >
        <label>
          用户名
          <input name="login" required autoComplete="username" />
        </label>
        <label>
          密码
          <input
            name="password"
            type="password"
            required
            autoComplete={first ? "new-password" : "current-password"}
          />
        </label>
        <button className="primary" disabled={busy}>
          {first ? "初始化" : "登录"}
        </button>
      </form>
    </>
  );
}
const nav = [
  ["home", "首页", House],
  ["discover", "发现", Compass],
  ["library", "作品库", LibraryBig],
  ["favorites", "收藏", Heart],
  ["lists", "歌单", ListMusic],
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
root.dataset.theme = localStorage.getItem("theme") === "light" ? "light" : "dark";

if (isMobile()) root.dataset.mobile = "true";
history.replaceState({...history.state, murmurEntry:true}, "");

function App() {
  const shell = useShell();
  useLayoutEffect(()=>{root.toggleAttribute("data-shell", shell)},[shell]);
  const [theme, changeTheme] = useState(root.dataset.theme!);
  useEffect(()=>syncStatusBar(theme),[theme]);
  const appearance = <SegmentedTabs label="外观" items={["深色", "浅色"]}
    value={theme === "dark" ? "深色" : "浅色"} onChange={(item, button) => {
      const next = item === "深色" ? "dark" : "light";
      if (next === theme) return;
      switchTheme(button, () => {
        root.dataset.theme = next;
        flushSync(() => changeTheme(next));
        localStorage.setItem("theme", next);
      });
    }} />;
  const [user, login] = useState<User>(),
    [setup, set] = useState<boolean>(),
    [error, fail] = useState("");
  const [hash, route] = useState(location.hash);
  const [path, query = ""] = hash.slice(1).split("?");
  const [page, id] = path.split("/");
  const admin = user?.role === "admin";
  function clear() {
    player.reset();
    void clearDesktop().catch(report);
    session.csrfToken = session.token = "";
    login(undefined);
    set(false);
  }
  useEffect(() => {
    async function init() {
      if (isMobile() && !base) return;
      if (isDesktop()) await clearDesktop();
      const { needsSetup } = await api<{ needsSetup: boolean }>("/auth/status");
      if (!needsSetup && !bearer) {
        try {
          const me = await api<User & { csrfToken: string }>("/auth/me");
          session.csrfToken = me.csrfToken;
          login(me);
        } catch (e) {
          if (!(e instanceof Failure && e.status === 401)) throw e;
        }
      }
      set(needsSetup);
    }
    init().catch((e) => fail(String(e)));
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
              <p>{error}</p>
              <button onClick={() => location.reload()}>重新连接</button>
            </>
          ) : setup === undefined ? (
            <Skeleton />
          ) : (
            <AuthPage setup={setup} login={login} />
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
          .filter(([key]) => key !== "admin" || admin)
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
        {page === "me" ? <Me login={user.login} admin={admin} server={base || location.origin} appearance={appearance} logout={logout}/> : page === "discover" ? (
          <Discover code={id} query={query} admin={admin} />
        ) : page === "library" || page === "favorites" ? (
          <Library query={query} favorites={page === "favorites"} />
        ) : page === "work" && /^[a-f\d-]{36}$/i.test(id) ? (
          <Detail id={id} admin={admin} />
        ) : page === "lists" ? (
          <Lists />
        ) : page === "admin" && admin ? (
          <Admin />
        ) : page === "settings" ? (
          <>
            <h1>个人<span>设置</span></h1>{appearance}
            <h2>
              {user.login} · {admin ? "管理员" : "用户"}
            </h2>
            <Action run={logout}>退出登录</Action>
            <Connection />
          </>
        ) : (
          <Home />
        )}
      </main>
      <Panel />
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <>
    <Toast />
    <App />
  </>,
);
if (!isDesktop() && !isMobile() && import.meta.env.PROD && "serviceWorker" in navigator)
  void navigator.serviceWorker.register("/sw.js").catch(report);
