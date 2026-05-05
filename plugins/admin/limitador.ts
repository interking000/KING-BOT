import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CFG_PATH = path.resolve("data/limitador.json");
const USERS_PATH = path.resolve("data/limitador_users.json");
const STATE_PATH = path.resolve("data/limitador_state.json");
const SERVICE = "kingbot-limitador";

const WZ_NAME = "limitador";
const WZ_TTL_MS = 7 * 60 * 1000;

type Step =
  | "MENU"
  | "PORT"
  | "GLOBAL_MBPS"
  | "PER_IP_MBPS"
  | "USER_NAME_LIMIT"
  | "USER_LIMIT_MBPS"
  | "USER_NAME_QUOTA"
  | "USER_QUOTA_GB"
  | "RESET_USER"
  | "CONFIRM";

type Action =
  | "ON"
  | "OFF"
  | "RESTART"
  | "SET_PORT"
  | "SET_GLOBAL_MBPS"
  | "SET_PER_IP_MBPS"
  | "TOGGLE_TORRENT"
  | "TOGGLE_QUOTA"
  | "SET_USER_LIMIT"
  | "SET_USER_QUOTA"
  | "RESET_USER_USAGE";

type LimitadorConfig = {
  enabled: boolean;
  port: number;
  scan_sec: number;
  lock_sec: number;
  iface: string;
  global_mbps: number;
  per_ip_mbps: number;
  torrent_block: boolean;
  quota_enabled: boolean;
  block_minutes: number;
};

type UserPlan = {
  maxSessions?: number;
  limitMbps?: number;
  quotaGb?: number;
  enabled?: boolean;
};

type UsersMap = Record<string, UserPlan>;

type UserState = {
  usedBytes: number;
  lockedUntil: number;
  blockedByQuota: boolean;
  blockedReason?: string;
  lastSeen: number;
  ips: string[];
};

type StateMap = {
  users: Record<string, UserState>;
  ipCounters: Record<string, number>;
  shapedIps: string[];
};

const GB = 1024 * 1024 * 1024;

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
  return {
    ownerKey,
    jid,
    lid,
    keys: Array.from(new Set([jid, lid].filter(Boolean))) as string[],
  };
}

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function ensureWizardTable(db: any) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wizards (
      sender TEXT NOT NULL,
      name TEXT NOT NULL,
      step TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (sender, name)
    );
  `);
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step, data_json, updated_at FROM wizards WHERE sender=? AND name=? LIMIT 1")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return {
    step: String(r.step || ""),
    data,
    updatedAt: Number(r.updated_at || 0),
  };
}

function setWizard(db: any, sender: string, step: Step, data: any) {
  ensureWizardTable(db);
  db.prepare(`
    INSERT INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
    ON CONFLICT(sender,name) DO UPDATE SET
      step=excluded.step,
      data_json=excluded.data_json,
      updated_at=excluded.updated_at
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function clearWizard(db: any, sender: string) {
  ensureWizardTable(db);
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function low(t: string) {
  return String(t || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isCancel(t: string) {
  const s = low(t);
  return s === "cancelar" || s === "cancel" || s === "salir" || s === "no";
}

function isYes(t: string) {
  const s = low(t);
  return s === "si" || s === "s" || s === "ok" || s === "dale";
}

function msgBox(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function isAdmin(
  db: any,
  ids: { ownerKey: string; jid: string | null; lid: string | null; keys: string[] }
) {
  const keys = Array.from(
    new Set([ids.ownerKey, ids.jid, ids.lid, ...ids.keys].filter(Boolean))
  ) as string[];

  for (const k of keys) {
    const r = db.prepare("SELECT 1 FROM admins WHERE jid=? LIMIT 1").get(k);
    if (r) return true;
  }
  return false;
}

function defaultCfg(): LimitadorConfig {
  return {
    enabled: false,
    port: 90,
    scan_sec: 2,
    lock_sec: 30,
    iface: "eth0",
    global_mbps: 45,
    per_ip_mbps: 2,
    torrent_block: true,
    quota_enabled: true,
    block_minutes: 10,
  };
}

function readJSON<T>(file: string, def: T): T {
  try {
    if (!fs.existsSync(file)) return def;
    return JSON.parse(fs.readFileSync(file, "utf8") || "{}") as T;
  } catch {
    return def;
  }
}

function writeJSON(file: string, data: any) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function readCfg(): LimitadorConfig {
  const parsed = readJSON<Partial<LimitadorConfig>>(CFG_PATH, {});
  return {
    ...defaultCfg(),
    ...(parsed || {}),
  };
}

function writeCfg(cfg: Partial<LimitadorConfig>) {
  const merged = {
    ...defaultCfg(),
    ...(cfg || {}),
  };
  writeJSON(CFG_PATH, merged);
}

function readUsers(): UsersMap {
  return readJSON<UsersMap>(USERS_PATH, {});
}

function writeUsers(users: UsersMap) {
  writeJSON(USERS_PATH, users);
}

function readState(): StateMap {
  return readJSON<StateMap>(STATE_PATH, {
    users: {},
    ipCounters: {},
    shapedIps: [],
  });
}

function writeState(state: StateMap) {
  writeJSON(STATE_PATH, state);
}

async function svcIsActive(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["is-active", SERVICE], {
      timeout: 7000,
    });
    return String(stdout || "").trim() === "active";
  } catch {
    return false;
  }
}

async function svcIsEnabled(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["is-enabled", SERVICE], {
      timeout: 7000,
    });
    return String(stdout || "").trim() === "enabled";
  } catch {
    return false;
  }
}

async function svcOn() {
  await execFileAsync("systemctl", ["enable", "--now", SERVICE], { timeout: 20000 });
}

async function svcOff() {
  await execFileAsync("systemctl", ["stop", SERVICE], { timeout: 20000 });
}

async function svcRestart() {
  await execFileAsync("systemctl", ["restart", SERVICE], { timeout: 20000 });
}

function parseChoice(input: string) {
  const n = Number(String(input || "").trim());
  return Number.isFinite(n) ? n : 0;
}

function parsePort(input: string) {
  const p = Number(String(input || "").trim());
  if (!Number.isFinite(p) || p < 1 || p > 65535) return 0;
  return p;
}

function parseMbps(input: string) {
  const clean = String(input || "")
    .trim()
    .replace(/mbps|mb|m/gi, "");
  const n = Number(clean);
  if (!Number.isFinite(n) || n <= 0 || n > 10000) return 0;
  return n;
}

function parseGb(input: string) {
  const clean = String(input || "")
    .trim()
    .replace(/gb|g/gi, "");
  const n = Number(clean);
  if (!Number.isFinite(n) || n < 0 || n > 100000) return 0;
  return n;
}

function errDetail(e: any) {
  const s = String(e?.stderr || e?.stdout || e?.message || "ERROR").trim();
  return s.length ? s.slice(0, 220) : "ERROR";
}

async function getState() {
  const cfg = readCfg();
  const active = await svcIsActive();
  const installed = await svcIsEnabled();

  return {
    active,
    enabled: Boolean(cfg.enabled),
    installed,
    port: Number(cfg.port || 90),
    cfg,
  };
}

function stateLabel(state: { active: boolean; enabled: boolean }) {
  if (state.enabled && state.active) return "🟢 ON";
  if (!state.enabled && !state.active) return "🔴 OFF";
  if (state.enabled && !state.active) return "🟡 MARCADO ON / SERVICIO OFF";
  return "🟡 MARCADO OFF / SERVICIO ON";
}

function boolLabel(v: boolean) {
  return v ? "ON" : "OFF";
}

function formatBytes(n: number) {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2)} ${units[i]}`;
}

function getUserStatusText(username: string) {
  const users = readUsers();
  const state = readState();

  const plan = users[username] || {};
  const st = state.users?.[username];

  const used = Number(st?.usedBytes || 0);
  const quotaGb = Number(plan.quotaGb || 0);
  const quotaBytes = quotaGb > 0 ? quotaGb * GB : 0;
  const pct = quotaBytes > 0 ? Math.min(100, (used / quotaBytes) * 100) : 0;

  return (
    `Usuario: *${username}*\n` +
    `Velocidad: *${Number(plan.limitMbps || 2)} Mbps*\n` +
    `Quota: *${quotaGb > 0 ? `${quotaGb} GB` : "Sin cuota"}*\n` +
    `Consumido: *${formatBytes(used)}*\n` +
    `Uso: *${quotaGb > 0 ? `${pct.toFixed(1)}%` : "-"}*\n` +
    `IPs: *${(st?.ips || []).join(", ") || "-"}*\n` +
    `Estado cuota: *${st?.blockedByQuota ? "BLOQUEADO" : "OK"}*`
  );
}

function menuText(state: { active: boolean; enabled: boolean; cfg: LimitadorConfig; port: number }) {
  const st = stateLabel(state);
  const c = state.cfg;

  return (
    `Estado: *${st}*\n` +
    `Puerto: *${state.port}*\n` +
    `Global: *${c.global_mbps} Mbps*\n` +
    `Por IP: *${c.per_ip_mbps} Mbps*\n` +
    `Torrent: *${boolLabel(Boolean(c.torrent_block))}*\n` +
    `Quota GB: *${boolLabel(Boolean(c.quota_enabled))}*\n\n` +
    `Elegí una opción:\n` +
    `1) ${state.enabled ? "Desactivar (OFF)" : "Activar (ON)"}\n` +
    `2) Editar puerto\n` +
    `3) Reiniciar\n` +
    `4) Editar global Mbps\n` +
    `5) Editar Mbps por IP\n` +
    `6) Torrent ON/OFF\n` +
    `7) Quota ON/OFF\n` +
    `8) Set límite usuario\n` +
    `9) Set quota usuario\n` +
    `10) Reset consumo usuario\n` +
    `11) Estado usuario\n` +
    `12) Salir\n\n` +
    `✖️ Cancelar: *cancelar*`
  );
}

export default {
  command: ["limitador"],
  private: true,
  wizard: WZ_NAME,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = ids.ownerKey;
    if (!ownerKey) return;

    const db = openDb();
    try {
      clearWizard(db, ownerKey);

      if (!isAdmin(db, ids)) {
        return reply("⛔ Solo *admin* puede usar */limitador*.");
      }

      const state = await getState();
      setWizard(db, ownerKey, "MENU", {});

      return reply(msgBox("🛡️ LIMITADOR", menuText(state)));
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const ownerKey = ids.ownerKey;
    if (!ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();
    try {
      const wz = getWizard(db, ownerKey);
      if (!wz) return false;

      if (wz.updatedAt && now() - wz.updatedAt > WZ_TTL_MS) {
        clearWizard(db, ownerKey);
        await reply("⏳ Se venció el proceso. Volvé a ejecutar */limitador*.");
        return true;
      }

      if (isCancel(msg)) {
        clearWizard(db, ownerKey);
        await reply("✅ Operación cancelada.");
        return true;
      }

      if (!isAdmin(db, ids)) {
        clearWizard(db, ownerKey);
        await reply("⛔ Solo *admin* puede usar */limitador*.");
        return true;
      }

      const state = await getState();

      if (wz.step === "MENU") {
        const ch = parseChoice(msg);

        if (ch === 12) {
          clearWizard(db, ownerKey);
          await reply("✅ Listo.");
          return true;
        }

        if (ch === 1) {
          const action: Action = state.enabled ? "OFF" : "ON";
          setWizard(db, ownerKey, "CONFIRM", { action });

          await reply(
            msgBox(
              "✅ CONFIRMAR",
              `Estado actual: *${stateLabel(state)}*\nAcción: *${
                action === "ON" ? "ACTIVAR" : "DESACTIVAR"
              }*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 2) {
          setWizard(db, ownerKey, "PORT", {});
          await reply(
            msgBox(
              "🔧 EDITAR PUERTO",
              `Puerto actual: *${state.port}*\n\nEnviá el nuevo puerto (1-65535).\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 3) {
          if (!state.enabled) {
            setWizard(db, ownerKey, "MENU", {});
            await reply(
              msgBox(
                "⚠️ NO SE PUEDE",
                `El limitador está *OFF*.\nPrimero activalo con *1*.\n\n${menuText(state)}`
              )
            );
            return true;
          }

          setWizard(db, ownerKey, "CONFIRM", { action: "RESTART" });
          await reply(
            msgBox(
              "✅ CONFIRMAR",
              `Acción: *REINICIAR*\nEstado: *${stateLabel(state)}*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 4) {
          setWizard(db, ownerKey, "GLOBAL_MBPS", {});
          await reply(
            msgBox(
              "🌐 GLOBAL MBPS",
              `Actual: *${state.cfg.global_mbps} Mbps*\n\nEnviá el nuevo límite global.\nEj: *45*\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 5) {
          setWizard(db, ownerKey, "PER_IP_MBPS", {});
          await reply(
            msgBox(
              "👤 MBPS POR IP",
              `Actual: *${state.cfg.per_ip_mbps} Mbps*\n\nEnviá el nuevo límite por IP.\nEj: *2*\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 6) {
          setWizard(db, ownerKey, "CONFIRM", { action: "TOGGLE_TORRENT" });
          await reply(
            msgBox(
              "🎯 TORRENT",
              `Estado actual: *${boolLabel(Boolean(state.cfg.torrent_block))}*\n` +
                `Nuevo estado: *${boolLabel(!Boolean(state.cfg.torrent_block))}*\n\n` +
                `Respondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 7) {
          setWizard(db, ownerKey, "CONFIRM", { action: "TOGGLE_QUOTA" });
          await reply(
            msgBox(
              "📦 QUOTA",
              `Estado actual: *${boolLabel(Boolean(state.cfg.quota_enabled))}*\n` +
                `Nuevo estado: *${boolLabel(!Boolean(state.cfg.quota_enabled))}*\n\n` +
                `Respondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 8) {
          setWizard(db, ownerKey, "USER_NAME_LIMIT", {});
          await reply(
            msgBox(
              "👤 USUARIO",
              `Enviá el nombre del usuario para cambiar su *Mbps*.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 9) {
          setWizard(db, ownerKey, "USER_NAME_QUOTA", {});
          await reply(
            msgBox(
              "📦 USUARIO",
              `Enviá el nombre del usuario para cambiar su *quota GB*.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 10) {
          setWizard(db, ownerKey, "RESET_USER", {});
          await reply(
            msgBox(
              "♻️ RESET CONSUMO",
              `Enviá el nombre del usuario a resetear.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 11) {
          setWizard(db, ownerKey, "RESET_USER", { onlyStatus: true });
          await reply(
            msgBox(
              "📊 ESTADO USUARIO",
              `Enviá el nombre del usuario para ver su estado.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        await reply("❌ Opción inválida.");
        return true;
      }

      if (wz.step === "PORT") {
        const p = parsePort(msg);
        if (!p) {
          await reply("❌ Puerto inválido. Enviá un número entre 1 y 65535.");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", { action: "SET_PORT", port: p });
        await reply(
          msgBox(
            "✅ CONFIRMAR PUERTO",
            `Puerto actual: *${state.port}*\nNuevo puerto: *${p}*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
          )
        );
        return true;
      }

      if (wz.step === "GLOBAL_MBPS") {
        const n = parseMbps(msg);
        if (!n) {
          await reply("❌ Valor inválido. Ejemplo: *45*");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", { action: "SET_GLOBAL_MBPS", value: n });
        await reply(
          msgBox(
            "✅ CONFIRMAR GLOBAL",
            `Actual: *${state.cfg.global_mbps} Mbps*\nNuevo: *${n} Mbps*\n\nRespondé *SI* para confirmar.`
          )
        );
        return true;
      }

      if (wz.step === "PER_IP_MBPS") {
        const n = parseMbps(msg);
        if (!n) {
          await reply("❌ Valor inválido. Ejemplo: *2*");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", { action: "SET_PER_IP_MBPS", value: n });
        await reply(
          msgBox(
            "✅ CONFIRMAR MBPS/IP",
            `Actual: *${state.cfg.per_ip_mbps} Mbps*\nNuevo: *${n} Mbps*\n\nRespondé *SI* para confirmar.`
          )
        );
        return true;
      }

      if (wz.step === "USER_NAME_LIMIT") {
        const username = msg;
        setWizard(db, ownerKey, "USER_LIMIT_MBPS", { username });
        await reply(
          msgBox(
            "⚡ LÍMITE USUARIO",
            `Usuario: *${username}*\n\nEnviá el nuevo límite en Mbps.\nEj: *2*\n✖️ Cancelar: *cancelar*`
          )
        );
        return true;
      }

      if (wz.step === "USER_LIMIT_MBPS") {
        const n = parseMbps(msg);
        if (!n) {
          await reply("❌ Valor inválido. Ejemplo: *2*");
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        if (!username) {
          clearWizard(db, ownerKey);
          await reply("⚠️ Error interno. Volvé a ejecutar */limitador*.");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", {
          action: "SET_USER_LIMIT",
          username,
          value: n,
        });

        await reply(
          msgBox(
            "✅ CONFIRMAR USUARIO",
            `Usuario: *${username}*\nNuevo límite: *${n} Mbps*\n\nRespondé *SI* para confirmar.`
          )
        );
        return true;
      }

      if (wz.step === "USER_NAME_QUOTA") {
        const username = msg;
        setWizard(db, ownerKey, "USER_QUOTA_GB", { username });
        await reply(
          msgBox(
            "📦 QUOTA USUARIO",
            `Usuario: *${username}*\n\nEnviá la cuota en GB.\nEj: *50*\n✖️ Cancelar: *cancelar*`
          )
        );
        return true;
      }

      if (wz.step === "USER_QUOTA_GB") {
        const n = parseGb(msg);
        if (!n) {
          await reply("❌ Valor inválido. Ejemplo: *50*");
          return true;
        }

        const username = String(wz.data?.username || "").trim();
        if (!username) {
          clearWizard(db, ownerKey);
          await reply("⚠️ Error interno. Volvé a ejecutar */limitador*.");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", {
          action: "SET_USER_QUOTA",
          username,
          value: n,
        });

        await reply(
          msgBox(
            "✅ CONFIRMAR QUOTA",
            `Usuario: *${username}*\nNueva quota: *${n} GB*\n\nRespondé *SI* para confirmar.`
          )
        );
        return true;
      }

      if (wz.step === "RESET_USER") {
        const username = msg.trim();
        if (!username) {
          await reply("❌ Usuario inválido.");
          return true;
        }

        if (wz.data?.onlyStatus) {
          clearWizard(db, ownerKey);
          await reply(msgBox("📊 ESTADO", getUserStatusText(username)));
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", {
          action: "RESET_USER_USAGE",
          username,
        });

        await reply(
          msgBox(
            "✅ CONFIRMAR RESET",
            `Usuario: *${username}*\nSe va a resetear su consumo.\n\nRespondé *SI* para confirmar.`
          )
        );
        return true;
      }

      if (wz.step === "CONFIRM") {
        if (!isYes(msg)) {
          await reply("🟡 Respondé *SI* para confirmar o *cancelar* para salir.");
          return true;
        }

        const action = String(wz.data?.action || "") as Action;

        try {
          if (action === "ON") {
            const cfg = readCfg();
            cfg.enabled = true;
            writeCfg(cfg);
            await svcOn();
            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(msgBox("✅ LIMITADOR", `Estado: *${stateLabel(st)}*\nPuerto: *${st.port}*`));
            return true;
          }

          if (action === "OFF") {
            const cfg = readCfg();
            cfg.enabled = false;
            writeCfg(cfg);
            await svcOff();
            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(msgBox("🛑 LIMITADOR", `Estado: *${stateLabel(st)}*\nPuerto: *${st.port}*`));
            return true;
          }

          if (action === "RESTART") {
            const cfg = readCfg();
            cfg.enabled = true;
            writeCfg(cfg);
            await svcRestart();
            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(msgBox("🔁 LIMITADOR", `Reiniciado.\nEstado: *${stateLabel(st)}*\nPuerto: *${st.port}*`));
            return true;
          }

          if (action === "SET_PORT") {
            const p = Number(wz.data?.port || 0);
            const cfg = readCfg();
            cfg.port = p;
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            const st = await getState();
            await reply(msgBox("✅ PUERTO ACTUALIZADO", `Nuevo puerto: *${p}*\nEstado: *${stateLabel(st)}*`));
            return true;
          }

          if (action === "SET_GLOBAL_MBPS") {
            const value = Number(wz.data?.value || 0);
            const cfg = readCfg();
            cfg.global_mbps = value;
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            await reply(msgBox("✅ GLOBAL ACTUALIZADO", `Nuevo global: *${value} Mbps*`));
            return true;
          }

          if (action === "SET_PER_IP_MBPS") {
            const value = Number(wz.data?.value || 0);
            const cfg = readCfg();
            cfg.per_ip_mbps = value;
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            await reply(msgBox("✅ MBPS/IP ACTUALIZADO", `Nuevo límite por IP: *${value} Mbps*`));
            return true;
          }

          if (action === "TOGGLE_TORRENT") {
            const cfg = readCfg();
            cfg.torrent_block = !Boolean(cfg.torrent_block);
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            await reply(msgBox("🎯 TORRENT", `Nuevo estado: *${boolLabel(Boolean(cfg.torrent_block))}*`));
            return true;
          }

          if (action === "TOGGLE_QUOTA") {
            const cfg = readCfg();
            cfg.quota_enabled = !Boolean(cfg.quota_enabled);
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            await reply(msgBox("📦 QUOTA", `Nuevo estado: *${boolLabel(Boolean(cfg.quota_enabled))}*`));
            return true;
          }

          if (action === "SET_USER_LIMIT") {
            const username = String(wz.data?.username || "").trim();
            const value = Number(wz.data?.value || 0);

            const users = readUsers();
            users[username] = {
              ...(users[username] || {}),
              enabled: users[username]?.enabled !== false,
              limitMbps: value,
            };
            writeUsers(users);

            if (readCfg().enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);
            await reply(msgBox("✅ USUARIO ACTUALIZADO", `Usuario: *${username}*\nLímite: *${value} Mbps*`));
            return true;
          }

          if (action === "SET_USER_QUOTA") {
            const username = String(wz.data?.username || "").trim();
            const value = Number(wz.data?.value || 0);

            const users = readUsers();
            users[username] = {
              ...(users[username] || {}),
              enabled: users[username]?.enabled !== false,
              quotaGb: value,
            };
            writeUsers(users);

            clearWizard(db, ownerKey);
            await reply(msgBox("✅ QUOTA ACTUALIZADA", `Usuario: *${username}*\nQuota: *${value} GB*`));
            return true;
          }

          if (action === "RESET_USER_USAGE") {
            const username = String(wz.data?.username || "").trim();
            const stateData = readState();

            if (!stateData.users[username]) {
              stateData.users[username] = {
                usedBytes: 0,
                lockedUntil: 0,
                blockedByQuota: false,
                blockedReason: "",
                lastSeen: 0,
                ips: [],
              };
            } else {
              stateData.users[username].usedBytes = 0;
              stateData.users[username].blockedByQuota = false;
              stateData.users[username].blockedReason = "";
              stateData.users[username].lockedUntil = 0;
            }

            writeState(stateData);

            clearWizard(db, ownerKey);
            await reply(msgBox("♻️ CONSUMO RESETEADO", `Usuario: *${username}*`));
            return true;
          }

          clearWizard(db, ownerKey);
          await reply("⚠️ Acción inválida. Volvé a ejecutar */limitador*.");
          return true;
        } catch (e: any) {
          clearWizard(db, ownerKey);
          await reply(`⚠️ Error aplicando acción.\nDetalle: \`${errDetail(e)}\``);
          return true;
        }
      }

      clearWizard(db, ownerKey);
      return true;
    } finally {
      db.close();
    }
  },
};
