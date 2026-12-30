import { useState } from "react";
import { Copy, KeyRound, ShieldCheck, Ticket, UserRound, UserPlus } from "lucide-react";
import type { AdminUser, AuthSettings, Invite, InviteCreated, RegistrationMode } from "@murmur/shared";
import { api, notify, report } from "./api";
import { Action, Modal, SegmentedTabs, Select, useData } from "./ui";

type List<T> = { items: T[] };
const modes: [RegistrationMode, string][] = [["closed", "关闭注册"], ["invite", "邀请码"], ["open", "开放注册"]];
const modeHint: Record<RegistrationMode, string> = {
  closed: "只有管理员可以创建账号。",
  invite: "访客需要有效邀请码才能注册，账号角色由邀请码决定。",
  open: "任何能访问此服务器的人都可以注册普通用户账号。",
};
export const roleLabel = (role: string) => (role === "admin" ? "管理员" : "用户");

export function formatTime(ms: number | null | undefined, now = Date.now()) {
  if (!ms) return "未知";
  const diff = now - ms;
  if (diff >= 0 && diff < 60_000) return "刚刚";
  if (diff >= 0 && diff < 3600_000) return Math.floor(diff / 60_000) + " 分钟前";
  if (diff >= 0 && diff < 86400_000) return Math.floor(diff / 3600_000) + " 小时前";
  return new Date(ms).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Summarises why an invite can no longer be used. */
export function inviteState(invite: Invite, now = Date.now()) {
  if (invite.revokedAt !== null) return ["已撤销", "danger"] as const;
  if (invite.expiresAt !== null && invite.expiresAt <= now) return ["已过期", "warning"] as const;
  if (invite.usedCount >= invite.maxUses) return ["已用完", "muted"] as const;
  return ["可用", "success"] as const;
}

function Access() {
  const settings = useData<AuthSettings>("/admin/auth/settings");
  const [confirm, ask] = useState(false);
  const s = settings.value;
  async function save(patch: Partial<AuthSettings>) {
    try {
      settings.set(await api<AuthSettings>("/admin/auth/settings", "PATCH", patch));
      notify("访问设置已保存", "success");
    } catch (e) {
      report(e, "访问设置");
    }
  }
  return (
    <section className="grouped admin-panel">
      <div className="panel-head"><ShieldCheck /><h2>访问与注册</h2></div>
      {settings.placeholder}
      {s && <>
        <div className="setting-row">
          <span><strong>注册方式</strong><small>{modeHint[s.registrationMode]}</small></span>
          <SegmentedTabs label="注册方式" items={modes.map(([, label]) => label)}
            value={modes.find(([key]) => key === s.registrationMode)![1]}
            onChange={(label) => {
              const next = modes.find(([, l]) => l === label)![0];
              if (next !== s.registrationMode) void save({ registrationMode: next });
            }} />
        </div>
        <div className="setting-row">
          <span><strong>单用户免登录模式</strong>
            <small>开启后，未登录的请求会直接以主管理员身份访问。仅建议在可信的局域网或本机使用。</small></span>
          {s.envSingleUser ? <mark data-tone="accent">由 MURMUR_SINGLE_USER 环境变量启用</mark> :
            <SegmentedTabs label="单用户免登录模式" items={["关闭", "开启"]} value={s.singleUserMode ? "开启" : "关闭"}
              onChange={(item) => {
                if (item === "开启" && !s.singleUserMode) ask(true);
                if (item === "关闭" && s.singleUserMode) void save({ singleUserMode: false });
              }} />}
        </div>
        {s.singleUserMode && <p className="notice" data-tone="warning">
          单用户免登录已生效：同一网络内任何人打开 Murmur 都拥有管理员权限。跨站写请求仍会被拦截。</p>}
      </>}
      {confirm && <Modal title="开启单用户免登录？" close={() => ask(false)}>
        <div className="stack">
          <p className="notice" data-tone="warning">开启后无需登录即可使用全部功能，包括管理后台。请确认服务器没有暴露到公网。</p>
          <div className="row end">
            <button type="button" onClick={() => ask(false)}>取消</button>
            <Action run={async () => { await save({ singleUserMode: true }); ask(false); }}>确认开启</Action>
          </div>
        </div>
      </Modal>}
    </section>
  );
}

function CreateUser({ close, done }: { close: () => void; done: () => void }) {
  const [busy, wait] = useState(false);
  return (
    <Modal title="创建用户" close={close}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        wait(true);
        try {
          await api("/admin/users", "POST", { login: data.login.trim(), password: data.password, role: data.role });
          notify("用户 " + data.login.trim() + " 已创建", "success");
          done();
          close();
        } catch (error) {
          report(error, "创建用户");
        } finally {
          wait(false);
        }
      }}>
        <label>用户名<input name="login" required maxLength={64} pattern="\S+" autoComplete="off" /></label>
        <label>初始密码<input name="password" type="password" required minLength={6} autoComplete="new-password" />
          <small>至少 6 位，用户登录后可在个人设置中修改。</small></label>
        <Select name="role" aria-label="角色" defaultValue="user">
          <option value="user">普通用户</option>
          <option value="admin">管理员</option>
        </Select>
        <button className="primary" disabled={busy}>{busy ? "处理中…" : "创建用户"}</button>
      </form>
    </Modal>
  );
}

function ResetPassword({ user, close }: { user: AdminUser; close: () => void }) {
  const [busy, wait] = useState(false);
  return (
    <Modal title={"重置 " + user.login + " 的密码"} close={close}>
      <form className="stack" onSubmit={async (e) => {
        e.preventDefault();
        const password = String(new FormData(e.currentTarget).get("password"));
        wait(true);
        try {
          await api("/admin/users/" + user.id, "PATCH", { password });
          notify("密码已重置，该用户的其他设备已下线", "success");
          close();
        } catch (error) {
          report(error, "重置密码");
        } finally {
          wait(false);
        }
      }}>
        <label>新密码<input name="password" type="password" required minLength={6} autoComplete="new-password" /></label>
        <small>重置后该用户所有已登录设备都会被下线。</small>
        <button className="primary" disabled={busy}>{busy ? "处理中…" : "重置密码"}</button>
      </form>
    </Modal>
  );
}

function UserRow({ user, me, admins, refresh }: { user: AdminUser; me?: string; admins: number; refresh: () => void }) {
  const [dialog, open] = useState<"" | "reset" | "delete">("");
  const self = user.id === me;
  const lastAdmin = user.role === "admin" && !user.disabled && admins <= 1;
  const patch = async (body: object, message: string) => {
    await api("/admin/users/" + user.id, "PATCH", body);
    notify(message, "success");
    refresh();
  };
  return (
    <div className="entity-row" data-disabled={user.disabled}>
      <UserRound className="entity-icon" />
      <span className="entity-main">
        <strong>{user.login}{self && <mark data-tone="accent">你</mark>}</strong>
        <small>{roleLabel(user.role)} · {user.activeSessions} 个活跃会话{user.createdAt ? " · 创建于 " + formatTime(user.createdAt) : ""}</small>
      </span>
      <span className="entity-tags">
        <mark data-tone={user.role === "admin" ? "accent" : "muted"}>{roleLabel(user.role)}</mark>
        {user.disabled && <mark data-tone="danger">已禁用</mark>}
      </span>
      <span className="entity-actions">
        <Action disabled={lastAdmin} run={() =>
          patch({ role: user.role === "admin" ? "user" : "admin" }, "角色已更新")}>
          {user.role === "admin" ? "设为用户" : "设为管理员"}
        </Action>
        <Action disabled={self || (lastAdmin && !user.disabled)} run={() =>
          patch({ disabled: !user.disabled }, user.disabled ? "已启用 " + user.login : "已禁用 " + user.login + "，其设备已下线")}>
          {user.disabled ? "启用" : "禁用"}
        </Action>
        <button type="button" onClick={() => open("reset")}>重置密码</button>
        <button type="button" className="danger" disabled={self || lastAdmin} onClick={() => open("delete")}>删除</button>
      </span>
      {dialog === "reset" && <ResetPassword user={user} close={() => open("")} />}
      {dialog === "delete" && <Modal title={"删除 " + user.login + "？"} close={() => open("")}>
        <div className="stack">
          <p>该用户的播放进度、收藏、歌单与所有登录会话将被永久删除，此操作无法撤销。</p>
          <div className="row end">
            <button type="button" onClick={() => open("")}>取消</button>
            <Action run={async () => {
              await api("/admin/users/" + user.id, "DELETE");
              notify("已删除 " + user.login, "success");
              open("");
              refresh();
            }}>确认删除</Action>
          </div>
        </div>
      </Modal>}
    </div>
  );
}

function Users({ me }: { me?: string }) {
  const users = useData<List<AdminUser>>("/admin/users");
  const [creating, create] = useState(false);
  const items = users.value?.items;
  const admins = items?.filter((u) => u.role === "admin" && !u.disabled).length ?? 0;
  return (
    <section className="grouped admin-panel">
      <div className="panel-head"><UserRound /><h2>用户</h2>
        {items && <small>{items.length} 个账号 · {admins} 位启用的管理员</small>}
        <button type="button" className="primary" onClick={() => create(true)}><UserPlus />创建用户</button>
      </div>
      <p className="notice">无法禁用或删除自己；系统始终保留至少一位启用的管理员。禁用或重置密码会让该用户的设备立即下线。</p>
      {users.placeholder}
      {items?.map((u) => <UserRow key={u.id} user={u} me={me} admins={admins} refresh={users.refresh} />)}
      {creating && <CreateUser close={() => create(false)} done={users.refresh} />}
    </section>
  );
}

const expiry = [["0", "永不过期"], ["1", "1 小时"], ["24", "24 小时"], ["168", "7 天"], ["720", "30 天"]];
export function InviteCode({ code, close }: { code: string; close: () => void }) {
  const [manual, show] = useState(false);
  return (
    <div className="invite-code" role="status">
      <span><small>新邀请码 · 仅显示这一次</small><code>{code}</code>
        {manual && <small>无法自动复制，请手动选中复制。</small>}</span>
      <button type="button" onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          notify("邀请码已复制", "success");
        } catch {
          show(true);
        }
      }}><Copy />复制</button>
      <button type="button" onClick={close}>完成</button>
    </div>
  );
}

function Invites() {
  const invites = useData<List<Invite>>("/admin/invites");
  const [created, reveal] = useState<string>();
  const [busy, wait] = useState(false);
  return (
    <section className="grouped admin-panel">
      <div className="panel-head"><Ticket /><h2>邀请码</h2></div>
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
        wait(true);
        try {
          const hours = Number(data.expires);
          const invite = await api<InviteCreated>("/admin/invites", "POST", {
            role: data.role, maxUses: Number(data.maxUses) || 1,
            ...(hours ? { expiresInHours: hours } : {}), ...(data.note.trim() ? { note: data.note.trim() } : {}),
          });
          reveal(invite.code);
          form.reset();
          invites.refresh();
        } catch (error) {
          report(error, "生成邀请码");
        } finally {
          wait(false);
        }
      }}>
        <label>角色<Select name="role" aria-label="邀请码角色" defaultValue="user">
          <option value="user">普通用户</option><option value="admin">管理员</option>
        </Select></label>
        <label>可用次数<input name="maxUses" type="number" min={1} max={1000} defaultValue={1} required /></label>
        <label>有效期<Select name="expires" aria-label="有效期" defaultValue="168">
          {expiry.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </Select></label>
        <label>备注<input name="note" maxLength={100} placeholder="例如：给家人" /></label>
        <button className="primary" disabled={busy}><KeyRound />{busy ? "生成中…" : "生成邀请码"}</button>
      </form>
      {created && <InviteCode code={created} close={() => reveal(undefined)} />}
      {invites.placeholder}
      {invites.value?.items.length === 0 && <p>还没有邀请码</p>}
      {invites.value?.items.map((invite) => {
        const [label, tone] = inviteState(invite);
        return (
          <div className="entity-row" key={invite.id} data-disabled={!invite.active}>
            <Ticket className="entity-icon" />
            <span className="entity-main">
              <strong><code>{invite.codePrefix}-····</code></strong>
              <small>{roleLabel(invite.role)} · 已用 {invite.usedCount}/{invite.maxUses} ·{" "}
                {invite.expiresAt ? "到期 " + formatTime(invite.expiresAt) : "永不过期"}{invite.note ? " · " + invite.note : ""}</small>
            </span>
            <span className="entity-tags"><mark data-tone={tone}>{label}</mark></span>
            <span className="entity-actions">
              <Action run={async () => {
                await api("/admin/invites/" + invite.id, "DELETE");
                notify(invite.revokedAt === null ? "邀请码已撤销" : "邀请码已删除", "success");
                invites.refresh();
              }}>{invite.revokedAt === null ? "撤销" : "删除"}</Action>
            </span>
          </div>
        );
      })}
    </section>
  );
}

export function UsersAdmin({ me }: { me?: string }) {
  return (
    <div className="users-admin">
      <Access />
      <Users me={me} />
      <Invites />
    </div>
  );
}
