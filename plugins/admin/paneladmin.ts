import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "admi";
const BOT_NAME = process.env.BOT_NAME || "KING•BOT PRO";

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

function setWizard(db: any, sender: string, step: string) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, "{}", now());
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  return r ? String(r.step || "") : null;
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function mainMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
PANEL ADMIN
━━━━━━━━━━━━━━━━━━

1. Usuarios
2. Revendedores
3. Bot
4. Herramientas

0. Salir`
  );
}

function usersMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
USUARIOS
━━━━━━━━━━━━━━━━━━

1. Info de usuario
2. Lock / Unlock
3. Renovar usuario
4. Eliminar usuario
5. Crear usuario
6. Crear demo
7. Editar usuario
8. Usuarios vencidos
9. Cambiar clave

0. Volver`
  );
}

function locksMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
LOCK / UNLOCK
━━━━━━━━━━━━━━━━━━

1. Bloquear usuario
2. Desbloquear usuario

0. Volver`
  );
}

function resellerMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
REVENDEDORES
━━━━━━━━━━━━━━━━━━

1. Añadir revendedor
2. Ver revendedores
3. Ver información
4. Renovar acceso
5. Bloquear
6. Desbloquear
7. Eliminar
8. Editar revendedor

0. Volver`
  );
}

function botMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
BOT
━━━━━━━━━━━━━━━━━━

1. Registrar un admin
2. Editar bot
3. Descargar app
4. Administrar tus VPS
5. Activar / desactivar IA

0. Volver`
  );
}

function toolsMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
HERRAMIENTAS
━━━━━━━━━━━━━━━━━━

1. Archivos
2. Usuarios online
3. Registro de usuarios
4. Limitador
5. Enlaces

0. Volver`
  );
}

function filesMenu() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
ARCHIVOS
━━━━━━━━━━━━━━━━━━

1. Ver tus archivos
2. Subir un archivo

0. Volver`
  );
}

function adminHelp() {
  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
REGISTRAR ADMIN
━━━━━━━━━━━━━━━━━━

Este comando es privado oculto.
Pasale este comando /admin+ solo a una persona que quieres añadir como admin del bot.`
  );
}

const USERS_MAP: Record<string, string> = {
  "1": "info+",
  "3": "renovar+",
  "4": "eliminar+",
  "5": "crear_user",
  "6": "demo",
  "7": "editar_user",
  "8": "user_vencido+",
  "9": "clave+",
};

const LOCKS_MAP: Record<string, string> = {
  "1": "lock+",
  "2": "unlock+",
};

const RESELLER_MAP: Record<string, string> = {
  "1": "r_añadir",
  "2": "r_lista",
  "3": "r_info",
  "4": "r_renovar",
  "5": "r_bloquear",
  "6": "r_desbloquear",
  "7": "r_eliminar",
  "8": "r_editar",
};

const BOT_MAP: Record<string, string> = {
  "2": "editor",
  "3": "apk",
  "4": "vps",
  "5": "ia",
};

const TOOLS_MAP: Record<string, string> = {
  "2": "online+",
  "3": "registro+",
  "4": "limitador",
  "5": "url",
};

const FILES_MAP: Record<string, string> = {
  "1": "ver_archivo",
  "2": "archivos",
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
  command: ["admi"],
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
      if (!isAdmin(db, ids)) {
        await reply("Acceso solo para admin.");
        return;
      }

      clearWizard(db, ids.ownerKey);
      setWizard(db, ids.ownerKey, "MAIN");
      await reply(mainMenu());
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
      if (!isAdmin(db, ids)) return false;

      const step = getWizard(db, ids.ownerKey);
      if (!step) return false;

      if (msg.toLowerCase() === "cancelar") {
        clearWizard(db, ids.ownerKey);
        await reply("❌ Operación cancelada.");
        return true;
      }

      if (step === "MAIN") {
        if (msg === "1") {
          setWizard(db, ids.ownerKey, "USERS");
          await reply(usersMenu());
          return true;
        }

        if (msg === "2") {
          setWizard(db, ids.ownerKey, "RESELLERS");
          await reply(resellerMenu());
          return true;
        }

        if (msg === "3") {
          setWizard(db, ids.ownerKey, "BOT");
          await reply(botMenu());
          return true;
        }

        if (msg === "4") {
          setWizard(db, ids.ownerKey, "TOOLS");
          await reply(toolsMenu());
          return true;
        }

        if (msg === "0") {
          clearWizard(db, ids.ownerKey);
          await reply("✅ Panel cerrado.");
          return true;
        }

        await reply("Número inválido.");
        return true;
      }

      if (step === "USERS") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "MAIN");
          await reply(mainMenu());
          return true;
        }

        if (msg === "2") {
          setWizard(db, ids.ownerKey, "LOCKS");
          await reply(locksMenu());
          return true;
        }

        const commandName = USERS_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      if (step === "LOCKS") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "USERS");
          await reply(usersMenu());
          return true;
        }

        const commandName = LOCKS_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      if (step === "RESELLERS") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "MAIN");
          await reply(mainMenu());
          return true;
        }

        const commandName = RESELLER_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      if (step === "BOT") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "MAIN");
          await reply(mainMenu());
          return true;
        }

        if (msg === "1") {
          clearWizard(db, ids.ownerKey);
          await reply(adminHelp());
          return true;
        }

        const commandName = BOT_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      if (step === "TOOLS") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "MAIN");
          await reply(mainMenu());
          return true;
        }

        if (msg === "1") {
          setWizard(db, ids.ownerKey, "FILES");
          await reply(filesMenu());
          return true;
        }

        const commandName = TOOLS_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      if (step === "FILES") {
        if (msg === "0") {
          setWizard(db, ids.ownerKey, "TOOLS");
          await reply(toolsMenu());
          return true;
        }

        const commandName = FILES_MAP[msg];
        if (!commandName) {
          await reply("Número inválido.");
          return true;
        }

        clearWizard(db, ids.ownerKey);

        try {
          await execInternal(commandName, ctx);
        } catch (e: any) {
          await reply(`No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`);
        }

        return true;
      }

      clearWizard(db, ids.ownerKey);
      return false;
    } finally {
      db.close();
    }
  },
};
