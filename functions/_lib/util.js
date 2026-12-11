// ---------------------------------------------------------------------
// Funções utilitárias compartilhadas pela API (respostas, erros, validação)
// ---------------------------------------------------------------------

// Erro "de negócio": vira uma resposta HTTP com status e mensagem amigável
export class HttpError extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
  }
}

// Resposta JSON padrão (sem cache, pois quase tudo é dado do usuário)
export function json(dados, status = 200, headers = {}) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

// Lê o corpo JSON com limite de tamanho (evita payloads abusivos)
export async function lerJson(request, limiteBytes = 1_000_000) {
  const texto = await request.text();
  if (texto.length > limiteBytes) throw new HttpError(413, 'Requisição grande demais.');
  if (!texto) return {};
  try {
    return JSON.parse(texto);
  } catch {
    throw new HttpError(400, 'JSON inválido.');
  }
}

// Normalizações de dados de cadastro
export const normalizarEmail = (v) => (v || '').trim().toLowerCase();
export const somenteDigitos = (v) => String(v || '').replace(/\D/g, '');

export function emailValido(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 200;
}

// Telefone brasileiro: aceita com ou sem 55. Guarda sempre com 55 na frente.
export function normalizarTelefone(v) {
  let d = somenteDigitos(v);
  if (!d) return '';
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d;
}
export const telefoneValido = (t) => /^55\d{10,11}$/.test(t);

// Validação do dígito verificador do CPF (a AppMax recusa CPF inválido)
export function cpfValido(cpf) {
  const c = somenteDigitos(cpf);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  for (let t = 9; t < 11; t++) {
    let soma = 0;
    for (let i = 0; i < t; i++) soma += Number(c[i]) * (t + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== Number(c[t])) return false;
  }
  return true;
}

// Data/hora em formato SQLite (UTC): "2026-12-11 12:00:00"
export function sqlDate(d = new Date()) {
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

// Gera slug amigável para URL a partir do título do curso
export function slugify(t) {
  return String(t || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'curso';
}

// Comparação em tempo constante (usada na assinatura do webhook)
export function iguaisTempoConstante(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function bufParaHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function bufParaBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + passo));
  }
  return btoa(bin);
}

export function base64ParaBuf(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(texto) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return bufParaHex(h);
}

export const formatarBRL = (centavos) =>
  (centavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
