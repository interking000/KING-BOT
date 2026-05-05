import { listOwnerVps, getMainVpsInfo } from "./vpsdb.js";

export type TargetResult =
  | { type: "MAIN"; label: string }
  | { type: "REMOTE"; node: any }
  | { type: "ASK"; options: any[] };

export function resolveTargetVps(owner_jid: string, role: "ADMIN" | "CLIENTE" | "REVENDEDOR"): TargetResult {
  const main = getMainVpsInfo();

  const all = listOwnerVps(owner_jid, true).filter(x => x.active);

  // 🔴 REVENDEDOR → automático
  if (role === "REVENDEDOR") {
    const node = all.find(x => x.role_type === "REVENDEDORES");
    if (node) {
      return { type: "REMOTE", node };
    }
    return { type: "MAIN", label: main.label };
  }

  // 🟢 CLIENTE / ADMIN
  const personal = all.filter(x => x.role_type === "USO_PERSONAL");

  if (personal.length > 0) {
    return { type: "ASK", options: personal };
  }

  return { type: "MAIN", label: main.label };
}
