import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CFG_PATH = path.resolve("data/limitador.json");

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

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function nowAR() {
  try {
    return new Date().toLocaleString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
    });
  } catch {
    return new Date().toLocaleString();
  }
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function card(user: string, used: number, limit: number) {
  const status = used > limit ? "⛔ Excedido" : "✅ OK";

  return (
    `╭──────────────╮\n` +
    `👤 Usuario: *${user}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `📶 *${used}/${limit}*  ${status}\n` +
    `╰──────────────╯`
  );
}

function infoCard(label: string, value: string) {
  return (
    `╭──────────────╮\n` +
    `${label}\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `${value}\n` +
    `╰──────────────╯`
  );
}

function shQuote(s: string) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function readCfg(): any {
  try {
    if (!fs.existsSync(CFG_PATH)) return {};
    return JSON.parse(fs.readFileSync(CFG_PATH, "utf8") || "{}");
  } catch {
    return {};
  }
}

function getPortFromCfg(): number {
  const cfg = readCfg();
  const p = Number(cfg?.port || 90);
  if (!Number.isFinite(p) || p < 1 || p > 65535) return 90;
  return p;
}

/**
 * ✅ SOLO revendedor activo por LID
 * - exige ids.lid
 * - active=1
 * - no expirado
 */
function isActiveResellerByLid(db: any, lid: string | null) {
  if (!lid) return false;

  const row = db.prepare(`
    SELECT 1
    FROM resellers
    WHERE jid=?
      AND IFNULL(active,1)=1
      AND expires_at > ?
    LIMIT 1
  `).get(lid, Date.now());

  return !!row;
}

/**
 * Cuenta SOLO dropbear, ignora python2 y separa conexiones sin log.
 */
async function getOnlineUsers(port: number) {
  const cmd = `
PORT=${port}

ss -tnpH state established "( sport = :$PORT or dport = :$PORT )" 2>/dev/null \\
| grep 'users:(("dropbear"' \\
| sed -n 's/.*pid=\\([0-9][0-9]*\\).*/\\1/p' \\
| sort -u \\
| while read -r pid; do
  user="$(journalctl -u dropbear --no-pager --since '24 hours ago' \\
    | grep -F "dropbear[$pid]" \\
    | grep -F "Password auth succeeded for" \\
    | tail -n 1 \\
    | sed -n "s/.*Password auth succeeded for '\\([^']\\+\\)'.*/\\1/p")"

  [ -z "$user" ] && user="(sin-log)"
  echo "$user"
done | sort | uniq -c | sort -nr
`.trim();

  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout: 20000,
    maxBuffer: 4 * 1024 * 1024,
  });

  const counts = new Map<string, number>();
  let unresolved = 0;

  for (const line of String(stdout || "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) continue;

    const count = Number(m[1]);
    const user = String(m[2] || "").trim();

    if (!Number.isFinite(count) || count <= 0 || !user) continue;

    if (user === "(sin-log)") {
      unresolved += count;
      continue;
    }

    counts.set(user, count);
  }

  return { counts, unresolved };
}

/** Límite real desde GECOS */
async function getUserLimits(users: string[]) {
  const out = new Map<string, number>();

  const uniq = Array.from(new Set(users.filter(Boolean)));
  if (!uniq.length) return out;

  const args = uniq.map((u) => shQuote(u)).join(" ");

  const cmd = `getent passwd ${args} 2>/dev/null | awk -F: '{print $1 "|" $5}'`;

  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout: 12000,
    maxBuffer: 512 * 1024,
  });

  for (const ln of String(stdout || "").split("\n")) {
    if (!ln) continue;

    const [user, gecos = ""] = ln.split("|");
    if (!user) continue;

    const m = String(gecos).trim().match(/^\s*([0-9]{1,4})\s*(,|$)/);

    if (m) out.set(user, Number(m[1]));
    else out.set(user, 1);
  }

  for (const u of uniq) {
    if (!out.has(u)) out.set(u, 1);
  }

  return out;
}

/** manda todo aunque sea en muchos mensajes */
async function sendChunked(
  reply: (t: string) => Promise<any>,
  title: string,
  header: string,
  cards: string[]
) {
  const MAX = 3500;
  const footer = `\n\n🕒 ${nowAR()}`;

  let buf = header.trim();

  for (const c of cards) {
    const next = (buf ? buf + "\n\n" : "") + c;

    if ((next + footer).length > MAX) {
      await reply(box(title, buf + footer));
      buf = c;
    } else {
      buf = next;
    }
  }

  if (buf.trim()) {
    await reply(box(title, buf + footer));
  }
}

export default {
  command: ["online"],
  private: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);

    const db = openDb();
    try {
      // ✅ SOLO LID de revendedor
      if (!ids.lid) {
        await reply("⛔ Este comando requiere que el revendedor use su *LID*.");
        return;
      }

      if (!isActiveResellerByLid(db, ids.lid)) {
        await reply("⛔ Comando solo para *revendedores activos*.");
        return;
      }

      // ✅ SOLO usuarios ligados a SU LID
      const users = db
        .prepare(
          `
          SELECT username
          FROM user_owners
          WHERE owner_jid=?
          ORDER BY username COLLATE NOCASE ASC
          `
        )
        .all(ids.lid)
        .map((r: any) => String(r.username || "").trim())
        .filter(Boolean);

      if (!users.length) {
        await reply(
          box(
            "🟢 ONLINE",
            "No tenés usuarios ligados a tu cuenta.\n\nCreá uno con:\n*/planes*"
          )
        );
        return;
      }

      const port = getPortFromCfg();
      const { counts, unresolved } = await getOnlineUsers(port);
      const limits = await getUserLimits(users);

      const cards: string[] = [];
      let totalConn = 0;
      let onlineUsers = 0;

      for (const user of users) {
        const used = counts.get(user) || 0;
        const limit = limits.get(user) || 1;

        if (used > 0) onlineUsers++;
        totalConn += used;

        cards.push(card(user, used, limit));
      }

      if (onlineUsers === 0 && totalConn === 0) {
        await reply(
          box(
            "🟢 ONLINE",
            `👥 Usuarios: *0/${users.length}*\n` +
            `🔗 Conexiones: *0*\n\n` +
            `— Ninguno de tus usuarios está conectado ahora`
          )
        );
        return;
      }

      const header =
        `👥 Usuarios: *${onlineUsers}/${users.length}*\n` +
        `🔗 Conexiones: *${totalConn}*`;

      if (unresolved > 0) {
        cards.push(
          infoCard("⚠️ Conexiones sin log", `No resueltas: *${unresolved}*`)
        );
      }

      await sendChunked(reply, "🟢 ONLINE", header, cards);
    } catch (e: any) {
      const err = String(e?.stderr || e?.message || "ERROR").slice(0, 220);
      await reply(`⚠️ Error leyendo online\n\`${err}\``);
    } finally {
      db.close();
    }
  },
};
