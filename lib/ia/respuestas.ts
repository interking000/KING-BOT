import type { IAContext } from "./base.js";
import {
  soporteApp,
  soporteConfig,
  soporteGeneral,
  soporteLogin,
  soporteLento,
  soporteSinInternet,
} from "./soporte.js";

const BOT_NAME = process.env.BOT_NAME || "KING•BOT PRO";
const CREATOR = "INTER•KING";
const CONTACT = "5493765142705";

function byRole(ctx: IAContext, cliente: string, rev: string, admin: string) {
  if (ctx.role === "admin") return admin;
  if (ctx.role === "revendedor") return rev;
  return cliente;
}

function hasValue(v: unknown) {
  return String(v || "").trim().length > 0;
}

function maybeDbHint(ctx: IAContext) {
  const acc = ctx.dbInfo?.account;
  if (!acc?.username) return "";

  let out = `\n\n📌 *Dato encontrado en la base*\n`;
  out += `👤 Usuario: *${acc.username}*\n`;

  if (acc.deviceLimit && acc.deviceLimit > 0) {
    out += `📱 Límite: *${acc.deviceLimit}*\n`;
  }

  if (acc.planDays && acc.planDays > 0) {
    out += `📆 Plan: *${acc.planDays} días*\n`;
  }

  if (hasValue(acc.dbStatus)) {
    out += `📍 Estado DB: *${acc.dbStatus}*`;
  }

  return out.trimEnd();
}

function maybeTopicFollowup(ctx: IAContext) {
  switch (ctx.topic) {
    case "soporte":
      return `\n\nSi querés, contame exactamente qué error te aparece y te sigo guiando paso a paso.`;
    case "ventas":
      return `\n\nSi querés, también te ayudo a elegir la mejor opción según lo que necesitás.`;
    case "cuenta":
      return `\n\nSi querés revisar mejor tu estado actual, usá */datos*.`;
    case "roles":
      return `\n\nSi querés, también te explico qué opciones tenés disponibles.`;
    default:
      return "";
  }
}

function buildGreeting(ctx: IAContext) {
  return (
    `Hola, soy *${BOT_NAME}* 👋\n\n` +
    byRole(
      ctx,
      `Puedo ayudarte con compras, APK, estado de cuenta y soporte técnico.`,
      `Puedo ayudarte con clientes, ventas, soporte y gestión de usuarios.`,
      `Puedo ayudarte con panel admin, usuarios, soporte y control general.`
    ) +
    `\n\nDecime qué necesitás y te ayudo.`
  );
}

function buildThanksReply() {
  return `De nada 😊 Estoy para ayudarte en lo que necesites.`;
}

function buildByeReply() {
  return `Gracias por escribir a *${BOT_NAME}*.`;
}

function buildCreatorReply() {
  return (
    `Mi creador es *${CREATOR}*, un programador argentino de *Misiones*.\n\n` +
    `Es una persona muy dedicada, con mucho empeño en su trabajo, y sigue mejorando el sistema cada día para dar un mejor servicio.\n\n` +
    `📞 Si querés hablar con él directamente: *${CONTACT}*`
  );
}

function buildContactReply() {
  return `📞 Podés hablar con *${CREATOR}* al *${CONTACT}*`;
}

function buildBotInfoReply() {
  return (
    `Soy *${BOT_NAME}*, un asistente pensado para ayudar a clientes, revendedores y admins de forma clara, rápida y útil.\n\n` +
    `Mi creador es *${CREATOR}*, de *Misiones, Argentina*.`
  );
}

function buildBuyReply(ctx: IAContext) {
  return (
    `Te ayudo con la compra 💸\n\n` +
    `Lo mejor es hacer esto:\n` +
    `• */planes* para ver opciones\n` +
    `• */comprar* para iniciar\n\n` +
    byRole(
      ctx,
      `Si querés, también te ayudo a elegir el plan según lo que buscás.`,
      `Si necesitás orientar a un cliente, también te puedo ayudar con eso.`,
      `Si querés revisar el flujo desde admin, también te guío.`
    )
  );
}

function buildPlansReply() {
  return (
    `Para ver los planes disponibles usá */planes*.\n\n` +
    `Ahí vas a poder revisar las opciones y elegir la que mejor te sirva.`
  );
}

function buildPriceReply() {
  return (
    `Para consultar precios y planes usá */planes*.\n\n` +
    `Si querés, después te ayudo a elegir la mejor opción.`
  );
}

function buildApkReply() {
  return (
    `Para descargar la app usá */apk*.\n\n` +
    `Si después necesitás ayuda para instalarla o configurarla, también te puedo guiar.`
  );
}

function buildAccountReply(ctx: IAContext) {
  return (
    `Para revisar los datos y el estado de tu cuenta usá */datos*.` +
    maybeDbHint(ctx) +
    `\n\nAhí vas a poder validar mejor tu acceso y el estado actual del servicio.`
  );
}

function buildReactivateReply() {
  return (
    `Para reactivar tu cuenta usá */reactivar*.\n\n` +
    `Si querés, después también te ayudo con el proceso.`
  );
}

function buildRenewReply(ctx: IAContext) {
  return byRole(
    ctx,
    `Para renovar tu cuenta usá */reactivar* o decime si querés que te guíe.`,
    `Para renovar usuarios usá */renovar*.`,
    `Para renovaciones desde admin usá el panel o el comando correspondiente.`
  );
}

function buildPaymentReply() {
  return (
    `Si querés avanzar con pago o compra, lo mejor es arrancar por:\n` +
    `• */planes*\n` +
    `• */comprar*`
  );
}

function buildSupportNoInternet(ctx: IAContext) {
  return soporteSinInternet() + maybeDbHint(ctx) + maybeTopicFollowup(ctx);
}

function buildSupportLogin(ctx: IAContext) {
  return soporteLogin() + maybeDbHint(ctx) + maybeTopicFollowup(ctx);
}

function buildSupportSlow(ctx: IAContext) {
  return soporteLento() + maybeDbHint(ctx) + maybeTopicFollowup(ctx);
}

function buildSupportConfig(ctx: IAContext) {
  return soporteConfig() + maybeTopicFollowup(ctx);
}

function buildSupportApp(ctx: IAContext) {
  return soporteApp() + maybeTopicFollowup(ctx);
}

function buildSupportGeneral(ctx: IAContext) {
  return soporteGeneral() + maybeDbHint(ctx) + maybeTopicFollowup(ctx);
}

function buildResellerReply() {
  return (
    `Si buscás opciones de revendedor, usá */revendedor*.\n\n` +
    `Ahí vas a encontrar el panel y las herramientas disponibles.`
  );
}

function buildAdminReply() {
  return (
    `Si sos admin, abrí el panel con */admi*.\n\n` +
    `Desde ahí podés gestionar usuarios, soporte y acciones administrativas.`
  );
}

function buildUnknownReply(ctx: IAContext) {
  const dbHint = maybeDbHint(ctx);

  return (
    `No entendí del todo tu mensaje, pero igual quiero ayudarte.\n\n` +
    `Podés probar con alguno de estos comandos:\n` +
    `• */planes*\n` +
    `• */comprar*\n` +
    `• */datos*\n` +
    `• */apk*\n` +
    `• */reactivar*` +
    (dbHint ? dbHint : "") +
    maybeTopicFollowup(ctx)
  );
}

export function buildResponse(ctx: IAContext): string {
  switch (ctx.intent) {
    case "saludo":
      return buildGreeting(ctx);

    case "agradecimiento":
      return buildThanksReply();

    case "despedida":
      return buildByeReply();

    case "creador":
      return buildCreatorReply();

    case "contacto":
    case "soporte_humano":
      return buildContactReply();

    case "bot_info":
      return buildBotInfoReply();

    case "comprar":
      return buildBuyReply(ctx);

    case "planes":
      return buildPlansReply();

    case "precio":
      return buildPriceReply();

    case "apk":
      return buildApkReply();

    case "datos":
    case "cuenta":
    case "estado":
      return buildAccountReply(ctx);

    case "reactivar":
      return buildReactivateReply();

    case "renovar":
      return buildRenewReply(ctx);

    case "pago":
      return buildPaymentReply();

    case "soporte_sin_internet":
      return buildSupportNoInternet(ctx);

    case "soporte_login":
      return buildSupportLogin(ctx);

    case "soporte_lento":
      return buildSupportSlow(ctx);

    case "soporte_config":
      return buildSupportConfig(ctx);

    case "soporte_app":
      return buildSupportApp(ctx);

    case "soporte":
      return buildSupportGeneral(ctx);

    case "revendedor":
      return buildResellerReply();

    case "admin":
      return buildAdminReply();

    default:
      return buildUnknownReply(ctx);
  }
}
