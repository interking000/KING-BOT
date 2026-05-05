// /root/KING-BOT/plugins/revendedores/registro.ts

import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// ✅ cargar .env para BOT_NAME
import dotenv from "dotenv";
dotenv.config({ path: "/root/KING-BOT/.env" });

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

function box(title: string, body: string) {
  return `╭━━${title}━━╮\n╰━━━━━━━━━━━━━━━━━━━━╯\n${body}`;
}

function userCard(u: {
  user: string;
  pass: string;
  limit: number;
  exp: string;
  days: string;
}) {
  return (
    `╭──────────────╮\n` +
    `👤 Usuario: *${u.user}*\n` +
    `━━━━━━━━━━━━━━━━━━━━\n` +
    `🔑 Clave: *${u.pass}*\n` +
    `📶 Límite: *${u.limit}*\n` +
    `📅 Expira: *${u.exp}*\n` +
    `⏳ Días: *${u.days}*\n` +
    `╰──────────────╯`
  );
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

function shQuote(s: string) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

function splitMessages(firstHeader: string, cards: string[]): string[] {
  const parts: string[] = [];
  let cur = firstHeader.trimEnd();

  for (const c of cards) {
    const add = `\n\n${c}`;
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

/** ✅ revendedor por LID/JID */
function isReseller(db: any, ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const r = db
      .prepare("SELECT 1 FROM resellers WHERE jid=? AND IFNULL(active,1)=1 LIMIT 1")
      .get(k);
    if (r) return true;
  }
  return false;
}

/** ✅ usuarios ligados al LID/JID del revendedor */
function listOwnedUsers(db: any, ownerKey: string): string[] {
  return db
    .prepare(
      `
      SELECT username
      FROM user_owners
      WHERE owner_jid=?
      ORDER BY created_at DESC
    `
    )
    .all(ownerKey)
    .map((r: any) => String(r.username || "").trim())
    .filter(Boolean);
}

export default {
  command: ["registro"],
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
      // ✅ solo revendedor
      if (!isReseller(db, ids)) {
        await reply("⛔ Comando solo para *revendedores*.");
        return;
      }

      const users = listOwnedUsers(db, ids.ownerKey);

      if (!users.length) {
        await reply(
          box(
            "📒 REGISTRO",
            `🤖 Bot: *${String(process.env.BOT_NAME || "KING•BOT").trim() || "KING•BOT"}*\n` +
              `👥 Total: *0*\n\n` +
              `No tenés usuarios ligados a tu WhatsApp.\n\n` +
              `🕒 ${nowAR()}`
          )
        );
        return;
      }

      const BOT_NAME =
        String(process.env.BOT_NAME || "KING•BOT").trim() || "KING•BOT";

      const cards: string[] = [];

      for (const u of users) {
        // ✅ GECOS real: limite,password
        const gecos = (
          await sh(
            `getent passwd ${shQuote(u)} | awk -F: '{print $5}'`,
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

        // ✅ chage real: expiración
        const expRaw = (
          await sh(
            `chage -l ${shQuote(u)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
            8000,
            256 * 1024
          )
        ).trim();

        let exp = "???";
        let days = "?";

        if (!expRaw || expRaw.toLowerCase() === "never") {
          exp = "NEVER";
          days = "∞";
        } else {
          const expEpochStr = (
            await sh(
              `date -d ${shQuote(expRaw)} +%s 2>/dev/null || echo 0`,
              8000,
              64 * 1024
            )
          ).trim();

          const expEpoch = Number(expEpochStr) || 0;
          const nowEpoch = Math.floor(Date.now() / 1000);

          if (expEpoch > 0) {
            const daysLeft = Math.floor((expEpoch - nowEpoch) / 86400);
            days = daysLeft < 0 ? "EXP" : String(daysLeft);

            exp = (
              await sh(
                `date -d ${shQuote(expRaw)} '+%b%d/%y' 2>/dev/null || echo ${shQuote(expRaw)}`,
                8000,
                64 * 1024
              )
            ).trim();
          }
        }

        cards.push(
          userCard({
            user: u,
            pass,
            limit,
            exp,
            days,
          })
        );
      }

      // ✅ ordenar por vencimiento
      const rankDays = (card: string) => {
        const m = card.match(/⏳ Días: \*([^\*]+)\*/);
        const v = m ? m[1] : "?";
        if (v === "EXP") return -999999;
        if (v === "∞") return 999999;
        const n = Number(v);
        return Number.isFinite(n) ? n : 999998;
      };

      cards.sort((a, b) => rankDays(a) - rankDays(b) || a.localeCompare(b));

      const header = box(
        `📒 REGISTRO • ${BOT_NAME}`,
        `🤖 Bot: *${BOT_NAME}*\n` +
          `👥 Total: *${cards.length}*\n\n` +
          `🕒 ${nowAR()}`
      );

      const msgs = splitMessages(header, cards);

      for (let i = 0; i < msgs.length; i++) {
        const prefix = msgs.length > 1 ? `(${i + 1}/${msgs.length})\n` : "";
        await reply(prefix + msgs[i]);
      }
    } catch (e: any) {
      const detail = String(e?.stderr || e?.message || "ERROR")
        .trim()
        .slice(0, 220);
      await reply(`⚠️ No pude armar /registro.\nDetalle: \`${detail}\``);
    } finally {
      db.close();
    }
  },
};
