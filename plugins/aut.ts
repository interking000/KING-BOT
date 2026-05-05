// /root/KING-BOT/plugins/aut.ts
import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

// Guardamos el challenge en la tabla wizards usando name = "admin+"
const WZ_NAME = "admin+";
const CODE_TTL_MS = 3 * 60 * 1000; // 3 minutos

function normalizeSender(raw: string): string {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@"); // 549..:12@s.whatsapp.net -> 549..@s.whatsapp.net
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function extractIds(m: any) {
  const candidates = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalizeSender)
    .filter(Boolean);

  const jid = candidates.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = candidates.find((x) => x.endsWith("@lid")) || null;

  return { jid, lid };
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

function normalizeCode(s: string) {
  return String(s || "").trim().replace(/\s+/g, "");
}

function isFourDigits(s: string) {
  return /^\d{4}$/.test(s);
}

function gen4Digits(): string {
  const n = crypto.randomInt(0, 10000);
  return String(n).padStart(4, "0");
}

function upsertAdmin(db: any, id: string, note: string) {
  const t = now();
  db.prepare(
    `
    INSERT INTO admins (jid, created_at, active, notes)
    VALUES (?, ?, 1, ?)
    ON CONFLICT(jid) DO UPDATE SET
      active=1,
      notes=excluded.notes
  `
  ).run(id, t, note);
}

function deleteAdmin(db: any, id: string) {
  db.prepare("DELETE FROM admins WHERE jid=?").run(id);
}

function isAdmin(db: any, jid: string | null, lid: string | null): boolean {
  if (jid) {
    const r = db.prepare("SELECT 1 FROM admins WHERE jid=? AND active=1 LIMIT 1").get(jid);
    if (r) return true;
  }
  if (lid) {
    const r = db.prepare("SELECT 1 FROM admins WHERE jid=? AND active=1 LIMIT 1").get(lid);
    if (r) return true;
  }
  return false;
}

function hasAnyAdmin(db: any): boolean {
  const r = db.prepare("SELECT COUNT(1) AS c FROM admins WHERE active=1").get() as any;
  return Number(r?.c || 0) > 0;
}

type WizardRow = { step: string; data_json: string; updated_at: number } | undefined;

function getWizard(db: any, sender: string) {
  const r: WizardRow = db
    .prepare("SELECT step, data_json, updated_at FROM wizards WHERE sender=? AND name=? LIMIT 1")
    .get(sender, WZ_NAME);

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse((r as any).data_json || "{}");
  } catch {}

  return {
    step: String((r as any).step || ""),
    data,
    updated_at: Number((r as any).updated_at || 0),
  };
}

function setWizard(db: any, sender: string, step: string, data: any) {
  db.prepare(
    `
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `
  ).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function parseAdminTarget(raw: string) {
  const s = normalizeCode(raw).toLowerCase();

  // números -> asumimos teléfono
  if (/^\d{6,20}$/.test(s)) {
    return {
      phone: s,
      jid: `${s}@s.whatsapp.net`,
      lid: `${s}@lid`,
    };
  }

  // jid/lid directo
  if (s.endsWith("@s.whatsapp.net")) return { phone: null, jid: s, lid: null };
  if (s.endsWith("@lid")) return { phone: null, jid: null, lid: s };

  return { phone: null, jid: null, lid: null };
}

/**
 * Plugin PASIVO:
 * - Se ejecuta en cada mensaje privado (tu handler ya hace eso).
 * - Intercepta comandos /admin+ /admin- /admins
 * - También intercepta "1234" (código) sin prefijo.
 */
export default {
  command: [], // ✅ PASIVO (se ejecuta siempre)

  async run({ conn, m, text }: any) {
    try {
      if (!m || m.isGroup) return;

      const chatId = m.key?.remoteJid || "";
      const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

      const { jid, lid } = extractIds(m);
      const sender = normalizeSender(m.sender || jid || lid || "");
      if (!sender) return;

      const msg = String(text || "").trim();
      if (!msg) return;

      const db = openDb();
      try {
        // ✅ Auto-sync silencioso: si ya es admin por JID/LID, guardar ambos si aparecen
        if (isAdmin(db, jid, lid)) {
          if (jid) upsertAdmin(db, jid, "auto-sync jid");
          if (lid) upsertAdmin(db, lid, "auto-sync lid");
        }

        // ==========================
        // 1) Confirmación por código SIN prefijo: "1234"
        // ==========================
        const onlyCode = normalizeCode(msg);
        if (isFourDigits(onlyCode)) {
          const wz = getWizard(db, sender);
          if (!wz || wz.step !== "WAIT_CODE") return; // si no hay challenge, ignorar

          const codeSaved = String(wz.data?.code || "");
          const expiresAt = Number(wz.data?.expiresAt || 0);

          if (!codeSaved || !Number.isFinite(expiresAt)) {
            clearWizard(db, sender);
            await reply("⚠️ Verificación corrupta. Volvé a empezar con: */admin+*");
            return;
          }

          if (now() > expiresAt) {
            clearWizard(db, sender);
            await reply("⏳ Código vencido.\nPedí otro con: */admin+*");
            return;
          }

          if (onlyCode !== codeSaved) {
            await reply("❌ Código incorrecto.\nEnviá SOLO los 4 dígitos que te dio el bot.");
            return;
          }

          // ✅ OK: agrega como admin guardando JID y LID (prioridad ids actuales)
          const finalJid = jid || String(wz.data?.jid || "") || null;
          const finalLid = lid || String(wz.data?.lid || "") || null;

          if (!finalJid && !finalLid) {
            clearWizard(db, sender);
            await reply("⚠️ No pude detectar tu ID de WhatsApp.\nMandá */admin+* de nuevo.");
            return;
          }

          if (finalJid) upsertAdmin(db, finalJid, "admin+ verified (jid)");
          if (finalLid) upsertAdmin(db, finalLid, "admin+ verified (lid)");

          clearWizard(db, sender);

          await reply(
            `╭━━✅ *ADMIN ACTIVADO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
              `Ya quedaste como *ADMIN* ✅\n\n` +
              (finalJid ? `• JID: \`${finalJid}\`\n` : "") +
              (finalLid ? `• LID: \`${finalLid}\`\n` : "")
          );
          return;
        }

        // ==========================
        // 2) Comandos con prefijo
        // ==========================
        const low = msg.toLowerCase();

        // /admins
        if (low === "/admins" || low === "!admins" || low === ".admins") {
          // solo admin puede listar
          if (!isAdmin(db, jid, lid)) {
            await reply("❌ No autorizado.");
            return;
          }

          const rows = db
            .prepare("SELECT jid, active, notes FROM admins ORDER BY jid")
            .all() as any[];

          if (!rows.length) {
            await reply("📭 No hay admins en la DB.");
            return;
          }

          const lines = rows.map((r) => `• ${r.jid} — ${r.active ? "ON" : "OFF"} — ${r.notes || ""}`.trim());
          await reply(`╭━━👑 *ADMINS* ━━╮\n╰━━━━━━━━━━━━━━╯\n` + lines.join("\n"));
          return;
        }

        // /admin+  (inicia)  |  /admin+ 1234 (confirma)
        if (low.startsWith("/admin+") || low.startsWith("!admin+") || low.startsWith(".admin+")) {
          // Seguridad:
          // - Si NO hay admins todavía -> permitimos bootstrap (primer admin)
          // - Si YA hay admins -> solo un admin puede iniciar/verificar
          const anyAdmin = hasAnyAdmin(db);
          if (anyAdmin && !isAdmin(db, jid, lid)) {
            await reply("❌ No autorizado.\n> Ya existe un admin en el sistema.");
            return;
          }

          const parts = msg.split(/\s+/);
          const a0 = normalizeCode(parts[1] || "");

          // /admin+  (sin código)
          if (!a0) {
            const code = gen4Digits();
            const expiresAt = now() + CODE_TTL_MS;

            setWizard(db, sender, "WAIT_CODE", {
              code,
              expiresAt,
              jid: jid || null,
              lid: lid || null,
            });

            await reply(
              `╭━━👑 *ADMIN VERIFICACIÓN* ━━╮\n` +
                `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
                `✅ Tu código es: *${code}*\n\n` +
                `Ahora enviá *SOLO* el código (sin /):\n` +
                `Ej: *${code}*\n\n` +
                `⌛ Vence en *3 minutos*.`
            );
            return;
          }

          // /admin+ 1234 (atajo por comando)
          if (!isFourDigits(a0)) {
            await reply("❌ Código inválido.\nUsá: */admin+* y después mandá SOLO 4 dígitos.");
            return;
          }

          // Reutilizamos la lógica: simulamos mensaje "1234"
          const wz = getWizard(db, sender);
          if (!wz || wz.step !== "WAIT_CODE") {
            await reply("⚠️ No hay verificación activa.\nPrimero mandá: */admin+*");
            return;
          }

          const codeSaved = String(wz.data?.code || "");
          const expiresAt = Number(wz.data?.expiresAt || 0);

          if (now() > expiresAt) {
            clearWizard(db, sender);
            await reply("⏳ Código vencido.\nPedí otro con: */admin+*");
            return;
          }

          if (a0 !== codeSaved) {
            await reply("❌ Código incorrecto.\nProbá de nuevo.");
            return;
          }

          const finalJid = jid || String(wz.data?.jid || "") || null;
          const finalLid = lid || String(wz.data?.lid || "") || null;

          if (finalJid) upsertAdmin(db, finalJid, "admin+ verified (jid)");
          if (finalLid) upsertAdmin(db, finalLid, "admin+ verified (lid)");

          clearWizard(db, sender);

          await reply("✅ Listo. Ya sos *ADMIN*.");
          return;
        }

        // /admin- <numero|jid|lid>
        if (low.startsWith("/admin-") || low.startsWith("!admin-") || low.startsWith(".admin-")) {
          if (!isAdmin(db, jid, lid)) {
            await reply("❌ No autorizado.");
            return;
          }

          const parts = msg.split(/\s+/);
          const targetRaw = parts[1] || "";
          if (!targetRaw) {
            await reply("Uso: */admin- 549XXXXXXXXXX*  ó */admin- 549..@s.whatsapp.net*  ó */admin- 549..@lid*");
            return;
          }

          const t = parseAdminTarget(targetRaw);
          if (!t.jid && !t.lid) {
            await reply("❌ Formato inválido.\nUsá número, @s.whatsapp.net o @lid");
            return;
          }

          // Evitar auto-borrarse accidentalmente (opcional)
          const meJ = jid || "";
          const meL = lid || "";

          if ((t.jid && t.jid === meJ) || (t.lid && t.lid === meL)) {
            await reply("⚠️ No te podés borrar a vos mismo con este comando.");
            return;
          }

          if (t.jid) deleteAdmin(db, t.jid);
          if (t.lid) deleteAdmin(db, t.lid);

          await reply(
            `✅ Admin eliminado.\n` +
              (t.jid ? `• ${t.jid}\n` : "") +
              (t.lid ? `• ${t.lid}\n` : "")
          );
          return;
        }
      } finally {
        db.close();
      }
    } catch {
      // silencioso
    }
  },
};
