import { DatabaseSync, backup, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { migrations } from "./migrations.js";
export async function connect(file: string) {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL");
    const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
    if (version < 0 || version > migrations.length) throw Error("NEWER_SCHEMA");
    if (
      version < migrations.length &&
      file !== ":memory:" &&
      (version || db.prepare("select 1 from sqlite_schema").get())
    )
      await backup(db, file + "." + Date.now() + ".bak");
    for (let i = version; i < migrations.length; i++) {
      db.exec("BEGIN IMMEDIATE");
      if (db.prepare("PRAGMA user_version").get()!.user_version === i)
        db.exec(migrations[i] + "; PRAGMA user_version=" + (i + 1));
      db.exec("COMMIT");
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}
export class Repository {
  protected db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }
  protected run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args).changes;
  }
  protected one(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args);
  }
  protected all(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).all(...args);
  }
  protected transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const v = fn();
      this.db.exec("COMMIT");
      return v;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}
