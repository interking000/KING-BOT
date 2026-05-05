import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type OkResult = {
  status: "success";
  usuario: string;
  dias: number;
  anterior: string;
  nuevo: string;
  base: "now" | "current_expiry";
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

function isValidUser(u: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}$/.test(u);
}

async function sh(cmd: string, timeout = 10000) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer: 512 * 1024,
  });
  return String(stdout || "").trim();
}

async function userExists(user: string): Promise<boolean> {
  try {
    await execFileAsync("id", [user], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

async function getExpireEpoch(user: string): Promise<number> {
  try {
    const raw = await sh(
      `chage -l ${JSON.stringify(user)} | awk -F': ' '/Account expires/{print $2}'`
    );

    const clean = raw.trim().toLowerCase();

    if (!clean || clean === "never") return 0;

    const epochStr = await sh(`date -d ${JSON.stringify(raw)} +%s`);
    return Number(epochStr) || 0;
  } catch {
    return 0;
  }
}

async function epochToYmd(epoch: number): Promise<string> {
  return await sh(`date -d "@${epoch}" +%Y-%m-%d`);
}

async function main() {
  const user = String(process.argv[2] || "").trim();
  const daysRaw = String(process.argv[3] || "").trim();

  if (process.argv.length !== 4) {
    err("Uso: renovar_usuario.ts USUARIO DIAS");
  }

  if (!isValidUser(user)) {
    err("USUARIO inválido");
  }

  if (!(await userExists(user))) {
    err(`El usuario ${user} no existe`);
  }

  if (!/^[0-9]+$/.test(daysRaw)) {
    err("DIAS inválido (solo números)");
  }

  const days = Number(daysRaw);

  if (days < 1 || days > 3650) {
    err("DIAS fuera de rango (1 a 3650)");
  }

  const now = Math.floor(Date.now() / 1000);
  const currentExpire = await getExpireEpoch(user);

  let base = now;
  let baseLabel: "now" | "current_expiry" = "now";

  if (currentExpire > now) {
    base = currentExpire;
    baseLabel = "current_expiry";
  }

  const newExpire = base + days * 86400;

  const newDate = await epochToYmd(newExpire);
  const oldDate = currentExpire ? await epochToYmd(currentExpire) : "none";

  try {
    await execFileAsync("chage", ["-E", newDate, user], { timeout: 8000 });
  } catch {
    err("Error aplicando nueva fecha de expiración");
  }

  out({
    status: "success",
    usuario: user,
    dias: days,
    anterior: oldDate,
    nuevo: newDate,
    base: baseLabel,
  });
}

main().catch((e: any) => {
  err(String(e?.message || "ERROR"));
});
