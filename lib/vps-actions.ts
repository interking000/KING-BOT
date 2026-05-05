import { getVpsById } from "./vpsdb.js";
import { testRemoteVps } from "./vpsssh.js";
import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

function db() {
  return new Database(DB_PATH);
}

// ==========================
// RESOLVER DESTINO DE USUARIO
// ==========================
export function resolveUserNode(username: string) {
  const database = db();

  const row = database.prepare(`
    SELECT * FROM account_vps_map WHERE username=?
  `).get(username);

  database.close();

  if (!row) {
    return { type: "MAIN" };
  }

  if (row.target_type === "MAIN") {
    return { type: "MAIN" };
  }

  return {
    type: "REMOTE",
    node_id: row.node_id
  };
}

// ==========================
// CREAR USUARIO
// ==========================
export async function createUserOnTarget({
  target,
  owner_jid,
  username,
  password,
  days
}: any) {

  if (target.type === "MAIN") {
    // 🔥 ACÁ VA TU LÓGICA LOCAL
    console.log("Crear usuario en MAIN:", username);
    return { ok: true };
  }

  if (target.type === "REMOTE") {
    const node = getVpsById(owner_jid, target.node.id);

    if (!node) {
      return { ok: false, error: "NODE_NOT_FOUND" };
    }

    const test = await testRemoteVps(node);
    if (!test.ok) {
      return { ok: false, error: test.message };
    }

    // 🔥 ACÁ TU SCRIPT SSH REAL
    console.log("Crear usuario en VPS:", node.label);

    return { ok: true };
  }

  return { ok: false, error: "INVALID_TARGET" };
}

// ==========================
// RENOVAR USUARIO
// ==========================
export async function renewUserOnTarget({
  owner_jid,
  username,
  days
}: any) {

  const target = resolveUserNode(username);

  if (target.type === "MAIN") {
    console.log("Renovar en MAIN:", username);
    return { ok: true };
  }

  if (target.type === "REMOTE") {
    const node = getVpsById(owner_jid, target.node_id);

    if (!node) return { ok: false, error: "NODE_NOT_FOUND" };

    console.log("Renovar en VPS:", node.label);
    return { ok: true };
  }

  return { ok: false };
}

// ==========================
// REACTIVAR
// ==========================
export async function reactivateUserOnTarget({
  owner_jid,
  username
}: any) {

  const target = resolveUserNode(username);

  if (target.type === "MAIN") {
    console.log("Reactivar en MAIN:", username);
    return { ok: true };
  }

  if (target.type === "REMOTE") {
    const node = getVpsById(owner_jid, target.node_id);

    if (!node) return { ok: false };

    console.log("Reactivar en VPS:", node.label);
    return { ok: true };
  }

  return { ok: false };
}
