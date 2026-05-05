export function normalizeText(input: string): string {
  if (!input) return "";

  return String(input)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}\s/@+._-]/gu, " ")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenize(text: string): string[] {
  if (!text) return [];

  return normalizeText(text)
    .split(" ")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function uniqueTokens(text: string): string[] {
  return [...new Set(tokenize(text))];
}

export function includesAny(text: string, needles: string[]): boolean {
  if (!text || !needles?.length) return false;

  const normalizedText = normalizeText(text);

  for (const raw of needles) {
    const needle = normalizeText(raw);
    if (!needle) continue;

    if (normalizedText.includes(needle)) {
      return true;
    }
  }

  return false;
}

export function includesAll(text: string, needles: string[]): boolean {
  if (!text || !needles?.length) return false;

  const normalizedText = normalizeText(text);

  for (const raw of needles) {
    const needle = normalizeText(raw);
    if (!needle) continue;

    if (!normalizedText.includes(needle)) {
      return false;
    }
  }

  return true;
}

export function countMatches(
  text: string,
  needles: string[]
): { score: number; found: string[] } {
  const normalized = normalizeText(text);
  let score = 0;
  const found: string[] = [];

  for (const raw of needles) {
    const keyword = normalizeText(raw);
    if (!keyword) continue;

    if (normalized.includes(keyword)) {
      found.push(keyword);

      if (keyword.includes(" ")) {
        const words = keyword.split(" ").filter(Boolean).length;
        score += 3 + Math.min(words, 3);
      } else {
        score += 2;
      }
    }
  }

  return {
    score,
    found: [...new Set(found)],
  };
}

export function tokenScore(
  text: string,
  keywords: string[]
): { score: number; found: string[] } {
  const tokens = uniqueTokens(text);
  let score = 0;
  const found: string[] = [];

  for (const raw of keywords) {
    const keyword = normalizeText(raw);
    if (!keyword || keyword.includes(" ")) continue;

    if (tokens.includes(keyword)) {
      found.push(keyword);
      score += 2;
    }
  }

  return {
    score,
    found: [...new Set(found)],
  };
}

function partialPhraseScore(
  text: string,
  keywords: string[]
): { score: number; found: string[] } {
  const tokens = uniqueTokens(text);
  let score = 0;
  const found: string[] = [];

  for (const raw of keywords) {
    const keyword = normalizeText(raw);
    if (!keyword || !keyword.includes(" ")) continue;

    const parts = keyword.split(" ").filter(Boolean);
    if (!parts.length) continue;

    let hits = 0;
    for (const p of parts) {
      if (tokens.includes(p)) hits++;
    }

    const ratio = hits / parts.length;

    if (ratio >= 0.6 && ratio < 1) {
      score += Math.round(ratio * 2);
      found.push(keyword);
    }
  }

  return {
    score,
    found: [...new Set(found)],
  };
}

export function hybridScore(
  text: string,
  keywords: string[]
): { score: number; found: string[] } {
  const phrase = countMatches(text, keywords);
  const token = tokenScore(text, keywords);
  const partial = partialPhraseScore(text, keywords);

  return {
    score: phrase.score + token.score + partial.score,
    found: [...new Set([...phrase.found, ...token.found, ...partial.found])],
  };
}

export function similarity(a: string, b: string): number {
  const A = uniqueTokens(a);
  const B = uniqueTokens(b);

  if (!A.length || !B.length) return 0;

  let intersection = 0;

  for (const token of A) {
    if (B.includes(token)) intersection++;
  }

  const union = new Set([...A, ...B]).size;
  if (!union) return 0;

  return intersection / union;
}

export function startsWithAny(text: string, prefixes: string[]): boolean {
  const normalized = normalizeText(text);
  return prefixes.some((p) => normalized.startsWith(normalizeText(p)));
}

export function extractFirstNumber(text: string): number | undefined {
  const match = String(text || "").match(/\b\d+\b/);
  if (!match) return undefined;

  const n = Number(match[0]);
  return Number.isFinite(n) ? n : undefined;
}

export function isQuestion(text: string): boolean {
  const normalized = normalizeText(text);

  if (String(text || "").includes("?")) return true;

  return startsWithAny(normalized, [
    "que",
    "qué",
    "como",
    "cómo",
    "cuando",
    "cuándo",
    "donde",
    "dónde",
    "cual",
    "cuál",
    "cuanto",
    "cuánto",
    "por que",
    "porque",
  ]);
}

export function isCommand(text: string): boolean {
  return /^[\/!.]/.test(String(text || "").trim());
}

export function safeTrim(text: string, max = 1800): string {
  return String(text || "")
    .replace(/\u0000/g, "")
    .replace(/\s+\n/g, "\n")
    .trim()
    .slice(0, max);
}
