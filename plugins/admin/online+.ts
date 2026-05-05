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
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid].map(normalize).filter(Boolean);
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
    return new Date().toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
  } catch {
    return new Date().toLocaleString();
  }
}

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function userCard(user: string, used: number, limit: number) {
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

/** Admins desde tu tabla admins */
function isAdmin(db: any, ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];
  for (const k of keys) {
    const r = db.prepare("SELECT 1 FROM admins WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1").get(k);
    if (r) return true;
  }
  return false;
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

function shQuote(s: string) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/**
 * Cuenta SOLO dropbear, ignora python2 y separa conexiones sin log.
 */
async function getCountsUsingYourPipeline(
  port: number
): Promise<{ counts: Map<string, number>; unresolved: number }> {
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
  done \\
| sort | uniq -c | sort -nr
`.trim();

  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout: 20000,
    maxBuffer: 8 * 1024 * 1024,
  });

  const counts = new Map<string, number>();
  let unresolved = 0;

  for (const ln of String(stdout || "").split("\n")) {
    const line = ln.trim();
    if (!line) continue;

    const m = line.match(/^(\d+)\s+(.+)$/);
    if (!m) continue;

    const n = Number(m[1]);
    const user = String(m[2] || "").trim();

    if (!Number.isFinite(n) || n <= 0 || !user) continue;

    if (user === "(sin-log)") {
      unresolved += n;
      continue;
    }

    counts.set(user, n);
  }

  return { counts, unresolved };
}

/** Límite real desde GECOS: "10,1234" => 10 ; default 1 */
async function getUserLimitsFromGecos(users: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const uniq = Array.from(new Set(users.filter(Boolean)));

  if (uniq.length === 0) return out;

  const args = uniq.map(shQuote).join(" ");
  const cmd = `getent passwd ${args} 2>/dev/null | awk -F: '{print $1 "|" $5}'`;

  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout: 12000,
    maxBuffer: 512 * 1024,
  });

  for (const ln of String(stdout || "").split("\n")) {
    const line = ln.trim();
    if (!line) continue;

    const [user, gecos = ""] = line.split("|");
    if (!user) continue;

    const m = String(gecos).trim().match(/^\s*([0-9]{1,4})\s*(,|$)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) out.set(user, n);
    } else {
      out.set(user, 1);
    }
  }

  for (const u of uniq) if (!out.has(u)) out.set(u, 1);
  return out;
}

/** manda todo aunque sea en muchos mensajes */
async function sendChunked(reply: (t: string) => Promise<any>, title: string, header: string, cards: string[]) {
  const MAX = 3500;
  const footer = `\n\n🕒 ${nowAR()}`;

  let buf = header.trim();
  for (const card of cards) {
    const next = (buf ? buf + "\n\n" : "") + card;
    if ((next + footer).length > MAX) {
      await reply(box(title, buf + footer));
      buf = card;
    } else {
      buf = next;
    }
  }

  if (buf.trim()) {
    await reply(box(title, buf + footer));
  }
}

export default {
  command: ["online+"],
  private: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);

    const db = openDb();
    try {
      if (!isAdmin(db, ids)) {
        await reply("⛔ Comando solo para *admin*.");
        return;
      }
    } finally {
      db.close();
    }

    const port = getPortFromCfg();

    try {
      const { counts, unresolved } = await getCountsUsingYourPipeline(port);

      if (counts.size === 0 && unresolved === 0) {
        await reply(
          box(
            "🟢 ONLINE",
            `👥 Usuarios: *0*\n🔗 Conexiones: *0*\nPuerto: *${port}*\n\n— Nadie conectado ahora`
          )
        );
        return;
      }

      const users = Array.from(counts.keys());
      const limits = await getUserLimitsFromGecos(users);

      const entries = Array.from(counts.entries())
        .map(([u, used]) => {
          const limit = limits.get(u) || 1;
          return { u, used, limit };
        })
        .sort((a, b) => b.used - a.used);

      const uniqueUsers = entries.length;
      const totalConn = entries.reduce((acc, x) => acc + x.used, 0) + unresolved;

      const header =
        `👥 Usuarios: *${uniqueUsers}*\n` +
        `🔗 Conexiones: *${totalConn}*\n` +
        `Puerto: *${port}*`;

      const cards: string[] = entries.map((x) => userCard(x.u, x.used, x.limit));

      if (unresolved > 0) {
        cards.push(
          infoCard("⚠️ Conexiones sin log", `No resueltas: *${unresolved}*`)
        );
      }

      await sendChunked(reply, "🟢 ONLINE", header, cards);
    } catch (e: any) {
      const detail = String(e?.stderr || e?.message || "ERROR").trim().slice(0, 220);
      await reply(`⚠️ No pude leer online ahora.\nDetalle: \`${detail}\``);
    }
  },
};
