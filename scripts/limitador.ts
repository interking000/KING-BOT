import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = "/root/KING-BOT";
const DATA = path.join(ROOT, "data");
const CONF = path.join(DATA, "limitador.json");
const LOG = path.join(DATA, "limitador.log");
const STATE = path.join(DATA, "limitador_state.json");

const WHITELIST = ["root", "ubuntu", "admin"];
const HARD_LIMIT = 50;
const JOURNAL_SINCE = "24 hours ago";

type LockState = { until: number };

type PersistedState = {
  locks: Record<string, LockState>;
  peerMap: Record<string, string>;
  pidMap: Record<string, string>;
};

type Session = {
  user: string;
  ip: string;
  pid: number;
  peerPort: number;
};

function log(msg: string) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
}

function readJSON<T>(file: string, def: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return def;
  }
}

function writeJSON(file: string, data: unknown) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

async function sh(cmd: string) {
  const { stdout } = await execFileAsync("bash", ["-lc", cmd]);
  return String(stdout || "").trim();
}

async function shSafe(cmd: string) {
  try {
    return await sh(cmd);
  } catch {
    return "";
  }
}

function shellQuote(s: string) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

async function userExists(user: string) {
  try {
    await execFileAsync("id", [user]);
    return true;
  } catch {
    return false;
  }
}

async function getLimit(user: string): Promise<number> {
  try {
    const out = await sh(`getent passwd ${user} | cut -d: -f5`);
    const lim = Number(out.split(",")[0]);
    return lim > 0 ? lim : 1;
  } catch {
    return 1;
  }
}

async function lockUser(user: string) {
  try {
    await execFileAsync("usermod", ["-L", user]);
  } catch {}
}

async function unlockUser(user: string) {
  try {
    await execFileAsync("usermod", ["-U", user]);
  } catch {}
}

async function blockIp(ip: string) {
  try {
    await execFileAsync("ipset", ["add", "limiter", ip, "timeout", "600"]);
  } catch {}
}

async function resolveUserFromPid(pid: number): Promise<string> {
  const cmd = `
journalctl --no-pager --since ${shellQuote(JOURNAL_SINCE)} \
| grep -F "dropbear[${pid}]" \
| grep -F "Password auth succeeded for" \
| tail -n 1 \
| sed -n "s/.*Password auth succeeded for '\\([^']\\+\\)'.*/\\1/p"
`;
  return (await shSafe(cmd)).trim();
}

async function resolveUserFromPeerPort(peerPort: number): Promise<string> {
  const cmd = `
journalctl --no-pager --since ${shellQuote(JOURNAL_SINCE)} \
| grep -F "from 127.0.0.1:${peerPort}" \
| grep -F "Password auth succeeded for" \
| tail -n 1 \
| sed -n "s/.*Password auth succeeded for '\\([^']\\+\\)'.*/\\1/p"
`;
  return (await shSafe(cmd)).trim();
}

async function getRawSockets(port: number) {
  const out = await shSafe(`
PORT=${port}
ss -tnpH state established "( sport = :$PORT or dport = :$PORT )" \
| awk '/users:\\(\\("dropbear"/{
  pid=""; peer=""; ip="";
  if (match($0,/pid=([0-9]+)/,a)) pid=a[1];
  split($4,a1,":"); split($5,a2,":");
  peer = (a1[2]==PORT ? a2[2] : a1[2]);
  ip   = (a1[2]==PORT ? a2[1] : a1[1]);
  if(pid!="" && peer!="") print pid, peer, ip;
}' PORT="$PORT"
`);

  const res: { pid: number; peerPort: number; ip: string }[] = [];
  for (const line of out.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const peerPort = Number(parts[1]);
    const ip = String(parts[2] || "").trim();
    if (!Number.isFinite(pid) || !Number.isFinite(peerPort) || !ip) continue;
    res.push({ pid, peerPort, ip });
  }
  return res;
}

async function getSessions(port: number, persisted: PersistedState): Promise<Session[]> {
  const raws = await getRawSockets(port);
  const res: Session[] = [];
  const seen = new Set<string>();

  for (const s of raws) {
    let user = "";

    user = await resolveUserFromPid(s.pid);
    if (!user) user = await resolveUserFromPeerPort(s.peerPort);
    if (!user) user = persisted.pidMap[String(s.pid)] || persisted.peerMap[String(s.peerPort)] || "";

    user = user.trim();
    if (!user) continue;
    if (WHITELIST.includes(user)) continue;
    if (!(await userExists(user))) continue;

    persisted.pidMap[String(s.pid)] = user;
    persisted.peerMap[String(s.peerPort)] = user;

    const key = `${user}|${s.peerPort}|${s.ip}`;
    if (seen.has(key)) continue;
    seen.add(key);

    res.push({
      user,
      ip: s.ip,
      pid: s.pid,
      peerPort: s.peerPort,
    });
  }

  return res;
}

async function killUserSessionsByJournal(user: string, port: number) {
  const cmd = `
PORT=${port}
for peer in $(journalctl --no-pager --since '24 hours ago' | grep "Password auth succeeded for '${user}'" | sed -n "s/.*from 127.0.0.1:\\([0-9]\\+\\).*/\\1/p" | tail -n 20); do
  ss -tnpH state established "( sport = :$PORT or dport = :$PORT )" \\
  | awk -v P="$PORT" -v PEER="$peer" '/users:\\(\\("dropbear"/{
      pid="";
      if (match($0,/pid=([0-9]+)/,m)) pid=m[1];
      split($4,x,":"); split($5,y,":");
      pp=(x[2]==P?y[2]:x[2]);
      if (pid!="" && pp==PEER) print pid;
    }' \\
  | while read -r pid; do
      pkill -KILL -P "$pid" 2>/dev/null || true
      kill -KILL "$pid" 2>/dev/null || true
      pkill -KILL -P "$pid" 2>/dev/null || true
    done
done
pkill -KILL -u "${user}" 2>/dev/null || true
`;
  await shSafe(cmd);
}

function sleep(sec: number) {
  return new Promise((r) => setTimeout(r, sec * 1000));
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });

  const rawState = readJSON<Partial<PersistedState>>(STATE, {});
  const persisted: PersistedState = {
    locks: rawState.locks || {},
    peerMap: rawState.peerMap || {},
    pidMap: rawState.pidMap || {},
  };

  log("🔥 LIMITADOR MODO DIOS INICIADO");

  while (true) {
    try {
      const cfg = readJSON<any>(CONF, {});
      const PORT = Number(cfg.port || 90);
      const SCAN = Number(cfg.scan_sec || 0.1);
      const LOCK_SEC = Number(cfg.lock_sec || 4);
      const ENABLED = Boolean(cfg.enabled);

      if (!ENABLED) {
        await sleep(SCAN);
        continue;
      }

      persisted.locks = persisted.locks || {};
      persisted.peerMap = persisted.peerMap || {};
      persisted.pidMap = persisted.pidMap || {};

      const sessions = await getSessions(PORT, persisted);

      const count: Record<string, number> = {};
      const userIps: Record<string, Set<string>> = {};
      const activePeerMap: Record<string, string> = {};
      const activePidMap: Record<string, string> = {};

      for (const s of sessions) {
        count[s.user] = (count[s.user] || 0) + 1;

        if (!userIps[s.user]) userIps[s.user] = new Set();
        userIps[s.user].add(s.ip);

        activePeerMap[String(s.peerPort)] = s.user;
        activePidMap[String(s.pid)] = s.user;
      }

      persisted.peerMap = activePeerMap;
      persisted.pidMap = activePidMap;

      const now = Math.floor(Date.now() / 1000);

      for (const user of Object.keys(persisted.locks)) {
        const lk = persisted.locks[user];
        if (!lk) continue;

        if (now > lk.until) {
          await unlockUser(user);
          delete persisted.locks[user];
          log(`🔓 UNLOCK ${user}`);
        } else {
          await killUserSessionsByJournal(user, PORT);
        }
      }

      for (const user of Object.keys(count)) {
        const total = count[user];
        const lim = await getLimit(user);
        const ips = userIps[user] || new Set<string>();
        const isLocked = !!persisted.locks[user];

        const hardAttack = total > HARD_LIMIT;
        const multiIp = ips.size > 1;
        const excess = total > lim;
        const violating = hardAttack || multiIp || excess;

        if (!violating) continue;
        if (isLocked) continue;

        if (hardAttack) {
          log(`💀 HARD ATTACK ${user} (${total})`);
        } else if (multiIp) {
          log(`🚨 MULTI-IP ${user}`);
          for (const ip of ips) {
            await blockIp(ip);
          }
        } else {
          log(`⚠️ EXCESO ${user} ${total}/${lim}`);
        }

        await killUserSessionsByJournal(user, PORT);
        await lockUser(user);
        persisted.locks[user] = { until: now + LOCK_SEC };
      }

      writeJSON(STATE, persisted);
      await sleep(SCAN);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`❌ ERROR ${msg}`);
      await sleep(1);
    }
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  log(`💥 FATAL ${msg}`);
  process.exit(1);
});
