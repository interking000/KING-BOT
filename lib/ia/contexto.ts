import type { IAContext, IAEntities } from "./base.js";
import { normalizeText, isCommand, tokenize } from "./cliente.js";
import { detectRole } from "./rol.js";
import { detectIntent } from "./intencion.js";
import { getMemory } from "./memoria.js";
import { findAccountByUsername } from "./db.js";

function extractPossibleUsername(text: string): string {
  const raw = String(text || "").trim();

  const match = raw.match(/\b[a-zA-Z0-9_][a-zA-Z0-9_.-]{2,31}\b/);
  if (!match) return "";

  const user = match[0].toLowerCase();
  if (user.length < 3) return "";

  const blocked = new Set([
    "hola",
    "buenas",
    "comprar",
    "planes",
    "precio",
    "datos",
    "estado",
    "reactivar",
    "renovar",
    "soporte",
    "config",
    "admin",
    "revendedor",
    "usuario",
  ]);

  if (blocked.has(user)) return "";

  return user;
}

function extractCommand(text: string): string | undefined {
  const raw = String(text || "").trim();
  if (!isCommand(raw)) return undefined;

  const cmd = raw
    .replace(/^[\/!.]/, "")
    .split(/\s+/)[0]
    ?.toLowerCase();

  return cmd || undefined;
}

function extractNumber(text: string): number | undefined {
  const match = String(text || "").match(/\b\d+\b/);
  if (!match) return undefined;

  const n = Number(match[0]);
  return Number.isFinite(n) ? n : undefined;
}

function extractPhone(text: string): string | undefined {
  const match = String(text || "").replace(/\s+/g, "").match(/\b\d{10,15}\b/);
  return match ? match[0] : undefined;
}

function extractPlanDays(text: string): number | undefined {
  const raw = normalizeText(text);

  const m1 = raw.match(/\b(\d{1,3})\s*dias?\b/);
  if (m1) {
    const n = Number(m1[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }

  const m2 = raw.match(/\bplan\s+(\d{1,3})\b/);
  if (m2) {
    const n = Number(m2[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }

  return undefined;
}

function extractDeviceLimit(text: string): number | undefined {
  const raw = normalizeText(text);

  const m = raw.match(/\b(\d{1,3})\s*(dispositivos|dispositivo|lineas|linea|lineas?)\b/);
  if (!m) return undefined;

  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function extractEntities(text: string): IAEntities {
  return {
    username: extractPossibleUsername(text) || undefined,
    command: extractCommand(text),
    amount: extractNumber(text),
    phone: extractPhone(text),
    planDays: extractPlanDays(text),
    deviceLimit: extractDeviceLimit(text),
  };
}

function detectUrgency(text: string): "low" | "medium" | "high" {
  const raw = normalizeText(text);

  const highWords = [
    "urgente",
    "ya",
    "ahora",
    "rapido",
    "rápido",
    "se corto",
    "se cayo",
    "no anda nada",
    "necesito ya",
    "por favor urgente",
  ];

  const mediumWords = [
    "cuando puedas",
    "me ayudas",
    "me ayudas",
    "necesito ayuda",
    "por favor",
  ];

  if (highWords.some((x) => raw.includes(normalizeText(x)))) return "high";
  if (mediumWords.some((x) => raw.includes(normalizeText(x)))) return "medium";
  return "low";
}

function detectEmotion(text: string, frustration = 0): "neutral" | "confused" | "frustrated" | "angry" {
  const raw = normalizeText(text);

  const angryWords = [
    "una mierda",
    "basura",
    "porqueria",
    "porquería",
    "no sirve",
    "estafa",
    "me canse",
    "me cansé",
    "harto",
  ];

  const frustratedWords = [
    "sigue igual",
    "todavia no anda",
    "todavía no anda",
    "otra vez",
    "ya probe",
    "ya probé",
    "no funciona",
    "no anda",
  ];

  const confusedWords = [
    "no entiendo",
    "como hago",
    "cómo hago",
    "que hago",
    "qué hago",
    "ayuda",
  ];

  if (angryWords.some((x) => raw.includes(normalizeText(x)))) return "angry";
  if (frustration >= 2) return "frustrated";
  if (frustratedWords.some((x) => raw.includes(normalizeText(x)))) return "frustrated";
  if (confusedWords.some((x) => raw.includes(normalizeText(x)))) return "confused";

  return "neutral";
}

function detectSuggestedCommand(intent: string): string | undefined {
  switch (intent) {
    case "comprar":
    case "precio":
    case "planes":
    case "pago":
      return "/planes";
    case "apk":
    case "soporte_app":
      return "/apk";
    case "datos":
    case "cuenta":
    case "estado":
    case "soporte_login":
      return "/datos";
    case "reactivar":
    case "renovar":
      return "/reactivar";
    case "revendedor":
      return "/revendedor";
    case "admin":
      return "/admi";
    default:
      return undefined;
  }
}

function shouldReuseTopic(currentTopic?: string, previousTopic?: string) {
  if (!currentTopic && previousTopic) return previousTopic;
  return currentTopic;
}

export function buildContext(userId: string, text: string): IAContext {
  const rawText = String(text || "");
  const normalizedText = normalizeText(rawText);

  const memory = getMemory(userId);
  const entities = extractEntities(rawText);

  const role = detectRole(rawText);

  const intentResult = detectIntent(rawText);

  const topic = shouldReuseTopic(intentResult.topic, memory.lastTopic);
  const suggestedCommand = detectSuggestedCommand(intentResult.intent);

  let account = null;

  if (entities.username) {
    try {
      account = findAccountByUsername(entities.username);
    } catch {
      account = null;
    }
  }

  const urgency = detectUrgency(rawText);
  const emotion = detectEmotion(rawText, (memory as any)?.frustration || 0);

  const ctx: IAContext = {
    userId,
    rawText,
    normalizedText,
    role,
    intent: intentResult.intent,
    confidence: intentResult.confidence,
    matchedKeywords: intentResult.matchedKeywords || [],
    topic,
    suggestedCommand,
    memory,
    entities,
    dbInfo: {
      account,
      plan: null,
      reseller: null,
    },
    createdAt: Date.now(),
  };

  (ctx as any).urgency = urgency;
  (ctx as any).emotion = emotion;
  (ctx as any).tokens = tokenize(rawText);

  return ctx;
}
