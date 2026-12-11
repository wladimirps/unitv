-- =====================================================================
-- Recuperação de senha por e-mail ("Esqueci minha senha")
-- O link enviado contém um token aleatório; o banco guarda só o hash dele.
-- =====================================================================
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expira_em   TEXT    NOT NULL,          -- validade de 30 minutos
  usado_em    TEXT,                      -- preenchido quando a senha é trocada (uso único)
  ip          TEXT,
  criado_em   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets(user_id, criado_em);
