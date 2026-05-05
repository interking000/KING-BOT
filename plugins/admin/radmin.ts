import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "radmin";
const BOT_NAME = process.env.BOT_NAME || "KING•BOT";

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
}

function normalizeSender(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function normalizeTarget(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");

  if (s.endsWith("@c.us")) {
    s = s.replace("@c.us", "@s.whatsapp.net");
  }

  if (/^\d{6,20}$/.test(s)) {
    s = s + "@s.whatsapp.net";
  }

  if (!(s.endsWith("@lid") || s.endsWith("@s.whatsapp.net"))) {
    return "";
  }

  const left = s.split("@")[0] || "";
  if (!/^\d{6,20}$/.test(left)) {
    return "";
  }

  return s;
}



function extractIds(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalizeSender)
    .filter(Boolean);

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const primary = jid || lid || cands[0] || "";

  return { primary, jid, lid, cands };
}

function isAdmin(
  db: any,
  ids: { primary: string; jid: string | null; lid: string | null; cands: string[] }
) {
  const keys = [ids.primary, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }

  return false;
}

function fmtDate(ms: number) {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${day}/${m}/${y}`;
}

function fmtDateTime(ms: number) {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${day}/${m}/${y} ${hh}:${mm}`;
}

function toInt(x: any, def = 0) {
  const n = Number(String(x ?? "").replace(/[^\d-]/g, ""));
  return Number.isFinite(n) ? n : def;
}

function genId(prefix = "LED") {
  return `${prefix}-${crypto.randomBytes(10).toString("hex")}`;
}

function mapCommand(cmd: string) {
  switch (cmd) {
    case "r_añadir":
      return "radd";
    case "r_lista":
      return "rlist";
    case "r_info":
      return "rinfo";
    case "r_renovar":
      return "rrenew";
    case "r_bloquear":
      return "rblock";
    case "r_desbloquear":
      return "runblock";
    case "r_eliminar":
      return "rdel";
    case "r_editar":
      return "radmin";
    default:
      return cmd;
  }
}

type WizardRow = { step: string; data_json: string } | undefined;

function getWizard(db: any, sender: string) {
  const r: WizardRow = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=? LIMIT 1")
    .get(sender, WZ_NAME);

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return { step: String(r.step || ""), data };
}

function setWizard(db: any, sender: string, step: string, data: any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function insertLedger(
  db: any,
  reseller_jid: string,
  action: string,
  delta_credits: number,
  delta_days: number,
  device_limit: number,
  actor_jid: string,
  note: string
) {
  try {
    db.prepare(
      `INSERT INTO reseller_ledger(
        id,reseller_jid,action,delta_credits,delta_days,username,plan_days,device_limit,actor_jid,created_at,note,meta_json
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      genId("LED"),
      reseller_jid,
      action,
      delta_credits,
      delta_days,
      null,
      null,
      device_limit,
      actor_jid,
      now(),
      note || "",
      "{}"
    );
  } catch {}
}

function resellerState(active: number) {
  return Number(active) === 1 ? "ACTIVO" : "BLOQUEADO";
}

function getAllResellers(db: any) {
  return db.prepare(
    `SELECT
      jid,
      active,
      expires_at,
      credits_bank,
      credits_used,
      users_sold,
      locked_reason,
      name,
      notes
     FROM resellers
     ORDER BY active DESC, COALESCE(name, notes, jid) COLLATE NOCASE ASC`
  ).all() as any[];
}

function getResellerByJid(db: any, jid: string) {
  return db.prepare(
    `SELECT
      jid,
      active,
      expires_at,
      credits_bank,
      credits_used,
      users_sold,
      locked_reason,
      name,
      notes
     FROM resellers
     WHERE jid=?
     LIMIT 1`
  ).get(jid) as any;
}

function findResellerFromInput(rows: any[], msg: string) {
  const n = Number(msg);
  if (Number.isFinite(n) && n >= 1 && n <= rows.length) {
    return rows[n - 1];
  }

  const low = String(msg || "").trim().toLowerCase();

  return (
    rows.find((x: any) => String(x.name || "").trim().toLowerCase() === low) ||
    rows.find((x: any) => String(x.notes || "").trim().toLowerCase() === low) ||
    rows.find((x: any) => String(x.jid || "").trim().toLowerCase() === low) ||
    null
  );
}

function buildResellerList(rows: any[], title: string) {
  if (!rows.length) {
    return `👑 *${BOT_NAME}*\n\nNo hay revendedores cargados.`;
  }

  const lines = rows.slice(0, 60).map((r: any, i: number) => {
    const st = Number(r.active || 0) === 1 ? "✅" : "⛔";
    const displayName = String(r.name || r.notes || r.jid);
    const saldo = Number(r.credits_bank || 0) - Number(r.credits_used || 0);
    return (
      `${i + 1}. ${st} *${displayName}*\n` +
      `   ID: \`${String(r.jid)}\`\n` +
      `   Vence: ${fmtDate(Number(r.expires_at || 0))} | Saldo: *${saldo}*`
    );
  });

  return `👑 *${BOT_NAME}*\n\n*${title}*\n\n${lines.join("\n\n")}\n\nEnviá el *número* o el *nombre exacto*.\n✖️ Cancelar: *cancelar*`;
}

function buildInfo(r: any) {
  const saldo = Number(r.credits_bank || 0) - Number(r.credits_used || 0);
  const displayName = String(r.name || r.notes || "").trim() || "—";

  return (
    `👑 *INFO REVENDEDOR*\n\n` +
    `👤 Nombre: *${displayName}*\n` +
    `🆔 ID: \`${String(r.jid)}\`\n` +
    `📌 Estado: *${resellerState(Number(r.active || 0))}*\n` +
    `📅 Expira: *${fmtDate(Number(r.expires_at || 0))}*\n` +
    (r.locked_reason ? `🔒 Lock: \`${String(r.locked_reason)}\`\n` : "") +
    `\n💳 Créditos: *${Number(r.credits_bank || 0)}*\n` +
    `📉 Usados: *${Number(r.credits_used || 0)}*\n` +
    `✅ Saldo: *${saldo}*\n` +
    `👥 Users sold: *${Number(r.users_sold || 0)}*`
  );
}

function buildEditMenu(r: any) {
  const displayName = String(r.name || r.notes || r.jid);
  const saldo = Number(r.credits_bank || 0) - Number(r.credits_used || 0);

  return (
    `${BOT_NAME}\n\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `EDITAR REVENDEDOR\n` +
    `━━━━━━━━━━━━━━━━━━\n\n` +
    `👤 ${displayName}\n` +
    `🆔 ${String(r.jid)}\n` +
    `📅 Expira: ${fmtDate(Number(r.expires_at || 0))}\n` +
    `💳 Créditos: ${Number(r.credits_bank || 0)}\n` +
    `📉 Usados: ${Number(r.credits_used || 0)}\n` +
    `✅ Saldo: ${saldo}\n` +
    `📌 Estado: ${resellerState(Number(r.active || 0))}\n\n` +
    `1. Editar días\n` +
    `2. Editar crédito\n` +
    `3. Editar nombre\n` +
    `4. Bloquear\n` +
    `5. Desbloquear\n` +
    `6. Eliminar\n` +
    `7. Registro\n\n` +
    `0. Cancelar`
  );
}

export default {
  command: [
    "radmin",
    "radd",
    "rlist",
    "rinfo",
    "rrenew",
    "rblock",
    "runblock",
    "rdel",
    "r_añadir",
    "r_lista",
    "r_info",
    "r_renovar",
    "r_bloquear",
    "r_desbloquear",
    "r_eliminar",
    "r_editar",
  ],
  private: true,
  wizard: true,

  async run({ conn, m, args, command }: any) {
    if (!m || m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = extractIds(m);
    const actor = ids.primary || normalizeSender(m.sender || "");

    const db = openDb();
    try {
      if (!isAdmin(db, ids)) {
        await reply("⛔ Solo ADMIN.");
        return;
      }

      command = mapCommand(String(command || "").trim());

      if (command === "rlist") {
        const rows = getAllResellers(db);
        return reply(buildResellerList(rows, "LISTA DE REVENDEDORES"));
      }

      if (command === "rinfo") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_INFO_TARGET", { rows });
        return reply(buildResellerList(rows, "VER INFORMACIÓN"));
      }

      if (command === "rrenew") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_RENEW_TARGET", { rows });
        return reply(buildResellerList(rows, "RENOVAR REVENDEDOR"));
      }

      if (command === "rblock") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_BLOCK_TARGET", { rows });
        return reply(buildResellerList(rows, "BLOQUEAR REVENDEDOR"));
      }

      if (command === "runblock") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_UNBLOCK_TARGET", { rows });
        return reply(buildResellerList(rows, "DESBLOQUEAR REVENDEDOR"));
      }

      if (command === "rdel") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_DELETE_TARGET", { rows });
        return reply(buildResellerList(rows, "ELIMINAR REVENDEDOR"));
      }

      if (command === "radd") {
        clearWizard(db, actor);
        setWizard(db, actor, "ASK_DAYS_ADD", {});

        return reply(
          `👑 *ALTA REVENDEDOR*\n\n` +
          `📆 Mandá los *DÍAS DE ACCESO* (ej: 30)\n` +
          `✖️ Para cancelar: *cancelar*`
        );
      }

      if (command === "radmin") {
        const rows = getAllResellers(db);
        if (!rows.length) return reply("ℹ️ No hay revendedores cargados.");

        clearWizard(db, actor);
        setWizard(db, actor, "ASK_TARGET_EDIT", { rows });

        return reply(buildResellerList(rows, "EDITAR REVENDEDOR"));
      }
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (!m || m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = extractIds(m);
    const actor = ids.primary || normalizeSender(m.sender || "");

    const msg = String(text || "").trim();
    if (!msg) return false;

    const low = msg.toLowerCase();

    const db = openDb();
    try {
      if (!isAdmin(db, ids)) return false;

      const wz = getWizard(db, actor);
      if (!wz) return false;

      if (low === "cancelar" || low === "cancel" || low === "salir" || msg === "0") {
        clearWizard(db, actor);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_DAYS_ADD") {
        const days = toInt(msg, 0);
        if (days <= 0 || days > 3650) {
          await reply("❌ Días inválidos. Mandá un número (ej: 30)");
          return true;
        }

        setWizard(db, actor, "ASK_LIMIT_ADD", { days });
        await reply("🧾 Mandá el *LÍMITE DE VENTAS* (créditos) (ej: 50)");
        return true;
      }

      if (wz.step === "ASK_LIMIT_ADD") {
        const credits = toInt(msg, 0);
        if (credits <= 0 || credits > 1_000_000) {
          await reply("❌ Límite inválido. Mandá un número (ej: 50)");
          return true;
        }

        setWizard(db, actor, "ASK_NAME_ADD", { ...wz.data, credits });
        await reply("👤 Mandá el *NOMBRE/APODO* del revendedor");
        return true;
      }

      if (wz.step === "ASK_NAME_ADD") {
        const name = String(msg || "").trim();
        if (name.length < 2 || name.length > 40) {
          await reply("❌ Nombre inválido (2–40).");
          return true;
        }

        setWizard(db, actor, "ASK_ID_ADD", { ...wz.data, name });
        await reply("🆔 Mandá el *LID o JID* del revendedor");
        return true;
      }

      if (wz.step === "ASK_ID_ADD") {
        let target = String(msg || "").trim();
        target = normalizeTarget(target);

        if (!target) {
          await reply("❌ ID inválido. Debe terminar en @lid o @s.whatsapp.net");
          return true;
        }

        const days = Number(wz.data?.days || 0);
        const credits = Number(wz.data?.credits || 0);
        const name = String(wz.data?.name || "").trim();

        if (!days || !credits || !name) {
          clearWizard(db, actor);
          await reply("⚠️ Error interno. Volvé a /r_añadir");
          return true;
        }

        const t = now();
        const addMs = days * 86400_000;

        const exists = db.prepare(
          "SELECT jid, expires_at, credits_bank, credits_used FROM resellers WHERE jid=? LIMIT 1"
        ).get(target) as any;

        if (!exists) {
          const exp = t + addMs;

          db.prepare(
            `INSERT INTO resellers(
              jid, created_at, expires_at, active,
              credits_bank, credits_used, users_sold,
              name, created_by,
              locked_reason, locked_at, last_action_at, notes
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
          ).run(
            target,
            t,
            exp,
            1,
            credits,
            0,
            0,
            name,
            actor,
            null,
            null,
            t,
            name
          );

          insertLedger(db, target, "TOPUP", credits, days, credits, actor, name);

          clearWizard(db, actor);

          await reply(
            `✅ REVENDEDOR ACTIVADO\n\n` +
            `👤 Revendedor: ${name}\n` +
            `🆔 ID: ${target}\n` +
            `📆 DÍAS DE ACCESO: ${days}\n` +
            `🧾 LÍMITE DE VENTAS: ${credits}\n` +
            `⏳ FECHA DE EXPIRACIÓN: ${fmtDate(exp)}`
          );
          return true;
        } else {
          const curExp = Number(exists.expires_at || 0);
          const base = curExp > t ? curExp : t;
          const newExp = base + addMs;

          db.prepare(
            `UPDATE resellers
             SET active=1,
                 expires_at=?,
                 credits_bank = credits_bank + ?,
                 name = CASE WHEN ? != '' THEN ? ELSE name END,
                 last_action_at=?,
                 notes = CASE WHEN ? != '' THEN ? ELSE notes END,
                 locked_reason=NULL,
                 locked_at=NULL
             WHERE jid=?`
          ).run(newExp, credits, name, name, t, name, name, target);

          insertLedger(db, target, "TOPUP", credits, days, credits, actor, name);

          const row = db.prepare(
            `SELECT credits_bank, credits_used, expires_at, name, notes
             FROM resellers WHERE jid=? LIMIT 1`
          ).get(target) as any;

          const saldo = Number(row.credits_bank || 0) - Number(row.credits_used || 0);
          const displayName = String(row.name || row.notes || name).trim() || name;

          clearWizard(db, actor);

          await reply(
            `✅ REVENDEDOR ACTUALIZADO\n\n` +
            `👤 Revendedor: ${displayName}\n` +
            `🆔 ID: ${target}\n` +
            `📆 DÍAS DE ACCESO: +${days}\n` +
            `🧾 LÍMITE DE VENTAS: +${credits}\n` +
            `⏳ FECHA DE EXPIRACIÓN: ${fmtDate(Number(row.expires_at || 0))}\n` +
            `📌 Saldo actual: ${saldo}`
          );
          return true;
        }
      }

      if (wz.step === "ASK_INFO_TARGET") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        const r = getResellerByJid(db, selected.jid);
        if (!r) {
          await reply("❌ Ese revendedor ya no existe.");
          return true;
        }

        clearWizard(db, actor);
        await reply(buildInfo(r));
        return true;
      }

      if (wz.step === "ASK_RENEW_TARGET") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        setWizard(db, actor, "ASK_RENEW_DAYS", { jid: selected.jid });
        await reply("📆 Enviá los *días a sumar*.");
        return true;
      }

      if (wz.step === "ASK_RENEW_DAYS") {
        const days = toInt(msg, 0);
        if (days <= 0) {
          await reply("❌ Días inválidos.");
          return true;
        }

        setWizard(db, actor, "ASK_RENEW_CREDITS", { ...wz.data, days });
        await reply("💳 Enviá los *créditos a sumar*.");
        return true;
      }

      if (wz.step === "ASK_RENEW_CREDITS") {
        const credits = toInt(msg, 0);
        if (credits < 0) {
          await reply("❌ Créditos inválidos.");
          return true;
        }

        const jid = String(wz.data?.jid || "");
        const days = Number(wz.data?.days || 0);

        const row = db.prepare(
          `SELECT expires_at, credits_bank, credits_used, name, notes
           FROM resellers WHERE jid=? LIMIT 1`
        ).get(jid) as any;

        if (!row) {
          clearWizard(db, actor);
          await reply("❌ Ese revendedor ya no existe.");
          return true;
        }

        const t = now();
        const curExp = Number(row.expires_at || 0);
        const base = curExp > t ? curExp : t;
        const newExp = base + days * 86400_000;

        db.prepare(
          `UPDATE resellers
           SET active=1,
               expires_at=?,
               credits_bank=credits_bank + ?,
               locked_reason=NULL,
               locked_at=NULL,
               last_action_at=?
           WHERE jid=?`
        ).run(newExp, credits, t, jid);

        insertLedger(db, jid, "TOPUP", credits, days, credits, actor, `Renovación +${days} días / +${credits} créditos`);

        const updated = db.prepare(
          `SELECT credits_bank, credits_used, expires_at, name, notes
           FROM resellers WHERE jid=? LIMIT 1`
        ).get(jid) as any;

        const saldo = Number(updated.credits_bank || 0) - Number(updated.credits_used || 0);
        const displayName = String(updated.name || updated.notes || jid);

        clearWizard(db, actor);
        await reply(
          `✅ REVENDEDOR RENOVADO\n\n` +
          `👤 Revendedor: ${displayName}\n` +
          `🆔 ID: ${jid}\n` +
          `📆 Días sumados: +${days}\n` +
          `💳 Créditos sumados: +${credits}\n` +
          `⏳ Nueva expiración: ${fmtDate(Number(updated.expires_at || 0))}\n` +
          `📌 Saldo actual: ${saldo}`
        );
        return true;
      }

      if (wz.step === "ASK_BLOCK_TARGET") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        db.prepare(
          "UPDATE resellers SET active=0, locked_reason='ADMIN_LOCK', locked_at=?, last_action_at=? WHERE jid=?"
        ).run(now(), now(), selected.jid);

        insertLedger(db, selected.jid, "LOCK", 0, 0, 0, actor, "Bloqueado desde r_bloquear");

        clearWizard(db, actor);
        await reply(`🔒 Revendedor bloqueado:\n\`${selected.jid}\``);
        return true;
      }

      if (wz.step === "ASK_UNBLOCK_TARGET") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        db.prepare(
          "UPDATE resellers SET active=1, locked_reason=NULL, locked_at=NULL, last_action_at=? WHERE jid=?"
        ).run(now(), selected.jid);

        insertLedger(db, selected.jid, "UNLOCK", 0, 0, 0, actor, "Desbloqueado desde r_desbloquear");

        clearWizard(db, actor);
        await reply(`🔓 Revendedor desbloqueado:\n\`${selected.jid}\``);
        return true;
      }

      if (wz.step === "ASK_DELETE_TARGET") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        setWizard(db, actor, "ASK_CONFIRM_DELETE", { jid: selected.jid });
        await reply(`🗑️ Vas a eliminar:\n\`${selected.jid}\`\n\nEscribí *SI ELIMINAR* para confirmar.`);
        return true;
      }

      if (wz.step === "ASK_CONFIRM_DELETE") {
        if (msg !== "SI ELIMINAR") {
          await reply("❌ Confirmación inválida. Escribí exactamente: SI ELIMINAR");
          return true;
        }

        const jid = String(wz.data?.jid || "");
        db.prepare("DELETE FROM resellers WHERE jid=?").run(jid);

        clearWizard(db, actor);
        await reply(`🗑️ Eliminado: \`${jid}\``);
        return true;
      }

      if (wz.step === "ASK_TARGET_EDIT") {
        const selected = findResellerFromInput(wz.data.rows || [], msg);
        if (!selected) {
          await reply("❌ No encontré ese revendedor.");
          return true;
        }

        const r = getResellerByJid(db, selected.jid);
        if (!r) {
          await reply("❌ Ese revendedor ya no existe.");
          return true;
        }

        setWizard(db, actor, "ASK_EDIT_ACTION", { jid: r.jid });
        await reply(buildEditMenu(r));
        return true;
      }

      if (wz.step === "ASK_EDIT_ACTION") {
        const jid = String(wz.data?.jid || "");
        const r = getResellerByJid(db, jid);

        if (!r) {
          clearWizard(db, actor);
          await reply("❌ Ese revendedor ya no existe.");
          return true;
        }

        if (msg === "1") {
          setWizard(db, actor, "ASK_SET_DAYS", { jid });
          await reply("📆 Enviá los *nuevos días restantes* que quieres dejarle. Ejemplo: 30");
          return true;
        }

        if (msg === "2") {
          setWizard(db, actor, "ASK_SET_CREDITS", { jid });
          await reply("💳 Enviá el *nuevo crédito total* que tendrá.");
          return true;
        }

        if (msg === "3") {
          setWizard(db, actor, "ASK_SET_NAME", { jid });
          await reply("✏️ Enviá el *nuevo nombre*.");
          return true;
        }

        if (msg === "4") {
          db.prepare(
            "UPDATE resellers SET active=0, locked_reason='ADMIN_LOCK', locked_at=?, last_action_at=? WHERE jid=?"
          ).run(now(), now(), jid);

          insertLedger(db, jid, "LOCK", 0, 0, 0, actor, "Bloqueado desde r_editar");
          clearWizard(db, actor);
          await reply("🔒 Revendedor bloqueado.");
          return true;
        }

        if (msg === "5") {
          db.prepare(
            "UPDATE resellers SET active=1, locked_reason=NULL, locked_at=NULL, last_action_at=? WHERE jid=?"
          ).run(now(), jid);

          insertLedger(db, jid, "UNLOCK", 0, 0, 0, actor, "Desbloqueado desde r_editar");
          clearWizard(db, actor);
          await reply("🔓 Revendedor desbloqueado.");
          return true;
        }

        if (msg === "6") {
          setWizard(db, actor, "ASK_CONFIRM_DELETE", { jid });
          await reply("🗑️ Escribí *SI ELIMINAR* para confirmar.");
          return true;
        }

        if (msg === "7") {
          const logs = db.prepare(
            `SELECT action, delta_credits, delta_days, note, created_at
             FROM reseller_ledger
             WHERE reseller_jid=?
             ORDER BY created_at DESC
             LIMIT 15`
          ).all(jid) as any[];

          clearWizard(db, actor);

          if (!logs.length) {
            await reply("📜 Sin movimientos.");
            return true;
          }

          const txt = logs.map((l: any, i: number) =>
            `${i + 1}. *${String(l.action)}*\n` +
            `🕒 ${fmtDateTime(Number(l.created_at || 0))}\n` +
            `💳 Δ crédito: ${Number(l.delta_credits || 0)}\n` +
            `📆 Δ días: ${Number(l.delta_days || 0)}\n` +
            (l.note ? `📝 ${String(l.note)}` : "")
          ).join("\n\n");

          await reply(`📜 *REGISTRO REVENDEDOR*\n\n${txt}`);
          return true;
        }

        await reply("❌ Opción inválida.");
        return true;
      }

      if (wz.step === "ASK_SET_DAYS") {
        const days = toInt(msg, 0);
        if (days <= 0) {
          await reply("❌ Días inválidos.");
          return true;
        }

        const jid = String(wz.data?.jid || "");
        const newExp = now() + days * 86400_000;

        db.prepare(
          "UPDATE resellers SET expires_at=?, active=1, locked_reason=NULL, locked_at=NULL, last_action_at=? WHERE jid=?"
        ).run(newExp, now(), jid);

        insertLedger(db, jid, "EXTEND", 0, days, 0, actor, `Set días restantes = ${days}`);

        clearWizard(db, actor);
        await reply(`✅ Días actualizados.\n📅 Nueva expiración: *${fmtDate(newExp)}*`);
        return true;
      }

      if (wz.step === "ASK_SET_CREDITS") {
        const total = toInt(msg, -1);
        if (total < 0) {
          await reply("❌ Crédito inválido.");
          return true;
        }

        const jid = String(wz.data?.jid || "");
        const current = db.prepare(
          "SELECT credits_bank, credits_used FROM resellers WHERE jid=? LIMIT 1"
        ).get(jid) as any;

        if (!current) {
          clearWizard(db, actor);
          await reply("❌ Ese revendedor ya no existe.");
          return true;
        }

        const used = Number(current.credits_used || 0);
        if (total < used) {
          await reply(`❌ No puede ser menor al crédito usado (${used}).`);
          return true;
        }

        const delta = total - Number(current.credits_bank || 0);

        db.prepare(
          "UPDATE resellers SET credits_bank=?, last_action_at=? WHERE jid=?"
        ).run(total, now(), jid);

        insertLedger(db, jid, "TOPUP", delta, 0, total, actor, `Set crédito total = ${total}`);

        clearWizard(db, actor);
        await reply(`✅ Créditos actualizados.\n💳 Nuevo crédito total: *${total}*`);
        return true;
      }

      if (wz.step === "ASK_SET_NAME") {
        const newName = String(msg || "").trim();
        if (newName.length < 2 || newName.length > 40) {
          await reply("❌ Nombre inválido.");
          return true;
        }

        const jid = String(wz.data?.jid || "");

        db.prepare(
          "UPDATE resellers SET name=?, notes=?, last_action_at=? WHERE jid=?"
        ).run(newName, newName, now(), jid);

        insertLedger(db, jid, "INFO", 0, 0, 0, actor, `Set nombre = ${newName}`);

        clearWizard(db, actor);
        await reply(`✅ Nombre actualizado.\n👤 Nuevo nombre: *${newName}*`);
        return true;
      }

      clearWizard(db, actor);
      await reply("⚠️ Se reinició el proceso. Volvé a usar el comando.");
      return true;
    } finally {
      db.close();
    }
  },
};
