// ---------------------------------------------------------------------
// Gera o PDF entregue ao aluno:
//   - capa com o ID Único, nome do aluno e dados do pedido
//   - o PDF do curso (enviado pelo admin) com rodapé "Licenciado para ..."
//     em todas as páginas (desestimula repasse/pirataria)
// Biblioteca: pdf-lib (JavaScript puro, roda no Cloudflare Workers)
// ---------------------------------------------------------------------
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

// Cores do tema (gradiente laranja -> rosa -> roxo -> azul)
const COR = {
  laranja: rgb(1, 0.54, 0),
  rosa: rgb(0.94, 0.08, 0.35),
  roxo: rgb(0.55, 0.11, 0.88),
  azul: rgb(0.17, 0.17, 0.85),
  escuro: rgb(0.2, 0.07, 0.36),
  cinza: rgb(0.35, 0.35, 0.4),
};

// pdf-lib com fontes padrão só aceita WinAnsi; removemos o que não cabe
const limpar = (t) => String(t ?? '').replace(/[^\x20-\x7E -ÿ]/g, '');

export async function montarPdfAluno({ pdfCurso, logoJpg, curso, pedido, usuario }) {
  const doc = await PDFDocument.create();
  const fonte = await doc.embedFont(StandardFonts.Helvetica);
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.CourierBold);

  // ----- Capa -----
  const capa = doc.addPage([595.28, 841.89]); // A4
  const { width: L, height: A } = capa.getSize();
  const faixas = [COR.laranja, COR.rosa, COR.roxo, COR.azul];
  faixas.forEach((c, i) => capa.drawRectangle({ x: (L / 4) * i, y: A - 12, width: L / 4, height: 12, color: c }));

  if (logoJpg) {
    try {
      const img = await doc.embedJpg(logoJpg);
      const w = 300, h = (img.height / img.width) * w;
      capa.drawImage(img, { x: (L - w) / 2, y: A - 60 - h, width: w, height: h });
    } catch { /* logo é opcional */ }
  }

  const centro = (txt, y, f, tam, cor) => {
    const t = limpar(txt);
    capa.drawText(t, { x: (L - f.widthOfTextAtSize(t, tam)) / 2, y, size: tam, font: f, color: cor });
  };

  centro(curso.titulo, 470, negrito, 22, COR.escuro);
  centro('Seu ID Unico de acesso', 420, fonte, 13, COR.cinza);

  // Caixa com o código
  capa.drawRectangle({ x: 70, y: 345, width: L - 140, height: 60, borderColor: COR.roxo, borderWidth: 2, color: rgb(0.97, 0.95, 1) });
  const cod = limpar(pedido.codigo_entregue);
  let tam = 28;
  while (mono.widthOfTextAtSize(cod, tam) > L - 170 && tam > 10) tam--;
  capa.drawText(cod, { x: (L - mono.widthOfTextAtSize(cod, tam)) / 2, y: 365, size: tam, font: mono, color: COR.rosa });

  const linhas = [
    ['Aluno', usuario.nome],
    ['Contato', usuario.email || usuario.telefone],
    ['Pedido', `#${pedido.id}`],
    ['Pago em', pedido.pago_em ? new Date(pedido.pago_em.replace(' ', 'T') + 'Z').toLocaleString('pt-BR', { timeZone: 'America/Recife' }) : '-'],
  ];
  linhas.forEach(([k, v], i) => {
    capa.drawText(limpar(`${k}:`), { x: 120, y: 290 - i * 22, size: 11, font: negrito, color: COR.escuro });
    capa.drawText(limpar(v), { x: 200, y: 290 - i * 22, size: 11, font: fonte, color: COR.cinza });
  });

  centro('Guarde este documento. O ID e pessoal e intransferivel.', 120, fonte, 10, COR.cinza);
  centro('unitv.tudonofree.com', 100, negrito, 11, COR.roxo);
  faixas.forEach((c, i) => capa.drawRectangle({ x: (L / 4) * i, y: 0, width: L / 4, height: 8, color: c }));

  // ----- Conteúdo do curso com marca d'água no rodapé -----
  if (pdfCurso) {
    const origem = await PDFDocument.load(pdfCurso, { ignoreEncryption: true });
    const paginas = await doc.copyPages(origem, origem.getPageIndices());
    const marca = limpar(`Licenciado para ${usuario.nome} - ID ${pedido.codigo_entregue} - Pedido #${pedido.id}`);
    for (const p of paginas) {
      doc.addPage(p);
      const { width } = p.getSize();
      p.drawText(marca, { x: Math.max(10, (width - fonte.widthOfTextAtSize(marca, 7)) / 2), y: 8, size: 7, font: fonte, color: rgb(0.5, 0.5, 0.55), opacity: 0.8 });
    }
  }

  doc.setTitle(limpar(`${curso.titulo} - ID ${pedido.codigo_entregue}`));
  doc.setAuthor('TudoNoFree');
  return await doc.save();
}
