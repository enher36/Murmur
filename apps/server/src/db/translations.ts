import { randomUUID } from "node:crypto";
import {
  TranslationProvider,
  type TranslationProviderInput,
  type TranslationProviderPatch,
} from "@murmur/shared";
import { encrypt, decrypt } from "../security/crypto.js";
import { Repository } from "./base.js";

type Keys = { key?: Buffer; keyVersion: number };
type Result = { providerName: string; model: string; translations: string[] };

export class Translations extends Repository {
  list() {
    return this.all(
      `SELECT id,updated_at AS updatedAt,name,protocol,base_url AS baseUrl,
      model,target_lang AS targetLang,system_prompt AS systemPrompt,temperature,
      batch_size AS batchSize,enabled,is_default AS isDefault
      FROM translation_providers ORDER BY is_default DESC, rowid`,
    ).map((row) =>
      TranslationProvider.parse({
        ...row,
        enabled: !!row.enabled,
        isDefault: !!row.isDefault,
        hasApiKey: true,
      }),
    );
  }

  private get(id: string) {
    const p = this.list().find((item) => item.id === id);
    if (!p) throw Error("NOT_FOUND");
    return p;
  }

  secret(id: string, keys: Keys) {
    const row = this.one(
      "SELECT key_version,nonce,ciphertext,auth_tag FROM translation_providers WHERE id=?",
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
      "UPDATE translation_providers SET is_default=0,updated_at=? WHERE is_default=1",
      Date.now(),
    );
  }

  create(p: TranslationProviderInput, keys: Keys) {
    if (!keys.key) throw Error("KEY_UNAVAILABLE");
    const id = randomUUID(),
      s = encrypt(keys.key, id, keys.keyVersion, p.apiKey);
    return this.transaction(() => {
      if (p.isDefault) this.clearDefault();
      this.run(
        `INSERT INTO translation_providers
        (id,updated_at,name,protocol,base_url,model,target_lang,system_prompt,temperature,
         batch_size,enabled,is_default,key_version,nonce,ciphertext,auth_tag)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        Date.now(),
        p.name,
        p.protocol,
        p.baseUrl,
        p.model,
        p.targetLang,
        p.systemPrompt,
        p.temperature,
        p.batchSize,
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

  update(id: string, patch: TranslationProviderPatch, keys: Keys) {
    return this.transaction(() => {
      const p = { ...this.get(id), ...patch };
      if (patch.isDefault) this.clearDefault();
      if (patch.apiKey) {
        if (!keys.key) throw Error("KEY_UNAVAILABLE");
        const s = encrypt(keys.key, id, keys.keyVersion, patch.apiKey);
        this.run(
          `UPDATE translation_providers SET key_version=?,nonce=?,ciphertext=?,auth_tag=? WHERE id=?`,
          s.keyVersion,
          s.nonce,
          s.ciphertext,
          s.authTag,
          id,
        );
      }
      this.run(
        `UPDATE translation_providers SET updated_at=?,name=?,protocol=?,base_url=?,model=?,
        target_lang=?,system_prompt=?,temperature=?,batch_size=?,enabled=?,is_default=? WHERE id=?`,
        Date.now(),
        p.name,
        p.protocol,
        p.baseUrl,
        p.model,
        p.targetLang,
        p.systemPrompt,
        p.temperature,
        p.batchSize,
        +p.enabled,
        +p.isDefault,
        id,
      );
      return this.get(id);
    });
  }

  remove(id: string) {
    if (!this.run("DELETE FROM translation_providers WHERE id=?", id)) throw Error("NOT_FOUND");
  }

  cached(hash: string, lang: string): Result | undefined {
    const r = this.one(
      `SELECT provider_name,model,translations_json FROM subtitle_translations
      WHERE source_hash=? AND target_lang=?`,
      hash,
      lang,
    );
    if (r)
      return {
        providerName: String(r.provider_name),
        model: String(r.model),
        translations: JSON.parse(String(r.translations_json)),
      };
  }

  save(hash: string, lang: string, result: Result) {
    const now = Date.now();
    this.run(
      `INSERT INTO subtitle_translations
      (id,source_hash,target_lang,provider_name,model,translations_json,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(source_hash,target_lang) DO UPDATE SET
      provider_name=excluded.provider_name,model=excluded.model,
      translations_json=excluded.translations_json,updated_at=excluded.updated_at`,
      randomUUID(),
      hash,
      lang,
      result.providerName,
      result.model,
      JSON.stringify(result.translations),
      now,
      now,
    );
  }
}
