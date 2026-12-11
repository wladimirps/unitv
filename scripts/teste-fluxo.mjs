// =====================================================================
// Teste automatizado do fluxo completo e da proteção contra venda dupla.
// Pré-requisitos: servidor local rodando (npm run dev) com APPMAX_MODO=mock
// Execute em outro terminal:  node scripts/teste-fluxo.mjs
// =====================================================================
import { execSync } from 'node:child_process';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const BASE = process.env.BASE || 'http://127.0.0.1:8788';
let falhas = 0;
const ok = (cond, msg) => { console.log(`${cond ? '✅' : '❌'} ${msg}`); if (!cond) falhas++; };
const sufixo = Date.now().toString(36);
// Telefone único por execução (o banco não aceita telefone repetido entre contas)
let seqTel = Math.floor(Math.random() * 4e7);
const novoTel = () => `81 9${String(10000000 + (seqTel++ % 89999999)).slice(0, 8)}`;

// Cliente HTTP simples que guarda o cookie de sessão
function cliente() {
  let cookie = '';
  return async (caminho, { method = 'GET', body, form, headers = {} } = {}) => {
    const h = { ...headers, cookie };
    let corpo;
    if (form) corpo = form;
    else if (body) { h['content-type'] = 'application/json'; corpo = JSON.stringify(body); }
    const r = await fetch(BASE + caminho, { method, headers: h, body: corpo });
    const sc = r.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const tipo = r.headers.get('content-type') || '';
    return { status: r.status, dados: tipo.includes('json') ? await r.json() : new Uint8Array(await r.arrayBuffer()), tipo };
  };
}

// Gera CPFs válidos para os testes
function cpf(n) {
  const b = String(100000000 + n).slice(0, 9).split('').map(Number);
  for (let t = 9; t < 11; t++) {
    let s = 0; for (let i = 0; i < t; i++) s += b[i] * (t + 1 - i);
    b.push(((s * 10) % 11) % 10);
  }
  return b.join('');
}
const sql = (q) => execSync(`npx wrangler d1 execute tudonofree-db --local --command "${q}"`, { stdio: 'pipe', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });

async function novoUsuario(i, email) {
  const c = cliente();
  const r = await c('/api/auth/cadastro', { method: 'POST', body: { nome: `Cliente Teste ${i}`, email: email || `cli${i}-${sufixo}@teste.com`, senha: 'senha-forte-123' } });
  if (r.status !== 201) throw new Error(`cadastro falhou ${JSON.stringify(r.dados)}`);
  return c;
}

console.log('\n=== 1. Autenticação ===');
const admin = await novoUsuario(0, 'wladimir.silva@granplast.com.br').catch(async () => {
  const c = cliente();
  await c('/api/auth/login', { method: 'POST', body: { identificador: 'wladimir.silva@granplast.com.br', senha: 'senha-forte-123' } });
  return c;
});
const eu = await admin('/api/auth/eu');
ok(eu.dados.usuario?.role === 'admin', 'E-mail listado em ADMIN_EMAILS vira admin');

const tel = cliente();
const oito = String(Date.now()).slice(-8);
const rTel = await tel('/api/auth/cadastro', { method: 'POST', body: { nome: 'Cliente Telefone', telefone: `819${oito}`, senha: 'senha-forte-123' } });
ok(rTel.status === 201, 'Cadastro só com telefone funciona');
const tel2 = cliente();
const lTel = await tel2('/api/auth/login', { method: 'POST', body: { identificador: `(81) 9${oito.slice(0, 4)}-${oito.slice(4)}`, senha: 'senha-forte-123' } });
ok(lTel.status === 200, 'Login com telefone (com máscara) funciona');
const lErr = await tel2('/api/auth/login', { method: 'POST', body: { identificador: 'naoexiste@x.com', senha: 'errada123' } });
ok(lErr.status === 401, 'Senha errada é recusada');

const cli = await novoUsuario(999);
ok((await cli('/api/admin/resumo')).status === 403, 'Cliente comum não acessa o admin');
const csrf = await admin('/api/admin/cursos', { method: 'POST', body: { titulo: 'X', preco: '1' }, headers: { origin: 'https://site-malicioso.com' } });
ok(csrf.status === 403, 'Requisição vinda de outro site é bloqueada (CSRF)');

console.log('\n=== 2. Admin: curso, PDF e importação de códigos ===');
const novo = await admin('/api/admin/cursos', { method: 'POST', body: { titulo: `Curso Concorrência ${sufixo}`, preco: '19,90', descricao: 'teste' } });
ok(novo.status === 201, 'Admin cria curso');
const cursoId = novo.dados.id;
const imp = await admin(`/api/admin/cursos/${cursoId}/codigos`, { method: 'POST', body: { texto: `ULTIMO-${sufixo}\nULTIMO-${sufixo}\n8,27195E+15\nx` } });
ok(imp.dados.inseridos === 1 && imp.dados.invalidos.length === 2, `Importação: 1 inserido, duplicado ignorado, notação científica recusada (${JSON.stringify(imp.dados)})`);
const imp2 = await admin(`/api/admin/cursos/${cursoId}/codigos`, { method: 'POST', body: { codigos: [`ULTIMO-${sufixo}`] } });
ok(imp2.dados.inseridos === 0 && imp2.dados.duplicados === 1, 'Reimportar o mesmo código não duplica');
const ed = await admin(`/api/admin/cursos/${cursoId}`, { method: 'PUT', body: { preco: '9,90' } });
const lst = await admin('/api/admin/cursos');
ok(ed.status === 200 && lst.dados.cursos.find((c) => c.id === cursoId).preco_centavos === 990, 'Admin altera preço (R$ 9,90 = 990 centavos)');

const pdf = await PDFDocument.create(); const f = await pdf.embedFont(StandardFonts.Helvetica);
for (let i = 1; i <= 3; i++) pdf.addPage().drawText(`Conteudo do curso - pagina ${i}`, { x: 50, y: 700, size: 20, font: f });
const fd = new FormData(); fd.append('arquivo', new Blob([await pdf.save()], { type: 'application/pdf' }), 'apostila.pdf');
ok((await admin(`/api/admin/cursos/${cursoId}/pdf`, { method: 'POST', form: fd })).status === 200, 'Upload do PDF do curso');
const fdRuim = new FormData(); fdRuim.append('arquivo', new Blob(['nao sou pdf']), 'falso.pdf');
ok((await admin(`/api/admin/cursos/${cursoId}/pdf`, { method: 'POST', form: fdRuim })).status === 400, 'Arquivo que não é PDF é recusado');

console.log('\n=== 3. CONCORRÊNCIA: 20 compradores, 1 único código ===');
const compradores = await Promise.all(Array.from({ length: 20 }, (_, i) => novoUsuario(i + 1)));
const res = await Promise.all(compradores.map((c, i) => c('/api/checkout', { method: 'POST', body: { course_id: cursoId, cpf: cpf(i + 1), telefone: novoTel() } })));
const vencedores = res.filter((r) => r.status === 201);
const esgotados = res.filter((r) => r.status === 409 && r.dados.esgotado);
ok(vencedores.length === 1, `Exatamente 1 Pix gerado (gerados: ${vencedores.length})`);
ok(esgotados.length === 19, `Os outros 19 recebem "esgotado" (recebidos: ${esgotados.length})`);

const idxV = res.findIndex((r) => r.status === 201);
const ganhador = compradores[idxV];
const pedidoId = vencedores[0].dados.pedido.id;
ok(vencedores[0].dados.pedido.codigo === null, 'Código NÃO é revelado antes do pagamento');

const pub = await cli(`/api/pedidos/${pedidoId}`);
ok(pub.status === 404, 'Outro usuário não consegue ver o pedido alheio');

console.log('\n=== 4. Pagamento (simulado) e entrega ===');
await Promise.all([1, 2, 3].map(() => ganhador(`/api/dev/simular-pagamento/${pedidoId}`, { method: 'POST' })));
const pago = await ganhador(`/api/pedidos/${pedidoId}`);
ok(pago.dados.pedido.status === 'pago' && pago.dados.pedido.codigo === `ULTIMO-${sufixo}`, 'Pedido pago entrega o ID correto (webhook repetido 3x = idempotente)');
const pdfAluno = await ganhador(`/api/pedidos/${pedidoId}/pdf`);
ok(pdfAluno.tipo.includes('pdf') && pdfAluno.dados.length > 1000, `PDF personalizado gerado (${pdfAluno.dados.length} bytes)`);
const doc = await PDFDocument.load(pdfAluno.dados);
ok(doc.getPageCount() === 4, 'PDF = capa com ID + 3 páginas do curso');
ok(doc.getForm().getTextField('id_unico').getText() === `ULTIMO-${sufixo}`, 'Capa do PDF contém campo clicável/copiável "id_unico" preenchido com o ID do estoque');
const codDb = execSync(`npx wrangler d1 execute tudonofree-db --local --json --command "SELECT status, order_id FROM course_codes WHERE codigo='ULTIMO-${sufixo}'"`, { env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } }).toString();
ok(codDb.includes('"vendido"'), 'Código marcado como vendido no banco');

console.log('\n=== 5. Duplo clique: mesmo usuário, 5 checkouts simultâneos ===');
const c2 = await admin('/api/admin/cursos', { method: 'POST', body: { titulo: `Curso Estoque ${sufixo}`, preco: '5' } });
const curso2 = c2.dados.id;
await admin(`/api/admin/cursos/${curso2}/codigos`, { method: 'POST', body: { texto: ['A', 'B', 'C'].map((x) => `COD-${x}-${sufixo}`).join('\n') } });
const solo = await novoUsuario(500);
const cliques = await Promise.all(Array.from({ length: 5 }, () => solo('/api/checkout', { method: 'POST', body: { course_id: curso2, cpf: cpf(500), telefone: novoTel() } })));
const ids = new Set(cliques.filter((r) => r.dados.pedido).map((r) => r.dados.pedido.id));
const res2 = await admin('/api/admin/resumo');
const est2 = res2.dados.cursos.find((c) => c.id === curso2);
ok(ids.size === 1 && est2.reservados === 1, `Usuário segura no máximo 1 código por curso (pedidos: ${ids.size}, reservados: ${est2.reservados})`);

console.log('\n=== 6. Expiração do Pix devolve o código ao estoque ===');
const pedSolo = [...ids][0];
// 6a) Pix expirado entre 30 e 45 min (pix_expira_em no passado, reservado_ate ainda futuro):
//     novo checkout NÃO reaproveita o Pix vencido — expira o antigo, libera o código e gera um novo.
sql(`UPDATE orders SET pix_expira_em = '${new Date(Date.now() - 60_000).toISOString()}' WHERE id = ${pedSolo}`);
const novoPix = await solo('/api/checkout', { method: 'POST', body: { course_id: curso2, cpf: cpf(500), telefone: novoTel() } });
const pedNovo = novoPix.dados.pedido?.id;
const estAposRenovar = (await admin('/api/admin/resumo')).dados.cursos.find((c) => c.id === curso2);
ok(novoPix.status === 201 && !novoPix.dados.reaproveitado && pedNovo !== pedSolo, 'Checkout após Pix vencido (30–45 min) gera novo Pix em vez de reaproveitar o expirado');
ok(estAposRenovar.disponiveis === 2 && estAposRenovar.reservados === 1, 'Renovar Pix vencido libera a reserva antiga e mantém só 1 código reservado');
const pedAntigoSt = await solo(`/api/pedidos/${pedSolo}`);
ok(pedAntigoSt.dados.pedido.status === 'expirado', 'Pedido anterior vencido passa para "expirado"');

// 6b) Consulta ao pedido (polling) dispara expiração quando pix_expira_em + folga vence
sql(`UPDATE orders SET pix_expira_em = '${new Date(Date.now() - 20 * 60_000).toISOString()}' WHERE id = ${pedNovo}`);
const st = await solo(`/api/pedidos/${pedNovo}`);
ok(st.dados.pedido.status === 'expirado', 'Polling em /api/pedidos/:id expira pedido com prazo + folga vencidos');
const depois = (await admin('/api/admin/resumo')).dados.cursos.find((c) => c.id === curso2);
ok(depois.disponiveis === 3 && depois.reservados === 0, 'Reserva vencida volta para "disponível"');

await solo(`/api/dev/simular-pagamento/${pedNovo}`, { method: 'POST' });
const tardio = await solo(`/api/pedidos/${pedNovo}`);
ok(tardio.dados.pedido.status === 'pago' && !!tardio.dados.pedido.codigo, 'Pagamento tardio ainda recebe um código livre');

console.log('\n=== 7. Cancelamento libera o código ===');
const outro = await novoUsuario(600);
const pc = await outro('/api/checkout', { method: 'POST', body: { course_id: curso2, cpf: cpf(600), telefone: novoTel() } });
await outro(`/api/pedidos/${pc.dados.pedido.id}/cancelar`, { method: 'POST' });
const aposCancel = (await admin('/api/admin/resumo')).dados.cursos.find((c) => c.id === curso2);
ok(aposCancel.disponiveis === 2 && aposCancel.reservados === 0, 'Cancelar Pix devolve o código');

console.log('\n=== 8. Últimos 2 códigos, 10 compradores simultâneos ===');
const dez = await Promise.all(Array.from({ length: 10 }, (_, i) => novoUsuario(700 + i)));
const r10 = await Promise.all(dez.map((c, i) => c('/api/checkout', { method: 'POST', body: { course_id: curso2, cpf: cpf(700 + i), telefone: novoTel() } })));
ok(r10.filter((r) => r.status === 201).length === 2, `Só 2 Pix gerados para 2 códigos (gerados: ${r10.filter((r) => r.status === 201).length})`);
const fin = (await admin('/api/admin/resumo')).dados.cursos.find((c) => c.id === curso2);
ok(fin.disponiveis === 0, 'Estoque zerado após as reservas');
const vitrine = await cli('/api/cursos');
ok(vitrine.dados.cursos.find((c) => c.id === curso2).estoque === 0, 'Loja mostra o curso como esgotado');

const csv = await admin('/api/admin/vendas.csv');
ok(new TextDecoder().decode(csv.dados).includes(`ULTIMO-${sufixo}`), 'Exportação CSV de vendas');

console.log('\n=== 9. Esqueci minha senha ===');
const emailRec = `recupera-${sufixo}@teste.com`;
const rec = cliente();
await rec('/api/auth/cadastro', { method: 'POST', body: { nome: 'Cliente Recupera', email: emailRec, senha: 'senha-antiga-123' } });
const r1 = await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: emailRec } });
const r2 = await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: `naoexiste-${sufixo}@teste.com` } });
ok(r1.status === 200 && r2.status === 200 && r1.dados.mensagem === r2.dados.mensagem, 'Resposta igual para e-mail existente e inexistente (não revela cadastro)');
ok(!!r1.dados.link_dev && !r2.dados.link_dev, 'Link gerado só para e-mail cadastrado');
const tok = new URL(r1.dados.link_dev).hash.replace('#t=', '');
const fraca = await cliente()('/api/auth/redefinir-senha', { method: 'POST', body: { token: tok, senha: '123' } });
ok(fraca.status === 400, 'Senha curta é recusada sem gastar o link');
const nova = cliente();
const rd = await nova('/api/auth/redefinir-senha', { method: 'POST', body: { token: tok, senha: 'senha-nova-456' } });
ok(rd.status === 200 && (await nova('/api/auth/eu')).dados.usuario?.email === emailRec, 'Senha redefinida e usuário já conectado');
ok((await rec('/api/auth/eu')).dados.usuario === null, 'Sessões antigas são encerradas após a troca');
ok((await cliente()('/api/auth/login', { method: 'POST', body: { identificador: emailRec, senha: 'senha-antiga-123' } })).status === 401, 'Senha antiga não funciona mais');
ok((await cliente()('/api/auth/login', { method: 'POST', body: { identificador: emailRec, senha: 'senha-nova-456' } })).status === 200, 'Senha nova funciona');
ok((await cliente()('/api/auth/redefinir-senha', { method: 'POST', body: { token: tok, senha: 'outra-senha-789' } })).status === 400, 'Link não pode ser usado duas vezes');
const r3 = await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: emailRec } });
const tokA = new URL(r3.dados.link_dev).hash.replace('#t=', '');
const r4 = await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: emailRec } });
ok(!r4.dados.link_dev || (await cliente()('/api/auth/redefinir-senha', { method: 'POST', body: { token: tokA, senha: 'senha-qualquer-1' } })).status === 400, 'Pedido novo invalida o link anterior');
await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: emailRec } });
const r6 = await cliente()('/api/auth/esqueci-senha', { method: 'POST', body: { email: emailRec } });
ok((r6.status === 200 && !r6.dados.link_dev) || r6.status === 429, 'Limite de pedidos por hora (por e-mail e por IP)');

console.log(`\n${falhas ? `❌ ${falhas} falha(s)` : '✅ Todos os testes passaram'}`);
process.exit(falhas ? 1 : 0);
