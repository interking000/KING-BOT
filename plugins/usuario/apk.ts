// /root/KING-BOT/plugins/usuario/apk.ts
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const APK_DIR = "/root/KING-BOT/media/apk";
const BOT_NAME = process.env.BOT_NAME || "KING•BOT";
const WZ_NAME = "apk";

type WizardRow = { step: string; data_json: string } | undefined;

function normalizeSender(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function getSenderIds(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalizeSender)
    .filter(Boolean);

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;

  const keys = [jid, lid].filter(Boolean) as string[];
  const uniq = Array.from(new Set(keys));
  return { jid, lid, keys: uniq };
}

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
}

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  const t = now();
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(k, WZ_NAME, step, JSON.stringify(data || {}), t);
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r: WizardRow = db
      .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
      .get(k, WZ_NAME);

    if (!r) continue;

    let data: any = {};
    try {
      data = JSON.parse(r.data_json || "{}");
    } catch {}

    return { senderKey: k, step: String((r as any).step || ""), data };
  }
  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(k, WZ_NAME);
  }
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no", "0"].includes(s);
}

function listApkFiles() {
  if (!fs.existsSync(APK_DIR)) return [];

  return fs
    .readdirSync(APK_DIR)
    .filter((f) => f.toLowerCase().endsWith(".apk"))
    .sort((a, b) => a.localeCompare(b, "es"));
}

export default {
  command: ["apk"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    const chatId = m.key?.remoteJid || "";
    const pushName = m.pushName || "cliente";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      const files = listApkFiles();

      if (!files.length) {
        clearWizardAll(db, ids.keys);
        return reply(
          `╭━━⚠️ *SIN APK DISPONIBLES* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `Por el momento no hay aplicaciones disponibles.\n\n` +
          `Por favor, intentá nuevamente más tarde.`
        );
      }

      setWizardAll(db, ids.keys, "ASK_APK", { files, startedAt: now() });

      const listado = files
        .map((name, i) => `*${i + 1}.* ${name}`)
        .join("\n");

      return reply(
        `╭━━━🤖 *${BOT_NAME}* ━━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `👋 Hola *${pushName}* 😊\n\n` +
        `Es un placer atenderte.\n` +
        `Soy *${BOT_NAME}*, asistente oficial del sistema.\n\n` +
        `📦 *Aplicaciones disponibles:*\n` +
        `${listado}\n\n` +
        `✍️ Respondé con el *número* de la APK que querés recibir.\n` +
        `Ejemplo: *1*\n\n` +
        `❌ Escribí *cancelar* para salir.`
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    const chatId = m.key?.remoteJid || "";
    const pushName = m.pushName || "cliente";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply(`✅ Operación cancelada correctamente.`);
        return true;
      }

      if (wz.step !== "ASK_APK") {
        clearWizardAll(db, ids.keys);
        return false;
      }

      const files = Array.isArray(wz.data?.files) ? wz.data.files : [];
      if (!files.length) {
        clearWizardAll(db, ids.keys);
        await reply(`⚠️ La lista de aplicaciones expiró. Ejecutá nuevamente */apk*.`);
        return true;
      }

      const n = Number(msg);
      if (!Number.isFinite(n) || n < 1 || n > files.length) {
        await reply(
          `❌ Opción inválida.\n` +
          `Elegí un número del *1* al *${files.length}*.\n\n` +
          `O escribí *cancelar* para salir.`
        );
        return true;
      }

      const chosen = files[n - 1];
      const apkPath = path.join(APK_DIR, chosen);

      if (!fs.existsSync(apkPath)) {
        clearWizardAll(db, ids.keys);
        await reply(
          `⚠️ La aplicación seleccionada ya no está disponible.\n` +
          `Por favor ejecutá nuevamente */apk*.`
        );
        return true;
      }

      await conn.sendMessage(
        chatId,
        {
          text:
            `╭━━📦 *ENVÍO DE APK* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `👋 Perfecto *${pushName}* 😊\n\n` +
            `A continuación te envío la aplicación seleccionada:\n` +
            `*${chosen}*\n\n` +
            `📲 Descargala e instalala normalmente.\n` +
            `✨ Si necesitás ayuda, escribime y con gusto te asistiré.\n\n` +
            `Gracias por confiar en *${BOT_NAME}* 💎`
        },
        { quoted: m }
      );

      await conn.sendMessage(
        chatId,
        {
          document: fs.readFileSync(apkPath),
          mimetype: "application/vnd.android.package-archive",
          fileName: chosen,
          caption:
            `📦 *${chosen}*\n\n` +
            `✅ Archivo enviado correctamente.\n` +
            `🤖 *${BOT_NAME}*`,
        },
        { quoted: m }
      );

      clearWizardAll(db, ids.keys);
      return true;
    } catch (e: any) {
      clearWizardAll(db, ids.keys);
      await reply(
        `❌ Ocurrió un error enviando la aplicación.\n` +
        `${e?.message || "Error desconocido"}`
      );
      return true;
    } finally {
      db.close();
    }
  },
};
