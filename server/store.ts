import { DatabaseSync } from 'node:sqlite';
import type { Event } from './types.ts';

/** Everything Verbier must remember if it is switched off mid-step. */
export class Store {
  #db: DatabaseSync;
  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS docs (id TEXT PRIMARY KEY, doc TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (n INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT NOT NULL);`);
  }
  get<T>(id: string): T | undefined {
    const row = this.#db.prepare('SELECT doc FROM docs WHERE id = ?').get(id) as { doc: string } | undefined;
    return row && JSON.parse(row.doc);
  }
  put(id: string, doc: unknown) {
    this.#db
      .prepare('INSERT INTO docs VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc')
      .run(id, JSON.stringify(doc));
  }
  all<T>(prefix: string): T[] {
    return (
      this.#db.prepare('SELECT doc FROM docs WHERE substr(id, 1, ?) = ?').all(prefix.length, prefix) as {
        doc: string;
      }[]
    ).map((r) => JSON.parse(r.doc));
  }
  log(event: Event) {
    this.#db.prepare('INSERT INTO events (doc) VALUES (?)').run(JSON.stringify(event));
  }
  events(limit = 40): Event[] {
    return (this.#db.prepare('SELECT doc FROM events ORDER BY n DESC LIMIT ?').all(limit) as { doc: string }[]).map(
      (r) => JSON.parse(r.doc),
    );
  }
  close() {
    this.#db.close();
  }
}
