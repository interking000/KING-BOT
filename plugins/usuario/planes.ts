// /root/KING-BOT/plugins/usuario/planes.ts
import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import { getMainVpsInfo, listOwnerVps } from "../../lib/vpsdb.js";
import { applyPriceAdjust, describePriceAdjust } from "../../lib/vps-pricing.js";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "planes";

const DEVICE_LIMIT = 1;
const WZ_TTL_MS = 5 * 60 * 1000;
const MP_CREATE_URL = "http://127.0.0.1:3000/api/mp/create";

type Step = "DAYS" | "TARGET";

function now() {
  return Date.now();
}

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

  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;

  const primary = jid || lid || cands[0] || "";
  return { primary, lid, jid };
}

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step, data_json, updated_at FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return {
    step: String(r.step || ""),
    data,
    updated_at: Number(r.updated_at || 0),
  };
}

function setWizard(db: any, sender: string, step: Step, data: any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function isExpiredWizard(updatedAt: number) {
  return !updatedAt || now() - updatedAt > WZ_TTL_MS;
}

function fmtARS(n: number) {
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function readPlans(db: any) {
  try {
    return db
      .prepare(`
        SELECT days, price_base_ars, IFNULL(label,'') as label, sort
        FROM plans
        WHERE active=1
        ORDER BY sort ASC, days ASC
      `)
      .all()
      .map((r: any) => ({
        days: Number(r.days),
        price: Number(r.price_base_ars),
        label: String(r.label || "").trim(),
      }))
      .filter(
        (p: any) =>
          Number.isFinite(p.days) &&
          Number.isFinite(p.price) &&
          p.days > 0 &&
          p.price > 0
      );
  } catch {
    return [];
  }
}

function planDaysList(plans: Array<{ days: number }>) {
  return plans.map((p) => p.days).join(" / ");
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

async function mpCreateLink(payload: any) {
  const r = await fetch(MP_CREATE_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  const txt = await r.text();
  let j: any = null;
  try {
    j = JSON.parse(txt);
  } catch {
    throw new Error(`MP_CREATE_BAD_RESPONSE:${r.status}:${txt.slice(0, 120)}`);
  }

  if (!r.ok || !j?.ok) {
    const err = String(j?.error || `HTTP_${r.status}`);
    throw new Error(`MP_CREATE_FAIL:${err}`);
  }

  return j;
}

function getPersonalNodesForSender(sender: string) {
  try {
    return listOwnerVps(sender, true).filter(
      (x: any) => x.active && x.role_type === "USO_PERSONAL"
    );
  } catch {
    return [];
  }
}

function buildPlanesText(
  plans: Array<{ days: number; price: number; label: string }>,
  sender: string
) {
  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForSender(sender);

  const parts: string[] = [];

  parts.push(
    `╭━━👑 *PLANES KING•BOT* ━━╮\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
    `📱 *Dispositivos:* *${DEVICE_LIMIT}*`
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
    parts.push(`🌐 *${node.label}* _(${describePriceAdjust(node.price_adjust_mode, Number(node.price_adjust_percent || 0))})_`);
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
    `📆 Elegí *días* (respondé solo el número)\n` +
    `✅ Disponibles: *${planDaysList(plans)}*\n` +
    `✖️ Salir: *cancelar*`
  );

  return parts.join("\n\n");
}

function buildTargetMenu(
  sender: string,
  plan: { days: number; price: number; label: string }
) {
  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForSender(sender);

  const lines: string[] = [];

  lines.push(`🖥 *0* | *${main.label}* | *$${fmtARS(plan.price)}*`);

  nodes.forEach((node: any, idx: number) => {
    const adjusted = applyPriceAdjust(
      plan.price,
      String(node.price_adjust_mode || "NONE"),
      Number(node.price_adjust_percent || 0)
    );

    lines.push(
      `🌐 *${idx + 1}* | *${node.label}* | *$${fmtARS(adjusted)}*`
    );
  });

  return (
    `╭━━💳 *ELEGIR VPS DE COMPRA* ━━╮\n` +
    `╰━━━━━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
    `📆 Plan: *${plan.days} días*\n\n` +
    lines.join("\n") +
    `\n\n✍️ Respondé con el número de la VPS.\n` +
    `✖️ Salir: *cancelar*`
  );
}

function resolveTargetByPick(
  sender: string,
  pickRaw: string,
  basePlan: { days: number; price: number; label: string }
) {
  const pick = Number(String(pickRaw || "").trim());
  if (!Number.isFinite(pick) || pick < 0) return null;

  const main = getMainVpsInfo();
  const nodes = getPersonalNodesForSender(sender);

  if (pick === 0) {
    return {
      target_type: "MAIN",
      node_id: null,
      node_label: main.label,
      node_role: "USO_PERSONAL",
      host: "LOCAL",
      price_ars: basePlan.price,
    };
  }

  const idx = pick - 1;
  if (idx < 0 || idx >= nodes.length) return null;

  const node = nodes[idx];
  const adjusted = applyPriceAdjust(
    basePlan.price,
    String(node.price_adjust_mode || "NONE"),
    Number(node.price_adjust_percent || 0)
  );

  return {
    target_type: "REMOTE",
    node_id: node.id,
    node_label: node.label,
    node_role: node.role_type,
    host: node.host,
    price_ars: adjusted,
  };
}

export default {
  command: ["planes", "plan"],
  private: true,
  wizard: WZ_NAME,

  async run({ conn, m }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return;

    const ids = getSenderIds(m);
    const sender = ids.primary;
    if (!sender) return;

    const db = openDb();
    try {
      clearWizard(db, sender);

      const plans = readPlans(db);
      if (!plans.length) {
        return reply(
          `╭━━⚠️ *SIN PLANES* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━╯\n` +
          `No hay planes activos en *plans*.\n\n` +
          `📌 Volvé a intentar más tarde.`
        );
      }

      setWizard(db, sender, "DAYS", {});
      return reply(buildPlanesText(plans, sender));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return false;

    const ids = getSenderIds(m);
    const sender = ids.primary;
    if (!sender) return false;

    const msg = String(text || "").trim();
    if (!msg) return true;

    if (isCancel(msg)) {
      const db = openDb();
      try {
        clearWizard(db, sender);
      } finally {
        db.close();
      }
      await reply("✅ *Listo.* Operación cancelada.");
      return true;
    }

    const db = openDb();
    try {
      const wz = getWizard(db, sender);
      if (!wz) return false;

      if (isExpiredWizard(wz.updated_at)) {
        clearWizard(db, sender);
        await reply("⏳ *Se venció el proceso.* Volvé a ejecutar */planes*.");
        return true;
      }

      const plans = readPlans(db);
      if (!plans.length) {
        clearWizard(db, sender);
        await reply("⚠️ No hay planes activos ahora. Probá más tarde.");
        return true;
      }

      const step = String(wz.step || "") as Step;

      if (step === "DAYS") {
        const n = Number(msg);
        if (!Number.isFinite(n)) {
          await reply(`❌ Mandá solo el número de días.\n✅ Disponibles: *${planDaysList(plans)}*`);
          return true;
        }

        const found = plans.find((p) => p.days === n);
        if (!found) {
          await reply(`❌ Ese plan no existe.\n✅ Disponibles: *${planDaysList(plans)}*`);
          return true;
        }

        setWizard(db, sender, "TARGET", {
          selected_days: found.days,
        });

        await reply(buildTargetMenu(sender, found));
        return true;
      }

      if (step === "TARGET") {
        const selectedDays = Number(wz.data?.selected_days || 0);
        const found = plans.find((p) => p.days === selectedDays);

        if (!found) {
          clearWizard(db, sender);
          await reply("⚠️ El plan elegido ya no existe. Ejecutá */planes* de nuevo.");
          return true;
        }

        const target = resolveTargetByPick(sender, msg, found);
        if (!target) {
          await reply("❌ VPS inválida. Elegí el número correcto.");
          return true;
        }

        const purchaseId = genId("PUR");
        const t = now();

        db.prepare(`
          INSERT INTO purchases(
            id, kind, owner_jid, username, plan_days, device_limit, price_ars,
            status, created_at, updated_at, meta_json, error
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          purchaseId,
          "BUY",
          sender,
          null,
          found.days,
          DEVICE_LIMIT,
          target.price_ars,
          "WAITING_PAYMENT",
          t,
          t,
          JSON.stringify({
            source: "planes",
            label: found.label || null,
            target_type: target.target_type,
            node_id: target.node_id,
            node_label: target.node_label,
            node_role: target.node_role,
            host: target.host,
          }),
          null
        );

        try {
          const mp = await mpCreateLink({
            title: `KING•BOT ${found.days} dias (x${DEVICE_LIMIT})`,
            price: target.price_ars,
            ref: purchaseId,
            sender: sender,
            days: found.days,
            limit: DEVICE_LIMIT,
            target_type: target.target_type,
            node_id: target.node_id,
            node_label: target.node_label,
          });

          const prefId = mp?.preference_id ? String(mp.preference_id) : null;
          const initPoint = mp?.init_point ? String(mp.init_point) : "";

          if (prefId) {
            db.prepare(
              `UPDATE purchases SET preference_id=?, updated_at=?, error=NULL WHERE id=?`
            ).run(prefId, now(), purchaseId);
          }

          clearWizard(db, sender);

          if (!initPoint) {
            await reply(
              `╭━━⚠️ *ERROR DE PAGO* ━━╮\n` +
              `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
              `No pude generar el link de pago.\n` +
              `ID: \`${purchaseId}\`\n\n` +
              `Probá otra vez con */planes*`
            );
            return true;
          }

          await reply(
            `╭━━🧾 *PAGO KING•BOT* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
            `📆 *Plan:* *${found.days} días*\n` +
            `🖥 *VPS:* *${target.node_label}*\n` +
            `📱 *Límite:* *${DEVICE_LIMIT}*\n` +
            `💰 *Total:* *$${fmtARS(target.price_ars)} ARS*\n` +
            `🆔 *ID:* \`${purchaseId}\`\n\n` +
            `🔗 *Link de pago:*\n${initPoint}\n\n` +
            `✅ Cuando termines el pago, volvé a WhatsApp y ejecutá:\n` +
            `*/continuar*`
          );

          return true;
        } catch (e: any) {
          const detail = String(e?.message || "MP_CREATE_FAIL").slice(0, 180);

          db.prepare(
            `UPDATE purchases SET status='FAILED', updated_at=?, error=? WHERE id=?`
          ).run(now(), detail, purchaseId);

          clearWizard(db, sender);

          await reply(
            `╭━━⚠️ *ERROR DE PAGO* ━━╮\n` +
            `╰━━━━━━━━━━━━━━━━━━━━╯\n` +
            `No pude generar el link de pago.\n` +
            `ID: \`${purchaseId}\`\n\n` +
            `Probá otra vez con */planes*`
          );
          return true;
        }
      }

      clearWizard(db, sender);
      await reply("⚠️ Se reinició el proceso. Volvé a ejecutar */planes*.");
      return true;
    } finally {
      db.close();
    }
  },
};
