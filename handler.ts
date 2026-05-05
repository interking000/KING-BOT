// /root/KING-BOT/handler.ts
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import chalk from "chalk";
import Database from "better-sqlite3";

// ✅ IA (Gemini)
import { kingbotGenerate } from "./lib/kingbot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginsFolder = path.join(__dirname, "plugins");

/* ===========================
   Plugin discovery (recursivo)
=========================== */

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];

  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...listFilesRecursive(p));
    else if (ent.isFile()) out.push(p);
  }

  return out;
}

function isPluginFile(p: string) {
  const base = path.basename(p);
  if (base.startsWith("_")) return false;
  return p.endsWith(".js") || p.endsWith(".ts");
}

function preferJsOverTs(files: string[]): string[] {
  const seen = new Map<string, string>();

  for (const f of files) {
    const ext = path.extname(f);
    const key = f.slice(0, -ext.length);

    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, f);
      continue;
    }

    if (prev.endsWith(".ts") && f.endsWith(".js")) seen.set(key, f);
  }

  return Array.from(seen.values());
}

const discovered = preferJsOverTs(
  listFilesRecursive(pluginsFolder).filter(isPluginFile)
);

const plugins: any[] = [];
const wizardPlugins: any[] = [];
const passivePlugins: any[] = [];

/* ===========================
   DB helper (wizard lock)
=========================== */

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WIZARD_TTL_MS = 10 * 60 * 1000;

type WizardRow = {
  sender: string;
  name: string;
  step: string;
  data_json: string;
  updated_at: number;
} | null;

function normalizeSender(sender: string) {
  return String(sender || "").replace(/:\d+@/, "@").trim();
}

function getActiveWizard(senderRaw: string): WizardRow {
  const sender = normalizeSender(senderRaw);

  try {
    const db = new Database(DB_PATH);
    const row = db
      .prepare(
        "SELECT sender,name,step,data_json,updated_at FROM wizards WHERE sender=? ORDER BY updated_at DESC LIMIT 1"
      )
      .get(sender) as any;
    db.close();

    if (!row) return null;

    const updated = Number(row.updated_at || 0);
    if (!updated) return null;
    if (Date.now() - updated > WIZARD_TTL_MS) return null;

    return {
      sender,
      name: String(row.name || ""),
      step: String(row.step || ""),
      data_json: String(row.data_json || "{}"),
      updated_at: updated,
    };
  } catch {
    return null;
  }
}

function hasActiveWizard(sender: string): boolean {
  return !!getActiveWizard(sender);
}

function clearAllWizards(senderRaw: string) {
  const sender = normalizeSender(senderRaw);
  try {
    const db = new Database(DB_PATH);
    db.prepare("DELETE FROM wizards WHERE sender=?").run(sender);
    db.close();
  } catch {}
}

/* ===========================
   Cargar plugins
=========================== */

for (const filePath of discovered) {
  const importPath = pathToFileURL(filePath).href;
  const rel = path.relative(pluginsFolder, filePath);

  try {
    const mod = await import(importPath);
    const plugin = mod?.default;

    if (plugin && typeof plugin.run === "function") {
      if (Array.isArray(plugin.command) && plugin.command.length === 0) {
        passivePlugins.push(plugin);
      } else if (plugin.command) {
        plugins.push(plugin);
        if (plugin?.wizard && typeof plugin?.onText === "function") {
          wizardPlugins.push(plugin);
        }
      }

      console.log(chalk.green(`✅ Plugin cargado: ${rel}`));
    } else {
      console.log(chalk.yellow(`⚠️ Ignorado (sin run): ${rel}`));
    }
  } catch (err: any) {
    console.error(
      chalk.red(`❌ Error cargando plugin ${rel}:`),
      err?.message || err
    );
  }
}

/* ===========================
   Utils
=========================== */

function unwrapMessage(m: any) {
  return (
    m?.message?.ephemeralMessage?.message ||
    m?.message?.viewOnceMessage?.message ||
    m?.message?.viewOnceMessageV2?.message ||
    m?.message?.documentWithCaptionMessage?.message ||
    m?.message
  );
}

function normalizeText(s: string) {
  return String(s || "")
    .replace(/\u200e|\u200f|\u202a|\u202b|\u202c|\u202d|\u202e/g, "")
    .trim();
}

function getTextFromMsg(m: any): string {
  const mc = unwrapMessage(m);
  if (!mc) return "";

  return normalizeText(
    mc.conversation ||
      mc.extendedTextMessage?.text ||
      mc.imageMessage?.caption ||
      mc.videoMessage?.caption ||
      ""
  );
}

/* NUEVO: detectar archivos */
function hasMediaMsg(m: any): boolean {
  const mc = unwrapMessage(m);
  if (!mc) return false;

  return !!(
    mc.documentMessage ||
    mc.imageMessage ||
    mc.videoMessage ||
    mc.audioMessage ||
    mc.stickerMessage
  );
}

/* ===========================
   Wizards
=========================== */

async function dispatchWizardText(conn: any, m: any, text: string) {
  const wz = getActiveWizard(m.sender);
  if (!wz) return false;

  const wzName = wz.name.toLowerCase();

  const plugin = wizardPlugins.find((p) => {
    const wizardName =
      String(p.wizardName || p.wizard_name || "").trim().toLowerCase();

    if (wizardName) return wizardName === wzName;

    const cmd = p.command;
    if (!cmd) return false;

    if (cmd instanceof RegExp) return cmd.test(wzName);
    if (typeof cmd === "string") return cmd.toLowerCase() === wzName;
    if (Array.isArray(cmd))
      return cmd.map((c: string) => c.toLowerCase()).includes(wzName);

    return false;
  });

  if (!plugin) {
    clearAllWizards(m.sender);
    return false;
  }

  try {
    const handled = await plugin.onText({ conn, m, text });
    return handled === true;
  } catch (e: any) {
    console.error(chalk.red(`❌ Wizard error (${wz.name}):`), e?.message || e);
    return false;
  }
}

/* ===========================
   IA
=========================== */

const lastAiAt = new Map<string, number>();
const AI_MIN_GAP_MS = 1200;

function canAiReply(chatId: string) {
  const t = Date.now();
  const last = lastAiAt.get(chatId) || 0;
  if (t - last < AI_MIN_GAP_MS) return false;
  lastAiAt.set(chatId, t);
  return true;
}

function safeTrimOut(s: string) {
  return String(s || "").replace(/\u0000/g, "").trim().slice(0, 1800);
}

async function replyWithAI(conn: any, m: any, userText: string) {
  const chatId = m.key?.remoteJid || "";
  if (!chatId) return;
  if (!canAiReply(chatId)) return;

  if (/^\d{1,6}$/.test(userText.trim())) return;

  try {
    const out = await kingbotGenerate(normalizeSender(m.sender), userText);
    const msg = safeTrimOut(out);
    if (!msg) return;
    return m.reply(msg);
  } catch {
    return m.reply("⚠️ IA no disponible ahora.");
  }
}

/* ===========================
   NUEVO: match comando
=========================== */

function pluginMatchesCommand(plugin: any, command: string) {
  let match = false;

  if (plugin.command instanceof RegExp) {
    match = plugin.command.test(command);
  } else if (typeof plugin.command === "string") {
    match = plugin.command.toLowerCase() === command;
  } else if (Array.isArray(plugin.command)) {
    match = plugin.command.map((c: string) => c.toLowerCase()).includes(command);
  }

  return match;
}

/* ===========================
   NUEVO: ejecutar comando interno
   sin import circular
=========================== */

(globalThis as any).__KINGBOT_EXECUTE_COMMAND__ = async function (
  commandName: string,
  ctx: {
    conn: any;
    m: any;
    args?: string[];
    usedPrefix?: string;
    command?: string;
  }
) {
  const { conn, m } = ctx;
  const args = Array.isArray(ctx.args) ? ctx.args : [];
  const usedPrefix = ctx.usedPrefix || "/";
  const command = String(commandName || "").trim().toLowerCase();

  if (!command) {
    throw new Error("Comando vacío");
  }

  for (const plugin of plugins) {
    if (!pluginMatchesCommand(plugin, command)) continue;

    if (plugin.private && m.isGroup) {
      m.reply("❌ Solo en privado.");
      return true;
    }

    await plugin.run({
      conn,
      m,
      args,
      usedPrefix,
      command,
    });

    return true;
  }

  throw new Error(`Comando no encontrado: ${commandName}`);
};

/* ===========================
   MAIN
=========================== */

export async function handleMessage(conn: any, m: any) {
  const chatId = m.key?.remoteJid || "";
  if (!chatId) return;

  m.isGroup = chatId.endsWith("@g.us");

  m.sender = m.key?.participant || chatId;
  if (m.key?.fromMe) m.sender = conn.user?.id || m.sender;
  m.sender = normalizeSender(m.sender);

  m.reply = (text: string) => conn.sendMessage(chatId, { text }, { quoted: m });

  const text = getTextFromMsg(m);
  const hasMedia = hasMediaMsg(m);

  // 🔧 CAMBIO: permitir archivos sin texto
  if (!text && !hasMedia) return;

  if (m.isGroup) return;

  for (const p of passivePlugins) {
    try {
      await p.run({ conn, m, text });
    } catch (e: any) {
      console.error(
        chalk.red(`❌ Passive plugin error (${p?.name || "anon"}):`),
        e?.message || e
      );
    }
  }

  const prefixes = ["/", "!", "."];
  const usedPrefix = prefixes.find((p) => text.startsWith(p)) || "";

  // SIN PREFIJO
  if (!usedPrefix) {
    const handled = await dispatchWizardText(conn, m, text || "");
    if (handled) return;

    if (hasActiveWizard(m.sender)) return;

    if (text) await replyWithAI(conn, m, text);
    return;
  }

  // CON PREFIJO
  const withoutPrefix = text.slice(usedPrefix.length).trim();
  const [cmdRaw, ...rest] = withoutPrefix.split(/\s+/);
  const command = (cmdRaw || "").toLowerCase();
  const args = rest;

  const wz = getActiveWizard(m.sender);
  if (wz && wz.name && wz.name.toLowerCase() !== command) {
    clearAllWizards(m.sender);
  }

  for (const plugin of plugins) {
    let match = false;

    if (plugin.command instanceof RegExp) match = plugin.command.test(command);
    else if (typeof plugin.command === "string")
      match = plugin.command.toLowerCase() === command;
    else if (Array.isArray(plugin.command))
      match = plugin.command.map((c: string) => c.toLowerCase()).includes(command);

    if (!match) continue;

    if (plugin.private && m.isGroup) {
      m.reply("❌ Solo en privado.");
      return;
    }

    try {
      await plugin.run({ conn, m, args, usedPrefix, command });
    } catch (err: any) {
      console.error(
        chalk.red(`❌ Error en comando ${command}:`),
        err?.message || err
      );
      m.reply("❌ Error ejecutando el comando.");
    }
    return;
  }
}
