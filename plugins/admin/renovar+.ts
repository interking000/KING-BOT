// /root/KING-BOT/plugins/admin/renovar+.ts

import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const RENEW_SH = path.resolve("dist/scripts/renovar_usuario.js");
const WZ_NAME = "renovar+";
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

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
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

function toIntSafe(x: string, min: number, max: number) {
  const n = Number(String(x || "").trim());
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return Math.trunc(n);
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

async function getUserDays(username: string) {
  try {
    if (await isUserLocked(username)) return "LOCK";

    const raw = (
      await sh(
        `chage -l ${JSON.stringify(username)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();

    if (!raw || raw.toLowerCase().includes("never")) {
      return "∞";
    }

    const exp = new Date(raw).getTime();
    const now = Date.now();

    if (!Number.isFinite(exp) || exp <= 0) return "00 DIAS";

    const days = Math.floor((exp - now) / 86400000);

    if (days < 0) return "EXPIRADO";

    return `${pad2(days)} DIAS`;
  } catch {
    return "00 DIAS";
  }
}

function nowMs() {
  return Date.now();
}

function daysRemaining(expiresAtMs: number) {
  const d = Math.ceil((expiresAtMs - nowMs()) / 86400000);
  return d < 0 ? 0 : d;
}

function fmtDate(ms: number) {
  try {
    const d = new Date(ms);
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm}/${yy} ${hh}:${mi}`;
  } catch {
    return String(ms);
  }
}

function renewCarryAccount(db: any, actorKey: string, username: string, addDays: number) {
  const t = nowMs();

  const r = db.prepare(`
    SELECT expires_at, device_limit, created_by_jid, plan_days
    FROM accounts
    WHERE username=?
    LIMIT 1
  `).get(username) as any;

  const curExp = Number(r?.expires_at);
  const deviceLimit = Number(r?.device_limit ?? 1) || 1;
  const createdBy = String(r?.created_by_jid || actorKey || "");
  const planDays = Number(r?.plan_days || addDays) || addDays;

  const base = Number.isFinite(curExp) && curExp > t ? curExp : t;
  const newExp = base + addDays * 86400000;

  db.prepare(`
    INSERT OR IGNORE INTO user_owners(
      username, owner_jid, created_at, last_action_at, notes
    ) VALUES(?,?,?,?,?)
  `).run(
    username,
    createdBy,
    t,
    t,
    "AUTO_CREATE_ON_RENEW"
  );

  db.prepare(`
    INSERT OR REPLACE INTO accounts(
      username, created_by_jid, plan_days, device_limit,
      created_at, expires_at, status, last_renew_at, last_pass_change_at
    ) VALUES(
      ?,
      ?,
      ?,
      ?,
      COALESCE((SELECT created_at FROM accounts WHERE username=?), ?),
      ?,
      COALESCE((SELECT status FROM accounts WHERE username=?), 'ACTIVE'),
      ?,
      COALESCE((SELECT last_pass_change_at FROM accounts WHERE username=?), NULL)
    )
  `).run(
    username,
    createdBy,
    planDays,
    deviceLimit,
    username,
    t,
    newExp,
    username,
    t,
    username
  );

  return { newExp, deviceLimit };
}


function genId(prefix = "AUD") {
  return `${prefix}-${crypto.randomBytes(8).toString("hex")}`;
}

function errDetail(e: any) {
  const detail = String(e?.stderr || e?.stdout || e?.message || "RENEW_FAILED").trim();
  return detail.length ? detail.slice(0, 180) : "RENEW_FAILED";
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

export default {
  command: ["renovar+"],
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
        await reply("No hay usuarios del sistema para renovar.");
        return;
      }

      const rows: { user: string; days: string }[] = [];
      for (const u of users) {
        const d = await getUserDays(u);
        rows.push({ user: u, days: d });
      }

      const maxUserLen = Math.max(...rows.map((x) => x.user.length), 5);

      const lines = rows.map((x, i) => {
        const num = pad2(i + 1);
        const name = padRight(x.user.toUpperCase(), maxUserLen);
        return `${num} | ${name} | ${x.days}`;
      });

      setWizard(db, ids.ownerKey, "ASK_USER", { users });

      await reply(`*RENOVAR+*\n\n*Elegí el usuario por número o nombre:*`);

      const blocks = splitLinesIntoBlocks(lines);
      for (const block of blocks) {
        await reply("```" + block + "```");
      }

      await reply("Salir: cancelar");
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

        const state = await getUserDays(username);

        setWizard(db, ids.ownerKey, "ASK_DAYS", { username });

        await reply(
          `Usuario: *${username}*\n` +
          `Estado actual: *${state}*\n\n` +
          `Pasame los dias a renovar.\n` +
          `Ejemplo: *30*`
        );
        return true;
      }

      if (wz.step === "ASK_DAYS") {
        const days = toIntSafe(msg, 1, 3650);
        if (days === null) {
          await reply("❌ Días inválidos. Ejemplo: *30*");
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        if (!username) {
          clearWizard(db, ids.ownerKey);
          await reply("⚠️ Faltó el usuario. Ejecutá */renovar+* de nuevo.");
          return true;
        }

        const actor = ids.lid || ids.jid || ids.ownerKey || "";

        try {
          await execFileAsync("node", [RENEW_SH, username, String(days)], {
            timeout: 25000,
            env: { ...process.env, SQLITE_DB: DB_PATH },
          });

          const { newExp, deviceLimit } = renewCarryAccount(db, actor, username, days);

          try {
            db.prepare(`
              INSERT INTO audit_log(
                id, actor_jid, actor_role, action, username, value_int, created_at, details_json
              ) VALUES(?,?,?,?,?,?,?,?)
            `).run(
              genId("AUD"),
              actor,
              "ADMIN",
              "ACCOUNT_RENEW_ADMIN",
              username,
              days,
              nowMs(),
              JSON.stringify({ username, days, newExp, deviceLimit })
            );
          } catch {}

          clearWizard(db, ids.ownerKey);

          await reply(
            `*RENOVADO*\n\n` +
            `Usuario: *${username}*\n` +
            `Dias: *${days}*\n` +
            `Limite: *${deviceLimit}*\n` +
            `Vence: *${fmtDate(newExp)}*\n` +
            `Restan: *${daysRemaining(newExp)}* dia(s)`
          );
          return true;
        } catch (e: any) {
          const detail = errDetail(e);
          clearWizard(db, ids.ownerKey);
          await reply(
            `⚠️ No pude renovar.\n` +
            `Detalle: \`${detail}\`\n\n` +
            `Probá otra vez con */renovar+*`
          );
          return true;
        }
      }

      clearWizard(db, ids.ownerKey);
      await reply("⚠️ Proceso reiniciado. Ejecutá */renovar+* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
