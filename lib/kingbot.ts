import type { IAResponse } from "./ia/base.js";
import { buildContext } from "./ia/contexto.js";
import { buildResponse } from "./ia/respuestas.js";
import { updateMemoryFromTurn } from "./ia/memoria.js";
import { learnInteraction, learnPattern } from "./ia/aprendizaje.js";

import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

function isIaEnabled(): boolean {
  try {
    const db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");

    const row = db
      .prepare("SELECT value FROM settings WHERE key='IA_ENABLED' LIMIT 1")
      .get() as any;

    db.close();

    const v = String(row?.value ?? "1").trim().toLowerCase();
    return v === "1" || v === "true";
  } catch (err) {
    console.error("IA_ENABLED read error:", err);
    return true;
  }
}

export async function kingbotGenerate(
  userId: string,
  text: string
): Promise<string> {
  if (!isIaEnabled()) {
    return "";
  }

  const ctx = buildContext(userId, text);
  const outText = buildResponse(ctx);

  updateMemoryFromTurn(
    userId,
    ctx.intent,
    ctx.role,
    ctx.matchedKeywords?.[0] || ctx.intent
  );

  try {
    learnInteraction(ctx, outText);
    learnPattern(ctx);
  } catch (err) {
    console.error("IA learning error:", err);
  }

  const out: IAResponse = {
    text: outText,
    intent: ctx.intent,
    role: ctx.role,
    confidence: ctx.confidence,
  };

  return out.text;
}
