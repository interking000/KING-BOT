import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CFG_PATH = path.resolve("data/torrent.json");
const STATE_PATH = path.resolve("data/torrent_state.json");
const SERVICE = "kingbot-torrent";

const WZ_NAME = "torrent";
const WZ_TTL_MS = 7 * 60 * 1000;

type Step = "MENU" | "LIMIT" | "PORT" | "CONFIRM";
type Action = "ON" | "OFF" | "RESTART" | "SET_LIMIT" | "SET_PORT";

type TorrentConfig = {
  enabled: boolean;
  port: number;
  loop_iface: string;
  torrent_block: boolean;
  per_user_mbps: number;
  log_sec: number;
  journal_since: string;
};

type TorrentState = {
  startedAt: number;
  lastApplyAt: number;
  torrentBlock: boolean;
  perUserMbps: number;
  loopIface: string;
  port: number;
  activeUsers: string[];
  activePeerPorts: number[];
};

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

function defaultCfg(): TorrentConfig {
  return {
    enabled: true,
    port: 90,
    loop_iface: "lo",
    torrent_block: true,
    per_user_mbps: 2.5,
    log_sec: 15,
    journal_since: "2 hours ago",
  };
}

function readJSON<T>(file: string, def: T): T {
  try {
    if (!fs.existsSync(file)) return def;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8") || "{}");
    if (parsed === null || parsed === undefined) return def;
    return parsed as T;
  } catch {
    return def;
  }
}

function writeJSON(file: string, data: any) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}

function readCfg(): TorrentConfig {
  return {
    ...defaultCfg(),
    ...readJSON<Partial<TorrentConfig>>(CFG_PATH, {}),
  };
}

function writeCfg(cfg: Partial<TorrentConfig>) {
  const merged = {
    ...defaultCfg(),
    ...(cfg || {}),
  };
  writeJSON(CFG_PATH, merged);
}

function readState(): TorrentState {
  return readJSON<TorrentState>(STATE_PATH, {
    startedAt: 0,
    lastApplyAt: 0,
    torrentBlock: true,
    perUserMbps: 2.5,
    loopIface: "lo",
    port: 90,
    activeUsers: [],
    activePeerPorts: [],
  });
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
    .replace(/mbps|mbit|mb|m/gi, "");
  const n = Number(clean);
  if (!Number.isFinite(n) || n <= 0 || n > 10000) return 0;
  return n;
}

function errDetail(e: any) {
  const s = String(e?.stderr || e?.stdout || e?.message || "ERROR").trim();
  return s.length ? s.slice(0, 220) : "ERROR";
}

function stateLabel(state: { active: boolean; enabled: boolean }) {
  if (state.enabled && state.active) return "🟢 ACTIVADO";
  if (!state.enabled && !state.active) return "🔴 DESACTIVADO";
  if (state.enabled && !state.active) return "🟡 MARCADO ON / SERVICIO OFF";
  return "🟡 MARCADO OFF / SERVICIO ON";
}

function usersText(users: string[]) {
  if (!users || users.length === 0) return "-";
  return users.slice(0, 10).join(", ");
}

async function getState() {
  const cfg = readCfg();
  const state = readState();
  const active = await svcIsActive();
  const installed = await svcIsEnabled();

  return {
    active,
    enabled: Boolean(cfg.enabled),
    installed,
    cfg,
    state,
  };
}

function menuText(state: {
  active: boolean;
  enabled: boolean;
  cfg: TorrentConfig;
  state: TorrentState;
}) {
  const st = stateLabel(state);
  const c = state.cfg;
  const s = state.state;

  return (
    `Estado: *${st}*\n` +
    `Puerto: *${c.port}*\n` +
    `Límite por usuario: *${c.per_user_mbps} Mbps*\n` +
    `Usuarios activos: *${(s.activeUsers || []).length}*\n` +
    `*Torrent*\n` +
    `Limitar usuario por mbps mejora el rendimiento de vps\n\n` +
    `Elegí una opción:\n` +
    `1) Editar límites\n` +
    `2) Editar puerto\n` +
    `3) Reiniciarlo\n` +
    `4) Estado\n\n` +
    `${state.enabled ? `5) Desactivar torrent\n` : `5) Activar torrent\n`}\n` +
    `✖️ Cancelar: *cancelar*`
  );
}

export default {
  command: ["torrent", "mb"],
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
        return reply("⛔ Solo *admin* puede usar */torrent* o */mb*.");
      }

      const state = await getState();
      setWizard(db, ownerKey, "MENU", {});

      return reply(msgBox("🌐 TORRENT", menuText(state)));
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
        await reply("⏳ Se venció el proceso. Volvé a ejecutar */torrent* o */mb*.");
        return true;
      }

      if (isCancel(msg)) {
        clearWizard(db, ownerKey);
        await reply("✅ Operación cancelada.");
        return true;
      }

      if (!isAdmin(db, ids)) {
        clearWizard(db, ownerKey);
        await reply("⛔ Solo *admin* puede usar */torrent* o */mb*.");
        return true;
      }

      const state = await getState();

      if (wz.step === "MENU") {
        const ch = parseChoice(msg);

        if (ch === 1) {
          setWizard(db, ownerKey, "LIMIT", {});
          await reply(
            msgBox(
              "✏️ EDITAR LÍMITES",
              `Límite actual: *${state.cfg.per_user_mbps} Mbps*\n\nEnviá el nuevo límite por usuario.\nEjemplo: *2.5*\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 2) {
          setWizard(db, ownerKey, "PORT", {});
          await reply(
            msgBox(
              "🔧 EDITAR PUERTO",
              `Puerto actual: *${state.cfg.port}*\n\nEnviá el nuevo puerto (1-65535).\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 3) {
          setWizard(db, ownerKey, "CONFIRM", { action: "RESTART" });
          await reply(
            msgBox(
              "🔁 REINICIAR",
              `Estado actual: *${stateLabel(state)}*\n\nRespondé *SI* para reiniciar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        if (ch === 4) {
          clearWizard(db, ownerKey);
          await reply(msgBox("📊 ESTADO TORRENT", menuText(state)));
          return true;
        }

        if (ch === 5) {
          const action: Action = state.enabled ? "OFF" : "ON";
          setWizard(db, ownerKey, "CONFIRM", { action });

          await reply(
            msgBox(
              state.enabled ? "🛑 DESACTIVAR" : "✅ ACTIVAR",
              `Estado actual: *${stateLabel(state)}*\nAcción: *${
                action === "ON" ? "ACTIVAR TORRENT" : "DESACTIVAR TORRENT"
              }*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
            )
          );
          return true;
        }

        await reply("❌ Opción inválida. Mandá 1, 2, 3, 4 o 5.");
        return true;
      }

      if (wz.step === "LIMIT") {
        const n = parseMbps(msg);
        if (!n) {
          await reply("❌ Valor inválido. Ejemplo: *2.5*");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", {
          action: "SET_LIMIT",
          value: n,
        });

        await reply(
          msgBox(
            "✅ CONFIRMAR LÍMITE",
            `Actual: *${state.cfg.per_user_mbps} Mbps*\nNuevo: *${n} Mbps*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
          )
        );
        return true;
      }

      if (wz.step === "PORT") {
        const p = parsePort(msg);
        if (!p) {
          await reply("❌ Puerto inválido. Enviá un número entre 1 y 65535.");
          return true;
        }

        setWizard(db, ownerKey, "CONFIRM", {
          action: "SET_PORT",
          port: p,
        });

        await reply(
          msgBox(
            "✅ CONFIRMAR PUERTO",
            `Puerto actual: *${state.cfg.port}*\nNuevo puerto: *${p}*\n\nRespondé *SI* para confirmar.\n✖️ Cancelar: *cancelar*`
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
            await reply(
              msgBox(
                "✅ TORRENT ACTIVADO",
                `Estado: *${stateLabel(st)}*\nPuerto: *${st.cfg.port}*\nLímite por usuario: *${st.cfg.per_user_mbps} Mbps*`
              )
            );
            return true;
          }

          if (action === "OFF") {
            const cfg = readCfg();
            cfg.enabled = false;
            writeCfg(cfg);

            await svcOff();
            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(
              msgBox(
                "🛑 TORRENT DESACTIVADO",
                `Estado: *${stateLabel(st)}*\nPuerto: *${st.cfg.port}*`
              )
            );
            return true;
          }

          if (action === "RESTART") {
            const cfg = readCfg();
            cfg.enabled = true;
            writeCfg(cfg);

            await svcRestart();
            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(
              msgBox(
                "🔁 TORRENT REINICIADO",
                `Estado: *${stateLabel(st)}*\nPuerto: *${st.cfg.port}*\nLímite por usuario: *${st.cfg.per_user_mbps} Mbps*`
              )
            );
            return true;
          }

          if (action === "SET_LIMIT") {
            const value = Number(wz.data?.value || 0);
            if (!value) {
              clearWizard(db, ownerKey);
              await reply("⚠️ Error interno (limit). Volvé a ejecutar */torrent*.");
              return true;
            }

            const cfg = readCfg();
            cfg.per_user_mbps = value;
            writeCfg(cfg);

            if (cfg.enabled) {
              try {
                await svcRestart();
              } catch {}
            }

            clearWizard(db, ownerKey);

            const st = await getState();
            await reply(
              msgBox(
                "✅ LÍMITE ACTUALIZADO",
                `Nuevo límite por usuario: *${value} Mbps*\nEstado: *${stateLabel(st)}*`
              )
            );
            return true;
          }

          if (action === "SET_PORT") {
            const p = Number(wz.data?.port || 0);
            if (!p) {
              clearWizard(db, ownerKey);
              await reply("⚠️ Error interno (port). Volvé a ejecutar */torrent*.");
              return true;
            }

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
            await reply(
              msgBox(
                "✅ PUERTO ACTUALIZADO",
                `Nuevo puerto: *${p}*\nEstado: *${stateLabel(st)}*`
              )
            );
            return true;
          }

          clearWizard(db, ownerKey);
          await reply("⚠️ Acción inválida. Volvé a ejecutar */torrent*.");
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
