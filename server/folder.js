import { fail } from './auth.js';

// Carpeta comercial que el vendedor presenta y Administración controla.
// doc: exige archivo · when: solo corresponde si la operación lo tiene.
export const ITEMS = [
  { key: 'mail_venta', name: 'Mail de venta (modelo, chasis, tipo de venta, cliente y vendedor)', check: 'mail_sent' },
  { key: 'boleto', name: 'Boleto completo, con fecha estimada de cancelación y firmado por el gerente', doc: true, data: ['cancel_date', 'boleto_signed'] },
  { key: 'anula_reemplaza', name: 'Mail de anula y reemplaza y boleto nuevo', doc: true, when: (s) => s.boleto_changed },
  { key: 'dni_titular', name: 'DNI del titular', doc: true },
  { key: 'dni_cotitular', name: 'DNI del cotitular o cónyuge', doc: true, when: (s) => s.co_owner },
  { key: 'reserva', name: 'Reserva: comprobante, con tipo de cambio si es en pesos', doc: true, data: ['reservation_amount', 'reservation_currency'] },
  { key: 'pagos_titular', name: 'Pagos enviados con nombre y apellido del titular', check: 'payments_named' },
  { key: 'cedula_usado', name: 'Copia de la cédula del usado', doc: true, when: (s) => s.has_trade_in },
  { key: 'peritaje', name: 'Peritaje del usado (VO)', doc: true, when: (s) => s.has_trade_in },
  { key: 'credito', name: 'Preaprobado del crédito', doc: true, when: (s) => s.has_credit },
];

export function folder(db, saleId) {
  const f = db.get(`SELECT f.*,u.name reviewer,(q.appraisal_id IS NOT NULL) has_trade_in,(COALESCE(q.installments,0)>0 OR f.sale_type='financiado') has_credit FROM sale_folders f JOIN sales s ON s.id=f.sale_id LEFT JOIN quotes q ON q.id=s.quote_id LEFT JOIN users u ON u.id=f.reviewed_by WHERE f.sale_id=?`, saleId);
  if (!f) return null;
  const docs = db.all('SELECT d.id,d.item,d.name,d.size,d.created_at,u.name user FROM folder_docs d LEFT JOIN users u ON u.id=d.user_id WHERE sale_id=? ORDER BY d.id', saleId);
  f.items = ITEMS.map((i) => {
    const applies = !i.when || !!i.when(f), files = docs.filter((d) => d.item === i.key), missing = [];
    if (applies) {
      if (i.doc && !files.length) missing.push('falta el archivo');
      if (i.check && !f[i.check]) missing.push('sin confirmar');
      if (i.key === 'boleto') { if (!f.cancel_date) missing.push('falta la fecha de cancelación'); if (!f.boleto_signed) missing.push('falta la firma del gerente'); }
      if (i.key === 'reserva') { if (!(f.reservation_amount > 0)) missing.push('falta el importe'); if (f.reservation_currency === 'ARS' && !(f.reservation_fx > 0)) missing.push('falta el tipo de cambio'); }
    }
    return { key: i.key, name: i.name, doc: !!i.doc, check: i.check, applies, files, missing };
  });
  f.complete = f.items.every((i) => !i.missing.length);
  return f;
}

const BOOL = ['mail_sent', 'boleto_signed', 'boleto_changed', 'co_owner', 'payments_named'];
export function folderPatch(b) {
  const out = {};
  for (const k of BOOL) if (k in b) out[k] = b[k] === true ? 1 : 0;
  if ('sale_type' in b) out.sale_type = ['contado', 'financiado', 'plan', 'flota'].includes(b.sale_type) ? b.sale_type : fail(400, 'Tipo de venta inválido');
  if ('cancel_date' in b) out.cancel_date = !b.cancel_date ? null : /^\d{4}-\d\d-\d\d$/.test(b.cancel_date) && !Number.isNaN(Date.parse(b.cancel_date)) ? b.cancel_date : fail(400, 'Fecha inválida');
  if ('reservation_currency' in b) out.reservation_currency = ['USD', 'ARS'].includes(b.reservation_currency) ? b.reservation_currency : fail(400, 'Moneda inválida');
  for (const k of ['reservation_amount', 'reservation_fx']) if (k in b) { const n = b[k] === null || b[k] === '' ? null : Number(b[k]); if (n !== null && !(n > 0 && n < 1e12)) fail(400, 'Importe inválido'); out[k] = n; }
  return out;
}
