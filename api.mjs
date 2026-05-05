// /root/KING-BOT/api.mjs
// API limpio y blindado (MERCADOPAGO)
// - POST /api/mp/create  -> crea preferencia MP para una compra ya creada por el bot
// - POST/GET /api/mp/hook -> webhook MP: consulta payment y marca purchases APPROVED/WAITING/EXPIRED
// - GET /health

import http from "node:http";
import { URL } from "node:url";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";

// -------------------- ENV --------------------
const HOST = process.env.API_BIND || "127.0.0.1";
const PORT = Number(process.env.API_LOCAL_PORT || process.env.API_PORT || 3000);

const MP_ACCESS_TOKEN = process.env.MP_ACCESS_TOKEN || "";
const BOT_DOMAIN = process.env.BOT_DOMAIN || "";
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 443);

const APP_BASE_URL =
  process.env.APP_BASE_URL ||
  (BOT_DOMAIN ? `https://${BOT_DOMAIN}${HTTPS_PORT === 443 ? "" : `:${HTTPS_PORT}`}` : "");

const PURCHASE_TTL_MS = 5 * 60 * 1000;

// -------------------- PATHS --------------------
const ROOT = "/root/KING-BOT";
const DB_PATH = process.env.SQLITE_DB || path.join(ROOT, "data", "kingbot.sqlite");
const LOG_PATH = path.join(ROOT, "api.log");

// -------------------- DB --------------------
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// -------------------- utils --------------------
function now() {
  return Date.now();
}

function logLine(tag, obj) {
  try {
    fs.appendFileSync(
      LOG_PATH,
      `[${new Date().toISOString()}] ${tag} ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n`
    );
  } catch {}
}

function text(res, status, body) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  });
  res.end(body || "");
}

function json(res, status, obj) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  });
  res.end(JSON.stringify(obj || {}));
}

function safeJsonParse(s) {
  try {
    return { ok: true, data: JSON.parse(String(s || "")) };
  } catch {
    return { ok: false };
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => resolve(b));
    req.on("error", () => resolve(""));
  });
}

function isValidMpToken(t) {
  const s = String(t || "").trim();
  return s.length > 30;
}

function numInt(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
}

function makeRef(prefix = "PUR") {
  return `${prefix}-${crypto.randomBytes(10).toString("hex")}`;
}

function extractPaymentIdFromHook(url, body) {
  const q = url?.searchParams;
  const a = q?.get("data.id") || q?.get("id") || "";
  const b = body?.data?.id || body?.id || "";
  const c = body?.resource || "";
  const d = body?.resource_id || "";
  const pick = a || b || d;

  const m = String(c || "").match(/payments\/(\d+)/);
  const fromResource = m ? m[1] : "";

  const id = String(pick || fromResource || "").trim();
  return id && /^\d+$/.test(id) ? id : null;
}

function getPurchase(ref) {
  return db
    .prepare(
      `SELECT
         id, kind, owner_jid, username, plan_days, device_limit, price_ars,
         status, created_at, updated_at, expires_at, payment_provider,
         payment_id, external_id, preference_id, payment_ref, paid_at,
         delivered_at, meta_json, error
       FROM purchases
       WHERE id=?
       LIMIT 1`
    )
    .get(ref);
}

function ensurePurchaseExpiryRow(p) {
  const createdAt = Number(p?.created_at || 0);
  const expiresAt =
    Number.isFinite(Number(p?.expires_at)) && Number(p?.expires_at) > 0
      ? Number(p.expires_at)
      : createdAt + PURCHASE_TTL_MS;

  if (!p?.expires_at && createdAt > 0) {
    db.prepare(`UPDATE purchases SET expires_at=?, updated_at=? WHERE id=?`).run(
      expiresAt,
      now(),
      p.id
    );
  }

  return expiresAt;
}

function isPurchaseExpired(p) {
  const expiresAt = ensurePurchaseExpiryRow(p);
  return expiresAt > 0 && now() > expiresAt;
}

function markPurchaseExpired(ref, reason = "PURCHASE_EXPIRED") {
  db.prepare(
    `UPDATE purchases
     SET status='EXPIRED',
         updated_at=?,
         error=?
     WHERE id=?
       AND status IN ('DRAFT','WAITING_PAYMENT','APPROVED')`
  ).run(now(), reason, ref);
}

// -------------------- MP create --------------------
async function handleCreate(req, res) {
  if (!isValidMpToken(MP_ACCESS_TOKEN)) {
    return json(res, 400, {
      ok: false,
      error: "MP_ACCESS_TOKEN_MISSING_OR_INVALID",
      hint: "Revisá MP_ACCESS_TOKEN en /root/KING-BOT/.env y reiniciá kingbot-api",
    });
  }

  if (!APP_BASE_URL) {
    return json(res, 400, {
      ok: false,
      error: "APP_BASE_URL_MISSING",
      hint: "Seteá APP_BASE_URL=https://tu-dominio-publico y reiniciá kingbot-api",
    });
  }

  const raw = await readBody(req);
  const parsed = safeJsonParse(raw);
  if (!parsed.ok) return json(res, 400, { ok: false, error: "BAD_JSON" });

  const body = parsed.data || {};
  const ref = String(body.ref || "").trim();
  const sender = String(body.sender || "").trim();

  if (!ref) return json(res, 400, { ok: false, error: "REF_REQUIRED" });

  const p = getPurchase(ref);
  if (!p) return json(res, 404, { ok: false, error: "PURCHASE_NOT_FOUND" });

  const st = String(p.status || "");
  if (!["DRAFT", "WAITING_PAYMENT"].includes(st)) {
    return json(res, 400, { ok: false, error: "PURCHASE_STATUS_INVALID", status: st });
  }

  if (isPurchaseExpired(p)) {
    markPurchaseExpired(ref, "PURCHASE_EXPIRED_BEFORE_CREATE");
    return json(res, 400, { ok: false, error: "PURCHASE_EXPIRED" });
  }

  // 🔒 Usar SOLO datos de DB, jamás confiar en price/days/limit del request
  const title =
    String(body.title || "").trim() ||
    `KING•BOT ${Number(p.plan_days || 0)} días (x${Number(p.device_limit || 1)})`;

  const price = Number(p.price_ars || 0);
  const days = Number(p.plan_days || 0);
  const limitNum = Number(p.device_limit || 1);

  if (!Number.isFinite(price) || price <= 0) {
    return json(res, 400, { ok: false, error: "PURCHASE_PRICE_INVALID" });
  }
  if (!Number.isFinite(days) || days <= 0) {
    return json(res, 400, { ok: false, error: "PURCHASE_DAYS_INVALID" });
  }
  if (!Number.isFinite(limitNum) || limitNum < 1 || limitNum > 10) {
    return json(res, 400, { ok: false, error: "PURCHASE_LIMIT_INVALID" });
  }

  try {
    const payload = {
      items: [
        {
          title,
          quantity: 1,
          currency_id: "ARS",
          unit_price: Number(price),
        },
      ],
      external_reference: ref,
      notification_url: `${APP_BASE_URL}/api/mp/hook`,
      metadata: {
        ref,
        sender,
        owner_jid: String(p.owner_jid || ""),
        days,
        limit: limitNum,
        price_ars: price,
      },
      back_urls: {
        success: APP_BASE_URL,
        pending: APP_BASE_URL,
        failure: APP_BASE_URL,
      },
      auto_return: "approved",
    };

    const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MP_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const mpText = await mpRes.text();
    const mpParsed = safeJsonParse(mpText);

    if (!mpRes.ok || !mpParsed.ok) {
      logLine("[/api/mp/create] MP_CREATE_FAIL", {
        status: mpRes.status,
        ref,
        body: mpText?.slice?.(0, 400),
      });

      db.prepare(
        `UPDATE purchases
         SET status='FAILED',
             updated_at=?,
             error=?
         WHERE id=?`
      ).run(now(), `MP_CREATE_FAIL:${mpRes.status}`, ref);

      return json(res, 500, { ok: false, error: "MP_CREATE_FAIL" });
    }

    const pref = mpParsed.data || {};
    const prefId = String(pref?.id || "");
    const initPoint = String(pref?.init_point || pref?.sandbox_init_point || "");

    let meta = {};
    try {
      meta = JSON.parse(String(p.meta_json || "{}"));
    } catch {}

    meta.mp = {
      pref_id: prefId || null,
      init_point: initPoint || null,
      created_from_db: {
        price_ars: price,
        plan_days: days,
        device_limit: limitNum,
      },
    };

    db.prepare(
      `UPDATE purchases
       SET status='WAITING_PAYMENT',
           updated_at=?,
           preference_id=?,
           payment_provider='MERCADOPAGO',
           external_id=?,
           meta_json=?,
           error=NULL
       WHERE id=?`
    ).run(now(), prefId || null, ref, JSON.stringify(meta), ref);

    logLine("[/api/mp/create] OK", {
      ref,
      pref_id: prefId,
      price,
      days,
      limitNum,
      init_point: !!initPoint,
    });

    return json(res, 200, {
      ok: true,
      ref,
      pref_id: prefId || null,
      init_point: initPoint || null,
    });
  } catch (e) {
    logLine("[/api/mp/create] ERROR", String(e?.message || e));

    db.prepare(
      `UPDATE purchases
       SET status='FAILED',
           updated_at=?,
           error=?
       WHERE id=?`
    ).run(now(), "MP_CREATE_EXCEPTION", ref);

    return json(res, 500, { ok: false, error: "MP_CREATE_EXCEPTION" });
  }
}

// -------------------- MP webhook --------------------
async function handleHook(req, res, url) {
  try {
    if (!isValidMpToken(MP_ACCESS_TOKEN)) return json(res, 200, { ok: true });

    let b = {};
    if (req.method === "POST") {
      const raw = await readBody(req);
      if (raw) {
        const parsed = safeJsonParse(raw);
        b = parsed.ok ? parsed.data || {} : {};
      }
    }

    const paymentId = extractPaymentIdFromHook(url, b);
    if (!paymentId) {
      return json(res, 200, { ok: true, ignored: true, reason: "NO_PAYMENT_ID" });
    }

    const mpRes = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${MP_ACCESS_TOKEN}` },
    });

    const mpText = await mpRes.text();
    const mpParsed = safeJsonParse(mpText);

    if (!mpRes.ok || !mpParsed.ok) {
      logLine("[/api/mp/hook] MP_GET_FAIL", {
        status: mpRes.status,
        paymentId: String(paymentId),
        body: mpText?.slice?.(0, 250),
      });
      return json(res, 200, { ok: true, ignored: true, reason: "MP_GET_FAIL" });
    }

    const mp = mpParsed.data || {};
    const status = String(mp?.status || "");
    const ref = String(mp?.external_reference || "").trim();
    const amount = Number(mp?.transaction_amount || 0);

    if (!ref) return json(res, 200, { ok: true, ignored: true, reason: "NO_REF" });

    const p = getPurchase(ref);
    if (!p) {
      logLine("[/api/mp/hook] PURCHASE_NOT_FOUND", { ref, paymentId });
      return json(res, 200, { ok: true, ignored: true, reason: "PURCHASE_NOT_FOUND" });
    }

    db.prepare(`UPDATE purchases SET payment_id=?, updated_at=? WHERE id=?`).run(
      String(paymentId),
      now(),
      ref
    );

    if (isPurchaseExpired(p)) {
      markPurchaseExpired(ref, "PURCHASE_EXPIRED_IN_HOOK");
      return json(res, 200, { ok: true, ignored: true, reason: "PURCHASE_EXPIRED" });
    }

    if (status !== "approved") {
      if (["rejected", "cancelled", "refunded", "charged_back"].includes(status)) {
        db.prepare(
          `UPDATE purchases
           SET status='FAILED',
               updated_at=?,
               error=?
           WHERE id=?`
        ).run(now(), `MP_STATUS:${status}`, ref);
      } else {
        db.prepare(
          `UPDATE purchases
           SET status='WAITING_PAYMENT',
               updated_at=?,
               error=?
           WHERE id=?`
        ).run(now(), `MP_STATUS:${status}`, ref);
      }

      return json(res, 200, { ok: true, ref, status });
    }

    const expectedAmount = Number(p.price_ars || 0);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
      db.prepare(
        `UPDATE purchases
         SET status='FAILED',
             updated_at=?,
             error=?
         WHERE id=?`
      ).run(now(), "PURCHASE_EXPECTED_AMOUNT_INVALID", ref);

      return json(res, 200, {
        ok: true,
        ignored: true,
        reason: "PURCHASE_EXPECTED_AMOUNT_INVALID",
      });
    }

    if (Math.round(amount) !== Math.round(expectedAmount)) {
      db.prepare(
        `UPDATE purchases
         SET status='FAILED',
             updated_at=?,
             error=?
         WHERE id=?`
      ).run(now(), `MP_AMOUNT_MISMATCH:${amount}!=${expectedAmount}`, ref);

      logLine("[/api/mp/hook] AMOUNT_MISMATCH", {
        ref,
        paymentId,
        amount,
        expectedAmount,
      });

      return json(res, 200, {
        ok: true,
        ignored: true,
        reason: "AMOUNT_MISMATCH",
      });
    }

    db.prepare(
      `UPDATE purchases
       SET status='APPROVED',
           paid_at=?,
           updated_at=?,
           error=NULL
       WHERE id=?
         AND status NOT IN ('DELIVERED','EXPIRED')`
    ).run(now(), now(), ref);

    logLine("[/api/mp/hook] APPROVED", {
      ref,
      mp_payment_id: String(paymentId),
      amount,
    });

    return json(res, 200, { ok: true, ref, status: "approved" });
  } catch (e) {
    logLine("[/api/mp/hook] ERROR", String(e?.message || e));
    return json(res, 200, { ok: true, ignored: true, reason: "HOOK_ERROR" });
  }
}

// -------------------- server --------------------
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url || "/", `http://${req.headers.host || HOST}`);

    if (req.method === "OPTIONS") return text(res, 204, "");

    if (req.method === "GET" && u.pathname === "/health") {
      return json(res, 200, { ok: true, service: "kingbot-api" });
    }

    if (req.method === "POST" && u.pathname === "/api/mp/create") {
      return await handleCreate(req, res);
    }

    if ((req.method === "POST" || req.method === "GET") && u.pathname === "/api/mp/hook") {
      return await handleHook(req, res, u);
    }

    return json(res, 404, { ok: false, error: "NOT_FOUND" });
  } catch (e) {
    logLine("[server] FATAL", String(e?.message || e));
    return text(res, 500, "Server Error");
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[KINGBOT-API] listening on http://${HOST}:${PORT}`);
  logLine("[boot]", { host: HOST, port: PORT, db: DB_PATH, app_base_url: APP_BASE_URL || null });
});
