import { randomUUID } from "node:crypto";
import {
  AsrJob, type AsrJobsQuery, type TranscribeInput,
  AsrProvider,
  type AsrProviderInput,
  type AsrProviderPatch,
} from "@murmur/shared";
import { encrypt, decrypt } from "../security/crypto.js";
import { Repository } from "./base.js";

type Keys = { key?: Buffer; keyVersion: number };
const active = "state IN ('queued','running','translating')";
const columns = `id,work_id AS workId,track_id AS trackId,ephemeral_key AS ephemeralKey,
  provider_id AS providerId,language,auto_translate AS autoTranslate,target_lang AS targetLang,
  translation_provider_id AS translationProviderId,state,subtitle_id AS subtitleId,
  cache_hash AS cacheHash,cue_count AS cueCount,error_code AS errorCode,
  created_at AS createdAt,updated_at AS updatedAt,finished_at AS finishedAt`;
function job(row: Record<string, unknown>) {
  return AsrJob.parse({ ...row, autoTranslate: !!row.autoTranslate });
}

export class Asr extends Repository {
  list() {
    return this.all(
      `SELECT id,updated_at AS updatedAt,name,base_url AS baseUrl,
      model,language,prompt,response_format AS responseFormat,max_file_bytes AS maxFileBytes,
      length(ciphertext) AS hasApiKey,enabled,is_default AS isDefault
      FROM asr_providers ORDER BY is_default DESC, rowid`,
    ).map((row) =>
      AsrProvider.parse({
        ...row,
        enabled: !!row.enabled,
        isDefault: !!row.isDefault,
        hasApiKey: !!row.hasApiKey,
      }),
    );
  }

  get(id: string) {
    const p = this.list().find((item) => item.id === id);
    if (!p) throw Error("NOT_FOUND");
    return p;
  }

  secret(id: string, keys: Keys) {
    const row = this.one(
      "SELECT key_version,nonce,ciphertext,auth_tag FROM asr_providers WHERE id=?",
      id,
    );
    if (!row) throw Error("NOT_FOUND");
    if (!keys.key || row.key_version !== keys.keyVersion) throw Error("KEY_UNAVAILABLE");
    try {
      return decrypt(keys.key, id, {
        keyVersion: keys.keyVersion,
        nonce: row.nonce as Uint8Array,
        ciphertext: row.ciphertext as Uint8Array,
        authTag: row.auth_tag as Uint8Array,
      });
    } catch {
      throw Error("KEY_UNAVAILABLE");
    }
  }

  private clearDefault() {
    this.run(
      "UPDATE asr_providers SET is_default=0,updated_at=? WHERE is_default=1",
      Date.now(),
    );
  }

  create(p: AsrProviderInput, keys: Keys) {
    if (!keys.key) throw Error("KEY_UNAVAILABLE");
    const id = randomUUID(),
      s = encrypt(keys.key, id, keys.keyVersion, p.apiKey);
    return this.transaction(() => {
      if (p.isDefault) this.clearDefault();
      this.run(
        `INSERT INTO asr_providers
        (id,updated_at,name,base_url,model,language,prompt,response_format,max_file_bytes,enabled,is_default,key_version,nonce,ciphertext,auth_tag)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        Date.now(),
        p.name,
        p.baseUrl,
        p.model,
        p.language || null,
        p.prompt,
        p.responseFormat,
        p.maxFileBytes,
        +p.enabled,
        +p.isDefault,
        s.keyVersion,
        s.nonce,
        s.ciphertext,
        s.authTag,
      );
      return this.get(id);
    });
  }

  update(id: string, patch: AsrProviderPatch, keys: Keys) {
    return this.transaction(() => {
      const p = { ...this.get(id), ...patch };
      if (patch.isDefault) this.clearDefault();
      if (patch.apiKey !== undefined) {
        if (!keys.key) throw Error("KEY_UNAVAILABLE");
        const s = encrypt(keys.key, id, keys.keyVersion, patch.apiKey);
        this.run(
          `UPDATE asr_providers SET key_version=?,nonce=?,ciphertext=?,auth_tag=? WHERE id=?`,
          s.keyVersion,
          s.nonce,
          s.ciphertext,
          s.authTag,
          id,
        );
      }
      this.run(
        `UPDATE asr_providers SET updated_at=?,name=?,base_url=?,model=?,
        language=?,prompt=?,response_format=?,max_file_bytes=?,enabled=?,is_default=? WHERE id=?`,
        Date.now(),
        p.name,
        p.baseUrl,
        p.model,
        p.language || null,
        p.prompt,
        p.responseFormat,
        p.maxFileBytes,
        +p.enabled,
        +p.isDefault,
        id,
      );
      return this.get(id);
    });
  }

  remove(id: string) {
    if (!this.run("DELETE FROM asr_providers WHERE id=?", id)) throw Error("NOT_FOUND");
  }


  job(id: string) {
    const row = this.one(`SELECT ${columns} FROM asr_jobs WHERE id=?`, id);
    if (!row) throw Error("NOT_FOUND");
    return job(row);
  }

  jobs(q: AsrJobsQuery) {
    const { workId, trackId, ephemeralKey, cursor, limit } = q;
    const rows = this.all(
      `SELECT ${columns} FROM asr_jobs WHERE
       (? IS NULL OR work_id=?) AND (? IS NULL OR track_id=?) AND
       (? IS NULL OR ephemeral_key=?) AND
       (? IS NULL OR rowid < (SELECT rowid FROM asr_jobs WHERE id=?))
       ORDER BY rowid DESC LIMIT ?`,
      workId ?? null, workId ?? null, trackId ?? null, trackId ?? null,
      ephemeralKey ?? null, ephemeralKey ?? null, cursor ?? null, cursor ?? null, limit + 1,
    );
    const items = rows.slice(0, limit).map(job);
    return { items, nextCursor: rows.length > limit ? items[limit - 1].id : null };
  }

  enqueue(target: { trackId: string; workId: string } | { ephemeralKey: string },
          provider: AsrProvider, options: TranscribeInput) {
    const track = "trackId" in target ? target.trackId : null;
    const online = "ephemeralKey" in target ? target.ephemeralKey : null;
    return this.transaction(() => {
      const existing = this.one(
        `SELECT ${columns} FROM asr_jobs WHERE (track_id=? OR ephemeral_key=?) AND ${active}`,
        track, online,
      );
      if (existing) return job(existing);
      const id = randomUUID(), now = Date.now();
      this.run(
        `INSERT INTO asr_jobs(id,work_id,track_id,ephemeral_key,provider_id,language,
         auto_translate,target_lang,translation_provider_id,state,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,'queued',?,?)`,
        id, "workId" in target ? target.workId : null, track, online, provider.id,
        options.language === undefined ? provider.language : options.language, Number(options.autoTranslate ?? false),
        options.targetLang ?? null, options.translationProviderId ?? null, now, now,
      );
      return this.job(id);
    });
  }

  recover() {
    this.run("UPDATE asr_jobs SET state='queued',updated_at=? WHERE state IN ('running','translating')", Date.now());
  }

  claim() {
    const row = this.one(
      `UPDATE asr_jobs SET state=CASE WHEN cache_hash IS NULL THEN 'running' ELSE 'translating' END,
       updated_at=? WHERE id=(SELECT id FROM asr_jobs WHERE state='queued' ORDER BY created_at,rowid LIMIT 1)
       RETURNING ${columns}`, Date.now(),
    );
    if (row) return job(row);
  }

  save(j: AsrJob, hash: string, count: number, lang: string | null) {
    this.transaction(() => {
      let subtitle = null;
      if (j.trackId) {
        const row = this.one(
          `INSERT INTO subtitles(id,track_id,file_key,format,lang,cache_hash,seen_generation,state)
           SELECT ?,id,?,'vtt',?,?,seen_generation,'available' FROM tracks
           WHERE id=? AND state='available'
           ON CONFLICT(track_id,file_key) DO UPDATE SET state='available',lang=excluded.lang,
           seen_generation=excluded.seen_generation,updated_at=excluded.updated_at RETURNING id`,
          randomUUID(), "asr:" + hash, lang, hash, j.trackId,
        );
        if (!row) throw Error("NOT_FOUND");
        subtitle = row.id;
        // Supersede generated variants only. Historical jobs still own their cache hashes.
        this.run(
          `UPDATE subtitles SET state='missing',updated_at=? WHERE track_id=? AND id<>?
           AND file_key='asr:' || cache_hash AND state='available'`,
          Date.now(), j.trackId, subtitle,
        );
      }
      const now = Date.now();
      if (!this.run(
        `UPDATE asr_jobs SET subtitle_id=?,cache_hash=?,cue_count=?,language=?,updated_at=?,
         state=?,finished_at=? WHERE id=? AND state='running'`,
        subtitle, hash, count, lang, now, j.autoTranslate ? "translating" : "succeeded",
        j.autoTranslate ? null : now, j.id,
      )) throw Error("NOT_FOUND");
    });
  }

  finish(id: string, state: "failed" | "cancelled" | "succeeded", error: string | null = null) {
    const now = Date.now();
    this.run(`UPDATE asr_jobs SET state=?,error_code=?,updated_at=?,finished_at=? WHERE id=? AND ${active}`,
      state, error, now, now, id);
  }
}
