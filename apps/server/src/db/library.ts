import { randomUUID as uuid } from "node:crypto";
import { Repository } from "./base.js";
export interface IndexedTrack {
  key: string;
  title: string;
  disc: number;
  sort: number;
  mime: string;
  size: number;
  etag?: string;
  mtime?: number;
  providerId?: string;
  fingerprint?: string;
  durationMs?: number;
  subtitles: { key: string; format: string; lang?: string; etag?: string }[];
}
export interface ScanRef {
  id: string;
  source: string;
  generation: number;
}
export class Library extends Repository {
  search(user: string, q: URLSearchParams) {
    const where = ["s.enabled=1"],
      args: string[] = [];
    for (const [key, table] of Object.entries({
      tag: "tags",
      circle: "circles",
      va: "vas",
      source: "",
    })) {
      const ids = q.getAll(key + "Id").flatMap((v) => v.split(","));
      if (!ids.length) continue;
      const list = "(" + ids.map(() => "?").join(",") + ")";
      where.push(
        table
          ? "exists(select 1 from work_" +
              table +
              " r where r.work_id=w.id and r." +
              key +
              "_id in " +
              list +
              ")"
          : "w.source_id in " + list,
      );
      args.push(...ids);
    }
    if (q.get("q")) {
      where.push("instr(lower(w.title||' '||coalesce(w.external_code,'')),lower(?))>0");
      args.push(q.get("q")!);
    }
    if (q.has("favorite")) {
      where.push(
        (q.get("favorite") === "true" ? "" : "not ") +
          "exists(select 1 from favorites f where f.user_id=? and f.work_id=w.id)",
      );
      args.push(user);
    }
    const order =
      new Map([
        ["title", "w.title collate nocase"],
        ["releaseDate", "w.release_date desc"],
        ["added", "w.rowid desc"],
        ["updatedAt", "w.updated_at desc"],
        ["-title", "w.title desc"],
      ]).get(q.get("sort") ?? "") ?? "w.updated_at desc";
    return this.all(
      "select w.id from works w join sources s on s.id=w.source_id where " +
        where.join(" and ") +
        " order by " +
        order +
        ",w.id",
      ...args,
    );
  }
  works(source: string) {
    return this.all("select * from works where source_id=? order by root_key", source);
  }
  work(id: string) {
    return this.one("select * from works where id=?", id);
  }
  track(id: string) {
    return this.one("select * from tracks where id=?", id);
  }
  tracks(work: string) {
    return this.all("select * from tracks where work_id=? order by disc_no,sort_no", work);
  }
  cacheSubtitle(
    work: string,
    { track, key, hash, format }: { track: string; key: string; hash: string; format: string },
  ) {
    this.run(
      `insert into subtitles(id,track_id,file_key,format,cache_hash,seen_generation,state)
 select ?,id,?,?,?,seen_generation,'available' from tracks
 where id=? and work_id=? and file_key=? and state='available'
 and not exists(select 1 from subtitles where track_id=? and state='available')
 on conflict(track_id,file_key) do update set state='available',seen_generation=excluded.seen_generation`,
      uuid(),
      "asmrone:" + hash,
      format,
      hash,
      track,
      work,
      key,
      track,
    );
  }
  subtitles(track: string) {
    return this.all("select * from subtitles where track_id=?", track);
  }
  subtitle(id: string) {
    return this.one("select * from subtitles where id=?", id);
  }
  scan(id: string) {
    return this.one("select * from scans where id=?", id);
  }
  start(source: string): ScanRef {
    return this.transaction(() => {
      const now = Date.now();
      this.run(
        "update scans set state='failed',error_code='LEASE_EXPIRED',finished_at=?,updated_at=? where source_id=? and state='running' and lease_until<=?",
        now,
        now,
        source,
        now,
      );
      const row = this.one(
        "update sources set scan_generation=scan_generation+1,updated_at=? where id=? and enabled=1 returning scan_generation",
        now,
        source,
      );
      if (!row) throw Error("SOURCE_DISABLED");
      const generation = Number(row.scan_generation),
        id = uuid();
      this.run(
        "insert into scans(id,source_id,generation,state,counters_json,started_at,lease_until) values(?,?,?,'running','{}',?,?)",
        id,
        source,
        generation,
        now,
        now + 120000,
      );
      return { id, source, generation };
    });
  }
  checkpoint(s: ScanRef, cursor: string, counters: object) {
    const now = Date.now();
    if (
      !this.run(
        "update scans set cursor_json=?,counters_json=?,updated_at=?,lease_until=? where id=? and source_id=? and generation=? and state='running' and lease_until>? and generation=(select scan_generation from sources where id=? and enabled=1)",
        JSON.stringify({ cursor }),
        JSON.stringify(counters),
        now,
        now + 120000,
        s.id,
        s.source,
        s.generation,
        now,
        s.source,
      )
    )
      throw Error("STALE_SCAN");
  }
  fail(id: string, cancelled = false) {
    this.run(
      "update scans set state=?,error_code=?,counters_json=json_set(counters_json,'$.errors',?),finished_at=?,updated_at=?,lease_until=null where id=? and state='running'",
      cancelled ? "cancelled" : "failed",
      cancelled ? "ABORTED" : "SCAN_FAILED",
      cancelled ? 0 : 1,
      Date.now(),
      Date.now(),
      id,
    );
  }
  finish(s: ScanRef, counters: object) {
    this.transaction(() => {
      this.checkpoint(s, "", counters);
      const now = Date.now();
      for (const [table, condition] of [
        ["works", "source_id=?"],
        ["tracks", "work_id in (select id from works where source_id=?)"],
        [
          "subtitles",
          "track_id in (select t.id from tracks t join works w on t.work_id=w.id where w.source_id=?)",
        ],
      ]) {
        this.run(
          "update " +
            table +
            " set state='missing',updated_at=? where " +
            condition +
            " and seen_generation<? and state='available'",
          now,
          s.source,
          s.generation,
        );
      }
      this.run(
        "update scans set state='succeeded',finished_at=?,lease_until=null,cursor_json=null where id=?",
        now,
        s.id,
      );
      this.run("update sources set last_success_at=?,updated_at=? where id=?", now, now, s.source);
    });
  }
  // Only reuse an unseen object if both the current listing and the old index are unambiguous.
  index(
    s: ScanRef,
    root: string,
    title: string,
    code: string | null,
    batch: IndexedTrack[],
    unique: Set<string>,
    present: Set<string>,
    counters: object,
    incremental = false,
  ) {
    return this.transaction(() => {
      this.checkpoint(s, root, counters);
      const now = Date.now();
      let w = this.one("select * from works where source_id=? and root_key=?", s.source, root);
      const candidates = batch.map((t) => {
        const field = t.providerId ? "provider_id" : "fingerprint",
          value = t.providerId ?? t.fingerprint;
        if (!value || !unique.has(field + value)) return;
        const rows = this.all(
          "select t.*,w.root_key from tracks t join works w on w.id=t.work_id where w.source_id=? and t." +
            field +
            "=? limit 2",
          s.source,
          value,
        );
        if (
          rows.length === 1 &&
          rows[0].seen_generation !== s.generation &&
          !present.has(String(rows[0].file_key))
        )
          return rows[0];
      });
      const old = candidates[0];
      if (
        !w &&
        old &&
        candidates.every((c) => c?.work_id === old.work_id) &&
        this.one("select count(*) n from tracks where work_id=?", old.work_id)?.n ===
          batch.length &&
        !present.has("root:" + old.root_key)
      ) {
        w = this.one(
          "update works set root_key=?,revision=revision+1 where id=? returning *",
          root,
          old.work_id,
        );
      }
      const work = String(w?.id ?? uuid());
      if (!w)
        this.run(
          "insert into works(id,source_id,root_key,title,external_code,state,confidence,seen_generation) values(?,?,?,?,?,'available',0,?)",
          work,
          s.source,
          root,
          title,
          code,
          s.generation,
        );
      else
        this.run(
          "update works set state='available',seen_generation=?,updated_at=? where id=?",
          s.generation,
          now,
          work,
        );
      let added = 0,
        changed = !w;
      batch.forEach((t, i) => {
        const existing = this.one(
          "select * from tracks where work_id=? and file_key=?",
          work,
          t.key,
        );
        const prev = existing ?? candidates[i];
        if (!prev) added++;
        if (
          !existing ||
          existing.etag !== (t.etag ?? null) ||
          existing.mtime !== (t.mtime ?? null) ||
          existing.size_bytes !== t.size
        )
          changed = true;
        const id = String(prev?.id ?? uuid());
        if (
          incremental &&
          existing &&
          existing.state === "available" &&
          existing.etag === (t.etag ?? null) &&
          existing.mtime === (t.mtime ?? null) &&
          existing.size_bytes === t.size &&
          existing.sort_no === t.sort &&
          existing.disc_no === t.disc &&
          existing.provider_id === (t.providerId ?? null) &&
          existing.fingerprint === (t.fingerprint ?? null)
        ) {
          this.run("update tracks set seen_generation=? where id=?", s.generation, id);
        } else {
          if (prev && prev.work_id !== work) {
            // Move progress and its pointer together. Keep the newer pointer on a work merge.
            this.run("PRAGMA defer_foreign_keys=ON");
            this.run(
              `insert into work_resume(user_id,work_id,track_id,version,updated_at)
select user_id,?,track_id,version+1,updated_at from work_resume where track_id=?
on conflict(user_id,work_id) do update set track_id=excluded.track_id,
version=max(work_resume.version+1,excluded.version),updated_at=excluded.updated_at
where excluded.updated_at>work_resume.updated_at`,
              work,
              id,
            );
            this.run("delete from work_resume where work_id=? and track_id=?", prev.work_id, id);
            this.run(
              "update playback_progress set work_id=?,version=version+1 where track_id=?",
              work,
              id,
            );
          }
          this.run(
            `insert into tracks(id,work_id,file_key,title,disc_no,sort_no,mime,size_bytes,provider_id,fingerprint,etag,mtime,duration_ms,state,seen_generation) values(?,?,?,?,?,?,?,?,?,?,?,?,?,'available',?)
on conflict(id) do update set work_id=excluded.work_id,file_key=excluded.file_key,title=excluded.title,disc_no=excluded.disc_no,sort_no=excluded.sort_no,mime=excluded.mime,size_bytes=excluded.size_bytes,provider_id=excluded.provider_id,fingerprint=excluded.fingerprint,etag=excluded.etag,mtime=excluded.mtime,duration_ms=coalesce(excluded.duration_ms,tracks.duration_ms),state='available',seen_generation=excluded.seen_generation,updated_at=excluded.updated_at`,
            id,
            work,
            t.key,
            t.title,
            t.disc,
            t.sort,
            t.mime,
            t.size,
            t.providerId ?? null,
            t.fingerprint ?? null,
            t.etag ?? null,
            t.mtime ?? null,
            t.durationMs ?? null,
            s.generation,
          );
        }
        this.run(
          `UPDATE subtitles SET seen_generation=? WHERE track_id=? AND cache_hash IS NOT NULL
           AND state='available' AND (?=0 OR file_key='asr:' || cache_hash)`,
          s.generation,
          id,
          t.subtitles.length,
        );
        for (const sub of t.subtitles)
          this.run(
            "insert into subtitles(id,track_id,file_key,format,lang,etag,seen_generation,state) values(?,?,?,?,?,?,?,'available') on conflict(track_id,file_key) do update set lang=excluded.lang,etag=excluded.etag,seen_generation=excluded.seen_generation,state='available',updated_at=excluded.updated_at",
            uuid(),
            id,
            sub.key,
            sub.format,
            sub.lang ?? null,
            sub.etag ?? null,
            s.generation,
          );
      });
      if (changed && w && w.seen_generation !== s.generation)
        this.run("update works set revision=revision+1 where id=?", work);
      if (
        changed &&
        this.one(
          "select 1 from sources where id=? and json_extract(config_json,'$.autoScrape')=1",
          s.source,
        )
      )
        this.run(
          "insert into scrape_jobs(id,work_id,policy_json,state,next_run_at,created_at) values(?,?,'{}','queued',?,?) on conflict do nothing",
          uuid(),
          work,
          now,
          now,
        );
      return added;
    });
  }
}
