import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const ENV_PATH = path.resolve(".env");
const WZ_NAME = "ia";

type Step = "CONFIRM_TOGGLE";

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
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

function getSetting(db: any, key: string, fallback = "") {
  const row = db.prepare("SELECT value FROM settings WHERE key=? LIMIT 1").get(key) as
    | { value?: string }
    | undefined;
  return row?.value ?? fallback;
}

function setSetting(db: any, key: string, value: string) {
  db.prepare(`
    INSERT INTO settings(key,value)
    VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).run(key, value);
}

function getBotName() {
  try {
    const raw = fs.readFileSync(ENV_PATH, "utf8");
    const line = raw
      .split(/\r?\n/)
      .find((x) => x.trim().startsWith("BOT_NAME="));

    if (!line) return "KING•BOT";

    const val = line.replace(/^BOT_NAME=/, "").trim();
    if (!val) return "KING•BOT";

    return val.replace(/^['"]|['"]$/g, "") || "KING•BOT";
  } catch {
    return "KING•BOT";
  }
}

function getIaEnabled(db: any) {
  const v = String(getSetting(db, "IA_ENABLED", "1")).trim().toLowerCase();
  return v === "1" || v === "true";
}

function setWizard(db: any, sender: string, step: Step, data: any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function getWizard(db: any, sender: string) {
  const row = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!row) return null;

  let data: any = {};
  try {
    data = JSON.parse(row.data_json || "{}");
  } catch {}

  return {
    step: String(row.step || ""),
    data,
  };
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function isYes(raw: string) {
  const s = String(raw || "").trim().toLowerCase();
  return ["si", "sí", "s", "ok"].includes(s);
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

export default {
  command: ["ia"],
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

      clearWizard(db, ids.ownerKey);

      const botName = getBotName();
      const enabled = getIaEnabled(db);
      const target = enabled ? "0" : "1";

      setWizard(db, ids.ownerKey, "CONFIRM_TOGGLE", {
        target,
      });

      if (!enabled) {
        await reply(
          `🤖 *${botName}*\n\n` +
          `La IA se encuentra *desactivada*.\n` +
          `¿Querés activarla?\n\n` +
          `Respondé *si* o *cancelar*.`
        );
        return;
      }

      await reply(
        `🤖 *${botName}*\n\n` +
        `La IA se encuentra *activada*.\n` +
        `¿Querés desactivarla?\n\n` +
        `Respondé *si* o *cancelar*.`
      );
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
        await reply("✅ Operación cancelada.");
        return true;
      }

      if (wz.step === "CONFIRM_TOGGLE") {
        if (!isYes(msg)) {
          await reply("⚠️ Respondé *si* o *cancelar*.");
          return true;
        }

        const target = String(wz.data?.target || "");
        const botName = getBotName();

        if (target === "1") {
          setSetting(db, "IA_ENABLED", "1");
          clearWizard(db, ids.ownerKey);
          await reply(`✅ La IA de *${botName}* fue *activada* correctamente.`);
          return true;
        }

        if (target === "0") {
          setSetting(db, "IA_ENABLED", "0");
          clearWizard(db, ids.ownerKey);
          await reply(`✅ La IA de *${botName}* fue *desactivada* correctamente.`);
          return true;
        }

        clearWizard(db, ids.ownerKey);
        await reply("⚠️ Estado inválido. Ejecutá */ia* de nuevo.");
        return true;
      }

      clearWizard(db, ids.ownerKey);
      await reply("⚠️ Proceso reiniciado. Ejecutá */ia* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
