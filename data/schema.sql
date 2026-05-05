PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

BEGIN;

-- =========================================================
-- SETTINGS
-- =========================================================
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- =========================================================
-- PLANS
-- =========================================================
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  days INTEGER NOT NULL UNIQUE,
  price_base_ars INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  label TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plans_active ON plans(active);
CREATE INDEX IF NOT EXISTS idx_plans_sort ON plans(sort);

-- =========================================================
-- PROMOS
-- =========================================================
CREATE TABLE IF NOT EXISTS promos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE,
  label TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  discount_type TEXT NOT NULL DEFAULT 'PERCENT', -- PERCENT|FIXED
  discount_value INTEGER NOT NULL DEFAULT 0,
  scope TEXT NOT NULL DEFAULT 'GLOBAL',          -- GLOBAL|DAYS_ONLY|PLAN_ID_ONLY
  days INTEGER,
  plan_id INTEGER,
  starts_at INTEGER,
  ends_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY(plan_id) REFERENCES plans(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_promos_active ON promos(active);
CREATE INDEX IF NOT EXISTS idx_promos_time ON promos(starts_at, ends_at);

-- =========================================================
-- ADMINS
-- =========================================================
CREATE TABLE IF NOT EXISTS admins (
  jid TEXT PRIMARY KEY, -- @s.whatsapp.net o @lid
  created_at INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_admins_active ON admins(active);

-- =========================================================
-- RESELLERS
-- - expires_at: fecha límite
-- - credits_bank: límite total otorgado
-- - credits_used: consumido
-- - users_sold: usuarios vendidos
-- =========================================================
CREATE TABLE IF NOT EXISTS resellers (
  jid TEXT PRIMARY KEY,                 -- @lid o @s.whatsapp.net
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,          -- epoch ms
  active INTEGER NOT NULL DEFAULT 1,

  credits_bank INTEGER NOT NULL DEFAULT 0,
  credits_used INTEGER NOT NULL DEFAULT 0,
  users_sold   INTEGER NOT NULL DEFAULT 0,

  name TEXT,
  created_by TEXT,

  locked_reason TEXT,                   -- EXPIRED|NO_CREDIT|ADMIN_LOCK
  locked_at INTEGER,
  last_action_at INTEGER,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_resellers_active ON resellers(active);
CREATE INDEX IF NOT EXISTS idx_resellers_expires ON resellers(expires_at);
CREATE INDEX IF NOT EXISTS idx_resellers_name ON resellers(name);

-- =========================================================
-- USER OWNERS
-- =========================================================
CREATE TABLE IF NOT EXISTS user_owners (
  username TEXT PRIMARY KEY,
  owner_jid TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_action_at INTEGER,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_owners_owner ON user_owners(owner_jid);

-- =========================================================
-- ACCOUNTS
-- =========================================================
CREATE TABLE IF NOT EXISTS accounts (
  username TEXT PRIMARY KEY,
  created_by_jid TEXT NOT NULL,
  plan_days INTEGER NOT NULL DEFAULT 0,
  device_limit INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  last_renew_at INTEGER,
  last_pass_change_at INTEGER,
  FOREIGN KEY(username) REFERENCES user_owners(username) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_accounts_expires ON accounts(expires_at);
CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status);

-- =========================================================
-- VPS NODES
-- VPS remotas registradas por el bot
-- role_type:
--   REVENDEDORES -> solo sistema de reventa
--   USO_PERSONAL -> uso comprador/admin/personal
--
-- price_adjust_mode:
--   NONE -> sin cambio de precio
--   UP   -> sube porcentaje sobre la tabla plans
--   DOWN -> baja porcentaje sobre la tabla plans
--
-- La VPS principal donde corre el bot NO va acá:
-- esa se maneja por settings como MAIN.
-- =========================================================
CREATE TABLE IF NOT EXISTS vps_nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_jid TEXT NOT NULL,

  label TEXT NOT NULL,                  -- nombre visible: Premium, Vip, Reventa, etc.
  role_type TEXT NOT NULL DEFAULT 'USO_PERSONAL', -- REVENDEDORES | USO_PERSONAL

  host TEXT NOT NULL,                   -- IP o dominio
  port INTEGER NOT NULL DEFAULT 22,
  ssh_user TEXT NOT NULL DEFAULT 'root',
  ssh_key TEXT NOT NULL DEFAULT '',     -- key/credencial que el bot usará
  active INTEGER NOT NULL DEFAULT 1,

  price_adjust_mode TEXT NOT NULL DEFAULT 'NONE', -- NONE | UP | DOWN
  price_adjust_percent REAL NOT NULL DEFAULT 0,

  last_check_at INTEGER,
  last_check_status TEXT NOT NULL DEFAULT 'NEVER', -- OK | FAIL | NEVER
  last_error TEXT,

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  notes TEXT,

  UNIQUE(owner_jid, label),

  CHECK (role_type IN ('REVENDEDORES','USO_PERSONAL')),
  CHECK (active IN (0,1)),
  CHECK (port >= 1 AND port <= 65535),
  CHECK (last_check_status IN ('OK','FAIL','NEVER')),
  CHECK (price_adjust_mode IN ('NONE','UP','DOWN')),
  CHECK (price_adjust_percent >= 0 AND price_adjust_percent <= 90)
);
CREATE INDEX IF NOT EXISTS idx_vps_nodes_owner ON vps_nodes(owner_jid, active);
CREATE INDEX IF NOT EXISTS idx_vps_nodes_role ON vps_nodes(owner_jid, role_type, active);
CREATE INDEX IF NOT EXISTS idx_vps_nodes_label ON vps_nodes(owner_jid, label);
CREATE INDEX IF NOT EXISTS idx_vps_nodes_host ON vps_nodes(host);

-- =========================================================
-- ACCOUNT VPS MAP
-- Guarda en qué destino quedó cada usuario
--
-- target_type:
--   MAIN   -> VPS principal del bot
--   REMOTE -> una VPS de vps_nodes
-- =========================================================
CREATE TABLE IF NOT EXISTS account_vps_map (
  username TEXT PRIMARY KEY,
  owner_jid TEXT NOT NULL,

  target_type TEXT NOT NULL DEFAULT 'MAIN', -- MAIN | REMOTE
  node_id INTEGER,
  node_label TEXT,
  node_role TEXT,
  host TEXT,

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  notes TEXT,

  FOREIGN KEY(username) REFERENCES accounts(username) ON DELETE CASCADE,
  FOREIGN KEY(node_id) REFERENCES vps_nodes(id) ON DELETE SET NULL,

  CHECK (target_type IN ('MAIN','REMOTE'))
);
CREATE INDEX IF NOT EXISTS idx_account_vps_map_owner ON account_vps_map(owner_jid, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_account_vps_map_target ON account_vps_map(target_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_account_vps_map_node ON account_vps_map(node_id, updated_at DESC);

-- =========================================================
-- PURCHASES
-- =========================================================
CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'BUY',
  owner_jid TEXT NOT NULL,
  username TEXT,
  plan_days INTEGER NOT NULL DEFAULT 0,
  device_limit INTEGER NOT NULL DEFAULT 1,
  price_ars INTEGER NOT NULL DEFAULT 0,

  status TEXT NOT NULL DEFAULT 'DRAFT',

  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER,

  payment_provider TEXT,
  payment_id TEXT,
  external_id TEXT,
  preference_id TEXT,
  payment_ref TEXT,
  paid_at INTEGER,
  delivered_at INTEGER,

  meta_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,

  CHECK (status IN ('DRAFT','WAITING_PAYMENT','APPROVED','DELIVERED','CANCELLED','EXPIRED','FAILED'))
);

CREATE INDEX IF NOT EXISTS idx_purchases_owner ON purchases(owner_jid);
CREATE INDEX IF NOT EXISTS idx_purchases_status ON purchases(status);
CREATE INDEX IF NOT EXISTS idx_purchases_created ON purchases(created_at);
CREATE INDEX IF NOT EXISTS idx_purchases_provider ON purchases(payment_provider);
CREATE INDEX IF NOT EXISTS idx_purchases_external ON purchases(external_id);
CREATE INDEX IF NOT EXISTS idx_purchases_payment_id ON purchases(payment_id);
CREATE INDEX IF NOT EXISTS idx_purchases_expires ON purchases(expires_at);

-- =========================================================
-- PAYMENTS
-- =========================================================
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  owner_jid TEXT NOT NULL,

  purchase_id TEXT,
  amount_ars INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'ARS',

  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,

  mp_payment_id TEXT,
  mp_preference_id TEXT,
  mp_merchant_order_id TEXT,
  mp_external_reference TEXT,

  payer_email TEXT,
  payer_doc TEXT,
  payer_name TEXT,

  approved_at INTEGER,
  last_event_at INTEGER,

  meta_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,

  FOREIGN KEY(purchase_id) REFERENCES purchases(id) ON DELETE SET NULL,
  CHECK (status IN ('PENDING','APPROVED','REJECTED','CANCELLED','EXPIRED','REFUNDED','CHARGEDBACK'))
);
CREATE INDEX IF NOT EXISTS idx_payments_owner ON payments(owner_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_purchase ON payments(purchase_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_provider ON payments(provider, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_mp_payment_id ON payments(mp_payment_id);
CREATE INDEX IF NOT EXISTS idx_payments_mp_pref_id ON payments(mp_preference_id);
CREATE INDEX IF NOT EXISTS idx_payments_mp_merch_order ON payments(mp_merchant_order_id);
CREATE INDEX IF NOT EXISTS idx_payments_mp_extref ON payments(mp_external_reference);

-- =========================================================
-- PAYMENT EVENTS
-- =========================================================
CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  payment_id TEXT,
  mp_topic TEXT,
  mp_event_id TEXT,
  mp_resource_id TEXT,
  received_at INTEGER NOT NULL,
  processed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'RECEIVED',
  payload_json TEXT NOT NULL DEFAULT '{}',
  error TEXT,

  FOREIGN KEY(payment_id) REFERENCES payments(id) ON DELETE SET NULL,
  CHECK (status IN ('RECEIVED','PROCESSED','IGNORED','ERROR'))
);
CREATE INDEX IF NOT EXISTS idx_payment_events_provider_time ON payment_events(provider, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_events_payment ON payment_events(payment_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_events_mp_resource ON payment_events(mp_resource_id);
CREATE INDEX IF NOT EXISTS idx_payment_events_mp_event_id ON payment_events(mp_event_id);

-- =========================================================
-- WIZARDS
-- =========================================================
CREATE TABLE IF NOT EXISTS wizards (
  sender TEXT NOT NULL,
  name TEXT NOT NULL,
  step TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (sender, name)
);
CREATE INDEX IF NOT EXISTS idx_wizards_name ON wizards(name);
CREATE INDEX IF NOT EXISTS idx_wizards_updated ON wizards(updated_at);

-- =========================================================
-- NOTIFICATIONS
-- =========================================================
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  owner_jid TEXT NOT NULL,
  username TEXT,
  type TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  sent_at INTEGER,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payload_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_notifications_status_time ON notifications(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_notifications_owner ON notifications(owner_jid);

-- =========================================================
-- AUDIT LOG
-- =========================================================
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_jid TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  username TEXT,
  value_int INTEGER,
  created_at INTEGER NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor_jid);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);

-- =========================================================
-- RESELLER LEDGER
-- =========================================================
CREATE TABLE IF NOT EXISTS reseller_ledger (
  id TEXT PRIMARY KEY,
  reseller_jid TEXT NOT NULL,
  action TEXT NOT NULL,
  delta_credits INTEGER NOT NULL DEFAULT 0,
  delta_days INTEGER NOT NULL DEFAULT 0,
  username TEXT,
  plan_days INTEGER,
  device_limit INTEGER,
  actor_jid TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  note TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  FOREIGN KEY(reseller_jid) REFERENCES resellers(jid) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reseller_ledger_jid ON reseller_ledger(reseller_jid, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reseller_ledger_action ON reseller_ledger(action, created_at DESC);

-- =========================================================
-- APP LINKS
-- =========================================================
CREATE TABLE IF NOT EXISTS app_links (
  key TEXT PRIMARY KEY,                  -- APP | IMG | LOGO
  label TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_links_active ON app_links(active);
CREATE INDEX IF NOT EXISTS idx_app_links_sort ON app_links(sort);

-- =========================================================
-- APP LINK ITEMS
-- =========================================================
CREATE TABLE IF NOT EXISTS app_link_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_key TEXT NOT NULL,
  slot INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,

  UNIQUE(group_key, slot),
  CHECK (slot >= 1 AND slot <= 10),
  FOREIGN KEY(group_key) REFERENCES app_links(key) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_app_link_items_group ON app_link_items(group_key, active);
CREATE INDEX IF NOT EXISTS idx_app_link_items_slot ON app_link_items(group_key, slot);

-- =========================================================
-- IA LEARNING
-- Guarda interacciones útiles para entrenamiento futuro
-- =========================================================
CREATE TABLE IF NOT EXISTS ia_learning (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,                   -- admin|revendedor|cliente|guest
  text_raw TEXT NOT NULL,
  text_normalized TEXT NOT NULL,
  detected_intent TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0,
  matched_keywords_json TEXT NOT NULL DEFAULT '[]',
  topic TEXT,
  suggested_command TEXT,
  response_text TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ia_learning_user ON ia_learning(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ia_learning_intent ON ia_learning(detected_intent, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ia_learning_role ON ia_learning(role, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ia_learning_created ON ia_learning(created_at DESC);

-- =========================================================
-- IA PATTERNS
-- Consolida frases útiles detectadas en conversaciones reales
-- =========================================================
CREATE TABLE IF NOT EXISTS ia_patterns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  intent TEXT NOT NULL,
  phrase TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL DEFAULT 'AUTO',  -- AUTO|MANUAL
  hits INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_ia_patterns_intent ON ia_patterns(intent, approved, hits DESC);
CREATE INDEX IF NOT EXISTS idx_ia_patterns_seen ON ia_patterns(last_seen_at DESC);

-- =========================================================
-- IA FEEDBACK
-- Evalúa si la respuesta de la IA fue útil
-- =========================================================
CREATE TABLE IF NOT EXISTS ia_feedback (
  id TEXT PRIMARY KEY,
  learning_id TEXT NOT NULL,
  feedback_type TEXT NOT NULL,          -- GOOD|BAD|COMMAND_USED|ESCALATED
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(learning_id) REFERENCES ia_learning(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_ia_feedback_learning ON ia_feedback(learning_id);
CREATE INDEX IF NOT EXISTS idx_ia_feedback_type ON ia_feedback(feedback_type, created_at DESC);

-- =========================================================
-- IA FAQ
-- Base de conocimiento administrable
-- =========================================================
CREATE TABLE IF NOT EXISTS ia_faq (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'GENERAL',
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ia_faq_active ON ia_faq(active, category, priority DESC);

-- =========================================================
-- APP LINKS DEFAULTS
-- =========================================================
INSERT OR IGNORE INTO app_links(key, label, active, sort, created_at, updated_at)
VALUES ('APP', 'Url app', 1, 1, strftime('%s','now')*1000, strftime('%s','now')*1000);

INSERT OR IGNORE INTO app_links(key, label, active, sort, created_at, updated_at)
VALUES ('IMG', 'Url img', 1, 2, strftime('%s','now')*1000, strftime('%s','now')*1000);

INSERT OR IGNORE INTO app_links(key, label, active, sort, created_at, updated_at)
VALUES ('LOGO', 'Url logo', 1, 3, strftime('%s','now')*1000, strftime('%s','now')*1000);

-- =========================================================
-- APP LINK ITEMS DEFAULTS
-- =========================================================
WITH RECURSIVE nums(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM nums WHERE n < 10
)
INSERT OR IGNORE INTO app_link_items(group_key, slot, label, url, active, created_at, updated_at)
SELECT 'APP', n, '', '', 1, strftime('%s','now')*1000, strftime('%s','now')*1000 FROM nums;

WITH RECURSIVE nums(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM nums WHERE n < 10
)
INSERT OR IGNORE INTO app_link_items(group_key, slot, label, url, active, created_at, updated_at)
SELECT 'IMG', n, '', '', 1, strftime('%s','now')*1000, strftime('%s','now')*1000 FROM nums;

WITH RECURSIVE nums(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM nums WHERE n < 10
)
INSERT OR IGNORE INTO app_link_items(group_key, slot, label, url, active, created_at, updated_at)
SELECT 'LOGO', n, '', '', 1, strftime('%s','now')*1000, strftime('%s','now')*1000 FROM nums;

-- =========================================================
-- SETTINGS REVENDEDORES
-- =========================================================
INSERT OR IGNORE INTO settings(key, value) VALUES ('RESELLER_MODE', 'CREDITS_BY_DEVICE_LIMIT');
INSERT OR IGNORE INTO settings(key, value) VALUES ('RESELLER_LEDGER_ENABLED', '1');

-- =========================================================
-- SETTINGS PAGOS
-- =========================================================
INSERT OR IGNORE INTO settings(key, value) VALUES ('PAYMENTS_ENABLED', '0');
INSERT OR IGNORE INTO settings(key, value) VALUES ('PAYMENT_PROVIDER_DEFAULT', 'MERCADOPAGO');
INSERT OR IGNORE INTO settings(key, value) VALUES ('MP_WEBHOOK_SECRET', '');
INSERT OR IGNORE INTO settings(key, value) VALUES ('MP_ACCESS_TOKEN', '');
INSERT OR IGNORE INTO settings(key, value) VALUES ('MP_ENV', 'prod');

-- =========================================================
-- SETTINGS IA
-- =========================================================
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_ENABLED', '1');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_LEARNING_ENABLED', '1');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_AUTO_APPROVE_PATTERNS', '0');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_MIN_CONFIDENCE', '0.45');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_CONTACT_PHONE', '5493765142705');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_CREATOR_NAME', 'INTER•KING');
INSERT OR IGNORE INTO settings(key, value) VALUES ('IA_CREATOR_LOCATION', 'Misiones, Argentina');

-- =========================================================
-- SETTINGS VPS
-- VPS principal del bot (local/main)
-- =========================================================
INSERT OR IGNORE INTO settings(key, value) VALUES ('MAIN_VPS_LABEL', 'Principal');
INSERT OR IGNORE INTO settings(key, value) VALUES ('MAIN_VPS_ENABLED', '1');
INSERT OR IGNORE INTO settings(key, value) VALUES ('VPS_MAX_COUNT', '4');
INSERT OR IGNORE INTO settings(key, value) VALUES ('VPS_MAX_REVENDEDORES', '1');
INSERT OR IGNORE INTO settings(key, value) VALUES ('VPS_MAX_USO_PERSONAL', '3');

-- =========================================================
-- VISTA REVENDEDORES
-- =========================================================
DROP VIEW IF EXISTS v_reseller_balance;

CREATE VIEW IF NOT EXISTS v_reseller_balance AS
SELECT
  r.jid AS reseller_jid,
  r.name,
  r.active,
  r.created_at,
  r.expires_at,

  r.credits_bank,
  r.credits_used,
  (r.credits_bank - r.credits_used) AS credits_available,

  r.users_sold,
  r.locked_reason,
  r.locked_at,
  r.last_action_at,
  r.created_by,
  r.notes,

  CASE
    WHEN r.expires_at <= (strftime('%s','now')*1000) THEN 0
    ELSE CAST(((r.expires_at - (strftime('%s','now')*1000) + 86399999) / 86400000) AS INTEGER)
  END AS days_remaining
FROM resellers r;

COMMIT;

