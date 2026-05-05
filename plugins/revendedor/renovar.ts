// /root/KING-BOT/plugins/revendedores/renovar.ts

import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "renovar";

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function getSenderIds(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalize)
    .filter(Boolean);

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const ownerKey = lid || jid || cands[0] || "";

  return { ownerKey, jid, lid };
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function padRight(str: string, width: number) {
  if (str.length >= width) return str;
  return str + " ".repeat(width - str.length);
}

async function getUserDays(username: string) {
  try {
    const { stdout } = await execFileAsync("bash", [
      "-lc",
      `chage -l ${username} | grep "Account expires" | cut -d: -f2`
    ]);

    const raw = stdout.trim();

    if (!raw || raw.toLowerCase().includes("never")) {
      return "∞";
    }

    const exp = new Date(raw).getTime();
    const now = Date.now();

    const days = Math.floor((exp - now) / 86400000);

    if (days < 0) return "EXPIRADO";

    return pad2(days) + " DIAS";
  } catch {
    return "00 DIAS";
  }
}

export default {
  command: ["renovar"],
  private: true,

  async run({ conn, m }: any) {

    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);

    if (!ids.lid) {
      return reply("❌ Este comando solo funciona con revendedores.");
    }

    const db = openDb();

    try {

      const users = db.prepare(`
        SELECT username
        FROM user_owners
        WHERE owner_jid=?
        ORDER BY username
      `).all(ids.lid).map((x: any) => x.username);

      if (!users.length) {
        return reply("No tenés usuarios creados.");
      }

      const rows: {user:string, days:string}[] = [];

      for (const u of users) {
        const d = await getUserDays(u);
        rows.push({ user: u, days: d });
      }

      const maxUserLen = Math.max(...rows.map(x => x.user.length), 5);

      const lines = rows.map((x,i)=>{
        const num = pad2(i+1);
        const name = padRight(x.user.toUpperCase(), maxUserLen);
        return `${num} | ${name} | ${x.days}`;
      });

      const text =
        `*RENOVAR*\n\n` +
        `_**Elegí tu usuario por número o nombre:**_\n\n` +
        lines.join("\n") +
        `\n\ncancelar = salir`;

      await reply(text);

    } finally {
      db.close();
    }

  }
};
