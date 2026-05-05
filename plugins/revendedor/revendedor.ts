import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "revendedor_menu";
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
  const keys = Array.from(new Set([ownerKey, jid, lid, ...cands].filter(Boolean))) as string[];

  return { ownerKey, jid, lid, cands, keys };
}

function setWizardAll(db: any, keys: string[], step: string, data: any = {}) {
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
    const r = db.prepare(`
      SELECT step, data_json
      FROM wizards
      WHERE sender=? AND name=?
    `).get(k, WZ_NAME) as any;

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
    db.prepare(`
      DELETE FROM wizards
      WHERE sender=? AND name=?
    `).run(k, WZ_NAME);
  }
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir"].includes(s);
}

function getActiveReseller(db: any, ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const row = db.prepare(`
      SELECT jid, active, expires_at, credits_bank, credits_used, name
      FROM resellers
      WHERE jid=?
        AND IFNULL(active,1)=1
        AND expires_at > ?
      LIMIT 1
    `).get(k, now()) as any;

    if (row) return row;
  }

  return null;
}

function menuText(reseller: any) {
  const name = String(reseller?.name || reseller?.jid || "Revendedor");
  const saldo = Number(reseller?.credits_bank || 0) - Number(reseller?.credits_used || 0);

  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
PANEL REVENDEDOR
━━━━━━━━━━━━━━━━━━

👤 ${name}
💳 Créditos: ${saldo}

1. Crear usuario
2. Perfil
3. Crear demo
4. Desbloquear usuario
5. Bloquear usuario
6. Usuarios online
7. Registro
8. Eliminar usuario
9. Descargar app
10. Renovar usuario
11. Editar usuario
12. Info de usuario

0. Salir`
  );
}

const MENU_MAP: Record<string, string> = {
  "1": "crear",
  "2": "perfil",
  "3": "demo",
  "4": "unlock",
  "5": "lock",
  "6": "online",
  "7": "registro",
  "8": "eliminar",
  "9": "apk",
  "10": "renovar",
  "11": "editor_user",
  "12": "info",
};

async function execInternal(commandName: string, ctx: any) {
  const execCmd = (globalThis as any).__KINGBOT_EXECUTE_COMMAND__;

  if (typeof execCmd !== "function") {
    throw new Error("No encontré el ejecutor interno.");
  }

  await execCmd(commandName, {
    ...ctx,
    args: [],
    usedPrefix: "/",
    command: commandName,
  });
}

export default {
  command: ["revendedor", "re"],
  wizardName: WZ_NAME,
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return;

    const db = openDb();

    try {
      const reseller = getActiveReseller(db, ids);

      if (!reseller) {
        await reply("❌ Solo *revendedores activos* pueden usar este comando.");
        return;
      }

      clearWizardAll(db, ids.keys);
      setWizardAll(db, ids.keys, "MENU", { reseller_jid: reseller.jid });

      await reply(menuText(reseller));
    } finally {
      db.close();
    }
  },

  async onText(ctx: any) {
    const { conn, m, text } = ctx;

    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    if (!ids.ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      const reseller = getActiveReseller(db, ids);
      if (!reseller) return false;

      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Panel cerrado.");
        return true;
      }

      if (wz.step === "MENU") {
        if (msg === "0") {
          clearWizardAll(db, ids.keys);
          await reply("✅ Panel cerrado.");
          return true;
        }

        const commandName = MENU_MAP[msg];
        if (!commandName) {
          await reply("❌ Número inválido.");
          return true;
        }

        clearWizardAll(db, ids.keys);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`❌ No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      clearWizardAll(db, ids.keys);
      return false;
    } finally {
      db.close();
    }
  },
};
