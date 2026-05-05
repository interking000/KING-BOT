import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "editor_user";
const MAX_BLOCK = 3200;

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

  const jid = cands.find((x: string) => x.endsWith("@s.whatsapp.net")) || null;
  const lid = cands.find((x: string) => x.endsWith("@lid")) || null;
  const ownerKey = lid || jid || cands[0] || "";

  return { ownerKey, jid, lid, cands };
}

function getReseller(db: any, ids: { ownerKey: string; jid: string | null; lid: string | null; cands: string[] }) {
  const keys = [ids.ownerKey, ids.jid, ids.lid, ...ids.cands].filter(Boolean) as string[];

  for (const k of keys) {
    const r = db.prepare(`
      SELECT jid, active, expires_at, credits_bank, credits_used, users_sold, name
      FROM resellers
      WHERE jid=? LIMIT 1
    `).get(k) as any;

    if (r) return r;
  }

  return null;
}

function isCancel(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["cancelar", "cancel", "salir", "no"].includes(s);
}

function isConfirm(raw: string) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return ["si", "sí", "s", "confirmar", "confirmo", "ok"].includes(s);
}

function setWizard(db: any, sender: string, step: string, data: any) {
  db.prepare(`
    INSERT OR REPLACE INTO wizards(sender,name,step,data_json,updated_at)
    VALUES(?,?,?,?,?)
  `).run(sender, WZ_NAME, step, JSON.stringify(data || {}), now());
}

function getWizard(db: any, sender: string) {
  const r = db
    .prepare("SELECT step, data_json FROM wizards WHERE sender=? AND name=?")
    .get(sender, WZ_NAME) as any;

  if (!r) return null;

  let data: any = {};
  try {
    data = JSON.parse(r.data_json || "{}");
  } catch {}

  return { step: String(r.step || ""), data };
}

function clearWizard(db: any, sender: string) {
  db.prepare("DELETE FROM wizards WHERE sender=? AND name=?").run(sender, WZ_NAME);
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function padRight(str: string, width: number) {
  const s = String(str || "");
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function splitLinesIntoBlocks(lines: string[], maxLen = MAX_BLOCK): string[] {
  const blocks: string[] = [];
  let cur = "";

  for (const line of lines) {
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length > maxLen) {
      if (cur) blocks.push(cur);
      cur = line;
    } else {
      cur = next;
    }
  }

  if (cur) blocks.push(cur);
  return blocks;
}

function parsePick(msg: string, users: string[]) {
  const s = String(msg || "").trim();
  if (!s) return null;

  if (/^\d+$/.test(s)) {
    const idx = Number(s);
    if (!Number.isInteger(idx) || idx < 1 || idx > users.length) return null;
    return users[idx - 1];
  }

  const exact = users.find((u) => u.toLowerCase() === s.toLowerCase());
  return exact || null;
}

function validUser(raw: string) {
  const s = String(raw || "").trim();
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}$/.test(s)) return null;
  return s;
}

function validPass(raw: string) {
  const s = String(raw || "").trim();
  if (s.length < 4 || s.length > 32) return null;
  if (/\s/.test(s)) return null;
  return s;
}

function validLimit(raw: string) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 9999) return null;
  return n;
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 8 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "");
}

async function userExists(username: string) {
  try {
    await execFileAsync("id", [username], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

function getOwnedUsers(db: any, ownerJid: string): string[] {
  const rows = db.prepare(`
    SELECT username
    FROM user_owners
    WHERE owner_jid=?
    ORDER BY username COLLATE NOCASE ASC
  `).all(ownerJid) as Array<{ username: string }>;

  return rows.map((r) => String(r.username || "").trim()).filter(Boolean);
}

function userBelongsTo(db: any, ownerJid: string, username: string): boolean {
  const r = db.prepare(`
    SELECT 1
    FROM user_owners
    WHERE owner_jid=? AND username=?
    LIMIT 1
  `).get(ownerJid, username);

  return !!r;
}

async function getUserGecos(username: string) {
  return (
    await sh(
      `getent passwd ${JSON.stringify(username)} 2>/dev/null | awk -F: '{print $5}'`,
      8000,
      256 * 1024
    )
  ).trim();
}

async function getCurrentLimit(username: string) {
  try {
    const gecos = await getUserGecos(username);
    const m = gecos.match(/^\s*([0-9]{1,4})/);
    if (m?.[1]) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    return 1;
  } catch {
    return 1;
  }
}

async function getCurrentPass(username: string) {
  try {
    const gecos = await getUserGecos(username);
    const m = gecos.match(/^\s*([0-9]{1,4})\s*(?:,([^,]*))?/);
    if (typeof m?.[2] === "string" && m[2].trim().length) {
      return m[2].trim();
    }
    return username;
  } catch {
    return username;
  }
}

async function isUserLocked(username: string) {
  try {
    const out = (
      await sh(
        `passwd -S ${JSON.stringify(username)} 2>/dev/null | awk '{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();
    return out === "L";
  } catch {
    return false;
  }
}

async function isUserExpired(username: string) {
  try {
    const raw = (
      await sh(
        `chage -l ${JSON.stringify(username)} 2>/dev/null | awk -F': ' '/Account expires/{print $2}'`,
        8000,
        256 * 1024
      )
    ).trim();

    if (!raw || raw.toLowerCase().includes("never")) return false;

    const expEpochStr = (
      await sh(
        `date -d ${JSON.stringify(raw)} +%s 2>/dev/null || echo 0`,
        8000,
        256 * 1024
      )
    ).trim();

    const expEpoch = Number(expEpochStr) || 0;
    const nowEpoch = Math.floor(Date.now() / 1000);

    return expEpoch > 0 && expEpoch < nowEpoch;
  } catch {
    return false;
  }
}

async function getStatus(username: string) {
  if (await isUserLocked(username)) return "LOCK";
  if (await isUserExpired(username)) return "EXPIRED";
  return "OK";
}

function formatLine(idx: number, user: string, state: string, maxUserLen: number) {
  return `${pad2(idx)} | ${padRight(user.toUpperCase(), maxUserLen)} | ${state}`;
}

async function changePasswordAndGecos(username: string, newPass: string) {
  const limit = await getCurrentLimit(username);

  const bash = `
set -e
echo ${JSON.stringify(`${username}:${newPass}`)} | chpasswd
usermod -c ${JSON.stringify(`${limit},${newPass}`)} ${JSON.stringify(username)}
`;
  await execFileAsync("bash", ["-lc", bash], {
    timeout: 20000,
    maxBuffer: 1024 * 1024,
  });

  return { limit };
}

async function updateLegacyLimitFile(username: string, newLimit: number) {
  const legacyDb = "/root/usuarios.db";
  if (!fs.existsSync(legacyDb)) return;

  const raw = await fs.promises.readFile(legacyDb, "utf8");
  const lines = raw.split(/\r?\n/);

  let found = false;
  const out = lines.map((line) => {
    const t = line.trim();
    if (!t) return line;
    const parts = t.split(/\s+/);
    if (parts[0] === username) {
      found = true;
      return `${username} ${newLimit}`;
    }
    return line;
  });

  if (!found) out.push(`${username} ${newLimit}`);
  await fs.promises.writeFile(legacyDb, out.join("\n").replace(/\n+$/, "\n"), "utf8");
}

async function renameLegacyLimitFile(oldUser: string, newUser: string) {
  const legacyDb = "/root/usuarios.db";
  if (!fs.existsSync(legacyDb)) return;

  const raw = await fs.promises.readFile(legacyDb, "utf8");
  const lines = raw.split(/\r?\n/);

  const out = lines.map((line) => {
    const t = line.trim();
    if (!t) return line;
    const parts = t.split(/\s+/);
    if (parts[0] === oldUser) {
      const limit = parts[1] || "1";
      return `${newUser} ${limit}`;
    }
    return line;
  });

  await fs.promises.writeFile(legacyDb, out.join("\n").replace(/\n+$/, "\n"), "utf8");
}

async function renameSenhaFile(oldUser: string, newUser: string) {
  const passDir = "/etc/SSHPlus/senha";
  if (!fs.existsSync(passDir)) return;

  const oldPath = path.join(passDir, oldUser);
  const newPath = path.join(passDir, newUser);

  if (fs.existsSync(oldPath)) {
    await fs.promises.rename(oldPath, newPath);
  }
}

async function writeSenhaFile(user: string, pass: string) {
  const passDir = "/etc/SSHPlus/senha";
  if (!fs.existsSync(passDir)) return;

  await fs.promises.mkdir(passDir, { recursive: true });
  await fs.promises.writeFile(path.join(passDir, user), pass, "utf8");
}

async function renameSystemUser(oldUser: string, newUser: string) {
  await execFileAsync(
    "bash",
    [
      "-lc",
      `
usermod -l ${JSON.stringify(newUser)} ${JSON.stringify(oldUser)} &&
usermod -d ${JSON.stringify("/home/" + newUser)} -m ${JSON.stringify(newUser)}
`,
    ],
    {
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    }
  );
}

async function setUserLimit(username: string, limit: number) {
  const pass = await getCurrentPass(username);

  await execFileAsync(
    "usermod",
    ["-c", `${limit},${pass}`, username],
    { timeout: 15000, maxBuffer: 512 * 1024 }
  );

  await updateLegacyLimitFile(username, limit);
}

function updateDbUsername(db: any, oldUser: string, newUser: string) {
  const trx = db.transaction(() => {
    db.prepare("UPDATE user_owners SET username=?, last_action_at=? WHERE username=?")
      .run(newUser, now(), oldUser);

    db.prepare("UPDATE accounts SET username=? WHERE username=?")
      .run(newUser, oldUser);

    db.prepare("UPDATE purchases SET username=? WHERE username=?")
      .run(newUser, oldUser);

    db.prepare("UPDATE notifications SET username=? WHERE username=?")
      .run(newUser, oldUser);

    db.prepare("UPDATE audit_log SET username=? WHERE username=?")
      .run(newUser, oldUser);

    db.prepare("UPDATE reseller_ledger SET username=? WHERE username=?")
      .run(newUser, oldUser);
  });

  trx();
}

function updateDbLimit(db: any, username: string, limit: number) {
  db.prepare(`
    UPDATE accounts
    SET device_limit=?
    WHERE username=?
  `).run(limit, username);
}

function updateDbPassChange(db: any, username: string) {
  db.prepare(`
    UPDATE accounts
    SET last_pass_change_at=?
    WHERE username=?
  `).run(now(), username);
}

function optionLabel(opt: string) {
  if (opt === "1") return "Usuario";
  if (opt === "2") return "Contraseña";
  return "Límite";
}

function optionMenu() {
  return (
    `1 | Usuario\n` +
    `2 | Contraseña\n` +
    `3 | Límite`
  );
}

export default {
  command: ["editor_user"],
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
      const reseller = getReseller(db, ids);
      if (!reseller) {
        await reply("⛔ Comando solo para *revendedores*.");
        return;
      }

      if (!reseller.active) {
        await reply("⛔ Tu cuenta de revendedor está bloqueada.");
        return;
      }

      const users = getOwnedUsers(db, reseller.jid);
      if (!users.length) {
        await reply("No tenés usuarios asignados.");
        return;
      }

      const rows: Array<{ user: string; state: string }> = [];
      for (const u of users) {
        rows.push({ user: u, state: await getStatus(u) });
      }

      const maxUserLen = Math.max(...rows.map((x) => x.user.length), 5);
      const lines = rows.map((x, i) => formatLine(i + 1, x.user, x.state, maxUserLen));

      setWizard(db, ids.ownerKey, "ASK_USER", {
        users,
        reseller_jid: reseller.jid,
      });

      await reply(`*EDITOR_USER*\n\n*Elegí tu usuario por número o nombre:*`);

      const blocks = splitLinesIntoBlocks(lines);
      for (const block of blocks) {
        await reply("```" + block + "```");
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
    if (!ids.ownerKey) return false;

    const msg = String(text || "").trim();
    if (!msg) return false;

    const db = openDb();

    try {
      const reseller = getReseller(db, ids);
      if (!reseller) return false;
      if (!reseller.active) return false;

      const wz = getWizard(db, ids.ownerKey);
      if (!wz) return false;

      if (isCancel(msg)) {
        clearWizard(db, ids.ownerKey);
        await reply("✅ Cancelado.");
        return true;
      }

      const resellerJid = String(wz.data?.reseller_jid || reseller.jid || "");

      if (wz.step === "ASK_USER") {
        const users = Array.isArray(wz.data?.users) ? wz.data.users.map(String) : [];
        const username = parsePick(msg, users);

        if (!username) {
          await reply("❌ Usuario inválido. Mandá número o nombre exacto.");
          return true;
        }

        if (!userBelongsTo(db, resellerJid, username)) {
          await reply("❌ Ese usuario no te pertenece.");
          return true;
        }

        const limit = await getCurrentLimit(username);
        const pass = await getCurrentPass(username);
        const state = await getStatus(username);

        setWizard(db, ids.ownerKey, "ASK_OPTION", {
          username,
          reseller_jid: resellerJid,
        });

        await reply(
          `*EDITOR USER*\n\n` +
          `Usuario: *${username}*\n` +
          `Estado: *${state}*\n` +
          `Clave actual: *${pass}*\n` +
          `Límite actual: *${limit}*\n\n` +
          `${optionMenu()}\n\n` +
          `Mandá el *número* de lo que querés editar.`
        );
        return true;
      }

      if (wz.step === "ASK_OPTION") {
        if (!["1", "2", "3"].includes(msg)) {
          await reply("❌ Opción inválida. Mandá 1, 2 o 3.");
          return true;
        }

        const label = optionLabel(msg);

        setWizard(db, ids.ownerKey, "ASK_VALUE", {
          ...wz.data,
          option: msg,
        });

        await reply(
          `Usuario: *${wz.data.username}*\n` +
          `Editar: *${label}*\n\n` +
          `Mandá el *nuevo valor*.`
        );
        return true;
      }

      if (wz.step === "ASK_VALUE") {
        const option = String(wz.data?.option || "");
        const username = String(wz.data?.username || "");
        const owner = String(wz.data?.reseller_jid || "");

        if (!userBelongsTo(db, owner, username)) {
          clearWizard(db, ids.ownerKey);
          await reply("❌ Ese usuario no te pertenece.");
          return true;
        }

        const value = msg;

        if (option === "1") {
          const v = validUser(value);
          if (!v) {
            await reply("❌ Usuario inválido.");
            return true;
          }
          if (await userExists(v)) {
            await reply("❌ Ese usuario ya existe.");
            return true;
          }
        }

        if (option === "2") {
          const v = validPass(value);
          if (!v) {
            await reply("❌ Clave inválida. Debe tener 4 a 32 caracteres y no llevar espacios.");
            return true;
          }
        }

        if (option === "3") {
          const v = validLimit(value);
          if (!v) {
            await reply("❌ Límite inválido.");
            return true;
          }
        }

        setWizard(db, ids.ownerKey, "ASK_CONFIRM", {
          ...wz.data,
          value,
        });

        await reply(
          `*CONFIRMAR CAMBIO*\n\n` +
          `Usuario: *${username}*\n` +
          `Campo: *${optionLabel(option)}*\n` +
          `Nuevo valor: *${value}*\n\n` +
          `Escribí *si* para confirmar o *cancelar* para salir.`
        );
        return true;
      }

      if (wz.step === "ASK_CONFIRM") {
        if (!isConfirm(msg)) {
          await reply("❌ Confirmación inválida. Escribí *si* o *cancelar*.");
          return true;
        }

        const username = String(wz.data?.username || "");
        const option = String(wz.data?.option || "");
        const value = String(wz.data?.value || "");
        const owner = String(wz.data?.reseller_jid || "");

        if (!userBelongsTo(db, owner, username)) {
          clearWizard(db, ids.ownerKey);
          await reply("❌ Ese usuario no te pertenece.");
          return true;
        }

        if (!(await userExists(username))) {
          clearWizard(db, ids.ownerKey);
          await reply("❌ El usuario ya no existe.");
          return true;
        }

        try {
          if (option === "1") {
            const newUser = value;

            await renameSystemUser(username, newUser);
            await renameSenhaFile(username, newUser);
            await renameLegacyLimitFile(username, newUser);
            updateDbUsername(db, username, newUser);

            clearWizard(db, ids.ownerKey);
            await reply(
              `✅ Usuario editado.\n\n` +
              `Antes: *${username}*\n` +
              `Ahora: *${newUser}*`
            );
            return true;
          }

          if (option === "2") {
            const newPass = value;

            await changePasswordAndGecos(username, newPass);
            await writeSenhaFile(username, newPass);
            updateDbPassChange(db, username);

            clearWizard(db, ids.ownerKey);
            await reply(
              `✅ Contraseña cambiada.\n\n` +
              `Usuario: *${username}*\n` +
              `Nueva clave: *${newPass}*`
            );
            return true;
          }

          if (option === "3") {
            const newLimit = Number(value);

            await setUserLimit(username, newLimit);
            updateDbLimit(db, username, newLimit);

            clearWizard(db, ids.ownerKey);
            await reply(
              `✅ Límite actualizado.\n\n` +
              `Usuario: *${username}*\n` +
              `Nuevo límite: *${newLimit}*`
            );
            return true;
          }

          clearWizard(db, ids.ownerKey);
          await reply("❌ Opción inválida.");
          return true;
        } catch (e: any) {
          clearWizard(db, ids.ownerKey);
          await reply(
            `⚠️ No pude editar.\nDetalle: \`${String(e?.message || "ERROR").slice(0, 180)}\``
          );
          return true;
        }
      }

      clearWizard(db, ids.ownerKey);
      await reply("⚠️ Proceso reiniciado. Ejecutá */editor_user* de nuevo.");
      return true;
    } finally {
      db.close();
    }
  },
};
