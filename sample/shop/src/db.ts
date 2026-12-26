import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const dir = new URL('../migrations/', import.meta.url);

export function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  db.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY)');
  for (const name of readdirSync(dir).sort()) {
    if (db.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(name)) continue;
    db.exec(`BEGIN; ${readFileSync(new URL(name, dir), 'utf8')}; INSERT INTO _migrations VALUES ('${name}'); COMMIT;`);
  }
  return db;
}

export function saveOrder(db: DatabaseSync, country: string, total: number): number {
  const row = db
    .prepare('INSERT INTO orders (country, total, created_at) VALUES (?, ?, ?)')
    .run(country, total, new Date().toISOString());
  return Number(row.lastInsertRowid);
}

export function getOrder(db: DatabaseSync, id: number) {
  return db.prepare('SELECT id, country, total, created_at AS createdAt FROM orders WHERE id = ?').get(id);
}
