import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = "/root/KING-BOT";
const DATA = path.join(ROOT, "data");
const CONF = path.join(DATA, "torrent.json");
const LOG = path.join(DATA, "torrent.log");
const STATE = path.join(DATA, "torrent_state.json");

type Config = {
  enabled: boolean;
  port: number;
  loop_iface: string;
  torrent_block: boolean;
  per_user_mbps: number;
  log_sec: number;
  journal_since: string;
};

type Session = {
  user: string;
  peerPort: number;
};

type State = {
  startedAt: number;
  lastApplyAt: number;
  torrentBlock: boolean;
  perUserMbps: number;
  loopIface: string;
  port: number;
  activeUsers: string[];
  activePeerPorts: number[];
};

const DEFAULT_CONFIG: Config = {
  enabled: true,
  port: 90,
  loop_iface: "lo",
  torrent_block: true,
  per_user_mbps: 2.5,
  log_sec: 15,
  journal_since: "2 hours ago",
};

function log(msg: string) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\n`);
}

function readJSON<T>(file: string, def: T): T {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed === null || parsed === undefined) return def;
    return parsed as T;
  } catch {
    return def;
  }
}

function writeJSON(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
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

function sleep(sec: number) {
  return new Promise((r) => setTimeout(r, sec * 1000));
}

async function userExists(user: string) {
  try {
    await execFileAsync("id", [user]);
    return true;
  } catch {
    return false;
  }
}

function uniq<T>(arr: T[]) {
  return Array.from(new Set(arr));
}

function shellQuote(s: string) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

async function getDropbearSockets(port: number): Promise<{ pid: number; peerPort: number }[]> {
  const cmd = `
PORT=${port}
ss -tnpH state established "( sport = :$PORT or dport = :$PORT )" \
| awk '/users:\\(\\("dropbear"/{
  pid=""; peer="";
  if (match($0,/pid=([0-9]+)/,a)) pid=a[1];
  split($4,a1,":"); split($5,a2,":");
  peer = (a1[2]==PORT ? a2[2] : a1[2]);
  if(pid!="" && peer!="") print pid, peer;
}' PORT="$PORT"
`;
  const out = await shSafe(cmd);
  const res: { pid: number; peerPort: number }[] = [];

  for (const line of out.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    const pid = Number(parts[0]);
    const peerPort = Number(parts[1]);
    if (!Number.isFinite(pid) || !Number.isFinite(peerPort)) continue;
    res.push({ pid, peerPort });
  }

  return res;
}

async function resolveUserFromPeerPort(peerPort: number, journalSince: string): Promise<string> {
  const cmd = `
journalctl --no-pager --since ${shellQuote(journalSince)} \
| grep -F "from 127.0.0.1:${peerPort}" \
| grep -F "Password auth succeeded for" \
| tail -n 1 \
| sed -n "s/.*Password auth succeeded for '\\([^']\\+\\)'.*/\\1/p"
`;
  const out = await shSafe(cmd);
  return out.trim();
}

async function getSessions(port: number, journalSince: string): Promise<Session[]> {
  const sockets = await getDropbearSockets(port);
  const res: Session[] = [];
  const seen = new Set<string>();

  for (const s of sockets) {
    const user = (await resolveUserFromPeerPort(s.peerPort, journalSince)).trim();
    if (!user) continue;
    if (!(await userExists(user))) continue;

    const key = `${user}|${s.peerPort}`;
    if (seen.has(key)) continue;
    seen.add(key);

    res.push({
      user,
      peerPort: s.peerPort,
    });
  }

  return res;
}

function classIdFromPeerPort(peerPort: number) {
  return 1000 + (peerPort % 50000);
}

function prefSport(peerPort: number) {
  return 10000 + (peerPort % 20000);
}

function prefDport(peerPort: number) {
  return 40000 + (peerPort % 20000);
}

async function ensureRoot(loopIface: string) {
  const out = await shSafe(`tc qdisc show dev ${loopIface}`);
  if (out.includes("htb 2:")) return;

  await shSafe(`tc qdisc del dev ${loopIface} root 2>/dev/null || true`);
  await shSafe(`tc qdisc add dev ${loopIface} root handle 2: htb default 2999`);
  await shSafe(`tc class add dev ${loopIface} parent 2: classid 2:1 htb rate 10gbit ceil 10gbit`);
  await shSafe(`tc class add dev ${loopIface} parent 2:1 classid 2:2999 htb rate 10gbit ceil 10gbit`);
  await shSafe(`tc qdisc add dev ${loopIface} parent 2:2999 fq_codel`);
}

async function applyPerUserLimit(loopIface: string, peerPort: number, mbit: number) {
  const classId = classIdFromPeerPort(peerPort);
  const ps = prefSport(peerPort);
  const pd = prefDport(peerPort);

  await ensureRoot(loopIface);

  await shSafe(
    `tc class replace dev ${loopIface} parent 2:1 classid 2:${classId} htb rate ${mbit}mbit ceil ${mbit}mbit`
  );
  await shSafe(`tc qdisc replace dev ${loopIface} parent 2:${classId} fq_codel`);

  await shSafe(
    `tc filter replace dev ${loopIface} protocol ip parent 2:0 prio ${ps} u32 match ip sport ${peerPort} 0xffff flowid 2:${classId}`
  );
  await shSafe(
    `tc filter replace dev ${loopIface} protocol ip parent 2:0 prio ${pd} u32 match ip dport ${peerPort} 0xffff flowid 2:${classId}`
  );
}

async function removePerUserLimit(loopIface: string, peerPort: number) {
  const classId = classIdFromPeerPort(peerPort);
  const ps = prefSport(peerPort);
  const pd = prefDport(peerPort);

  await shSafe(`tc filter del dev ${loopIface} parent 2:0 prio ${ps} 2>/dev/null || true`);
  await shSafe(`tc filter del dev ${loopIface} parent 2:0 prio ${pd} 2>/dev/null || true`);
  await shSafe(`tc qdisc del dev ${loopIface} parent 2:${classId} 2>/dev/null || true`);
  await shSafe(`tc class del dev ${loopIface} classid 2:${classId} 2>/dev/null || true`);
}

async function clearAllTc(loopIface: string, oldPorts: number[]) {
  for (const p of oldPorts) {
    await removePerUserLimit(loopIface, p);
  }
  await shSafe(`tc qdisc del dev ${loopIface} root 2>/dev/null || true`);
}

async function applyTorrentBlock(enabled: boolean) {
  const chain = "KINGBOT_TORRENT";

  if (!enabled) {
    await shSafe(`iptables -D FORWARD -j ${chain} 2>/dev/null || true`);
    await shSafe(`iptables -D OUTPUT -j ${chain} 2>/dev/null || true`);
    await shSafe(`iptables -F ${chain} 2>/dev/null || true`);
    await shSafe(`iptables -X ${chain} 2>/dev/null || true`);
    return;
  }

  await shSafe(`iptables -N ${chain} 2>/dev/null || true`);
  await shSafe(
    `iptables -C FORWARD -j ${chain} 2>/dev/null || iptables -I FORWARD 1 -j ${chain}`
  );
  await shSafe(
    `iptables -C OUTPUT -j ${chain} 2>/dev/null || iptables -I OUTPUT 1 -j ${chain}`
  );

  const ports = ["6881:6889", "6969", "51413", "16881"];

  for (const p of ports) {
    await shSafe(
      `iptables -C ${chain} -p tcp --dport ${p} -j REJECT 2>/dev/null || iptables -A ${chain} -p tcp --dport ${p} -j REJECT`
    );
    await shSafe(
      `iptables -C ${chain} -p udp --dport ${p} -j REJECT 2>/dev/null || iptables -A ${chain} -p udp --dport ${p} -j REJECT`
    );
    await shSafe(
      `iptables -C ${chain} -p tcp --sport ${p} -j REJECT 2>/dev/null || iptables -A ${chain} -p tcp --sport ${p} -j REJECT`
    );
    await shSafe(
      `iptables -C ${chain} -p udp --sport ${p} -j REJECT 2>/dev/null || iptables -A ${chain} -p udp --sport ${p} -j REJECT`
    );
  }
}

async function main() {
  fs.mkdirSync(DATA, { recursive: true });

  if (!fs.existsSync(CONF)) {
    writeJSON(CONF, DEFAULT_CONFIG);
  }

  if (!fs.existsSync(STATE)) {
    writeJSON(STATE, {
      startedAt: Date.now(),
      lastApplyAt: 0,
      torrentBlock: true,
      perUserMbps: 2.5,
      loopIface: "lo",
      port: 90,
      activeUsers: [],
      activePeerPorts: [],
    } satisfies State);
  }

  log("🔥 TORRENT GUARD INICIADO");

  while (true) {
    try {
      const cfgRaw = readJSON<Partial<Config>>(CONF, {});
      const cfg: Config = {
        ...DEFAULT_CONFIG,
        ...(cfgRaw || {}),
      };

      const oldState = readJSON<State>(STATE, {
        startedAt: Date.now(),
        lastApplyAt: 0,
        torrentBlock: true,
        perUserMbps: 2.5,
        loopIface: cfg.loop_iface,
        port: cfg.port,
        activeUsers: [],
        activePeerPorts: [],
      });

      if (!cfg.enabled) {
        await clearAllTc(cfg.loop_iface, oldState.activePeerPorts || []);
        await applyTorrentBlock(false);
        await sleep(cfg.log_sec);
        continue;
      }

      await applyTorrentBlock(Boolean(cfg.torrent_block));

      const sessions = await getSessions(cfg.port, cfg.journal_since);
      const peerPorts = uniq(sessions.map((s) => s.peerPort));
      const users = uniq(sessions.map((s) => s.user));
      const perUser = Number(cfg.per_user_mbps || 2.5);

      for (const s of sessions) {
        await applyPerUserLimit(cfg.loop_iface, s.peerPort, perUser);
      }

      for (const oldPort of oldState.activePeerPorts || []) {
        if (!peerPorts.includes(oldPort)) {
          await removePerUserLimit(cfg.loop_iface, oldPort);
        }
      }

      const state: State = {
        startedAt: oldState.startedAt || Date.now(),
        lastApplyAt: Date.now(),
        torrentBlock: Boolean(cfg.torrent_block),
        perUserMbps: perUser,
        loopIface: cfg.loop_iface,
        port: Number(cfg.port || 90),
        activeUsers: users,
        activePeerPorts: peerPorts,
      };

      writeJSON(STATE, state);

      if (users.length > 0) {
        log(
          `✅ activo loop=${cfg.loop_iface} port=${cfg.port} per_user=${perUser}mbit users=${users.length} torrent=${cfg.torrent_block ? "on" : "off"}`
        );
      } else {
        log(
          `✅ activo loop=${cfg.loop_iface} port=${cfg.port} per_user=${perUser}mbit sin_usuarios torrent=${cfg.torrent_block ? "on" : "off"}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`❌ ERROR ${msg}`);
    }

    const cfg = readJSON<Partial<Config>>(CONF, {});
    const sec = Number(cfg.log_sec || DEFAULT_CONFIG.log_sec || 15);
    await sleep(sec);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  log(`💥 FATAL ${msg}`);
  process.exit(1);
});
