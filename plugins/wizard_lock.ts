import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

function makeKey(sender: string) {
  return `WIZARD_ACTIVE:${String(sender || "").trim()}`;
}

export function activateWizard(sender: string, wizardName: string) {
  const db = openDb();
  try {
    db.prepare(`
      INSERT OR REPLACE INTO settings(key, value)
      VALUES(?, ?)
    `).run(makeKey(sender), String(wizardName || "").trim());
  } finally {
    db.close();
  }
}

export function getActiveWizard(sender: string): string | null {
  const db = openDb();
  try {
    const row = db.prepare(`
      SELECT value
      FROM settings
      WHERE key=?
      LIMIT 1
    `).get(makeKey(sender)) as any;

    return row ? String(row.value || "") : null;
  } finally {
    db.close();
  }
}

export function isWizardActive(sender: string, wizardName: string) {
  const active = getActiveWizard(sender);
  return active === String(wizardName || "").trim();
}

export function clearActiveWizard(sender: string, wizardName?: string) {
  const db = openDb();
  try {
    if (wizardName) {
      const row = db.prepare(`
        SELECT value
        FROM settings
        WHERE key=?
        LIMIT 1
      `).get(makeKey(sender)) as any;

      const active = row ? String(row.value || "") : "";
      if (active !== String(wizardName || "").trim()) return;
    }

    db.prepare(`
      DELETE FROM settings
      WHERE key=?
    `).run(makeKey(sender));
  } finally {
    db.close();
  }
}

export function activateWizardAll(keys: string[], wizardName: string) {
  for (const k of Array.from(new Set((keys || []).filter(Boolean)))) {
    activateWizard(k, wizardName);
  }
}

export function clearActiveWizardAll(keys: string[], wizardName?: string) {
  for (const k of Array.from(new Set((keys || []).filter(Boolean)))) {
    clearActiveWizard(k, wizardName);
  }
}

export function hasActiveWizard(keys: string[], wizardName: string) {
  for (const k of Array.from(new Set((keys || []).filter(Boolean)))) {
    if (isWizardActive(k, wizardName)) return true;
  }
  return false;
}
