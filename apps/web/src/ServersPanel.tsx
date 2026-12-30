import { useState } from "react";
import { preview } from "./preview/options";
import { isDesktop } from "./desktop";
import { Action, Modal, Select } from "./ui";
import {
  newProfileId,
  activate,
  current,
  isCrossOrigin,
  native,
  probe,
  removeProfile,
  saveProfile,
  servers,
  setAuto,
  type ServerProfile,
} from "./servers";

const modes = { direct: "直连（局域网推荐）", system: "跟随系统代理", custom: "自定义 HTTP(S) 代理" };
const desktop = isDesktop() || preview?.desktop;
export function ServersPanel() {
  const [, render] = useState(0),
    [draft, edit] = useState<ServerProfile>(),
    [removing, askRemove] = useState<ServerProfile>(),
    [error, fail] = useState("");
  const refresh = () => render((n) => n + 1);
  function change(next: Partial<ServerProfile>) {
    edit({ ...draft!, ...next });
    fail("");
  }
  function switchTo(id: string) {
    activate(id);
    if (!preview) location.reload();
    else refresh();
  }
  const creating = !servers.items.some((x) => x.id === draft?.id);
  return (
    <div className="grouped network servers-panel">
      <div className="row">
        <h2 className="grow">服务器</h2>
        <Action
          run={async () => {
            await Promise.all(servers.items.map(probe));
            refresh();
          }}
        >
          全部测速
        </Action>
        <button
          onClick={() => {
            edit({ id: newProfileId(), url: "", name: "", mode: "bearer" });
            fail("");
          }}
        >
          新增档案
        </button>
      </div>
      {servers.items.map((p) => (
        <div key={p.id} className="setting-row">
          <span>
            <span className="entity-tags">
              <strong>{p.name}</strong>
              {p.id === servers.active && <mark>当前</mark>}
              <mark>
                {p.lastLatencyMs != null
                  ? p.lastLatencyMs + " ms"
                  : p.lastCheckedAt
                    ? "不可用"
                    : "未测速"}
              </mark>
            </span>
            <small>
              {p.url || "当前站点"} · {p.mode === "cookie" ? "Cookie" : "Bearer"}
              {desktop && " · " + modes[p.proxyMode ?? "direct"]}
            </small>
          </span>
          <div className="entity-actions">
            {p.id !== servers.active && <button onClick={() => switchTo(p.id)}>切换</button>}
            <Action
              run={async () => {
                await probe(p);
                refresh();
              }}
            >
              测速
            </Action>
            <button
              onClick={() => {
                edit(p);
                fail("");
              }}
            >
              编辑
            </button>
            {servers.items.length > 1 && (
              <button
                type="button"
                className="danger"
                onClick={() => askRemove(p)}
              >
                删除
              </button>
            )}
          </div>
        </div>
      ))}
      <label className="setting-row">
        <span>
          故障自动切换<small>启动时连接失败，切换到延迟最低的可用服务器。</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={servers.autoSelect}
          onChange={(e) => {
            setAuto(e.target.checked);
            refresh();
          }}
        />
      </label>
      {!desktop && (
        <small>Web 和 App 跟随系统网络与代理设置。上游代理可在管理中心的「代理与网络」设置。</small>
      )}
      {draft && (
        <Modal title={creating ? "新增服务器档案" : "编辑服务器档案"} close={() => edit(undefined)}>
          <form
            className="stack provider-form network-form"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                const use = draft.id === servers.active || (native && !current().url);
                saveProfile(draft);
                edit(undefined);
                refresh();
                if (use) switchTo(draft.id);
              } catch (err) {
                fail((err as Error).message);
              }
            }}
          >
            <div className="row">
              {[
                ["家庭局域网", "http://192.168.1.2:3000"],
                ["Tailscale", "http://100.64.0.2:3000"],
              ].map(([name, url]) => (
                <button key={name} type="button" onClick={() => change({ name, url, mode: "bearer" })}>
                  {name}示例
                </button>
              ))}
            </div>
            <label>
              名称
              <input
                required
                maxLength={80}
                value={draft.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
            <label>
              服务器地址
              <input
                type="url"
                required={native}
                placeholder={native ? "https://music.example.com" : "留空使用当前站点"}
                value={draft.url}
                onChange={(e) => change({ url: e.target.value })}
              />
            </label>
            <div>
              认证方式
              <Select
                aria-label="认证方式"
                disabled={native || isCrossOrigin(draft.url)}
                value={native || isCrossOrigin(draft.url) ? "bearer" : draft.mode}
                onChange={(v) => change({ mode: v as ServerProfile["mode"] })}
              >
                <option value="bearer">Bearer</option>
                <option value="cookie">Cookie</option>
              </Select>
            </div>
            <small>
              跨站连接自动使用 Bearer 且需服务端放行当前来源。更换地址或切换为 Cookie 会清除已保存的令牌。
            </small>
            {desktop && (
              <>
                <div>
                  媒体桥代理
                  <Select
                    aria-label="媒体桥代理"
                    value={draft.proxyMode ?? "direct"}
                    onChange={(v) => change({ proxyMode: v as ServerProfile["proxyMode"] })}
                  >
                    {Object.entries(modes).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </div>
                {draft.proxyMode === "custom" && (
                  <label>
                    代理地址
                    <input
                      required
                      type="url"
                      placeholder="http://127.0.0.1:7890"
                      value={draft.proxyUrl ?? ""}
                      onChange={(e) => change({ proxyUrl: e.target.value })}
                    />
                  </label>
                )}
              </>
            )}
            {error && <small role="alert">{error}</small>}
            <button className="primary">保存档案</button>
          </form>
        </Modal>
      )}
      {removing && (
        <Modal title={"删除「" + removing.name + "」？"} close={() => askRemove(undefined)}>
          <div className="stack">
            <p>将移除此服务器档案及本机为它保存的登录令牌。</p>
            <div className="row end">
              <button type="button" onClick={() => askRemove(undefined)}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  const target = removing;
                  const active = target.id === servers.active;
                  askRemove(undefined);
                  removeProfile(target.id);
                  if (active) switchTo(servers.active);
                  refresh();
                }}
              >
                确认删除
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
