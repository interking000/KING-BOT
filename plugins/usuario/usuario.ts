import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "usuario";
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

function setWizard(db: any, sender: string) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, "MENU", "{}", now());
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

function buildMenu() {
  const rows = [
    "01. Planes             |PLANES",
    "02. Comprar            |BUY",
    "03. Soporte            |HELP",
    "04. APK                |APK",
    "05. Reactivar          |REACT",
    "06. Datos              |DATA",
  ];

  return (
`${BOT_NAME}

━━━━━━━━━━━━━━━━━━
PANEL USUARIO
━━━━━━━━━━━━━━━━━━

\`\`\`
${rows.join("\n")}
\`\`\`

━━━━━━━━━━━━━━━━━━
Enviá el número`
  );
}

const MENU_MAP: Record<string, string> = {
  "1": "planes",
  "2": "comprar",
  "3": "soporte",
  "4": "apk",
  "5": "reactivar",
  "6": "datos",
};

export default {
  command: ["usuario"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const sender = normalize(m.sender);

    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();

    try {
      setWizard(db, sender);
      await reply(buildMenu());
    } finally {
      db.close();
    }
  },

  async onText(ctx: any) {
    const { conn, m, text } = ctx;

    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const sender = normalize(m.sender);

    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      const step = getWizard(db, sender);
      if (!step) return false;

      const commandName = MENU_MAP[msg];

      if (!commandName) {
        await reply("Número inválido.");
        return true;
      }

      clearWizard(db, sender);

      const execCmd = (globalThis as any).__KINGBOT_EXECUTE_COMMAND__;

      if (typeof execCmd !== "function") {
        await reply("No encontré el ejecutor interno.");
        return true;
      }

      try {
        await execCmd(commandName, {
          ...ctx,
          args: [],
          usedPrefix: "/",
          command: commandName,
        });
      } catch (e: any) {
        await reply(
          `No pude ejecutar el comando.\n${String(e?.message || "ERROR")}`
        );
      }

      return true;
    } finally {
      db.close();
    }
  },
};
