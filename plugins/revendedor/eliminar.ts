import Database from "better-sqlite3";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "eliminar_rev";
const MAX_MSG = 3600;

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
  const keys = Array.from(new Set([ownerKey, jid, lid, ...cands].filter(Boolean))) as string[];

  return { ownerKey, jid, lid, cands, keys };
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

function getActiveResellerByLid(db: any, lid: string | null) {
  if (!lid) return null;

  return db.prepare(`
    SELECT jid, active, expires_at, credits_bank, credits_used, name
    FROM resellers
    WHERE jid=?
      AND IFNULL(active,1)=1
      AND expires_at > ?
    LIMIT 1
  `).get(lid, now()) as any;
}

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  const t = now();
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(k, WZ_NAME, step, JSON.stringify(data || {}), t);
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db.prepare(`
      SELECT step, data_json
      FROM wizards
      WHERE sender=? AND name=?
    `).get(k, WZ_NAME) as any;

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
    db.prepare(`
      DELETE FROM wizards
      WHERE sender=? AND name=?
    `).run(k, WZ_NAME);
  }
}

function listOwnedUsers(db: any, ownerLid: string) {
  return db.prepare(`
    SELECT username
    FROM user_owners
    WHERE owner_jid=?
    ORDER BY username COLLATE NOCASE ASC
  `).all(ownerLid)
    .map((r: any) => String(r.username || "").trim())
    .filter(Boolean);
}

function parseSelection(input: string, users: string[]) {
  const parts = String(input || "")
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);

  if (!parts.length) {
    return { ok: false as const, values: [] as string[] };
  }

  const out: string[] = [];

  for (const p of parts) {
    if (!/^\d+$/.test(p)) {
      return { ok: false as const, values: [] as string[] };
    }

    const idx = Number(p);
    if (!Number.isInteger(idx) || idx < 1 || idx > users.length) {
      return { ok: false as const, values: [] as string[] };
    }

    out.push(users[idx - 1]);
  }

  return { ok: true as const, values: Array.from(new Set(out)) };
}

function splitMessages(header: string, lines: string[]) {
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

  if (cur.trim()) parts.push(cur);
  return parts;
}

function buildUserLines(users: string[]) {
  return users.map((u, i) => `${i + 1} → ${u}`);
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
    maxBuffer: 1024 * 1024,
  });
}

function cleanupUserDb(db: any, username: string) {
  const tx = db.transaction((u: string) => {
    db.prepare(`DELETE FROM purchases WHERE username=?`).run(u);
    db.prepare(`DELETE FROM notifications WHERE username=?`).run(u);
    db.prepare(`DELETE FROM audit_log WHERE username=?`).run(u);
    db.prepare(`DELETE FROM reseller_ledger WHERE username=?`).run(u);
    db.prepare(`DELETE FROM account_vps_map WHERE username=?`).run(u);
    db.prepare(`DELETE FROM accounts WHERE username=?`).run(u);
    db.prepare(`DELETE FROM user_owners WHERE username=?`).run(u);
  });

  tx(username);
}

async function deleteUsers(db: any, usernames: string[]) {
  const ok: string[] = [];
  const fail: string[] = [];

  for (const user of usernames) {
    try {
      await removeSystemUser(user);
      cleanupUserDb(db, user);
      ok.push(user);
    } catch {
      fail.push(user);
    }
  }

  return { ok, fail };
}

export default {
  command: ["eliminar"],
  wizardName: WZ_NAME,
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const ids = getSenderIds(m);
    const db = openDb();

    try {
      if (!ids.lid) {
        return reply("❌ Este comando requiere usar tu *LID*.");
      }

      const reseller = getActiveResellerByLid(db, ids.lid);
      if (!reseller) {
        return reply("❌ Solo *revendedores activos* pueden usar este comando.");
      }

      const users = listOwnedUsers(db, ids.lid);
      if (!users.length) {
        return reply(
          `╭━━🗑️ *ELIMINAR* ━━╮\n` +
          `╰━━━━━━━━━━━━━━━━━━╯\n\n` +
          `⚠️ No tenés usuarios ligados a tu LID.`
        );
      }

      clearWizardAll(db, ids.keys);
      setWizardAll(db, ids.keys, "ASK_PICK", {
        owner_lid: ids.lid,
        users,
      });

      const header =
        `╭━━🗑️ *ELIMINAR USUARIOS* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `👤 Revendedor: *${String(reseller.name || ids.lid)}*\n` +
        `🆔 LID: \`${ids.lid}\`\n\n` +
        `Estos son los *usuarios ligados a tu LID*.\n` +
        `Mandá solo los *números* que querés borrar.\n\n`;

      const lines = buildUserLines(users);
      const msgs = splitMessages(header, lines);

      for (let i = 0; i < msgs.length; i++) {
        const prefix = msgs.length > 1 ? `(${i + 1}/${msgs.length})\n` : "";
        const suffix =
          i === msgs.length - 1
            ? `\n\nEjemplos:\n*2*\n*1, 3, 5*\n\n✖️ cancelar = salir`
            : "";
        await reply(prefix + msgs[i] + suffix);
      }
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
    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      const ownerLid = String(wz.data?.owner_lid || "").trim();
      const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];

      if (!ownerLid || !users.length) {
        clearWizardAll(db, ids.keys);
        await reply("⚠️ Proceso inválido. Ejecutá */eliminar* de nuevo.");
        return true;
      }

      const reseller = getActiveResellerByLid(db, ownerLid);
      if (!reseller) {
        clearWizardAll(db, ids.keys);
        await reply("❌ Solo *revendedores activos* pueden usar este comando.");
        return true;
      }

      if (isCancel(msg)) {
        clearWizardAll(db, ids.keys);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_PICK") {
        const picked = parseSelection(msg, users);

        if (!picked.ok || !picked.values.length) {
          await reply(
            `❌ Selección inválida.\n\n` +
            `Mandá solo números válidos.\n` +
            `Ejemplos:\n*2*\n*1, 3, 5*`
          );
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_CONFIRM", {
          owner_lid: ownerLid,
          users,
          selected: picked.values,
        });

        await reply(
          `⚠️ Vas a eliminar estos usuarios ligados a tu LID:\n\n` +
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

        const ownUsers = new Set(listOwnedUsers(db, ownerLid));
        const filtered = selected.filter((u) => ownUsers.has(u));

        if (!filtered.length) {
          clearWizardAll(db, ids.keys);
          await reply("⚠️ No hay usuarios válidos para eliminar.");
          return true;
        }

        const { ok, fail } = await deleteUsers(db, filtered);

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
      await reply("⚠️ Proceso reiniciado. Ejecutá */eliminar* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
