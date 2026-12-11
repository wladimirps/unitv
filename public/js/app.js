// =====================================================================
// Funções compartilhadas do front-end (todas as páginas carregam este arquivo)
// =====================================================================

// Chamada à API com tratamento de erro padronizado
async function api(caminho, opcoes = {}) {
  const cfg = { method: 'GET', credentials: 'same-origin', headers: {}, ...opcoes };
  if (cfg.body && !(cfg.body instanceof FormData)) {
    cfg.headers['content-type'] = 'application/json';
    cfg.body = JSON.stringify(cfg.body);
  }
  const r = await fetch(caminho, cfg);
  const tipo = r.headers.get('content-type') || '';
  const dados = tipo.includes('json') ? await r.json() : await r.blob();
  if (!r.ok) {
    const e = new Error((dados && dados.erro) || `Erro ${r.status}`);
    e.status = r.status; e.dados = dados;
    throw e;
  }
  return dados;
}

const brl = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, raiz = document) => raiz.querySelector(sel);
const $$ = (sel, raiz = document) => [...raiz.querySelectorAll(sel)];
const dataBR = (s) => {
  if (!s) return '-';
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  return d.toLocaleString('pt-BR', { timeZone: 'America/Recife', dateStyle: 'short', timeStyle: 'short' });
};

function toast(msg, ms = 2800) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function mostrarAlerta(el, msg, tipo = 'erro') {
  el.className = `alerta alerta-${tipo}`;
  el.textContent = msg;
  el.classList.remove('oculto');
}

const STATUS_PEDIDO = {
  aguardando_pagamento: ['Aguardando Pix', 'badge-alerta'],
  pago: ['Pago', 'badge-ok'],
  expirado: ['Pix expirado', 'badge-neutro'],
  cancelado: ['Cancelado', 'badge-neutro'],
  pago_sem_estoque: ['Pago – aguardando ID', 'badge-esgotado'],
  estornado: ['Estornado', 'badge-esgotado'],
};
const badgeStatus = (s) => {
  const [t, c] = STATUS_PEDIDO[s] || [s, 'badge-neutro'];
  return `<span class="badge ${c}">${esc(t)}</span>`;
};

// Usuário logado (carregado uma vez por página)
let USUARIO = null;
async function carregarUsuario() {
  try { USUARIO = (await api('/api/auth/eu')).usuario; } catch { USUARIO = null; }
  return USUARIO;
}

// Monta cabeçalho e rodapé padrão em todas as páginas
async function montarLayout() {
  const topo = document.createElement('header');
  topo.className = 'topo';
  topo.innerHTML = `
    <div class="container">
      <a class="marca" href="/"><img src="/assets/icone.png" alt=""><span>TudoNo<b class="grad-texto">Free</b></span></a>
      <nav class="menu" id="menu"><a class="txt" href="/#cursos">Cursos</a></nav>
    </div>`;
  document.body.prepend(topo);

  const rod = document.createElement('footer');
  rod.className = 'rodape';
  rod.innerHTML = `
    <svg class="onda-topo" viewBox="0 0 1440 50" preserveAspectRatio="none"><path d="M0,0 L1440,0 L1440,10 C1000,60 500,-10 0,40 Z" fill="#faf8fd"/></svg>
    <div class="container">
      <div><b style="font-size:1.2rem">TudoNoFree</b><br><span>Tecnologia, conhecimento e soluções digitais.</span></div>
      <div><a href="/#cursos">Cursos</a> · <a href="/minha-conta.html">Minha conta</a> · <a href="/termos.html">Termos e privacidade</a></div>
      <div style="width:100%;opacity:.7;font-size:.85rem">© ${new Date().getFullYear()} TudoNoFree. Pagamentos processados pela AppMax via Pix.</div>
    </div>`;
  document.body.appendChild(rod);

  await carregarUsuario();
  const menu = $('#menu');
  if (USUARIO) {
    menu.insertAdjacentHTML('beforeend', `
      ${USUARIO.role === 'admin' ? '<a href="/admin.html">Admin</a>' : ''}
      <a href="/minha-conta.html">Minha conta</a>
      <a href="#" id="sair">Sair</a>`);
    $('#sair').onclick = async (e) => { e.preventDefault(); await api('/api/auth/logout', { method: 'POST' }); location.href = '/'; };
  } else {
    menu.insertAdjacentHTML('beforeend', `<a class="btn btn-primario btn-peq" href="/entrar.html?voltar=${encodeURIComponent(location.pathname + location.search)}">Entrar</a>`);
  }
}

// Exige login: redireciona para a tela de entrar e volta depois
function exigirLogin() {
  if (!USUARIO) {
    location.href = `/entrar.html?voltar=${encodeURIComponent(location.pathname + location.search)}`;
    return false;
  }
  return true;
}

// Máscaras simples de digitação
function mascaraCPF(el) {
  el.addEventListener('input', () => {
    const d = el.value.replace(/\D/g, '').slice(0, 11);
    el.value = d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
  });
}
function mascaraTelefone(el) {
  el.addEventListener('input', () => {
    let d = el.value.replace(/\D/g, '');
    if (d.startsWith('55') && d.length > 11) d = d.slice(2);
    d = d.slice(0, 11);
    el.value = d.length > 10 ? d.replace(/(\d{2})(\d{5})(\d{0,4})/, '($1) $2-$3') : d.replace(/(\d{2})(\d{0,4})(\d{0,4})/, '($1) $2-$3').replace(/-$/, '');
  });
}
const telVisivel = (t) => (t ? String(t).replace(/^55/, '') : '');
