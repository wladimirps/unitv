// ---------------------------------------------------------------------
// ESTOQUE DE CÓDIGOS ÚNICOS — regras anti-conflito
//
// Princípios:
// 1) O código é RESERVADO no momento em que o Pix é gerado (não no pagamento).
//    Assim, nunca existem mais Pix "pagáveis" do que códigos em estoque.
// 2) A reserva é feita em UM único comando SQL (UPDATE ... WHERE id = (SELECT ...)
//    AND status='disponivel'). O D1 executa escritas em série, então duas
//    compras simultâneas NUNCA pegam o mesmo código.
// 3) Índice único em course_codes(order_id): um pedido nunca segura 2 códigos.
//    Índice único parcial em orders: 1 Pix pendente por usuário/curso.
// 4) Pix expirado devolve o código ao estoque automaticamente.
// 5) Pagamento só é aceito depois de conferido na API da AppMax.
// ---------------------------------------------------------------------
import { sqlDate } from './util.js';

export const MINUTOS_PIX = 30;      // validade do QR Code Pix
export const MINUTOS_FOLGA = 15;    // margem para compensação tardia antes de liberar o código

// Devolve ao estoque os códigos de Pix vencidos e marca os pedidos como expirados.
// É chamada de forma "preguiçosa" (antes de listar estoque, gerar Pix, consultar pedido, abrir o admin).
export async function liberarReservasVencidas(db) {
  await db.batch([
    db.prepare(
      `UPDATE orders SET status = 'expirado', atualizado_em = datetime('now')
        WHERE status = 'aguardando_pagamento'
          AND (
            id IN (SELECT order_id FROM course_codes
                    WHERE status = 'reservado' AND reservado_ate < datetime('now'))
            OR (pix_expira_em IS NOT NULL AND datetime(pix_expira_em, '+${MINUTOS_FOLGA} minutes') < datetime('now'))
            OR (pix_expira_em IS NULL AND criado_em < datetime('now', '-5 minutes'))
          )`
    ),
    db.prepare(
      `UPDATE course_codes SET status = 'disponivel', order_id = NULL, reservado_ate = NULL
        WHERE status = 'reservado'
          AND (
            reservado_ate < datetime('now')
            OR order_id IN (SELECT id FROM orders WHERE status IN ('expirado', 'cancelado'))
          )`
    ),
  ]);
}

// Mantém a validade da reserva do código alinhada ao vencimento real retornado pela AppMax (+ folga).
export async function atualizarPrazoReserva(db, orderId, pixExpiraEm) {
  const ate = sqlDate(new Date(pixExpiraEm.getTime() + MINUTOS_FOLGA * 60_000));
  await db.prepare(
    `UPDATE course_codes SET reservado_ate = ?1 WHERE order_id = ?2 AND status = 'reservado'`
  ).bind(ate, orderId).run();
}

export async function contarDisponiveis(db, courseId) {
  const r = await db.prepare(
    `SELECT COUNT(*) AS n FROM course_codes WHERE course_id = ? AND status = 'disponivel'`
  ).bind(courseId).first();
  return r.n;
}

// Reserva atômica de 1 código para o pedido. Retorna true/false.
export async function reservarCodigo(db, courseId, orderId) {
  const ate = sqlDate(new Date(Date.now() + (MINUTOS_PIX + MINUTOS_FOLGA) * 60_000));
  const r = await db.prepare(
    `UPDATE course_codes
        SET status = 'reservado', order_id = ?1, reservado_ate = ?2
      WHERE id = (SELECT id FROM course_codes
                   WHERE course_id = ?3 AND status = 'disponivel'
                   ORDER BY id LIMIT 1)
        AND status = 'disponivel'
      RETURNING id`
  ).bind(orderId, ate, courseId).first();
  return !!r;
}

export async function liberarCodigoDoPedido(db, orderId) {
  await db.prepare(
    `UPDATE course_codes SET status = 'disponivel', order_id = NULL, reservado_ate = NULL
      WHERE order_id = ? AND status = 'reservado'`
  ).bind(orderId).run();
}

/**
 * Efetiva a venda de um pedido JÁ CONFIRMADO como pago.
 * Idempotente: pode ser chamada várias vezes (webhook repetido + consulta do cliente).
 * Retorna { status, codigo, novo } — novo=true apenas na primeira efetivação.
 */
export async function efetivarVenda(db, orderId) {
  const pedido = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!pedido) return { status: 'inexistente' };
  if (pedido.status === 'pago') return { status: 'pago', codigo: pedido.codigo_entregue, novo: false };
  if (pedido.status === 'pago_sem_estoque') return { status: 'pago_sem_estoque', novo: false };
  if (!['aguardando_pagamento', 'expirado', 'cancelado'].includes(pedido.status)) return { status: pedido.status, novo: false };

  // Caminho normal: o código reservado para este pedido vira "vendido"
  let linha = await db.prepare(
    `UPDATE course_codes SET status = 'vendido', vendido_em = datetime('now'), reservado_ate = NULL
      WHERE order_id = ? AND status IN ('reservado','vendido')
      RETURNING codigo`
  ).bind(orderId).first();

  // Caso raro: Pix pago depois de a reserva ter sido liberada -> tenta pegar outro código livre
  if (!linha) {
    linha = await db.prepare(
      `UPDATE course_codes SET status = 'vendido', order_id = ?1, vendido_em = datetime('now'), reservado_ate = NULL
        WHERE id = (SELECT id FROM course_codes WHERE course_id = ?2 AND status = 'disponivel' ORDER BY id LIMIT 1)
          AND status = 'disponivel'
        RETURNING codigo`
    ).bind(orderId, pedido.course_id).first();
  }

  if (!linha) {
    // Pagou, mas não há código: fica sinalizado no admin para estorno/reposição manual
    await db.prepare(
      `UPDATE orders SET status = 'pago_sem_estoque', pago_em = datetime('now'), atualizado_em = datetime('now')
        WHERE id = ? AND status IN ('aguardando_pagamento','expirado','cancelado')`
    ).bind(orderId).run();
    return { status: 'pago_sem_estoque', novo: true };
  }

  // A condição "status IN (...)" garante que só UMA chamada concorrente efetive o pedido
  const upd = await db.prepare(
    `UPDATE orders SET status = 'pago', codigo_entregue = ?1, pago_em = datetime('now'), atualizado_em = datetime('now')
      WHERE id = ?2 AND status IN ('aguardando_pagamento','expirado','cancelado')
      RETURNING id`
  ).bind(linha.codigo, orderId).first();

  return { status: 'pago', codigo: linha.codigo, novo: !!upd };
}
