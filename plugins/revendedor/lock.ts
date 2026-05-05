import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "lock";

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function pad2(n:number){return String(n).padStart(2,"0");}
function padRight(s:string,n:number){return s.length>=n?s:s+" ".repeat(n-s.length);}

function setWizard(db:any, sender:string, step:string, data:any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), Date.now());
}

function getWizard(db:any, sender:string) {
  const r = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data:any = {};
  try { data = JSON.parse(r.data_json || "{}"); } catch {}

  return { step: String(r.step || ""), data };
}

function clearWizard(db:any, sender:string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function parsePick(msg:string, users:string[]) {
  const s = String(msg || "").trim();
  if (!s) return null;

  if (/^\d+$/.test(s)) {
    const idx = Number(s);
    if (!Number.isInteger(idx) || idx < 1 || idx > users.length) return null;
    return users[idx - 1];
  }

  return users.find((u) => u.toLowerCase() === s.toLowerCase()) || null;
}

function isCancel(raw:string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

async function lockUser(u:string) {
  await execFileAsync("bash", ["-lc", `pkill -u ${JSON.stringify(u)} >/dev/null 2>&1 || true; passwd -l ${JSON.stringify(u)} >/dev/null 2>&1`]);
}

export default {
  command:["lock"],
  private:true,
  wizard:true,

  async run({conn,m}:any) {
    if (m.isGroup) return;

    const chatId = m.key.remoteJid;
    const reply = (t:string) => conn.sendMessage(chatId, { text:t }, { quoted:m });

    const db = openDb();
    try {
      const users = db.prepare(`
SELECT username
FROM user_owners
WHERE owner_jid=?
ORDER BY username ASC
`).all(m.sender).map((r:any) => String(r.username));

      if (!users.length) {
        await reply("*LOCK*\n\nNo tenés usuarios.");
        return;
      }

      const maxUser = Math.max(5, ...users.map((x:string) => x.length));
      const lines = users.map((u:string, i:number) => `${pad2(i+1)}. ${padRight(u,maxUser)} |🔐OK|`);

      setWizard(db, m.sender, "ASK_USER", { users });

      await reply("*LOCK*\n\n*Elegí usuario:*");
      await reply("```" + lines.join("\n") + "```");
    } finally {
      db.close();
    }
  },

  async onText({conn,m,text}:any) {
    if (m.isGroup) return false;

    const chatId = m.key.remoteJid;
    const reply = (t:string) => conn.sendMessage(chatId, { text:t }, { quoted:m });

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();
    try {
      const wz = getWizard(db, m.sender);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, m.sender);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step !== "ASK_USER") {
        clearWizard(db, m.sender);
        return true;
      }

      const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];
      const username = parsePick(msg, users);

      if (!username) {
        await reply("❌ Usuario inválido. Mandá número o nombre exacto.");
        return true;
      }

      try {
        await lockUser(username);
        clearWizard(db, m.sender);
        await reply(`✅ Usuario bloqueado: *${username}*`);
        return true;
      } catch (e:any) {
        clearWizard(db, m.sender);
        await reply(`⚠️ Error al bloquear.\n${String(e?.message || "ERROR").slice(0,180)}`);
        return true;
      }
    } finally {
      db.close();
    }
  }
};
