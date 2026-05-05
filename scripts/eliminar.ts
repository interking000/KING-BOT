import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";

const execFileAsync = promisify(execFile);

type OkResult = {
  status: "success";
  action: "delete";
  usuario: string;
  locked: boolean;
  killed: number;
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

async function userExists(user: string): Promise<boolean> {
  try {
    await execFileAsync("id", [user], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await fs.promises.access(path);
    return true;
  } catch {
    return false;
  }
}

async function killSessions(user: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      "pgrep",
      ["-u", user],
      { timeout: 8000 }
    );

    const pids = String(stdout || "")
      .split("\n")
      .map(p => p.trim())
      .filter(Boolean);

    if (pids.length === 0) return 0;

    await execFileAsync("pkill", ["-KILL", "-u", user], { timeout: 8000 });

    return pids.length;
  } catch {
    return 0;
  }
}

async function main() {
  const user = String(process.argv[2] || "").trim();

  if (process.argv.length !== 3) {
    err("Uso: eliminar.ts USUARIO");
  }

  if (!isValidUser(user)) {
    err("Usuario inválido");
  }

  if (user === "root") {
    err("No podés eliminar root 😅");
  }

  if (!(await userExists(user))) {
    err(`El usuario ${user} no existe`);
  }

  // 🔒 lock primero
  let locked = false;
  try {
    await execFileAsync("usermod", ["-L", user], { timeout: 8000 });
    locked = true;
  } catch {}

  // 🔪 kill sesiones
  const killed = await killSessions(user);

  // 🧹 limpiar archivos externos

  const paths = [
    `/root/ADMRufu/userSSH/${user}.pass`,
    `/etc/SSHPlus/senha/${user}`,
  ];

  for (const p of paths) {
    try {
      await fs.promises.unlink(p);
    } catch {}
  }

  // limpiar usuarios.db SIN bash (seguro)
  const usuariosDb = "/root/usuarios.db";
  if (await fileExists(usuariosDb)) {
    try {
      const content = await fs.promises.readFile(usuariosDb, "utf8");

      const filtered = content
        .split("\n")
        .filter(line => !line.startsWith(`${user} `))
        .join("\n");

      await fs.promises.writeFile(usuariosDb, filtered, "utf8");
    } catch {}
  }

  // ❌ eliminar user (incluye home)
  try {
    await execFileAsync("userdel", ["-r", user], { timeout: 15000 });
  } catch {
    err("No pude eliminar al usuario (userdel falló)");
  }

  ok({
    status: "success",
    action: "delete",
    usuario: user,
    locked,
    killed,
  });
}

main().catch((e) => {
  err(String(e?.message || "ERROR"));
});
