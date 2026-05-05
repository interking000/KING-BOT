import type { IARole } from "./base.js";
import { normalizeText, includesAny } from "./cliente.js";

export function detectRole(text: string): IARole {
  const t = normalizeText(text);

  if (
    includesAny(t, [
      "admin",
      "/admi",
      "/crear_user",
      "/info+",
      "/lock+",
      "/unlock+",
      "/registro+",
      "/editar_user",
      "/limitador",
      "/r_info",
    ])
  ) {
    return "admin";
  }

  if (
    includesAny(t, [
      "revendedor",
      "/revendedor",
      "/crear",
      "/perfil",
      "/editor_user",
      "/renovar",
      "/registro",
      "/lock",
      "/unlock",
      "/online",
      "/eliminar",
    ])
  ) {
    return "revendedor";
  }

  if (
    includesAny(t, [
      "cliente",
      "usuario",
      "/usuario",
      "/datos",
      "/comprar",
      "/planes",
      "/reactivar",
      "/apk",
      "/soporte",
    ])
  ) {
    return "cliente";
  }

  return "guest";
}
