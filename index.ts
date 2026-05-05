import dotenv from "dotenv";
dotenv.config({ path: "/root/KING-BOT/.env" });

import * as baileys from "@whiskeysockets/baileys";
import chalk from "chalk";
import readlineSync from "readline-sync";
import fs from "fs";
import * as pinoNS from "pino";
import qrcode from "qrcode-terminal";

const pinoFactory: any = (pinoNS as any).default ? (pinoNS as any).default : (pinoNS as any);

const sessionFolder = "./session";
const credsPath = `${sessionFolder}/creds.json`;

if (!fs.existsSync(sessionFolder)) fs.mkdirSync(sessionFolder, { recursive: true });

let usarCodigo = false;
let numero = "";

let reconnecting = false;
let sockGlobal: any = null;

// cache del handler para NO importarlo en cada mensaje
let handleMessageCached: any = null;
let handlerLoading: Promise<any> | null = null;

async function getHandleMessage() {
  if (handleMessageCached) return handleMessageCached;
  if (!handlerLoading) {
    handlerLoading = import("./handler.js").then((mod) => {
      if (typeof mod?.handleMessage !== "function") {
        throw new Error("handler.js no exporta handleMessage()");
      }
      handleMessageCached = mod.handleMessage;
      return handleMessageCached;
    });
  }
  return handlerLoading;
}

process.on("unhandledRejection", (reason: any) => {
  console.error(chalk.red("❌ unhandledRejection:"), reason?.message || reason);
});
process.on("uncaughtException", (err: any) => {
  console.error(chalk.red("❌ uncaughtException:"), err?.message || err);
});

async function main() {
  console.clear();
  console.log(chalk.cyanBright.bold("══════════════════════════════"));
  console.log(chalk.magentaBright.bold("       KING•BOT v1.0"));
  console.log(chalk.cyanBright.bold("══════════════════════════════"));

  if (!fs.existsSync(credsPath)) {
    console.log(chalk.green("1.") + " Conectar con código QR");
    console.log(chalk.green("2.") + " Conectar con código de 8 dígitos");

    const opcion = readlineSync.question(chalk.yellow("Elige una opción (1 o 2): "));
    usarCodigo = opcion === "2";

    if (usarCodigo) {
      numero = readlineSync.question(chalk.yellow("Ingresa tu número (ej: 5218144380378): "));
      numero = String(numero).replace(/[\s+\-()]/g, "");
      if (!/^\d{8,20}$/.test(numero)) {
        console.log(chalk.red("❌ Número inválido. Solo dígitos con código país (sin +)."));
        process.exit(1);
      }
    }
  }

  await startBot();
}

async function startBot() {
  if (reconnecting) return;
  reconnecting = true;

  try {
    const { state, saveCreds } = await baileys.useMultiFileAuthState("session");
    const { version } = await baileys.fetchLatestBaileysVersion();

    try {
      sockGlobal?.end?.(new Error("restart"));
    } catch {}

    const logger = pinoFactory({ level: "silent" });

    const sock = baileys.makeWASocket({
      version,
      logger,
      auth: {
        creds: state.creds,
        keys: baileys.makeCacheableSignalKeyStore(state.keys, logger),
      },
      browser: ["Ubuntu", "Chrome", "108.0.5359.125"],
      keepAliveIntervalMs: 20_000,
      markOnlineOnConnect: true,
      connectTimeoutMs: 60_000,
      defaultQueryTimeoutMs: 60_000,
      syncFullHistory: false,
    });

    sockGlobal = sock;
    sock.ev.on("creds.update", saveCreds);

    // Pre-carga del handler (evita tener que mandar comandos 2 veces)
    await getHandleMessage();

    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      const code = (lastDisconnect?.error as any)?.output?.statusCode;

      if (qr && !usarCodigo && !fs.existsSync(credsPath)) {
        console.log(chalk.cyanBright("\n📲 Escaneá este QR (WhatsApp > Dispositivos vinculados)\n"));
        qrcode.generate(qr, { small: true });
        console.log("");
      }

      if (connection === "open") {
        console.log(chalk.greenBright("✅ ¡Conectado correctamente!"));
        reconnecting = false;

        if (usarCodigo && !state.creds.registered && !fs.existsSync(credsPath)) {
          try {
            const pairing = await sock.requestPairingCode(numero);
            console.log(
              chalk.yellow("Código de emparejamiento (8 dígitos):"),
              chalk.greenBright.bold(pairing)
            );
            console.log(chalk.gray("WhatsApp > Dispositivos vinculados > Vincular > Usar código"));
          } catch (e) {
            console.log(chalk.red("❌ Error al generar el código:"), e);
          }
        }
      }

      if (connection === "close") {
        console.log(chalk.red("Conexión cerrada. Código:"), code);

        const reconectar = code !== baileys.DisconnectReason.loggedOut;
        if (!reconectar) {
          console.log(chalk.redBright("Sesión finalizada. Borra 'session' y vuelve a vincular."));
          reconnecting = false;
          return;
        }

        reconnecting = false;
        console.log(chalk.blue("Reconectando..."));
        setTimeout(() => {
          startBot().catch((e) => console.error("startBot error:", e));
        }, 1500);
      }
    });

    sock.ev.on("messages.upsert", async ({ messages }) => {
      try {
        if (!messages?.length) return;

        const handleMessage = await getHandleMessage();

        for (const msg of messages) {
          const jid = msg.key?.remoteJid || "";
          if (!msg.message) continue;
          if (msg.key?.fromMe) continue;
          if (jid === "status@broadcast") continue;

          await handleMessage(sock, msg);
        }
      } catch (err) {
        console.error(chalk.red("❌ Error procesando mensaje:"), err);
      }
    });

    reconnecting = false;
    return sock;
  } catch (e: any) {
    reconnecting = false;
    console.error(chalk.red("❌ Error iniciando el bot:"), e?.message || e);
    setTimeout(() => startBot().catch(() => {}), 2000);
    return null;
  }
}

main();
