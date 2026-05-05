import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "reactivar";
const API_BASE = process.env.API_BASE_URL || "http://127.0.0.1:3000";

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
  const keys = Array.from(new Set([jid, lid].filter(Boolean))) as string[];
  return { jid, lid, keys };
}

function pickOwnerKey(ids: { jid: string | null; lid: string | null; keys: string[] }) {
  return ids.lid || ids.jid || ids.keys[0] || "";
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

function fmtARS(n: number) {
  const s = String(Math.trunc(n));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function genId(prefix = "PUR") {
  return `${prefix}-${crypto.randomBytes(10).toString("hex")}`;
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

function isValidUser(u: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(String(u || "").trim());
}

function isValidPass(p: string) {
  const s = String(p || "").trim();
  return s.length >= 4 && s.length <= 32;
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

function readActivePlans(db: any) {
  try {
    const rows = db.prepare(`
      SELECT days, price_base_ars
      FROM plans
      WHERE active=1
      ORDER BY sort ASC, days ASC
    `).all() as any[];

    return rows
      .map((r) => ({
        days: Number(r.days),
        price: Number(r.price_base_ars),
      }))
      .filter(
        (p) =>
          Number.isFinite(p.days) &&
          Number.isFinite(p.price) &&
          p.days > 0 &&
          p.price > 0
      );
  } catch {
    return [];
  }
}

function cleanupClosedPurchases(db: any, ownerKey: string) {
  db.prepare(`
    DELETE FROM purchases
    WHERE owner_jid=?
      AND status IN ('DELIVERED','CANCELLED','FAILED','EXPIRED')
  `).run(ownerKey);
}

function hasOpenPurchase(db: any, ownerKey: string) {
  const r = db.prepare(`
    SELECT id, kind, status, username, plan_days, price_ars
    FROM purchases
    WHERE owner_jid=?
      AND status IN ('DRAFT','WAITING_PAYMENT','APPROVED')
    ORDER BY created_at DESC
    LIMIT 1
  `).get(ownerKey) as any;

  return r || null;
}

function isAdminByKeys(db: any, ids: { jid: string | null; lid: string | null; keys: string[] }) {
  const keys = [ids.jid, ids.lid, ...ids.keys].filter(Boolean) as string[];
  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }
  return false;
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

async function getSystemUserMeta(username: string) {
  const u = String(username || "").trim();
  if (!u) return null;

  const exists = (
    await sh(`getent passwd ${JSON.stringify(u)} >/dev/null 2>&1 && echo YES || echo NO`, 8000)
  ).trim();

  if (exists !== "YES") return null;

  const gecos = (
    await sh(
      `getent passwd ${JSON.stringify(u)} | awk -F: '{print $5}'`,
      8000,
      256 * 1024
    )
  ).trim();

  let limit = 1;
  let password = u;

  if (gecos) {
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);

    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) limit = n;
    }

    if (typeof m?.[2] === "string" && m[2].trim().length) {
      password = m[2].trim();
    }
  }

  const locked = await isUserLocked(u);

  const expRaw = (
    await sh(
      `chage -l ${JSON.stringify(u)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
      8000,
      256 * 1024
    )
  ).trim();

  let expLabel = "DESCONOCIDO";
  let daysLeft = 0;
  let state = locked ? "BLOQUEADO" : "ACTIVO";

  if (!expRaw || expRaw.toLowerCase() === "never") {
    expLabel = "NEVER";
    daysLeft = 999999;
  } else {
    const expEpochStr = (
      await sh(
        `date -d ${JSON.stringify(expRaw)} +%s 2>/dev/null || echo 0`,
        8000,
        256 * 1024
      )
    ).trim();

    const expEpoch = Number(expEpochStr) || 0;
    const nowEpoch = Math.floor(Date.now() / 1000);

    if (expEpoch > 0) {
      const diff = Math.floor((expEpoch - nowEpoch) / 86400);
      daysLeft = diff < 0 ? 0 : diff;

      if (diff < 0 && !locked) state = "EXPIRADO";

      expLabel = (
        await sh(
          `date -d ${JSON.stringify(expRaw)} '+%d/%m/%Y' 2>/dev/null || echo ${JSON.stringify(expRaw)}`,
          8000,
          256 * 1024
        )
      ).trim();
    }
  }

  return {
    username: u,
    password,
    limit,
    expLabel,
    daysLeft,
    state,
  };
}

async function mpCreateLink(args: {
  title: string;
  price: number;
  ref: string;
  sender: string;
  days: number;
  limit: number;
  username: string;
}) {
  const r = await fetch(`${API_BASE}/api/mp/create`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });

  const txt = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(txt);
  } catch {}

  if (!r.ok || !j?.ok) {
    const err = j?.error || `HTTP_${r.status}`;
    throw new Error(`${err}`);
  }

  return j as { ok: true; ref: string; pref_id?: string; init_point?: string };
}

export default {
  command: ["reactivar", "renovar"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = pickOwnerKey(ids);
    if (!ownerKey) return;

    const db = openDb();
    try {
      cleanupClosedPurchases(db, ownerKey);

      const open = hasOpenPurchase(db, ownerKey);
      if (open) {
        return reply(
          `╭━━⚠️ *OPERACIÓN ABIERTA* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `🧾 *ID:* \`${open.id}\`\n` +
          `📌 *Tipo:* *${String(open.kind || "BUY")}*\n` +
          `📍 *Estado:* *${String(open.status || "DRAFT")}*\n\n` +
          `Si ya pagaste, ejecutá */continuar*.`
        );
      }

      setWizardAll(db, ids.keys, "ASK_USER", {
        startedAt: now(),
        actor_is_admin: isAdminByKeys(db, ids),
      });

      return reply(
        `╭━━♻️ *REACTIVAR ACCESO* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
        `Mandame tu *usuario* para validar tu acceso.\n\n` +
        `✖️ Escribí *cancelar* para salir`
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = pickOwnerKey(ids);
    const msg = String(text || "").trim();
    if (!msg || !ownerKey) return false;

    const db = openDb();
    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply(`✅ *Operación cancelada.*`);
        return true;
      }

      if (wz.step === "ASK_USER") {
        if (!isValidUser(msg)) {
          await reply(
            `╭━━❌ *USUARIO INVÁLIDO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `Usá letras, números y \`._-\` (3–32).\n` +
            `Probá de nuevo.`
          );
          return true;
        }

        const sysMeta = await getSystemUserMeta(msg);
        if (!sysMeta) {
          clearWizardAll(db, ids.keys);
          await reply(
            `╭━━⚠️ *USUARIO NO EXISTE* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `No encontré ese usuario en el sistema.\n\n` +
            `📌 Probá con:\n` +
            `• */comprar*\n` +
            `• */planes*`
          );
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_PASS", {
          username: sysMeta.username,
          realPass: sysMeta.password,
          limit: sysMeta.limit,
          expLabel: sysMeta.expLabel,
          daysLeft: sysMeta.daysLeft,
          state: sysMeta.state,
          actor_is_admin: Boolean(wz.data?.actor_is_admin),
        });

        await reply(
          `╭━━✅ *USUARIO VÁLIDO* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
          `👤 *Usuario:* *${sysMeta.username}*\n\n` +
          `Ahora mandame tu *contraseña* para validar que sos el dueño del acceso.\n\n` +
          `✖️ Escribí *cancelar* para salir`
        );
        return true;
      }

      if (wz.step === "ASK_PASS") {
        if (!isValidPass(msg)) {
          await reply(
            `╭━━❌ *CLAVE INVÁLIDA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `La contraseña debe tener entre *4 y 32* caracteres.`
          );
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        const realPass = String(wz.data?.realPass || "").trim();

        if (!username || !realPass || msg !== realPass) {
          await reply(
            `╭━━❌ *VALIDACIÓN FALLIDA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `La contraseña no coincide con el usuario *${username || "?"}*.`
          );
          return true;
        }

        const plans = readActivePlans(db);
        if (!plans.length) {
          clearWizardAll(db, ids.keys);
          await reply(`⚠️ No hay planes activos para reactivar.`);
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_DAYS", {
          username,
          realPass,
          limit: Number(wz.data?.limit || 1),
          expLabel: String(wz.data?.expLabel || "DESCONOCIDO"),
          daysLeft: Number(wz.data?.daysLeft || 0),
          state: String(wz.data?.state || "ACTIVO"),
          actor_is_admin: Boolean(wz.data?.actor_is_admin),
        });

        await reply(
          `╭━━🔓 *ACCESO VALIDADO* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `👤 *Usuario:* *${username}*\n` +
          `📌 *Estado:* *${String(wz.data?.state || "ACTIVO")}*\n` +
          `📱 *Límite:* *${Number(wz.data?.limit || 1)}*\n` +
          `⏳ *Días restantes:* *${Number(wz.data?.daysLeft || 0)}*\n` +
          `📅 *Expira el:* *${String(wz.data?.expLabel || "DESCONOCIDO")}*\n\n` +
          `📆 *Planes disponibles:*\n` +
          `${plans.map((p) => `• *${p.days}* días — *$${fmtARS(p.price)}*`).join("\n")}\n\n` +
          `Mandá solo los *días* que querés renovar.\n` +
          `✖️ Escribí *cancelar* para salir`
        );
        return true;
      }

      if (wz.step === "ASK_DAYS") {
        const n = Number(msg);
        const plans = readActivePlans(db);
        const plan = plans.find((p) => p.days === n);

        if (!Number.isFinite(n) || !plan) {
          await reply(`❌ Día inválido.\nElegí uno de: \`${plans.map((p) => p.days).join(", ")}\``);
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        const realPass = String(wz.data?.realPass || "").trim();
        const limit = Number(wz.data?.limit || 1) || 1;
        const total = Number(plan.price);

        const purchaseId = genId("PUR");

        db.prepare(`
          INSERT INTO purchases(
            id, kind, owner_jid, username, plan_days, device_limit, price_ars,
            status, created_at, updated_at, meta_json, error
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          purchaseId,
          "RENEW",
          ownerKey,
          username,
          n,
          limit,
          total,
          "WAITING_PAYMENT",
          now(),
          now(),
          JSON.stringify({
            source: "whatsapp",
            step: "PAYMENT_RENEW",
            carry_days: Number(wz.data?.daysLeft || 0),
            from_command: "reactivar",
            validated_by_pass: true,
          }),
          null
        );

        try {
          const out = await mpCreateLink({
            title: `Renovación KING•BOT ${n} días`,
            price: total,
            ref: purchaseId,
            sender: ownerKey,
            days: n,
            limit,
            username,
          });

          clearWizardAll(db, ids.keys);

          await reply(
            `╭━━💳 *RENOVACIÓN GENERADA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `🧾 *ID:* \`${purchaseId}\`\n` +
            `👤 *Usuario:* \`${username}\`\n` +
            `🔐 *Clave:* \`${realPass}\`\n` +
            `📆 *Días:* *${n}*\n` +
            `📱 *Límite:* *${limit}*\n` +
            `💵 *Total:* *$${fmtARS(total)} ARS*\n` +
            `📅 *Expira actual:* *${String(wz.data?.expLabel || "DESCONOCIDO")}*\n\n` +
            `✅ Pagá con este link:\n${out.init_point}\n\n` +
            `📌 Cuando termines el pago, ejecutá:\n*/continuar*`
          );
          return true;
        } catch {
          clearWizardAll(db, ids.keys);
          await reply(
            `╭━━⚠️ *ERROR DE PAGO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
            `No pude generar el link de pago.\n` +
            `Probá otra vez con */reactivar*.`
          );
          return true;
        }
      }

      clearWizardAll(db, ids.keys);
      return true;
    } finally {
      db.close();
    }
  },
};
