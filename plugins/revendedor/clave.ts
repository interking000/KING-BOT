import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "clave";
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

function getReseller(
  db: any,
  ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }
) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const row = db.prepare(`
      SELECT jid
      FROM resellers
      WHERE jid=?
        AND IFNULL(active,1)=1
        AND expires_at > ?
      LIMIT 1
    `).get(k, Date.now()) as any;

    if (row) return row;
  }

  return null;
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

function listOwnedUsers(db: any, ownerKey: string) {
  return db
    .prepare(`
      SELECT username
      FROM user_owners
      WHERE owner_jid=?
      ORDER BY username COLLATE NOCASE ASC
    `)
    .all(ownerKey)
    .map((r: any) => String(r.username || "").trim())
    .filter(Boolean);
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function padRight(str: string, width: number) {
  const s = String(str || "");
  return s.length >= width ? s : s + " ".repeat(width - s.length);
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

function validPass(raw: string) {
  const s = String(raw || "").trim();
  if (s.length < 4 || s.length > 32) return null;
  if (/\s/.test(s)) return null;
  return s;
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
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
  if (await isUserLocked(username)) return "LOCK";
  if (await isUserExpired(username)) return "EXPIRED";
  return "OK";
}

function formatLine(idx: number, user: string, state: string, maxUserLen: number) {
  return `${pad2(idx)} | ${padRight(user.toUpperCase(), maxUserLen)} | ${state}`;
}

async function getCurrentLimit(username: string) {
  try {
    const gecos = (
      await sh(
        `getent passwd ${JSON.stringify(username)} 2>/dev/null | awk -F: '{print $5}'`,
        8000,
        256 * 1024
      )
    ).trim();

    const m = gecos.match(/^\s*([0-9]{1,4})/);
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 1;
  } catch {
    return 1;
  }
}

async function changePasswordAndGecos(username: string, newPass: string) {
  const limit = await getCurrentLimit(username);

  const bash = `
set -e
echo ${JSON.stringify(`${username}:${newPass}`)} | chpasswd
usermod -c ${JSON.stringify(`${limit},${newPass}`)} ${JSON.stringify(username)}
`;
  await execFileAsync("bash", ["-lc", bash], {
    timeout: 20000,
    maxBuffer: 1024 * 1024,
  });

  return { limit };
}

function genId(prefix = "LED") {
  return `${prefix}-${crypto.randomBytes(8).toString("hex")}`;
}

function nowMs() {
  return Date.now();
}

export default {
  command: ["clave"],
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
      const reseller = getReseller(db, ids);
      if (!reseller) {
        await reply("⛔ Comando solo para *revendedores activos*.");
        return;
      }

      const users = listOwnedUsers(db, reseller.jid);
      if (!users.length) {
        await reply("No tenés usuarios ligados a tu cuenta.");
        return;
      }

      const rows: Array<{ user: string; state: string }> = [];
      for (const u of users) {
        rows.push({ user: u, state: await getStatus(u) });
      }

      const maxUserLen = Math.max(...rows.map((x) => x.user.length), 5);
      const lines = rows.map((x, i) => formatLine(i + 1, x.user, x.state, maxUserLen));

      clearWizard(db, ids.ownerKey);
      setWizard(db, ids.ownerKey, "ASK_USER", {
        users,
        reseller_jid: reseller.jid,
      });

      await reply(`*CLAVE*\n\n*Elegí el usuario por número o nombre:*`);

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
      const reseller = getReseller(db, ids);
      if (!reseller) return false;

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

        const own = db.prepare(`
          SELECT 1
          FROM user_owners
          WHERE owner_jid=? AND username=?
          LIMIT 1
        `).get(reseller.jid, username);

        if (!own) {
          clearWizard(db, ids.ownerKey);
          await reply("⛔ Ese usuario no está ligado a tu cuenta.");
          return true;
        }

        setWizard(db, ids.ownerKey, "ASK_PASS", {
          username,
          reseller_jid: reseller.jid,
        });

        await reply(
          `Usuario: *${username}*\n\n` +
          `Pasame la *nueva clave*.\n` +
          `Requisitos: 4 a 32 caracteres, sin espacios.`
        );
        return true;
      }

      if (wz.step === "ASK_PASS") {
        const username = String(wz.data?.username || "").trim();
        const resellerJid = String(wz.data?.reseller_jid || reseller.jid || "").trim();

        if (!username || !resellerJid) {
          clearWizard(db, ids.ownerKey);
          await reply("⚠️ Faltó el usuario. Ejecutá */clave* de nuevo.");
          return true;
        }

        const own = db.prepare(`
          SELECT 1
          FROM user_owners
          WHERE owner_jid=? AND username=?
          LIMIT 1
        `).get(resellerJid, username);

        if (!own) {
          clearWizard(db, ids.ownerKey);
          await reply("⛔ Ese usuario no está ligado a tu cuenta.");
          return true;
        }

        const newPass = validPass(msg);
        if (!newPass) {
          await reply("❌ Clave inválida. Debe tener 4 a 32 caracteres y no llevar espacios.");
          return true;
        }

        try {
          const { limit } = await changePasswordAndGecos(username, newPass);

          try {
            db.prepare(`
              UPDATE accounts
              SET last_pass_change_at=?
              WHERE username=?
            `).run(nowMs(), username);
          } catch {}

          try {
            db.prepare(`
              INSERT INTO reseller_ledger(
                id, reseller_jid, action, delta_credits, delta_days,
                username, plan_days, device_limit, actor_jid, created_at, note, meta_json
              ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            `).run(
              genId("LED"),
              resellerJid,
              "PASS_CHANGE",
              0,
              0,
              username,
              0,
              limit,
              resellerJid,
              nowMs(),
              "pass_change_by_reseller",
              JSON.stringify({ username, limit })
            );
          } catch {}

          clearWizard(db, ids.ownerKey);

          await reply(
            `✅ Clave cambiada.\n\n` +
            `Usuario: *${username}*\n` +
            `Clave nueva: *${newPass}*\n` +
            `Límite: *${limit}*`
          );
          return true;
        } catch (e: any) {
          clearWizard(db, ids.ownerKey);
          await reply(
            `⚠️ No pude cambiar la clave.\nDetalle: \`${String(e?.message || "ERROR").slice(0, 180)}\``
          );
          return true;
        }
      }

      clearWizard(db, ids.ownerKey);
      await reply("⚠️ Proceso reiniciado. Ejecutá */clave* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
