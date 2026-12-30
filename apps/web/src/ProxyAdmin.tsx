import { useState } from "react";
import type { ProxyScope, ProxyServer, ProxyServers, ProxyTest, ProxyRouting } from "@murmur/shared";
import { api, notify, report } from "./api";
import { Action, Modal, Select, useData } from "./ui";
import { formatError } from "./errors";

const path = "/admin/proxies";
const labels: Record<ProxyScope, string> = {
  asmrone: "ASMR.one",
  dlsite: "DLsite 刮削",
  translation: "AI 字幕翻译",
  asr: "AI 语音识别 (ASR)",
  cloud: "远端网盘 (OpenList / WebDAV / OneDrive)",
};
export const saveRouting = (rules: ProxyRouting) => api<ProxyRouting>(path + "/routing", "PATCH", rules);
function Routing({ data, refresh }: { data: ProxyServers; refresh: () => void }) {
  const [rules, set] = useState(data.routing);
  return (
    <div className="grouped network">
      <div className="row">
        <h2 className="grow">分流规则</h2>
        <Action
          run={async () => {
            await saveRouting(rules);
            notify("分流规则已保存", "success");
            refresh();
          }}
        >
          保存规则
        </Action>
      </div>
      {data.envProxy && <small>未启用默认代理时，将使用环境变量中的代理。</small>}
      {(Object.keys(labels) as ProxyScope[]).map((scope) => (
        <div key={scope} className="setting-row">
          <span>{labels[scope]}</span>
          <Select
            aria-label={labels[scope]}
            value={rules[scope]}
            onChange={(v) => set({ ...rules, [scope]: v })}
          >
            <option value="direct">直连</option>
            <option value="default">使用默认代理</option>
            {data.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name + (p.enabled ? "" : "（已停用）")}
              </option>
            ))}
          </Select>
        </div>
      ))}
      <label className="setting-row">
        <span>
          本地 / 局域网地址自动直连<small>绕过代理，仍需服务器允许访问该地址。</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={rules.bypassLocal}
          onChange={(e) => set({ ...rules, bypassLocal: e.target.checked })}
        />
      </label>
    </div>
  );
}
function Editor({ p, close, refresh }: { p?: ProxyServer; close: () => void; refresh: () => void }) {
  const [busy, set] = useState(false);
  const [clear, clearPassword] = useState(false);
  const [enabled, setEnabled] = useState(p?.enabled ?? true);
  const [isDefault, setIsDefault] = useState(!!p?.isDefault);
  const [confirmMove, askMove] = useState<Record<string, unknown>>();
  async function commit(payload: Record<string, unknown>) {
    set(true);
    try {
      await api(p ? path + "/" + p.id : path, p ? "PATCH" : "POST", payload);
      refresh();
      close();
    } catch (e) {
      report(e);
    } finally {
      set(false);
    }
  }
  async function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const text = (key: string) => String(data.get(key) ?? "");
    const host = text("host").trim(),
      port = Number(text("port")),
      protocol = text("protocol");
    const payload = {
      name: text("name"),
      protocol,
      host,
      port,
      username: text("username") || null,
      password: text("password") || undefined,
      clearPassword: data.has("clearPassword") || undefined,
      enabled,
      isDefault: enabled && isDefault,
    };
    if (
      p?.hasAuth &&
      !text("password") &&
      !data.has("clearPassword") &&
      (host !== p.host || port !== p.port || protocol !== p.protocol)
    ) {
      askMove(payload);
      return;
    }
    await commit(payload);
  }
  return (
    <Modal title={p ? "编辑代理" : "新建代理"} close={close}>
      <form
        className="stack provider-form network-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save(e.currentTarget);
        }}
      >
        <label>
          名称
          <input name="name" required maxLength={100} defaultValue={p?.name} />
        </label>
        <div>
          协议
          <Select aria-label="协议" name="protocol" defaultValue={p?.protocol ?? "http"}>
            {["http", "https", "socks5"].map((x) => (
              <option key={x} value={x}>
                {x.toUpperCase()}
              </option>
            ))}
          </Select>
        </div>
        <div className="proxy-address">
          <label>
            主机
            <input required name="host" defaultValue={p?.host} placeholder="127.0.0.1" />
          </label>
          <label>
            端口
            <input
              required
              name="port"
              type="number"
              min={1}
              max={65535}
              defaultValue={p?.port ?? 7890}
            />
          </label>
        </div>
        <label>
          用户名
          <input
            name="username"
            autoComplete="off"
            defaultValue={p?.username ?? ""}
            placeholder="可选"
          />
        </label>
        <label>
          密码
          <input
            type="password"
            name="password"
            disabled={clear}
            autoComplete="new-password"
            placeholder={p?.hasAuth ? "留空保留原密码" : "可选，需配置主密钥"}
          />
        </label>
        <div className="row">
          {p?.hasAuth && (
            <label>
              <input
                type="checkbox"
                name="clearPassword"
                checked={clear}
                onChange={(e) => clearPassword(e.target.checked)}
              />{" "}
              清空密码
            </label>
          )}
          <label>
            <input
              type="checkbox"
              role="switch"
              name="enabled"
              checked={enabled}
              onChange={(e) => {
                setEnabled(e.target.checked);
                if (!e.target.checked) setIsDefault(false);
              }}
            />{" "}
            启用
          </label>
          <label>
            <input
              type="checkbox"
              role="switch"
              name="isDefault"
              disabled={!enabled}
              checked={enabled && isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />{" "}
            设为默认
          </label>
        </div>
        <button disabled={busy} className="primary">
          保存代理
        </button>
      </form>
      {confirmMove && (
        <Modal title="确认复用凭据？" close={() => askMove(undefined)}>
          <div className="stack">
            <p>代理地址或协议已变更，是否将已保存的代理凭据用于新地址？</p>
            <div className="row end">
              <button type="button" onClick={() => askMove(undefined)}>
                取消
              </button>
              <Action
                run={async () => {
                  const next = confirmMove;
                  askMove(undefined);
                  await commit(next);
                }}
              >
                确认保存
              </Action>
            </div>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
export function ProxyAdmin() {
  const { value, refresh, placeholder } = useData<ProxyServers>(path);
  const [editing, edit] = useState<ProxyServer | "new">();
  const [removing, askRemove] = useState<ProxyServer>();
  const [results, set] = useState<Record<string, string>>({});
  return (
    <div className="proxy-admin">
      <div className="grouped network">
        <div className="row">
          <h2 className="grow">代理服务器</h2>
          <button className="primary" onClick={() => edit("new")}>
            新建代理
          </button>
        </div>
        {placeholder}
        {value && !value.items.length && <p>还没有代理服务器。各服务默认直连。</p>}
        {value?.items.map((p) => {
          const url = path + "/" + p.id;
          return (
            <div className="setting-row" key={p.id}>
              <span>
                <span className="entity-tags">
                  <strong>{p.name}</strong>
                  <mark>{p.protocol.toUpperCase()}</mark>
                  {p.isDefault && <mark>默认</mark>}
                  {!p.enabled && <mark>已停用</mark>}
                </span>
                <small>
                  {p.host.includes(":") ? "[" + p.host + "]" : p.host}:{p.port} ·{" "}
                  {p.hasAuth ? "已配置认证" : "无认证"}
                </small>
                <small role="status">{results[p.id]}</small>
              </span>
              <div className="entity-actions">
                <Action
                  run={async () => {
                    const r = await api<ProxyTest>(url + "/test", "POST");
                    set((old) => ({
                      ...old,
                      [p.id]: r.ok
                        ? r.latencyMs + " ms"
                        : r.status
                          ? "HTTP " + r.status
                          : formatError({ data: { code: r.errorCode } }).title,
                    }));
                  }}
                >
                  测试连接
                </Action>
                <Action
                  run={async () => {
                    await api(url, "PATCH", { enabled: !p.enabled });
                    refresh();
                  }}
                >
                  {p.enabled ? "停用" : "启用"}
                </Action>
                <button onClick={() => edit(p)}>编辑</button>
                <button type="button" className="danger" onClick={() => askRemove(p)}>
                  删除
                </button>
              </div>
            </div>
          );
        })}
      </div>
      {value && <Routing key={JSON.stringify(value.routing)} data={value} refresh={refresh} />}
      {editing && (
        <Editor
          p={editing === "new" ? undefined : editing}
          close={() => edit(undefined)}
          refresh={refresh}
        />
      )}
      {removing && (
        <Modal title={"删除「" + removing.name + "」？"} close={() => askRemove(undefined)}>
          <div className="stack">
            <p>
              {removing.isDefault && !value?.envProxy
                ? "指定此代理及使用默认代理的规则都将恢复直连。"
                : "指定此代理的规则将恢复直连。"}
            </p>
            <div className="row end">
              <button type="button" onClick={() => askRemove(undefined)}>
                取消
              </button>
              <Action
                run={async () => {
                  await api(path + "/" + removing.id, "DELETE");
                  askRemove(undefined);
                  refresh();
                }}
              >
                确认删除
              </Action>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
