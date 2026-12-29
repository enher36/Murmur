import { randomUUID as uuid } from "node:crypto";
import { ProgressInput } from "@murmur/shared";
import { Repository } from "./base.js";
export class Personal extends Repository {
  progress(user: string, work: string) {
    return {
      items: this.all("select * from playback_progress where user_id=? and work_id=?", user, work),
      resume: this.one("select * from work_resume where user_id=? and work_id=?", user, work),
    };
  }
  resume(user: string) {
    return this.all("select * from work_resume where user_id=? order by updated_at desc,work_id", user);
  }
  saveProgress(user: string, track: string, device: string, input: ProgressInput) {
    const p = ProgressInput.parse(input);
    return this.transaction(() => {
      const t = this.one("select work_id from tracks where id=?", track);
      if (!t) throw Error("NOT_FOUND");
      const work = String(t.work_id),
        now = Date.now();
      const progress = this.one(
          "select * from playback_progress where user_id=? and track_id=?",
          user,
          track,
        ),
        resume = this.one("select * from work_resume where user_id=? and work_id=?", user, work);
      if ((progress?.version ?? 0) !== p.trackVersion || (resume?.version ?? 0) !== p.resumeVersion)
        throw Object.assign(Error("VERSION_CONFLICT"), { status: 409, progress, resume });
      this.run(
        "insert into playback_progress(user_id,work_id,track_id,position_ms,completed,version,device_id,updated_at) values(?,?,?,?,?,?,?,?) on conflict(user_id,track_id) do update set position_ms=excluded.position_ms,completed=excluded.completed,version=excluded.version,device_id=excluded.device_id,updated_at=excluded.updated_at",
        user,
        work,
        track,
        p.positionMs,
        +p.completed,
        p.trackVersion + 1,
        device,
        now,
      );
      this.run(
        "insert into work_resume(user_id,work_id,track_id,version,updated_at) values(?,?,?,?,?) on conflict(user_id,work_id) do update set track_id=excluded.track_id,version=excluded.version,updated_at=excluded.updated_at",
        user,
        work,
        track,
        p.resumeVersion + 1,
        now,
      );
      return { trackVersion: p.trackVersion + 1, resumeVersion: p.resumeVersion + 1, updatedAt: now };
    });
  }
  favorite(user: string, work: string, add: boolean) {
    if (add)
      this.run(
        "insert into favorites(user_id,work_id,created_at) values(?,?,?) on conflict do nothing",
        user,
        work,
        Date.now(),
      );
    else this.run("delete from favorites where user_id=? and work_id=?", user, work);
  }
  isFavorite(user: string, work: string) {
    return !!this.one("select 1 from favorites where user_id=? and work_id=?", user, work);
  }
  favorites(user: string) {
    return this.all("select * from favorites where user_id=? order by created_at desc,work_id", user);
  }
  createPlaylist(user: string, name: string) {
    const id = uuid();
    this.run(
      "insert into playlists(id,user_id,name,created_at) values(?,?,?,?)",
      id,
      user,
      name,
      Date.now(),
    );
    return id;
  }
  playlists(user: string) {
    return this.all("select * from playlists where user_id=?", user);
  }
  playlist(user: string, id: string) {
    const list = this.one("select * from playlists where id=? and user_id=?", id, user);
    if (!list) throw Error("NOT_FOUND");
    return {
      list,
      items: this.all(
        "select p.*, t.title, t.work_id, (t.state='available' and w.state='available' and s.enabled) available from playlist_items p join tracks t on t.id=p.track_id join works w on w.id=t.work_id join sources s on s.id=w.source_id where playlist_id=? order by ordinal",
        id,
      ),
    };
  }
  editPlaylist(
    user: string,
    id: string,
    revision: number,
    change:
      { name: string } | { add: string } | { remove: string } | { order: string[] } | { delete: true },
  ) {
    return this.transaction(() => {
      const { list, items } = this.playlist(user, id);
      if (list.revision !== revision) throw Object.assign(Error("REVISION_CONFLICT"), { status: 412 });
      if ("delete" in change) {
        this.run("delete from playlists where id=?", id);
        return;
      }
      const now = Date.now();
      this.run(
        "update playlists set revision=revision+1,name=?,updated_at=? where id=?",
        "name" in change ? change.name : list.name,
        now,
        id,
      );
      if ("add" in change)
        this.run(
          "insert into playlist_items(id,playlist_id,track_id,ordinal) values(?,?,?,?)",
          uuid(),
          id,
          change.add,
          items.length,
        );
      if ("remove" in change || "order" in change) {
        const ids = new Set(items.map((i) => String(i.id)));
        if ("remove" in change) {
          if (!ids.delete(change.remove)) throw Error("NOT_FOUND");
          this.run("delete from playlist_items where playlist_id=? and id=?", id, change.remove);
        }
        const order = "order" in change ? change.order : [...ids];
        if (order.length !== ids.size || order.some((i) => !ids.delete(i))) throw Error("INVALID_ORDER");
        this.run("update playlist_items set ordinal=-1-ordinal where playlist_id=?", id);
        order.forEach((item, i) =>
          this.run(
            "update playlist_items set ordinal=?,updated_at=? where playlist_id=? and id=?",
            i,
            now,
            id,
            item,
          ),
        );
      }
      return this.playlist(user, id);
    });
  }
}
