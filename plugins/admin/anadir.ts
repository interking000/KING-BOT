// /root/KING-BOT/plugins/admin/anadir.ts
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "anadir"; // sin ñ para que el handler lo matchee siempre

// Opcional: owner fijo. Si lo dejás vacío, igual pueden usarlo los admins activos.
const OWNER_KEYS = new Set<string>([
  // "549XXXXXXXXXX@s.whatsapp.net",
  // "43564541153345@lid",
]);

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

function getSenderKeys(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalize)
    .filter(Boolean);

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const keys = Array.from(new Set([jid, lid].filter(Boolean))) as string[];

  return { jid, lid, keys };
}

function isOwnerByKeys(keys: string[]) {
  if (!OWNER_KEYS.size) return false;
  return keys.some((k) => OWNER_KEYS.has(k));
}

function isAdminActive(db: any, keys: string[]) {
  for (const k of keys) {
    const row = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND active=1 LIMIT 1")
      .get(k);
    if (row) return true;
  }
  return false;
}

function isAdminOrOwner(db: any, m: any) {
  const ids = getSenderKeys(m);
  return isOwnerByKeys(ids.keys) || isAdminActive(db, ids.keys);
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

/* ===========================
   Wizard helpers (DUAL KEY)
=========================== */

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  const t = Date.now();
  for (const k of keys) {
    db.prepare(
      `
      INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `
    ).run(k, WZ_NAME, step, JSON.stringify(data || {}), t);
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db
      .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
      .get(k, WZ_NAME) as any;

    if (!r) continue;

    let data: any = {};
    try {
      data = JSON.parse(r.data_json || "{}");
    } catch {}

    return { senderKey: k, step: String(r.step || ""), data };
  }
  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(k, WZ_NAME);
  }
}

/* ===========================
   Parsing target
=========================== */

function parseTargetId(raw: string) {
  let s = normalize(raw);

  // acepta número pelado
  if (/^\d{6,18}$/.test(s)) s = s + "@s.whatsapp.net";

  // validamos formato
  if (!s.endsWith("@s.whatsapp.net") && !s.endsWith("@lid")) return null;

  return s;
}

/* ===========================
   Helpers
=========================== */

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

function clampName(s: string) {
  return String(s || "").trim().slice(0, 40);
}

function toIntSafe(x: string, min: number, max: number) {
  const n = Number(String(x || "").trim());
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return Math.trunc(n);
}

export default {
  // aliases: con y sin ñ + tu comando /añdir
  command: ["anadir", "añadir", "añdir", "addrev", "addreseller"],
  private: true,
  wizard: true,

  async run({ conn, m, args }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return;

    const ids = getSenderKeys(m);
    const db = openDb();

    try {
      if (!isAdminOrOwner(db, m)) {
        return reply("❌ Solo *ADMIN* u *OWNER* pueden usar este comando.");
      }

      const rawTarget = String(args?.[0] || "").trim();
      const targetJid = parseTargetId(rawTarget);

      if (!targetJid) {
        return reply(
          `╭━━👑 *AÑADIR REVENDEDOR* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Enviame el *LID* del usuario que formará parte del equipo de revendedores.\n\n` +
            `✖️ Escribí *cancelar* para salir`
        );
      }

      setWizardAll(db, ids.keys, "ASK_DAYS", {
        targetJid,
        startedAt: Date.now(),
      });

      return reply(
        `╭━━👑 *AÑADIR REVENDEDOR* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `🆔 Usuario: \`${targetJid}\`\n\n` +
          `📆 Pasame los *días* de expiración (ej: *30*)\n` +
          `✖️ cancelar = salir`
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return false;

    const ids = getSenderKeys(m);
    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();
    try {
      if (!isAdminOrOwner(db, m)) return false;

      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_DAYS") {
        const days = toIntSafe(msg, 1, 3650);
        if (days === null) {
          await reply("❌ Días inválidos. Ej: *30*");
          return true;
        }
        setWizardAll(db, ids.keys, "ASK_LIMIT", { ...wz.data, days });
        await reply("📦 Límite de ventas (créditos) que podrá usar (ej: *50*)");
        return true;
      }

      if (wz.step === "ASK_LIMIT") {
        const limitSales = toIntSafe(msg, 1, 100000);
        if (limitSales === null) {
          await reply("❌ Límite inválido. Ej: *50*");
          return true;
        }
        setWizardAll(db, ids.keys, "ASK_NAME", { ...wz.data, limitSales });
        await reply("📝 Nombre del revendedor (ej: *Juan Rev*)");
        return true;
      }

      if (wz.step === "ASK_NAME") {
        const name = clampName(msg);
        const targetJid = String(wz.data?.targetJid || "").trim();
        const days = Number(wz.data?.days || 0);
        const limitSales = Number(wz.data?.limitSales || 0);

        if (!targetJid || !Number.isFinite(days) || days <= 0 || !Number.isFinite(limitSales) || limitSales <= 0) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ Datos incompletos. Volvé a ejecutar */añdir <lid>*");
          return true;
        }

        const now = Date.now();
        const expiresAt = now + days * 24 * 60 * 60 * 1000;
        const actor = ids.jid || ids.lid || ids.keys[0] || "";

        try {
          // ✅ INSERT compatible con TU schema real
          db.prepare(
            `
            INSERT OR REPLACE INTO resellers(
              jid, created_at, expires_at, active,
              credits_bank, credits_used, users_sold,
              name, created_by, locked_reason, locked_at, last_action_at, notes
            ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
          `
          ).run(
            targetJid,
            now,
            expiresAt,
            1,
            Math.trunc(limitSales), // credits_bank = limite ventas
            0,
            0,
            name,
            actor,
            null,
            null,
            now,
            "added_by_anadir"
          );

          // opcional: auditar
          try {
            db.prepare(
              `
              INSERT INTO audit_log(
                id, actor_jid, actor_role, action, username, value_int, created_at, details_json
              ) VALUES(?,?,?,?,?,?,?,?)
            `
            ).run(
              `AUD-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`,
              actor,
              "ADMIN",
              "RESELLER_ADD",
              null,
              Math.trunc(limitSales),
              now,
              JSON.stringify({ reseller: targetJid, days, expiresAt, name })
            );
          } catch {}

          clearWizardAll(db, ids.keys);

          await reply(
            `╭━━✅ *REVENDEDOR AGREGADO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
              `👤 Usuario: \`${targetJid}\`\n` +
              `📝 Nombre: *${name}*\n` +
              `📆 Días: *${days}*\n` +
              `📦 Límite ventas: *${limitSales}*\n` +
              `⏳ Expira: *${fmtDate(expiresAt)}*\n\n` +
              `✨ Es un placer que forme parte del equipo de revendedores.\n\n` +
              `📌 Puede usar el comando:\n` +
              `➡️ */revendedor*`
          );

          return true;
        } catch (e: any) {
          // ✅ si algo falla, que responda y no quede colgado
          const detail = String(e?.message || "DB_ERROR").slice(0, 160);
          clearWizardAll(db, ids.keys);
          await reply(`❌ Error guardando en DB: ${detail}\n> Volvé a intentar con */añdir <lid>*`);
          return true;
        }
      }

      // fallback
      clearWizardAll(db, ids.keys);
      await reply("⚠️ Proceso reiniciado. Ejecutá */añdir <lid>* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
