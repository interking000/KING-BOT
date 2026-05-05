import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

export type VpsRoleType = "REVENDEDORES" | "USO_PERSONAL";
export type VpsCheckStatus = "OK" | "FAIL" | "NEVER";
export type VpsPriceAdjustMode = "NONE" | "UP" | "DOWN";
export type AccountTargetType = "MAIN" | "REMOTE";

export type VpsNodeRow = {
  id: number;
  owner_jid: string;
  label: string;
  role_type: VpsRoleType;
  host: string;
  port: number;
  ssh_user: string;
  ssh_key: string;
  active: number;

  price_adjust_mode: VpsPriceAdjustMode;
  price_adjust_percent: number;

  last_check_at: number | null;
  last_check_status: VpsCheckStatus;
  last_error: string | null;

  created_at: number;
  updated_at: number;
  notes: string | null;
};

export type MainVpsInfo = {
  label: string;
  enabled: boolean;
};

export type ResolvedTarget =
  | {
      target_type: "MAIN";
      label: string;
      host: "LOCAL";
      role_type: "USO_PERSONAL" | "REVENDEDORES";
      price_adjust_mode: "NONE";
      price_adjust_percent: 0;
    }
  | {
      target_type: "REMOTE";
      node: VpsNodeRow;
    };

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function now() {
  return Date.now();
}

function clean(v: unknown) {
  return String(v ?? "").trim();
}

function up(v: unknown) {
  return clean(v).toUpperCase();
}

function toInt(v: unknown, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toNum(v: unknown, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function toBool01(v: unknown, fallback = true) {
  const s = clean(v).toLowerCase();
  if (s === "1" || s === "true") return true;
  if (s === "0" || s === "false") return false;
  return fallback;
}

function assertRole(role: string): VpsRoleType {
  const r = up(role);
  if (r !== "REVENDEDORES" && r !== "USO_PERSONAL") {
    throw new Error(`role_type inválido: ${role}`);
  }
  return r as VpsRoleType;
}

function assertAdjustMode(mode: string): VpsPriceAdjustMode {
  const m = up(mode);
  if (m !== "NONE" && m !== "UP" && m !== "DOWN") {
    throw new Error(`price_adjust_mode inválido: ${mode}`);
  }
  return m as VpsPriceAdjustMode;
}

function assertPercent(percent: number) {
  if (!Number.isFinite(percent) || percent < 0 || percent > 90) {
    throw new Error(`price_adjust_percent inválido: ${percent}`);
  }
  return percent;
}

function normalizeNode(row: any): VpsNodeRow {
  return {
    id: Number(row.id),
    owner_jid: clean(row.owner_jid),
    label: clean(row.label),
    role_type: assertRole(row.role_type),
    host: clean(row.host),
    port: toInt(row.port, 22),
    ssh_user: clean(row.ssh_user),
    ssh_key: String(row.ssh_key ?? ""),
    active: row.active ? 1 : 0,

    price_adjust_mode: assertAdjustMode(row.price_adjust_mode || "NONE"),
    price_adjust_percent: toNum(row.price_adjust_percent, 0),

    last_check_at: row.last_check_at == null ? null : Number(row.last_check_at),
    last_check_status: (row.last_check_status || "NEVER") as VpsCheckStatus,
    last_error: row.last_error == null ? null : String(row.last_error),

    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    notes: row.notes == null ? null : String(row.notes),
  };
}

export function getDbPath() {
  return DB_PATH;
}

export function getSetting(key: string, fallback = "") {
  const db = openDb();
  try {
    const row = db
      .prepare(`SELECT value FROM settings WHERE key=? LIMIT 1`)
      .get(clean(key)) as { value?: string } | undefined;
    return row?.value ?? fallback;
  } finally {
    db.close();
  }
}

export function setSetting(key: string, value: string) {
  const db = openDb();
  try {
    db.prepare(`
      INSERT INTO settings(key,value)
      VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).run(clean(key), String(value ?? ""));
  } finally {
    db.close();
  }
}

export function getMainVpsInfo(): MainVpsInfo {
  return {
    label: getSetting("MAIN_VPS_LABEL", "Principal"),
    enabled: toBool01(getSetting("MAIN_VPS_ENABLED", "1"), true),
  };
}

export function setMainVpsLabel(label: string) {
  const name = clean(label);
  if (!name) throw new Error("Nombre principal vacío");
  setSetting("MAIN_VPS_LABEL", name);
}

export function setMainVpsEnabled(enabled: boolean) {
  setSetting("MAIN_VPS_ENABLED", enabled ? "1" : "0");
}

export function getVpsMaxCount(): number {
  return toInt(getSetting("VPS_MAX_COUNT", "4"), 4);
}

export function getVpsMaxRevendedores(): number {
  return toInt(getSetting("VPS_MAX_REVENDEDORES", "1"), 1);
}

export function getVpsMaxUsoPersonal(): number {
  return toInt(getSetting("VPS_MAX_USO_PERSONAL", "3"), 3);
}

export function countOwnerVps(ownerJid: string, onlyActive?: boolean): number {
  const db = openDb();
  try {
    let sql = `SELECT COUNT(*) AS c FROM vps_nodes WHERE owner_jid=?`;
    const params: any[] = [clean(ownerJid)];

    if (typeof onlyActive === "boolean") {
      sql += ` AND active=?`;
      params.push(onlyActive ? 1 : 0);
    }

    const row = db.prepare(sql).get(...params) as { c: number };
    return Number(row?.c || 0);
  } finally {
    db.close();
  }
}

export function countOwnerVpsByRole(
  ownerJid: string,
  roleType: VpsRoleType,
  onlyActive?: boolean
): number {
  const db = openDb();
  try {
    let sql = `
      SELECT COUNT(*) AS c
      FROM vps_nodes
      WHERE owner_jid=?
        AND role_type=?
    `;
    const params: any[] = [clean(ownerJid), assertRole(roleType)];

    if (typeof onlyActive === "boolean") {
      sql += ` AND active=?`;
      params.push(onlyActive ? 1 : 0);
    }

    const row = db.prepare(sql).get(...params) as { c: number };
    return Number(row?.c || 0);
  } finally {
    db.close();
  }
}

export function canAddVps(ownerJid: string) {
  const used = countOwnerVps(ownerJid);
  const max = getVpsMaxCount();

  return {
    used,
    max,
    remaining: Math.max(0, max - used),
    allowed: used < max,
  };
}

export function canUseRole(ownerJid: string, roleType: VpsRoleType) {
  const role = assertRole(roleType);
  const used = countOwnerVpsByRole(ownerJid, role, false);
  const max = role === "REVENDEDORES" ? getVpsMaxRevendedores() : getVpsMaxUsoPersonal();

  return {
    role_type: role,
    used,
    max,
    remaining: Math.max(0, max - used),
    allowed: used < max,
  };
}

export function listOwnerVps(ownerJid: string, onlyActive?: boolean): VpsNodeRow[] {
  const db = openDb();
  try {
    let sql = `
      SELECT *
      FROM vps_nodes
      WHERE owner_jid=?
    `;
    const params: any[] = [clean(ownerJid)];

    if (typeof onlyActive === "boolean") {
      sql += ` AND active=?`;
      params.push(onlyActive ? 1 : 0);
    }

    sql += ` ORDER BY active DESC, label COLLATE NOCASE ASC, id ASC`;

    const rows = db.prepare(sql).all(...params) as any[];
    return rows.map(normalizeNode);
  } finally {
    db.close();
  }
}

export function listOwnerVpsByRole(
  ownerJid: string,
  roleType: VpsRoleType,
  onlyActive?: boolean
): VpsNodeRow[] {
  const db = openDb();
  try {
    let sql = `
      SELECT *
      FROM vps_nodes
      WHERE owner_jid=?
        AND role_type=?
    `;
    const params: any[] = [clean(ownerJid), assertRole(roleType)];

    if (typeof onlyActive === "boolean") {
      sql += ` AND active=?`;
      params.push(onlyActive ? 1 : 0);
    }

    sql += ` ORDER BY active DESC, label COLLATE NOCASE ASC, id ASC`;

    const rows = db.prepare(sql).all(...params) as any[];
    return rows.map(normalizeNode);
  } finally {
    db.close();
  }
}

export function getVpsById(ownerJid: string, id: number): VpsNodeRow | null {
  const db = openDb();
  try {
    const row = db
      .prepare(`
        SELECT *
        FROM vps_nodes
        WHERE owner_jid=? AND id=?
        LIMIT 1
      `)
      .get(clean(ownerJid), Number(id)) as any;

    return row ? normalizeNode(row) : null;
  } finally {
    db.close();
  }
}

export function getVpsByLabel(ownerJid: string, label: string): VpsNodeRow | null {
  const db = openDb();
  try {
    const row = db
      .prepare(`
        SELECT *
        FROM vps_nodes
        WHERE owner_jid=? AND lower(label)=lower(?)
        LIMIT 1
      `)
      .get(clean(ownerJid), clean(label)) as any;

    return row ? normalizeNode(row) : null;
  } finally {
    db.close();
  }
}

export function getSingleActiveResellerNode(ownerJid: string): VpsNodeRow | null {
  const db = openDb();
  try {
    const row = db
      .prepare(`
        SELECT *
        FROM vps_nodes
        WHERE owner_jid=?
          AND role_type='REVENDEDORES'
          AND active=1
        ORDER BY updated_at DESC, id DESC
        LIMIT 1
      `)
      .get(clean(ownerJid)) as any;

    return row ? normalizeNode(row) : null;
  } finally {
    db.close();
  }
}

export function insertVps(input: {
  owner_jid: string;
  label: string;
  role_type: VpsRoleType;
  host: string;
  port?: number;
  ssh_user?: string;
  ssh_key: string;
  active?: boolean;
  price_adjust_mode?: VpsPriceAdjustMode;
  price_adjust_percent?: number;
  notes?: string | null;
}) {
  const db = openDb();
  try {
    const owner_jid = clean(input.owner_jid);
    const label = clean(input.label);
    const role_type = assertRole(input.role_type);
    const host = clean(input.host);
    const port = toInt(input.port ?? 22, 22);
    const ssh_user = clean(input.ssh_user || "root");
    const ssh_key = String(input.ssh_key ?? "");
    const active = input.active === false ? 0 : 1;
    const price_adjust_mode = assertAdjustMode(input.price_adjust_mode || "NONE");
    const price_adjust_percent = assertPercent(toNum(input.price_adjust_percent ?? 0, 0));
    const notes = input.notes ?? null;
    const ts = now();

    if (!owner_jid) throw new Error("owner_jid vacío");
    if (!label) throw new Error("label vacío");
    if (!host) throw new Error("host vacío");
    if (!ssh_user) throw new Error("ssh_user vacío");
    if (!ssh_key) throw new Error("ssh_key vacío");
    if (port < 1 || port > 65535) throw new Error("port inválido");

    const total = canAddVps(owner_jid);
    if (!total.allowed) {
      throw new Error(`Límite total de VPS alcanzado (${total.used}/${total.max})`);
    }

    const byRole = canUseRole(owner_jid, role_type);
    if (!byRole.allowed) {
      throw new Error(
        `Límite para ${role_type} alcanzado (${byRole.used}/${byRole.max})`
      );
    }

    if (role_type === "REVENDEDORES") {
      if (price_adjust_mode !== "NONE" || price_adjust_percent !== 0) {
        throw new Error("La VPS REVENDEDORES no debe llevar ajuste de precio");
      }
    }

    db.prepare(`
      INSERT INTO vps_nodes(
        owner_jid, label, role_type, host, port, ssh_user, ssh_key, active,
        price_adjust_mode, price_adjust_percent,
        last_check_at, last_check_status, last_error,
        created_at, updated_at, notes
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      owner_jid,
      label,
      role_type,
      host,
      port,
      ssh_user,
      ssh_key,
      active,
      price_adjust_mode,
      price_adjust_percent,
      null,
      "NEVER",
      null,
      ts,
      ts,
      notes
    );
  } finally {
    db.close();
  }
}

export function updateVpsFields(
  ownerJid: string,
  id: number,
  patch: Partial<{
    label: string;
    role_type: VpsRoleType;
    host: string;
    port: number;
    ssh_user: string;
    ssh_key: string;
    active: number;
    price_adjust_mode: VpsPriceAdjustMode;
    price_adjust_percent: number;
    notes: string | null;
  }>
) {
  const node = getVpsById(ownerJid, id);
  if (!node) throw new Error("VPS no encontrada");

  const nextRole = patch.role_type ? assertRole(patch.role_type) : node.role_type;
  const nextMode = patch.price_adjust_mode
    ? assertAdjustMode(patch.price_adjust_mode)
    : node.price_adjust_mode;
  const nextPercent =
    patch.price_adjust_percent !== undefined
      ? assertPercent(toNum(patch.price_adjust_percent, 0))
      : node.price_adjust_percent;

  if (nextRole === "REVENDEDORES" && (nextMode !== "NONE" || nextPercent !== 0)) {
    throw new Error("La VPS REVENDEDORES no debe llevar ajuste de precio");
  }

  if (patch.role_type && patch.role_type !== node.role_type) {
    const max =
      nextRole === "REVENDEDORES" ? getVpsMaxRevendedores() : getVpsMaxUsoPersonal();

    const used = countOwnerVpsByRole(ownerJid, nextRole, false);
    const occupiedByOthers = used - (node.role_type === nextRole ? 1 : 0);

    if (occupiedByOthers >= max) {
      throw new Error(`Límite para ${nextRole} alcanzado (${used}/${max})`);
    }
  }

  const db = openDb();
  try {
    const sets: string[] = [];
    const vals: any[] = [];

    if (patch.label !== undefined) {
      const label = clean(patch.label);
      if (!label) throw new Error("label vacío");
      sets.push("label=?");
      vals.push(label);
    }

    if (patch.role_type !== undefined) {
      sets.push("role_type=?");
      vals.push(nextRole);
    }

    if (patch.host !== undefined) {
      const host = clean(patch.host);
      if (!host) throw new Error("host vacío");
      sets.push("host=?");
      vals.push(host);
    }

    if (patch.port !== undefined) {
      const port = toInt(patch.port, 22);
      if (port < 1 || port > 65535) throw new Error("port inválido");
      sets.push("port=?");
      vals.push(port);
    }

    if (patch.ssh_user !== undefined) {
      const ssh_user = clean(patch.ssh_user);
      if (!ssh_user) throw new Error("ssh_user vacío");
      sets.push("ssh_user=?");
      vals.push(ssh_user);
    }

    if (patch.ssh_key !== undefined) {
      const ssh_key = String(patch.ssh_key ?? "");
      if (!ssh_key) throw new Error("ssh_key vacío");
      sets.push("ssh_key=?");
      vals.push(ssh_key);
    }

    if (patch.active !== undefined) {
      sets.push("active=?");
      vals.push(Number(patch.active) ? 1 : 0);
    }

    if (patch.price_adjust_mode !== undefined) {
      sets.push("price_adjust_mode=?");
      vals.push(nextMode);
    }

    if (patch.price_adjust_percent !== undefined) {
      sets.push("price_adjust_percent=?");
      vals.push(nextPercent);
    }

    if (patch.notes !== undefined) {
      sets.push("notes=?");
      vals.push(patch.notes ?? null);
    }

    if (!sets.length) return;

    sets.push("updated_at=?");
    vals.push(now());

    vals.push(clean(ownerJid), Number(id));

    db.prepare(`
      UPDATE vps_nodes
      SET ${sets.join(", ")}
      WHERE owner_jid=? AND id=?
    `).run(...vals);
  } finally {
    db.close();
  }
}

export function renameVps(ownerJid: string, id: number, label: string) {
  updateVpsFields(ownerJid, id, { label });
}

export function setVpsRole(ownerJid: string, id: number, roleType: VpsRoleType) {
  updateVpsFields(ownerJid, id, { role_type: roleType });
}

export function setVpsPriceAdjust(
  ownerJid: string,
  id: number,
  mode: VpsPriceAdjustMode,
  percent: number
) {
  updateVpsFields(ownerJid, id, {
    price_adjust_mode: mode,
    price_adjust_percent: percent,
  });
}

export function setVpsActive(ownerJid: string, id: number, active: boolean) {
  updateVpsFields(ownerJid, id, { active: active ? 1 : 0 });
}

export function deleteVps(ownerJid: string, id: number) {
  const db = openDb();
  try {
    db.prepare(`
      DELETE FROM vps_nodes
      WHERE owner_jid=? AND id=?
    `).run(clean(ownerJid), Number(id));
  } finally {
    db.close();
  }
}

export function updateVpsCheckResult(input: {
  owner_jid: string;
  id: number;
  status: VpsCheckStatus;
  error?: string | null;
}) {
  const db = openDb();
  try {
    db.prepare(`
      UPDATE vps_nodes
      SET
        last_check_at=?,
        last_check_status=?,
        last_error=?,
        updated_at=?
      WHERE owner_jid=? AND id=?
    `).run(
      now(),
      input.status,
      input.error ?? null,
      now(),
      clean(input.owner_jid),
      Number(input.id)
    );
  } finally {
    db.close();
  }
}

export function calcAdjustedPrice(basePrice: number, node?: Pick<VpsNodeRow, "price_adjust_mode" | "price_adjust_percent"> | null) {
  const base = toNum(basePrice, 0);
  if (!node) return Math.round(base);

  const mode = assertAdjustMode(node.price_adjust_mode || "NONE");
  const percent = assertPercent(toNum(node.price_adjust_percent ?? 0, 0));

  if (mode === "NONE" || percent === 0) return Math.round(base);

  const delta = base * (percent / 100);

  if (mode === "UP") return Math.round(base + delta);
  if (mode === "DOWN") return Math.round(base - delta);

  return Math.round(base);
}

export function saveAccountVpsMap(input: {
  username: string;
  owner_jid: string;
  target_type: AccountTargetType;
  node_id?: number | null;
  node_label?: string | null;
  node_role?: string | null;
  host?: string | null;
  notes?: string | null;
}) {
  const db = openDb();
  try {
    const ts = now();
    db.prepare(`
      INSERT OR REPLACE INTO account_vps_map(
        username, owner_jid, target_type, node_id, node_label, node_role, host, created_at, updated_at, notes
      ) VALUES(?,?,?,?,?,?,?,?,?,?)
    `).run(
      clean(input.username),
      clean(input.owner_jid),
      up(input.target_type),
      input.node_id ?? null,
      input.node_label ?? null,
      input.node_role ?? null,
      input.host ?? null,
      ts,
      ts,
      input.notes ?? null
    );
  } finally {
    db.close();
  }
}

export function getAccountVpsMap(username: string) {
  const db = openDb();
  try {
    return db
      .prepare(`
        SELECT *
        FROM account_vps_map
        WHERE username=?
        LIMIT 1
      `)
      .get(clean(username));
  } finally {
    db.close();
  }
}

export function resolveExecutionTarget(input: {
  owner_jid: string;
  actor_role: "ADMIN" | "REVENDEDOR" | "CLIENTE" | "UNKNOWN";
}): ResolvedTarget {
  const owner_jid = clean(input.owner_jid);
  const actor_role = up(input.actor_role);
  const main = getMainVpsInfo();

  if (actor_role === "REVENDEDOR") {
    const resellerNode = getSingleActiveResellerNode(owner_jid);

    if (resellerNode) {
      return {
        target_type: "REMOTE",
        node: resellerNode,
      };
    }

    return {
      target_type: "MAIN",
      label: main.label,
      host: "LOCAL",
      role_type: "REVENDEDORES",
      price_adjust_mode: "NONE",
      price_adjust_percent: 0,
    };
  }

  return {
    target_type: "MAIN",
    label: main.label,
    host: "LOCAL",
    role_type: "USO_PERSONAL",
    price_adjust_mode: "NONE",
    price_adjust_percent: 0,
  };
}
