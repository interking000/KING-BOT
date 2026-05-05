import Database from "better-sqlite3";
import fs from "fs";
import path from "path";

const dataDir = path.resolve("data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "kingbot.sqlite"));
db.pragma("journal_mode = WAL");

// tabla ya la creaste por consola, pero lo dejamos por seguridad
db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  sender_primary TEXT PRIMARY KEY,
  sender_lid TEXT,
  sender_jid TEXT,
  username TEXT NOT NULL,
  password TEXT,
  limit_num INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_accounts_lid ON accounts(sender_lid);
CREATE INDEX IF NOT EXISTS idx_accounts_jid ON accounts(sender_jid);
`);

export type LinkedAccount = {
  sender_primary: string;
  sender_lid: string | null;
  sender_jid: string | null;
  username: string;
  password: string | null;
  limit_num: number | null;
  created_at: number;
};

function now() {
  return Date.now();
}

export function upsertAccountLink(params: {
  sender_primary: string; // normalmente tu @lid
  sender_lid?: string | null;
  sender_jid?: string | null;
  username: string;
  password?: string | null;
  limit_num?: number | null;
}) {
  const {
    sender_primary,
    sender_lid = null,
    sender_jid = null,
    username,
    password = null,
    limit_num = null,
  } = params;

  db.prepare(`
    INSERT INTO accounts(sender_primary, sender_lid, sender_jid, username, password, limit_num, created_at)
    VALUES(?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sender_primary) DO UPDATE SET
      sender_lid = excluded.sender_lid,
      sender_jid = excluded.sender_jid,
      username = excluded.username,
      password = excluded.password,
      limit_num = excluded.limit_num
  `).run(sender_primary, sender_lid, sender_jid, username, password, limit_num, now());
}

export function findAccountByAnySender(sender: string): LinkedAccount | null {
  const s = String(sender || "");
  let row =
    db.prepare(`SELECT * FROM accounts WHERE sender_primary = ?`).get(s) ||
    db.prepare(`SELECT * FROM accounts WHERE sender_lid = ?`).get(s) ||
    db.prepare(`SELECT * FROM accounts WHERE sender_jid = ?`).get(s);

  return (row as LinkedAccount) || null;
}

export function unlinkAccount(sender: string) {
  db.prepare(`DELETE FROM accounts WHERE sender_primary = ? OR sender_lid = ? OR sender_jid = ?`).run(
    sender,
    sender,
    sender
  );
}
