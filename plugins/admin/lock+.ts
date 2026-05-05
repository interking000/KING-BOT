import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "lock+";
const MAX_BLOCK = 3200;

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

function isAdmin(
  db: any,
  ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }
) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }
  return false;
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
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

  return { step: String(r.step || ""), data };
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function padRight(str: string, width: number) {
  const s = String(str || "");
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

async function listSystemUsers(): Promise<string[]> {
  const usersRaw = await sh(
    `getent passwd | awk -F: '$3>=1000 && $7=="/bin/false"{print $1}'`
  );

  return usersRaw
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}

async function isUserLocked(username: string) {
  try {
    const out = (
      await sh(
        `passwd -S ${JSON.stringify(username)} 2>/dev/null | awk '{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();
    return out === "L";
  } catch {
    return false;
  }
}

async function isUserExpired(username: string) {
  try {
    const raw = (
      await sh(
        `chage -l ${JSON.stringify(username)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();

    if (!raw || raw.toLowerCase().includes("never")) return false;

    const expEpochStr = (
      await sh(
        `date -d ${JSON.stringify(raw)} +%s 2>/dev/null || echo 0`,
        8000,
        256 * 1024
      )
    ).trim();

    const expEpoch = Number(expEpochStr) || 0;
    const nowEpoch = Math.floor(Date.now() / 1000);

    return expEpoch > 0 && expEpoch < nowEpoch;
  } catch {
    return false;
  }
}

async function getStatus(username: string) {
  if (await isUserLocked(username)) return "🔒LOCK";
  if (await isUserExpired(username)) return "🗑EXPIRED";
  return "🔐OK";
}

function formatLine(idx: number, user: string, state: string, maxUserLen: number) {
  return `${pad2(idx)}. ${padRight(user, maxUserLen)} |${padRight(state, 11)}|`;
}

function parsePick(msg: string, users: string[]) {
  const s = String(msg || "").trim();
  if (!s) return null;

  if (/^\d+$/.test(s)) {
    const idx = Number(s);
    if (!Number.isInteger(idx) || idx < 1 || idx > users.length) return null;
    return users[idx - 1];
  }

  const exact = users.find((u) => u.toLowerCase() === s.toLowerCase());
  return exact || null;
}

function splitLinesIntoBlocks(lines: string[], maxLen = MAX_BLOCK): string[] {
  const blocks: string[] = [];
  let cur = "";

  for (const line of lines) {
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > maxLen) {
      if (cur) blocks.push(cur);
      cur = line;
    } else {
      cur = next;
    }
  }

  if (cur) blocks.push(cur);
  return blocks;
}

async function lockUser(username: string) {
  await execFileAsync(
    "bash",
    [
      "-lc",
      `
pkill -u ${JSON.stringify(username)} >/dev/null 2>&1 || true
passwd -l ${JSON.stringify(username)} >/dev/null 2>&1
`,
    ],
    {
      timeout: 20000,
      maxBuffer: 512 * 1024,
    }
  );
}

export default {
  command: ["lock+"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return;

    const db = openDb();

    try {
      if (!isAdmin(db, ids)) {
        await reply("⛔ Comando solo para *admin*.");
        return;
      }

      const users = await listSystemUsers();
      if (!users.length) {
        await reply("No hay usuarios del sistema.");
        return;
      }

      const rows: Array<{ user: string; state: string }> = [];
      for (const u of users) {
        rows.push({ user: u, state: await getStatus(u) });
      }

      const maxUserLen = Math.max(...rows.map((x) => x.user.length), 5);
      const lines = rows.map((x, i) => formatLine(i + 1, x.user, x.state, maxUserLen));

      setWizard(db, ids.ownerKey, "ASK_USER", { users });

      await reply(`*LOCK+*\n\n*Elegí el usuario por número o nombre:*`);

      const blocks = splitLinesIntoBlocks(lines);
      for (const block of blocks) {
        await reply("```" + block + "```");
      }
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      if (!isAdmin(db, ids)) return false;

      const wz = getWizard(db, ids.ownerKey);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, ids.ownerKey);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_USER") {
        const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];
        const username = parsePick(msg, users);

        if (!username) {
          await reply("❌ Usuario inválido. Mandá número o nombre exacto.");
          return true;
        }

        try {
          await lockUser(username);
          clearWizard(db, ids.ownerKey);
          await reply(`✅ Usuario bloqueado: *${username}*`);
          return true;
        } catch (e: any) {
          clearWizard(db, ids.ownerKey);
          await reply(
            `⚠️ No pude bloquear.\nDetalle: \`${String(e?.message || "ERROR").slice(0, 180)}\``
          );
          return true;
        }
      }

      clearWizard(db, ids.ownerKey);
      await reply("⚠️ Proceso reiniciado. Ejecutá */lock+* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
