import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const BOT_NAME = process.env.BOT_NAME || "KING•BOT";
const WZ_NAME = "info+";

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

  return db;
}

function getWizard(db: any, sender: string) {
  return db
    .prepare("SELECT step,data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME);
}

function setWizard(db: any, sender: string, step: string, data: any) {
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
  const r = db.prepare("SELECT 1 FROM admins WHERE jid=? LIMIT 1").get(sender);
  return !!r;
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function card(title: string, body: string) {
  return (
    `╭──────────────╮\n` +
    `${title}\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `${body}\n` +
    `╰──────────────╯`
  );
}

async function sh(cmd: string) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd]);
  return String(stdout || "");
}

async function listUsers() {
  const { stdout } = await execFileAsync("getent", ["passwd"]);

  const users: string[] = [];

  for (const line of stdout.split("\n")) {
    const parts = line.split(":");
    if (parts.length < 7) continue;

    const user = parts[0];
    const uid = Number(parts[2]);
    const shell = parts[6];

    if (uid >= 1000 && shell.includes("false")) {
      users.push(user);
    }
  }

  return users.sort();
}

function formatDateBAFromMs(ms?: number | null) {
  if (!ms || !Number.isFinite(ms)) return "-";

  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(ms));
}

function formatTimeBAFromMs(ms?: number | null) {
  if (!ms || !Number.isFinite(ms)) return "-";

  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ms));
}

function daysBetweenNow(expMs?: number | null) {
  if (!expMs || !Number.isFinite(expMs)) return "∞";

  const diff = expMs - Date.now();
  const days = Math.floor(diff / 86400000);

  if (days < 0) return "Vencido";
  return String(days);
}

function getAccountRow(db: any, username: string) {
  try {
    return db
      .prepare(`
        SELECT
          username,
          created_at,
          expires_at,
          plan_days,
          device_limit
        FROM accounts
        WHERE username = ?
        LIMIT 1
      `)
      .get(username);
  } catch {
    return null;
  }
}

async function getUserInfo(db: any, username: string) {
  const gecos = (
    await sh(`getent passwd ${JSON.stringify(username)} | awk -F: '{print $5}'`)
  ).trim();

  let limit = 1;
  let pass = username;

  if (gecos) {
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);

    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) limit = n;
    }

    if (m?.[2]) {
      pass = String(m[2]).trim() || username;
    }
  }

  const acc = getAccountRow(db, username);

  let createdAtMs: number | null = null;
  let expiresAtMs: number | null = null;
  let planDays: number | null = null;

  if (acc) {
    createdAtMs = Number(acc.created_at || 0) || null;
    expiresAtMs = Number(acc.expires_at || 0) || null;
    planDays = Number(acc.plan_days || 0) || null;

    if (Number(acc.device_limit || 0) > 0) {
      limit = Number(acc.device_limit);
    }
  }

  if (!expiresAtMs) {
    const expRaw = (
      await sh(
        `chage -l ${JSON.stringify(username)} | awk -F': ' '/Account expires/{print $2}'`
      )
    ).trim();

    if (expRaw && expRaw.toLowerCase() !== "never") {
      const expEpoch = Number(
        await sh(`date -d ${JSON.stringify(expRaw)} +%s`)
      );
      if (Number.isFinite(expEpoch) && expEpoch > 0) {
        expiresAtMs = expEpoch * 1000;
      }
    }
  }

  const creadoEl = createdAtMs ? formatDateBAFromMs(createdAtMs) : "-";
  const horaBA = createdAtMs ? formatTimeBAFromMs(createdAtMs) : "-";
  const venceEl = expiresAtMs ? formatDateBAFromMs(expiresAtMs) : "Nunca";
  const diasRestantes = daysBetweenNow(expiresAtMs);

  return {
    username,
    pass,
    limit,
    planDays: planDays || null,
    creadoEl,
    horaBA,
    venceEl,
    diasRestantes,
  };
}

export default {
  command: ["info+"],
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

      const users = await listUsers();

      setWizard(db, sender, "ASK_USER", { users });

      const list = users.map((u, i) => `${i + 1}. *${u}*`).join("\n");

      return reply(
        box(
          `👑 ${BOT_NAME}`,
          `${card("🧾 Usuarios del servidor", list)}\n\n` +
            `Enviá el *número* o el *nombre exacto*.\n` +
            `✖️ Salir: *cancelar*`
        )
      );
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const sender = normalize(m.sender);
    const chatId = m.key.remoteJid;

    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();

    try {
      const wz: any = getWizard(db, sender);
      if (!wz) return false;

      const users: string[] = JSON.parse(wz.data_json || "{}").users || [];
      const msg = String(text || "").trim();

      if (msg.toLowerCase() === "cancelar") {
        clearWizard(db, sender);
        await reply("❌ Operación cancelada.");
        return true;
      }

      let username = "";
      const n = Number(msg);

      if (Number.isFinite(n) && n >= 1 && n <= users.length) {
        username = users[n - 1];
      } else {
        const match = users.find((u) => u.toLowerCase() === msg.toLowerCase());
        if (match) username = match;
      }

      if (!username) {
        await reply("❌ No encontré ese usuario.");
        return true;
      }

      const info = await getUserInfo(db, username);

      clearWizard(db, sender);

      return reply(
        box(
          `👑 ${BOT_NAME}`,
          card(
            `👤 Usuario: *${info.username}*`,
            `🔑 Clave: *${info.pass}*\n` +
              `📶 Límite: *${info.limit}*\n` +
              `📆 Plan: *${info.planDays ?? "-"} días*\n` +
              `⏳ Días restantes: *${info.diasRestantes}*\n` +
              `🕒 Creado el: *${info.creadoEl}*\n` +
              `📅 Vence el: *${info.venceEl}*\n` +
              `⏰ De la hora: *${info.horaBA}*`
          )
        )
      );
    } finally {
      db.close();
    }
  },
};
