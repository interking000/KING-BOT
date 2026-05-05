import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";

const execFileAsync = promisify(execFile);

type OkResult = {
  status: "success";
  usuario: string;
  contraseña: string;
  expira_en_dias: number;
  expira_el: string;
  limite: number;
};

type ErrResult = {
  status: "error";
  msg: string;
};

function out(obj: OkResult | ErrResult): never {
  process.stdout.write(JSON.stringify(obj));
  process.exit(obj.status === "success" ? 0 : 1);
}

function err(msg: string): never {
  out({ status: "error", msg });
}

function ok(data: OkResult): never {
  out(data);
}

function isValidUser(u: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}$/.test(String(u || "").trim());
}

function isValidJid(s: string) {
  return /^[0-9]+(@s\.whatsapp\.net|@lid)$/.test(String(s || "").trim());
}

async function sh(
  cmd: string,
  timeout = 20000,
  maxBuffer = 8 * 1024 * 1024
): Promise<string> {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "").trim();
}

async function commandExists(cmd: string): Promise<boolean> {
  try {
    await execFileAsync("bash", ["-lc", `command -v ${cmd}`], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.promises.access(p);
    return true;
  } catch {
    return false;
  }
}

async function userExists(user: string): Promise<boolean> {
  try {
    await execFileAsync("id", [user], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function sqliteValue(dbPath: string, sql: string): Promise<string> {
  const { stdout } = await execFileAsync("sqlite3", [dbPath, sql], {
    timeout: 15000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return String(stdout || "").trim();
}

async function getExpireDate(days: number): Promise<string> {
  return await sh(`date -d "+${days} days" "+%Y-%m-%d"`, 8000, 256 * 1024);
}

async function consumeResellerCredits(
  dbPath: string,
  jid: string,
  deviceLimit: number,
  username: string,
  planDays: number
): Promise<void> {
  if (!(await commandExists("sqlite3"))) {
    err("Falta sqlite3 (no puedo validar revendedor)");
  }

  if (!(await fileExists(dbPath))) {
    err(`No existe DB sqlite: ${dbPath}`);
  }

  const hasResellers = await sqliteValue(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type='table' AND name='resellers' LIMIT 1;"
  );
  if (hasResellers !== "resellers") {
    err("DB sin tabla resellers");
  }

  const requiredCols = [
    "credits_bank",
    "credits_used",
    "users_sold",
    "locked_reason",
    "locked_at",
    "expires_at",
    "active",
  ];

  for (const col of requiredCols) {
    const exists = await sqliteValue(
      dbPath,
      `SELECT 1 FROM pragma_table_info('resellers') WHERE name='${col}' LIMIT 1;`
    );
    if (exists !== "1") {
      err(
        "Schema resellers incompleto (faltan columnas credits_bank/credits_used/users_sold/locked_reason/locked_at/expires_at/active)"
      );
    }
  }

  const sql = `
.parameter init
.parameter set @jid '${jid.replace(/'/g, "''")}'
.parameter set @device_limit ${deviceLimit}
.parameter set @username '${username.replace(/'/g, "''")}'
.parameter set @plan_days ${planDays}

BEGIN IMMEDIATE;

UPDATE resellers
SET active = 0,
    locked_reason = COALESCE(locked_reason,'EXPIRED'),
    locked_at = COALESCE(locked_at, (strftime('%s','now')*1000))
WHERE jid = @jid
  AND active = 1
  AND expires_at <= (strftime('%s','now')*1000);

UPDATE resellers
SET credits_used = credits_used + @device_limit,
    users_sold = users_sold + 1
WHERE jid = @jid
  AND active = 1
  AND expires_at > (strftime('%s','now')*1000)
  AND (credits_bank - credits_used) >= @device_limit;

SELECT
  CASE
    WHEN (SELECT COUNT(1) FROM resellers WHERE jid=@jid) = 0 THEN -2
    WHEN (SELECT active FROM resellers WHERE jid=@jid) = 0 THEN -1
    WHEN changes() = 0 THEN 0
    ELSE 1
  END AS result;

UPDATE resellers
SET active = 0,
    locked_reason = 'NO_CREDIT',
    locked_at = (strftime('%s','now')*1000)
WHERE jid = @jid
  AND active = 1
  AND (credits_bank - credits_used) <= 0;

COMMIT;
`;

  const escapedSql = sql
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/`/g, "\\`");

  const { stdout } = await execFileAsync(
    "bash",
    ["-lc", `printf "%b" "${escapedSql}" | sqlite3 ${JSON.stringify(dbPath)}`],
    {
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
    }
  );

  const result = String(stdout || "").trim().split("\n").pop()?.trim() || "";

  switch (result) {
    case "1": {
      const hasLedger = await sqliteValue(
        dbPath,
        "SELECT name FROM sqlite_master WHERE type='table' AND name='reseller_ledger' LIMIT 1;"
      );

      if (hasLedger === "reseller_ledger") {
        const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

        const ledgerSql = `
.parameter init
.parameter set @id '${id.replace(/'/g, "''")}'
.parameter set @jid '${jid.replace(/'/g, "''")}'
.parameter set @u '${username.replace(/'/g, "''")}'
.parameter set @plan_days ${planDays}
.parameter set @device_limit ${deviceLimit}

BEGIN;
INSERT INTO reseller_ledger(id,reseller_jid,action,delta_days,delta_users,username,plan_days,actor_jid,created_at,note,meta_json)
VALUES(@id,@jid,'SELL_CREATE',0,1,@u,@plan_days,@jid,(strftime('%s','now')*1000),'auto','{}');
COMMIT;
`;

        const escapedLedgerSql = ledgerSql
          .replace(/\\/g, "\\\\")
          .replace(/"/g, '\\"')
          .replace(/\$/g, "\\$")
          .replace(/`/g, "\\`");

        try {
          await execFileAsync(
            "bash",
            ["-lc", `printf "%b" "${escapedLedgerSql}" | sqlite3 ${JSON.stringify(dbPath)}`],
            {
              timeout: 15000,
              maxBuffer: 2 * 1024 * 1024,
            }
          );
        } catch {
          // no romper venta
        }
      }
      return;
    }
    case "0":
      err(`Revendedor sin crédito suficiente (necesita ${deviceLimit})`);
    case "-1":
      err("Revendedor vencido/bloqueado");
    case "-2":
      err("Revendedor no existe en DB");
    default:
      err(`Error validando revendedor (resultado: ${result})`);
  }
}

async function setSystemPassword(user: string, pass: string): Promise<void> {
  try {
    await execFileAsync(
      "bash",
      ["-lc", `echo ${JSON.stringify(`${user}:${pass}`)} | chpasswd`],
      { timeout: 10000, maxBuffer: 512 * 1024 }
    );
    return;
  } catch {}

  try {
    await execFileAsync(
      "bash",
      ["-lc", `echo -e ${JSON.stringify(`${pass}\n${pass}`)} | passwd ${JSON.stringify(user)}`],
      { timeout: 15000, maxBuffer: 512 * 1024 }
    );
    return;
  } catch {
    err("No pude cambiar la clave del sistema (shadow)");
  }
}

async function main() {
  if (process.getuid && process.getuid() !== 0) {
    err("Debe ejecutarse como root");
  }

  const user = String(process.argv[2] || "").trim();
  const pass = String(process.argv[3] || "").trim();
  const daysRaw = String(process.argv[4] || "").trim();
  const limitRaw = String(process.argv[5] || "").trim();

  if (process.argv.length !== 6) {
    err("Uso: crear_usuario.ts USUARIO CLAVE DIAS LIMITE");
  }

  if (!/^[0-9]+$/.test(daysRaw)) err("DIAS inválido (solo números)");
  if (!/^[0-9]+$/.test(limitRaw)) err("LIMITE inválido (solo números)");

  const days = Number(daysRaw);
  const limit = Number(limitRaw);

  if (days < 1) err("DIAS inválido (>= 1)");
  if (limit < 1) err("LIMITE inválido (>= 1)");

  if (!isValidUser(user)) {
    err("USUARIO inválido (3-32 chars, letras/números/._-)");
  }

  if (pass.length < 4 || pass.length > 32) {
    err("CLAVE inválida (4-32 caracteres)");
  }

  if (pass.includes(":") || pass.includes("\n") || pass.includes("\r")) {
    err("CLAVE inválida");
  }

  if (await userExists(user)) {
    err(`El usuario ${user} ya existe`);
  }

  const expDate = await getExpireDate(days);

  const resellerJid = String(process.env.RESELLER_JID || "").trim();
  const sqliteDb = String(process.env.SQLITE_DB || "/root/KING-BOT/data/kingbot.sqlite").trim();

  if (resellerJid) {
    if (!isValidJid(resellerJid)) err("RESELLER_JID inválido");
    await consumeResellerCredits(sqliteDb, resellerJid, limit, user, days);
  }

  await execFileAsync(
    "useradd",
    ["-m", "-s", "/bin/false", "-c", `${limit},${pass}`, "-e", expDate, user],
    { timeout: 15000 }
  );

  await setSystemPassword(user, pass);

  const legacyDb = "/root/usuarios.db";
  if (await fileExists(legacyDb)) {
    await fs.promises.appendFile(legacyDb, `${user} ${limit}\n`, "utf8");
  }

  const passDir = "/etc/SSHPlus/senha";
  if (await fileExists(passDir)) {
    await fs.promises.mkdir(path.dirname(`${passDir}/${user}`), { recursive: true });
    await fs.promises.writeFile(`${passDir}/${user}`, pass, "utf8");
    try {
      await fs.promises.chmod(`${passDir}/${user}`, 0o600);
    } catch {}
  }

  ok({
    status: "success",
    usuario: user,
    contraseña: pass,
    expira_en_dias: days,
    expira_el: expDate,
    limite: limit,
  });
}

main().catch((e: any) => {
  err(String(e?.message || "ERROR"));
});
