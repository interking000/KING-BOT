import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import { getMainVpsInfo, getVpsById, listOwnerVps } from "../../lib/vpsdb.js";
import { createUserOnRemoteVps } from "../../lib/vpsssh.js";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

const CREATE_SCRIPT = path.resolve("dist/scripts/crear_usuario.js");
const DELETE_SCRIPT = path.resolve("dist/scripts/eliminar.js");

const NODE_CMD = "node";
const WZ_NAME = "demo";

const CLIENT_COOLDOWN_DAYS = 15;
const RESELLER_CHARGE_EVERY = 3;
const DEMO_MINUTES = 30;

const DEMO_DAYS_LINUX = 1;
const DEMO_LIMIT = 1;

type Role = "ADMIN" | "RESELLER" | "CLIENT";

function now() {
  return Date.now();
}

function genId(prefix = "KB") {
  return `${prefix}-${crypto.randomBytes(10).toString("hex")}`;
}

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
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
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

function isValidUser(u: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(String(u || "").trim());
}

function isValidPass(p: string) {
  const s = String(p || "").trim();
  if (s.length < 4 || s.length > 32) return false;
  if (/\s/.test(s)) return false;
  return true;
}

function msgBox(title: string, body: string) {
  return `╭━━${title}━━╮
╰━━━━━━━━━━━━━━━━━━━━╯
${body}`;
}

function looksLikeUserExists(text: string) {
  const t = String(text || "").toLowerCase();
  return (
    t.includes("ya existe") ||
    t.includes("already exists") ||
    t.includes("user exists") ||
    t.includes("exists")
  );
}

function getRole(db: any, ownerKey: string): Role {
  const isAdmin = db
    .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
    .get(ownerKey);

  if (isAdmin) return "ADMIN";

  const reseller = db
    .prepare("SELECT 1 FROM resellers WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
    .get(ownerKey);

  if (reseller) return "RESELLER";

  return "CLIENT";
}

function getLastClientDemoAt(db: any, ownerKey: string) {
  const row = db.prepare(`
    SELECT created_at
    FROM purchases
    WHERE owner_jid=? AND kind='DEMO'
    ORDER BY created_at DESC
    LIMIT 1
  `).get(ownerKey) as any;

  return Number(row?.created_at || 0);
}

function msToDaysLeft(ms: number) {
  const d = Math.ceil(ms / 86400000);
  return d < 0 ? 0 : d;
}

function resellerCanUseDemo(db: any, ownerKey: string) {
  const r = db.prepare(`
    SELECT credits_bank, credits_used, users_sold, active
    FROM resellers
    WHERE jid=?
    LIMIT 1
  `).get(ownerKey) as any;

  if (!r || Number(r.active || 0) !== 1) {
    return {
      ok: false,
      reason: "Revendedor no activo.",
      chargeNow: false,
      nextDemoCount: 0,
      creditsAvailable: 0,
    };
  }

  const creditsBank = Number(r.credits_bank || 0);
  const creditsUsed = Number(r.credits_used || 0);
  const usersSold = Number(r.users_sold || 0);

  const creditsAvailable = creditsBank - creditsUsed;
  const nextDemoCount = usersSold + 1;
  const chargeNow = nextDemoCount % RESELLER_CHARGE_EVERY === 0;

  if (chargeNow && creditsAvailable < 1) {
    return {
      ok: false,
      reason: "No tenés créditos suficientes para seguir creando demos.",
      chargeNow,
      nextDemoCount,
      creditsAvailable,
    };
  }

  return {
    ok: true,
    reason: "",
    chargeNow,
    nextDemoCount,
    creditsAvailable,
  };
}

function applyResellerDemoUsage(db: any, ownerKey: string, username: string, chargeNow: boolean) {
  const t = now();

  db.prepare(`
    UPDATE resellers
    SET users_sold = IFNULL(users_sold,0) + 1,
        credits_used = IFNULL(credits_used,0) + ?,
        last_action_at = ?,
        locked_reason = CASE
          WHEN (IFNULL(credits_bank,0) - (IFNULL(credits_used,0) + ?)) <= 0 THEN 'NO_CREDIT'
          ELSE locked_reason
        END,
        locked_at = CASE
          WHEN (IFNULL(credits_bank,0) - (IFNULL(credits_used,0) + ?)) <= 0 THEN ?
          ELSE locked_at
        END
    WHERE jid=?
  `).run(chargeNow ? 1 : 0, t, chargeNow ? 1 : 0, chargeNow ? 1 : 0, t, ownerKey);

  db.prepare(`
    INSERT INTO reseller_ledger(
      id, reseller_jid, action, delta_credits, delta_days, username,
      plan_days, device_limit, actor_jid, created_at, note, meta_json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    genId("RLG"),
    ownerKey,
    "DEMO_CREATE",
    chargeNow ? -1 : 0,
    0,
    username,
    DEMO_DAYS_LINUX,
    DEMO_LIMIT,
    ownerKey,
    t,
    chargeNow
      ? `Demo cobrada: -1 crédito cada ${RESELLER_CHARGE_EVERY} demos`
      : `Demo sin cobro todavía`,
    JSON.stringify({
      charge_every: RESELLER_CHARGE_EVERY,
      demo_minutes: DEMO_MINUTES,
      charged_now: chargeNow,
    })
  );
}

function getBotOwnerJid(db: any, fallback: string) {
  try {
    const row = db
      .prepare(`
        SELECT jid
        FROM admins
        WHERE IFNULL(active,1)=1
        ORDER BY created_at ASC
        LIMIT 1
      `)
      .get() as any;

    return String(row?.jid || fallback || "").trim();
  } catch {
    return fallback;
  }
}

function getPersonalNodesForOwner(db: any, fallbackSender: string) {
  try {
    const ownerJid = getBotOwnerJid(db, fallbackSender);
    return listOwnerVps(ownerJid, true).filter(
      (x: any) => x.active && x.role_type === "USO_PERSONAL"
    );
  } catch {
    return [];
  }
}

function buildTargetMenu(db: any, fallbackSender: string) {
  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForOwner(db, fallbackSender);

  const lines: string[] = [];
  lines.push(`0 | ${main.label}`);

  nodes.forEach((node: any, idx: number) => {
    lines.push(`${idx + 1} | ${node.label}`);
  });

  return msgBox(
    "🖥 VPS DEMO",
    `Elegí dónde crear la demo:\n\n${lines.join("\n")}\n\nRespondé con el número.`
  );
}

function resolveTargetByPick(db: any, fallbackSender: string, pickRaw: string) {
  const pick = Number(String(pickRaw || "").trim());
  if (!Number.isFinite(pick) || pick < 0) return null;

  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForOwner(db, fallbackSender);

  if (pick === 0) {
    return {
      target_type: "MAIN",
      node_id: null,
      node_label: main.label,
      node_role: "USO_PERSONAL",
      host: "LOCAL",
    };
  }

  const idx = pick - 1;
  if (idx < 0 || idx >= nodes.length) return null;

  const node = nodes[idx];

  return {
    target_type: "REMOTE",
    node_id: node.id,
    node_label: node.label,
    node_role: node.role_type,
    host: node.host,
  };
}

/* ---------------- LINUX USER ---------------- */

async function createLinuxUser(username: string, password: string) {
  try {
    const { stdout } = await execFileAsync(
      NODE_CMD,
      [
        CREATE_SCRIPT,
        username,
        password,
        String(DEMO_DAYS_LINUX),
        String(DEMO_LIMIT),
      ],
      {
        timeout: 25000,
        maxBuffer: 1024 * 1024,
      }
    );

    const out = String(stdout || "").trim();

    if (out.includes(`"status":"success"`)) {
      return { ok: true, raw: out };
    }

    return { ok: false, raw: out };
  } catch (e: any) {
    const stdout = String(e?.stdout || "");
    const stderr = String(e?.stderr || "");
    const msg = String(e?.message || "");
    const combined = [stdout, stderr, msg].filter(Boolean).join("\n");

    return {
      ok: false,
      raw: combined || "Error ejecutando script",
    };
  }
}

async function createUserOnTarget(
  ownerKey: string,
  target: any,
  username: string,
  password: string
) {
  if (String(target?.target_type || "MAIN").toUpperCase() === "REMOTE" && target?.node_id) {
    const node = getVpsById(ownerKey, Number(target.node_id));

    if (!node) {
      throw new Error("VPS_NOT_FOUND");
    }

    const res = await createUserOnRemoteVps({
      node,
      username,
      password,
      days: DEMO_DAYS_LINUX,
      limit: DEMO_LIMIT,
    });

    return {
      ok: true,
      raw: String(res?.stdout || "{}"),
    };
  }

  return createLinuxUser(username, password);
}

async function deleteLinuxUser(username: string) {
  try {
    await execFileAsync(NODE_CMD, [DELETE_SCRIPT, username], { timeout: 15000 });
  } catch {}
}

/* ---------------- AT CHECK ---------------- */

async function ensureAtOrThrow() {
  const check = await execFileAsync(
    "/bin/bash",
    ["-lc", "command -v at >/dev/null 2>&1 && echo OK || echo NO"],
    { timeout: 10000 }
  );

  if (!String(check.stdout).includes("OK")) {
    throw new Error(
      "Falta instalar at. Ejecuta:\napt install -y at && systemctl enable --now atd"
    );
  }
}

/* ---------------- DEMO DELETE ---------------- */

async function scheduleDemoDelete(username: string) {
  await ensureAtOrThrow();

  const tmpScript = `/tmp/kb_demo_delete_${username}_${Date.now()}.sh`;

  const body = `#!/usr/bin/env bash
set -e

node "${DELETE_SCRIPT}" "${username}" >/dev/null 2>&1 || true

sqlite3 "${DB_PATH}" <<SQL
DELETE FROM accounts WHERE username='${username}';
DELETE FROM user_owners WHERE username='${username}';
DELETE FROM account_vps_map WHERE username='${username}';
SQL

rm -f "${tmpScript}" >/dev/null 2>&1 || true
`;

  fs.writeFileSync(tmpScript, body, { mode: 0o700 });

  const cmd = `at now + ${DEMO_MINUTES} minutes <<'ATJOB'
/bin/bash "${tmpScript}"
ATJOB`;

  await execFileAsync("/bin/bash", ["-lc", cmd], { timeout: 10000 });
}

/* ---------------- ACCOUNT LINK ---------------- */

function linkOwnerAndAccount(db: any, ownerKey: string, username: string, target: any) {
  const t = now();
  const expiresAt = t + DEMO_MINUTES * 60 * 1000;

  db.prepare(`
    INSERT OR REPLACE INTO user_owners
    (username, owner_jid, created_at, last_action_at)
    VALUES(?,?,?,?)
  `).run(username, ownerKey, t, t);

  db.prepare(`
    INSERT OR REPLACE INTO accounts
    (username, created_by_jid, plan_days, device_limit, created_at, expires_at, status)
    VALUES(?,?,?,?,?,?,?)
  `).run(
    username,
    ownerKey,
    DEMO_DAYS_LINUX,
    DEMO_LIMIT,
    t,
    expiresAt,
    "ACTIVE"
  );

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
    String(target?.target_type || "MAIN"),
    target?.node_id ?? null,
    String(target?.node_label || "Principal"),
    String(target?.node_role || "USO_PERSONAL"),
    String(target?.host || "LOCAL"),
    t,
    t,
    "DEMO"
  );

  const pid = genId("PUR");

  db.prepare(`
    INSERT INTO purchases
    (id, kind, owner_jid, username, plan_days, device_limit, price_ars, status, created_at, updated_at, meta_json, error)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    pid,
    "DEMO",
    ownerKey,
    username,
    DEMO_DAYS_LINUX,
    DEMO_LIMIT,
    0,
    "DELIVERED",
    t,
    t,
    JSON.stringify({
      demo_minutes: DEMO_MINUTES,
      target_type: target?.target_type || "MAIN",
      node_id: target?.node_id ?? null,
      node_label: target?.node_label || "Principal",
      node_role: target?.node_role || "USO_PERSONAL",
      host: target?.host || "LOCAL",
    }),
    null
  );

  return { expiresAt };
}

export default {
  command: ["demo"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = ids.ownerKey;

    if (!ownerKey) return;

    const db = openDb();

    try {
      const role = getRole(db, ownerKey);

      if (role === "CLIENT") {
        const lastDemoAt = getLastClientDemoAt(db, ownerKey);
        if (lastDemoAt > 0) {
          const cooldownMs = CLIENT_COOLDOWN_DAYS * 86400000;
          const left = lastDemoAt + cooldownMs - now();

          if (left > 0) {
            const daysLeft = msToDaysLeft(left);
            await reply(
              msgBox(
                "⚠️ DEMO NO DISPONIBLE",
                `Ya usaste una demo.\n\n` +
                  `Volvé a intentar en *${daysLeft} día(s)*.`
              )
            );
            return;
          }
        }
      }

      if (role === "RESELLER") {
        const chk = resellerCanUseDemo(db, ownerKey);
        if (!chk.ok) {
          await reply(
            msgBox(
              "⚠️ DEMO BLOQUEADA",
              `${chk.reason}\n\n` +
                `📦 Créditos disponibles: *${chk.creditsAvailable}*`
            )
          );
          return;
        }
      }

      clearWizard(db, ownerKey);
      setWizard(db, ownerKey, "ASK_USER", { role });

      await reply(
        msgBox(
          "👑 DEMO GRATIS",
          `⏳ Duración: *${DEMO_MINUTES} minutos*\n` +
            `📱 Límite: *${DEMO_LIMIT}*\n\n` +
            `Enviá el *usuario* para crear la demo.`
        )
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
    const ownerKey = ids.ownerKey;
    if (!ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      const wz = getWizard(db, ownerKey);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, ownerKey);
        await reply("✅ Demo cancelada.");
        return true;
      }

      const role = String(wz.data?.role || "CLIENT") as Role;

      if (wz.step === "ASK_USER") {
        if (!isValidUser(msg)) {
          await reply(
            msgBox(
              "❌ USUARIO INVÁLIDO",
              `Usá letras, números y \`._-\`\n` +
                `Mínimo *3* y máximo *32* caracteres.`
            )
          );
          return true;
        }

        setWizard(db, ownerKey, "ASK_PASS", {
          role,
          username: msg,
        });

        await reply(
          msgBox(
            "🔐 CLAVE DEMO",
            `Usuario elegido: *${msg}*\n\n` +
              `Ahora enviá la *clave* para tu demo.\n` +
              `Debe tener entre *4 y 32* caracteres y *sin espacios*.`
          )
        );
        return true;
      }

      if (wz.step === "ASK_PASS") {
        if (!isValidPass(msg)) {
          await reply(
            msgBox(
              "❌ CLAVE INVÁLIDA",
              `Usá entre *4 y 32* caracteres.\n` +
                `No debe llevar espacios.`
            )
          );
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        const password = msg;

        if (!username) {
          clearWizard(db, ownerKey);
          await reply("⚠️ Faltó el usuario. Ejecutá */demo* de nuevo.");
          return true;
        }

        setWizard(db, ownerKey, "ASK_TARGET", {
          role,
          username,
          password,
        });

        await reply(buildTargetMenu(db, ownerKey));
        return true;
      }

      if (wz.step === "ASK_TARGET") {
        const username = String(wz.data?.username || "").trim();
        const password = String(wz.data?.password || "").trim();

        if (!username || !password) {
          clearWizard(db, ownerKey);
          await reply("⚠️ Se perdió el proceso. Ejecutá */demo* de nuevo.");
          return true;
        }

        if (role === "CLIENT") {
          const lastDemoAt = getLastClientDemoAt(db, ownerKey);
          if (lastDemoAt > 0) {
            const cooldownMs = CLIENT_COOLDOWN_DAYS * 86400000;
            const left = lastDemoAt + cooldownMs - now();

            if (left > 0) {
              clearWizard(db, ownerKey);
              await reply(
                msgBox(
                  "⚠️ DEMO NO DISPONIBLE",
                  `Ya usaste una demo.\n\n` +
                    `Volvé a intentar más adelante.`
                )
              );
              return true;
            }
          }
        }

        let resellerChargeNow = false;

        if (role === "RESELLER") {
          const chk = resellerCanUseDemo(db, ownerKey);
          if (!chk.ok) {
            clearWizard(db, ownerKey);
            await reply(
              msgBox(
                "⚠️ DEMO BLOQUEADA",
                `${chk.reason}\n\n` +
                  `📦 Créditos disponibles: *${chk.creditsAvailable}*`
              )
            );
            return true;
          }
          resellerChargeNow = chk.chargeNow;
        }

        const target = resolveTargetByPick(db, ownerKey, msg);
        if (!target) {
          await reply("❌ VPS inválida. Elegí el número correcto.");
          return true;
        }

        const res = await createUserOnTarget(ownerKey, target, username, password);

        if (!res.ok) {
          if (looksLikeUserExists(res.raw)) {
            setWizard(db, ownerKey, "ASK_USER", { role });
            await reply("❌ Ese usuario ya existe. Enviá otro usuario.");
            return true;
          }

          await reply(`❌ Error:\n${res.raw}`);
          return true;
        }

        await scheduleDemoDelete(username);

        const { expiresAt } = linkOwnerAndAccount(db, ownerKey, username, target);

        if (role === "RESELLER") {
          applyResellerDemoUsage(db, ownerKey, username, resellerChargeNow);
        }

        clearWizard(db, ownerKey);

        const expTxt = new Date(expiresAt).toLocaleString("es-AR");

        let extra = "";
        if (role === "RESELLER") {
          extra = resellerChargeNow
            ? `\n💳 Se descontó *1 crédito* por esta demo.`
            : `\n💳 Esta demo no descontó crédito todavía.`;
        } else if (role === "CLIENT") {
          extra = `\n📌 Próxima demo en *${CLIENT_COOLDOWN_DAYS} días*.`;
        } else if (role === "ADMIN") {
          extra = `\n🛠 *Admin:* sin límite de demos.`;
        }

        await reply(
          msgBox(
            "✅ DEMO ACTIVADO",
            `👤 Usuario: *${username}*\n` +
              `🔑 Clave: *${password}*\n` +
              `🖥 VPS: *${String(target.node_label || "Principal")}*\n\n` +
              `⏳ Duración: *${DEMO_MINUTES} minutos*\n` +
              `🕒 Vence: *${expTxt}*` +
              extra
          )
        );

        return true;
      }

      clearWizard(db, ownerKey);
      return false;
    } finally {
      db.close();
    }
  },
};
