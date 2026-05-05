import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "datos";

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

function getWizard(db: any, sender: string): { step: string; data: any } | null {
  const r = db
    .prepare("SELECT step,data_json FROM wizards WHERE sender=? AND name=?")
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

function maskPass(pass: string) {
  if (!pass) return "-";
  if (pass.length <= 2) return "*".repeat(pass.length);
  return pass[0] + "*".repeat(pass.length - 2) + pass[pass.length - 1];
}

function normalizeDateInput(raw: string) {
  const s = String(raw || "").trim().replace(/-/g, "/");
  const m = s.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return null;

  const mm = m[1].padStart(2, "0");
  const dd = m[2].padStart(2, "0");

  return `${mm}/${dd}`;
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

async function userExists(username: string) {
  try {
    await execFileAsync("id", [username], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function getUserGecos(username: string) {
  return (
    await sh(
      `getent passwd ${JSON.stringify(username)} | awk -F: '{print $5}'`,
      8000,
      256 * 1024
    )
  ).trim();
}

async function getStoredPass(username: string) {
  const passFile = path.join("/etc/SSHPlus/senha", username);

  try {
    if (fs.existsSync(passFile)) {
      const p = (await fs.promises.readFile(passFile, "utf8")).trim();
      if (p) return p;
    }
  } catch {}

  try {
    const gecos = await getUserGecos(username);
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);
    if (typeof m?.[2] === "string" && m[2].trim().length) {
      return m[2].trim();
    }
  } catch {}

  return "";
}

async function getUserInfo(username: string) {
  const gecos = await getUserGecos(username);

  let limit = 1;
  let pass = username;

  if (gecos) {
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);

    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) limit = n;
    }

    if (typeof m?.[2] === "string" && m[2].trim().length) {
      pass = m[2].trim();
    }
  }

  const expRaw = (
    await sh(
      `chage -l ${JSON.stringify(username)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
      8000,
      256 * 1024
    )
  ).trim();

  let expLabel = "???";
  let expShort = "??/??";
  let daysLeft: number | null = null;
  let daysLabel = "?";

  if (!expRaw || expRaw.toLowerCase() === "never") {
    expLabel = "NEVER";
    expShort = "∞";
    daysLabel = "∞";
  } else {
    const expEpochStr = (
      await sh(
        `date -d ${JSON.stringify(expRaw)} +%s 2>/dev/null || echo 0`,
        8000,
        256 * 1024
      )
    ).trim();

    const expEpoch = Number(expEpochStr) || 0;
    const nowEpoch = Math.floor(Date.now() / 1000);

    if (expEpoch > 0) {
      daysLeft = Math.floor((expEpoch - nowEpoch) / 86400);
      daysLabel = daysLeft < 0 ? "EXP" : String(daysLeft);

      expLabel = (
        await sh(
          `date -d ${JSON.stringify(expRaw)} '+%d/%m/%Y' 2>/dev/null || echo ${JSON.stringify(expRaw)}`,
          8000,
          256 * 1024
        )
      ).trim();

      expShort = (
        await sh(
          `date -d ${JSON.stringify(expRaw)} '+%m/%d' 2>/dev/null || echo '??/??'`,
          8000,
          256 * 1024
        )
      ).trim();
    }
  }

  return { username, pass, limit, expLabel, expShort, daysLeft, daysLabel };
}

async function isUserLocked(username: string) {
  try {
    const out = (
      await sh(
        `passwd -S ${JSON.stringify(username)} 2>/dev/null | awk '{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();
    return out === "L";
  } catch {
    return false;
  }
}

async function getStatus(username: string) {
  if (await isUserLocked(username)) return "LOCK";
  const info = await getUserInfo(username);
  if (info.daysLabel === "EXP") return "EXPIRED";
  return "OK";
}

function getAccountRow(db: any, username: string) {
  try {
    return db.prepare(`
      SELECT username, created_by_jid, plan_days, device_limit, expires_at, status, created_at
      FROM accounts
      WHERE username=?
      LIMIT 1
    `).get(username) as any;
  } catch {
    return null;
  }
}

function getOwnerRow(db: any, username: string) {
  try {
    return db.prepare(`
      SELECT owner_jid, created_at, last_action_at
      FROM user_owners
      WHERE username=?
      LIMIT 1
    `).get(username) as any;
  } catch {
    return null;
  }
}

export default {
  command: ["datos"],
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
      setWizard(db, sender, "ASK_USER", {});

      await reply(
        box(
          "📋 DATOS",
          `Mandá tu *usuario*.\n\n` +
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
      const wz = getWizard(db, sender);
      if (!wz) return false;

      const msg = String(text || "").trim();

      if (isCancel(msg)) {
        clearWizard(db, sender);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_USER") {
        const username = msg;

        if (!(await userExists(username))) {
          await reply("❌ Usuario inválido o no existe.");
          return true;
        }

        setWizard(db, sender, "ASK_PASS", { username });

        await reply(
          box(
            "🔐 VALIDACIÓN",
            `Usuario: *${username}*\n\n` +
            `Mandá tu *contraseña*.`
          )
        );
        return true;
      }

      if (wz.step === "ASK_PASS") {
        const username = String((wz.data as any)?.username || "");
        const storedPass = await getStoredPass(username);

        if (!storedPass || msg !== storedPass) {
          await reply("❌ Contraseña incorrecta.");
          return true;
        }

        setWizard(db, sender, "ASK_EXPIRE", {
          username,
          pass_ok: true,
        });

        await reply(
          box(
            "📆 VALIDACIÓN",
            `Usuario: *${username}*\n\n` +
            `Mandá el *mes/día* de expiración.\n` +
            `Ejemplo: *05/12*`
          )
        );
        return true;
      }

      if (wz.step === "ASK_EXPIRE") {
        const username = String((wz.data as any)?.username || "");
        const inputDate = normalizeDateInput(msg);

        if (!inputDate) {
          await reply("❌ Fecha inválida. Usá formato *MM/DD*.\nEjemplo: *05/12*");
          return true;
        }

        const account = getAccountRow(db, username);
        const owner = getOwnerRow(db, username);
        const info = await getUserInfo(username);
        const state = await getStatus(username);

        if (!info.expShort || info.expShort === "??/??" || info.expShort === "∞") {
          await reply("❌ No pude validar la fecha de expiración de esta cuenta.");
          return true;
        }

        if (info.expShort !== inputDate) {
          await reply(
            `❌ La fecha no coincide.\n\n` +
            `Ingresada: *${inputDate}*\n` +
            `Sistema: *${info.expShort}*`
          );
          return true;
        }

        clearWizard(db, sender);

        const body =
          card(
            `👤 Usuario: *${username}*`,
            `🔐 Clave: *${maskPass(info.pass)}*\n` +
            `📶 Límite: *${account?.device_limit || info.limit}*\n` +
            `📅 Expira: *${info.expLabel}*\n` +
            `⏳ Días: *${info.daysLabel}*\n` +
            `📍 Estado: *${state}*`
          ) +
          `\n\n` +
          card(
            `🧾 Detalle`,
            `👨‍💻 Dueño: *${owner?.owner_jid || "-"}*\n` +
            `🛠️ Creado por: *${account?.created_by_jid || "-"}*\n` +
            `📌 Status DB: *${account?.status || "-"}*`
          );

        await reply(box("📋 DATOS DE TU CUENTA", body));
        return true;
      }

      clearWizard(db, sender);
      await reply("⚠️ Proceso reiniciado. Ejecutá */datos* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
