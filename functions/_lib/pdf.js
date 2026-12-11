// ---------------------------------------------------------------------
// Gera o PDF entregue ao aluno:
//   - capa (tela inicial) com o ID Único em campo clicável/selecionável
//     para copiar facilmente (16 dígitos do estoque) + dados do pedido
//   - suporte opcional a PDF de tela inicial (capaPdf) como modelo
//   - o PDF do curso (enviado pelo admin) com rodapé "Licenciado para ..."
//     em todas as páginas (desestimula repasse/pirataria)
// Biblioteca: pdf-lib (JavaScript puro, roda no Cloudflare Workers)
// ---------------------------------------------------------------------
import { PDFDocument, StandardFonts, TextAlignment, rgb } from 'pdf-lib';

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
const limpar = (t) => String(t ?? '').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '');

// Adiciona um campo de texto interativo (sem readOnly, para funcionar no Chrome/Edge/Adobe/mobile):
// ao clicar no campo, o foco fica isolado apenas no ID (duplo clique ou Ctrl+A seleciona os 16 dígitos).
function adicionarCampoIdCopiavel(doc, pagina, { codigo, fonte, x, y, width, height, fontSize, textColor, backgroundColor, borderColor, borderWidth = 0 }) {
  const form = doc.getForm();
  const campo = form.createTextField('id_unico');
  let tam = fontSize;
  while (fonte.widthOfTextAtSize(codigo, tam) > width - 20 && tam > 10) tam--;
  campo.setText(codigo);
  campo.setAlignment(TextAlignment.Center);
  campo.addToPage(pagina, {
    x,
    y,
    width,
    height,
    font: fonte,
    textColor,
    backgroundColor,
    borderColor,
    borderWidth,
  });
  campo.setFontSize(tam);
  campo.updateAppearances(fonte);
}

export async function montarPdfAluno({ pdfCurso, capaPdf, capaConfig, logoJpg, curso, pedido, usuario }) {
  const doc = await PDFDocument.create();
  const fonte = await doc.embedFont(StandardFonts.Helvetica);
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.CourierBold);
  const cod = limpar(pedido.codigo_entregue);

  // ----- Capa / Tela inicial -----
  if (capaPdf) {
    const modelo = await PDFDocument.load(capaPdf, { ignoreEncryption: true });
    const [capa] = await doc.copyPages(modelo, [0]);
    doc.addPage(capa);
    const { width: L, height: A } = capa.getSize();
    const boxW = capaConfig?.width ?? Math.min(L - 120, 420);
    const boxH = capaConfig?.height ?? 52;
    const boxX = capaConfig?.x ?? (L - boxW) / 2;
    const boxY = capaConfig?.y ?? (A / 2 - boxH / 2);

    adicionarCampoIdCopiavel(doc, capa, {
      codigo: cod,
      fonte: mono,
      x: boxX,
      y: boxY,
      width: boxW,
      height: boxH,
      fontSize: capaConfig?.fontSize ?? 26,
      textColor: capaConfig?.textColor ?? COR.rosa,
      backgroundColor: capaConfig?.backgroundColor ?? rgb(0.97, 0.95, 1),
      borderColor: capaConfig?.borderColor ?? COR.roxo,
      borderWidth: capaConfig?.borderWidth ?? 2,
    });
  } else {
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
    centro('Seu ID Único de acesso', 422, fonte, 13, COR.cinza);

    // Caixa com campo interativo clicável/selecionável contendo o ID do estoque (ex.: 16 dígitos)
    adicionarCampoIdCopiavel(doc, capa, {
      codigo: cod,
      fonte: mono,
      x: 70,
      y: 348,
      width: L - 140,
      height: 58,
      fontSize: 28,
      textColor: COR.rosa,
      backgroundColor: rgb(0.97, 0.95, 1),
      borderColor: COR.roxo,
      borderWidth: 2,
    });
    centro('Clique no código acima (duplo clique ou Ctrl+A) para selecionar e copiar', 328, fonte, 9.5, COR.cinza);

    const linhas = [
      ['Aluno', usuario.nome],
      ['Contato', usuario.email || usuario.telefone],
      ['Pedido', `#${pedido.id}`],
      ['Pago em', pedido.pago_em ? new Date(pedido.pago_em.replace(' ', 'T') + 'Z').toLocaleString('pt-BR', { timeZone: 'America/Recife' }) : '-'],
    ];
    linhas.forEach(([k, v], i) => {
      capa.drawText(limpar(`${k}:`), { x: 120, y: 280 - i * 22, size: 11, font: negrito, color: COR.escuro });
      capa.drawText(limpar(v), { x: 200, y: 280 - i * 22, size: 11, font: fonte, color: COR.cinza });
    });

    centro('Guarde este documento. O ID é pessoal e intransferível.', 120, fonte, 10, COR.cinza);
    centro('unitv.tudonofree.com', 100, negrito, 11, COR.roxo);
    faixas.forEach((c, i) => capa.drawRectangle({ x: (L / 4) * i, y: 0, width: L / 4, height: 8, color: c }));
  }

  // ----- Conteúdo do curso com marca d'água no rodapé -----
  if (pdfCurso) {
    const origem = await PDFDocument.load(pdfCurso, { ignoreEncryption: true });
    const paginas = await doc.copyPages(origem, origem.getPageIndices());
    const marca = limpar(`Licenciado para ${usuario.nome} - ID ${cod} - Pedido #${pedido.id}`);
    for (const p of paginas) {
      doc.addPage(p);
      const { width } = p.getSize();
      p.drawText(marca, { x: Math.max(10, (width - fonte.widthOfTextAtSize(marca, 7)) / 2), y: 12, size: 7, font: fonte, color: rgb(0.62, 0.68, 0.78), opacity: 0.85 });
    }
  }

  doc.setTitle(limpar(`${curso.titulo} - ID ${cod}`));
  doc.setAuthor('TudoNoFree');
  return await doc.save();
}
