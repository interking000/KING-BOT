import path from "node:path";

function normalize(raw: string) {
  let s = String(raw || "").trim();
  s = s.replace(/:\d+@/g, "@");
  if (s.endsWith("@c.us")) s = s.replace("@c.us", "@s.whatsapp.net");
  return s;
}

function getLid(m: any) {
  const cands = [m?.sender, m?.key?.participant, m?.key?.remoteJid]
    .map(normalize)
    .filter(Boolean);

  const lid = cands.find((x) => x.endsWith("@lid")) || null;

  return lid;
}

export default {
  command: ["r"],
  private: false,

  async run({ conn, m }: any) {
    const chatId = m.key?.remoteJid || "";

    const reply = (t: string) =>
      conn.sendMessage(chatId, { text: t }, { quoted: m });

    const lid = getLid(m);

    if (!lid) {
      await reply("❌ No se pudo obtener tu LID.");
      return;
    }

    // 👇 TEXTO PLANO (sin formato)
    await reply(lid);
  },
};
