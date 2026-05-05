import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const BOT_NAME = process.env.BOT_NAME || "BOT";
const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "info_rev";

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
}

function getCurrentHour() {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
}

function formatHourFromEpoch(ms?: number | null) {
  if (!ms || !Number.isFinite(ms)) return "-";

  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function getSenderIds(m: any) {
  const cands = [
    m?.sender,
    m?.key?.participant,
    m?.key?.remoteJid,
  ]
    .map(normalize)
    .filter(Boolean);

  const jid =
    cands.find((x: string) => x.endsWith("@s.whatsapp.net")) || null;

  const lid =
    cands.find((x: string) => x.endsWith("@lid")) || null;

  const ownerKey = lid || jid || cands[0] || "";
  const keys = Array.from(new Set([ownerKey, jid, lid, ...cands].filter(Boolean))) as string[];

  return { ownerKey, jid, lid, keys, cands };
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

function getActiveResellerByLid(db: any, lid: string | null) {
  if (!lid) return null;

  return db.prepare(`
    SELECT jid, active, expires_at, credits_bank, credits_used, name
    FROM resellers
    WHERE jid=?
      AND IFNULL(active,1)=1
      AND expires_at > ?
    LIMIT 1
  `).get(lid, now()) as any;
}

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards
      (sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(
      k,
      WZ_NAME,
      step,
      JSON.stringify(data || {}),
      now()
    );
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db.prepare(
      "SELECT step,data_json FROM wizards WHERE sender=? AND name=?"
    ).get(k, WZ_NAME) as any;

    if (!r) continue;

    let data: any = {};
    try {
      data = JSON.parse(r.data_json || "{}");
    } catch {}

    return {
      step: String(r.step || ""),
      data
    };
  }

  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare(
      "DELETE FROM wizards WHERE sender=? AND name=?"
    ).run(k, WZ_NAME);
  }
}

function listOwnedUsers(db: any, ownerLid: string) {
  return db
    .prepare(`
      SELECT username
      FROM user_owners
      WHERE owner_jid=?
      ORDER BY username COLLATE NOCASE ASC
    `)
    .all(ownerLid)
    .map((r: any) => String(r.username || "").trim())
    .filter(Boolean);
}

function parsePick(msg: string, users: string[]) {
  const raw = String(msg || "").trim();
  if (!raw) return null;

  if (/^\d+$/.test(raw)) {
    const idx = Number(raw);
    if (idx >= 1 && idx <= users.length) {
      return users[idx - 1];
    }
    return null;
  }

  return null;
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });

  return String(stdout || "");
}

async function getUserInfo(username: string) {
  const gecos = (
    await sh(
      `getent passwd ${JSON.stringify(username)} 2>/dev/null | awk -F: '{print $5}'`,
      8000,
      256 * 1024
    )
  ).trim();

  let limit = 1;
  let pass = username;

  if (gecos) {
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) limit = n;
    }

    if (typeof m?.[2] === "string" && m[2].trim().length) {
      pass = m[2].trim();
    }
  }

  const expRaw = (
    await sh(
      `chage -l ${JSON.stringify(username)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
      8000,
      256 * 1024
    )
  ).trim();

  let expLabel = "-";

  if (!expRaw || expRaw.toLowerCase() === "never") {
    expLabel = "NEVER";
  } else {
    expLabel = (
      await sh(
        `date -d ${JSON.stringify(expRaw)} '+%d/%m/%Y' 2>/dev/null || echo ${JSON.stringify(expRaw)}`,
        8000,
        64 * 1024
      )
    ).trim();
  }

  return {
    username,
    pass,
    limit,
    expLabel,
  };
}

function buildListMessage(users: string[]) {
  return (
    `👑 *${BOT_NAME}*\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `INFO DE USUARIOS\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    users.map((u, i) => `${i + 1}. ${u}`).join("\n") +
    `\n\nEnviá el *número* del usuario.\n` +
    `✖️ cancelar = salir`
  );
}

function buildInfoMessage(info: any, createdAt?: number | null) {
  return (
    `👑 *${BOT_NAME}*\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `INFO DEL USUARIO\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `👤 Usuario: \`${info.username}\`\n` +
    `🔐 Clave: \`${info.pass}\`\n` +
    `📱 Límite: ${info.limit}\n` +
    `📅 Vence el: ${info.expLabel}\n` +
    `🕒 De la hora: ${formatHourFromEpoch(createdAt)}`
  );
}

export default {
  command: ["info"],
  wizardName: WZ_NAME,
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key.remoteJid;
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      if (!ids.lid) {
        return reply("❌ Este comando requiere usar tu *LID*.");
      }

      const reseller = getActiveResellerByLid(db, ids.lid);
      if (!reseller) {
        return reply("❌ Solo *revendedores activos* pueden usar este comando.");
      }

      const users = listOwnedUsers(db, ids.lid);

      if (!users.length) {
        return reply(
          `👑 *${BOT_NAME}*\n\n` +
          `━━━━━━━━━━━━━━━━━━\n` +
          `INFO DE USUARIOS\n` +
          `━━━━━━━━━━━━━━━━━━\n\n` +
          `⚠️ No tenés usuarios ligados a tu *LID*.`
        );
      }

      clearWizardAll(db, ids.keys);
      setWizardAll(db, ids.keys, "ASK_PICK", {
        owner_lid: ids.lid,
        users
      });

      return reply(buildListMessage(users));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key.remoteJid;
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      const msg = String(text || "").trim();

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_PICK") {
        const ownerLid = String(wz.data?.owner_lid || "").trim();
        const users = Array.isArray(wz.data?.users)
          ? wz.data.users.map(String)
          : [];

        if (!ownerLid || !users.length) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ Proceso inválido. Ejecutá */info* de nuevo.");
          return true;
        }

        const reseller = getActiveResellerByLid(db, ownerLid);
        if (!reseller) {
          clearWizardAll(db, ids.keys);
          await reply("❌ Solo *revendedores activos* pueden usar este comando.");
          return true;
        }

        const username = parsePick(msg, users);
        if (!username) {
          await reply("❌ Número inválido. Elegí un usuario de la lista.");
          return true;
        }

        const info = await getUserInfo(username);

        const acc = db.prepare(`
          SELECT created_at
          FROM accounts
          WHERE username=?
          LIMIT 1
        `).get(username) as any;

        const owner = db.prepare(`
          SELECT created_at
          FROM user_owners
          WHERE username=?
          LIMIT 1
        `).get(username) as any;

        const createdAt =
          Number(acc?.created_at || 0) ||
          Number(owner?.created_at || 0) ||
          0;

        clearWizardAll(db, ids.keys);

        await reply(buildInfoMessage(info, createdAt));
        return true;
      }

      clearWizardAll(db, ids.keys);
      await reply("⚠️ Proceso reiniciado. Ejecutá */info* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
