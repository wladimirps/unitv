-- Carga inicial: curso 'ID Único' + 15 códigos da planilha ID_unico.xlsx
-- ATENÇÃO: todos os códigos da planilha terminam em 0. O Excel guarda só 15 dígitos
-- significativos; códigos de 16 dígitos digitados como NÚMERO perdem o último dígito.
-- Confira com a origem dos códigos antes de vender (veja README, seção 'Códigos e Excel').
INSERT OR IGNORE INTO courses (id, slug, titulo, descricao, preco_centavos, ativo, imagem_url) VALUES
  (1, 'id-unico', 'ID Único', 'Curso completo com ID Único de acesso individual. Após o pagamento via Pix você recebe seu ID exclusivo e o material em PDF.', 4990, 1, '/assets/icone.png');
INSERT OR IGNORE INTO course_codes (course_id, codigo) VALUES
  (1, '8271946305827410'),
  (1, '3918257460193850'),
  (1, '6159283741065820'),
  (1, '7482019365820470'),
  (1, '2568194730526840'),
  (1, '9347162058391470'),
  (1, '5820391746283510'),
  (1, '1638472950186240'),
  (1, '7093518264930170'),
  (1, '4827169305821940'),
  (1, '8512047396185020'),
  (1, '3276901845729360'),
  (1, '6941827503198460'),
  (1, '2185739406812570'),
  (1, '5763108294176350');
