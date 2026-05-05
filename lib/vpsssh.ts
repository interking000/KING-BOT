import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VpsNodeRow } from "./vpsdb.js";

const execFileAsync = promisify(execFile);

function clean(v: unknown) {
  return String(v ?? "").trim();
}

function q(v: unknown) {
  return JSON.stringify(String(v ?? ""));
}

function sshTarget(node: VpsNodeRow) {
  return `${clean(node.ssh_user)}@${clean(node.host)}`;
}

function sshArgs(node: VpsNodeRow) {
  return [
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "ConnectTimeout=8",
    "-p",
    String(node.port || 22),
  ];
}

export type VpsTestResult = {
  ok: boolean;
  status: "OK" | "FAIL";
  message: string;
  stdout: string;
  stderr: string;
};

export async function testRemoteVps(node: VpsNodeRow): Promise<VpsTestResult> {
  const cmd = `echo KINGBOT_VPS_OK`;

  try {
    const { stdout, stderr } = await execFileAsync(
      "sshpass",
      [
        "-p",
        node.ssh_key,
        "ssh",
        ...sshArgs(node),
        sshTarget(node),
        cmd,
      ],
      {
        timeout: 12000,
        maxBuffer: 1024 * 1024,
      }
    );

    const out = clean(stdout);
    const err = clean(stderr);

    if (out.includes("KINGBOT_VPS_OK")) {
      return {
        ok: true,
        status: "OK",
        message: "Conexión SSH correcta.",
        stdout: out,
        stderr: err,
      };
    }

    return {
      ok: false,
      status: "FAIL",
      message: "La VPS respondió, pero no devolvió la marca esperada.",
      stdout: out,
      stderr: err,
    };
  } catch (e: any) {
    const stdout = clean(e?.stdout);
    const stderr = clean(e?.stderr || e?.message);

    let msg = "No se pudo conectar a la VPS.";

    if (/Permission denied/i.test(stderr)) {
      msg = "Acceso SSH rechazado. Usuario o key incorrecta.";
    } else if (/Connection refused/i.test(stderr)) {
      msg = "La VPS rechazó la conexión. Puerto SSH cerrado o servicio apagado.";
    } else if (/timed out/i.test(stderr) || /timeout/i.test(stderr)) {
      msg = "Tiempo de espera agotado al conectar a la VPS.";
    } else if (/No route to host/i.test(stderr)) {
      msg = "No hay ruta hacia la VPS.";
    } else if (/Could not resolve hostname/i.test(stderr)) {
      msg = "No se pudo resolver el host o dominio.";
    } else if (/Host key verification failed/i.test(stderr)) {
      msg = "Falló la verificación del host SSH.";
    } else if (/sshpass/i.test(stderr) && /not found/i.test(stderr)) {
      msg = "Falta instalar sshpass en la VPS principal.";
    }

    return {
      ok: false,
      status: "FAIL",
      message: msg,
      stdout,
      stderr,
    };
  }
}

function expiryDateFromDays(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + Number(days || 0));
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export async function createUserOnRemoteVps(input: {
  node: VpsNodeRow;
  username: string;
  password: string;
  days: number;
  limit: number;
}) {
  const node = input.node;
  const username = clean(input.username);
  const password = clean(input.password);
  const days = Number(input.days || 0);
  const limit = Number(input.limit || 1);

  if (!username) throw new Error("Username vacío.");
  if (!password) throw new Error("Password vacía.");

  const expiry = expiryDateFromDays(days);

  const remoteCmd = `
set -e
id ${q(username)} >/dev/null 2>&1 && exit 91
useradd -M -s /bin/false ${q(username)}
echo ${q(`${username}:${password}`)} | chpasswd
usermod -c ${q(`${limit},${password}`)} ${q(username)}
chage -E ${q(expiry)} ${q(username)}
getent passwd ${q(username)}
`.trim();

  try {
    const { stdout, stderr } = await execFileAsync(
      "sshpass",
      [
        "-p",
        node.ssh_key,
        "ssh",
        ...sshArgs(node),
        sshTarget(node),
        remoteCmd,
      ],
      {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      }
    );

    return {
      ok: true,
      stdout: clean(stdout),
      stderr: clean(stderr),
      message: "Usuario creado correctamente en VPS remota.",
    };
  } catch (e: any) {
    const stdout = clean(e?.stdout);
    const stderr = clean(e?.stderr || e?.message);

    if (e?.code === 91) {
      throw new Error("El usuario ya existe en la VPS remota.");
    }

    throw new Error(
      clean(stderr || stdout || "REMOTE_CREATE_FAIL") || "REMOTE_CREATE_FAIL"
    );
  }
}

export async function renewUserOnRemoteVps(input: {
  node: VpsNodeRow;
  username: string;
  days: number;
}) {
  const node = input.node;
  const username = clean(input.username);
  const days = Number(input.days || 0);

  if (!username) throw new Error("Username vacío.");
  if (days < 1) throw new Error("Días inválidos.");

  const remoteCmd = `
set -e
node /root/KING-BOT/dist/scripts/renovar_usuario.js ${q(username)} ${q(String(days))}
`.trim();

  try {
    const { stdout, stderr } = await execFileAsync(
      "sshpass",
      [
        "-p",
        node.ssh_key,
        "ssh",
        ...sshArgs(node),
        sshTarget(node),
        remoteCmd,
      ],
      {
        timeout: 30000,
        maxBuffer: 1024 * 1024,
      }
    );

    return {
      ok: true,
      stdout: clean(stdout),
      stderr: clean(stderr),
      message: "Usuario renovado correctamente en VPS remota.",
    };
  } catch (e: any) {
    const stdout = clean(e?.stdout);
    const stderr = clean(e?.stderr || e?.message);

    throw new Error(
      clean(stderr || stdout || "REMOTE_RENEW_FAIL") || "REMOTE_RENEW_FAIL"
    );
  }
}
