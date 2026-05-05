import type { IAMemory, IAIntent, IARole } from "./base.js";

const memoryStore = new Map<string, IAMemory>();

const MAX_HISTORY = 8;

function now() {
  return Date.now();
}

function ensureMemory(mem: IAMemory): IAMemory {
  return {
    turns: 0,
    history: [],
    frustration: 0,
    ...mem,
  };
}

export function getMemory(userId: string): IAMemory {
  const mem = memoryStore.get(userId);
  if (!mem) return ensureMemory({});
  return ensureMemory(mem);
}

export function setMemory(userId: string, patch: Partial<IAMemory>) {
  const prev = ensureMemory(memoryStore.get(userId) || {});

  const next: IAMemory = {
    ...prev,
    ...patch,
    updatedAt: now(),
  };

  memoryStore.set(userId, next);
  return next;
}

function pushHistory(mem: IAMemory, intent: IAIntent, topic?: string) {
  const history = mem.history || [];

  history.push({
    intent,
    topic,
    time: now(),
  });

  if (history.length > MAX_HISTORY) {
    history.shift();
  }

  return history;
}

function detectFrustration(mem: IAMemory, intent: IAIntent) {
  if (!mem.lastIntent) return 0;

  if (mem.lastIntent === intent && intent === "soporte") {
    return (mem.frustration || 0) + 1;
  }

  return 0;
}

export function updateMemoryFromTurn(
  userId: string,
  intent: IAIntent,
  role: IARole,
  topic?: string,
  lastCommandSuggested?: string
) {
  const prev = getMemory(userId);

  const history = pushHistory(prev, intent, topic);

  const frustration = detectFrustration(prev, intent);

  const next: IAMemory = {
    ...prev,
    lastIntent: intent,
    lastRole: role,
    lastTopic: topic,
    lastCommandSuggested,
    frustration,
    history,
    turns: (prev.turns || 0) + 1,
    updatedAt: now(),
  };

  memoryStore.set(userId, next);

  return next;
}

/*
Funciones extra para IA avanzada
*/

export function getLastIntent(userId: string): IAIntent | undefined {
  return getMemory(userId).lastIntent;
}

export function getLastTopic(userId: string): string | undefined {
  return getMemory(userId).lastTopic;
}

export function getConversationLength(userId: string): number {
  return getMemory(userId).turns || 0;
}

export function getFrustrationLevel(userId: string): number {
  return getMemory(userId).frustration || 0;
}

export function clearMemory(userId: string) {
  memoryStore.delete(userId);
}
