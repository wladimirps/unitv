// =====================================================================
// API da plataforma — Cloudflare Pages Functions
// Todas as rotas /api/* passam por este arquivo.
// Bindings esperados (wrangler.toml): DB (D1), ARQUIVOS (R2), ASSETS (automático)
// =====================================================================
import {
  HttpError, json, lerJson, normalizarEmail, emailValido, normalizarTelefone, telefoneValido,
  cpfValido, somenteDigitos, slugify, sqlDate, sha256Hex, bufParaBase64,
} from '../_lib/util.js';
import {
  gerarHashSenha, conferirSenha, criarSessao, cookieLogout, usuarioDaSessao, encerrarSessao,
  exigirLogin, exigirAdmin, verificarLimiteLogin, registrarFalhaLogin, ehEmailAdmin,
} from '../_lib/auth.js';
import {
  liberarReservasVencidas, atualizarPrazoReserva, contarDisponiveis, reservarCodigo, liberarCodigoDoPedido, efetivarVenda,
  MINUTOS_PIX,
} from '../_lib/estoque.js';
import { criarCobrancaPix, consultarStatus, assinaturaValida, testarConexao, STATUS_PAGOS, STATUS_CANCELADOS, modo } from '../_lib/appmax.js';
import { montarPdfAluno } from '../_lib/pdf.js';
import { enviarEmailCompra, enviarEmailRecuperacao } from '../_lib/email.js';

// ---------------------------------------------------------------------
// Tabela de rotas: [método, padrão, função]
// ---------------------------------------------------------------------
const ROTAS = [
  ['GET', '/api/saude', async () => json({ ok: true })],
  ['GET', '/api/config', rotaConfig],

  // Autenticação
  ['POST', '/api/auth/cadastro', rotaCadastro],
  ['POST', '/api/auth/login', rotaLogin],
  ['POST', '/api/auth/logout', rotaLogout],
  ['GET', '/api/auth/eu', rotaEu],
  ['PUT', '/api/perfil', rotaPerfil],
  ['POST', '/api/auth/esqueci-senha', rotaEsqueciSenha],
  ['POST', '/api/auth/redefinir-senha', rotaRedefinirSenha],

  // Loja
  ['GET', '/api/cursos', rotaListarCursos],
  ['GET', '/api/cursos/:slug', rotaCurso],
  ['POST', '/api/checkout', rotaCheckout],
  ['GET', '/api/pedidos', rotaMeusPedidos],
  ['GET', '/api/pedidos/:id', rotaPedido],
  ['POST', '/api/pedidos/:id/cancelar', rotaCancelarPedido],
  ['GET', '/api/pedidos/:id/pdf', rotaPdfPedido],

  // Webhook AppMax
  ['POST', '/api/webhooks/appmax', rotaWebhookAppmax],

  // Testes locais (só funciona com APPMAX_MODO=mock)
  ['POST', '/api/dev/simular-pagamento/:id', rotaSimularPagamento],

  // Painel admin
  ['GET', '/api/admin/resumo', rotaAdminResumo],
  ['GET', '/api/admin/cursos', rotaAdminCursos],
  ['POST', '/api/admin/cursos', rotaAdminCriarCurso],
  ['PUT', '/api/admin/cursos/:id', rotaAdminEditarCurso],
  ['POST', '/api/admin/cursos/:id/pdf', rotaAdminUploadPdf],
  ['GET', '/api/admin/cursos/:id/codigos', rotaAdminListarCodigos],
  ['POST', '/api/admin/cursos/:id/codigos', rotaAdminImportarCodigos],
  ['POST', '/api/admin/codigos/:id/inativar', rotaAdminInativarCodigo],
  ['POST', '/api/admin/codigos/:id/reativar', rotaAdminReativarCodigo],
  ['GET', '/api/admin/pedidos', rotaAdminPedidos],
  ['POST', '/api/admin/pedidos/:id/reverificar', rotaAdminReverificar],
  ['POST', '/api/admin/pedidos/:id/reenviar-email', rotaAdminReenviarEmail],
  ['GET', '/api/admin/vendas.csv', rotaAdminVendasCsv],
  ['GET', '/api/admin/usuarios', rotaAdminUsuarios],
  ['POST', '/api/admin/appmax/teste', rotaAdminTesteAppmax],
];

// Testa se as credenciais da AppMax estão corretas (só autentica; não cria pedido)
async function rotaAdminTesteAppmax({ env, user }) {
  exigirAdmin(user);
  const r = await testarConexao(env);
  await auditar(env, user, 'APPMAX_TESTE', JSON.stringify(r));
  return json(r);
}

function casarRota(metodo, caminho) {
  for (const [m, padrao, fn] of ROTAS) {
    if (m !== metodo) continue;
    const p1 = padrao.split('/'), p2 = caminho.split('/');
    if (p1.length !== p2.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < p1.length; i++) {
      if (p1[i].startsWith(':')) params[p1[i].slice(1)] = decodeURIComponent(p2[i]);
      else if (p1[i] !== p2[i]) { ok = false; break; }
    }
    if (ok) return { fn, params };
  }
  return null;
}

// Ponto de entrada de todas as requisições /api/*
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const caminho = url.pathname.replace(/\/+$/, '') || '/';
  try {
    // Proteção CSRF: requisições que alteram dados precisam vir do próprio site
    if (!['GET', 'HEAD'].includes(request.method) && !caminho.startsWith('/api/webhooks/')) {
      const origem = request.headers.get('origin');
      if (origem && new URL(origem).host !== url.host) throw new HttpError(403, 'Origem não permitida.');
    }
    const rota = casarRota(request.method, caminho);
    if (!rota) throw new HttpError(404, 'Rota não encontrada.');
    const user = await usuarioDaSessao(context.env, request);
    return await rota.fn({ ...context, url, user, params: rota.params });
  } catch (e) {
    if (e instanceof HttpError) return json({ erro: e.message, ...e.extra }, e.status);
    console.error('Erro inesperado', e?.stack || e);
    return json({ erro: 'Erro interno. Tente novamente.' }, 500);
  }
}

// =====================================================================
// CONFIG E AUTENTICAÇÃO
// =====================================================================
async function rotaConfig({ env }) {
  return json({ modo_pagamento: modo(env), nome_site: env.NOME_SITE || 'TudoNoFree' });
}

async function rotaCadastro({ env, request }) {
  const b = await lerJson(request);
  const nome = String(b.nome || '').trim().slice(0, 120);
  const email = normalizarEmail(b.email);
  const telefone = normalizarTelefone(b.telefone);
  const senha = String(b.senha || '');

  if (nome.length < 3) throw new HttpError(400, 'Informe seu nome completo.');
  if (!email && !telefone) throw new HttpError(400, 'Informe e-mail ou telefone.');
  if (email && !emailValido(email)) throw new HttpError(400, 'E-mail inválido.');
  if (telefone && !telefoneValido(telefone)) throw new HttpError(400, 'Telefone inválido. Use DDD + número.');
  if (senha.length < 8) throw new HttpError(400, 'A senha deve ter pelo menos 8 caracteres.');

  const role = ehEmailAdmin(env, email) ? 'admin' : 'cliente';
  let id;
  try {
    const r = await env.DB.prepare(
      'INSERT INTO users (nome, email, telefone, senha_hash, role) VALUES (?, ?, ?, ?, ?) RETURNING id'
    ).bind(nome, email || null, telefone || null, await gerarHashSenha(senha), role).first();
    id = r.id;
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'E-mail ou telefone já cadastrado. Faça login.');
    throw e;
  }
  return json({ ok: true, usuario: { id, nome, email, telefone, role } }, 201, { 'set-cookie': await criarSessao(env, id) });
}

async function rotaLogin({ env, request }) {
  const b = await lerJson(request);
  const ident = String(b.identificador || '').trim();
  const senha = String(b.senha || '');
  const ip = request.headers.get('cf-connecting-ip') || 'local';
  if (!ident || !senha) throw new HttpError(400, 'Informe e-mail/telefone e senha.');

  const ehEmail = ident.includes('@');
  const chave = `${ehEmail ? normalizarEmail(ident) : normalizarTelefone(ident)}|${ip}`;
  await verificarLimiteLogin(env, chave);

  const u = ehEmail
    ? await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(normalizarEmail(ident)).first()
    : await env.DB.prepare('SELECT * FROM users WHERE telefone = ?').bind(normalizarTelefone(ident)).first();

  if (!u || !(await conferirSenha(senha, u.senha_hash))) {
    await registrarFalhaLogin(env, chave);
    throw new HttpError(401, 'Dados de acesso incorretos.');
  }
  // Promove a admin se o e-mail estiver em ADMIN_EMAILS
  if (u.role !== 'admin' && ehEmailAdmin(env, u.email)) {
    await env.DB.prepare(`UPDATE users SET role='admin' WHERE id=?`).bind(u.id).run();
    u.role = 'admin';
  }
  return json({ ok: true, usuario: { id: u.id, nome: u.nome, email: u.email, telefone: u.telefone, role: u.role } }, 200,
    { 'set-cookie': await criarSessao(env, u.id) });
}

// ---------------------------------------------------------------------
// RECUPERAÇÃO DE SENHA
// Resposta sempre igual (não revela se o e-mail existe). Limites:
// 3 pedidos/hora por e-mail e 10/hora por IP. Link vale 30 min, uso único.
// ---------------------------------------------------------------------
const MSG_ESQUECI = 'Se este e-mail estiver cadastrado, enviaremos um link para criar uma nova senha. Confira também a caixa de spam.';

async function rotaEsqueciSenha(context) {
  const { env, request, url } = context;
  const b = await lerJson(request);
  const email = normalizarEmail(b.email);
  if (!emailValido(email)) throw new HttpError(400, 'Informe um e-mail válido.');
  const ip = request.headers.get('cf-connecting-ip') || 'local';

  const lim = await env.DB.prepare(
    `SELECT SUM(chave = ?1) AS por_email, SUM(chave = ?2) AS por_ip FROM login_attempts
      WHERE chave IN (?1, ?2) AND criado_em > datetime('now','-1 hour')`
  ).bind(`reset-email|${email}`, `reset-ip|${ip}`).first();
  if ((lim.por_ip || 0) >= 10) throw new HttpError(429, 'Muitos pedidos. Aguarde uma hora e tente novamente.');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_attempts (chave) VALUES (?)').bind(`reset-email|${email}`),
    env.DB.prepare('INSERT INTO login_attempts (chave) VALUES (?)').bind(`reset-ip|${ip}`),
  ]);
  if ((lim.por_email || 0) >= 3) return json({ ok: true, mensagem: MSG_ESQUECI });

  const u = await env.DB.prepare('SELECT id, nome, email FROM users WHERE email = ?').bind(email).first();
  if (!u) return json({ ok: true, mensagem: MSG_ESQUECI });

  // Token aleatório de 32 bytes; o banco guarda só o hash
  const token = bufParaBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  await env.DB.batch([
    // Invalida links anteriores ainda não usados
    env.DB.prepare(`UPDATE password_resets SET usado_em = datetime('now') WHERE user_id = ? AND usado_em IS NULL`).bind(u.id),
    env.DB.prepare(`INSERT INTO password_resets (token_hash, user_id, expira_em, ip) VALUES (?, ?, datetime('now','+30 minutes'), ?)`)
      .bind(await sha256Hex(token), u.id, ip),
  ]);
  // O token vai depois do "#": não aparece em logs de servidor nem no Referer
  const link = `${env.SITE_URL || url.origin}/redefinir-senha.html#t=${token}`;
  const res = await enviarEmailRecuperacao(env, { usuario: u, link });
  await env.DB.prepare('INSERT INTO audit_log (user_id, acao, detalhe) VALUES (?, ?, ?)')
    .bind(u.id, 'SENHA_RECUPERACAO_SOLICITADA', JSON.stringify({ enviado: res.enviado, motivo: res.motivo || null })).run();

  const resp = { ok: true, mensagem: MSG_ESQUECI };
  if (modo(env) === 'mock') resp.link_dev = link; // só em teste local, para o teste automatizado
  return json(resp);
}

async function rotaRedefinirSenha({ env, request }) {
  const b = await lerJson(request);
  const token = String(b.token || '');
  const senha = String(b.senha || '');
  if (token.length < 20) throw new HttpError(400, 'Link inválido.');
  if (senha.length < 8) throw new HttpError(400, 'A senha deve ter pelo menos 8 caracteres.');

  // Marca o token como usado de forma atômica (impede uso duplo)
  const r = await env.DB.prepare(
    `UPDATE password_resets SET usado_em = datetime('now')
      WHERE token_hash = ? AND usado_em IS NULL AND expira_em > datetime('now')
      RETURNING user_id`
  ).bind(await sha256Hex(token)).first();
  if (!r) throw new HttpError(400, 'Este link é inválido, já foi usado ou expirou. Peça um novo em "Esqueci minha senha".');

  // Troca a senha e derruba todas as sessões abertas da conta
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET senha_hash = ? WHERE id = ?').bind(await gerarHashSenha(senha), r.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(r.user_id),
    env.DB.prepare('INSERT INTO audit_log (user_id, acao, detalhe) VALUES (?, ?, ?)').bind(r.user_id, 'SENHA_REDEFINIDA', 'via link de recuperação'),
  ]);
  return json({ ok: true }, 200, { 'set-cookie': await criarSessao(env, r.user_id) });
}

async function rotaLogout({ env, request }) {
  await encerrarSessao(env, request);
  return json({ ok: true }, 200, { 'set-cookie': cookieLogout() });
}

async function rotaEu({ user }) {
  if (!user) return json({ usuario: null });
  return json({ usuario: { ...user, cpf: user.cpf ? `***.***.***-${user.cpf.slice(-2)}` : null, tem_cpf: !!user.cpf } });
}

async function rotaPerfil({ env, request, user }) {
  exigirLogin(user);
  const b = await lerJson(request);
  const campos = [], valores = [];
  if (b.nome !== undefined) {
    const n = String(b.nome).trim().slice(0, 120);
    if (n.length < 3) throw new HttpError(400, 'Nome inválido.');
    campos.push('nome = ?'); valores.push(n);
  }
  if (b.telefone) {
    const t = normalizarTelefone(b.telefone);
    if (!telefoneValido(t)) throw new HttpError(400, 'Telefone inválido.');
    campos.push('telefone = ?'); valores.push(t);
  }
  if (b.email) {
    const e = normalizarEmail(b.email);
    if (!emailValido(e)) throw new HttpError(400, 'E-mail inválido.');
    campos.push('email = ?'); valores.push(e);
  }
  if (b.cpf) {
    if (!cpfValido(b.cpf)) throw new HttpError(400, 'CPF inválido.');
    campos.push('cpf = ?'); valores.push(somenteDigitos(b.cpf));
  }
  if (!campos.length) return json({ ok: true });
  try {
    await env.DB.prepare(`UPDATE users SET ${campos.join(', ')} WHERE id = ?`).bind(...valores, user.id).run();
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'E-mail ou telefone já usado por outra conta.');
    throw e;
  }
  return json({ ok: true });
}

// =====================================================================
// LOJA
// =====================================================================
function cursoPublico(c) {
  return {
    id: c.id, slug: c.slug, titulo: c.titulo, descricao: c.descricao, preco_centavos: c.preco_centavos,
    imagem_url: c.imagem_url, estoque: c.estoque, tem_pdf: !!c.pdf_key,
  };
}

async function rotaListarCursos({ env }) {
  await liberarReservasVencidas(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM course_codes k WHERE k.course_id = c.id AND k.status = 'disponivel') AS estoque
       FROM courses c WHERE c.ativo = 1 ORDER BY c.id`
  ).all();
  return json({ cursos: results.map(cursoPublico) });
}

async function rotaCurso({ env, params }) {
  await liberarReservasVencidas(env.DB);
  const c = await env.DB.prepare(
    `SELECT c.*, (SELECT COUNT(*) FROM course_codes k WHERE k.course_id = c.id AND k.status = 'disponivel') AS estoque
       FROM courses c WHERE c.slug = ? AND c.ativo = 1`
  ).bind(params.slug).first();
  if (!c) throw new HttpError(404, 'Curso não encontrado.');
  return json({ curso: cursoPublico(c) });
}

function pedidoPublico(p) {
  return {
    id: p.id, course_id: p.course_id, curso_titulo: p.curso_titulo, curso_slug: p.curso_slug,
    valor_centavos: p.valor_centavos, status: p.status,
    pix_emv: p.status === 'aguardando_pagamento' ? p.pix_emv : null,
    pix_qrcode: p.status === 'aguardando_pagamento' ? p.pix_qrcode : null,
    pix_expira_em: p.pix_expira_em,
    codigo: p.status === 'pago' ? p.codigo_entregue : null,
    tem_pdf: !!p.pdf_key,
    criado_em: p.criado_em, pago_em: p.pago_em,
  };
}

const SQL_PEDIDO = `SELECT o.*, c.titulo AS curso_titulo, c.slug AS curso_slug, c.pdf_key
                      FROM orders o JOIN courses c ON c.id = o.course_id`;

async function rotaCheckout(context) {
  const { env, request, user } = context;
  exigirLogin(user);
  const b = await lerJson(request);
  const courseId = Number(b.course_id);

  // 1) Dados obrigatórios para Pix na AppMax: CPF e telefone
  const cpf = somenteDigitos(b.cpf || user.cpf);
  const telefone = normalizarTelefone(b.telefone || user.telefone);
  if (!cpfValido(cpf)) throw new HttpError(400, 'Informe um CPF válido para gerar o Pix.');
  if (!telefoneValido(telefone)) throw new HttpError(400, 'Informe um telefone válido (DDD + número).');
  if (cpf !== user.cpf || telefone !== user.telefone) {
    try {
      await env.DB.prepare('UPDATE users SET cpf = ?, telefone = ? WHERE id = ?').bind(cpf, telefone, user.id).run();
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Este telefone já pertence a outra conta.');
      throw e;
    }
    user.cpf = cpf; user.telefone = telefone;
  }

  // 2) Devolve ao estoque reservas vencidas antes de verificar disponibilidade
  await liberarReservasVencidas(env.DB);

  const curso = await env.DB.prepare('SELECT * FROM courses WHERE id = ? AND ativo = 1').bind(courseId).first();
  if (!curso) throw new HttpError(404, 'Curso não encontrado ou indisponível.');

  // 3) Já existe Pix pendente deste usuário para este curso?
  //    Se ainda estiver dentro da validade, reaproveita (não segura 2 códigos).
  //    Se já expirou (ex.: entre 30 e 45 min) ou ficou sem Pix, confere na AppMax e libera para gerar um novo.
  const pendente = await env.DB.prepare(`${SQL_PEDIDO} WHERE o.user_id = ? AND o.course_id = ? AND o.status = 'aguardando_pagamento'`)
    .bind(user.id, courseId).first();
  if (pendente) {
    const expMs = pendente.pix_expira_em ? new Date(pendente.pix_expira_em).getTime() : 0;
    const pixAindaValido = Boolean(pendente.pix_emv) && Number.isFinite(expMs) && expMs > Date.now() + 15_000;
    if (pixAindaValido) {
      return json({ pedido: pedidoPublico(pendente), reaproveitado: true });
    }
    if (pendente.appmax_order_id && modo(env) !== 'mock') {
      const st = await consultarStatus(env, pendente.appmax_order_id);
      if (STATUS_PAGOS.includes(st)) {
        await entregarPedido(context, pendente.id);
        const pago = await env.DB.prepare(`${SQL_PEDIDO} WHERE o.id = ?`).bind(pendente.id).first();
        return json({ pedido: pedidoPublico(pago), reaproveitado: true });
      }
    }
    const novoStatus = pendente.pix_emv ? 'expirado' : 'cancelado';
    await env.DB.batch([
      env.DB.prepare(`UPDATE orders SET status = ?1, atualizado_em = datetime('now') WHERE id = ?2 AND status = 'aguardando_pagamento'`)
        .bind(novoStatus, pendente.id),
      env.DB.prepare(`UPDATE course_codes SET status = 'disponivel', order_id = NULL, reservado_ate = NULL WHERE order_id = ?1 AND status = 'reservado'`)
        .bind(pendente.id),
    ]);
  }

  // 4) Cria o pedido (índice único impede 2 pendentes simultâneos do mesmo usuário/curso)
  let pedidoId;
  try {
    const r = await env.DB.prepare(
      'INSERT INTO orders (user_id, course_id, valor_centavos) VALUES (?, ?, ?) RETURNING id'
    ).bind(user.id, courseId, curso.preco_centavos).first();
    pedidoId = r.id;
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Você já tem um Pix sendo gerado para este curso. Aguarde alguns segundos.');
    throw e;
  }

  // 5) Reserva ATÔMICA do código. Sem código => esgotado, nenhum Pix é gerado.
  const reservou = await reservarCodigo(env.DB, courseId, pedidoId);
  if (!reservou) {
    await env.DB.prepare(`UPDATE orders SET status='cancelado', atualizado_em=datetime('now') WHERE id=?`).bind(pedidoId).run();
    throw new HttpError(409, 'Curso esgotado no momento. Todos os IDs disponíveis já foram vendidos ou estão reservados.', { esgotado: true });
  }

  // 6) Gera o Pix na AppMax. Se falhar, devolve o código ao estoque.
  try {
    const expiraEm = new Date(Date.now() + MINUTOS_PIX * 60_000);
    const pix = await criarCobrancaPix(env, {
      pedidoId, usuario: user, curso, expiraEm, ip: request.headers.get('cf-connecting-ip'),
    });
    await env.DB.prepare(
      `UPDATE orders SET appmax_order_id = ?, appmax_customer_id = ?, pix_emv = ?, pix_qrcode = ?, pix_expira_em = ?, atualizado_em = datetime('now')
        WHERE id = ?`
    ).bind(pix.appmaxOrderId, pix.appmaxCustomerId, pix.emv, pix.qrcode, pix.expiraEm.toISOString(), pedidoId).run();
    await atualizarPrazoReserva(env.DB, pedidoId, pix.expiraEm);
  } catch (e) {
    await liberarCodigoDoPedido(env.DB, pedidoId);
    await env.DB.prepare(`UPDATE orders SET status='cancelado', atualizado_em=datetime('now') WHERE id=?`).bind(pedidoId).run();
    throw e;
  }

  const p = await env.DB.prepare(`${SQL_PEDIDO} WHERE o.id = ?`).bind(pedidoId).first();
  return json({ pedido: pedidoPublico(p) }, 201);
}

async function rotaMeusPedidos({ env, user }) {
  exigirLogin(user);
  await liberarReservasVencidas(env.DB);
  const { results } = await env.DB.prepare(`${SQL_PEDIDO} WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 100`).bind(user.id).all();
  return json({ pedidos: results.map(pedidoPublico) });
}

async function carregarPedidoDoUsuario(env, user, id) {
  const p = await env.DB.prepare(`${SQL_PEDIDO} WHERE o.id = ?`).bind(Number(id)).first();
  if (!p || (p.user_id !== user.id && user.role !== 'admin')) throw new HttpError(404, 'Pedido não encontrado.');
  return p;
}

// Consulta do pedido (a tela do Pix faz polling aqui). Se ainda pendente,
// confere na AppMax no máximo a cada 10 s — cobre o caso de o webhook não chegar.
async function rotaPedido(context) {
  const { env, user, params } = context;
  exigirLogin(user);
  await liberarReservasVencidas(env.DB);
  let p = await carregarPedidoDoUsuario(env, user, params.id);
  if (p.status === 'aguardando_pagamento' && p.appmax_order_id && modo(env) !== 'mock') {
    const ultima = new Date(p.atualizado_em.replace(' ', 'T') + 'Z').getTime();
    if (Date.now() - ultima > 10_000) {
      await env.DB.prepare(`UPDATE orders SET atualizado_em = datetime('now') WHERE id = ?`).bind(p.id).run();
      await sincronizarComAppmax(context, p);
      p = await carregarPedidoDoUsuario(env, user, params.id);
    }
  }
  return json({ pedido: pedidoPublico(p) });
}

async function rotaCancelarPedido({ env, user, params }) {
  exigirLogin(user);
  const p = await carregarPedidoDoUsuario(env, user, params.id);
  if (p.status !== 'aguardando_pagamento') throw new HttpError(400, 'Este pedido não pode mais ser cancelado.');
  // Antes de cancelar, garante que não foi pago (evita cancelar Pix já pago)
  if (p.appmax_order_id && modo(env) !== 'mock') {
    const st = await consultarStatus(env, p.appmax_order_id);
    if (STATUS_PAGOS.includes(st)) throw new HttpError(409, 'Este Pix já foi pago. Atualize a página.');
  }
  await env.DB.batch([
    env.DB.prepare(`UPDATE orders SET status='cancelado', atualizado_em=datetime('now') WHERE id=? AND status='aguardando_pagamento'`).bind(p.id),
    env.DB.prepare(`UPDATE course_codes SET status='disponivel', order_id=NULL, reservado_ate=NULL WHERE order_id=? AND status='reservado'`).bind(p.id),
  ]);
  return json({ ok: true });
}

async function gerarPdf(context, pedido) {
  const { env, request } = context;
  const curso = await env.DB.prepare('SELECT * FROM courses WHERE id = ?').bind(pedido.course_id).first();
  const usuario = await env.DB.prepare('SELECT id, nome, email, telefone FROM users WHERE id = ?').bind(pedido.user_id).first();
  let pdfCurso = null;
  if (curso.pdf_key) {
    const obj = await env.ARQUIVOS.get(curso.pdf_key);
    if (obj) pdfCurso = new Uint8Array(await obj.arrayBuffer());
  }
  let logoJpg = null;
  try {
    const r = await env.ASSETS.fetch(new URL('/assets/logo-web.jpg', request.url));
    if (r.ok) logoJpg = new Uint8Array(await r.arrayBuffer());
  } catch { /* sem logo */ }
  const bytes = await montarPdfAluno({ pdfCurso, logoJpg, curso, pedido, usuario });
  return { bytes, curso, usuario };
}

async function rotaPdfPedido(context) {
  const { env, user, params } = context;
  exigirLogin(user);
  const p = await carregarPedidoDoUsuario(env, user, params.id);
  if (p.status !== 'pago') throw new HttpError(403, 'O PDF é liberado após a confirmação do pagamento.');
  const { bytes, curso } = await gerarPdf(context, p);
  return new Response(bytes, {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename="curso-${curso.slug}-${p.codigo_entregue}.pdf"`,
      'cache-control': 'private, no-store',
    },
  });
}

// =====================================================================
// PAGAMENTO: confirmação, entrega e webhook
// =====================================================================

// Consulta o status real na AppMax e aplica no pedido
async function sincronizarComAppmax(context, pedido) {
  const { env } = context;
  const st = await consultarStatus(env, pedido.appmax_order_id);
  if (STATUS_PAGOS.includes(st)) return await entregarPedido(context, pedido.id);
  if (STATUS_CANCELADOS.includes(st)) {
    if (pedido.status === 'pago') {
      // Estorno/chargeback depois da entrega: só sinaliza (o código já foi revelado ao cliente)
      await env.DB.prepare(`UPDATE orders SET status='estornado', atualizado_em=datetime('now') WHERE id=?`).bind(pedido.id).run();
    } else if (pedido.status === 'aguardando_pagamento') {
      await env.DB.batch([
        env.DB.prepare(`UPDATE orders SET status='cancelado', atualizado_em=datetime('now') WHERE id=? AND status='aguardando_pagamento'`).bind(pedido.id),
        env.DB.prepare(`UPDATE course_codes SET status='disponivel', order_id=NULL, reservado_ate=NULL WHERE order_id=? AND status='reservado'`).bind(pedido.id),
      ]);
    }
  }
  return { status: st };
}

// Efetiva a venda e dispara o e-mail com o ID + PDF (apenas uma vez)
async function entregarPedido(context, pedidoId) {
  const { env } = context;
  const r = await efetivarVenda(env.DB, pedidoId);
  if (r.status === 'pago') {
    const tarefa = enviarEmailUmaVez(context, pedidoId).catch((e) => console.error('E-mail falhou', e?.stack || e));
    context.waitUntil ? context.waitUntil(tarefa) : await tarefa;
  }
  if (r.status === 'pago_sem_estoque') {
    await env.DB.prepare('INSERT INTO audit_log (acao, detalhe) VALUES (?, ?)')
      .bind('ALERTA_PAGO_SEM_ESTOQUE', `Pedido ${pedidoId} pago sem código disponível — estornar ou repor estoque`).run();
  }
  return r;
}

async function enviarEmailUmaVez(context, pedidoId, forcar = false) {
  const { env, url } = context;
  // "Reivindica" o envio de forma atômica para não mandar 2 e-mails
  const claim = forcar
    ? await env.DB.prepare(`UPDATE orders SET email_enviado_em = datetime('now') WHERE id = ? AND status='pago' RETURNING id`).bind(pedidoId).first()
    : await env.DB.prepare(`UPDATE orders SET email_enviado_em = datetime('now') WHERE id = ? AND status='pago' AND email_enviado_em IS NULL RETURNING id`).bind(pedidoId).first();
  if (!claim) return { enviado: false, motivo: 'já enviado' };
  const pedido = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(pedidoId).first();
  const { bytes, curso, usuario } = await gerarPdf(context, pedido);
  const res = await enviarEmailCompra(env, { usuario, curso, pedido, pdfBytes: bytes, siteUrl: env.SITE_URL || url.origin });
  if (!res.enviado) {
    await env.DB.prepare('UPDATE orders SET email_enviado_em = NULL WHERE id = ?').bind(pedidoId).run();
  }
  return res;
}

// Webhook: valida assinatura, registra o evento (idempotente) e SEMPRE confere na API
async function rotaWebhookAppmax(context) {
  const { env, request } = context;
  const bruto = await request.text();
  const assinatura = await assinaturaValida(env, bruto, request.headers.get('signature'));
  if (assinatura === false) return json({ erro: 'assinatura inválida' }, 401);

  let ev;
  try { ev = JSON.parse(bruto); } catch { return json({ erro: 'json inválido' }, 400); }
  const appmaxOrderId = Number(ev?.data?.order_id || ev?.data?.id || 0) || null;
  const evento = String(ev?.event || 'desconhecido').slice(0, 60);

  const ins = await env.DB.prepare(
    'INSERT OR IGNORE INTO webhook_events (appmax_order_id, evento, payload) VALUES (?, ?, ?)'
  ).bind(appmaxOrderId, evento, bruto.slice(0, 20000)).run();

  if (appmaxOrderId && ins.meta.changes > 0) {
    const pedido = await env.DB.prepare('SELECT * FROM orders WHERE appmax_order_id = ?').bind(appmaxOrderId).first();
    if (pedido) {
      // Responde rápido (AppMax exige < 5 s) e processa em segundo plano
      context.waitUntil(sincronizarComAppmax(context, pedido).catch((e) => console.error('Webhook processamento', e?.stack || e)));
    }
  }
  return json({ ok: true });
}

async function rotaSimularPagamento(context) {
  const { env, user, params } = context;
  if (modo(env) !== 'mock') throw new HttpError(404, 'Rota não encontrada.');
  exigirLogin(user);
  const p = await carregarPedidoDoUsuario(env, user, params.id);
  const r = await entregarPedido(context, p.id);
  return json({ ok: true, resultado: r });
}

// =====================================================================
// PAINEL ADMIN
// =====================================================================
async function auditar(env, user, acao, detalhe) {
  await env.DB.prepare('INSERT INTO audit_log (user_id, acao, detalhe) VALUES (?, ?, ?)').bind(user.id, acao, String(detalhe).slice(0, 2000)).run();
}

async function rotaAdminResumo({ env, user }) {
  exigirAdmin(user);
  await liberarReservasVencidas(env.DB);
  const { results: cursos } = await env.DB.prepare(
    `SELECT c.id, c.titulo, c.preco_centavos, c.ativo,
            SUM(k.status='disponivel') AS disponiveis, SUM(k.status='reservado') AS reservados,
            SUM(k.status='vendido') AS vendidos, SUM(k.status='inativo') AS inativos
       FROM courses c LEFT JOIN course_codes k ON k.course_id = c.id
      GROUP BY c.id ORDER BY c.id`
  ).all();
  const vendas = await env.DB.prepare(
    `SELECT COUNT(*) AS qtd, COALESCE(SUM(valor_centavos),0) AS total FROM orders WHERE status='pago'`
  ).first();
  const alertas = await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders WHERE status='pago_sem_estoque'`).first();
  return json({ cursos, vendas, alertas_pago_sem_estoque: alertas.n, modo_pagamento: modo(env) });
}

async function rotaAdminCursos({ env, user }) {
  exigirAdmin(user);
  const { results } = await env.DB.prepare('SELECT * FROM courses ORDER BY id').all();
  return json({ cursos: results });
}

function validarCurso(b, parcial = false) {
  const out = {};
  if (!parcial || b.titulo !== undefined) {
    const t = String(b.titulo || '').trim();
    if (t.length < 3 || t.length > 150) throw new HttpError(400, 'Título deve ter entre 3 e 150 caracteres.');
    out.titulo = t;
  }
  if (!parcial || b.preco !== undefined) {
    // Aceita "49,90" ou 49.9 — converte para centavos (inteiro)
    const n = Number(String(b.preco).replace(/\./g, (m, i, s) => (s.includes(',') ? '' : m)).replace(',', '.'));
    if (!isFinite(n) || n < 0 || n > 100000) throw new HttpError(400, 'Preço inválido.');
    out.preco_centavos = Math.round(n * 100);
  }
  if (b.descricao !== undefined) out.descricao = String(b.descricao).slice(0, 5000);
  if (b.imagem_url !== undefined) {
    const u = String(b.imagem_url || '').trim();
    if (u && !/^https:\/\/|^\/assets\//.test(u)) throw new HttpError(400, 'URL da imagem deve começar com https:// ou /assets/.');
    out.imagem_url = u || null;
  }
  if (b.ativo !== undefined) out.ativo = b.ativo ? 1 : 0;
  if (b.slug !== undefined && b.slug) out.slug = slugify(b.slug);
  return out;
}

async function rotaAdminCriarCurso({ env, request, user }) {
  exigirAdmin(user);
  const b = await lerJson(request);
  const c = validarCurso(b);
  const slug = c.slug || slugify(c.titulo);
  try {
    const r = await env.DB.prepare(
      'INSERT INTO courses (slug, titulo, descricao, preco_centavos, ativo, imagem_url) VALUES (?, ?, ?, ?, ?, ?) RETURNING id'
    ).bind(slug, c.titulo, c.descricao || '', c.preco_centavos, c.ativo ?? 1, c.imagem_url || null).first();
    await auditar(env, user, 'CURSO_CRIADO', `${r.id} ${c.titulo} ${c.preco_centavos}`);
    return json({ ok: true, id: r.id, slug }, 201);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'Já existe um curso com esse endereço (slug).');
    throw e;
  }
}

async function rotaAdminEditarCurso({ env, request, user, params }) {
  exigirAdmin(user);
  const c = validarCurso(await lerJson(request), true);
  const chaves = Object.keys(c);
  if (!chaves.length) return json({ ok: true });
  const antes = await env.DB.prepare('SELECT preco_centavos FROM courses WHERE id=?').bind(Number(params.id)).first();
  if (!antes) throw new HttpError(404, 'Curso não encontrado.');
  await env.DB.prepare(`UPDATE courses SET ${chaves.map((k) => `${k} = ?`).join(', ')}, atualizado_em = datetime('now') WHERE id = ?`)
    .bind(...chaves.map((k) => c[k]), Number(params.id)).run();
  await auditar(env, user, 'CURSO_EDITADO', `${params.id} ${JSON.stringify(c)} (preço anterior ${antes.preco_centavos})`);
  // Observação: Pix já gerados mantêm o valor antigo (valor gravado no pedido)
  return json({ ok: true });
}

async function rotaAdminUploadPdf({ env, request, user, params }) {
  exigirAdmin(user);
  const id = Number(params.id);
  const curso = await env.DB.prepare('SELECT * FROM courses WHERE id=?').bind(id).first();
  if (!curso) throw new HttpError(404, 'Curso não encontrado.');
  const form = await request.formData();
  const arq = form.get('arquivo');
  if (!arq || typeof arq === 'string') throw new HttpError(400, 'Envie o arquivo PDF no campo "arquivo".');
  if (arq.size > 50 * 1024 * 1024) throw new HttpError(413, 'PDF acima de 50 MB.');
  const bytes = new Uint8Array(await arq.arrayBuffer());
  // Confere a assinatura real de PDF ("%PDF"), não só a extensão
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw new HttpError(400, 'O arquivo não é um PDF válido.');
  const key = `cursos/${id}/${crypto.randomUUID()}.pdf`;
  await env.ARQUIVOS.put(key, bytes, { httpMetadata: { contentType: 'application/pdf' } });
  await env.DB.prepare(`UPDATE courses SET pdf_key=?, pdf_nome=?, atualizado_em=datetime('now') WHERE id=?`)
    .bind(key, String(arq.name || 'curso.pdf').slice(0, 200), id).run();
  if (curso.pdf_key) await env.ARQUIVOS.delete(curso.pdf_key).catch(() => {});
  await auditar(env, user, 'PDF_ENVIADO', `${id} ${arq.name} ${arq.size}`);
  return json({ ok: true, pdf_nome: arq.name, bytes: arq.size });
}

async function rotaAdminListarCodigos({ env, user, params, url }) {
  exigirAdmin(user);
  await liberarReservasVencidas(env.DB);
  const status = url.searchParams.get('status');
  const filtro = ['disponivel', 'reservado', 'vendido', 'inativo'].includes(status) ? 'AND k.status = ?' : '';
  const binds = [Number(params.id)];
  if (filtro) binds.push(status);
  const { results } = await env.DB.prepare(
    `SELECT k.id, k.codigo, k.status, k.order_id, k.reservado_ate, k.vendido_em, k.criado_em,
            u.nome AS comprador, COALESCE(u.email, u.telefone) AS contato
       FROM course_codes k LEFT JOIN orders o ON o.id = k.order_id LEFT JOIN users u ON u.id = o.user_id
      WHERE k.course_id = ? ${filtro} ORDER BY k.id LIMIT 2000`
  ).bind(...binds).all();
  return json({ codigos: results });
}

// Importação de códigos: recebe lista de textos. Duplicados são ignorados.
async function rotaAdminImportarCodigos({ env, request, user, params }) {
  exigirAdmin(user);
  const id = Number(params.id);
  if (!(await env.DB.prepare('SELECT id FROM courses WHERE id=?').bind(id).first())) throw new HttpError(404, 'Curso não encontrado.');
  const b = await lerJson(request, 5_000_000);
  const lista = Array.isArray(b.codigos) ? b.codigos : String(b.texto || '').split(/[\r\n;\t]+/);

  const validos = [], invalidos = [];
  const vistos = new Set();
  for (const bruto of lista) {
    const c = String(bruto ?? '').trim();
    if (!c) continue;
    // Bloqueia notação científica vinda do Excel (ex.: 8,27195E+15) — perderia dígitos
    if (/e\+?\d+$/i.test(c) || !/^[A-Za-z0-9\-_.]{4,64}$/.test(c)) { invalidos.push(c); continue; }
    if (vistos.has(c)) continue;
    vistos.add(c);
    validos.push(c);
  }
  if (validos.length > 20000) throw new HttpError(400, 'Máximo de 20.000 códigos por importação.');

  let inseridos = 0;
  for (let i = 0; i < validos.length; i += 100) {
    const lote = validos.slice(i, i + 100).map((c) =>
      env.DB.prepare('INSERT OR IGNORE INTO course_codes (course_id, codigo) VALUES (?, ?)').bind(id, c));
    const res = await env.DB.batch(lote);
    inseridos += res.reduce((s, r) => s + (r.meta?.changes || 0), 0);
  }
  await auditar(env, user, 'CODIGOS_IMPORTADOS', `curso ${id}: ${inseridos} novos, ${validos.length - inseridos} duplicados, ${invalidos.length} inválidos`);
  return json({ ok: true, recebidos: validos.length, inseridos, duplicados: validos.length - inseridos, invalidos });
}

async function rotaAdminInativarCodigo({ env, user, params }) {
  exigirAdmin(user);
  const r = await env.DB.prepare(`UPDATE course_codes SET status='inativo' WHERE id=? AND status='disponivel' RETURNING codigo`).bind(Number(params.id)).first();
  if (!r) throw new HttpError(400, 'Só é possível inativar códigos disponíveis (não reservados/vendidos).');
  await auditar(env, user, 'CODIGO_INATIVADO', `${params.id} ${r.codigo}`);
  return json({ ok: true });
}

async function rotaAdminReativarCodigo({ env, user, params }) {
  exigirAdmin(user);
  const r = await env.DB.prepare(`UPDATE course_codes SET status='disponivel' WHERE id=? AND status='inativo' RETURNING codigo`).bind(Number(params.id)).first();
  if (!r) throw new HttpError(400, 'Código não está inativo.');
  await auditar(env, user, 'CODIGO_REATIVADO', `${params.id} ${r.codigo}`);
  return json({ ok: true });
}

async function rotaAdminPedidos({ env, user, url }) {
  exigirAdmin(user);
  await liberarReservasVencidas(env.DB);
  const status = url.searchParams.get('status');
  const filtro = status ? 'WHERE o.status = ?' : '';
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.status, o.valor_centavos, o.appmax_order_id, o.codigo_entregue, o.criado_em, o.pago_em, o.email_enviado_em,
            c.titulo AS curso, u.nome, COALESCE(u.email, u.telefone) AS contato
       FROM orders o JOIN courses c ON c.id=o.course_id JOIN users u ON u.id=o.user_id
       ${filtro} ORDER BY o.id DESC LIMIT 500`
  ).bind(...(status ? [status] : [])).all();
  return json({ pedidos: results });
}

async function rotaAdminReverificar(context) {
  const { env, user, params } = context;
  exigirAdmin(user);
  const p = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(Number(params.id)).first();
  if (!p) throw new HttpError(404, 'Pedido não encontrado.');
  if (!p.appmax_order_id) throw new HttpError(400, 'Pedido sem cobrança na AppMax.');
  if (modo(env) === 'mock') return json({ ok: true, aviso: 'Modo mock: use a simulação de pagamento.' });
  const r = await sincronizarComAppmax(context, p);
  await auditar(env, user, 'PEDIDO_REVERIFICADO', `${p.id} -> ${JSON.stringify(r)}`);
  return json({ ok: true, resultado: r });
}

async function rotaAdminReenviarEmail(context) {
  const { env, user, params } = context;
  exigirAdmin(user);
  const r = await enviarEmailUmaVez(context, Number(params.id), true);
  await auditar(env, user, 'EMAIL_REENVIADO', `${params.id} ${JSON.stringify(r)}`);
  return json({ ok: true, resultado: r });
}

async function rotaAdminVendasCsv({ env, user }) {
  exigirAdmin(user);
  const { results } = await env.DB.prepare(
    `SELECT o.id, o.pago_em, c.titulo, u.nome, u.email, u.telefone, o.valor_centavos, o.codigo_entregue, o.appmax_order_id
       FROM orders o JOIN courses c ON c.id=o.course_id JOIN users u ON u.id=o.user_id
      WHERE o.status='pago' ORDER BY o.id`
  ).all();
  // Prefixo ' no código evita o Excel converter 16 dígitos em notação científica
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const linhas = [['pedido', 'pago_em_utc', 'curso', 'nome', 'email', 'telefone', 'valor', 'id_unico', 'appmax_order_id'].join(';')];
  for (const r of results) {
    linhas.push([r.id, r.pago_em, r.titulo, r.nome, r.email, r.telefone, (r.valor_centavos / 100).toFixed(2).replace('.', ','), `'${r.codigo_entregue}`, r.appmax_order_id].map(esc).join(';'));
  }
  return new Response('﻿' + linhas.join('\r\n'), {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="vendas-${sqlDate().slice(0, 10)}.csv"` },
  });
}

async function rotaAdminUsuarios({ env, user }) {
  exigirAdmin(user);
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.nome, u.email, u.telefone, u.role, u.criado_em,
            (SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id AND o.status='pago') AS compras
       FROM users u ORDER BY u.id DESC LIMIT 1000`
  ).all();
  return json({ usuarios: results });
}
