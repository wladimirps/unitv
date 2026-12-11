// ---------------------------------------------------------------------
// Envio do e-mail com o ID Único + PDF anexado, via Resend (resend.com)
//   RESEND_API_KEY [secret] e EMAIL_FROM (ex.: "TudoNoFree <cursos@tudonofree.com>")
// Sem RESEND_API_KEY o envio é ignorado (o aluno continua vendo tudo em "Minha conta").
// ---------------------------------------------------------------------
import { bufParaBase64, formatarBRL } from './util.js';

const LIMITE_ANEXO = 7 * 1024 * 1024; // acima disso, manda só o link de download

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Envia o link de redefinição de senha (válido por 30 minutos, uso único)
export async function enviarEmailRecuperacao(env, { usuario, link }) {
  if (!env.RESEND_API_KEY) return { enviado: false, motivo: 'RESEND_API_KEY não configurada' };
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#2a1446">
    <div style="height:8px;background:linear-gradient(90deg,#ff8a00,#f0145a,#8b1be0,#2b2bd9);border-radius:8px"></div>
    <h2 style="color:#3b1466">Redefinição de senha</h2>
    <p>Olá, ${esc(usuario.nome)}. Recebemos um pedido para redefinir a senha da sua conta.</p>
    <p><a href="${link}" style="display:inline-block;background:#8b1be0;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">Criar nova senha</a></p>
    <p style="font-size:13px;color:#555">O link vale por <b>30 minutos</b> e só pode ser usado uma vez.</p>
    <p style="font-size:13px;color:#555">Se não foi você, ignore este e-mail: sua senha atual continua valendo.</p>
  </div>`;
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM || 'TudoNoFree <cursos@tudonofree.com>',
      to: [usuario.email],
      subject: 'Redefinição de senha – TudoNoFree',
      html,
    }),
  });
  if (!r.ok) {
    console.error('Resend (recuperação) falhou', r.status, (await r.text()).slice(0, 500));
    return { enviado: false, motivo: `Resend HTTP ${r.status}` };
  }
  return { enviado: true };
}

export async function enviarEmailCompra(env, { usuario, curso, pedido, pdfBytes, siteUrl }) {
  if (!env.RESEND_API_KEY) return { enviado: false, motivo: 'RESEND_API_KEY não configurada' };
  if (!usuario.email) return { enviado: false, motivo: 'usuário sem e-mail (cadastro por telefone)' };

  const link = `${siteUrl}/minha-conta.html`;
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#2a1446">
    <div style="height:8px;background:linear-gradient(90deg,#ff8a00,#f0145a,#8b1be0,#2b2bd9);border-radius:8px"></div>
    <h2 style="color:#3b1466">Pagamento confirmado! 🎉</h2>
    <p>Olá, ${esc(usuario.nome)}. Seu acesso ao curso <b>${esc(curso.titulo)}</b> foi liberado.</p>
    <p style="margin:24px 0 8px">Seu <b>ID Único</b>:</p>
    <div style="font-size:26px;font-family:monospace;font-weight:bold;letter-spacing:2px;padding:16px;border:2px solid #8b1be0;border-radius:12px;text-align:center;color:#f0145a">${esc(pedido.codigo_entregue)}</div>
    <p style="margin-top:20px">Pedido #${pedido.id} • ${formatarBRL(pedido.valor_centavos)} • Pix</p>
    <p>${pdfBytes && pdfBytes.byteLength <= LIMITE_ANEXO ? 'O PDF do curso está anexado a este e-mail.' : 'Baixe o PDF do curso na sua área do aluno.'}</p>
    <p><a href="${link}" style="display:inline-block;background:#8b1be0;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none">Acessar minha conta</a></p>
    <p style="font-size:12px;color:#777">O ID é pessoal e intransferível. Este e-mail foi enviado automaticamente.</p>
  </div>`;

  const corpo = {
    from: env.EMAIL_FROM || 'TudoNoFree <cursos@tudonofree.com>',
    to: [usuario.email],
    subject: `Seu ID Único – ${curso.titulo}`,
    html,
  };
  if (pdfBytes && pdfBytes.byteLength <= LIMITE_ANEXO) {
    corpo.attachments = [{ filename: `curso-${curso.slug}-${pedido.codigo_entregue}.pdf`, content: bufParaBase64(pdfBytes) }];
  }

  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(corpo),
  });
  if (!r.ok) {
    console.error('Resend falhou', r.status, (await r.text()).slice(0, 500));
    return { enviado: false, motivo: `Resend HTTP ${r.status}` };
  }
  return { enviado: true };
}
