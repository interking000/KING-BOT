import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "unlock";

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

async function sh(cmd:string) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout: 15000,
    maxBuffer: 1024 * 1024,
  });
  return String(stdout || "");
}

async function isUserLocked(username:string) {
  try {
    const out = (
      await sh(`passwd -S ${JSON.stringify(username)} 2>/dev/null | awk '{print $2}'`)
    ).trim();
    return out === "L";
  } catch {
    return false;
  }
}

async function unlockUser(u:string) {
  await execFileAsync("bash", ["-lc", `passwd -u ${JSON.stringify(u)} >/dev/null 2>&1`], {
    timeout: 15000,
    maxBuffer: 1024 * 1024,
  });
}

export default {
  command:["unlock"],
  private:true,
  wizard:true,

  async run({conn,m}:any) {
    if (m.isGroup) return;

    const chatId = m.key.remoteJid;
    const reply = (t:string) => conn.sendMessage(chatId, { text:t }, { quoted:m });

    const db = openDb();
    try {
      const allUsers = db.prepare(`
SELECT username
FROM user_owners
WHERE owner_jid=?
ORDER BY username ASC
`).all(m.sender).map((r:any) => String(r.username));

      if (!allUsers.length) {
        await reply("*UNLOCK*\n\nNo tenés usuarios.");
        return;
      }

      const lockedUsers:string[] = [];
      for (const u of allUsers) {
        if (await isUserLocked(u)) lockedUsers.push(u);
      }

      if (!lockedUsers.length) {
        await reply("*UNLOCK*\n\nNo tenés usuarios bloqueados.");
        return;
      }

      const maxUser = Math.max(5, ...lockedUsers.map((x:string) => x.length));
      const lines = lockedUsers.map((u:string, i:number) => `${pad2(i+1)}. ${padRight(u,maxUser)} |🔒LOCK|`);

      setWizard(db, m.sender, "ASK_USER", { users: lockedUsers });

      await reply("*UNLOCK*\n\n*Elegí usuario bloqueado:*");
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

      const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];
      const username = parsePick(msg, users);

      if (!username) {
        await reply("❌ Usuario inválido. Mandá número o nombre exacto.");
        return true;
      }

      try {
        await unlockUser(username);
        clearWizard(db, m.sender);
        await reply(`✅ Usuario desbloqueado: *${username}*`);
        return true;
      } catch (e:any) {
        clearWizard(db, m.sender);
        await reply(`⚠️ Error al desbloquear.\n${String(e?.message || "ERROR").slice(0,180)}`);
        return true;
      }
    } finally {
      db.close();
    }
  }
};
