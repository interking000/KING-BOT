import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "eliminar+";
const MAX_MSG = 3600;

const OWNER_KEYS = new Set<string>([
  // "549XXXXXXXXXX@s.whatsapp.net",
  // "43564541153345@lid",
]);

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function getSenderKeys(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalize)
    .filter(Boolean);

  const jid = cands.find((x) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x) => x.endsWith("@lid")) || null;
  const keys = Array.from(new Set([jid, lid].filter(Boolean))) as string[];

  return { jid, lid, keys };
}

function isOwnerByKeys(keys: string[]) {
  if (!OWNER_KEYS.size) return false;
  return keys.some((k) => OWNER_KEYS.has(k));
}

function isAdminActive(db: any, keys: string[]) {
  for (const k of keys) {
    const row = db
      .prepare("SELECT 1 FROM admins WHERE jid=? AND active=1 LIMIT 1")
      .get(k);
    if (row) return true;
  }
  return false;
}

function isAdminOrOwner(db: any, m: any) {
  const ids = getSenderKeys(m);
  return isOwnerByKeys(ids.keys) || isAdminActive(db, ids.keys);
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  const t = Date.now();
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(k, WZ_NAME, step, JSON.stringify(data || {}), t);
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db
      .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
      .get(k, WZ_NAME) as any;

    if (!r) continue;

    let data: any = {};
    try {
      data = JSON.parse(r.data_json || "{}");
    } catch {}

    return { senderKey: k, step: String(r.step || ""), data };
  }
  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(k, WZ_NAME);
  }
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

/** ✅ misma lista que /registro+ */
async function listSystemUsers(): Promise<string[]> {
  const usersRaw = await sh(
    `getent passwd | awk -F: '$3>=1000 && $7=="/bin/false"{print $1}'`
  );

  return usersRaw
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
}

function parseSelection(msg: string, items: string[]) {
  const raw = String(msg || "").trim();
  if (!raw) return { ok: false as const, values: [] as string[] };

  const parts = raw
    .split(",")
    .map((x) => String(x || "").trim())
    .filter(Boolean);

  if (!parts.length) return { ok: false as const, values: [] as string[] };

  const out: string[] = [];

  for (const p of parts) {
    if (/^\d+$/.test(p)) {
      const idx = Number(p);
      if (!Number.isInteger(idx) || idx < 1 || idx > items.length) {
        return { ok: false as const, values: [] as string[] };
      }
      out.push(items[idx - 1]);
    } else {
      const exact = items.find((u) => u.toLowerCase() === p.toLowerCase());
      if (!exact) return { ok: false as const, values: [] as string[] };
      out.push(exact);
    }
  }

  return { ok: true as const, values: Array.from(new Set(out)) };
}

function splitMessages(header: string, lines: string[]): string[] {
  const parts: string[] = [];
  let cur = header.trimEnd();

  for (const line of lines) {
    const add = (cur.length ? "\n" : "") + line;

    if ((cur + add).length > MAX_MSG) {
      parts.push(cur);
      cur = line;
    } else {
      cur += add;
    }
  }

  if (cur.trim().length) parts.push(cur);

  return parts;
}

async function removeSystemUser(username: string) {
  const bash = `
set +e
pkill -u ${JSON.stringify(username)} >/dev/null 2>&1 || true
userdel -f ${JSON.stringify(username)} >/dev/null 2>&1 || true
rm -rf /var/www/html/openvpn/${JSON.stringify(username)} >/dev/null 2>&1 || true
exit 0
`.trim();

  await execFileAsync("bash", ["-lc", bash], {
    timeout: 20000,
    maxBuffer: 512 * 1024,
  });
}

function cleanupUserDb(db: any, username: string) {
  const tx = db.transaction((u: string) => {
    db.prepare(`DELETE FROM purchases WHERE username=?`).run(u);
    db.prepare(`DELETE FROM notifications WHERE username=?`).run(u);
    db.prepare(`DELETE FROM audit_log WHERE username=?`).run(u);
    db.prepare(`DELETE FROM reseller_ledger WHERE username=?`).run(u);
    db.prepare(`DELETE FROM user_owners WHERE username=?`).run(u);
  });

  tx(username);
}

export default {
  command: ["eliminar+"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderKeys(m);
    const db = openDb();

    try {
      if (!isAdminOrOwner(db, m)) {
        return reply("❌ Solo *ADMIN* u *OWNER* pueden usar este comando.");
      }

      const users = await listSystemUsers();

      if (!users.length) {
        return reply("⚠️ No hay usuarios del sistema para eliminar.");
      }

      setWizardAll(db, ids.keys, "ASK_PICK", { users });

      const header =
        `╭━━🗑️ *ELIMINAR+* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
        `Elegí uno o varios usuarios de la lista.\n` +
        `Podés responder con números o nombres.\n\n`;

      const lines = users.map((u, i) => `${i + 1}. ${u}`);
      const msgs = splitMessages(header, lines);

      for (let i = 0; i < msgs.length; i++) {
        const suffix =
          i === msgs.length - 1
            ? `\n\nEjemplo:\n*1, 4, 7*\no\n*juan, pedro*\n\n✖️ cancelar = salir`
            : "";
        const prefix = msgs.length > 1 ? `(${i + 1}/${msgs.length})\n` : "";
        await reply(prefix + msgs[i] + suffix);
      }

      return;
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    if (m.isGroup) return false;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderKeys(m);
    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();
    try {
      if (!isAdminOrOwner(db, m)) return false;

      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_PICK") {
        const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];
        if (!users.length) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ No hay usuarios disponibles.");
          return true;
        }

        const picked = parseSelection(msg, users);
        if (!picked.ok || !picked.values.length) {
          await reply(
            `❌ Selección inválida.\n\n` +
            `Usá números o nombres separados por coma.\n` +
            `Ejemplo: *1, 5, 9*`
          );
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_CONFIRM", {
          users,
          selected: picked.values,
        });

        await reply(
          `⚠️ Vas a eliminar:\n\n` +
          picked.values.map((u) => `• *${u}*`).join("\n") +
          `\n\nConfirmá con *si*`
        );
        return true;
      }

      if (wz.step === "ASK_CONFIRM") {
        const s = msg
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "");

        if (s !== "si") {
          await reply("❌ Confirmá con *si* o escribí *cancelar*.");
          return true;
        }

        const selected = Array.isArray(wz.data?.selected)
          ? wz.data.selected.map(String).filter(Boolean)
          : [];

        if (!selected.length) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ No hay usuarios seleccionados.");
          return true;
        }

        const ok: string[] = [];
        const fail: string[] = [];

        for (const user of selected) {
          try {
            await removeSystemUser(user);
            cleanupUserDb(db, user);
            ok.push(user);
          } catch {
            fail.push(user);
          }
        }

        clearWizardAll(db, ids.keys);

        await reply(
          `╭━━🗑️ *RESULTADO* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
          `✅ Eliminados: *${ok.length}*\n` +
          (ok.length ? ok.map((u) => `• ${u}`).join("\n") + "\n\n" : "") +
          `❌ Fallidos: *${fail.length}*\n` +
          (fail.length ? fail.map((u) => `• ${u}`).join("\n") : "—")
        );
        return true;
      }

      clearWizardAll(db, ids.keys);
      await reply("⚠️ Proceso reiniciado. Ejecutá */eliminar+* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
