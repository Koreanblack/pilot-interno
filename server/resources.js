import { now, today } from './db.js';
import { fail, hashPassword, token } from './auth.js';
import { normPhone, BUSINESS } from './leads.js';

export const ROLES = ['admin', 'gerente', 'supervisor', 'vendedor', 'administracion', 'postventa'];
export const LEAD_STATUS = ['nuevo', 'contactado', 'calificado', 'test_drive', 'negociacion', 'ganado', 'perdido'];
const CUR = ['USD', 'ARS'];
const MGR = ['admin', 'gerente'], LEADERS = [...MGR, 'supervisor'], SALES = [...LEADERS, 'vendedor'];
const SHOP = [...MGR, 'postventa'], BACK = [...MGR, 'administracion'];

// Fragmento SQL que limita filas según el rol. Los ids salen de la sesión, nunca del cliente.
const scoped = (branch, user) => (u) =>
  u.role === 'supervisor' ? `${branch}=${Number(u.branch_id) || 0}` : u.role === 'vendedor' ? `${user}=${Number(u.id)}` : '1=1';
const ownerBranch = '(SELECT branch_id FROM users WHERE id=t.user_id)';
const byOwner = scoped(ownerBranch, 't.user_id');
const s = (x = {}) => ({ type: 'str', ...x }), n = (x = {}) => ({ type: 'num', min: 0, ...x }), i = (x = {}) => ({ type: 'int', min: 0, ...x });
const b = () => ({ type: 'bool' }), e = (values, x = {}) => ({ type: 'enum', values, ...x }), r = (ref, x = {}) => ({ type: 'ref', ref, ...x });
const d = (x = {}) => ({ type: 'date', ...x }), dt = (x = {}) => ({ type: 'datetime', ...x });
const req = { required: true };

export const R = {
  branches: { read: ROLES, write: ['admin'], fields: { name: s(req), address: s(), phone: s(), has_workshop: b(), active: b() }, order: 't.name' },
  sources: { read: ROLES, write: MGR, fields: { name: s(req), active: b() }, order: 't.name' },
  loss_reasons: { read: ROLES, write: MGR, fields: { name: s(req), active: b() }, order: 't.name' },
  models: { read: ROLES, write: MGR, fields: { name: s(req), version: s(), powertrain: s(), list_price: n(), currency: e(CUR), active: b() }, order: 't.name' },
  templates: { read: ROLES, write: LEADERS, remove: true, fields: { name: s(req), subject: s(), body: s({ ...req, max: 2000 }) }, order: 't.name' },
  automation_rules: {
    read: MGR, write: MGR, remove: true, order: 't.id',
    fields: { name: s(req), event: e(['lead_creado', 'buen_lead', 'mal_lead', 'venta', 'entrega'], req), source_id: r('sources'), business_type: s(), action: e(['email', 'whatsapp', 'tarea'], req), template_id: r('templates'), task_title: s(), delay_minutes: i({ max: 525600 }), active: b() },
    select: 's.name source,p.name template', join: 'LEFT JOIN sources s ON s.id=t.source_id LEFT JOIN templates p ON p.id=t.template_id',
    before(db, u, row, old) {
      const m = { ...old, ...row };
      if (m.business_type && !BUSINESS.includes(m.business_type)) fail(400, 'Tipo de negocio inválido');
      if (m.action === 'tarea' ? !m.task_title : !m.template_id) fail(400, m.action === 'tarea' ? 'Indicá el título de la tarea' : 'Elegí la plantilla');
    },
  },
  assignment_rules: {
    read: MGR, write: MGR, remove: true, order: 't.position,t.id',
    fields: { position: i(), source_id: r('sources'), model_id: r('models'), target_branch_id: r('branches'), target_user_id: r('users'), active: b() },
    select: 's.name source, m.name model, b.name target_branch, u.name target_user',
    join: 'LEFT JOIN sources s ON s.id=t.source_id LEFT JOIN models m ON m.id=t.model_id LEFT JOIN branches b ON b.id=t.target_branch_id LEFT JOIN users u ON u.id=t.target_user_id',
  },
  users: {
    read: ['admin'], write: ['admin'], order: 't.name', hide: ['password_hash', 'last_assigned'],
    fields: { name: s(req), email: s({ ...req, lower: true }), role: e(ROLES, req), branch_id: r('branches'), phone: s(), active: b(), in_rotation: b(), password: s({ virtual: true, max: 200 }) },
    select: 'b.name branch', join: 'LEFT JOIN branches b ON b.id=t.branch_id',
    before(db, u, row, old, input) {
      if (!old && !input.password) fail(400, 'Falta la contraseña');
      if (input.password) row.password_hash = hashPassword(input.password);
      if (!old) row.created_at = now();
      if (old?.id === u.id && (row.active === 0 || (row.role && row.role !== 'admin'))) fail(400, 'No podés quitarte tu propio acceso de administrador');
      const m = { ...old, ...row };
      if (['supervisor', 'vendedor'].includes(m.role) && !m.branch_id) fail(400, 'Ese rol necesita una sucursal');
    },
    after(db, u, id, old, row) { if (old && (row.password_hash || row.active === 0) && id !== u.id) db.run('DELETE FROM sessions WHERE user_id=?', id); },
  },
  goals: {
    read: SALES, write: LEADERS, remove: true, fields: { user_id: r('users', req), month: s({ ...req, pattern: /^\d{4}-\d\d$/ }), target: i(req) },
    scope: byOwner, select: 'u.name user', join: 'JOIN users u ON u.id=t.user_id', order: 't.month DESC,u.name', filters: ['month'],
  },
  contacts: {
    read: ROLES, write: ROLES, search: ['t.name', 't.phone', 't.phone_norm', 't.email', 't.doc'], order: 't.id DESC', filters: [],
    fields: { name: s(req), doc: s(), phone: s(), email: s({ lower: true }), address: s(), city: s(), birthdate: d(), company: s(), marketing_opt_out: b(), notes: s({ max: 4000 }) },
    scope: (u) => u.role === 'vendedor' ? `(t.created_by=${u.id} OR EXISTS(SELECT 1 FROM leads x WHERE x.contact_id=t.id AND x.user_id=${u.id}))` : '1=1',
    before(db, u, row, old) {
      if ('phone' in row) row.phone_norm = normPhone(row.phone);
      const m = { ...old, ...row };
      if (!m.phone_norm && !m.email) fail(400, 'Indicá un teléfono válido o un email');
      const dup = db.get('SELECT id FROM contacts WHERE id<>? AND ((phone_norm IS NOT NULL AND phone_norm=?) OR (email IS NOT NULL AND email=?))', old?.id ?? 0, row.phone_norm ?? null, row.email ?? null);
      if (dup) fail(409, `Ya existe un cliente con ese teléfono o email (#${dup.id})`);
      if (!old) Object.assign(row, { created_by: u.id, created_at: now() });
    },
  },
  leads: {
    read: SALES, write: SALES, noCreate: true, scope: scoped('t.branch_id', 't.user_id'), date: 't.created_at',
    fields: { status: e(LEAD_STATUS), temperature: e(['frio', 'tibio', 'caliente']), loss_reason_id: r('loss_reasons'), model_id: r('models'), source_id: r('sources'), branch_id: r('branches'), user_id: r('users'), campaign: s(), business_type: e(BUSINESS), consent_notify: b(), consent_ads: b() },
    flags: { uncontacted: () => `t.first_contact_at IS NULL AND t.status NOT IN ('ganado','perdido')`, favorite: (_v, u) => `EXISTS(SELECT 1 FROM favorites f WHERE f.lead_id=t.id AND f.user_id=${Number(u.id)})` },
    filters: ['quality', 'business_type', 'status', 'temperature', 'source_id', 'model_id', 'branch_id', 'user_id', 'contact_id'],
    search: ['c.name', 'c.phone', 'c.phone_norm', 'c.email'], order: 't.id DESC',
    select: `c.name contact,c.phone,c.email,s.name source,m.name model,b.name branch,u.name seller,lr.name loss_reason,(SELECT MIN(due_at) FROM tasks k WHERE k.lead_id=t.id AND k.done_at IS NULL) next_task`,
    join: 'JOIN contacts c ON c.id=t.contact_id LEFT JOIN sources s ON s.id=t.source_id LEFT JOIN models m ON m.id=t.model_id LEFT JOIN branches b ON b.id=t.branch_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN loss_reasons lr ON lr.id=t.loss_reason_id',
    before(db, u, row, old) {
      if (u.role === 'vendedor' && ['user_id', 'branch_id'].some((k) => k in row && row[k] !== old[k])) fail(403, 'Solo un supervisor puede reasignar');
      if (row.user_id && row.user_id !== old.user_id) {
        const t = db.get('SELECT branch_id FROM users WHERE id=? AND active=1', row.user_id) || fail(400, 'Vendedor inactivo');
        if (u.role === 'supervisor' && t.branch_id !== u.branch_id) fail(403, 'El vendedor es de otra sucursal');
        row.branch_id = t.branch_id;
      } else if (u.role === 'supervisor' && 'branch_id' in row && row.branch_id !== old.branch_id) fail(403, 'No podés mover leads a otra sucursal');
      if (old.quality && ['source_id', 'business_type'].some((k) => k in row && row[k] !== old[k])) fail(400, 'El origen y el tipo de negocio no se editan después de calificar');
      const st = row.status;
      if (st && st !== old.status) {
        if (st === 'ganado') fail(400, 'El lead pasa a ganado al registrar la venta');
        if (old.status === 'ganado') fail(400, 'Para reabrirlo, anulá la venta');
        if (st === 'perdido' && !(row.loss_reason_id ?? old.loss_reason_id)) fail(400, 'Indicá el motivo de pérdida');
        if (old.status === 'perdido' && db.get(`SELECT 1 FROM leads WHERE contact_id=? AND id<>? AND status NOT IN ('ganado','perdido')`, old.contact_id, old.id)) fail(409, 'El cliente ya tiene otro lead abierto');
        row.closed_at = st === 'perdido' ? now() : null;
        if (st !== 'perdido') row.loss_reason_id = null;
        if (old.status === 'perdido' && old.quality === 'mala') Object.assign(row, { quality: null, qualified_at: null });
      }
      row.updated_at = now();
    },
    after(db, u, id, old, row) {
      const log = (body) => db.insert('activities', { lead_id: id, user_id: u.id, kind: 'sistema', body, created_at: now() });
      if (row.status && row.status !== old.status) {
        log(`Estado: ${old.status} → ${row.status}`);
        if (row.status === 'perdido') db.run(`UPDATE tasks SET done_at=?,outcome='Lead perdido' WHERE lead_id=? AND done_at IS NULL`, now(), id);
      }
      if (row.user_id && row.user_id !== old.user_id) {
        log(`Asignado a ${db.get('SELECT name FROM users WHERE id=?', row.user_id).name}`);
        db.run('UPDATE tasks SET user_id=? WHERE lead_id=? AND done_at IS NULL', row.user_id, id);
      }
    },
  },
  tasks: {
    read: ROLES, write: ROLES, scope: (u) => LEADERS.includes(u.role) ? byOwner(u) : `t.user_id=${u.id}`, date: 't.due_at', order: 't.due_at', filters: ['kind', 'user_id', 'lead_id', 'vehicle_id'],
    flags: { open: (v) => (v === '1' ? 't.done_at IS NULL' : 't.done_at IS NOT NULL') },
    fields: { lead_id: r('leads'), user_id: r('users'), kind: e(['llamada', 'whatsapp', 'email', 'visita', 'test_drive', 'otro'], req), title: s(req), due_at: dt(req), vehicle_id: r('vehicles'), done: { type: 'bool', virtual: true }, missed: { type: 'bool', virtual: true }, outcome: s() },
    select: `c.name contact,c.phone,u.name user,COALESCE(v.description,m.name) vehicle,l.temperature,s.name source,lm.name model`,
    join: 'LEFT JOIN leads l ON l.id=t.lead_id LEFT JOIN contacts c ON c.id=l.contact_id JOIN users u ON u.id=t.user_id LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN models m ON m.id=v.model_id LEFT JOIN sources s ON s.id=l.source_id LEFT JOIN models lm ON lm.id=l.model_id',
    before(db, u, row, old, input) {
      if (!old) { row.created_at = now(); row.user_id ??= u.id; }
      if (row.user_id && row.user_id !== u.id && row.user_id !== old?.user_id) {
        if (!LEADERS.includes(u.role)) fail(403, 'Solo podés agendarte tareas propias');
        if (u.role === 'supervisor' && db.get('SELECT branch_id FROM users WHERE id=?', row.user_id).branch_id !== u.branch_id) fail(403, 'El usuario es de otra sucursal');
      }
      if ('done' in input) row.done_at = input.done ? (old?.done_at || now()) : null;
      if (input.missed && old) {
        if (!row.due_at || row.due_at <= now()) fail(400, 'Reprogramá la tarea a una fecha futura');
        if (old.lead_id) db.insert('activities', { lead_id: old.lead_id, user_id: u.id, kind: 'sistema', body: `Tarea no realizada: ${old.title}${row.outcome ? ` — ${row.outcome}` : ''}`, created_at: now() });
        row.outcome = null;
      }
      const m = { ...old, ...row };
      if (m.kind === 'test_drive' && !m.lead_id) fail(400, 'El test drive necesita un lead');
      if (m.kind === 'test_drive' && m.vehicle_id && !m.done_at && db.get(`SELECT 1 FROM tasks WHERE kind='test_drive' AND vehicle_id=? AND id<>? AND done_at IS NULL AND ABS(julianday(due_at)-julianday(?))*1440 < 59.5`, m.vehicle_id, old?.id ?? 0, m.due_at)) fail(409, 'Esa unidad ya tiene un test drive en ese horario');
    },
    after(db, u, id, old, row) {
      const t = db.get('SELECT * FROM tasks WHERE id=?', id);
      if (t.lead_id && row.done_at && !old?.done_at) db.insert('activities', { lead_id: t.lead_id, user_id: u.id, kind: 'sistema', body: `Tarea cumplida: ${t.title}${t.outcome ? ` — ${t.outcome}` : ''}`, created_at: now() });
      if (t.lead_id && row.done_at && !old?.done_at && t.kind !== 'otro') db.run(`UPDATE leads SET first_contact_at=COALESCE(first_contact_at,?),status=CASE status WHEN 'nuevo' THEN 'contactado' ELSE status END,updated_at=? WHERE id=?`, now(), now(), t.lead_id);
      if (!old && t.kind === 'test_drive') db.run(`UPDATE leads SET status='test_drive',updated_at=? WHERE id=? AND status IN ('nuevo','contactado','calificado')`, now(), t.lead_id);
    },
  },
  vehicles: {
    read: ROLES, write: BACK, date: 't.created_at', order: 't.id DESC', filters: ['status', 'condition', 'model_id', 'branch_id'], search: ['t.description', 't.vin', 't.plate', 't.color', 'm.name'],
    fields: { condition: e(['0km', 'usado', 'demo'], req), model_id: r('models'), description: s(), year: i({ min: 1950, max: 2100 }), vin: s({ upper: true }), plate: s({ upper: true }), color: s(), km: i(), branch_id: r('branches'), status: e(['en_transito', 'disponible', 'reservado', 'entregado', 'baja']), cost: n(), price: n(), currency: e(CUR), arrived_at: d(), published: b(), notes: s({ max: 2000 }) },
    select: `m.name model,m.version,b.name branch,CAST(julianday('now')-julianday(COALESCE(t.arrived_at,t.created_at)) AS INTEGER) stock_days`,
    join: 'LEFT JOIN models m ON m.id=t.model_id LEFT JOIN branches b ON b.id=t.branch_id',
    mask(u, row) { if (!BACK.includes(u.role)) delete row.cost; },
    before(db, u, row, old) {
      const m = { ...old, ...row };
      if (!m.model_id && !m.description) fail(400, 'Indicá modelo o descripción');
      if (!old) row.created_at = now();
      const sold = old && db.get(`SELECT id FROM sales WHERE vehicle_id=? AND status<>'anulada'`, old.id);
      if (row.status && row.status !== old?.status && (sold || ['reservado', 'entregado'].includes(row.status))) fail(400, sold ? `La unidad está en la venta #${sold.id}` : 'Ese estado lo asigna la venta');
    },
  },
  appraisals: {
    read: SALES, write: SALES, scope: byOwner, date: 't.created_at', order: 't.id DESC', filters: ['status', 'lead_id'], search: ['t.description', 't.plate', 'c.name'],
    fields: { lead_id: r('leads', { ...req, fixed: true }), description: s(req), year: i({ min: 1950, max: 2100 }), plate: s({ upper: true }), km: i(), condition_notes: s({ max: 2000 }), requested_price: n(), offered_price: n(), currency: e(CUR), status: e(['pendiente', 'tasado', 'rechazado']) },
    select: 'c.name contact,u.name user', join: 'JOIN leads l ON l.id=t.lead_id JOIN contacts c ON c.id=l.contact_id LEFT JOIN users u ON u.id=t.user_id',
    before(db, u, row, old) {
      if (u.role === 'vendedor' && ('offered_price' in row || 'status' in row)) fail(403, 'La tasación la define un supervisor');
      if (old && ['ingresado', 'tomado'].includes(old.status)) fail(400, 'El usado ya fue tomado');
      if (u.role === 'vendedor' && old && old.status !== 'pendiente') fail(400, 'Ya está tasado');
      if (row.offered_price > 0 && !row.status) row.status = 'tasado';
      if ({ ...old, ...row }.status === 'tasado' && !({ ...old, ...row }.offered_price > 0)) fail(400, 'Falta el valor ofrecido');
      if (!old) Object.assign(row, { created_at: now(), user_id: db.get('SELECT user_id FROM leads WHERE id=?', row.lead_id).user_id ?? u.id });
    },
  },
  quotes: {
    read: SALES, write: SALES, noUpdate: true, scope: byOwner, date: 't.created_at', order: 't.id DESC', filters: ['lead_id'], search: ['c.name', 'm.name'],
    fields: { lead_id: r('leads', req), model_id: r('models'), vehicle_id: r('vehicles'), appraisal_id: r('appraisals'), list_price: n(), discount: n(), extras: n(), extras_detail: s(), down_payment: n(), installments: i({ max: 120 }), annual_rate: n({ max: 1000 }), valid_until: d(), notes: s({ max: 2000 }) },
    select: `c.name contact,c.phone,c.email,u.name user,COALESCE(m.name,v.description) model,m.version,v.color,v.year,v.vin,a.description trade_in_detail`,
    join: 'JOIN leads l ON l.id=t.lead_id JOIN contacts c ON c.id=l.contact_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN models m ON m.id=COALESCE(t.model_id,v.model_id) LEFT JOIN appraisals a ON a.id=t.appraisal_id',
    before(db, u, row) {
      const r2 = (x) => Math.round(x * 100) / 100;
      const lead = db.get('SELECT * FROM leads WHERE id=?', row.lead_id);
      if (['ganado', 'perdido'].includes(lead.status)) fail(400, 'El lead está cerrado');
      const v = row.vehicle_id && db.get('SELECT * FROM vehicles WHERE id=?', row.vehicle_id);
      if (v && v.status !== 'disponible' && v.status !== 'en_transito') fail(400, 'La unidad no está disponible');
      if (v) row.model_id = v.model_id;
      const m = row.model_id && db.get('SELECT * FROM models WHERE id=?', row.model_id);
      if (!v && !m) fail(400, 'Elegí un modelo o una unidad');
      const base = v?.price || m?.list_price || 0;
      if (u.role === 'vendedor' || !(row.list_price > 0)) row.list_price = base;
      if (!(row.list_price > 0)) fail(400, 'El modelo no tiene precio de lista cargado');
      row.currency = v?.price ? v.currency : (m?.currency || v.currency);
      row.discount ??= 0; row.extras ??= 0; row.down_payment ??= 0; row.installments ??= 0; row.annual_rate ??= 0;
      const max = Number(db.setting('max_discount_pct')) || 0;
      if (u.role === 'vendedor' && row.discount > row.list_price * max / 100 + 0.005) fail(403, `Descuento máximo para vendedores: ${max}%`);
      row.price = r2(row.list_price - row.discount + row.extras);
      row.trade_in = 0;
      if (row.appraisal_id) {
        const a = db.get('SELECT * FROM appraisals WHERE id=?', row.appraisal_id);
        if (a.lead_id !== row.lead_id || a.status !== 'tasado') fail(400, 'El usado debe estar tasado y ser de este lead');
        if (a.currency !== row.currency) fail(400, 'La tasación está en otra moneda');
        row.trade_in = a.offered_price;
      }
      row.financed = r2(row.price - row.trade_in - row.down_payment);
      if (row.price <= 0 || row.financed < 0) fail(400, 'El anticipo y el usado superan el precio');
      if (row.financed && row.installments) {
        const t = row.annual_rate / 1200;
        row.installment_amount = r2(t ? row.financed * t / (1 - (1 + t) ** -row.installments) : row.financed / row.installments);
      }
      row.valid_until ??= today(7);
      if (row.valid_until < today()) fail(400, 'La vigencia ya venció');
      Object.assign(row, { user_id: lead.user_id ?? u.id, created_at: now() });
    },
    after(db, u, id, old, row) {
      db.insert('activities', { lead_id: row.lead_id, user_id: u.id, kind: 'sistema', body: `Presupuesto #${id} por ${row.currency} ${row.price}`, created_at: now() });
      db.run(`UPDATE leads SET status='negociacion',updated_at=? WHERE id=? AND status IN ('nuevo','contactado','calificado','test_drive')`, now(), row.lead_id);
    },
  },
  sales: {
    read: [...SALES, 'administracion'], write: BACK, noCreate: true, scope: scoped('t.branch_id', 't.user_id'), date: 't.created_at', order: 't.id DESC', filters: ['status', 'branch_id', 'user_id', 'contact_id'], search: ['c.name', 'v.vin', 'v.plate', 'm.name'],
    fields: { delivery_at: dt(), notes: s({ max: 2000 }) },
    select: `c.name contact,c.phone,u.name seller,b.name branch,COALESCE(m.name,v.description) vehicle,v.vin,v.color,v.plate,
      ROUND(t.price-t.trade_in-COALESCE((SELECT SUM(applied) FROM payments p WHERE p.sale_id=t.id AND p.voided_at IS NULL),0),2) balance,
      (SELECT name FROM sale_steps x WHERE x.sale_id=t.id AND x.done_at IS NULL ORDER BY position LIMIT 1) stage`,
    join: 'JOIN contacts c ON c.id=t.contact_id LEFT JOIN users u ON u.id=t.user_id LEFT JOIN branches b ON b.id=t.branch_id JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN models m ON m.id=v.model_id',
    before(db, u, row, old) { if (old.status !== 'activa') fail(400, 'La venta está cerrada'); },
  },
  appointments: {
    read: SHOP, write: SHOP, date: 't.starts_at', order: 't.starts_at DESC', filters: ['status', 'branch_id'], search: ['c.name', 't.plate', 't.code'],
    fields: { contact_id: r('contacts', { ...req, fixed: true }), branch_id: r('branches', req), vehicle: s(), plate: s({ upper: true }), km: i(), service: s(req), starts_at: dt(req), status: e(['pendiente', 'confirmado', 'ausente', 'cancelado']), notes: s({ max: 2000 }) },
    select: 'c.name contact,c.phone,b.name branch,w.id work_order_id', join: 'JOIN contacts c ON c.id=t.contact_id JOIN branches b ON b.id=t.branch_id LEFT JOIN work_orders w ON w.appointment_id=t.id',
    before(db, u, row, old) { if (old?.status === 'recibido') fail(400, 'El turno ya tiene orden de reparación'); if (!old) Object.assign(row, { code: newCode(), created_at: now() }); },
  },
  work_orders: {
    read: SHOP, write: SHOP, date: 't.created_at', order: 't.id DESC', filters: ['status', 'branch_id', 'contact_id'], search: ['c.name', 't.plate', 't.vehicle'],
    fields: { appointment_id: r('appointments', { fixed: true }), contact_id: r('contacts', { ...req, fixed: true }), branch_id: r('branches', req), vehicle: s(req), plate: s({ upper: true }), km: i(), complaint: s({ ...req, max: 4000 }), diagnosis: s({ max: 4000 }), technician: s(), status: e(['recibido', 'en_proceso', 'espera_repuestos', 'listo', 'entregado']), currency: e(CUR), promised_at: dt() },
    select: 'c.name contact,c.phone,b.name branch,COALESCE((SELECT ROUND(SUM(qty*unit_price),2) FROM work_order_items x WHERE x.work_order_id=t.id),0) total', join: 'JOIN contacts c ON c.id=t.contact_id JOIN branches b ON b.id=t.branch_id',
    before(db, u, row, old) {
      if (old?.status === 'entregado') fail(400, 'La orden está cerrada');
      if (!old) row.created_at = now();
      if (row.status === 'entregado') row.closed_at = now();
    },
    after(db, u, id, old, row) {
      if (!old && row.appointment_id) db.run(`UPDATE appointments SET status='recibido' WHERE id=?`, row.appointment_id);
      if (row.status === 'entregado') newSurvey(db, 'postventa', db.get('SELECT contact_id FROM work_orders WHERE id=?', id).contact_id, { work_order_id: id });
    },
  },
  surveys: {
    read: [...LEADERS, 'postventa'], write: [], noCreate: true, noUpdate: true, date: 't.created_at', order: 't.id DESC', filters: ['kind'], fields: {},
    scope: (u) => u.role === 'supervisor' ? `t.sale_id IN (SELECT id FROM sales WHERE branch_id=${Number(u.branch_id) || 0})` : u.role === 'postventa' ? `t.kind='postventa'` : '1=1',
    select: 'c.name contact,c.phone', join: 'JOIN contacts c ON c.id=t.contact_id',
  },
  claims: {
    read: [...SHOP, 'administracion'], write: [...SHOP, 'administracion'], date: 't.created_at', order: 't.id DESC', filters: ['status', 'priority', 'contact_id'], search: ['c.name', 't.subject'],
    fields: { contact_id: r('contacts', { ...req, fixed: true }), subject: s(req), description: s({ max: 4000 }), priority: e(['baja', 'media', 'alta']), status: e(['abierto', 'en_gestion', 'resuelto']), resolution: s({ max: 4000 }) },
    select: 'c.name contact,c.phone,u.name user', join: 'JOIN contacts c ON c.id=t.contact_id LEFT JOIN users u ON u.id=t.user_id',
    before(db, u, row, old) {
      if (!old) Object.assign(row, { created_at: now(), user_id: u.id });
      if (row.status === 'resuelto' && !(row.resolution ?? old?.resolution)) fail(400, 'Contá cómo se resolvió');
      if (row.status) row.resolved_at = row.status === 'resuelto' ? now() : null;
    },
  },
};

export const newCode = () => token(6).replace(/[^A-Za-z0-9]/g, 'X').toUpperCase();
export const newSurvey = (db, kind, contact_id, extra) => db.insert('surveys', { token: token(18), kind, contact_id, created_at: now(), ...extra });

const clean = {
  str(v, f) {
    let x = String(v).trim(); if (f.lower) x = x.toLowerCase(); if (f.upper) x = x.toUpperCase();
    if (x.length > (f.max || 500)) fail(400, 'Texto demasiado largo');
    if (f.pattern && !f.pattern.test(x)) fail(400, 'Formato inválido');
    return x || null;
  },
  num(v, f, k) { const x = Number(v); if (!Number.isFinite(x) || x < f.min || x > (f.max ?? 1e12)) fail(400, `Número inválido: ${k}`); return x; },
  int(v, f, k) { const x = clean.num(v, f, k); if (!Number.isInteger(x)) fail(400, `Debe ser entero: ${k}`); return x; },
  bool: (v) => (v === true || v === 1 || v === '1' ? 1 : 0),
  enum(v, f, k) { if (!f.values.includes(v)) fail(400, `Valor inválido: ${k}`); return v; },
  date(v) { if (!/^\d{4}-\d\d-\d\d$/.test(v) || Number.isNaN(Date.parse(v))) fail(400, 'Fecha inválida'); return v; },
  datetime(v) { const x = String(v).slice(0, 16); if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(x) || Number.isNaN(Date.parse(x))) fail(400, 'Fecha y hora inválidas'); return x; },
  ref: (v, f, k) => clean.int(v, { min: 1 }, k),
};

export const can = (u, name, mode = 'read') => !!R[name]?.[mode].includes(u.role);
export const scopeOf = (u, name) => R[name].scope?.(u) ?? '1=1';

export function getRow(db, u, name, id) {
  const def = R[name];
  if (!def || !can(u, name)) fail(403, 'No tenés permiso');
  const row = db.get(`SELECT t.*${def.select ? `,${def.select}` : ''} FROM ${name} t ${def.join || ''} WHERE t.id=? AND ${scopeOf(u, name)}`, Number(id) || 0) || fail(404, 'No encontrado');
  return present(u, def, row);
}
function present(u, def, row) { for (const k of def.hide || []) delete row[k]; def.mask?.(u, row); return row; }

export function listRows(db, u, name, q, max = 200) {
  const def = R[name];
  if (!def || !can(u, name)) fail(403, 'No tenés permiso');
  const where = [scopeOf(u, name)], args = [];
  for (const f of def.filters || []) if (q[f]) { where.push(`t.${f}=?`); args.push(String(q[f])); }
  for (const [k, fn] of Object.entries(def.flags || {})) if (q[k]) where.push(fn(String(q[k]), u));
  if (def.date && q.from) { where.push(`${def.date}>=?`); args.push(String(q.from)); }
  if (def.date && q.to) { where.push(`${def.date}<=?`); args.push(`${String(q.to)}T99`); }
  if (q.q && def.search) {
    const like = `%${String(q.q).trim().replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(${def.search.map((c) => `${c} LIKE ? ESCAPE '\\'`).join(' OR ')})`); args.push(...def.search.map(() => like));
  }
  const from = `FROM ${name} t ${def.join || ''} WHERE ${where.join(' AND ')}`;
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), max), offset = Math.max(Number(q.offset) || 0, 0);
  const rows = db.all(`SELECT t.*${def.select ? `,${def.select}` : ''} ${from} ORDER BY ${def.order} LIMIT ${Math.trunc(limit)} OFFSET ${Math.trunc(offset)}`, ...args);
  return { rows: rows.map((x) => present(u, def, x)), total: db.get(`SELECT COUNT(*) n ${from}`, ...args).n };
}

export function audit(db, u, action, entity, id, detail) {
  db.insert('audit', { user_id: u?.id, action, entity, entity_id: id, detail: detail ? JSON.stringify(detail).slice(0, 2000) : null, created_at: now() });
}

export function saveRow(db, u, name, id, input) {
  const def = R[name];
  if (!def || !can(u, name, 'write') || (id ? def.noUpdate : def.noCreate)) fail(403, 'No tenés permiso');
  return db.tx(() => {
    if (id) getRow(db, u, name, id);
    const old = id ? db.get(`SELECT * FROM ${name} WHERE id=?`, id) : null;
    const row = {}, virtual = {};
    for (const [k, f] of Object.entries(def.fields)) {
      if (!(k in (input || {}))) { if (!old && f.required) fail(400, `Falta completar: ${k}`); continue; }
      const raw = input[k];
      if (raw === null || raw === '' || raw === undefined) {
        if (f.required) fail(400, `Falta completar: ${k}`);
        if (['num', 'int', 'enum', 'bool'].includes(f.type)) continue; // conserva el valor o usa el predeterminado
        row[k] = null; continue;
      }
      if (typeof raw === 'object') fail(400, `Valor inválido: ${k}`);
      if (f.fixed && old) { if (Number(raw) !== old[k]) fail(400, `No se puede cambiar: ${k}`); continue; }
      const v = clean[f.type](raw, f, k);
      if (f.required && v === null) fail(400, `Falta completar: ${k}`);
      if (f.virtual) { virtual[k] = v; continue; }
      if (f.type === 'ref' && v !== old?.[k]) {
        // Los recursos con alcance por rol se validan contra lo que el usuario puede ver.
        const sc = R[f.ref].scope?.(u) ?? '1=1';
        if (!db.get(`SELECT 1 FROM ${f.ref} t WHERE t.id=? AND ${sc}`, v)) fail(400, `No existe: ${k}`);
      }
      row[k] = v;
    }
    def.before?.(db, u, row, old, virtual);
    if (id) db.update(name, id, row); else id = db.insert(name, row);
    def.after?.(db, u, id, old, row);
    const { password_hash, ...safe } = row;
    audit(db, u, old ? 'editar' : 'crear', name, id, safe);
    return can(u, name) ? getRow(db, u, name, id) : { id };
  });
}

export function removeRow(db, u, name, id) {
  if (!R[name]?.remove || !can(u, name, 'write')) fail(403, 'No tenés permiso');
  getRow(db, u, name, id);
  db.run(`DELETE FROM ${name} WHERE id=?`, Number(id));
  audit(db, u, 'borrar', name, Number(id));
}
