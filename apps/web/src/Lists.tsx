import type { Playlist, Track, Work } from "@murmur/shared";
import { ArrowUp, ArrowDown, Trash2, Play } from "lucide-react";
import { all, api, notify, report } from "./api";
import { Action, Modal, useData } from "./ui";
import { player, songs } from "./player/engine";
const path = "/me/playlists";
function create(name: string) {
  return api<Playlist>(path, "POST", { name });
}
function change(list: Playlist, method: string, suffix = "", body?: unknown) {
  return api<Playlist>(path + "/" + list.id + suffix, method, body, list.revision);
}
function NewList({ done }: { done: (p: Playlist) => Promise<void> | void }) {
  return (
    <form
      className="row my-4"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        create(String(new FormData(form).get("name")))
          .then(done)
          .then(() => form.reset())
          .catch(report);
      }}
    >
      <input name="name" placeholder="新歌单名称" required />
      <button className="primary">新建歌单</button>
    </form>
  );
}
export function AddToList({ track, close }: { track: Track; close: () => void }) {
  const lists = useData(path, () => all<Playlist>(path));
  async function add(list: Playlist) {
    try {
      await change(list, "POST", "/items", { trackId: track.id });
      notify("已加入「" + list.name + "」");
      close();
    } finally {
      lists.refresh();
    }
  }
  return (
    <Modal title="加入歌单" close={close}>
      <NewList done={add} />
      {lists.placeholder}
      <div className="row">
        {lists.value?.map((l) => (
          <Action key={l.id} run={() => add(l)}>
            {l.name}
          </Action>
        ))}
      </div>
    </Modal>
  );
}
export function Lists() {
  const { value, placeholder, refresh } = useData(path, () => all<Playlist>(path));
  return (
    <>
      <h1>我的<span>歌单</span></h1>
      <NewList done={refresh} />
      {placeholder}
      {value?.map((l) => {
        const edit = (method: string, suffix = "", body?: unknown) =>
          change(l, method, suffix, body).finally(refresh);
        const move = (i: number, d: number) => {
          const itemIds = l.items.map((t) => t.id);
          [itemIds[i], itemIds[i + d]] = [itemIds[i + d], itemIds[i]];
          return edit("PUT", "/order", { itemIds });
        };
        const play = async (start: number) => {
          player.fx.unlock();
          const items = l.items.slice(start).filter((t) => t.available && t.workId);
          const works = new Map<string, Work>();
          await Promise.all(
            [...new Set(items.map((t) => t.workId!))].map(async (id) =>
              works.set(id, await api<Work>("/works/" + id)),
            ),
          );
          player.start(
            items.flatMap((item) =>
              songs(works.get(item.workId!)!).filter((s) => s.track.id === item.trackId),
            ),
          );
        };
        return (
          <section className="grouped" key={l.id}>
            <div className="row">
              <h2 className="grow">
                {l.name} · {l.items.length}
              </h2>
              <Action disabled={!l.items.length} run={() => play(0)}>
                <Play />
                播放
              </Action>
              <Action
                run={async () => {
                  const name = prompt("歌单名称", l.name)?.trim();
                  if (name) await edit("PATCH", "", { name });
                }}
              >
                重命名
              </Action>
              <Action
                run={async () => {
                  if (confirm("删除歌单「" + l.name + "」？")) await edit("DELETE");
                }}
              >
                删除
              </Action>
            </div>
            {l.items.map((t, i) => (
              <div key={t.id} className="item">
                <button
                  className="grow text-left"
                  disabled={!t.available}
                  onClick={() => play(i).catch(report)}
                >
                  {t.title ?? t.trackId}
                  {!t.available && " · 不可用"}
                </button>
                <Action disabled={!i} run={() => move(i, -1)}>
                  <ArrowUp aria-label="上移" />
                </Action>
                <Action disabled={i === l.items.length - 1} run={() => move(i, 1)}>
                  <ArrowDown aria-label="下移" />
                </Action>
                <Action run={() => edit("DELETE", "/items/" + t.id)}>
                  <Trash2 aria-label="移除" />
                </Action>
              </div>
            ))}
          </section>
        );
      })}
    </>
  );
}
