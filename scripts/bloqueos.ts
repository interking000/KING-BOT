import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type Action = "lock" | "unlock";

type OkResult = {
  status: "success";
  action: Action;
  usuario: string;
  locked: boolean;
  killed: number;
};

type ErrResult = {
  status: "error";
  msg: string;
};

function jsonOut(obj: OkResult | ErrResult) {
  process.stdout.write(JSON.stringify(obj));
}

function jsonErr(msg: string): never {
  jsonOut({ status: "error", msg });
  process.exit(1);
}

function isValidUser(u: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$/.test(String(u || "").trim());
}

async function userExists(user: string): Promise<boolean> {
  try {
    await execFileAsync("id", [user], { timeout: 8000 });
    return true;
  } catch {
    return false;
  }
}

async function isLocked(user: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("getent", ["shadow", user], {
      timeout: 8000,
    });

    const parts = String(stdout || "").trim().split(":");
    const shadowHash = parts[1] || "";

    return (
      !!shadowHash &&
      (shadowHash.startsWith("!") || shadowHash.startsWith("*"))
    );
  } catch {
    return false;
  }
}

async function killSessions(user: string): Promise<number> {
  try {
    const before = await execFileAsync("pgrep", ["-u", user])
      .then((r) => r.stdout.trim().split("\n").filter(Boolean).length)
      .catch(() => 0);

    await execFileAsync("pkill", ["-KILL", "-u", user], { timeout: 8000 }).catch(() => {});

    const after = await execFileAsync("pgrep", ["-u", user])
      .then((r) => r.stdout.trim().split("\n").filter(Boolean).length)
      .catch(() => 0);

    return before >= after ? before - after : 0;
  } catch {
    return 0;
  }
}

async function lockUser(user: string) {
  try {
    await execFileAsync("usermod", ["-L", user], { timeout: 8000 });
  } catch (e: any) {
    jsonErr("Error usermod -L: " + e.message);
  }

  const killed = await killSessions(user);

  if (await isLocked(user)) {
    jsonOut({
      status: "success",
      action: "lock",
      usuario: user,
      locked: true,
      killed,
    });
    return;
  }

  try {
    await execFileAsync("passwd", ["-l", user], { timeout: 8000 });
  } catch (e: any) {
    jsonErr("Error passwd -l: " + e.message);
  }

  if (await isLocked(user)) {
    jsonOut({
      status: "success",
      action: "lock",
      usuario: user,
      locked: true,
      killed,
    });
    return;
  }

  jsonErr("No pude bloquear al usuario");
}

async function unlockUser(user: string) {
  try {
    await execFileAsync("usermod", ["-U", user], { timeout: 8000 });
  } catch (e: any) {
    jsonErr("Error usermod -U: " + e.message);
  }

  try {
    await execFileAsync("passwd", ["-u", user], { timeout: 8000 });
  } catch (e: any) {
    jsonErr("Error passwd -u: " + e.message);
  }

  if (await isLocked(user)) {
    jsonErr("No pude desbloquear al usuario (sigue bloqueado)");
  }

  jsonOut({
    status: "success",
    action: "unlock",
    usuario: user,
    locked: false,
    killed: 0,
  });
}

async function main() {
  // 🔥 ROOT CHECK (CLAVE)
  if (process.getuid && process.getuid() !== 0) {
    jsonErr("Debe ejecutarse como root");
  }

  const action = String(process.argv[2] || "").trim() as Action;
  const user = String(process.argv[3] || "").trim();

  if (process.argv.length !== 4) {
    jsonErr("Uso: bloqueos.ts lock|unlock USUARIO");
  }

  if (action !== "lock" && action !== "unlock") {
    jsonErr(`Acción inválida: ${action}`);
  }

  if (!isValidUser(user)) {
    jsonErr("Usuario inválido");
  }

  if (!(await userExists(user))) {
    jsonErr(`El usuario ${user} no existe`);
  }

  // 🔥 LOG SISTEMA (auditoría)
  try {
    await execFileAsync("logger", [
      `[KINGBOT] ${action.toUpperCase()} user=${user}`,
    ]);
  } catch {}

  if (action === "lock") {
    await lockUser(user);
    return;
  }

  await unlockUser(user);
}

main().catch((e: any) => {
  jsonErr(String(e?.message || "ERROR"));
});
