import Database from "better-sqlite3";
import path from "node:path";
import crypto from "node:crypto";
import type { IAContext } from "./base.js";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");
const MAX_TEXT_LEN = 1800;
const MAX_PATTERN_LEN = 220;
const MIN_PATTERN_LEN = 4;

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function genId(prefix = "IA") {
  return `${prefix}-${crypto.randomBytes(8).toString("hex")}`;
}

function now() {
  return Date.now();
}

function cleanText(text: string, max = MAX_TEXT_LEN) {
  return String(text || "")
    .replace(/\u0000/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function normalizePattern(text: string) {
  return String(text || "")
    .replace(/\u0000/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, MAX_PATTERN_LEN);
}

function shouldLearnPattern(ctx: IAContext) {
  const phrase = normalizePattern(ctx?.normalizedText || "");

  if (!phrase) return false;
  if (phrase.length < MIN_PATTERN_LEN) return false;
  if (phrase.length > MAX_PATTERN_LEN) return false;

  if (/^[\/!.]/.test(phrase)) return false;
  if (/^\d+$/.test(phrase)) return false;

  const blockedExact = new Set([
    "hola",
    "buenas",
    "ok",
    "dale",
    "gracias",
    "chau",
    "adios",
    "menu",
  ]);

  if (blockedExact.has(phrase)) return false;

  return true;
}

export function learnInteraction(ctx: IAContext, response: string) {
  if (!ctx?.userId || !ctx?.normalizedText) return;

  const db = openDb();

  try {
    const id = genId("IAL");

    db.prepare(`
      INSERT INTO ia_learning(
        id,
        user_id,
        role,
        text_raw,
        text_normalized,
        detected_intent,
        confidence,
        matched_keywords_json,
        topic,
        suggested_command,
        response_text,
        created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id,
      cleanText(ctx.userId, 200),
      cleanText(ctx.role || "guest", 30),
      cleanText(ctx.rawText || ""),
      cleanText(ctx.normalizedText || ""),
      cleanText(ctx.intent || "desconocido", 60),
      Number(ctx.confidence || 0),
      JSON.stringify(Array.isArray(ctx.matchedKeywords) ? ctx.matchedKeywords.slice(0, 20) : []),
      cleanText(ctx.topic || "", 80),
      cleanText(ctx.suggestedCommand || "", 80),
      cleanText(response || ""),
      now()
    );
  } catch (err) {
    console.error("IA learn error:", err);
  } finally {
    db.close();
  }
}

export function learnPattern(ctx: IAContext) {
  if (!ctx?.normalizedText || !ctx?.intent) return;
  if (!shouldLearnPattern(ctx)) return;

  const db = openDb();

  try {
    const phrase = normalizePattern(ctx.normalizedText);

    const existing = db.prepare(`
      SELECT id, hits
      FROM ia_patterns
      WHERE phrase = ?
        AND intent = ?
      LIMIT 1
    `).get(phrase, ctx.intent) as { id: number; hits: number } | undefined;

    if (existing?.id) {
      db.prepare(`
        UPDATE ia_patterns
        SET hits = hits + 1,
            last_seen_at = ?
        WHERE id = ?
      `).run(now(), existing.id);
    } else {
      db.prepare(`
        INSERT INTO ia_patterns(
          intent,
          phrase,
          source,
          hits,
          last_seen_at,
          approved,
          notes
        ) VALUES (?,?,?,?,?,?,?)
      `).run(
        cleanText(ctx.intent, 60),
        phrase,
        "AUTO",
        1,
        now(),
        0,
        cleanText(ctx.topic || "", 80)
      );
    }
  } catch (err) {
    console.error("IA pattern error:", err);
  } finally {
    db.close();
  }
}
