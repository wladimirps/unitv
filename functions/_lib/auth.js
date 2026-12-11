// ---------------------------------------------------------------------
// Autenticação: hash de senha (PBKDF2), sessões por cookie e limites
// ---------------------------------------------------------------------
import { HttpError, bufParaBase64, base64ParaBuf, sha256Hex, sqlDate } from './util.js';

const ITERACOES = 100_000;          // máximo suportado pelo PBKDF2 nos Workers
const COOKIE = 'tnf_sessao';
const DURACAO_SESSAO_DIAS = 30;

// Gera "iteracoes$salt$hash" a partir da senha em texto
export async function gerarHashSenha(senha) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivar(senha, salt, ITERACOES);
  return `${ITERACOES}$${bufParaBase64(salt)}$${bufParaBase64(hash)}`;
}

export async function conferirSenha(senha, armazenado) {
  const [it, saltB64, hashB64] = String(armazenado).split('$');
  const hash = await derivar(senha, base64ParaBuf(saltB64), Number(it));
  const a = new Uint8Array(hash);
  const b = base64ParaBuf(hashB64);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

async function derivar(senha, salt, iteracoes) {
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(senha), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iteracoes }, chave, 256);
}

// Cria sessão: o navegador recebe o token; o banco guarda só o hash dele
export async function criarSessao(env, userId) {
  const token = bufParaBase64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, '');
  const expira = new Date(Date.now() + DURACAO_SESSAO_DIAS * 86400_000);
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expira_em) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, sqlDate(expira)).run();
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DURACAO_SESSAO_DIAS * 86400}`;
}

export function cookieLogout() {
  return `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

function lerToken(request) {
  const c = request.headers.get('cookie') || '';
  const m = c.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

// Retorna o usuário logado (ou null)
export async function usuarioDaSessao(env, request) {
  const token = lerToken(request);
  if (!token) return null;
  const u = await env.DB.prepare(
    `SELECT u.id, u.nome, u.email, u.telefone, u.cpf, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expira_em > datetime('now')`
  ).bind(await sha256Hex(token)).first();
  return u || null;
}

export async function encerrarSessao(env, request) {
  const token = lerToken(request);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
}

export function exigirLogin(user) {
  if (!user) throw new HttpError(401, 'Faça login para continuar.');
  return user;
}

export function exigirAdmin(user) {
  exigirLogin(user);
  if (user.role !== 'admin') throw new HttpError(403, 'Acesso restrito ao administrador.');
  return user;
}

// Bloqueia após 8 tentativas erradas em 15 minutos (por identificador + IP)
export async function verificarLimiteLogin(env, chave) {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM login_attempts WHERE chave = ? AND criado_em > datetime('now','-15 minutes')`
  ).bind(chave).first();
  if (r.n >= 8) throw new HttpError(429, 'Muitas tentativas. Aguarde 15 minutos e tente novamente.');
}
export async function registrarFalhaLogin(env, chave) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_attempts (chave) VALUES (?)').bind(chave),
    env.DB.prepare(`DELETE FROM login_attempts WHERE criado_em < datetime('now','-1 day')`),
  ]);
}

// Lista de e-mails que viram admin automaticamente (variável ADMIN_EMAILS)
export function ehEmailAdmin(env, email) {
  const lista = String(env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return !!email && lista.includes(email);
}
