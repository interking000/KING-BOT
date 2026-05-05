// /root/KING-BOT/lib/purchasedb.ts
import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";

const dataDir = path.resolve("data");
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "kingbot.sqlite"));
db.pragma("journal_mode = WAL");

function ensure() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    sender TEXT NOT NULL,
    username TEXT NOT NULL,
    password TEXT NOT NULL,
    days INTEGER NOT NULL,
    limit_num INTEGER NOT NULL DEFAULT 1,
    price_ars INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at INTEGER NOT NULL,
    approved_at INTEGER,
    delivered_at INTEGER,
    error TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_purchases_sender  ON purchases(sender);
  CREATE INDEX IF NOT EXISTS idx_purchases_status  ON purchases(status);
  CREATE INDEX IF NOT EXISTS idx_purchases_created ON purchases(created_at);
  `);
}
ensure();

export type Purchase = {
  id: string;
  sender: string;
  username: string;
  password: string;
  days: number;
  limit_num: number;
  price_ars: number;
  status: string;
  created_at: number;
  approved_at?: number | null;
  delivered_at?: number | null;
  error?: string | null;
  note?: string | null;
};

export function newId() {
  return "PU-" + crypto.randomBytes(9).toString("hex");
}

export function insertPurchase(p: {
  sender: string;
  username: string;
  password: string;
  days: number;
  limit_num: number;
  price_ars?: number;
}) {
  const id = newId();
  const created_at = Date.now();
  db.prepare(
    `INSERT INTO purchases(
      id,sender,username,password,days,limit_num,price_ars,status,created_at
    ) VALUES(?,?,?,?,?,?,?,?,?)`
  ).run(
    id,
    p.sender,
    p.username,
    p.password,
    p.days,
    p.limit_num,
    p.price_ars ?? 0,
    "PENDING",
    created_at
  );
  return { id, created_at };
}

export function takeNextApproved(): Purchase | null {
  // “take” atómico: marca DELIVERING y devuelve 1 registro
  const tx = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT * FROM purchases
         WHERE status='APPROVED'
         ORDER BY approved_at ASC, created_at ASC
         LIMIT 1`
      )
      .get() as Purchase | undefined;

    if (!row) return null;

    const changed = db
      .prepare(
        `UPDATE purchases
         SET status='DELIVERING', error=NULL
         WHERE id=? AND status='APPROVED'`
      )
      .run(row.id).changes;

    if (!changed) return null;

    return row;
  });

  return tx();
}

export function markDelivered(id: string) {
  db.prepare(
    `UPDATE purchases
     SET status='DELIVERED', delivered_at=?, error=NULL
     WHERE id=?`
  ).run(Date.now(), id);
}

export function markError(id: string, err: string) {
  db.prepare(
    `UPDATE purchases
     SET status='ERROR', error=?
     WHERE id=?`
  ).run(err.slice(0, 400), id);
}
