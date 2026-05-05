import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

type Cfg = {
  cache_txt: string;
  cache_json: string;
  watch_log: string;
  journal_since: string;
  max_conn: number;
  max_ips: number;
  auto_block: boolean;
};

const userSessions = new Map<string, Map<string, number>>();

function ts() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function append(file: string, msg: string) {
  fs.appendFileSync(file, msg + "\n");
}

function readCfg(): Cfg {
  let raw: any = {};
  try {
    raw = JSON.parse(fs.readFileSync("/root/KING-BOT/data/limitador.json", "utf8"));
  } catch {}

  return {
    cache_txt: raw.cache_txt || "/root/KING-BOT/data/dropbear_cache.txt",
    cache_json: raw.cache_json || "/root/KING-BOT/data/dropbear_cache.json",
    watch_log: raw.watch_log || "/root/KING-BOT/data/dropbear_watch.log",
    journal_since: raw.journal_since || "24 hours ago",
    max_conn: raw.max_conn || 2,
    max_ips: raw.max_ips || 1,
    auto_block: raw.auto_block ?? true,
  };
}

async function killUser(user: string) {
  try {
    await execFileAsync("pkill", ["-KILL", "-u", user]);
  } catch {}
}

async function blockUser(user: string) {
  try {
    await execFileAsync("node", [
      "/root/KING-BOT/dist/scripts/bloqueos.js",
      "lock",
      user,
    ]);
  } catch {}
}

function registerSession(user: string, ip: string) {
  if (!userSessions.has(user)) {
    userSessions.set(user, new Map());
  }

  const ips = userSessions.get(user)!;
  ips.set(ip, (ips.get(ip) || 0) + 1);
}

function getStats(user: string) {
  const ips = userSessions.get(user);
  if (!ips) return { total: 0, ipCount: 0 };

  let total = 0;
  for (const v of ips.values()) total += v;

  return {
    total,
    ipCount: ips.size,
  };
}

async function enforce(cfg: Cfg, user: string, ip: string) {
  const stats = getStats(user);

  if (stats.total > cfg.max_conn || stats.ipCount > cfg.max_ips) {
    append(cfg.watch_log, `🚨 ANTI-SHARE user=${user} ip=${ip} total=${stats.total} ips=${stats.ipCount}`);

    await killUser(user);

    if (cfg.auto_block) {
      await blockUser(user);
      append(cfg.watch_log, `🔒 USER BLOQUEADO: ${user}`);
    }
  }
}

function start(cfg: Cfg) {
  append(cfg.watch_log, `🔥 anti-sharing iniciado`);

  const j = spawn("journalctl", [
    "-u",
    "dropbear",
    "-o",
    "cat",
    "--since",
    cfg.journal_since,
    "-f",
  ]);

  j.stdout.setEncoding("utf8");

  j.stdout.on("data", async (chunk: string) => {
    const lines = chunk.split("\n");

    for (const line of lines) {
      if (!line.includes("Password auth succeeded")) continue;

      const user = line.match(/'([^']+)'/)?.[1];
      const ip = line.match(/from ([0-9.]+)/)?.[1];

      if (!user || !ip) continue;

      registerSession(user, ip);

      append(cfg.watch_log, `${ts()} login user=${user} ip=${ip}`);

      await enforce(cfg, user, ip);
    }
  });

  j.on("exit", () => {
    append(cfg.watch_log, "⚠️ watcher murió, reiniciando...");
    setTimeout(() => start(cfg), 2000);
  });
}

function main() {
  if (process.getuid && process.getuid() !== 0) {
    console.error("Debe ejecutarse como root");
    process.exit(1);
  }

  const cfg = readCfg();
  start(cfg);
}

main();
