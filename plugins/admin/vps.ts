import Database from "better-sqlite3";
import path from "node:path";
import {
  canAddVps,
  getMainVpsInfo,
  getVpsById,
  getVpsByLabel,
  listOwnerVps,
  setVpsActive,
  updateVpsCheckResult,
  insertVps,
  renameVps,
  setVpsRole,
  setVpsPriceAdjust,
} from "../../lib/vpsdb.js";
import { testRemoteVps } from "../../lib/vpsssh.js";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "vps";
const MAX_BLOCK = 3200;

type RoleType = "REVENDEDORES" | "USO_PERSONAL";
type AdjustMode = "NONE" | "UP" | "DOWN";

type WizardData = {
  owner_jid?: string;
  action?: string;
  target_id?: number;
  label?: string;
  host?: string;
  port?: number;
  ssh_key?: string;
  role_type?: RoleType;
  price_adjust_mode?: AdjustMode;
  price_adjust_percent?: number;
  notes?: string;
};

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

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const ownerKey = lid || jid || cands[0] || "";

  return { ownerKey, jid, lid, cands };
}

function isAdmin(
  db: any,
  ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }
) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }
  return false;
}

function setWizard(db: any, sender: string, step: string, data: WizardData) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), Date.now());
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: WizardData = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return { step: String(r.step || ""), data };
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no", "0"].includes(s);
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function splitLinesIntoBlocks(lines: string[], maxLen = MAX_BLOCK): string[] {
  const blocks: string[] = [];
  let cur = "";

  for (const line of lines) {
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > maxLen) {
      if (cur) blocks.push(cur);
      cur = line;
    } else {
      cur = next;
    }
  }

  if (cur) blocks.push(cur);
  return blocks;
}

async function sendBlocks(reply: (t: string) => Promise<any>, lines: string[]) {
  const blocks = splitLinesIntoBlocks(lines);
  for (const block of blocks) {
    await reply("```" + block + "```");
  }
}

function sanitizeLabel(v: string) {
  return String(v || "").trim().replace(/\s+/g, " ");
}

function sanitizeHost(v: string) {
  return String(v || "").trim();
}

function parsePort(v: string) {
  const n = Number(String(v || "").trim());
  if (!Number.isFinite(n)) return null;
  if (n < 1 || n > 65535) return null;
  return Math.trunc(n);
}

function parseRole(v: string): RoleType | null {
  const t = String(v || "").trim().toUpperCase();
  if (["1", "REVENDEDORES", "REVENDEDOR", "REV"].includes(t)) return "REVENDEDORES";
  if (["2", "USO_PERSONAL", "PERSONAL", "USO"].includes(t)) return "USO_PERSONAL";
  return null;
}

function parseAdjustDirection(v: string): AdjustMode | null {
  const t = String(v || "").trim().toUpperCase();
  if (["0", "NONE", "SIN", "SIN_CAMBIO"].includes(t)) return "NONE";
  if (["1", "UP", "SUBIR", "SUMAR", "+"].includes(t)) return "UP";
  if (["2", "DOWN", "BAJAR", "RESTAR", "-"].includes(t)) return "DOWN";
  return null;
}

function parsePercent(v: string) {
  const n = Number(String(v || "").trim().replace("%", ""));
  if (!Number.isFinite(n)) return null;
  if (n < 0 || n > 90) return null;
  return n;
}

function parsePickByIndexOrLabel(msg: string, items: Array<{ id: number; label: string }>) {
  const s = String(msg || "").trim();
  if (!s) return null;

  if (/^\d+$/.test(s)) {
    const idx = Number(s);
    if (!Number.isInteger(idx) || idx < 1 || idx > items.length) return null;
    return items[idx - 1];
  }

  return (
    items.find((x) => x.label.toLowerCase() === s.toLowerCase()) ||
    items.find((x) => x.label.toLowerCase().includes(s.toLowerCase())) ||
    null
  );
}

function roleLabel(role: string) {
  return role === "REVENDEDORES" ? "REVENDEDORES" : "USO_PERSONAL";
}

function activeLabel(active: number) {
  return active ? "ON" : "OFF";
}

function testLabel(status: string) {
  return status || "NEVER";
}

function maskKey(v: string) {
  const s = String(v || "");
  if (!s) return "-";
  if (s.length <= 4) return "****";
  return `${s.slice(0, 2)}****${s.slice(-2)}`;
}

function adjustText(mode: AdjustMode, percent: number) {
  if (mode === "NONE" || percent === 0) return "SIN CAMBIO";
  if (mode === "UP") return `SUBE ${percent}%`;
  return `BAJA ${percent}%`;
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function buildMainMenu(ownerJid: string) {
  const usage = canAddVps(ownerJid);
  const main = getMainVpsInfo();

  return (
    `*VPS*\n\n` +
    `🖥 Principal: *${main.label}*\n` +
    `📦 Remotas usadas: *${usage.used}/${usage.max}*\n` +
    `🆓 Disponibles: *${usage.remaining}*\n\n` +
    `1. Añadir VPS\n` +
    `2. Editar VPS\n` +
    `3. Lista de VPS\n` +
    `4. Probar test VPS\n` +
    `5. Activar/Desactivar\n\n` +
    `✍️ Respondé con el número.\n` +
    `❌ Salir: *cancelar*`
  );
}

function compactVpsListLines(rows: any[]) {
  if (!rows.length) return ["(sin VPS remotas registradas)"];

  return rows.map((x, i) => {
    return `${pad2(i + 1)} | ${x.label} | ${activeLabel(x.active)} | ${roleLabel(x.role_type)}`;
  });
}

function fullVpsListText(ownerJid: string) {
  const main = getMainVpsInfo();
  const rows = listOwnerVps(ownerJid);

  const parts: string[] = [];

  parts.push(
    `📋 *LISTA DE VPS*\n\n` +
      `╭━━ 🖥 MAIN ━━╮\n` +
      `• Nombre: *${main.label}*\n` +
      `• Estado: *ON*\n` +
      `• Rol: *USO_PERSONAL*\n` +
      `╰━━━━━━━━━━━━━━╯`
  );

  if (!rows.length) {
    parts.push(
      `╭━━ 🌐 REMOTAS ━━╮\n` +
        `• *(sin VPS remotas registradas)*\n` +
        `╰━━━━━━━━━━━━━━━━╯`
    );
    return parts.join("\n\n");
  }

  for (const v of rows) {
    parts.push(
      `╭━━ 🌐 ${v.label} ━━╮\n` +
        `• Estado: *${activeLabel(v.active)}*\n` +
        `• Rol: *${roleLabel(v.role_type)}*\n` +
        `• Host: *${v.host}:${v.port}*\n` +
        `• Precio: *${adjustText(v.price_adjust_mode, Number(v.price_adjust_percent || 0))}*\n` +
        `• Test: *${testLabel(v.last_check_status)}*\n` +
        `╰━━━━━━━━━━━━━━━━━━╯`
    );
  }

  return parts.join("\n\n");
}

export default {
  command: ["vps"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return;

    const db = openDb();
    try {
      if (!isAdmin(db, ids)) {
        await reply("⛔ Comando solo para *admin*.");
        return;
      }

      clearWizard(db, ids.ownerKey);
      setWizard(db, ids.ownerKey, "MENU", { owner_jid: ids.ownerKey });
      await reply(buildMainMenu(ids.ownerKey));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();
    try {
      if (!isAdmin(db, ids)) return false;

      const wz = getWizard(db, ids.ownerKey);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, ids.ownerKey);
        await reply("✅ Menú VPS cancelado.");
        return true;
      }

      const owner = ids.ownerKey;
      const data = wz.data || {};

      if (wz.step === "MENU") {
        switch (msg) {
          case "1": {
            const usage = canAddVps(owner);
            if (!usage.allowed) {
              await reply(`⛔ Llegaste al máximo de *${usage.max} VPS* remotas.`);
              return true;
            }

            setWizard(db, owner, "ADD_HOST", { owner_jid: owner, action: "ADD" });
            await reply(
              box(
                "➕ AÑADIR VPS",
                `Voy a pedirte:\n` +
                  `• IP/Host\n` +
                  `• Puerto SSH\n` +
                  `• Contraseña\n` +
                  `• Nombre\n` +
                  `• Rol\n` +
                  `• Porcentaje\n\n` +
                  `✍️ Enviá la *IP o HOST* de la VPS.`
              )
            );
            return true;
          }

          case "2": {
            const rows = listOwnerVps(owner);
            if (!rows.length) {
              await reply("No hay VPS remotas registradas.");
              return true;
            }

            setWizard(db, owner, "EDIT_PICK", { owner_jid: owner });
            await reply(box("✏️ EDITAR VPS", `Elegí la VPS por número o nombre.`));
            await sendBlocks(reply, compactVpsListLines(rows));
            return true;
          }

          case "3": {
            setWizard(db, owner, "MENU", { owner_jid: owner });
            await reply(fullVpsListText(owner));
            return true;
          }

          case "4": {
            const rows = listOwnerVps(owner);
            if (!rows.length) {
              await reply("No hay VPS remotas registradas.");
              return true;
            }

            setWizard(db, owner, "TEST_PICK", { owner_jid: owner });
            await reply(box("🧪 PROBAR TEST VPS", `Elegí la VPS por número o nombre.`));
            await sendBlocks(reply, compactVpsListLines(rows));
            return true;
          }

          case "5": {
            const rows = listOwnerVps(owner);
            if (!rows.length) {
              await reply("No hay VPS remotas registradas.");
              return true;
            }

            setWizard(db, owner, "TOGGLE_PICK", { owner_jid: owner });
            await reply(box("🔁 ACTIVAR/DESACTIVAR", `Elegí la VPS por número o nombre.`));
            await sendBlocks(reply, compactVpsListLines(rows));
            return true;
          }

          default:
            await reply("⚠️ Opción inválida. Elegí del *1 al 5* o *cancelar*.");
            return true;
        }
      }

      if (wz.step === "ADD_HOST") {
        const host = sanitizeHost(msg);
        if (!host || host.length < 3) {
          await reply("❌ Host inválido.");
          return true;
        }

        data.host = host;
        setWizard(db, owner, "ADD_PORT", data);
        await reply("🔌 Enviá el *puerto SSH*.\nEjemplo: *22*");
        return true;
      }

      if (wz.step === "ADD_PORT") {
        const port = parsePort(msg);
        if (!port) {
          await reply("❌ Puerto inválido. Debe ser entre *1 y 65535*.");
          return true;
        }

        data.port = port;
        setWizard(db, owner, "ADD_KEY", data);
        await reply("🔑 Enviá la *contraseña* de la VPS.");
        return true;
      }

      if (wz.step === "ADD_KEY") {
        const sshKey = String(msg || "").trim();
        if (!sshKey) {
          await reply("❌ Contraseña inválida.");
          return true;
        }

        data.ssh_key = sshKey;
        setWizard(db, owner, "ADD_LABEL", data);
        await reply("🏷 Enviá el *nombre* de la VPS.\nEjemplo: *Premium*");
        return true;
      }

      if (wz.step === "ADD_LABEL") {
        const label = sanitizeLabel(msg);
        if (!label || label.length < 2 || label.length > 40) {
          await reply("❌ Nombre inválido.");
          return true;
        }

        if (getVpsByLabel(owner, label)) {
          await reply("❌ Ya existe una VPS con ese nombre.");
          return true;
        }

        data.label = label;
        setWizard(db, owner, "ADD_ROLE", data);
        await reply(
          `🎭 Rol de la VPS:\n\n` +
            `1. REVENDEDORES\n` +
            `2. USO_PERSONAL`
        );
        return true;
      }

      if (wz.step === "ADD_ROLE") {
        const role = parseRole(msg);
        if (!role) {
          await reply("❌ Rol inválido. Usá *1* o *2*.");
          return true;
        }

        data.role_type = role;
        if (role === "REVENDEDORES") {
          data.price_adjust_mode = "NONE";
          data.price_adjust_percent = 0;
          setWizard(db, owner, "ADD_CONFIRM", data);
          await reply(
            box(
              "🧾 CONFIRMAR VPS",
              `🌐 Host: *${data.host}*\n` +
                `🔌 Puerto: *${data.port}*\n` +
                `🏷 Nombre: *${data.label}*\n` +
                `🎭 Rol: *${roleLabel(role)}*\n` +
                `💲 Precio: *SIN CAMBIO*\n` +
                `🔑 Contraseña: *${maskKey(data.ssh_key || "")}*\n\n` +
                `Respondé *SI* para guardar.`
            )
          );
          return true;
        }

        setWizard(db, owner, "ADD_ADJUST_MODE", data);
        await reply(
          `💲 Ajuste de precios:\n\n` +
            `0. Sin cambio\n` +
            `1. Subir porcentaje\n` +
            `2. Bajar porcentaje`
        );
        return true;
      }

      if (wz.step === "ADD_ADJUST_MODE") {
        const mode = parseAdjustDirection(msg);
        if (!mode) {
          await reply("❌ Opción inválida. Usá *0, 1 o 2*.");
          return true;
        }

        data.price_adjust_mode = mode;

        if (mode === "NONE") {
          data.price_adjust_percent = 0;
          setWizard(db, owner, "ADD_CONFIRM", data);
          await reply(
            box(
              "🧾 CONFIRMAR VPS",
              `🌐 Host: *${data.host}*\n` +
                `🔌 Puerto: *${data.port}*\n` +
                `🏷 Nombre: *${data.label}*\n` +
                `🎭 Rol: *${roleLabel(data.role_type || "USO_PERSONAL")}*\n` +
                `💲 Precio: *SIN CAMBIO*\n` +
                `🔑 Contraseña: *${maskKey(data.ssh_key || "")}*\n\n` +
                `Respondé *SI* para guardar.`
            )
          );
          return true;
        }

        setWizard(db, owner, "ADD_PERCENT", data);
        await reply("📈 Enviá el *porcentaje*.\nEjemplo: *30*");
        return true;
      }

      if (wz.step === "ADD_PERCENT") {
        const percent = parsePercent(msg);
        if (percent === null) {
          await reply("❌ Porcentaje inválido. Debe ser entre *0 y 90*.");
          return true;
        }

        data.price_adjust_percent = percent;
        setWizard(db, owner, "ADD_CONFIRM", data);

        await reply(
          box(
            "🧾 CONFIRMAR VPS",
            `🌐 Host: *${data.host}*\n` +
              `🔌 Puerto: *${data.port}*\n` +
              `🏷 Nombre: *${data.label}*\n` +
              `🎭 Rol: *${roleLabel(data.role_type || "USO_PERSONAL")}*\n` +
              `💲 Precio: *${adjustText(data.price_adjust_mode || "NONE", percent)}*\n` +
              `🔑 Contraseña: *${maskKey(data.ssh_key || "")}*\n\n` +
              `Respondé *SI* para guardar.`
          )
        );
        return true;
      }

      if (wz.step === "ADD_CONFIRM") {
        const yes = ["si", "sí", "s", "ok", "confirmar"].includes(msg.toLowerCase());
        if (!yes) {
          await reply("⚠️ Confirmación inválida. Respondé *SI* o *cancelar*.");
          return true;
        }

        try {
          insertVps({
            owner_jid: owner,
            label: String(data.label || ""),
            role_type: (data.role_type || "USO_PERSONAL") as RoleType,
            host: String(data.host || ""),
            port: Number(data.port || 22),
            ssh_user: "root",
            ssh_key: String(data.ssh_key || ""),
            active: true,
            price_adjust_mode: (data.price_adjust_mode || "NONE") as AdjustMode,
            price_adjust_percent: Number(data.price_adjust_percent || 0),
            notes: data.notes || null,
          });
        } catch (e: any) {
          await reply(`❌ No pude guardar la VPS.\nDetalle: \`${String(e?.message || e).slice(0, 180)}\``);
          return true;
        }

        const node = getVpsByLabel(owner, String(data.label || ""));
        if (!node) {
          clearWizard(db, owner);
          await reply("❌ La VPS no quedó guardada correctamente.");
          return true;
        }

        await reply(
          box(
            "🧪 PROBANDO VPS",
            `Voy a probar conexión real a:\n` +
              `• *${node.label}*\n` +
              `• *${node.host}:${node.port}*\n` +
              `• *root*`
          )
        );

        const test = await testRemoteVps(node);
        updateVpsCheckResult({
          owner_jid: owner,
          id: node.id,
          status: test.status,
          error: test.ok ? null : test.message,
        });

        setWizard(db, owner, "MENU", { owner_jid: owner });

        if (test.ok) {
          await reply(
            `✅ VPS registrada y funcionando.\n\n` +
              `🏷 *${node.label}*\n` +
              `🎭 *${roleLabel(node.role_type)}*\n` +
              `💲 *${adjustText(node.price_adjust_mode, Number(node.price_adjust_percent || 0))}*\n` +
              `🌐 *${node.host}:${node.port}*\n` +
              `🧪 Test: *OK*`
          );
        } else {
          await reply(
            `⚠️ VPS guardada, pero la conexión falló.\n\n` +
              `🏷 *${node.label}*\n` +
              `🧪 Test: *FAIL*\n` +
              `💬 ${test.message}`
          );
        }

        await reply(buildMainMenu(owner));
        return true;
      }

      if (wz.step === "EDIT_PICK") {
        const rows = listOwnerVps(owner);
        const picked = parsePickByIndexOrLabel(msg, rows.map((x) => ({ id: x.id, label: x.label })));
        if (!picked) {
          await reply("❌ VPS inválida. Elegí por número o nombre.");
          return true;
        }

        const node = getVpsById(owner, picked.id);
        if (!node) {
          await reply("❌ No encontré esa VPS.");
          return true;
        }

        data.target_id = node.id;
        data.label = node.label;
        setWizard(db, owner, "EDIT_MENU", data);

        await reply(
          box(
            "✏️ EDITAR VPS",
            `VPS: *${node.label}*\n\n` +
              `1. Editar porcentaje\n` +
              `2. Editar nombre\n` +
              `3. Editar rol`
          )
        );
        return true;
      }

      if (wz.step === "EDIT_MENU") {
        const targetId = Number(data.target_id || 0);
        const node = getVpsById(owner, targetId);
        if (!node) {
          clearWizard(db, owner);
          await reply("❌ No encontré la VPS a editar.");
          return true;
        }

        if (msg === "1") {
          if (node.role_type === "REVENDEDORES") {
            await reply("⚠️ La VPS de REVENDEDORES no usa porcentaje.");
            return true;
          }
          setWizard(db, owner, "EDIT_PERCENT_MODE", data);
          await reply(
            `💲 Ajuste actual: *${adjustText(node.price_adjust_mode, Number(node.price_adjust_percent || 0))}*\n\n` +
              `0. Sin cambio\n` +
              `1. Subir porcentaje\n` +
              `2. Bajar porcentaje`
          );
          return true;
        }

        if (msg === "2") {
          setWizard(db, owner, "EDIT_NAME", data);
          await reply(`🏷 Nombre actual: *${node.label}*\n\nEnviá el nuevo nombre.`);
          return true;
        }

        if (msg === "3") {
          setWizard(db, owner, "EDIT_ROLE", data);
          await reply(
            `🎭 Rol actual: *${roleLabel(node.role_type)}*\n\n` +
              `1. REVENDEDORES\n` +
              `2. USO_PERSONAL`
          );
          return true;
        }

        await reply("⚠️ Opción inválida. Usá *1, 2 o 3*.");
        return true;
      }

      if (wz.step === "EDIT_PERCENT_MODE") {
        const mode = parseAdjustDirection(msg);
        if (!mode) {
          await reply("❌ Opción inválida. Usá *0, 1 o 2*.");
          return true;
        }

        data.price_adjust_mode = mode;

        if (mode === "NONE") {
          const targetId = Number(data.target_id || 0);
          setVpsPriceAdjust(owner, targetId, "NONE", 0);
          setWizard(db, owner, "MENU", { owner_jid: owner });
          await reply(`✅ Porcentaje actualizado a *SIN CAMBIO*.\n\n${buildMainMenu(owner)}`);
          return true;
        }

        setWizard(db, owner, "EDIT_PERCENT_VALUE", data);
        await reply("📈 Enviá el *porcentaje*.\nEjemplo: *30*");
        return true;
      }

      if (wz.step === "EDIT_PERCENT_VALUE") {
        const percent = parsePercent(msg);
        if (percent === null) {
          await reply("❌ Porcentaje inválido. Debe ser entre *0 y 90*.");
          return true;
        }

        const targetId = Number(data.target_id || 0);
        const mode = (data.price_adjust_mode || "NONE") as AdjustMode;

        setVpsPriceAdjust(owner, targetId, mode, percent);
        setWizard(db, owner, "MENU", { owner_jid: owner });
        await reply(`✅ Ajuste actualizado a *${adjustText(mode, percent)}*.\n\n${buildMainMenu(owner)}`);
        return true;
      }

      if (wz.step === "EDIT_NAME") {
        const targetId = Number(data.target_id || 0);
        const label = sanitizeLabel(msg);

        if (!label || label.length < 2 || label.length > 40) {
          await reply("❌ Nombre inválido.");
          return true;
        }

        renameVps(owner, targetId, label);
        setWizard(db, owner, "MENU", { owner_jid: owner });
        await reply(`✅ Nombre actualizado a *${label}*.\n\n${buildMainMenu(owner)}`);
        return true;
      }

      if (wz.step === "EDIT_ROLE") {
        const targetId = Number(data.target_id || 0);
        const role = parseRole(msg);

        if (!role) {
          await reply("❌ Rol inválido. Usá *1* o *2*.");
          return true;
        }

        setVpsRole(owner, targetId, role);

        if (role === "REVENDEDORES") {
          try {
            setVpsPriceAdjust(owner, targetId, "NONE", 0);
          } catch {}
        }

        setWizard(db, owner, "MENU", { owner_jid: owner });
        await reply(`✅ Rol actualizado a *${roleLabel(role)}*.\n\n${buildMainMenu(owner)}`);
        return true;
      }

      if (wz.step === "TEST_PICK") {
        const rows = listOwnerVps(owner);
        const picked = parsePickByIndexOrLabel(msg, rows.map((x) => ({ id: x.id, label: x.label })));
        if (!picked) {
          await reply("❌ VPS inválida. Elegí por número o nombre.");
          return true;
        }

        const node = getVpsById(owner, picked.id);
        if (!node) {
          await reply("❌ No encontré esa VPS.");
          return true;
        }

        await reply(`🧪 Probando conexión a *${node.label}*...`);
        const test = await testRemoteVps(node);

        updateVpsCheckResult({
          owner_jid: owner,
          id: node.id,
          status: test.status,
          error: test.ok ? null : test.message,
        });

        setWizard(db, owner, "MENU", { owner_jid: owner });

        await reply(
          `${test.ok ? "✅" : "❌"} Resultado para *${node.label}*\n\n` +
            `Estado: *${test.status}*\n` +
            `Mensaje: *${test.message}*`
        );
        await reply(buildMainMenu(owner));
        return true;
      }

      if (wz.step === "TOGGLE_PICK") {
        const rows = listOwnerVps(owner);
        const picked = parsePickByIndexOrLabel(msg, rows.map((x) => ({ id: x.id, label: x.label })));
        if (!picked) {
          await reply("❌ VPS inválida. Elegí por número o nombre.");
          return true;
        }

        const node = getVpsById(owner, picked.id);
        if (!node) {
          await reply("❌ No encontré esa VPS.");
          return true;
        }

        data.target_id = node.id;
        data.label = node.label;
        setWizard(db, owner, "TOGGLE_ACTION", data);

        await reply(
          `🔁 VPS: *${node.label}*\n` +
            `Estado actual: *${activeLabel(node.active)}*\n\n` +
            `1. Activar\n` +
            `2. Desactivar`
        );
        return true;
      }

      if (wz.step === "TOGGLE_ACTION") {
        const targetId = Number(data.target_id || 0);
        const label = String(data.label || "");

        if (msg === "1") {
          setVpsActive(owner, targetId, true);
          setWizard(db, owner, "MENU", { owner_jid: owner });
          await reply(`✅ VPS *${label}* activada.\n\n${buildMainMenu(owner)}`);
          return true;
        }

        if (msg === "2") {
          setVpsActive(owner, targetId, false);
          setWizard(db, owner, "MENU", { owner_jid: owner });
          await reply(`⏸ VPS *${label}* desactivada.\n\n${buildMainMenu(owner)}`);
          return true;
        }

        await reply("⚠️ Opción inválida. Usá *1* o *2*.");
        return true;
      }

      clearWizard(db, owner);
      await reply("⚠️ Menú reiniciado. Usá */vps* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
