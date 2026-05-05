import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
// ✅ better-sqlite3 es CommonJS, así lo importamos bien en ESM:
const Database = require("better-sqlite3") as any;

const dataDir = path.resolve("data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "kingbot.sqlite"));
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS demo_usage (
  sender TEXT PRIMARY KEY,
  last_demo_at INTEGER NOT NULL
);
`);

export function getLastDemoAt(sender: string): number | null {
  const row = db.prepare("SELECT last_demo_at FROM demo_usage WHERE sender = ?").get(sender);
  return row?.last_demo_at ?? null;
}

export function setLastDemoNow(sender: string): void {
  const now = Date.now();
  db.prepare(`
    INSERT INTO demo_usage(sender, last_demo_at) VALUES(?, ?)
    ON CONFLICT(sender) DO UPDATE SET last_demo_at = excluded.last_demo_at
  `).run(sender, now);
}
