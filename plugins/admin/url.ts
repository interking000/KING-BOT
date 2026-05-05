import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "url";
const BOT_NAME = process.env.BOT_NAME || "KING•BOT";

function now() {
  return Date.now();
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  db.exec(`
    CREATE TABLE IF NOT EXISTS wizards (
      sender TEXT NOT NULL,
      name TEXT NOT NULL,
      step TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (sender,name)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS app_links (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_link_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_key TEXT NOT NULL,
      slot INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(group_key, slot)
    );
  `);

  const t = now();

  db.prepare(`
    INSERT OR IGNORE INTO app_links(key,label,active,sort,created_at,updated_at)
    VALUES (?,?,?,?,?,?)
  `).run("APP", "Url app", 1, 1, t, t);

  db.prepare(`
    INSERT OR IGNORE INTO app_links(key,label,active,sort,created_at,updated_at)
    VALUES (?,?,?,?,?,?)
  `).run("IMG", "Url img", 1, 2, t, t);

  db.prepare(`
    INSERT OR IGNORE INTO app_links(key,label,active,sort,created_at,updated_at)
    VALUES (?,?,?,?,?,?)
  `).run("LOGO", "Url logo", 1, 3, t, t);

  for (const key of ["APP", "IMG", "LOGO"]) {
    for (let slot = 1; slot <= 10; slot++) {
      db.prepare(`
        INSERT OR IGNORE INTO app_link_items(group_key,slot,label,url,active,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?)
      `).run(key, slot, "", "", 1, t, t);
    }
  }

  return db;
}

function getWizard(db: any, sender: string) {
  return db
    .prepare("SELECT step,data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME);
}

function setWizard(db: any, sender: string, step: string, data: any = {}) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?")
    .run(sender, WZ_NAME);
}

function isAdmin(db: any, sender: string) {
  const r = db
    .prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
    .get(sender);
  return !!r;
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function isValidUrl(url: string) {
  return /^https?:\/\/\S+$/i.test(String(url || "").trim());
}

function groupLabel(groupKey: string) {
  if (groupKey === "APP") return "App";
  if (groupKey === "IMG") return "Img";
  if (groupKey === "LOGO") return "Logo";
  return groupKey;
}

function formatItems(items: any[], groupKey: string) {
  const lines = items.map((x) => {
    const label = String(x.label || "").trim() || "-";
    const url = String(x.url || "").trim() || "-";
    return `${x.slot}. ${label}\n${url}`;
  });

  return box(`🔗 ${BOT_NAME} • ${groupLabel(groupKey)}`, lines.join("\n\n"));
}

function getItemsByGroup(db: any, groupKey: string) {
  return db.prepare(`
    SELECT slot,label,url,active
    FROM app_link_items
    WHERE group_key=?
    ORDER BY slot ASC
  `).all(groupKey);
}

function saveItem(
  db: any,
  groupKey: string,
  slot: number,
  label: string,
  url: string
) {
  const t = now();

  db.prepare(`
    INSERT INTO app_link_items(group_key,slot,label,url,active,created_at,updated_at)
    VALUES (?,?,?,?,1,?,?)
    ON CONFLICT(group_key,slot) DO UPDATE SET
      label=excluded.label,
      url=excluded.url,
      active=1,
      updated_at=excluded.updated_at
  `).run(groupKey, slot, label, url, t, t);

  db.prepare(`
    UPDATE app_links
    SET updated_at=?
    WHERE key=?
  `).run(t, groupKey);
}

export default {
  command: ["url"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key.remoteJid;
    const sender = normalize(m.sender);
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();

    try {
      if (!isAdmin(db, sender)) {
        return reply("⛔ Comando solo para *admin*.");
      }

      setWizard(db, sender, "ASK_GROUP", {});

      return reply(
        box(
          `🔗 ${BOT_NAME}`,
          [
            `¿Qué enlace quieres guardar?`,
            ``,
            `1. APP`,
            `2. IMG`,
            `3. LOGO`,
            `4. Ver guardados`,
            ``,
            `✖️ Salir: cancelar`,
          ].join("\n")
        )
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key.remoteJid;
    const sender = normalize(m.sender);
    const msg = String(text || "").trim();

    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();

    try {
      const wz: any = getWizard(db, sender);
      if (!wz) return false;

      const data = JSON.parse(wz.data_json || "{}");

      if (msg.toLowerCase() === "cancelar") {
        clearWizard(db, sender);
        await reply("❌ Operación cancelada.");
        return true;
      }

      if (wz.step === "ASK_GROUP") {
        let groupKey = "";

        if (msg === "1") groupKey = "APP";
        if (msg === "2") groupKey = "IMG";
        if (msg === "3") groupKey = "LOGO";

        if (msg === "4") {
          clearWizard(db, sender);

          const app = formatItems(getItemsByGroup(db, "APP"), "APP");
          const img = formatItems(getItemsByGroup(db, "IMG"), "IMG");
          const logo = formatItems(getItemsByGroup(db, "LOGO"), "LOGO");

          await reply(app);
          await reply(img);
          await reply(logo);
          return true;
        }

        if (!groupKey) {
          await reply("❌ Opción inválida. Elige 1, 2, 3 o 4.");
          return true;
        }

        setWizard(db, sender, "ASK_SLOT", { groupKey });

        await reply(
          box(
            `🔗 ${BOT_NAME} • ${groupLabel(groupKey)}`,
            [
              `Elegiste: *${groupKey}*`,
              `Ahora enviá el *slot* donde quieres guardarlo.`,
              ``,
              `Disponible: 1 al 10`,
              `✖️ Salir: cancelar`,
            ].join("\n")
          )
        );
        return true;
      }

      if (wz.step === "ASK_SLOT") {
        const slot = Number(msg);

        if (!Number.isInteger(slot) || slot < 1 || slot > 10) {
          await reply("❌ Slot inválido. Debe ser un número del 1 al 10.");
          return true;
        }

        setWizard(db, sender, "ASK_LABEL", {
          ...data,
          slot,
        });

        await reply(
          box(
            `🔗 ${BOT_NAME}`,
            [
              `¿Para qué es este enlace?`,
              `Ejemplo: *Descarga principal*, *Imagen promo*, *Logo oficial*`,
              ``,
              `✖️ Salir: cancelar`,
            ].join("\n")
          )
        );
        return true;
      }

      if (wz.step === "ASK_LABEL") {
        const label = msg.trim();

        if (!label) {
          await reply("❌ Escribe una descripción válida.");
          return true;
        }

        setWizard(db, sender, "ASK_URL", {
          ...data,
          label,
        });

        await reply(
          box(
            `🔗 ${BOT_NAME}`,
            [
              `Ahora enviá el enlace completo.`,
              `Ejemplo:`,
              `https://ejemplo.com/app.apk`,
              ``,
              `✖️ Salir: cancelar`,
            ].join("\n")
          )
        );
        return true;
      }

      if (wz.step === "ASK_URL") {
        const url = msg.trim();

        if (!isValidUrl(url)) {
          await reply("❌ Enlace inválido. Debe empezar con http:// o https://");
          return true;
        }

        saveItem(
          db,
          String(data.groupKey),
          Number(data.slot),
          String(data.label),
          url
        );

        clearWizard(db, sender);

        await reply(
          box(
            `✅ ${BOT_NAME}`,
            [
              `Enlace guardado correctamente.`,
              ``,
              `📁 Grupo: *${String(data.groupKey)}*`,
              `🔢 Slot: *${String(data.slot)}*`,
              `📝 Para qué es: *${String(data.label)}*`,
              `🔗 URL:`,
              url,
            ].join("\n")
          )
        );

        return true;
      }

      clearWizard(db, sender);
      return false;
    } finally {
      db.close();
    }
  },
};
