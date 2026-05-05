// /root/KING-BOT/plugins/admin/r_info.ts

import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

const WZ_NAME = "r_info";

type Step = "MENU" | "ASK_NAME" | "CONFIRM";

function now() {
  return Date.now();
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  ensureWizardTable(db);
  return db;
}

function ensureWizardTable(db: any) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wizards (
      sender TEXT NOT NULL,
      name TEXT NOT NULL,
      step TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (sender, name)
    );
  `);
}

function getWizard(db: any, sender: string) {
  const r = db.prepare(
    "SELECT step, data_json, updated_at FROM wizards WHERE sender=? AND name=? LIMIT 1"
  ).get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return {
    step: String(r.step || ""),
    data,
    updatedAt: Number(r.updated_at || 0),
  };
}

function setWizard(db: any, sender: string, step: Step, data: any) {
  db.prepare(`
    INSERT INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
    ON CONFLICT(sender,name) DO UPDATE SET
      step=excluded.step,
      data_json=excluded.data_json,
      updated_at=excluded.updated_at
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function low(t: string) {
  return String(t || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isCancel(t: string) {
  const s = low(t);
  return s === "cancelar" || s === "cancel" || s === "salir" || s === "no";
}

function isYes(t: string) {
  const s = low(t);
  return s === "si" || s === "s" || s === "ok" || s === "dale";
}

function msgBox(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function isAdmin(db: any, sender: string) {
  const r = db.prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1").get(sender);
  return !!r;
}

function formatDateMs(ts?: number | null) {
  const n = Number(ts || 0);
  if (!n) return "???";
  try {
    return new Date(n).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
  } catch {
    return new Date(n).toLocaleString();
  }
}

function listResellerNames(db: any): string[] {
  return db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(name),''), jid) AS show_name
    FROM resellers
    ORDER BY LOWER(COALESCE(NULLIF(TRIM(name),''), jid)) ASC
  `).all()
    .map((r: any) => String(r.show_name || "").trim())
    .filter(Boolean);
}

function listLockedResellerNames(db: any): string[] {
  return db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(name),''), jid) AS show_name
    FROM resellers
    WHERE IFNULL(active,1)=0
    ORDER BY LOWER(COALESCE(NULLIF(TRIM(name),''), jid)) ASC
  `).all()
    .map((r: any) => String(r.show_name || "").trim())
    .filter(Boolean);
}

function getResellerByInput(db: any, input: string, onlyLocked = false) {
  const t = String(input || "").trim();
  if (!t) return null;

  const lockWhere = onlyLocked ? "AND IFNULL(active,1)=0" : "";

  const exactName = db.prepare(`
    SELECT
      jid,
      COALESCE(NULLIF(TRIM(name),''), jid) AS name,
      active,
      expires_at,
      credits_bank,
      credits_used,
      users_sold,
      locked_reason,
      locked_at,
      last_action_at,
      created_at,
      created_by,
      notes
    FROM resellers
    WHERE LOWER(COALESCE(name,'')) = LOWER(?)
    ${lockWhere}
    LIMIT 1
  `).get(t) as any;
  if (exactName) return exactName;

  const exactJid = db.prepare(`
    SELECT
      jid,
      COALESCE(NULLIF(TRIM(name),''), jid) AS name,
      active,
      expires_at,
      credits_bank,
      credits_used,
      users_sold,
      locked_reason,
      locked_at,
      last_action_at,
      created_at,
      created_by,
      notes
    FROM resellers
    WHERE jid = ?
    ${lockWhere}
    LIMIT 1
  `).get(t) as any;
  if (exactJid) return exactJid;

  const partial = db.prepare(`
    SELECT
      jid,
      COALESCE(NULLIF(TRIM(name),''), jid) AS name,
      active,
      expires_at,
      credits_bank,
      credits_used,
      users_sold,
      locked_reason,
      locked_at,
      last_action_at,
      created_at,
      created_by,
      notes
    FROM resellers
    WHERE LOWER(COALESCE(name,'')) LIKE LOWER(?)
    ${lockWhere}
    ORDER BY LOWER(COALESCE(name,jid)) ASC
    LIMIT 1
  `).get(`%${t}%`) as any;

  return partial || null;
}

function resellerInfoText(r: any) {
  const bank = Number(r.credits_bank || 0);
  const used = Number(r.credits_used || 0);
  const avail = bank - used;

  const daysRemaining =
    Number(r.expires_at || 0) <= Date.now()
      ? "0"
      : String(Math.ceil((Number(r.expires_at || 0) - Date.now()) / 86400000));

  const st = Number(r.active || 0) === 1 ? "🟢 ACTIVO" : "🔴 BLOQUEADO";

  return (
    `👤 Nombre: *${String(r.name || r.jid)}*\n` +
    `🆔 JID: \`${String(r.jid || "")}\`\n` +
    `📌 Estado: *${st}*\n` +
    `📅 Expira: *${formatDateMs(Number(r.expires_at || 0))}*\n` +
    `⏳ Días restantes: *${daysRemaining}*\n` +
    `💳 Créditos banco: *${bank}*\n` +
    `📉 Créditos usados: *${used}*\n` +
    `📦 Créditos disponibles: *${avail}*\n` +
    `👥 Usuarios vendidos: *${Number(r.users_sold || 0)}*\n` +
    `🛠️ Creado por: *${String(r.created_by || "-")}*\n` +
    `🔒 Razón lock: *${String(r.locked_reason || "-")}*\n` +
    `🕒 Lock at: *${r.locked_at ? formatDateMs(Number(r.locked_at)) : "-"}*\n` +
    `🕒 Última acción: *${r.last_action_at ? formatDateMs(Number(r.last_action_at)) : "-"}*`
  );
}

function actionLabel(a: string) {
  if (a === "LOCK") return "BLOQUEAR";
  if (a === "UNLOCK") return "DESBLOQUEAR";
  if (a === "INFO") return "INFO";
  if (a === "DELETE") return "ELIMINAR";
  return a;
}

export default {
  command: ["r_info"],
  private: true,
  wizard: WZ_NAME,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const sender = normalize(m.sender);
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();
    try {
      clearWizard(db, sender);

      if (!isAdmin(db, sender)) {
        return reply("⛔ Comando solo para *admin*.");
      }

      const names = listResellerNames(db);
      if (!names.length) {
        return reply(msgBox("👥 *R_INFO* ", "No hay revendedores cargados."));
      }

      setWizard(db, sender, "MENU", { names });

      const list = names.map((n) => `• *${n}*`).join("\n");

      return reply(
        msgBox(
          "👥 *R_INFO* ",
          `${list}\n\n` +
          `Elegí una acción:\n` +
          `*1* para lock\n` +
          `*2* para unlock\n` +
          `*3* para info\n` +
          `*4* para eliminar\n\n` +
          `✖️ Salir: *cancelar*`
        )
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const sender = normalize(m.sender);
    const msg = String(text || "").trim();
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (!msg) return false;

    const db = openDb();
    try {
      const wz = getWizard(db, sender);
      if (!wz) return false;

      if (wz.updatedAt && now() - wz.updatedAt > 7 * 60 * 1000) {
        clearWizard(db, sender);
        await reply("⏳ Se venció el proceso. Volvé a ejecutar */r_info*.");
        return true;
      }

      if (isCancel(msg)) {
        clearWizard(db, sender);
        await reply("✅ Operación cancelada.");
        return true;
      }

      if (!isAdmin(db, sender)) {
        clearWizard(db, sender);
        await reply("⛔ Comando solo para *admin*.");
        return true;
      }

      if (wz.step === "MENU") {
        const action = String(msg || "").trim();

        if (!["1", "2", "3", "4"].includes(action)) {
          await reply("❌ Opción inválida.\nMandá *1*, *2*, *3* o *4*.");
          return true;
        }

        const actionMap: Record<string, string> = {
          "1": "LOCK",
          "2": "UNLOCK",
          "3": "INFO",
          "4": "DELETE",
        };

        const chosen = actionMap[action];

        if (chosen === "UNLOCK") {
          const lockedNames = listLockedResellerNames(db);

          if (!lockedNames.length) {
            clearWizard(db, sender);
            await reply(msgBox("🔓 *UNLOCK* ", "No hay revendedores bloqueados."));
            return true;
          }

          setWizard(db, sender, "ASK_NAME", {
            action: chosen,
            names: lockedNames,
            onlyLocked: true,
          });

          const list = lockedNames.map((n) => `• *${n}*`).join("\n");

          await reply(
            msgBox(
              "🔓 *UNLOCK* ",
              `${list}\n\n` +
              `Ahora enviá el *nombre* del revendedor bloqueado.\n` +
              `✖️ Salir: *cancelar*`
            )
          );
          return true;
        }

        setWizard(db, sender, "ASK_NAME", {
          action: chosen,
          names: Array.isArray(wz.data?.names) ? wz.data.names : [],
          onlyLocked: false,
        });

        await reply(
          msgBox(
            "📝 *NOMBRE REVENDEDOR* ",
            `Acción: *${actionLabel(chosen)}*\n\n` +
            `Ahora enviá el *nombre* del revendedor.\n` +
            `✖️ Salir: *cancelar*`
          )
        );
        return true;
      }

      if (wz.step === "ASK_NAME") {
        const action = String(wz.data?.action || "");
        const onlyLocked = !!wz.data?.onlyLocked;

        const reseller = getResellerByInput(db, msg, onlyLocked);

        if (!reseller) {
          await reply("❌ No encontré ese revendedor.\nMandá el *nombre exacto* o una coincidencia clara.");
          return true;
        }

        if (action === "INFO") {
          clearWizard(db, sender);
          await reply(
            msgBox(
              "📋 *INFO REVENDEDOR* ",
              resellerInfoText(reseller)
            )
          );
          return true;
        }

        if (action === "LOCK" || action === "UNLOCK" || action === "DELETE") {
          setWizard(db, sender, "CONFIRM", {
            action,
            jid: String(reseller.jid || ""),
            name: String(reseller.name || reseller.jid || ""),
          });

          await reply(
            msgBox(
              "✅ *CONFIRMAR* ",
              `Acción: *${actionLabel(action)}*\n` +
              `Revendedor: *${String(reseller.name || reseller.jid)}*\n\n` +
              `Respondé *SI* para confirmar.\n` +
              `✖️ Salir: *cancelar*`
            )
          );
          return true;
        }

        clearWizard(db, sender);
        await reply("⚠️ Acción inválida. Volvé a ejecutar */r_info*.");
        return true;
      }

      if (wz.step === "CONFIRM") {
        if (!isYes(msg)) {
          await reply("🟡 Respondé *SI* para confirmar o *cancelar* para salir.");
          return true;
        }

        const action = String(wz.data?.action || "");
        const jid = String(wz.data?.jid || "");
        const name = String(wz.data?.name || jid);

        if (!jid || !action) {
          clearWizard(db, sender);
          await reply("⚠️ Error interno. Volvé a ejecutar */r_info*.");
          return true;
        }

        if (action === "LOCK") {
          db.prepare(`
            UPDATE resellers
            SET
              active=0,
              locked_reason='ADMIN_LOCK',
              locked_at=?,
              last_action_at=?
            WHERE jid=?
          `).run(now(), now(), jid);

          clearWizard(db, sender);
          await reply(
            msgBox(
              "🔒 *REVENDEDOR BLOQUEADO* ",
              `Revendedor: *${name}*\n✅ Estado: *BLOQUEADO*`
            )
          );
          return true;
        }

        if (action === "UNLOCK") {
          db.prepare(`
            UPDATE resellers
            SET
              active=1,
              locked_reason=NULL,
              locked_at=NULL,
              last_action_at=?
            WHERE jid=?
          `).run(now(), jid);

          clearWizard(db, sender);
          await reply(
            msgBox(
              "🔓 *REVENDEDOR DESBLOQUEADO* ",
              `Revendedor: *${name}*\n✅ Estado: *ACTIVO*`
            )
          );
          return true;
        }

        if (action === "DELETE") {
          db.prepare("DELETE FROM resellers WHERE jid=?").run(jid);

          clearWizard(db, sender);
          await reply(
            msgBox(
              "🗑️ *REVENDEDOR ELIMINADO* ",
              `Revendedor: *${name}*\n✅ Eliminado correctamente.`
            )
          );
          return true;
        }

        clearWizard(db, sender);
        await reply("⚠️ Acción inválida. Volvé a ejecutar */r_info*.");
        return true;
      }

      clearWizard(db, sender);
      return true;
    } finally {
      db.close();
    }
  },
};
