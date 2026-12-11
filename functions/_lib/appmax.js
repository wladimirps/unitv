// ---------------------------------------------------------------------
// Cliente da API v1 da AppMax (OAuth2 client_credentials)
// Documentação: https://docs.appmax.com.br
//
// Variáveis usadas:
//   APPMAX_MODO            -> 'mock' (testes locais), 'sandbox' ou 'producao'
//   APPMAX_CLIENT_ID       -> credencial de LOJISTA (merchant)  [secret]
//   APPMAX_CLIENT_SECRET   -> credencial de LOJISTA (merchant)  [secret]
//   APPMAX_VALOR_EM_CENTAVOS -> 'true' (padrão) envia 12300 = R$123,00; 'false' envia 123.00
// ---------------------------------------------------------------------
import { HttpError, bufParaHex, iguaisTempoConstante } from './util.js';

const HOSTS = {
  sandbox: { auth: 'https://auth.sandboxappmax.com.br', api: 'https://api.sandboxappmax.com.br' },
  producao: { auth: 'https://auth.appmax.com.br', api: 'https://api.appmax.com.br' },
};

// Status da AppMax que significam "pagamento confirmado"
export const STATUS_PAGOS = ['aprovado', 'integrado', 'pendente_integracao', 'pendente_integracao_em_analise'];
export const STATUS_CANCELADOS = ['cancelado', 'estornado', 'recusado_por_risco', 'chargeback_perdido'];

export const modo = (env) => (env.APPMAX_MODO || 'mock').toLowerCase();

// Cache do token em memória do isolate (vale 1h; renovamos com 5 min de folga)
let tokenCache = { valor: null, expira: 0, modo: null };

async function obterToken(env) {
  const m = modo(env);
  if (tokenCache.valor && tokenCache.modo === m && Date.now() < tokenCache.expira) return tokenCache.valor;
  if (!env.APPMAX_CLIENT_ID || !env.APPMAX_CLIENT_SECRET) {
    throw new HttpError(500, 'Pagamento indisponível: credenciais da AppMax não configuradas.');
  }
  const corpo = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: env.APPMAX_CLIENT_ID,
    client_secret: env.APPMAX_CLIENT_SECRET,
  });
  const r = await fetch(`${HOSTS[m].auth}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: corpo,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) {
    console.error('AppMax token falhou', r.status, JSON.stringify(d).slice(0, 500));
    throw new HttpError(502, `Não foi possível autenticar no meio de pagamento (HTTP ${r.status}${d.error ? ': ' + d.error : ''}).`);
  }
  tokenCache = { valor: d.access_token, expira: Date.now() + (Number(d.expires_in || 3600) - 300) * 1000, modo: m };
  return tokenCache.valor;
}

async function chamar(env, metodo, caminho, corpo, headersExtra = {}) {
  const m = modo(env);
  const token = await obterToken(env);
  const r = await fetch(`${HOSTS[m].api}${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json', ...headersExtra },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    console.error('AppMax erro', metodo, caminho, r.status, JSON.stringify(d).slice(0, 800));
    throw new HttpError(502, 'O meio de pagamento recusou a operação. Tente novamente em instantes.', { appmax: d });
  }
  return d;
}

const valor = (env, centavos) =>
  String(env.APPMAX_VALOR_EM_CENTAVOS ?? 'true') === 'false' ? Number((centavos / 100).toFixed(2)) : centavos;

// Hora de Brasília no formato exigido pela AppMax: "Y-m-d H:i:s"
function horaBrasilia(date) {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(date).reduce((a, x) => ((a[x.type] = x.value), a), {});
  return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}:${p.second}`;
}

// Converte "Y-m-d H:i:s" (Brasília, UTC-3) ou ISO com fuso horário para Date UTC
function brasiliaParaDate(s) {
  if (!s) return null;
  const txt = String(s).trim();
  const iso = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(txt)
    ? txt.replace(' ', 'T')
    : txt.replace(' ', 'T') + '-03:00';
  const d = new Date(iso);
  return isNaN(d) ? null : d;
}

/**
 * Cria cliente + pedido + cobrança Pix na AppMax.
 * Retorna { appmaxOrderId, appmaxCustomerId, emv, qrcode, expiraEm(Date) }
 */
export async function criarCobrancaPix(env, { pedidoId, usuario, curso, ip, expiraEm }) {
  if (modo(env) === 'mock') {
    // Modo de teste local: nenhum dinheiro envolvido. Pague via /api/dev/simular-pagamento
    return {
      appmaxOrderId: 900000 + pedidoId,
      appmaxCustomerId: 1,
      emv: `00020126MOCK-PIX-PEDIDO-${pedidoId}-NAO-PAGAR5204000053039865802BR6304ABCD`,
      qrcode: null,
      expiraEm,
    };
  }

  const [primeiro, ...resto] = usuario.nome.trim().split(/\s+/);
  const cli = await chamar(env, 'POST', '/v1/customers', {
    first_name: primeiro,
    last_name: resto.join(' ') || primeiro,
    email: usuario.email || `${usuario.telefone}@sem-email.tudonofree.com`,
    phone: usuario.telefone,
    document_number: usuario.cpf,
    ip: ip || '127.0.0.1',
  });
  const customerId = cli?.data?.customer?.id;
  if (!customerId) throw new HttpError(502, 'Resposta inesperada da AppMax (cliente).');

  const sku = `curso-${curso.id}`;
  const ped = await chamar(env, 'POST', '/v1/orders', {
    customer_id: customerId,
    products_value: valor(env, curso.preco_centavos),
    discount_value: 0,
    shipping_value: 0,
    products: [{ sku, name: curso.titulo.slice(0, 100), quantity: 1, unit_value: valor(env, curso.preco_centavos), type: 'digital' }],
    metadata: { pedido_interno: String(pedidoId) },
  });
  const orderId = ped?.data?.order?.id;
  if (!orderId) throw new HttpError(502, 'Resposta inesperada da AppMax (pedido).');

  // Idempotency-Key: se a requisição for repetida, a AppMax devolve o mesmo Pix
  const pix = await chamar(env, 'POST', '/v1/payments/pix', {
    order_id: orderId,
    payment_data: { pix: { document_number: usuario.cpf, expiration_date: horaBrasilia(expiraEm) } },
  }, { 'Idempotency-Key': `tnf-pix-${pedidoId}` });

  const pg = pix?.data?.payment || {};
  const expAppmax = brasiliaParaDate(pg.pix_expiration_date);
  const agora = Date.now();
  const expiraFinal = expAppmax && expAppmax.getTime() > agora + 60_000 && expAppmax.getTime() <= agora + 24 * 3600_000
    ? expAppmax
    : expiraEm;
  return {
    appmaxOrderId: orderId,
    appmaxCustomerId: customerId,
    emv: pg.pix_emv || null,
    qrcode: pg.pix_qrcode || null,
    expiraEm: expiraFinal,
  };
}

// Consulta o status atual do pedido na AppMax (fonte da verdade do pagamento)
export async function consultarStatus(env, appmaxOrderId) {
  if (modo(env) === 'mock') return null; // no mock, o status vem só da simulação
  const d = await chamar(env, 'GET', `/v1/orders/${Number(appmaxOrderId)}`);
  return d?.data?.order?.status || null;
}

// Diagnóstico: tenta obter o token OAuth com as credenciais configuradas
export async function testarConexao(env) {
  const m = modo(env);
  const r = {
    modo: m,
    client_id_configurado: !!env.APPMAX_CLIENT_ID,
    client_secret_configurado: !!env.APPMAX_CLIENT_SECRET,
    webhook_secret_configurado: !!env.APPMAX_WEBHOOK_SECRET,
  };
  if (m === 'mock') return { ...r, ok: true, mensagem: 'Modo mock: nenhuma chamada real à AppMax.' };
  try {
    tokenCache = { valor: null, expira: 0, modo: null }; // força nova autenticação
    await obterToken(env);
    return { ...r, ok: true, mensagem: `Autenticação na AppMax (${m}) funcionando.` };
  } catch (e) {
    return { ...r, ok: false, mensagem: e.message };
  }
}

// Confere a assinatura HMAC-SHA256 (cabeçalho "Signature") do webhook
export async function assinaturaValida(env, corpoBruto, assinatura) {
  const segredos = [env.APPMAX_WEBHOOK_SECRET, env.APPMAX_WEBHOOK_SECRET_ANTIGO].filter(Boolean);
  if (!segredos.length) return null; // sem segredo configurado: não dá para validar
  for (const s of segredos) {
    const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(s), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = bufParaHex(await crypto.subtle.sign('HMAC', chave, new TextEncoder().encode(corpoBruto)));
    if (iguaisTempoConstante(mac, String(assinatura || '').toLowerCase())) return true;
  }
  return false;
}
