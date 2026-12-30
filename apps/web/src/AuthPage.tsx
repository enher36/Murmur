import { preview } from "./preview/options";
import { useState } from "react";
import type { Auth, User } from "@murmur/shared";
import { configureDesktop } from "./desktop";
import { api, base, bearer, session, notify, report } from "./api";
import { getErrors, type ErrorEntry } from "./errors";
import { ErrorBox } from "./ui";

export function AuthPage({ setup, login }: { setup: boolean; login: (u: User) => void }) {
  const [error, fail] = useState<ErrorEntry | undefined>(() =>
    preview?.error ? getErrors().find((e) => e.source === "登录") : undefined,
  );
  const [first, set] = useState(setup),
    [busy, wait] = useState(false);
  async function submit(form: HTMLFormElement) {
    fail(undefined);
    wait(true);
    try {
      const data = Object.fromEntries(new FormData(form));
      if (first) {
        await api("/auth/setup", "POST", data);
        set(false);
        form.reset();
        notify("管理员已创建，请登录", "success");
      } else {
        const deviceId =
          (preview ? "preview" : localStorage.getItem("deviceId")) ||
          Array.from(crypto.getRandomValues(new Uint8Array(16)), (v) =>
            v.toString(16).padStart(2, "0"),
          ).join("");
        if (!preview) localStorage.setItem("deviceId", deviceId);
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
    } catch (e) {
      fail(report(e, first ? "初始化管理员" : "登录"));
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <h1>{first ? "创建" : "欢迎"}<span>{first ? "首位管理员" : "回来"}</span></h1>
      {error && <ErrorBox error={error} />}
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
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
