import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { downloadContentFromMessage } from "@whiskeysockets/baileys";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const WZ_NAME = "archivos";

const MEDIA_BASE = path.resolve("media");
const DIR_APK = path.join(MEDIA_BASE, "apk");
const DIR_IMG = path.join(MEDIA_BASE, "imagen");
const DIR_VID = path.join(MEDIA_BASE, "video");
const DIR_TMP = path.join(MEDIA_BASE, ".tmp");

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

function ensureDirs() {
  for (const d of [MEDIA_BASE, DIR_APK, DIR_IMG, DIR_VID, DIR_TMP]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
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
  return ["cancelar", "cancel", "salir"].includes(s);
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

function getText(m: any) {
  return String(
    m?.message?.conversation ||
      m?.message?.extendedTextMessage?.text ||
      m?.message?.imageMessage?.caption ||
      m?.message?.videoMessage?.caption ||
      m?.message?.documentMessage?.caption ||
      ""
  ).trim();
}

function getCommandName(m: any) {
  const txt = getText(m);
  const first = txt.split(/\s+/)[0] || "";
  return first.replace(/^\//, "").toLowerCase();
}

function pickFolder(input: string): "apk" | "imagen" | "video" | null {
  const s = String(input || "").trim().toLowerCase();
  if (s === "1" || s === "apk") return "apk";
  if (s === "2" || s === "imagen" || s === "img" || s === "imagenes") return "imagen";
  if (s === "3" || s === "video" || s === "videos") return "video";
  return null;
}

function folderPath(folder: "apk" | "imagen" | "video") {
  if (folder === "apk") return DIR_APK;
  if (folder === "imagen") return DIR_IMG;
  return DIR_VID;
}

function listFiles(folder: "apk" | "imagen" | "video") {
  const dir = folderPath(folder);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((x) => x.isFile())
    .map((x) => x.name)
    .sort((a, b) => a.localeCompare(b, "es"));
}

function sanitizeBaseName(s: string) {
  let out = String(s || "").trim();
  out = out.replace(/\.[a-zA-Z0-9]{1,10}$/g, "");
  out = out.replace(/[\\/:*?"<>|]/g, "");
  out = out.replace(/\s+/g, "_");
  out = out.replace(/_+/g, "_");
  out = out.replace(/^_+|_+$/g, "");
  return out.slice(0, 80);
}

function uniquePath(dir: string, fileName: string) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);

  let i = 0;
  let full = path.join(dir, fileName);
  while (fs.existsSync(full)) {
    i++;
    full = path.join(dir, `${base}_${i}${ext}`);
  }
  return full;
}

function extFromMime(mime: string, fallback = ".bin") {
  const m = String(mime || "").toLowerCase();
  if (m.includes("android.package-archive")) return ".apk";
  if (m.includes("image/jpeg")) return ".jpg";
  if (m.includes("image/png")) return ".png";
  if (m.includes("image/webp")) return ".webp";
  if (m.includes("video/mp4")) return ".mp4";
  if (m.includes("video/3gpp")) return ".3gp";
  if (m.includes("video/webm")) return ".webm";
  return fallback;
}

function getIncomingFileInfo(m: any): null | {
  kind: "document" | "image" | "video";
  msg: any;
  mimetype: string;
  fileName: string;
  ext: string;
} {
  const mm = m?.message || {};

  if (mm.documentMessage) {
    const d = mm.documentMessage;
    const fileName = String(d.fileName || "archivo").trim();
    const mimetype = String(d.mimetype || "application/octet-stream");
    const ext = path.extname(fileName) || extFromMime(mimetype, ".bin");
    return { kind: "document", msg: d, mimetype, fileName, ext };
  }

  if (mm.imageMessage) {
    const d = mm.imageMessage;
    const mimetype = String(d.mimetype || "image/jpeg");
    const ext = extFromMime(mimetype, ".jpg");
    return { kind: "image", msg: d, mimetype, fileName: `imagen${ext}`, ext };
  }

  if (mm.videoMessage) {
    const d = mm.videoMessage;
    const mimetype = String(d.mimetype || "video/mp4");
    const ext = extFromMime(mimetype, ".mp4");
    return { kind: "video", msg: d, mimetype, fileName: `video${ext}`, ext };
  }

  return null;
}

function validateFileForFolder(folder: "apk" | "imagen" | "video", info: ReturnType<typeof getIncomingFileInfo>) {
  if (!info) return "No detecté un archivo válido.";

  if (folder === "apk") {
    const ext = String(info.ext || "").toLowerCase();
    const okMime = String(info.mimetype || "").includes("android.package-archive");
    const okExt = ext === ".apk";

    if (info.kind !== "document") return "En *apk* solo se permite enviar como *documento*.";
    if (!okMime && !okExt) return "En *apk* solo se permite *.apk*.";
    if (listFiles("apk").length >= 1) return "La carpeta *apk* ya tiene un archivo. Eliminá el existente primero.";
    return null;
  }

  if (folder === "imagen") {
    if (info.kind !== "image" && !String(info.mimetype).startsWith("image/")) {
      return "En *imagen* solo se permiten imágenes.";
    }
    return null;
  }

  if (folder === "video") {
    if (info.kind !== "video" && !String(info.mimetype).startsWith("video/")) {
      return "En *video* solo se permiten videos.";
    }
    return null;
  }

  return "Carpeta inválida.";
}

async function downloadToBuffer(msgPart: any, kind: "document" | "image" | "video") {
  const stream = await downloadContentFromMessage(msgPart, kind);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function summaryFilesText() {
  const apk = listFiles("apk");
  const img = listFiles("imagen");
  const vid = listFiles("video");

  const fmt = (title: string, arr: string[]) =>
    `📁 *${title}*\n${arr.length ? arr.map((x, i) => `${i + 1}. ${x}`).join("\n") : "— vacío —"}`;

  return (
    `📂 *ARCHIVOS GUARDADOS*\n\n` +
    `${fmt("apk", apk)}\n\n` +
    `${fmt("imagen", img)}\n\n` +
    `${fmt("video", vid)}\n\n` +
    `Opciones:\n` +
    `1. editar nombre\n` +
    `2. eliminar`
  );
}

export default {
  command: ["archivos", "ver_archivo"],
  private: true,
  wizard: true,

  async run({ conn, m }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return;

    ensureDirs();

    const ids = getSenderKeys(m);
    const db = openDb();

    try {
      if (!isAdminOrOwner(db, m)) {
        return reply("❌ Solo *ADMIN* u *OWNER* pueden usar este comando.");
      }

      const cmd = getCommandName(m);

      if (cmd === "archivos") {
        clearWizardAll(db, ids.keys);
        setWizardAll(db, ids.keys, "ASK_FOLDER_UPLOAD", { startedAt: Date.now() });
        return reply(
          `📁 *SUBIR ARCHIVO*\n\n` +
          `Elegí carpeta:\n` +
          `1. apk\n2. imagen\n3. video\n\n` +
          `✖️ cancelar = salir`
        );
      }

      if (cmd === "ver_archivo") {
        clearWizardAll(db, ids.keys);
        setWizardAll(db, ids.keys, "ASK_VIEW_ACTION", { startedAt: Date.now() });
        return reply(summaryFilesText() + `\n\n✖️ cancelar = salir`);
      }
    } finally {
      db.close();
    }
  },

  async onText({ conn, m, text }: any) {
    const chatId = m.key?.remoteJid || "";
    const reply = (t: string) => conn.sendMessage(chatId, { text: t }, { quoted: m });

    if (m.isGroup) return false;

    ensureDirs();

    const db = openDb();
    const ids = getSenderKeys(m);
    const msg = String(text || "").trim();

    try {
      if (!isAdminOrOwner(db, m)) return false;

      const wz = getWizardAny(db, ids.keys);
      if (!wz) return false;

      if (msg && isCancel(msg)) {
        const tmpFilePath = String(wz.data?.tmpFilePath || "");
        if (tmpFilePath && fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        clearWizardAll(db, ids.keys);
        await reply("✅ Cancelado.");
        return true;
      }

      if (wz.step === "ASK_FOLDER_UPLOAD") {
        const folder = pickFolder(msg);
        if (!folder) {
          await reply("❌ Carpeta inválida.\nElegí: *1 apk* / *2 imagen* / *3 video*");
          return true;
        }

        setWizardAll(db, ids.keys, "WAIT_FILE_UPLOAD", { ...wz.data, folder });

        await reply(
          `✅ Carpeta elegida: *${folder}*\n\n` +
          (folder === "apk"
            ? `Ahora enviá el *APK* como *documento*.\nSolo se permite *1 apk*.`
            : `Ahora enviá el archivo.`)
        );
        return true;
      }

      if (wz.step === "WAIT_FILE_UPLOAD") {
        const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
        const info = getIncomingFileInfo(m);

        if (!info) {
          await reply("❌ Tenés que enviar un archivo válido.");
          return true;
        }

        const err = validateFileForFolder(folder, info);
        if (err) {
          await reply(`❌ ${err}`);
          return true;
        }

        const buf = await downloadToBuffer(info.msg, info.kind);
        const tmpFilePath = path.join(DIR_TMP, `tmp_${Date.now()}_${Math.random().toString(36).slice(2)}${info.ext}`);
        fs.writeFileSync(tmpFilePath, buf);

        const originalBase = path.basename(info.fileName, path.extname(info.fileName)) || "archivo";

        setWizardAll(db, ids.keys, "ASK_RENAME", {
          ...wz.data,
          tmpFilePath,
          originalBase,
          ext: info.ext,
        });

        await reply(
          `✅ Archivo recibido.\n` +
          `📄 Detectado: *${originalBase}${info.ext}*\n\n` +
          `¿Querés cambiar el nombre?\n` +
          `• *si* = renombrar\n` +
          `• *no* = guardar así`
        );
        return true;
      }

      if (wz.step === "ASK_RENAME") {
        const s = msg.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

        if (s === "si") {
          setWizardAll(db, ids.keys, "WAIT_NEW_NAME", wz.data);
          await reply("✏️ Pasame el nuevo nombre *sin extensión*.");
          return true;
        }

        if (s === "no") {
          const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
          const tmpFilePath = String(wz.data?.tmpFilePath || "");
          const originalBase = sanitizeBaseName(String(wz.data?.originalBase || "archivo")) || "archivo";
          const ext = String(wz.data?.ext || ".bin");

          if (!tmpFilePath || !fs.existsSync(tmpFilePath)) {
            clearWizardAll(db, ids.keys);
            await reply("❌ El archivo temporal no existe.");
            return true;
          }

          const finalPath = uniquePath(folderPath(folder), `${originalBase}${ext}`);
          fs.renameSync(tmpFilePath, finalPath);

          clearWizardAll(db, ids.keys);
          await reply(`✅ Archivo guardado en *${folder}*\n📄 *${path.basename(finalPath)}*`);
          return true;
        }

        await reply("❌ Respondé *si* o *no*.");
        return true;
      }

      if (wz.step === "WAIT_NEW_NAME") {
        const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
        const tmpFilePath = String(wz.data?.tmpFilePath || "");
        const ext = String(wz.data?.ext || ".bin");
        const newBase = sanitizeBaseName(msg);

        if (!newBase) {
          await reply("❌ Nombre inválido. Sin extensión.");
          return true;
        }

        if (!tmpFilePath || !fs.existsSync(tmpFilePath)) {
          clearWizardAll(db, ids.keys);
          await reply("❌ El archivo temporal no existe.");
          return true;
        }

        const finalPath = uniquePath(folderPath(folder), `${newBase}${ext}`);
        fs.renameSync(tmpFilePath, finalPath);

        clearWizardAll(db, ids.keys);
        await reply(`✅ Archivo guardado en *${folder}*\n📄 *${path.basename(finalPath)}*`);
        return true;
      }

      if (wz.step === "ASK_VIEW_ACTION") {
        if (msg !== "1" && msg !== "2") {
          await reply("❌ Respondé *1* para editar nombre o *2* para eliminar.");
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_VIEW_FOLDER", {
          ...wz.data,
          action: msg === "1" ? "edit" : "delete",
        });

        await reply(
          `📂 ¿En qué carpeta está el archivo?\n\n` +
          `1. apk\n2. imagen\n3. video\n\n` +
          `✖️ cancelar = salir`
        );
        return true;
      }

      if (wz.step === "ASK_VIEW_FOLDER") {
        const folder = pickFolder(msg);
        if (!folder) {
          await reply("❌ Carpeta inválida.\nElegí: *1 apk* / *2 imagen* / *3 video*");
          return true;
        }

        const files = listFiles(folder);
        if (!files.length) {
          clearWizardAll(db, ids.keys);
          await reply(`📂 La carpeta *${folder}* está vacía.`);
          return true;
        }

        setWizardAll(db, ids.keys, "ASK_FILE_INDEX", {
          ...wz.data,
          folder,
        });

        await reply(
          `📁 *${folder}*\n\n` +
          files.map((x, i) => `${i + 1}. ${x}`).join("\n") +
          `\n\nRespondé con el número del archivo.`
        );
        return true;
      }

      if (wz.step === "ASK_FILE_INDEX") {
        const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
        const action = String(wz.data?.action || "");
        const files = listFiles(folder);

        const idx = Number(msg);
        if (!Number.isInteger(idx) || idx < 1 || idx > files.length) {
          await reply("❌ Número inválido.");
          return true;
        }

        const picked = files[idx - 1];

        if (action === "edit") {
          setWizardAll(db, ids.keys, "ASK_EDIT_NAME", {
            ...wz.data,
            selectedFile: picked,
          });
          await reply(`✏️ Archivo: *${picked}*\n\nPasame el nuevo nombre *sin extensión*.`);
          return true;
        }

        if (action === "delete") {
          setWizardAll(db, ids.keys, "ASK_DELETE_CONFIRM", {
            ...wz.data,
            selectedFile: picked,
          });
          await reply(`🗑️ Archivo: *${picked}*\n\nRespondé *si* para eliminar.`);
          return true;
        }

        clearWizardAll(db, ids.keys);
        await reply("⚠️ Acción inválida.");
        return true;
      }

      if (wz.step === "ASK_EDIT_NAME") {
        const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
        const selectedFile = String(wz.data?.selectedFile || "");
        const oldPath = path.join(folderPath(folder), selectedFile);

        if (!selectedFile || !fs.existsSync(oldPath)) {
          clearWizardAll(db, ids.keys);
          await reply("❌ El archivo ya no existe.");
          return true;
        }

        const ext = path.extname(selectedFile);
        const newBase = sanitizeBaseName(msg);

        if (!newBase) {
          await reply("❌ Nombre inválido.");
          return true;
        }

        const newPath = uniquePath(folderPath(folder), `${newBase}${ext}`);
        fs.renameSync(oldPath, newPath);

        clearWizardAll(db, ids.keys);
        await reply(`✅ Archivo renombrado a *${path.basename(newPath)}*`);
        return true;
      }

      if (wz.step === "ASK_DELETE_CONFIRM") {
        const s = msg.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        if (s !== "si") {
          await reply("❌ Respondé *si* para eliminar o *cancelar* para salir.");
          return true;
        }

        const folder = String(wz.data?.folder || "") as "apk" | "imagen" | "video";
        const selectedFile = String(wz.data?.selectedFile || "");
        const target = path.join(folderPath(folder), selectedFile);

        if (!selectedFile || !fs.existsSync(target)) {
          clearWizardAll(db, ids.keys);
          await reply("❌ El archivo ya no existe.");
          return true;
        }

        fs.unlinkSync(target);
        clearWizardAll(db, ids.keys);
        await reply(`✅ Archivo eliminado: *${selectedFile}*`);
        return true;
      }

      return false;
    } catch (e: any) {
      try {
        const wz = getWizardAny(db, ids.keys);
        const tmpFilePath = String(wz?.data?.tmpFilePath || "");
        if (tmpFilePath && fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        clearWizardAll(db, ids.keys);
      } catch {}

      await reply(`❌ Error en archivos: ${String(e?.message || e).slice(0, 180)}`);
      return true;
    } finally {
      db.close();
    }
  },
};
