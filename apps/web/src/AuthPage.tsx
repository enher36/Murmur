import { preview } from "./preview/options";
import { useState } from "react";
import type { Auth, RegistrationMode, User } from "@murmur/shared";
import { startup } from "./servers";
import { configureDesktop } from "./desktop";
import { api, base, bearer, session, notify, report } from "./api";
import { deviceId, deviceName, rememberByDefault, rememberToken } from "./auth";
import { getErrors, type ErrorEntry } from "./errors";
import { ErrorBox, SegmentedTabs } from "./ui";

/** Stores the new session for this page load and, if asked, across restarts. */
export async function finishAuth(auth: Auth, remember: boolean) {
  if (auth.token) await configureDesktop(base || location.origin, auth.token, startup);
  rememberToken(auth.token, remember);
  session.csrfToken = auth.csrfToken ?? "";
  session.token = auth.token ?? "";
  return auth.user;
}

export function AuthPage({ setup, login, registrationMode = "closed" }: {
  setup: boolean; login: (u: User) => void; registrationMode?: RegistrationMode;
}) {
  const [error, fail] = useState<ErrorEntry | undefined>(() =>
    preview?.error ? getErrors().find((e) => e.source === "登录") : undefined,
  );
  const [first, set] = useState(setup),
    [busy, wait] = useState(false),
    [tab, choose] = useState(preview?.scene === "register" ? "注册" : "登录");
  const canRegister = !first && registrationMode !== "closed";
  const registering = canRegister && tab === "注册";
  // Previews show the native-shell form without ever touching stored tokens.
  const persistent = bearer || preview?.mobile === true;
  async function submit(form: HTMLFormElement) {
    fail(undefined);
    const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
    if (registering && data.password !== data.confirm) {
      fail(report(Error("两次输入的密码不一致"), "注册"));
      return;
    }
    wait(true);
    try {
      if (first) {
        await api("/auth/setup", "POST", { login: data.login, password: data.password });
        set(false);
        form.reset();
        notify("管理员已创建，请登录", "success");
        return;
      }
      const body = {
        login: data.login,
        password: data.password,
        deviceId: deviceId(),
        deviceName: deviceName(),
        mode: bearer ? "bearer" : "cookie",
        ...(registering && registrationMode === "invite" ? { inviteCode: data.inviteCode } : {}),
      };
      const auth = await api<Auth>(registering ? "/auth/register" : "/auth/login", "POST", body);
      login(await finishAuth(auth, bearer && "remember" in data));
      if (registering) notify("注册成功，欢迎使用 Murmur", "success");
    } catch (e) {
      fail(report(e, first ? "初始化管理员" : registering ? "注册" : "登录"));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <h1>{first || registering ? "创建" : "欢迎"}<span>{first ? "首位管理员" : registering ? "你的账号" : "回来"}</span></h1>
      {canRegister && <SegmentedTabs label="登录或注册" items={["登录", "注册"]} value={tab}
        onChange={(item) => { fail(undefined); choose(item); }} />}
      {error && <ErrorBox error={error} />}
      <form
        className="stack"
        key={registering ? "register" : "login"}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <label>
          用户名
          <input name="login" required autoComplete="username" maxLength={registering ? 64 : undefined} />
        </label>
        <label>
          密码
          <input
            name="password"
            type="password"
            required
            minLength={registering ? 6 : undefined}
            autoComplete={first || registering ? "new-password" : "current-password"}
          />
        </label>
        {registering && <label>
          确认密码
          <input name="confirm" type="password" required minLength={6} autoComplete="new-password" />
        </label>}
        {registering && registrationMode === "invite" && <label>
          邀请码
          <input name="inviteCode" required placeholder="MRM-XXXX-XXXX-XXXX" autoComplete="off"
            autoCapitalize="characters" spellCheck={false} />
          <small>向管理员索取邀请码，账号角色由邀请码决定。</small>
        </label>}
        {!first && persistent && <label className="check">
          <input type="checkbox" name="remember" defaultChecked={rememberByDefault() || preview?.mobile === true} />
          记住登录状态
        </label>}
        <button className="primary" disabled={busy}>
          {busy ? "处理中…" : first ? "初始化" : registering ? "注册并登录" : "登录"}
        </button>
      </form>
    </>
  );
}
