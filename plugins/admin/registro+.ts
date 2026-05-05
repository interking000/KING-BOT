// /root/KING-BOT/plugins/admin/registro.ts
// /registro+ — SOLO ADMIN

import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const MAX_MSG = 3600;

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

function userCard(u: {
  user: string;
  expLabel: string;
  daysLabel: string;
  limit: number;
  pass: string;
}) {
  return (
    `╭──────────────╮\n` +
    `👤 Usuario: *${u.user}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `🔑 Clave: *${u.pass}*\n` +
    `📅 Expira: *${u.expLabel}*\n` +
    `⏳ Días: *${u.daysLabel}*\n` +
    `📶 Límite: *${u.limit}*\n` +
    `╰──────────────╯`
  );
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

function splitMessages(header: string, cards: string[]): string[] {
  const parts: string[] = [];
  let cur = header.trimEnd();

  for (const c of cards) {
    const add = (cur.length ? "\n\n" : "") + c;

    if ((cur + add).length > MAX_MSG) {
      parts.push(cur);
      cur = c;
    } else {
      cur += add;
    }
  }

  if (cur.trim().length) parts.push(cur);

  return parts;
}

export default {
  command: ["registro+"],
  private: true,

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
    } finally {
      db.close();
    }

    try {
      const usersRaw = await sh(
        `getent passwd | awk -F: '$3>=1000 && $7=="/bin/false"{print $1}'`
      );

      const users = usersRaw
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean);

      if (!users.length) {
        await reply(box("📒 REGISTRO", `👥 Total: *0*\n\n🕒 ${nowAR()}`));
        return;
      }

      const cards: string[] = [];

      for (const u of users) {
        const gecos = (
          await sh(
            `getent passwd ${JSON.stringify(u)} | awk -F: '{print $5}'`,
            8000,
            256 * 1024
          )
        ).trim();

        let limit = 1;
        let pass = u;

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
            `chage -l ${JSON.stringify(u)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`
          )
        ).trim();

        let expLabel = "???";
        let daysLabel = "?";

        if (!expRaw || expRaw.toLowerCase() === "never") {
          expLabel = "NEVER";
          daysLabel = "∞";
        } else {
          const expEpochStr = (
            await sh(`date -d ${JSON.stringify(expRaw)} +%s 2>/dev/null || echo 0`)
          ).trim();

          const expEpoch = Number(expEpochStr) || 0;
          const nowEpoch = Math.floor(Date.now() / 1000);

          if (expEpoch > 0) {
            const daysLeft = Math.floor((expEpoch - nowEpoch) / 86400);
            daysLabel = daysLeft < 0 ? "EXP" : String(daysLeft);

            expLabel = (
              await sh(
                `date -d ${JSON.stringify(expRaw)} '+%b%d/%y' 2>/dev/null || echo ${JSON.stringify(
                  expRaw
                )}`
              )
            ).trim();
          }
        }

        cards.push(
          userCard({
            user: u,
            expLabel,
            daysLabel,
            limit,
            pass,
          })
        );
      }

      const header = `👥 Total: *${cards.length}*\n\n🕒 ${nowAR()}`;

      const msgs = splitMessages(box("📒 REGISTRO", header), cards);

      for (let i = 0; i < msgs.length; i++) {
        const prefix = msgs.length > 1 ? `(${i + 1}/${msgs.length})\n` : "";
        await reply(prefix + msgs[i]);
      }
    } catch (e: any) {
      const detail = String(e?.stderr || e?.message || "ERROR")
        .trim()
        .slice(0, 220);

      await reply(`⚠️ No pude armar /registro.\nDetalle: \`${detail}\``);
    }
  },
};
