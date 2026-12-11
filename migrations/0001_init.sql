-- =====================================================================
-- Migração inicial do banco D1 (SQLite) da plataforma TudoNoFree
-- Executar com: npx wrangler d1 migrations apply tudonofree-db --remote
-- =====================================================================

-- Usuários (login por e-mail OU telefone + senha)
CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  nome           TEXT    NOT NULL,
  email          TEXT    UNIQUE,            -- normalizado em minúsculas
  telefone       TEXT    UNIQUE,            -- apenas dígitos, ex.: 5581999999999
  cpf            TEXT,                      -- exigido pela AppMax no Pix
  senha_hash     TEXT    NOT NULL,          -- PBKDF2-SHA256 (salt$hash em base64)
  role           TEXT    NOT NULL DEFAULT 'cliente' CHECK (role IN ('cliente','admin')),
  criado_em      TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (email IS NOT NULL OR telefone IS NOT NULL)
);

-- Sessões de login (token aleatório guardado como hash SHA-256)
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expira_em   TEXT    NOT NULL,
  criado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- Tentativas de login (proteção contra força bruta)
CREATE TABLE IF NOT EXISTS login_attempts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chave       TEXT NOT NULL,                -- identificador + IP
  criado_em   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(chave, criado_em);

-- Cursos
CREATE TABLE IF NOT EXISTS courses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  slug          TEXT    NOT NULL UNIQUE,
  titulo        TEXT    NOT NULL,
  descricao     TEXT    NOT NULL DEFAULT '',
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  ativo         INTEGER NOT NULL DEFAULT 1,
  pdf_key       TEXT,                       -- chave do PDF no R2
  pdf_nome      TEXT,
  imagem_url    TEXT,
  criado_em     TEXT    NOT NULL DEFAULT (datetime('now')),
  atualizado_em TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Estoque de códigos únicos (IDs) por curso
--   disponivel -> reservado (Pix gerado, aguardando pagamento) -> vendido
--   reservado  -> disponivel (Pix expirou / pedido cancelado)
CREATE TABLE IF NOT EXISTS course_codes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id       INTEGER NOT NULL REFERENCES courses(id),
  codigo          TEXT    NOT NULL,          -- SEMPRE texto (16 dígitos não cabem com segurança em número)
  status          TEXT    NOT NULL DEFAULT 'disponivel'
                    CHECK (status IN ('disponivel','reservado','vendido','inativo')),
  order_id        INTEGER,                   -- pedido que reservou/comprou
  reservado_ate   TEXT,
  vendido_em      TEXT,
  criado_em       TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (course_id, codigo)
);
-- Um pedido nunca pode segurar mais de um código
CREATE UNIQUE INDEX IF NOT EXISTS ux_codes_order ON course_codes(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_codes_disp ON course_codes(course_id, status, id);

-- Pedidos
CREATE TABLE IF NOT EXISTS orders (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id),
  course_id         INTEGER NOT NULL REFERENCES courses(id),
  valor_centavos    INTEGER NOT NULL,
  status            TEXT    NOT NULL DEFAULT 'aguardando_pagamento'
                      CHECK (status IN ('aguardando_pagamento','pago','expirado','cancelado','pago_sem_estoque','estornado')),
  appmax_order_id   INTEGER UNIQUE,
  appmax_customer_id INTEGER,
  pix_emv           TEXT,
  pix_qrcode        TEXT,                   -- base64 PNG
  pix_expira_em     TEXT,                   -- UTC ISO
  codigo_entregue   TEXT,
  email_enviado_em  TEXT,
  pago_em           TEXT,
  criado_em         TEXT    NOT NULL DEFAULT (datetime('now')),
  atualizado_em     TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, criado_em);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
-- Impede o mesmo usuário de ter 2 Pix pendentes do mesmo curso (evita "segurar" estoque)
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_pendente
  ON orders(user_id, course_id) WHERE status = 'aguardando_pagamento';

-- Eventos de webhook recebidos (idempotência: AppMax pode reenviar)
CREATE TABLE IF NOT EXISTS webhook_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  appmax_order_id INTEGER,
  evento      TEXT NOT NULL,
  payload     TEXT NOT NULL,
  recebido_em TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (appmax_order_id, evento)
);

-- Log de auditoria das ações do admin
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER,
  acao       TEXT NOT NULL,
  detalhe    TEXT,
  criado_em  TEXT NOT NULL DEFAULT (datetime('now'))
);
