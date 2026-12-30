import { useState } from "react";
import { Globe, KeyRound, Laptop, MonitorSmartphone, Smartphone, UserRound } from "lucide-react";
import type { DeviceSession, DeviceSessions, RevokeResult, User } from "@murmur/shared";
import { api, notify, report } from "./api";
import { Action, useData } from "./ui";
import { formatTime, roleLabel } from "./UsersAdmin";

function DeviceIcon({ name }: { name: string | null }) {
  if (name === "Murmur App" || /iOS|Android/.test(name ?? "")) return <Smartphone className="entity-icon" />;
  if (name === "Murmur 桌面端") return <Laptop className="entity-icon" />;
  return name ? <Globe className="entity-icon" /> : <MonitorSmartphone className="entity-icon" />;
}

export function SingleUserBadge() {
  return <mark data-tone="accent" className="single-user">单用户免登录模式</mark>;
}

export function ChangePassword({ single, done }: { single?: boolean; done?: () => void }) {
  const [busy, wait] = useState(false);
  return (
    <section className="grouped admin-panel">
      <div className="panel-head"><KeyRound /><h2>修改密码</h2></div>
      {single && <p className="notice">当前处于单用户免登录模式。如果不知道当前密码，可在「管理中心 · 用户与权限」中直接重置。</p>}
      <form className="form-grid" onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
        if (data.newPassword !== data.confirm) return notify("两次输入的新密码不一致", "error");
        wait(true);
        try {
          await api("/auth/password", "POST", { currentPassword: data.currentPassword, newPassword: data.newPassword });
          form.reset();
          notify("密码已更新，其他设备已下线", "success");
          done?.();
        } catch (error) {
          report(error, "修改密码");
        } finally {
          wait(false);
        }
      }}>
        <label>当前密码<input name="currentPassword" type="password" required autoComplete="current-password" /></label>
        <label>新密码<input name="newPassword" type="password" required minLength={6} autoComplete="new-password" /></label>
        <label>确认新密码<input name="confirm" type="password" required minLength={6} autoComplete="new-password" /></label>
        <button className="primary" disabled={busy}>{busy ? "处理中…" : "更新密码"}</button>
      </form>
      <small>新密码至少 6 位。修改后，除当前设备外的所有登录会话都会失效。</small>
    </section>
  );
}

export function DeviceRow({ device, revoke }: { device: DeviceSession; revoke: () => Promise<void> }) {
  return (
    <div className="entity-row">
      <DeviceIcon name={device.deviceName} />
      <span className="entity-main">
        <strong>{device.deviceName || "未知设备"}{device.current && <mark data-tone="success">当前设备</mark>}</strong>
        <small>{device.ip ?? "未知 IP"} · 最近活跃 {formatTime(device.lastSeenAt ?? device.createdAt)}
          {device.createdAt ? " · 登录于 " + formatTime(device.createdAt) : ""}</small>
      </span>
      {!device.current && <span className="entity-actions"><Action run={revoke}>下线</Action></span>}
    </div>
  );
}

export function Devices() {
  const devices = useData<DeviceSessions>("/me/sessions");
  const items = devices.value?.items;
  const others = items?.filter((d) => !d.current).length ?? 0;
  return (
    <section className="grouped admin-panel devices">
      <div className="panel-head"><MonitorSmartphone /><h2>已登录设备</h2>
        {items && <small>{items.length} 台设备</small>}
        <Action disabled={!others} run={async () => {
          const { revoked } = await api<RevokeResult>("/me/sessions/revoke-others", "POST");
          notify("已让 " + revoked + " 台其他设备下线", "success");
          devices.refresh();
        }}>踢出其他全部设备</Action>
      </div>
      {devices.placeholder}
      {items?.length === 0 && <p>当前没有登录会话。</p>}
      {items?.map((d) => <DeviceRow key={d.id} device={d} revoke={async () => {
        await api("/me/sessions/" + d.id, "DELETE");
        notify((d.deviceName || "设备") + " 已下线", "success");
        devices.refresh();
      }} />)}
    </section>
  );
}

export function AccountSettings({ user, server, logout }: {
  user: User; server: string; logout: () => Promise<void>;
}) {
  const [version, bump] = useState(0);
  return (
    <div className="account-settings">
      <section className="grouped admin-panel account-card">
        <div className="entity-row">
          <UserRound className="entity-icon avatar" />
          <span className="entity-main">
            <strong>{user.login}<mark data-tone={user.role === "admin" ? "accent" : "muted"}>{roleLabel(user.role)}</mark></strong>
            <small>{server}</small>
          </span>
          <span className="entity-actions">
            {user.singleUserMode ? <SingleUserBadge /> : <Action run={logout}>退出登录</Action>}
          </span>
        </div>
        {user.singleUserMode && <p className="notice">服务器已开启单用户免登录，本设备无需登录即可访问，因此不提供退出登录。</p>}
      </section>
      <ChangePassword single={user.singleUserMode} done={() => bump(version + 1)} />
      <Devices key={version} />
    </div>
  );
}
