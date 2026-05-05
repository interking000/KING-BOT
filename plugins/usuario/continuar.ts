import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getVpsById } from "../../lib/vpsdb.js";
import { createUserOnRemoteVps, renewUserOnRemoteVps } from "../../lib/vpsssh.js";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CREATE_SH = path.resolve("dist/scripts/crear_usuario.js");
const RENEW_SH = path.resolve("dist/scripts/renovar_usuario.js");
const WZ_NAME = "continuar";
const APK_DIR = path.resolve("media", "apk");
const PURCHASE_TTL_MS = 5 * 60 * 1000;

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
  const keys = Array.from(new Set([jid, lid].filter(Boolean))) as string[];

  return { jid, lid, keys };
}

function isValidUser(u: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(String(u || "").trim());
}

function isValidPass(p: string) {
  const s = String(p || "").trim();
  return s.length >= 4 && s.length <= 32;
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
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
    const r = db.prepare(
      "SELECT step,data_json FROM wizards WHERE sender=? AND name=?"
    ).get(k, WZ_NAME) as any;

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

function insertOwnerAndAccount(
  db: any,
  ownerKey: string,
  username: string,
  days: number,
  limit: number
) {
  const t = now();

  db.prepare(`
    INSERT OR REPLACE INTO user_owners(username, owner_jid, created_at, last_action_at)
    VALUES(?,?,?,?)
  `).run(username, ownerKey, t, t);

  const expiresAt = t + days * 24 * 60 * 60 * 1000;

  db.prepare(`
    INSERT OR REPLACE INTO accounts(
      username, created_by_jid, plan_days, device_limit,
      created_at, expires_at, status, last_renew_at, last_pass_change_at
    ) VALUES(?,?,?,?,?,?,?,?,?)
  `).run(username, ownerKey, days, limit, t, expiresAt, "ACTIVE", null, null);

  return { expiresAt };
}

function upsertAccountVpsMap(
  db: any,
  ownerKey: string,
  username: string,
  meta: any
) {
  const t = now();

  const targetType =
    String(meta?.target_type || "MAIN").toUpperCase() === "REMOTE" ? "REMOTE" : "MAIN";

  const nodeId =
    meta?.node_id === null || meta?.node_id === undefined
      ? null
      : Number(meta.node_id);

  const nodeLabel =
    String(meta?.node_label || (targetType === "MAIN" ? "Principal" : "")).trim() || null;

  const nodeRole =
    String(meta?.node_role || "USO_PERSONAL").trim() || "USO_PERSONAL";

  const host =
    String(meta?.host || (targetType === "MAIN" ? "LOCAL" : "")).trim() || null;

  db.prepare(`
    INSERT INTO account_vps_map(
      username, owner_jid, target_type, node_id, node_label, node_role, host,
      created_at, updated_at, notes
    ) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET
      owner_jid=excluded.owner_jid,
      target_type=excluded.target_type,
      node_id=excluded.node_id,
      node_label=excluded.node_label,
      node_role=excluded.node_role,
      host=excluded.host,
      updated_at=excluded.updated_at,
      notes=excluded.notes
  `).run(
    username,
    ownerKey,
    targetType,
    nodeId,
    nodeLabel,
    nodeRole,
    host,
    t,
    t,
    null
  );
}

function daysRemaining(expiresAtMs: number) {
  const d = Math.ceil((expiresAtMs - now()) / 86400000);
  return d < 0 ? 0 : d;
}

function pickOwnerKey(ids: { jid: string | null; lid: string | null; keys: string[] }) {
  return ids.lid || ids.jid || ids.keys[0] || "";
}

function errDetail(e: any) {
  const detail = String(e?.stderr || e?.stdout || e?.message || "CREATE_USER_FAILED").trim();
  return detail.length ? detail.slice(0, 180) : "CREATE_USER_FAILED";
}

function looksLikeUserExists(detail: string) {
  const s = detail.toLowerCase();
  return s.includes("ya existe") || s.includes("already exists") || s.includes("exists");
}

function cleanupClosedPurchases(db: any, ownerKey: string) {
  db.prepare(`
    DELETE FROM purchases
    WHERE owner_jid=?
      AND status IN ('DELIVERED','CANCELLED','FAILED','EXPIRED')
  `).run(ownerKey);
}

function expirePendingPurchases(db: any, ownerKey: string) {
  db.prepare(`
    UPDATE purchases
    SET status='EXPIRED',
        updated_at=?,
        error='PURCHASE_EXPIRED'
    WHERE owner_jid=?
      AND status IN ('DRAFT','WAITING_PAYMENT')
      AND COALESCE(expires_at, created_at + ?) < ?
  `).run(now(), ownerKey, PURCHASE_TTL_MS, now());
}

function renewCarryAccount(db: any, ownerKey: string, username: string, addDays: number) {
  const t = now();
  const r = db.prepare(`
    SELECT expires_at, device_limit
    FROM accounts
    WHERE username=?
    LIMIT 1
  `).get(username) as any;

  const curExp = Number(r?.expires_at);
  const deviceLimit = Number(r?.device_limit ?? 1) || 1;

  const base = Number.isFinite(curExp) && curExp > t ? curExp : t;
  const newExp = base + addDays * 86400000;

  db.prepare(`
    INSERT OR REPLACE INTO accounts(
      username, created_by_jid, plan_days, device_limit,
      created_at, expires_at, status, last_renew_at, last_pass_change_at
    ) VALUES(
      ?,
      COALESCE((SELECT created_by_jid FROM accounts WHERE username=?), ?),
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
    username,
    ownerKey,
    addDays,
    deviceLimit,
    username,
    t,
    newExp,
    username,
    t,
    username
  );

  db.prepare(`
    INSERT OR REPLACE INTO user_owners(username, owner_jid, created_at, last_action_at)
    VALUES(?,?, COALESCE((SELECT created_at FROM user_owners WHERE username=?), ?), ?)
  `).run(username, ownerKey, username, t, t);

  return { newExp, deviceLimit };
}

function getCurrentApkFile(): string | null {
  try {
    if (!fs.existsSync(APK_DIR)) return null;

    const files = fs
      .readdirSync(APK_DIR, { withFileTypes: true })
      .filter((x) => x.isFile())
      .map((x) => x.name)
      .filter((name) => name.toLowerCase().endsWith(".apk"))
      .sort((a, b) => a.localeCompare(b, "es"));

    if (!files.length) return null;

    return path.join(APK_DIR, files[0]);
  } catch {
    return null;
  }
}

async function sendCurrentApk(
  conn: any,
  chatId: string,
  quoted: any,
  username: string,
  password: string
) {
  const apkPath = getCurrentApkFile();
  if (!apkPath) return false;
  if (!fs.existsSync(apkPath)) return false;

  const fileName = path.basename(apkPath);

  await conn.sendMessage(
    chatId,
    {
      document: { url: apkPath },
      mimetype: "application/vnd.android.package-archive",
      fileName,
      caption:
        `📲 *APK ACTUAL*\n\n` +
        `Usá esta aplicación para ingresar con tu cuenta.\n\n` +
        `👤 Usuario: \`${username}\`\n` +
        `🔐 Clave: \`${password}\``,
    },
    { quoted }
  );

  return true;
}

function parsePurchaseMeta(raw: any) {
  try {
    return JSON.parse(String(raw || "{}"));
  } catch {
    return {};
  }
}

async function createUserOnTarget(
  ownerKey: string,
  meta: any,
  username: string,
  password: string,
  days: number,
  limit: number
) {
  if (
    String(meta?.target_type || "MAIN").toUpperCase() === "REMOTE" &&
    meta?.node_id
  ) {
    const node = getVpsById(ownerKey, Number(meta.node_id));

    if (!node) {
      throw new Error("VPS_NOT_FOUND");
    }

    const res = await createUserOnRemoteVps({
      node,
      username,
      password,
      days,
      limit,
    });

    return String(res.stdout || "{}");
  }

  const out = await execFileAsync(
    "node",
    [CREATE_SH, username, password, String(days), String(limit)],
    {
      timeout: 25000,
      env: { ...process.env, SQLITE_DB: DB_PATH },
    }
  );

  return String(out.stdout || "{}");
}

async function renewUserOnTarget(
  ownerKey: string,
  meta: any,
  username: string,
  addDays: number
) {
  if (
    String(meta?.target_type || "MAIN").toUpperCase() === "REMOTE" &&
    meta?.node_id
  ) {
    const node = getVpsById(ownerKey, Number(meta.node_id));

    if (!node) {
      throw new Error("VPS_NOT_FOUND");
    }

    const res = await renewUserOnRemoteVps({
      node,
      username,
      days: addDays,
    });

    return String(res.stdout || "{}");
  }

  const out = await execFileAsync(
    "node",
    [RENEW_SH, username, String(addDays)],
    {
      timeout: 25000,
      env: { ...process.env, SQLITE_DB: DB_PATH },
    }
  );

  return String(out.stdout || "{}");
}

export default {
  command: ["continuar"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = pickOwnerKey(ids);

    const db = openDb();
    try {
      expirePendingPurchases(db, ownerKey);
      cleanupClosedPurchases(db, ownerKey);

      const p = db.prepare(`
        SELECT id, kind, status, username, plan_days, device_limit, price_ars,
               created_at, updated_at, expires_at, error, meta_json
        FROM purchases
        WHERE owner_jid=?
        ORDER BY created_at DESC
        LIMIT 1
      `).get(ownerKey) as any;

      if (!p) {
        return reply(
          `╭━━⚠️ *SIN COMPRAS* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━╯\n` +
          `No encontré ninguna compra para este chat.\n` +
          `Probá con */comprar*`
        );
      }

      const st = String(p.status || "");
      const kind = String(p.kind || "BUY").toUpperCase();

      if (st === "EXPIRED") {
        return reply(
          `╭━━⏰ *COMPRA VENCIDA* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `Tu solicitud de pago venció.\n\n` +
          `*ID:* \`${p.id}\`\n` +
          `Hacé una nueva con */comprar*`
        );
      }

      if (st === "WAITING_PAYMENT" || st === "DRAFT") {
        return reply(
          `╭━━🕒 *PAGO PENDIENTE* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
          `Tu pago todavía no figura como *aprobado*.\n\n` +
          `*ID:* \`${p.id}\`\n` +
          `Si pasan 5 minutos, vence y tenés que hacer */comprar* de nuevo.`
        );
      }

      if (st === "DELIVERED") {
        return reply(
          `╭━━✅ *YA ENTREGADO* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
          `Esta compra ya fue entregada.\n` +
          `Si querés otra cuenta, hacé */comprar*`
        );
      }

      if (st !== "APPROVED") {
        return reply(
          `╭━━⚠️ *NO DISPONIBLE* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
          `La compra no está aprobada.\n` +
          `*Estado:* \`${st}\`\n` +
          (p.error ? `*Detalle:* \`${String(p.error).slice(0, 120)}\`\n` : "") +
          `\nProbá otra vez con */comprar*`
        );
      }

      if (kind === "RENEW") {
        const username = String(p.username || "").trim();
        const addDays = Number(p.plan_days || 0);
        const meta = parsePurchaseMeta(p.meta_json);

        if (!username || !Number.isFinite(addDays) || addDays <= 0) {
          return reply(`⚠️ Compra de renovación inválida.\nProbá con */renovar*`);
        }

        try {
          await renewUserOnTarget(ownerKey, meta, username, addDays);

          const { newExp, deviceLimit } = renewCarryAccount(db, ownerKey, username, addDays);

          db.prepare(`
            UPDATE purchases
            SET status='DELIVERED',
                delivered_at=?,
                updated_at=?,
                error=NULL
            WHERE id=?
          `).run(now(), now(), p.id);

          cleanupClosedPurchases(db, ownerKey);

          const dr = daysRemaining(newExp);

          return reply(
            `╭━━✅ *RENOVACIÓN LISTA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `👤 *Usuario:* \`${username}\`\n` +
            `➕ *Sumaste:* *${addDays}* día(s)\n` +
            `📱 *Límite:* *${deviceLimit}*\n` +
            `🗓️ *Te quedan:* *${dr}* día(s)\n\n` +
            `📌 Ver: */info*`
          );
        } catch (e: any) {
          const detail = errDetail(e);
          return reply(
            `╭━━⚠️ *NO PUDE RENOVAR* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `*Detalle:* \`${detail}\`\n\n` +
            `Probá de nuevo con */continuar*`
          );
        }
      }

      setWizardAll(db, ids.keys, "ASK_USER", {
        purchase_id: p.id,
        plan_days: Number(p.plan_days),
        device_limit: Number(p.device_limit),
      });

      return reply(
        `╭━━✅ *PAGO APROBADO* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
        `Perfecto. Ahora vamos a crear tu acceso.\n\n` +
        `👤 Enviá el *usuario* (3–32)\n` +
        `Ej: \`broo_2026\`\n\n` +
        `✖️ Para salir: *cancelar*`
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
    if (!msg) return false;

    const db = openDb();
    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ *Listo.* Operación cancelada.");
        return true;
      }

      if (wz.step === "ASK_USER") {
        if (!isValidUser(msg)) {
          await reply(
            `╭━━❌ *USUARIO INVÁLIDO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `Usá letras/números y \`._-\` (3–32)\n\n` +
            `Probá otro:`
          );
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_PASS", { ...wz.data, username: msg });
        await reply(
          `╭━━🔐 *CLAVE* ━━╮\n` +
          `╰━━━━━━━━━━╯\n` +
          `Enviá tu *contraseña* (4–32):\n\n` +
          `✖️ Para salir: *cancelar*`
        );
        return true;
      }

      if (wz.step === "ASK_PASS") {
        if (!isValidPass(msg)) {
          await reply(
            `╭━━❌ *CLAVE INVÁLIDA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `Usá 4–32 caracteres.\n\n` +
            `Probá otra:`
          );
          return true;
        }

        const purchaseId = String(wz.data?.purchase_id || "");
        const username = String(wz.data?.username || "").trim();
        const password = String(msg).trim();
        const days = Number(wz.data?.plan_days);
        const limit = Number(wz.data?.device_limit);

        const p = db.prepare(`
          SELECT id, status, expires_at, created_at, meta_json
          FROM purchases
          WHERE id=? AND owner_jid=?
          LIMIT 1
        `).get(purchaseId, ownerKey) as any;

        if (!p) {
          clearWizardAll(db, ids.keys);
          await reply(`⚠️ No encuentro la compra.\nProbá con */comprar*`);
          return true;
        }

        const expAt = Number(p.expires_at || 0) || (Number(p.created_at || 0) + PURCHASE_TTL_MS);
        if (expAt > 0 && now() > expAt && String(p.status || "") !== "DELIVERED") {
          db.prepare(`
            UPDATE purchases
            SET status='EXPIRED',
                updated_at=?,
                error='PURCHASE_EXPIRED'
            WHERE id=?
          `).run(now(), purchaseId);

          clearWizardAll(db, ids.keys);
          await reply(`⏰ La compra venció. Hacé */comprar* de nuevo.`);
          return true;
        }

        if (String(p.status || "") !== "APPROVED") {
          clearWizardAll(db, ids.keys);
          await reply(`⚠️ No encuentro una compra *aprobada* para continuar.\nProbá con */comprar*`);
          return true;
        }

        const meta = parsePurchaseMeta(p.meta_json);

        try {
          const stdout = await createUserOnTarget(
            ownerKey,
            meta,
            username,
            password,
            days,
            limit
          );

          let out: any = {};
          try {
            out = JSON.parse(String(stdout || "{}"));
          } catch {}

          const { expiresAt } = insertOwnerAndAccount(db, ownerKey, username, days, limit);
          upsertAccountVpsMap(db, ownerKey, username, meta);

          db.prepare(`
            UPDATE purchases
            SET status='DELIVERED',
                username=?,
                delivered_at=?,
                updated_at=?,
                error=NULL
            WHERE id=?
          `).run(username, now(), now(), purchaseId);

          cleanupClosedPurchases(db, ownerKey);
          clearWizardAll(db, ids.keys);

          const expHuman = out?.expira_el ? String(out.expira_el) : "";
          const dr = daysRemaining(expiresAt);
          const targetName = String(meta?.node_label || "Principal");

          await reply(
            `╭━━✅ *CUENTA ENTREGADA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n` +
            `👤 *Usuario:* \`${username}\`\n` +
            `🔐 *Clave:* \`${password}\`\n` +
            `📱 *Límite:* *${limit}*\n` +
            `📆 *Días:* *${days}*\n` +
            `🖥 *VPS:* *${targetName}*\n` +
            (expHuman ? `⏳ *Expira:* *${expHuman}*\n` : "") +
            `🗓️ *Restan:* *${dr} día(s)*`
          );

          try {
            await sendCurrentApk(conn, chatId, m, username, password);
          } catch {}

          return true;
        } catch (e: any) {
          const detail = errDetail(e);

          if (looksLikeUserExists(detail)) {
            setWizardAll(db, ids.keys, "ASK_USER", {
              purchase_id: purchaseId,
              plan_days: days,
              device_limit: limit,
            });

            await reply(
              `╭━━⚠️ *USUARIO EN USO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━━╯\n` +
              `Ese usuario ya existe.\n\n` +
              `👤 Enviá *otro usuario* (3–32)\n` +
              `Ej: \`${username}_02\``
            );
            return true;
          }

          clearWizardAll(db, ids.keys);
          await reply(
            `╭━━⚠️ *NO PUDE CREAR* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
            `*Detalle:* \`${detail}\`\n\n` +
            `Probá de nuevo ejecutando */continuar*`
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
