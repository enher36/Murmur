import { randomUUID as uuid } from "node:crypto";
import { Repository } from "./base.js";
const names = { tags: "tag", circles: "circle", vas: "va" } as const;
type Entity = keyof typeof names;
interface Field {
  value: unknown;
  provider: string;
  confidence: number;
  locked?: boolean;
}
export class Metadata extends Repository {
  fields(work: string) {
    return this.all("select * from metadata_fields where work_id=?", work);
  }
  entities(type: Entity, work?: string) {
    if (!Object.hasOwn(names, type)) throw Error("BAD_ENTITY");
    return work
      ? this.all(
          "select e.* from " +
            type +
            " e join work_" +
            type +
            " r on e.id=r." +
            names[type] +
            "_id where r.work_id=?",
          work,
        )
      : this.all("select * from " + type + " order by normalized_name");
  }
  private replace(work: string, type: Entity, values: unknown) {
    if (!Array.isArray(values)) throw Error("BAD_ENTITY");
    this.run("delete from work_" + type + " where work_id=?", work);
    for (const name of values) {
      if (typeof name !== "string" || !name.trim()) throw Error("BAD_NAME");
      const row = this.one(
        "insert into " +
          type +
          "(id,name,normalized_name) values(?,?,?) on conflict(normalized_name) do update set name=name returning id",
        uuid(),
        name,
        name.normalize("NFKC").trim().toLowerCase(),
      )!;
      this.run(
        "insert into work_" +
          type +
          "(work_id," +
          names[type] +
          "_id) values(?,?) on conflict do nothing",
        work,
        row.id,
      );
    }
  }
  save(work: string, revision: number, fields: Record<string, Field>, manual = false, lease?: string, reviewJobId?: string) {
    return this.transaction(() => {
      const now = Date.now();
      if (
        lease &&
        !this.one(
          "select 1 from scrape_jobs where work_id=? and state='running' and lease_token=? and lease_until>?",
          work,
          lease,
          now,
        )
      )
        throw Error("STALE_JOB");
      if (
        !this.run(
          "update works set revision=revision+1,updated_at=? where id=? and revision=?",
          now,
          work,
          revision,
        )
      )
        throw Error("VERSION_CONFLICT");
      for (const [field, f] of Object.entries(fields)) {
        if (
          !manual &&
          this.one("select locked from metadata_fields where work_id=? and field=?", work, field)?.locked
        )
          continue;
        if (Object.hasOwn(names, field)) this.replace(work, field as Entity, f.value);
        if (
          [
            "title",
            "summary",
            "release_date",
            "rating",
            "cover_id",
            "confidence",
            "external_code",
          ].includes(field)
        ) {
          if (typeof f.value !== "string" && typeof f.value !== "number" && f.value !== null)
            throw Error("BAD_FIELD");
          this.run("update works set " + field + "=? where id=?", f.value, work);
        }
        this.run(
          "insert into metadata_fields(work_id,field,value_json,provider,confidence,locked,fetched_at) values(?,?,?,?,?,?,?) on conflict(work_id,field) do update set value_json=excluded.value_json,provider=excluded.provider,confidence=excluded.confidence,locked=excluded.locked,fetched_at=excluded.fetched_at,updated_at=excluded.updated_at",
          work,
          field,
          JSON.stringify(f.value),
          f.provider,
          f.confidence,
          Number(!!f.locked),
          now,
        );
      }
      if (reviewJobId && (!manual || !this.run(
        "update scrape_jobs set state='succeeded',updated_at=? where id=? and work_id=? and state='needs_review'",
        now, reviewJobId, work,
      ))) throw Error("VERSION_CONFLICT");
      return revision + 1;
    });
  }
  cover(id: string) {
    return this.one("select * from covers where id=?", id);
  }
  saveCover(hash: string, path: string, mime: string, size: number, etag: string | null = null) {
    return this.one(
      "insert into covers(id,content_hash,relative_path,mime,size_bytes,fetched_at,upstream_etag) values(?,?,?,?,?,?,?) on conflict(content_hash) do update set fetched_at=excluded.fetched_at,updated_at=excluded.updated_at,upstream_etag=excluded.upstream_etag returning id",
      uuid(),
      hash,
      path,
      mime,
      size,
      Date.now(),
      etag,
    )!.id as string;
  }
  jobs() {
    return this.all("select * from scrape_jobs order by created_at desc,id");
  }
  job(id: string) {
    return this.one("select * from scrape_jobs where id=?", id);
  }
  enqueue(work: string, policy: object) {
    return this.one(
      "insert into scrape_jobs(id,work_id,policy_json,state,next_run_at,created_at) values(?,?,?,'queued',?,?) on conflict(work_id) where state in ('queued','running','retry_wait') do update set work_id=excluded.work_id returning *",
      uuid(),
      work,
      JSON.stringify(policy),
      Date.now(),
      Date.now(),
    )!;
  }
  claim(now = Date.now()) {
    return this.one(
      "update scrape_jobs set state='running',attempts=attempts+1,lease_until=?,lease_token=?,updated_at=? where id=(select id from scrape_jobs where ((state in ('queued','retry_wait') and next_run_at<=?) or (state='running' and lease_until<=?)) and not exists(select 1 from works w join scans s on w.source_id=s.source_id where w.id=scrape_jobs.work_id and s.state='running' and s.lease_until>unixepoch('subsec')*1000) order by next_run_at limit 1) returning *",
      now + 60000,
      uuid(),
      now,
      now,
      now,
    );
  }
  cancel(id: string) {
    return this.run(
      "update scrape_jobs set state='cancelled',finished_at=?,updated_at=?,lease_token=null,lease_until=null where id=? and state in ('queued','running','retry_wait')",
      Date.now(),
      Date.now(),
      id,
    );
  }
  settle(
    id: string,
    token: string,
    error: string | null = null,
    retryAt?: number,
    confidence?: number,
    candidates: object[] = [],
  ) {
    const now = Date.now();
    return this.run(
      "update scrape_jobs set candidates_json=?,confidence=?,state=?,lease_until=null,lease_token=null,error_code=?,next_run_at=?,finished_at=?,updated_at=? where id=? and state='running' and lease_token=? and lease_until>?",
      JSON.stringify(candidates),
      confidence ?? null,
      retryAt ? "retry_wait" : error ? "failed" : candidates.length ? "needs_review" : "succeeded",
      error,
      retryAt ?? now,
      retryAt ? null : now,
      now,
      id,
      token,
      now,
    );
  }
}
