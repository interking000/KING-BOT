// /root/KING-BOT/lib/vps-pricing.ts

export type PriceAdjustMode = "NONE" | "UP" | "DOWN";

export function applyPriceAdjust(
  base: number,
  mode: string,
  percent: number
): number {
  const price = Number(base || 0);
  const pct = Number(percent || 0);
  const m = String(mode || "NONE").toUpperCase();

  if (!Number.isFinite(price) || price <= 0) return 0;
  if (!Number.isFinite(pct) || pct <= 0) return Math.round(price);

  if (m === "UP") {
    return Math.round(price + (price * pct) / 100);
  }

  if (m === "DOWN") {
    const out = price - (price * pct) / 100;
    return Math.max(0, Math.round(out));
  }

  return Math.round(price);
}

export function describePriceAdjust(mode: string, percent: number): string {
  const m = String(mode || "NONE").toUpperCase();
  const pct = Number(percent || 0);

  if (m === "UP" && pct > 0) return `SUBE ${pct}%`;
  if (m === "DOWN" && pct > 0) return `BAJA ${pct}%`;
  return "SIN CAMBIO";
}
