import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "user_vencido+";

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

  const jid = cands.find((x: string) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x: string) => x.endsWith("@lid")) || null;
  const ownerKey = lid || jid || cands[0] || "";

  return { ownerKey, jid, lid, cands };
}

function isAdmin(db: any, ids: any) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean);

  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }
  return false;
}

function setWizard(db: any, sender: string, step: string, data: any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), Date.now());
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return { step: r.step, data };
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function isCancel(msg: string) {
  return ["2", "cancelar", "salir"].includes(msg.toLowerCase());
}

function isConfirm(msg: string) {
  return ["1", "si", "sí"].includes(msg.toLowerCase());
}

async function sh(cmd: string) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd]);
  return String(stdout || "");
}

async function listUsers(): Promise<string[]> {
  const raw = await sh(
    `getent passwd | awk -F: '$3>=1000 && $7=="/bin/false"{print $1}'`
  );

  return raw.split("\n").map(x => x.trim()).filter(Boolean);
}

async function isExpired(user: string) {
  try {
    const raw = (
      await sh(
        `chage -l ${user} | awk -F': ' '/Account expires/{print $2}'`
      )
    ).trim();

    if (!raw || raw.toLowerCase().includes("never")) return false;

    const exp = Number(await sh(`date -d "${raw}" +%s || echo 0`));
    const now = Math.floor(Date.now() / 1000);

    return exp > 0 && exp < now;
  } catch {
    return false;
  }
}

async function removeUser(user: string) {
  await sh(`
    pkill -u ${user} || true
    userdel -f ${user} || true
    rm -rf /var/www/html/openvpn/${user} || true
  `);
}

function splitMsg(text: string, max = 3500) {
  const parts: string[] = [];
  let cur = "";

  for (const line of text.split("\n")) {
    const next = cur ? cur + "\n" + line : line;

    if (next.length > max) {
      parts.push(cur);
      cur = line;
    } else {
      cur = next;
    }
  }

  if (cur) parts.push(cur);
  return parts;
}

export default {
  command: ["user_vencido+"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const reply = (t: string) =>
      conn.sendMessage(m.key.remoteJid, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      if (!isAdmin(db, ids)) return reply("⛔ Solo admin");

      const users = await listUsers();
      const expired: string[] = [];

      for (const u of users) {
        if (await isExpired(u)) expired.push(u);
      }

      if (!expired.length) {
        return reply("✅ No hay usuarios vencidos.");
      }

      setWizard(db, ids.ownerKey, "CONFIRM", { users: expired });

      let text =
        `╭━━⏰ *USUARIOS VENCIDOS* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n`;

      expired.forEach((u, i) => {
        text += `${i + 1} ${u} ✖EXPIRED\n`;
      });

      text +=
        `\n1 vaciar\n` +
        `2 cancelar y salir`;

      const parts = splitMsg(text);

      for (const p of parts) {
        await reply(p);
      }

    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const reply = (t: string) =>
      conn.sendMessage(m.key.remoteJid, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      const wz = getWizard(db, ids.ownerKey);
      if (!wz) return false;

      const msg = String(text || "").trim().toLowerCase();

      if (isCancel(msg)) {
        clearWizard(db, ids.ownerKey);
        return reply("✅ Cancelado.");
      }

      if (wz.step === "CONFIRM") {
        if (!isConfirm(msg)) {
          return reply("❌ Responde 1 o 2");
        }

        const users = wz.data.users || [];
        let ok = 0;

        for (const u of users) {
          try {
            if (await isExpired(u)) {
              await removeUser(u);
              ok++;
            }
          } catch {}
        }

        clearWizard(db, ids.ownerKey);

        return reply(
          `🗑 Eliminados: ${ok}\n` +
          `⚠️ Solo se eliminaron los vencidos`
        );
      }

      clearWizard(db, ids.ownerKey);
      return true;

    } finally {
      db.close();
    }
  },
};
