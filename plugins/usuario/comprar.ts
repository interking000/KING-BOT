import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { getMainVpsInfo, listOwnerVps } from "../../lib/vpsdb.js";
import { applyPriceAdjust, describePriceAdjust } from "../../lib/vps-pricing.js";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "comprar";
const API_BASE = process.env.API_BASE_URL || "http://127.0.0.1:3000";
const PURCHASE_TTL_MS = 5 * 60 * 1000;

type WizardRow = { step: string; data_json: string } | undefined;
type Step = "ASK_DAYS" | "ASK_LIMIT" | "ASK_TARGET";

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

  return {
    jid,
    lid,
    keys: Array.from(new Set(keys)),
    primary: jid || lid || cands[0] || "",
  };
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
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function readActivePlans(db: any) {
  try {
    const rows = db
      .prepare(`
        SELECT days, price_base_ars, IFNULL(label,'') as label
        FROM plans
        WHERE active=1
        ORDER BY sort ASC, days ASC
      `)
      .all() as any[];

    return rows
      .map((r) => ({
        days: Number(r.days),
        price: Number(r.price_base_ars),
        label: String(r.label || "").trim(),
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

function setWizardAll(db: any, keys: string[], step: Step, data: any) {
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

async function mpCreateLink(args: {
  title: string;
  price: number;
  ref: string;
  sender: string;
  days: number;
  limit: number;
  target_type?: string;
  node_id?: number | null;
  node_label?: string;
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

function planDaysList(plans: Array<{ days: number }>) {
  return plans.map((p) => p.days).join(" / ");
}

function buildComprarText(
  db: any,
  plans: Array<{ days: number; price: number; label: string }>,
  sender: string
) {
  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForOwner(db, sender);

  const parts: string[] = [];

  parts.push(
    `╭━━👑 *COMPRA DE ACCESO* ━━╮\n` +
      `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
      `📱 *Elegí tus días*`
  );

  parts.push(`🖥 *${main.label}* _(MAIN)_`);
  parts.push(
    plans
      .map((p) => {
        const tag = p.label ? `  _(${p.label})_` : "";
        return `• *${p.days} días* — *$${fmtARS(p.price)}*${tag}`;
      })
      .join("\n")
  );

  for (const node of nodes) {
    parts.push(
      `🌐 *${node.label}* _(${describePriceAdjust(
        node.price_adjust_mode,
        Number(node.price_adjust_percent || 0)
      )})_`
    );

    parts.push(
      plans
        .map((p) => {
          const adjusted = applyPriceAdjust(
            p.price,
            String(node.price_adjust_mode || "NONE"),
            Number(node.price_adjust_percent || 0)
          );
          const tag = p.label ? `  _(${p.label})_` : "";
          return `• *${p.days} días* — *$${fmtARS(adjusted)}*${tag}`;
        })
        .join("\n")
    );
  }

  parts.push(
    `📆 Respondé solo los *días*\n` +
      `✅ Disponibles: *${planDaysList(plans)}*\n` +
      `✖️ Escribí *cancelar* para salir`
  );

  return parts.join("\n\n");
}

function buildTargetMenu(
  db: any,
  fallbackSender: string,
  days: number,
  totalBase: number
) {
  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForOwner(db, fallbackSender);

  const lines: string[] = [];
  lines.push(`0 | ${main.label} | $${fmtARS(totalBase)}`);

  nodes.forEach((node: any, idx: number) => {
    const adjusted = applyPriceAdjust(
      totalBase,
      String(node.price_adjust_mode || "NONE"),
      Number(node.price_adjust_percent || 0)
    );

    lines.push(
      `${idx + 1} | ${node.label} | $${fmtARS(adjusted)} | ${describePriceAdjust(
        node.price_adjust_mode,
        Number(node.price_adjust_percent || 0)
      )}`
    );
  });

  return (
    `╭━━🖥 *ELEGIR VPS* ━━╮\n` +
    `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
    `📆 *Plan:* *${days} días*\n\n` +
    lines.join("\n") +
    `\n\n✍️ Respondé con el número.\n` +
    `✖️ Escribí *cancelar* para salir`
  );
}

function resolveTargetByPick(
  db: any,
  fallbackSender: string,
  pickRaw: string,
  totalBase: number
) {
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
      total: totalBase,
    };
  }

  const idx = pick - 1;
  if (idx < 0 || idx >= nodes.length) return null;

  const node = nodes[idx];
  const adjusted = applyPriceAdjust(
    totalBase,
    String(node.price_adjust_mode || "NONE"),
    Number(node.price_adjust_percent || 0)
  );

  return {
    target_type: "REMOTE",
    node_id: node.id,
    node_label: node.label,
    node_role: node.role_type,
    host: node.host,
    total: adjusted,
  };
}

function expireOldPendingPurchases(db: any, ownerKey: string) {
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

export default {
  command: ["comprar", "buy"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return;

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      const ownerKey = ids.lid || ids.jid || ids.keys[0] || ids.primary;
      expireOldPendingPurchases(db, ownerKey);

      const plans = readActivePlans(db);
      if (!plans.length) {
        clearWizardAll(db, ids.keys);
        return reply(
          `╭━━⚠️ *SIN PLANES* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━╯\n` +
            `No hay planes activos.\n\n` +
            `*Volvé a intentar más tarde.*`
        );
      }

      setWizardAll(db, ids.keys, "ASK_DAYS", { startedAt: now() });
      return reply(buildComprarText(db, plans, ids.primary));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const msg = String(text || "").trim();

    if (!msg) return false;
    if (m.isGroup) return false;

    const db = openDb();
    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply(`✅ *Operación cancelada.*`);
        return true;
      }

      const plans = readActivePlans(db);

      if (wz.step === "ASK_DAYS") {
        const n = Number(msg);
        const plan = plans.find((p) => p.days === n);

        if (!Number.isFinite(n) || !plan) {
          await reply(`❌ Día inválido.\nElegí uno de: \`${plans.map((p) => p.days).join(", ")}\``);
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_LIMIT", {
          ...wz.data,
          days: n,
          basePrice: plan.price,
        });

        await reply(
          `╭━━📱 *DISPOSITIVOS* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━╯\n` +
            `Elegí el límite: *1  2  3  4*\n` +
            `│ Máximo: *4*`
        );
        return true;
      }

      if (wz.step === "ASK_LIMIT") {
        const lim = Number(msg);
        if (!Number.isFinite(lim) || lim < 1 || lim > 4) {
          await reply(`❌ Límite inválido. Elegí: *1 2 3 4*`);
          return true;
        }

        const days = Number(wz.data?.days);
        const basePrice = Number(wz.data?.basePrice);
        const totalBase = basePrice * lim;

        setWizardAll(db, ids.keys, "ASK_TARGET", {
          ...wz.data,
          days,
          basePrice,
          limit: lim,
          totalBase,
        });

        await reply(buildTargetMenu(db, ids.primary, days, totalBase));
        return true;
      }

      if (wz.step === "ASK_TARGET") {
        const days = Number(wz.data?.days);
        const basePrice = Number(wz.data?.basePrice);
        const lim = Number(wz.data?.limit);
        const totalBase = Number(wz.data?.totalBase);

        if (!Number.isFinite(days) || !Number.isFinite(basePrice) || !Number.isFinite(lim)) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ Se perdió el proceso. Volvé a ejecutar */comprar*.");
          return true;
        }

        const ownerKey = ids.lid || ids.jid || ids.keys[0] || ids.primary;
        expireOldPendingPurchases(db, ownerKey);

        const target = resolveTargetByPick(db, ids.primary, msg, totalBase);

        if (!target) {
          await reply("❌ VPS inválida. Elegí el número correcto.");
          return true;
        }

        const purchaseId = genId("PUR");
        const createdAt = now();
        const expiresAt = createdAt + PURCHASE_TTL_MS;

        db.prepare(`
          INSERT INTO purchases(
            id, kind, owner_jid, username, plan_days, device_limit, price_ars,
            status, created_at, updated_at, expires_at, meta_json, error
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          purchaseId,
          "BUY",
          ownerKey,
          null,
          days,
          lim,
          Number.isFinite(target.total) ? target.total : 0,
          "WAITING_PAYMENT",
          createdAt,
          createdAt,
          expiresAt,
          JSON.stringify({
            source: "whatsapp",
            base_price: basePrice,
            total_base: totalBase,
            step: "PAYMENT",
            target_type: target.target_type,
            node_id: target.node_id,
            node_label: target.node_label,
            node_role: target.node_role,
            host: target.host,
          }),
          null
        );

        try {
          const out = await mpCreateLink({
            title: `KING•BOT ${days} días (x${lim})`,
            price: target.total,
            ref: purchaseId,
            sender: ownerKey,
            days,
            limit: lim,
            target_type: target.target_type,
            node_id: target.node_id,
            node_label: target.node_label,
          });

          await reply(
            `╭━━💳 *PAGO GENERADO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
              `*ID:* \`${purchaseId}\`\n` +
              `*Plan:* *${days} días*\n` +
              `*Dispositivos:* *${lim}*\n` +
              `*VPS:* *${target.node_label}*\n` +
              `*Total:* *$${fmtARS(target.total)} ARS*\n` +
              `*Vence en:* *5 minutos*\n\n` +
              `✅ Pagá con este link:\n${out.init_point}\n\n` +
              `📌 Cuando termines el pago, *volvé a WhatsApp* y ejecutá:\n` +
              `*/continuar*`
          );

          clearWizardAll(db, ids.keys);
          return true;
        } catch {
          db.prepare(`
            UPDATE purchases
            SET status='FAILED',
                updated_at=?,
                error='MP_LINK_CREATE_FAILED'
            WHERE id=?
          `).run(now(), purchaseId);

          await reply(
            `╭━━⚠️ *ERROR DE PAGO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
              `No pude generar el link de pago.\n` +
              `*ID:* \`${purchaseId}\`\n\n` +
              `Probá otra vez con */comprar*`
          );
          clearWizardAll(db, ids.keys);
          return true;
        }
      }

      clearWizardAll(db, ids.keys);
      await reply("⚠️ Se reinició el proceso. Volvé a ejecutar */comprar*.");
      return true;
    } finally {
      db.close();
    }
  },
};
