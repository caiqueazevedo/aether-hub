/**
 * The site-sales pilot's tables that the hub reads, as its migrations (apps/bot/migrations
 * 0001-0007 in the site-sales repo) leave them. The hub never migrates that database; this is
 * only so tests can build it in the `SITE_SALES` binding. Refresh it when site-sales changes them.
 */
export const SITE_SALES_SCHEMA: string[] = [
  `CREATE TABLE "leads" (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  business_name TEXT NOT NULL,
  niche TEXT CHECK (niche IN (
      'barbershop',
      'beauty-salon',
      'aesthetics',
      'nail-salon',
      'health-clinic',
      'auto-shop'
    )),
  neighborhood TEXT,
  phone TEXT NOT NULL UNIQUE,
  stage TEXT NOT NULL CHECK (
    stage IN (
      'prospected',
      'demo_generated',
      'first_message_sent',
      'demo_clicked',
      'conversation_opened',
      'negotiating',
      'payment_link_sent',
      'paid',
      'collecting_data',
      'in_production',
      'delivered'
    )
  ),
  exit_kind TEXT CHECK (
    exit_kind IN ('no_response', 'declined', 'opt_out', 'handed_to_human', 'refunded')
  ),
  exit_reason TEXT CHECK (
    exit_reason IN ('no_response', 'price', 'has_site_or_instagram', 'distrust', 'opt_out', 'other')
  ),
  exit_at TEXT,
  exit_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  first_contact_at TEXT,
  address TEXT,
  place_id TEXT UNIQUE,
  maps_url TEXT,
  rating REAL,
  review_count INTEGER CHECK (review_count >= 0),
  instagram TEXT,
  demo_url TEXT,
  demo_theme TEXT,
  demo_layout TEXT CHECK (demo_layout IN ('landing', 'multi_page')),
  demo_clicks INTEGER NOT NULL DEFAULT 0 CHECK (demo_clicks >= 0),
  site_data TEXT CHECK (json_valid(site_data)),
  owner_name TEXT,
  email TEXT,
  notes TEXT,
  CHECK (
    (exit_kind IS NULL AND exit_reason IS NULL AND exit_at IS NULL AND exit_note IS NULL)
    OR (exit_kind IS NOT NULL AND exit_reason IS NOT NULL AND exit_at IS NOT NULL)
  ),
  CHECK (
    (demo_url IS NULL AND demo_theme IS NULL AND demo_layout IS NULL AND site_data IS NULL)
    OR (
      demo_url IS NOT NULL
      AND demo_theme IS NOT NULL
      AND demo_layout IS NOT NULL
      AND site_data IS NOT NULL
    )
  )
)`,
  `CREATE TABLE "lead_events" (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES "leads" (id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  stage TEXT CHECK (
    stage IN (
      'prospected',
      'demo_generated',
      'first_message_sent',
      'demo_clicked',
      'conversation_opened',
      'negotiating',
      'payment_link_sent',
      'paid',
      'collecting_data',
      'in_production',
      'delivered'
    )
  ),
  description TEXT NOT NULL
)`,
  `CREATE TABLE "conversations" (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES "leads" (id) ON DELETE CASCADE,
  wa_phone TEXT NOT NULL,
  bot_paused INTEGER NOT NULL DEFAULT 0 CHECK (bot_paused IN (0, 1)),
  last_inbound_at TEXT,
  created_at TEXT NOT NULL,
  handoff_reason TEXT,
  handoff_at TEXT
)`,
  `CREATE TABLE "messages" (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES "conversations" (id) ON DELETE CASCADE,
  lead_id TEXT NOT NULL REFERENCES "leads" (id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  author TEXT NOT NULL CHECK (author IN ('owner', 'bot', 'lead')),
  body TEXT NOT NULL,
  at TEXT NOT NULL,
  wa_message_id TEXT UNIQUE,
  CHECK ((direction = 'inbound') = (author = 'lead'))
)`,
  `CREATE TABLE "site_briefs" (
  lead_id TEXT PRIMARY KEY REFERENCES "leads" (id) ON DELETE CASCADE,
  data TEXT NOT NULL CHECK (json_valid(data) AND json_type(data) = 'object'),
  updated_at TEXT NOT NULL
)`,
  `CREATE TABLE "sales" (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES "leads" (id),
  product TEXT NOT NULL CHECK (product IN ('landing', 'multi_page', 'test')),
  list_price_cents INTEGER NOT NULL CHECK (list_price_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  method TEXT NOT NULL CHECK (method IN ('pix', 'card')),
  installments INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 12),
  paid_at TEXT,
  delivery_status TEXT NOT NULL CHECK (
    delivery_status IN (
      'awaiting_payment',
      'collecting_data',
      'in_production',
      'delivered',
      'refunded'
    )
  ),
  domain TEXT,
  created_at TEXT NOT NULL
)`,
  `CREATE TABLE "subscriptions" (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES "leads" (id),
  sale_id TEXT NOT NULL REFERENCES "sales" (id),
  plan TEXT NOT NULL CHECK (plan IN ('essential', 'complete')),
  cycle TEXT NOT NULL CHECK (cycle IN ('monthly', 'annual')),
  started_at TEXT NOT NULL,
  canceled_at TEXT
)`,
  `CREATE TABLE "payments" (
  id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES "leads" (id),
  sale_id TEXT REFERENCES "sales" (id),
  subscription_id TEXT REFERENCES "subscriptions" (id),
  period_index INTEGER CHECK (period_index >= 0),
  kind TEXT NOT NULL CHECK (
    kind IN (
      'sale',
      'maintenance_monthly',
      'maintenance_annual',
      'one_off',
      'renewal',
      'migration'
    )
  ),
  status TEXT NOT NULL CHECK (status IN ('created', 'paid', 'settled', 'canceled', 'refunded')),
  method TEXT NOT NULL CHECK (method IN ('pix', 'card')),
  installments INTEGER NOT NULL CHECK (installments BETWEEN 1 AND 12),
  base_amount_cents INTEGER NOT NULL CHECK (base_amount_cents >= 0),
  charged_amount_cents INTEGER NOT NULL CHECK (charged_amount_cents >= 0),
  order_nsu TEXT NOT NULL UNIQUE,
  checkout_url TEXT,
  transaction_nsu TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  settled_at TEXT,
  refunded_at TEXT
)`,
  `CREATE INDEX leads_stage_idx ON leads (stage)`,
  `CREATE INDEX leads_created_at_idx ON leads (created_at)`,
  `CREATE INDEX lead_events_lead_at_idx ON lead_events (lead_id, at)`,
  `CREATE INDEX conversations_lead_idx ON conversations (lead_id)`,
  `CREATE UNIQUE INDEX conversations_wa_phone_key ON conversations (wa_phone)`,
  `CREATE INDEX messages_conversation_at_idx ON messages (conversation_id, at)`,
  `CREATE INDEX messages_lead_at_idx ON messages (lead_id, at)`,
  `CREATE INDEX sales_lead_idx ON sales (lead_id)`,
  `CREATE INDEX subscriptions_lead_idx ON subscriptions (lead_id)`,
  `CREATE INDEX subscriptions_sale_idx ON subscriptions (sale_id)`,
  `CREATE INDEX payments_lead_idx ON payments (lead_id)`,
  `CREATE INDEX payments_sale_idx ON payments (sale_id)`,
  `CREATE INDEX payments_subscription_idx ON payments (subscription_id)`,
  `CREATE INDEX payments_transaction_nsu_idx ON payments (transaction_nsu)`,
];
