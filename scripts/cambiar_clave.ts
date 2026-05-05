import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";

const execFileAsync = promisify(execFile);

type OkResult = {
  status: "success";
  usuario: string;
  msg: string;
};

type ErrResult = {
  status: "error";
  msg: string;
};

function out(obj: OkResult | ErrResult): never {
  process.stdout.write(JSON.stringify(obj));
  process.exit(obj.status === "success" ? 0 : 1);
}

function ok(usuario: string, msg: string): never {
  out({ status: "success", usuario, msg });
}

function err(msg: string): never {
  out({ status: "error", msg });
}

function isValidUser(u: string) {
  return /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}$/.test(String(u || "").trim());
}

async function sh(cmd: string, timeout = 15000, maxBuffer = 4 * 1024 * 1024) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd], {
    timeout,
    maxBuffer,
  });
  return String(stdout || "").trim();
}

async function userExists(user: string): Promise<boolean> {
  try {
    await execFileAsync("id", [user], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.promises.access(filePath);
    return true;
  } catch {
    return false;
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

async function getGecos(user: string): Promise<string> {
  try {
    return await sh(`getent passwd ${JSON.stringify(user)} | cut -d: -f5 || true`, 8000, 256 * 1024);
  } catch {
    return "";
  }
}

function getPrefixFromGecos(oldGecos: string): string {
  const gecos = String(oldGecos || "").trim();

  if (!gecos) return "1";

  if (gecos.includes(",")) {
    const prefix = gecos.split(",")[0]?.trim();
    return prefix || "1";
  }

  if (/^[0-9]+$/.test(gecos)) return gecos;

  return "1";
}

async function main() {
  if (process.getuid && process.getuid() !== 0) {
    err("Debe ejecutarse como root");
  }

  const user = String(process.argv[2] || "").trim();
  const pass = String(process.argv[3] || "").trim();

  if (process.argv.length !== 4) {
    err("Uso: cambiar_clave.ts USUARIO CLAVE");
  }

  if (!isValidUser(user)) {
    err("USUARIO inválido (3-32 chars, letras/números/._-)");
  }

  if (pass.length < 4 || pass.length > 32) {
    err("CLAVE inválida (4-32 caracteres)");
  }

  if (pass.includes(":") || pass.includes("\n") || pass.includes("\r")) {
    err("CLAVE inválida");
  }

  if (!(await userExists(user))) {
    err(`El usuario ${user} no existe`);
  }

  await setSystemPassword(user, pass);

  if (await fileExists("/etc/SSHPlus/senha")) {
    try {
      await fs.promises.mkdir("/etc/SSHPlus/senha", { recursive: true });
      await fs.promises.writeFile(`/etc/SSHPlus/senha/${user}`, pass, "utf8");
      try {
        await fs.promises.chmod(`/etc/SSHPlus/senha/${user}`, 0o600);
      } catch {}
    } catch {}
  }

  if (await fileExists("/root/ADMRufu/userSSH")) {
    try {
      await fs.promises.mkdir("/root/ADMRufu/userSSH", { recursive: true });
      await fs.promises.writeFile(`/root/ADMRufu/userSSH/${user}.pass`, pass, "utf8");
      try {
        await fs.promises.chmod(`/root/ADMRufu/userSSH/${user}.pass`, 0o600);
      } catch {}
    } catch {}
  }

  const oldGecos = await getGecos(user);
  const prefix = getPrefixFromGecos(oldGecos);

  try {
    await execFileAsync("usermod", ["-c", `${prefix},${pass}`, user], { timeout: 10000 });
  } catch {}

  ok(user, "Contraseña actualizada");
}

main().catch((e: any) => {
  err(String(e?.message || "ERROR"));
});

