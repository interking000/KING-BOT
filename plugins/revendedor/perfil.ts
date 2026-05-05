import Database from "better-sqlite3";
import path from "node:path";

const DB_PATH = path.join(path.resolve("data"), "kingbot.sqlite");

function openDb() {
  const db = new Database(DB_PATH);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

export default {
  command: ["perfil"],
  private: true,

  async run({ conn, m }: any) {
    if (m.isGroup) return;

    const chatId = m.key.remoteJid;
    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const db = openDb();

    try {
      const reseller = db.prepare(`
        SELECT *
        FROM v_reseller_balance
        WHERE reseller_jid=?
      `).get(m.sender);

      if (!reseller)
        return reply("❌ No sos revendedor.");

      return reply(
        `╭━━👑 *PERFIL REVENDEDOR* ━━╮\n` +
        `╰━━━━━━━━━━━━━━━━━━━━━━━━╯\n\n` +
        `🧑 Nombre: *${reseller.name || "Sin nombre"}*\n` +
        `⏳ Días restantes: *${reseller.days_remaining}*\n\n` +
        `💳 Créditos otorgados: *${reseller.credits_bank}*\n` +
        `💳 Créditos disponibles: *${reseller.credits_available}*\n\n` +
        `👥 Total usuarios creados: *${reseller.users_sold}*`
      );

    } finally {
      db.close();
    }
  }
};
