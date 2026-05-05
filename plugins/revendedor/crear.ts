import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CREATE_SCRIPT = path.resolve("dist/scripts/crear_usuario.js");
const WZ_NAME = "crear";
const APK_DIR = path.resolve("media", "apk");

type PlanRow = {
  id: number;
  days: number;
  label: string | null;
};

type NodeRow = {
  id: number;
  owner_jid: string;
  label: string;
  role_type: "REVENDEDORES" | "USO_PERSONAL";
  host: string;
  port: number;
  ssh_user: string;
  ssh_key: string;
  active: number;
};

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

function pickOwnerKey(ids: { jid: string | null; lid: string | null; keys: string[] }) {
  return ids.lid || ids.jid || ids.keys[0] || "";
}

function getReseller(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db.prepare(`
      SELECT jid, active, expires_at, credits_bank, credits_used, name
      FROM resellers
      WHERE jid=?
      LIMIT 1
    `).get(k) as any;

    if (r) return r;
  }
  return null;
}

function creditsAvailable(r: any) {
  return Number(r?.credits_bank || 0) - Number(r?.credits_used || 0);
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
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(k, WZ_NAME, step, JSON.stringify(data || {}), now());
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
      senderKey: k,
      step: String(r.step || ""),
      data,
    };
  }
  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(k, WZ_NAME);
  }
}

function isValidUser(raw: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}$/.test(String(raw || "").trim());
}

function isValidPass(raw: string) {
  const s = String(raw || "").trim();
  if (s.length < 4 || s.length > 32) return false;
  if (/\s/.test(s)) return false;
  return true;
}

function getActivePlans(db: any): PlanRow[] {
  return db.prepare(`
    SELECT id, days, label
    FROM plans
    WHERE active=1
    ORDER BY sort ASC, days ASC, id ASC
  `).all() as PlanRow[];
}

function buildPlansText(plans: PlanRow[]) {
  return plans
    .map((p, i) => {
      const title = String(p.label || "").trim();
      return `${i + 1} → ${title ? `${title} • ` : ""}${p.days} días`;
    })
    .join("\n");
}

function parsePlanPick(msg: string, plans: PlanRow[]) {
  if (!/^\d+$/.test(String(msg || "").trim())) return null;
  const n = Number(String(msg || "").trim());
  if (!Number.isInteger(n) || n < 1 || n > plans.length) return null;
  return plans[n - 1];
}

function formatDateDMY(dateStr: string) {
  const s = String(dateStr || "").trim();
  const p = s.split("-");
  if (p.length !== 3) return s || "-";
  return `${p[2]}/${p[1]}/${p[0]}`;
}

function insertOwnerAndAccount(
  db: any,
  ownerKey: string,
  username: string,
  days: number,
  limit: number
) {
  const t = now();
  const expiresAt = t + days * 24 * 60 * 60 * 1000;

  db.prepare(`
    INSERT OR REPLACE INTO user_owners(username, owner_jid, created_at, last_action_at, notes)
    VALUES(
      ?,
      ?,
      COALESCE((SELECT created_at FROM user_owners WHERE username=?), ?),
      ?,
      COALESCE((SELECT notes FROM user_owners WHERE username=?), NULL)
    )
  `).run(username, ownerKey, username, t, t, username);

  db.prepare(`
    INSERT OR REPLACE INTO accounts(
      username,
      created_by_jid,
      plan_days,
      device_limit,
      created_at,
      expires_at,
      status,
      last_renew_at,
      last_pass_change_at
    ) VALUES(
      ?,
      ?,
      ?,
      ?,
      COALESCE((SELECT created_at FROM accounts WHERE username=?), ?),
      ?,
      'ACTIVE',
      COALESCE((SELECT last_renew_at FROM accounts WHERE username=?), NULL),
      COALESCE((SELECT last_pass_change_at FROM accounts WHERE username=?), NULL)
    )
  `).run(
    username,
    ownerKey,
    days,
    limit,
    username,
    t,
    expiresAt,
    username,
    username
  );

  return { expiresAt };
}

function getResellerNode(db: any, resellerJid: string): NodeRow | null {
  return db.prepare(`
    SELECT
      id, owner_jid, label, role_type, host, port, ssh_user, ssh_key, active
    FROM vps_nodes
    WHERE owner_jid=?
      AND role_type='REVENDEDORES'
      AND active=1
    ORDER BY updated_at DESC, id DESC
    LIMIT 1
  `).get(resellerJid) as NodeRow | null;
}

function saveAccountTargetMain(db: any, username: string, ownerKey: string) {
  const t = now();

  db.prepare(`
    INSERT OR REPLACE INTO account_vps_map(
      username, owner_jid, target_type, node_id, node_label, node_role, host,
      created_at, updated_at, notes
    ) VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(
    username,
    ownerKey,
    "MAIN",
    null,
    null,
    null,
    null,
    COALESCE_CREATED_AT(db, username, ownerKey, t).created_at,
    t,
    "created_by_reseller_main"
  );
}

function saveAccountTargetRemote(db: any, username: string, ownerKey: string, node: NodeRow) {
  const t = now();

  db.prepare(`
    INSERT OR REPLACE INTO account_vps_map(
      username, owner_jid, target_type, node_id, node_label, node_role, host,
      created_at, updated_at, notes
    ) VALUES(?,?,?,?,?,?,?,?,?,?)
  `).run(
    username,
    ownerKey,
    "REMOTE",
    node.id,
    node.label,
    node.role_type,
    node.host,
    COALESCE_CREATED_AT(db, username, ownerKey, t).created_at,
    t,
    "created_by_reseller_remote"
  );
}

function COALESCE_CREATED_AT(db: any, username: string, ownerKey: string, fallback: number) {
  const row = db.prepare(`
    SELECT created_at
    FROM account_vps_map
    WHERE username=?
    LIMIT 1
  `).get(username) as any;

  return { created_at: Number(row?.created_at || fallback), owner_jid: ownerKey };
}

function getAnyLocalApk(): string | null {
  try {
    if (!fs.existsSync(APK_DIR)) return null;

    const file = fs.readdirSync(APK_DIR, { withFileTypes: true })
      .filter((x) => x.isFile())
      .map((x) => x.name)
      .find((f) => f.toLowerCase().endsWith(".apk"));

    if (!file) return null;

    return path.join(APK_DIR, file);
  } catch {
    return null;
  }
}

function getApkUrlFromDb(db: any): string | null {
  try {
    const row = db.prepare(`
      SELECT url
      FROM app_link_items
      WHERE group_key='APP'
        AND IFNULL(active,1)=1
        AND TRIM(IFNULL(url,'')) <> ''
      ORDER BY slot ASC, id ASC
      LIMIT 1
    `).get() as any;

    const url = String(row?.url || "").trim();
    return url || null;
  } catch {
    return null;
  }
}

async function sendApkLocal(
  conn: any,
  chatId: string,
  quoted: any,
  apkPath: string,
  username: string,
  password: string
) {
  await conn.sendMessage(
    chatId,
    {
      document: { url: apkPath },
      mimetype: "application/vnd.android.package-archive",
      fileName: path.basename(apkPath),
      caption:
        `📲 *APK OFICIAL*\n\n` +
        `Usá esta app para conectarte.\n\n` +
        `👤 Usuario: \`${username}\`\n` +
        `🔐 Clave: \`${password}\``,
    },
    { quoted }
  );
}

async function sendApkUrl(
  conn: any,
  chatId: string,
  quoted: any,
  apkUrl: string,
  username: string,
  password: string
) {
  await conn.sendMessage(
    chatId,
    {
      document: { url: apkUrl },
      mimetype: "application/vnd.android.package-archive",
      fileName: "app.apk",
      caption:
        `📲 *APK OFICIAL*\n\n` +
        `Usá esta app para conectarte.\n\n` +
        `👤 Usuario: \`${username}\`\n` +
        `🔐 Clave: \`${password}\``,
    },
    { quoted }
  );
}

async function tryDeliverApk(
  conn: any,
  chatId: string,
  quoted: any,
  db: any,
  username: string,
  password: string
) {
  const localApk = getAnyLocalApk();
  if (localApk) {
    try {
      await sendApkLocal(conn, chatId, quoted, localApk, username, password);
      return true;
    } catch {}
  }

  const apkUrl = getApkUrlFromDb(db);
  if (apkUrl) {
    try {
      await sendApkUrl(conn, chatId, quoted, apkUrl, username, password);
      return true;
    } catch {}
  }

  return false;
}

function getCreateTarget(db: any, resellerJid: string) {
  const node = getResellerNode(db, resellerJid);

  if (node) {
    return {
      target_type: "REMOTE" as const,
      node,
    };
  }

  return {
    target_type: "MAIN" as const,
    node: null,
  };
}

export default {
  command: ["crear"],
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
      const reseller = getReseller(db, ids.keys);

      if (!reseller) {
        return reply(
          `╭━━❌ *ACCESO DENEGADO* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
          `Solo *revendedores* pueden usar este comando.`
        );
      }

      const available = creditsAvailable(reseller);

      if (!Number(reseller.active || 0)) {
        return reply(
          `╭━━⛔ *CUENTA BLOQUEADA* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
          `Tu cuenta está bloqueada.\n` +
          `Contactá a tu *proveedor*.`
        );
      }

      if (available <= 0) {
        return reply(
          `╭━━💳 *SIN CRÉDITOS* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
          `No tenés créditos disponibles.\n` +
          `Pedí a tu *proveedor* que cargue más créditos.`
        );
      }

      clearWizardAll(db, ids.keys);
      setWizardAll(db, ids.keys, "ASK_USER", {
        reseller_jid: reseller.jid,
      });

      return reply(
        `╭━━👑 *PANEL REVENDEDOR* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `💳 Te quedan *${available} créditos*\n\n` +
        `👤 Dime el *nombre de usuario*`
      );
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

      const reseller = getReseller(db, ids.keys);
      if (!reseller) {
        clearWizardAll(db, ids.keys);
        return true;
      }

      const msg = String(text || "").trim();
      if (!msg) return true;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Operación cancelada.");
        return true;
      }

      if (wz.step === "ASK_USER") {
        if (!isValidUser(msg)) {
          return reply(
            `╭━━❌ *USUARIO INVÁLIDO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Usá entre *3 y 32* caracteres.\n` +
            `Permitido: letras, números, *_ . -*`
          );
        }

        setWizardAll(db, ids.keys, "ASK_PASS", {
          ...wz.data,
          username: msg
        });

        return reply(
          `╭━━🔐 *CLAVE* ━━╮\n` +
          `╰━━━━━━━━━━━━╯\n\n` +
          `Dime la *clave*`
        );
      }

      if (wz.step === "ASK_PASS") {
        if (!isValidPass(msg)) {
          return reply(
            `╭━━❌ *CLAVE INVÁLIDA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Debe tener entre *4 y 32* caracteres\n` +
            `y no llevar espacios.`
          );
        }

        const plans = getActivePlans(db);

        if (!plans.length) {
          clearWizardAll(db, ids.keys);
          return reply(
            `╭━━⚠️ *SIN PLANES* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━╯\n\n` +
            `No hay planes activos en la base de datos.`
          );
        }

        setWizardAll(db, ids.keys, "ASK_PLAN", {
          ...wz.data,
          password: msg,
          plans,
        });

        return reply(
          `╭━━📦 *PLANES* ━━╮\n` +
          `╰━━━━━━━━━━━━━━╯\n\n` +
          `${buildPlansText(plans)}\n\n` +
          `Elegí el *número* del plan.`
        );
      }

      if (wz.step === "ASK_PLAN") {
        const plans: PlanRow[] = Array.isArray(wz.data?.plans) ? wz.data.plans : [];
        const picked = parsePlanPick(msg, plans);

        if (!picked) {
          return reply(
            `╭━━❌ *PLAN INVÁLIDO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Elegí un número de la lista.`
          );
        }

        const available = creditsAvailable(reseller);

        setWizardAll(db, ids.keys, "ASK_LIMIT", {
          ...wz.data,
          plan_id: picked.id,
          days: picked.days,
          plan_label: String(picked.label || "").trim(),
        });

        return reply(
          `╭━━📱 *LÍMITE* ━━╮\n` +
          `╰━━━━━━━━━━━━━━╯\n\n` +
          `💳 Tenés *${available} créditos*\n` +
          `El descuento es según el *límite elegido*.\n\n` +
          `¿Cuántos dispositivos tendrá?`
        );
      }

      if (wz.step === "ASK_LIMIT") {
        const limit = Number(msg);
        const available = creditsAvailable(reseller);

        if (!Number.isFinite(limit) || limit <= 0) {
          return reply(
            `╭━━❌ *LÍMITE INVÁLIDO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Mandá un número válido mayor a *0*.`
          );
        }

        if (available < limit) {
          clearWizardAll(db, ids.keys);
          return reply(
            `╭━━❌ *CRÉDITOS INSUFICIENTES* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Disponibles: *${available}*\n` +
            `Necesitás: *${limit}*\n\n` +
            `Pedí a tu *proveedor* que cargue más créditos.`
          );
        }

        const username = String(wz.data?.username || "").trim();
        const password = String(wz.data?.password || "").trim();
        const days = Number(wz.data?.days || 0);
        const planLabel = String(wz.data?.plan_label || "").trim();
        const ownerKey = pickOwnerKey(ids);
        const target = getCreateTarget(db, reseller.jid);

        if (target.target_type === "REMOTE") {
          clearWizardAll(db, ids.keys);
          return reply(
            `╭━━⚠️ *VPS REMOTA DETECTADA* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `Encontré la VPS de reventa:\n` +
            `*${target.node?.label || "REVENDEDORES"}* — ${target.node?.host || "-"}\n\n` +
            `La selección ya respeta tu schema,\n` +
            `pero falta conectar tu método SSH/script remoto real para crear ahí.\n\n` +
            `Hoy esta versión crea correctamente en *MAIN*.\n` +
            `Si querés la parte remota exacta, pasame tu flujo SSH o script remoto.`
          );
        }

        try {
          const { stdout } = await execFileAsync(
            "node",
            [CREATE_SCRIPT, username, password, String(days), String(limit)],
            {
              env: {
                ...process.env,
                RESELLER_JID: reseller.jid,
                SQLITE_DB: DB_PATH,
              },
              timeout: 30000,
              maxBuffer: 8 * 1024 * 1024,
            }
          );

          const result = JSON.parse(String(stdout || "{}").trim());

          const freshReseller = getReseller(db, ids.keys) || reseller;
          const newAvailable = creditsAvailable(freshReseller);

          const realUser = String(result.usuario || username);
          const realPass = String(result.contraseña || password);
          const realDays = Number(result.expira_en_dias || days);
          const realLimit = Number(result.limite || limit);

          insertOwnerAndAccount(
            db,
            ownerKey,
            realUser,
            realDays,
            realLimit
          );

          saveAccountTargetMain(db, realUser, ownerKey);

          clearWizardAll(db, ids.keys);

          let finalMsg =
            `╭━━✅ *USUARIO CREADO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `👤 Usuario: *${realUser}*\n` +
            `🔐 Clave: *${realPass}*\n` +
            `📦 Plan: *${planLabel || `${realDays} días`}*\n` +
            `📆 Días: *${realDays}*\n` +
            `📅 Expira: *${formatDateDMY(String(result.expira_el || "-"))}*\n` +
            `📱 Límite: *${realLimit}*\n` +
            `🖥️ Destino: *MAIN*\n\n` +
            `💳 Te quedan *${newAvailable} créditos*`;

          await reply(finalMsg);

          try {
            await tryDeliverApk(conn, chatId, m, db, realUser, realPass);
          } catch {}

          return true;
        } catch (e: any) {
          clearWizardAll(db, ids.keys);

          const detail = String(
            e?.stdout ||
            e?.stderr ||
            e?.message ||
            "No se pudo crear el usuario."
          ).trim();

          return reply(
            `╭━━⚠️ *ERROR* ━━╮\n` +
            `╰━━━━━━━━━━╯\n\n` +
            `${detail.slice(0, 300)}`
          );
        }
      }

      return true;
    } finally {
      db.close();
    }
  },
};
