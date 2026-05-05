import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const BOT_NAME = process.env.BOT_NAME || "BOT";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const CREATE_SCRIPT = path.resolve("dist/scripts/crear_usuario.js");

const WZ_NAME = "crear_user";
const APK_DIR = path.resolve("media", "apk");

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
}

/* Hora correcta Buenos Aires */
function getCurrentHour() {
  return new Intl.DateTimeFormat("es-AR", {
    timeZone: "America/Argentina/Buenos_Aires",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
}

/* Formato DD/MM/YYYY */
function formatExpireDate(date: string) {
  if (!date) return "-";

  const p = date.split("-");
  if (p.length !== 3) return date;

  return `${p[2]}/${p[1]}/${p[0]}`;
}

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");

  if (s.endsWith("@c.us"))
    s = s.replace("@c.us", "@s.whatsapp.net");

  return s;
}

function getSenderIds(m: any) {
  const cands = [
    m?.sender,
    m?.key?.participant,
    m?.key?.remoteJid,
  ]
    .map(normalize)
    .filter(Boolean);

  const jid =
    cands.find(x => x.endsWith("@s.whatsapp.net")) || null;

  const lid =
    cands.find(x => x.endsWith("@lid")) || null;

  const keys = Array.from(
    new Set([jid, lid].filter(Boolean))
  ) as string[];

  return { jid, lid, keys };
}

function pickOwnerKey(ids: any) {
  return ids.lid || ids.jid || ids.keys[0] || "";
}

function isAdmin(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db
      .prepare(
        "SELECT jid FROM admins WHERE jid=? AND active=1 LIMIT 1"
      )
      .get(k);

    if (r) return true;
  }

  return false;
}

function setWizardAll(db: any, keys: string[], step: string, data: any) {
  for (const k of keys) {
    db.prepare(`
      INSERT OR REPLACE INTO wizards
      (sender,name,step,data_json,updated_at)
      VALUES(?,?,?,?,?)
    `).run(
      k,
      WZ_NAME,
      step,
      JSON.stringify(data || {}),
      now()
    );
  }
}

function getWizardAny(db: any, keys: string[]) {
  for (const k of keys) {
    const r = db.prepare(
      "SELECT step,data_json FROM wizards WHERE sender=? AND name=?"
    ).get(k, WZ_NAME) as any;

    if (!r) continue;

    return {
      step: r.step,
      data: JSON.parse(r.data_json || "{}")
    };
  }

  return null;
}

function clearWizardAll(db: any, keys: string[]) {
  for (const k of keys) {
    db.prepare(
      "DELETE FROM wizards WHERE sender=? AND name=?"
    ).run(k, WZ_NAME);
  }
}

function insertOwnerAndAccount(
  db: any,
  ownerKey: string,
  username: string,
  days: number,
  limit: number
) {
  const t = now();
  const expiresAt = t + days * 86400000;

  db.prepare(`
    INSERT OR REPLACE INTO user_owners
    (username, owner_jid, created_at, last_action_at, notes)
    VALUES(
      ?,?,
      COALESCE((SELECT created_at FROM user_owners WHERE username=?),?),
      ?,
      COALESCE((SELECT notes FROM user_owners WHERE username=?),NULL)
    )
  `).run(username, ownerKey, username, t, t, username);

  db.prepare(`
    INSERT OR REPLACE INTO accounts(
      username,
      created_by_jid,
      plan_days,
      device_limit,
      created_at,
      expires_at,
      status,
      last_renew_at,
      last_pass_change_at
    )
    VALUES(
      ?,?,
      ?,?,
      COALESCE((SELECT created_at FROM accounts WHERE username=?),?),
      ?,
      'ACTIVE',
      COALESCE((SELECT last_renew_at FROM accounts WHERE username=?),NULL),
      COALESCE((SELECT last_pass_change_at FROM accounts WHERE username=?),NULL)
    )
  `).run(
    username,
    ownerKey,
    days,
    limit,
    username,
    t,
    expiresAt,
    username,
    username
  );
}

function getAnyLocalApk(): string | null {
  try {
    if (!fs.existsSync(APK_DIR)) return null;

    const file = fs.readdirSync(APK_DIR,{withFileTypes:true})
      .filter(x=>x.isFile())
      .map(x=>x.name)
      .find(f=>f.toLowerCase().endsWith(".apk"));

    if (!file) return null;

    return path.join(APK_DIR,file);
  } catch {
    return null;
  }
}

async function sendApkLocal(conn:any,chatId:string,quoted:any,apkPath:string,username:string,password:string){

  await conn.sendMessage(chatId,{
    document:{url:apkPath},
    mimetype:"application/vnd.android.package-archive",
    fileName:path.basename(apkPath),
    caption:
`📲 *APK OFICIAL*

🤖 ${BOT_NAME}

👤 Usuario: \`${username}\`
🔐 Clave: \`${password}\``
  },{quoted});

}

export default {

command:["crear_user"],
private:true,
wizard:true,

async run({conn,m}:any){

if(m.isGroup) return;

const chatId=m.key.remoteJid;

const reply=(t:string)=>
conn.sendMessage(chatId,{text:t},{quoted:m});

const ids=getSenderIds(m);
const db=openDb();

try{

if(!isAdmin(db,ids.keys)){
return reply("❌ Solo admins pueden usar este comando.");
}

setWizardAll(db,ids.keys,"ASK_USER",{});

return reply(
`👑 *${BOT_NAME}*

Modo administrador activo

Enviá el usuario`
);

}
finally{
db.close();
}

},

async onText({conn,m,text}:any){

if(m.isGroup) return false;

const chatId=m.key.remoteJid;

const reply=(t:string)=>
conn.sendMessage(chatId,{text:t},{quoted:m});

const ids=getSenderIds(m);
const db=openDb();

try{

const wz=getWizardAny(db,ids.keys);
if(!wz) return false;

const msg=String(text||"").trim();

if(wz.step==="ASK_USER"){

setWizardAll(db,ids.keys,"ASK_PASS",{username:msg});

return reply("Enviá la clave");

}

if(wz.step==="ASK_PASS"){

setWizardAll(db,ids.keys,"ASK_DAYS",{
...wz.data,
password:msg
});

return reply("¿Cuántos días?");

}

if(wz.step==="ASK_DAYS"){

const days=Number(msg);

if(!Number.isFinite(days)||days<=0){
return reply("❌ Número inválido");
}

setWizardAll(db,ids.keys,"ASK_LIMIT",{
...wz.data,
days
});

return reply("¿Cuántos dispositivos?");

}

if(wz.step==="ASK_LIMIT"){

const limit=Number(msg);

if(!Number.isFinite(limit)||limit<=0){
return reply("❌ Número inválido");
}

const {username,password,days}=wz.data;

try{

const {stdout}=await execFileAsync(
"node",
[
CREATE_SCRIPT,
username,
password,
String(days),
String(limit)
],
{
env:{
...process.env,
SQLITE_DB:DB_PATH
},
timeout:30000,
maxBuffer:8*1024*1024
}
);

const result=JSON.parse(String(stdout||"{}").trim());

const realUser=String(result.usuario||username);
const realPass=String(result.contraseña||password);
const realDays=Number(result.expira_en_dias||days);
const realLimit=Number(result.limite||limit);

const expireDate=formatExpireDate(result.expira_el);
const createdHour=getCurrentHour();

const ownerKey=pickOwnerKey(ids);

insertOwnerAndAccount(
db,
ownerKey,
realUser,
realDays,
realLimit
);

clearWizardAll(db,ids.keys);

await reply(

`👑 *${BOT_NAME}*

━━━━━━━━━━━━━━━━━━
✅ *USUARIO CREADO*
━━━━━━━━━━━━━━━━━━

👤 Usuario: \`${realUser}\`
🔐 Clave: \`${realPass}\`

📱 Límite: ${realLimit}
📆 Días: ${realDays}

📅 Vence el: ${expireDate}
🕒 De la hora: ${createdHour}

━━━━━━━━━━━━━━━━━━
🚀 Usuario listo para usar`

);

const apk=getAnyLocalApk();

if(apk){
await sendApkLocal(conn,chatId,m,apk,realUser,realPass);
}

return true;

}
catch(e:any){

clearWizardAll(db,ids.keys);

const errMsg=String(
e?.stdout||
e?.stderr||
e?.message||
"Error creando usuario"
).trim();

return reply(`❌ ${errMsg}`);

}

}

return true;

}
finally{
db.close();
}

}

};
