import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type SuccessExistsFalse = {
  status: "success";
  existe: false;
  usuario: string;
};

type SuccessExistsTrue = {
  status: "success";
  existe: true;
  usuario: string;
  activo: boolean;
  limite: number | null;
  expira_el: string;
  dias_restantes: number | null;
  hora_servidor: string;
};

type ErrorResult = {
  status: "error";
  msg: string;
};

function out(obj: SuccessExistsFalse | SuccessExistsTrue | ErrorResult): never {
  process.stdout.write(JSON.stringify(obj));
  process.exit(obj.status === "error" ? 1 : 0);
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

async function getExpireDate(user: string): Promise<string> {
  try {
    const raw = await sh(
      `chage -l ${JSON.stringify(user)} | awk -F': ' '/Account expires/{print $2}'`
    );

    const clean = raw.trim().toLowerCase();

    if (!clean || clean === "never") return "never";

    return await sh(`date -d ${JSON.stringify(raw)} +%F`);
  } catch {
    return "unknown";
  }
}

async function getRemainingDays(expIso: string): Promise<{
  activo: boolean;
  dias: number | null;
}> {
  if (!expIso || expIso === "never" || expIso === "unknown") {
    return { activo: true, dias: null };
  }

  try {
    const now = Math.floor(Date.now() / 1000);
    const exp = Number(
      await sh(`date -d "${expIso} 23:59:59" +%s`)
    );

    if (!exp) return { activo: true, dias: null };

    const diff = Math.floor((exp - now) / 86400);

    if (diff < 0) {
      return { activo: false, dias: 0 };
    }

    return { activo: true, dias: diff };
  } catch {
    return { activo: true, dias: null };
  }
}

async function getLimit(user: string): Promise<number | null> {
  try {
    const gecos = await sh(`getent passwd ${JSON.stringify(user)} | cut -d: -f5`);
    const first = (gecos.split(",")[0] || "").trim();

    if (/^[0-9]+$/.test(first)) {
      return Number(first);
    }

    return null;
  } catch {
    return null;
  }
}

async function main() {
  const user = String(process.argv[2] || "").trim();

  if (process.argv.length !== 3) {
    err("Uso: user_info.ts USUARIO");
  }

  if (!isValidUser(user)) {
    err("USUARIO inválido");
  }

  if (!(await userExists(user))) {
    out({
      status: "success",
      existe: false,
      usuario: user,
    });
  }

  const expIso = await getExpireDate(user);
  const { activo, dias } = await getRemainingDays(expIso);
  const limite = await getLimit(user);

  const horaServidor = await sh(`date '+%Y-%m-%d %H:%M:%S %z'`);

  out({
    status: "success",
    existe: true,
    usuario: user,
    activo,
    limite,
    expira_el: expIso,
    dias_restantes: dias,
    hora_servidor: horaServidor,
  });
}

main().catch((e: any) => {
  err(String(e?.message || "ERROR"));
});
