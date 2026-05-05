import Database from "better-sqlite3";
import path from "node:path";
import type { IADBAccountInfo } from "./base.js";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

export function findAccountByUsername(username: string): IADBAccountInfo | null {
  const user = String(username || "").trim();
  if (!user) return null;

  const db = openDb();

  try {
    const account = db.prepare(`
      SELECT username, created_by_jid, plan_days, device_limit, status
      FROM accounts
      WHERE username=?
      LIMIT 1
    `).get(user) as any;

    const owner = db.prepare(`
      SELECT owner_jid
      FROM user_owners
      WHERE username=?
      LIMIT 1
    `).get(user) as any;

    if (!account && !owner) return null;

    return {
      username: user,
      ownerJid: String(owner?.owner_jid || ""),
      createdByJid: String(account?.created_by_jid || ""),
      planDays: Number(account?.plan_days || 0),
      deviceLimit: Number(account?.device_limit || 0),
      dbStatus: String(account?.status || ""),
      existsInDb: true,
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}
