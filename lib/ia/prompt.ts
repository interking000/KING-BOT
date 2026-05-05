import type { IAContext } from "./base.js";
import { identidad } from "./identidad.js";

export function buildStyleHint(ctx: IAContext) {
  return {
    botName: identidad.botName,
    creator: identidad.creatorName,
    role: ctx.role,
    short: true,
    friendly: true,
    technical: ctx.role === "admin" || ctx.role === "revendedor",
  };
}
