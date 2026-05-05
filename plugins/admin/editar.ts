import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const ENV_PATH = path.resolve(".env");
const WZ_NAME = "editor";

type Step =
  | "MENU"
  | "MP_TOKEN"
  | "BOT_NAME"
  | "PLANS_MENU"
  | "PLAN_EDIT_DAYS"
  | "PLAN_EDIT_PRICE"
  | "ADV_MENU"
  | "ADV_HOST"
  | "ADV_PORT";

type WizardData = {
  owner_jid?: string;
  temp_days?: number;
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

function setWizard(db: any, sender: string, step: Step, data: WizardData) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function getWizard(db: any, sender: string) {
  const row = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!row) return null;

  let data: WizardData = {};
  try {
    data = JSON.parse(row.data_json || "{}");
  } catch {}

  return { step: String(row.step || ""), data };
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

function dbGetSetting(db: any, key: string): string {
  const row = db.prepare("SELECT value FROM settings WHERE key=? LIMIT 1").get(key) as
    | { value?: string }
    | undefined;
  return String(row?.value ?? "").trim();
}

function dbSetSetting(db: any, key: string, value: string) {
  db.prepare(`
    INSERT INTO settings(key,value)
    VALUES(?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value
  `).run(key, value);
}

function readEnvFile() {
  try {
    return fs.readFileSync(ENV_PATH, "utf8");
  } catch {
    return "";
  }
}

function writeEnvFile(content: string) {
  fs.writeFileSync(ENV_PATH, content, "utf8");
}

function stripQuotes(v: string) {
  return String(v || "").trim().replace(/^['"]|['"]$/g, "");
}

function cleanEnvValue(v: string) {
  return stripQuotes(String(v || "").trim());
}

function getEnvMap(): Record<string, string> {
  const src = readEnvFile();
  const out: Record<string, string> = {};

  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx <= 0) continue;

    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1);
    out[key] = cleanEnvValue(val);
  }

  return out;
}

function getEnvValue(key: string, fallback = "") {
  const env = getEnvMap();
  return cleanEnvValue(env[key] ?? fallback);
}

function upsertEnvKey(key: string, value: string) {
  const src = readEnvFile();
  const lines = src ? src.split(/\r?\n/) : [];
  let found = false;

  const out = lines.map((line) => {
    if (line.trim().startsWith(`${key}=`)) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });

  if (!found) out.push(`${key}=${value}`);
  writeEnvFile(out.join("\n").replace(/\n+$/g, "") + "\n");
}

function getConfigValue(db: any, key: string, envKey?: string, fallback = "") {
  const dbVal = cleanEnvValue(dbGetSetting(db, key));
  if (dbVal) return dbVal;

  const envVal = cleanEnvValue(getEnvValue(envKey || key, ""));
  if (envVal) return envVal;

  return fallback;
}

function fmtARS(n: number) {
  return Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function parsePrice(v: string) {
  const cleaned = String(v || "").trim().replace(/[^\d]/g, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.trunc(n);
}

function parseIntRange(v: string, min: number, max: number) {
  const n = Number(String(v || "").trim());
  if (!Number.isFinite(n)) return null;
  const x = Math.trunc(n);
  if (x < min || x > max) return null;
  return x;
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function readPlans(db: any) {
  try {
    return db
      .prepare(`
        SELECT days, price_base_ars, sort
        FROM plans
        WHERE active=1
        ORDER BY sort ASC, days ASC
      `)
      .all()
      .map((r: any) => ({
        days: Number(r.days),
        price: Number(r.price_base_ars),
        sort: Number(r.sort || 0),
      }));
  } catch {
    return [];
  }
}

function renderPlans(db: any) {
  const plans = readPlans(db);
  if (!plans.length) return "• Sin planes activos";
  return plans.map((p: any) => `• ${p.days} días → *$${fmtARS(p.price)}*`).join("\n");
}

function maskToken(token: string) {
  const t = cleanEnvValue(token);
  if (!t) return "NO CONFIGURADO";
  if (t.length <= 14) return `${t.slice(0, 6)}...`;
  return `${t.slice(0, 10)}...${t.slice(-6)}`;
}

function mainMenu(db: any) {
  const botName = getConfigValue(db, "BOT_NAME", "BOT_NAME", "KING•BOT");
  const mpToken = getConfigValue(db, "MP_ACCESS_TOKEN", "MP_ACCESS_TOKEN", "");
  const host = getConfigValue(db, "BOT_DOMAIN", "BOT_DOMAIN", "-");
  const port = getConfigValue(db, "HTTPS_PORT", "HTTPS_PORT", "443");

  return (
    `╔════════════════════════════════════╗\n` +
    `║         🛠 *${botName}* - EDITOR      ║\n` +
    `╚════════════════════════════════════╝\n\n` +
    `1️⃣ *Token MP*\n` +
    `   └ ${maskToken(mpToken)}\n\n` +
    `2️⃣ *Nombre del bot*\n` +
    `   └ ${botName}\n\n` +
    `3️⃣ *Planes*\n` +
    `   └ Editar o agregar si falta\n\n` +
    `4️⃣ *Ajustes avanzados*\n` +
    `   └ Host: ${host}\n` +
    `   └ Puerto: ${port}\n\n` +
    `✍️ Respondé con *1, 2, 3 o 4*\n` +
    `❌ Salir: *cancelar*`
  );
}

function plansMenu(db: any) {
  return (
    box(
      "📦 PLANES",
      `${renderPlans(db)}\n\n` +
        `1. Editar / agregar plan\n` +
        `2. Volver`
    )
  );
}

function advancedMenu(db: any) {
  const host = getConfigValue(db, "BOT_DOMAIN", "BOT_DOMAIN", "-");
  const port = getConfigValue(db, "HTTPS_PORT", "HTTPS_PORT", "443");

  return (
    box(
      "⚙️ AJUSTES AVANZADOS",
      `1. Cambiar host del bot\n` +
        `   Actual: *${host}*\n\n` +
        `2. Cambiar puerto\n` +
        `   Actual: *${port}*\n\n` +
        `3. Volver`
    )
  );
}

export default {
  command: ["editor"],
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
        await reply("⛔ Comando solo para *admin*.");
        return;
      }

      clearWizard(db, ids.ownerKey);
      setWizard(db, ids.ownerKey, "MENU", { owner_jid: ids.ownerKey });
      await reply(mainMenu(db));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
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

      const wz = getWizard(db, ids.ownerKey);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, ids.ownerKey);
        await reply("✅ Operación cancelada.");
        return true;
      }

      const sender = ids.ownerKey;
      const data = wz.data || {};

      if (wz.step === "MENU") {
        if (msg === "1") {
          setWizard(db, sender, "MP_TOKEN", data);
          await reply(
            box(
              "💳 TOKEN MP",
              `Pegá el nuevo *MP_ACCESS_TOKEN*.\n\n` +
                `Se actualizará en *settings* y *.env*`
            )
          );
          return true;
        }

        if (msg === "2") {
          setWizard(db, sender, "BOT_NAME", data);
          await reply(
            box(
              "🤖 NOMBRE DEL BOT",
              `Enviá el nuevo nombre del bot.`
            )
          );
          return true;
        }

        if (msg === "3") {
          setWizard(db, sender, "PLANS_MENU", data);
          await reply(plansMenu(db));
          return true;
        }

        if (msg === "4") {
          setWizard(db, sender, "ADV_MENU", data);
          await reply(advancedMenu(db));
          return true;
        }

        await reply("⚠️ Elegí *1, 2, 3 o 4*.");
        return true;
      }

      if (wz.step === "MP_TOKEN") {
        const token = cleanEnvValue(msg);
        if (!token || token.length < 20) {
          await reply("❌ Token inválido.");
          return true;
        }

        dbSetSetting(db, "MP_ACCESS_TOKEN", token);
        upsertEnvKey("MP_ACCESS_TOKEN", token);

        setWizard(db, sender, "MENU", data);
        await reply(`✅ *MP_ACCESS_TOKEN* actualizado.\n\n${mainMenu(db)}`);
        return true;
      }

      if (wz.step === "BOT_NAME") {
        const botName = msg.trim();
        if (!botName || botName.length < 2) {
          await reply("❌ Nombre inválido.");
          return true;
        }

        dbSetSetting(db, "BOT_NAME", botName);
        upsertEnvKey("BOT_NAME", JSON.stringify(botName));

        setWizard(db, sender, "MENU", data);
        await reply(`✅ Nombre actualizado a *${botName}*.\n\n${mainMenu(db)}`);
        return true;
      }

      if (wz.step === "PLANS_MENU") {
        if (msg === "1") {
          setWizard(db, sender, "PLAN_EDIT_DAYS", data);
          await reply(
            `📆 Enviá los *días* del plan a editar o crear.\n\n${renderPlans(db)}`
          );
          return true;
        }

        if (msg === "2") {
          setWizard(db, sender, "MENU", data);
          await reply(mainMenu(db));
          return true;
        }

        await reply("⚠️ Elegí *1 o 2*.");
        return true;
      }

      if (wz.step === "PLAN_EDIT_DAYS") {
        const days = parseIntRange(msg, 1, 9999);
        if (!days) {
          await reply("❌ Días inválidos.");
          return true;
        }

        data.temp_days = days;
        setWizard(db, sender, "PLAN_EDIT_PRICE", data);
        await reply(`💰 Enviá el nuevo *precio ARS* para *${days} días*.`);
        return true;
      }

      if (wz.step === "PLAN_EDIT_PRICE") {
        const price = parsePrice(msg);
        if (!price) {
          await reply("❌ Precio inválido.");
          return true;
        }

        const days = Number(data.temp_days || 0);
        const sort = days;
        const t = now();

        db.prepare(`
          INSERT INTO plans(days, price_base_ars, active, sort, label, created_at, updated_at)
          VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(days) DO UPDATE SET
            price_base_ars=excluded.price_base_ars,
            active=1,
            sort=excluded.sort,
            updated_at=excluded.updated_at
        `).run(days, price, 1, sort, "", t, t);

        delete data.temp_days;
        setWizard(db, sender, "PLANS_MENU", data);
        await reply(`✅ Plan *${days} días* → *$${fmtARS(price)}* guardado.\n\n${plansMenu(db)}`);
        return true;
      }

      if (wz.step === "ADV_MENU") {
        if (msg === "1") {
          setWizard(db, sender, "ADV_HOST", data);
          await reply("🌐 Enviá el nuevo *host/dominio* del bot.");
          return true;
        }

        if (msg === "2") {
          setWizard(db, sender, "ADV_PORT", data);
          await reply("🔌 Enviá el nuevo *puerto HTTPS*.");
          return true;
        }

        if (msg === "3") {
          setWizard(db, sender, "MENU", data);
          await reply(mainMenu(db));
          return true;
        }

        await reply("⚠️ Elegí *1, 2 o 3*.");
        return true;
      }

      if (wz.step === "ADV_HOST") {
        const host = cleanEnvValue(msg);
        if (!host || host.length < 3) {
          await reply("❌ Host inválido.");
          return true;
        }

        dbSetSetting(db, "BOT_DOMAIN", host);
        upsertEnvKey("BOT_DOMAIN", host);

        setWizard(db, sender, "ADV_MENU", data);
        await reply(`✅ Host actualizado a *${host}*.\n\n${advancedMenu(db)}`);
        return true;
      }

      if (wz.step === "ADV_PORT") {
        const port = parseIntRange(msg, 1, 65535);
        if (!port) {
          await reply("❌ Puerto inválido.");
          return true;
        }

        dbSetSetting(db, "HTTPS_PORT", String(port));
        upsertEnvKey("HTTPS_PORT", String(port));

        setWizard(db, sender, "ADV_MENU", data);
        await reply(`✅ Puerto actualizado a *${port}*.\n\n${advancedMenu(db)}`);
        return true;
      }

      clearWizard(db, sender);
      await reply("⚠️ Proceso reiniciado. Ejecutá */editor* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
