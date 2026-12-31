import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openDb, now, today } from '../server/db.js';
import { createApp, toCsv } from '../server/app.js';
import { hashPassword } from '../server/auth.js';
import { normPhone } from '../server/leads.js';
import writeXlsx from 'write-excel-file/node';

const PW = 'clave-de-prueba';
let db, server, base, ids = {}; const as = {};
const call = async (who, method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(as[who] ? { cookie: as[who] } : {}), ...headers }, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, b: j, h: r.headers };
};
const ok = async (...a) => { const r = await call(...a); assert.ok(r.s < 300, `${a[1]} ${a[2]} → ${r.s} ${JSON.stringify(r.b)}`); return r.b; };
const no = async (status, ...a) => { const r = await call(...a); assert.equal(r.s, status, `${a[1]} ${a[2]} → ${r.s} ${JSON.stringify(r.b)}`); return r.b; };

before(async () => {
  db = openDb(':memory:');
  ids.b1 = db.insert('branches', { name: 'Centro' }); ids.b2 = db.insert('branches', { name: 'Norte' });
  const h = hashPassword(PW);
  for (const [k, role, b] of [['admin', 'admin'], ['ger', 'gerente'], ['sup', 'supervisor', ids.b1], ['v1', 'vendedor', ids.b1], ['v2', 'vendedor', ids.b1], ['v3', 'vendedor', ids.b2], ['adm', 'administracion']])
    ids[k] = db.insert('users', { name: k, email: `${k}@x.test`, password_hash: h, role, branch_id: b, created_at: now() });
  server = createApp(db).listen(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  for (const k of ['admin', 'ger', 'sup', 'v1', 'v2', 'v3', 'adm']) {
    const r = await call(null, 'POST', '/api/login', { email: `${k}@x.test`, password: PW });
    as[k] = r.h.get('set-cookie').split(';')[0];
  }
  db.run(`UPDATE models SET list_price=30000`);
  ids.model = db.get(`SELECT id FROM models WHERE name='Yuan Pro'`).id;
});
after(() => server.close());

test('normaliza teléfonos argentinos', () => {
  for (const p of ['+54 9 11 5555-4444', '011 15 5555 4444', '11 5555 4444', '5491155554444']) assert.equal(normPhone(p), '1155554444', p);
  assert.equal(normPhone('0351 15 555 4444'), '3515554444');
});
test('sin sesión no hay API y el CSV neutraliza fórmulas', async () => {
  await no(401, null, 'GET', '/api/leads'); await no(401, null, 'POST', '/api/login', { email: 'v1@x.test', password: 'mal' });
  assert.match(toCsv([{ a: '=1+1' }]), /'=1\+1/);
});
test('intake: clave, rotación, deduplicación', async () => {
  await no(401, null, 'POST', '/integrations/leads', { name: 'x', phone: '1144440001' });
  const { key } = await ok('admin', 'POST', '/api/api_keys', { name: 'web' });
  const send = (b) => ok(null, 'POST', '/integrations/leads', b, { 'x-api-key': key });
  const a = await send({ name: 'Ana', phone: '1144440001', branch: 'Centro', model: 'Yuan Pro', source: 'Sitio web' }), b = await send({ name: 'Beto', phone: '1144440002', branch: 'Centro' });
  const dup = await send({ name: 'Ana', phone: '+5491144440001' });
  assert.deepEqual([dup.id, dup.duplicate], [a.id, true]);
  const la = await ok('admin', 'GET', `/api/leads/${a.id}`), lb = await ok('admin', 'GET', `/api/leads/${b.id}`);
  assert.notEqual(la.user_id, lb.user_id); assert.equal(la.model, 'Yuan Pro');
  assert.deepEqual(new Set([la.user_id, lb.user_id]), new Set([ids.v1, ids.v2]));
});
test('aislamiento por rol', async () => {
  const { id } = await ok('v1', 'POST', '/api/leads', { name: 'Caro', phone: '1144440003' });
  await no(404, 'v2', 'GET', `/api/leads/${id}/full`); await no(404, 'v3', 'PATCH', `/api/leads/${id}`, { temperature: 'frio' });
  await no(403, 'adm', 'GET', '/api/leads'); await no(403, 'v1', 'PATCH', `/api/leads/${id}`, { user_id: ids.v2 });
  await no(400, 'v2', 'POST', '/api/tasks', { lead_id: id, kind: 'llamada', title: 'x', due_at: '2030-01-01T10:00' });
  await no(409, 'v2', 'POST', '/api/leads', { name: 'Caro', phone: '1144440003' });
  await no(403, 'sup', 'PATCH', `/api/leads/${id}`, { user_id: ids.v3 }).catch(async () => no(400, 'sup', 'PATCH', `/api/leads/${id}`, { user_id: ids.v3 }));
  await ok('sup', 'PATCH', `/api/leads/${id}`, { user_id: ids.v2 }); await no(404, 'v1', 'GET', `/api/leads/${id}`);
  await no(403, 'v1', 'GET', '/api/users'); await no(403, 'v1', 'GET', '/api/vehicles?format=csv');
  await no(400, 'sup', 'PATCH', `/api/leads/${id}`, { status: 'perdido' }); await no(400, 'sup', 'PATCH', `/api/leads/${id}`, { status: 'ganado' });
});
test('venta completa: tasación, presupuesto, cobros, entrega y encuesta', async () => {
  const { id: lead } = await ok('v1', 'POST', '/api/leads', { name: 'Dario', phone: '1144440004', model_id: ids.model });
  await ok('v1', 'POST', `/api/leads/${lead}/activities`, { kind: 'llamada', body: 'Interesado' });
  assert.equal((await ok('v1', 'GET', `/api/leads/${lead}`)).status, 'contactado');
  const car = await ok('adm', 'POST', '/api/vehicles', { condition: '0km', model_id: ids.model, vin: 'vin1', branch_id: ids.b1, cost: 25000, price: 30000 });
  assert.equal('cost' in (await ok('v1', 'GET', `/api/vehicles/${car.id}`)), false);
  const td = { lead_id: lead, kind: 'test_drive', title: 'TD', vehicle_id: car.id };
  await ok('v1', 'POST', '/api/tasks', { ...td, due_at: '2030-01-01T10:00' }); await no(409, 'v1', 'POST', '/api/tasks', { ...td, due_at: '2030-01-01T10:30' });
  await ok('v1', 'POST', '/api/tasks', { ...td, due_at: '2030-01-01T11:00' });
  const ap = await ok('v1', 'POST', '/api/appraisals', { lead_id: lead, description: 'Usado', year: 2018 });
  await no(403, 'v1', 'PATCH', `/api/appraisals/${ap.id}`, { offered_price: 9000 }); await ok('sup', 'PATCH', `/api/appraisals/${ap.id}`, { offered_price: 8000 });
  await no(403, 'v1', 'POST', '/api/quotes', { lead_id: lead, vehicle_id: car.id, discount: 5000 });
  const q = await ok('v1', 'POST', '/api/quotes', { lead_id: lead, vehicle_id: car.id, list_price: 1, discount: 500, appraisal_id: ap.id, down_payment: 9500, installments: 12, annual_rate: 12 });
  assert.deepEqual([q.price, q.trade_in, q.financed, q.installment_amount], [29500, 8000, 12000, 1066.19]);
  const { id: sale } = await ok('v1', 'POST', '/api/sales', { quote_id: q.id });
  await no(400, 'v1', 'POST', '/api/sales', { quote_id: q.id }); await no(400, 'adm', 'PATCH', `/api/vehicles/${car.id}`, { status: 'disponible' });
  await no(403, 'v1', 'POST', `/api/sales/${sale}/payments`, { kind: 'efectivo', amount: 1, currency: 'USD' });
  await ok('adm', 'POST', `/api/sales/${sale}/payments`, { kind: 'transferencia', amount: 10000000, currency: 'ARS', fx_rate: 1000 });
  await no(400, 'adm', 'POST', `/api/sales/${sale}/payments`, { kind: 'efectivo', amount: 11501, currency: 'USD' });
  await no(400, 'ger', 'POST', `/api/sales/${sale}/cancel`, { reason: 'x' }); await no(400, 'adm', 'POST', `/api/sales/${sale}/deliver`, {});
  await ok('adm', 'POST', `/api/sales/${sale}/payments`, { kind: 'efectivo', amount: 11500, currency: 'USD' });
  const f = await ok('adm', 'GET', `/api/sales/${sale}/full`); assert.equal(f.sale.balance, 0);
  await approveFolder('v1', sale);
  for (const st of f.steps) await ok('adm', 'POST', `/api/sales/${sale}/steps/${st.id}`, { done: true });
  await ok('adm', 'POST', `/api/sales/${sale}/deliver`, {});
  const { survey } = await ok('adm', 'GET', `/api/sales/${sale}/full`);
  await ok(null, 'POST', `/public/surveys/${survey.token}`, { score: 3, comment: 'Demora' }); await no(409, null, 'POST', `/public/surveys/${survey.token}`, { score: 9 });
  assert.ok((await ok('sup', 'GET', '/api/tasks?open=1')).rows.some((t) => /puntaje 3/.test(t.title)));
  await no(404, 'admin', 'GET', '/api/claims'); await no(404, 'admin', 'GET', '/api/work_orders');
  assert.equal((await ok('ger', 'GET', '/api/reports')).funnel.at(-1).n, 1);
  await ok('ger', 'POST', `/api/appraisals/${ap.id}/stock`, {}); await no(400, 'ger', 'POST', `/api/appraisals/${ap.id}/stock`, {});
});
test('anular una venta libera unidad y lead', async () => {
  const { id: lead } = await ok('v1', 'POST', '/api/leads', { name: 'Eva', phone: '1144440005' });
  const car = await ok('adm', 'POST', '/api/vehicles', { condition: '0km', model_id: ids.model, vin: 'vin2' });
  const q = await ok('v1', 'POST', '/api/quotes', { lead_id: lead, model_id: ids.model });
  const { id } = await ok('v1', 'POST', '/api/sales', { quote_id: q.id, vehicle_id: car.id });
  await no(403, 'adm', 'POST', `/api/sales/${id}/cancel`, { reason: 'x' }); await ok('ger', 'POST', `/api/sales/${id}/cancel`, { reason: 'Desistió' });
  assert.equal((await ok('v1', 'GET', `/api/leads/${lead}`)).status, 'negociacion'); assert.equal((await ok('adm', 'GET', `/api/vehicles/${car.id}`)).status, 'disponible');
});
const PDF = '%PDF-1.4 x';
const up = async (who, path, body) => { const r = await fetch(`${base}/api/${path}${path.includes('?') ? '&' : '?'}name=a.pdf`, { method: 'POST', headers: { cookie: as[who], 'content-type': 'application/octet-stream' }, body }); return { s: r.status, b: await r.json() }; };
async function approveFolder(who, sale) {
  await ok(who, 'PATCH', `/api/sales/${sale}/folder`, { mail_sent: true, payments_named: true, boleto_signed: true, cancel_date: '2030-01-01', reservation_amount: 100 });
  const { folder } = await ok(who, 'GET', `/api/sales/${sale}/full`);
  for (const i of folder.items.filter((x) => x.applies && x.doc)) assert.equal((await up(who, `sales/${sale}/folder/docs/${i.key}`, PDF)).s, 201);
  await ok(who, 'POST', `/api/sales/${sale}/folder/submit`, {}); await ok('adm', 'POST', `/api/sales/${sale}/folder/review`, { approve: true });
}
test('carpeta comercial: requisitos condicionales, devolución y aprobación', async () => {
  const { id: lead } = await ok('v1', 'POST', '/api/leads', { name: 'Juan', phone: '1144440080' });
  const car = await ok('adm', 'POST', '/api/vehicles', { condition: '0km', model_id: ids.model, vin: 'vin80' }), q = await ok('v1', 'POST', '/api/quotes', { lead_id: lead, vehicle_id: car.id });
  const { id } = await ok('v1', 'POST', '/api/sales', { quote_id: q.id }), F = `/api/sales/${id}/folder`, full = () => ok('v1', 'GET', `/api/sales/${id}/full`), ap = (f) => f.items.filter((i) => i.applies).map((i) => i.key);
  let { folder, steps } = await full(); assert.deepEqual(ap(folder), ['mail_venta', 'boleto', 'dni_titular', 'reserva', 'pagos_titular']);
  await no(400, 'v1', 'POST', `${F}/submit`, {}); await no(400, 'adm', 'POST', `/api/sales/${id}/steps/${steps[0].id}`, { done: true }); await no(404, 'v2', 'PATCH', F, { mail_sent: true });
  await ok('v1', 'PATCH', F, { sale_type: 'financiado', co_owner: true, boleto_changed: true, mail_sent: true, payments_named: true, boleto_signed: true, cancel_date: '2030-01-01', reservation_amount: 500000, reservation_currency: 'ARS' });
  folder = (await full()).folder; for (const k of ['anula_reemplaza', 'dni_cotitular', 'credito']) assert.ok(ap(folder).includes(k), k);
  assert.equal((await up('v1', `sales/${id}/folder/docs/boleto`, '<html>')).s, 400); assert.equal((await up('v2', `sales/${id}/folder/docs/boleto`, PDF)).s, 404);
  for (const i of folder.items.filter((x) => x.applies && x.doc)) assert.equal((await up('v1', `sales/${id}/folder/docs/${i.key}`, PDF)).s, 201);
  assert.match((await no(400, 'v1', 'POST', `${F}/submit`, {})).error, /Reserva/); await ok('v1', 'PATCH', F, { reservation_fx: 1000 }); await ok('v1', 'POST', `${F}/submit`, {});
  await no(400, 'v1', 'PATCH', F, { mail_sent: false }); await no(403, 'v1', 'POST', `${F}/review`, { approve: true }); await no(400, 'adm', 'POST', `${F}/review`, {});
  await ok('adm', 'POST', `${F}/review`, { reason: 'DNI ilegible' }); assert.ok((await ok('v1', 'GET', '/api/tasks?open=1')).rows.some((t) => /DNI ilegible/.test(t.title)));
  await ok('v1', 'POST', `${F}/submit`, {}); await ok('adm', 'POST', `${F}/review`, { approve: true }); await ok('adm', 'POST', `/api/sales/${id}/steps/${steps[0].id}`, { done: true });
});
test('planilla de stock: vista previa, alta, cambios, bajas y seguridad', async () => {
  const xl = (rows) => writeXlsx([[{ value: 'STOCK' }], ['Chasis', 'Modelo', 'Color', 'Estado', 'Ubicación', 'Obs'].map((value) => ({ value })), ...rows.map((r) => r.map((value) => (value == null ? null : { value })))]).toBuffer();
  const base12 = Array.from({ length: 12 }, (_, i) => [`LGXTEST${1000 + i}`, 'BYD YUAN PRO GS', 'Gris', i ? 'Disponible' : 'En tránsito', 'Centro', null]);
  const f1 = await xl([...base12, [null, 'Subtotal'], ['VIN80', 'Yuan Pro', 'Rojo', 'Disponible', 'Centro']]);
  const pre = await up('adm', 'stock/import', f1); assert.deepEqual([pre.s, pre.b.created, pre.b.skipped, pre.b.kept, pre.b.ignored], [200, 12, 2, 0, ['Obs']], JSON.stringify(pre.b));
  assert.equal(db.get(`SELECT COUNT(*) n FROM vehicles WHERE vin LIKE 'LGXTEST%'`).n, 0); assert.equal((await up('v1', 'stock/import', f1)).s, 403); assert.equal((await up('adm', 'stock/import', 'hola')).s, 400);
  const ap1 = await up('adm', 'stock/import?apply=1', f1); assert.equal(ap1.s, 200, JSON.stringify(ap1.b));
  const v = db.get(`SELECT * FROM vehicles WHERE vin='LGXTEST1000'`); assert.deepEqual([v.status, v.model_id, v.branch_id], ['en_transito', ids.model, ids.b1]);
  const { key } = await ok('admin', 'POST', '/api/api_keys', { name: 'mail', scope: 'stock' }), lk = (await ok('admin', 'POST', '/api/api_keys', { name: 'l' })).key;
  const auto = (k, body) => fetch(`${base}/integrations/stock?name=s.xlsx`, { method: 'POST', headers: { 'x-api-key': k, 'content-type': 'application/octet-stream' }, body });
  assert.equal((await auto(lk, f1)).status, 401); assert.equal((await auto(key, await xl(base12.slice(0, 3)))).status, 409); assert.equal(db.get(`SELECT COUNT(*) n FROM vehicles WHERE origin='planilla' AND status='baja'`).n, 0);
  assert.equal((await auto(key, await xl(base12.slice(0, 11)))).status, 200); assert.equal(db.get(`SELECT status FROM vehicles WHERE vin='LGXTEST1011'`).status, 'baja');
  await no(401, null, 'POST', '/integrations/leads', { name: 'x', phone: '1144440001' }, { 'x-api-key': key });
});
test('webhook de WhatsApp: firma e idempotencia', async () => {
  process.env.WHATSAPP_APP_SECRET = 's';
  const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '5491144440099', profile: { name: 'Gina' } }], messages: [{ id: 'w1', from: '5491144440099', type: 'text', text: { body: 'Hola' } }] } }] }] });
  await no(401, null, 'POST', '/integrations/whatsapp', body, { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' });
  const sig = `sha256=${createHmac('sha256', 's').update(body).digest('hex')}`;
  for (let i = 0; i < 2; i++) await ok(null, 'POST', '/integrations/whatsapp', body, { 'content-type': 'application/json', 'x-hub-signature-256': sig });
  assert.equal(db.get(`SELECT COUNT(*) n FROM activities WHERE external_id='w1'`).n, 1);
});
test('todos los listados responden y recursos raros no', async () => {
  const { R } = await import('../server/resources.js');
  for (const k of Object.keys(R)) await ok('admin', 'GET', `/api/${k}?q=a&from=2020-01-01&to=2040-01-01`);
  await ok('admin', 'GET', '/api/leads?format=csv');
  for (const k of ['admin', 'sup', 'v1', 'adm']) await ok(k, 'GET', '/api/dashboard');
  await no(404, 'admin', 'GET', '/api/constructor'); await no(404, 'admin', 'GET', '/api/sessions');
});

test('calificación, necesidades, asistencia, documentos y reglas', async () => {
  await ok('ger', 'POST', '/api/automation_rules', { name: 'Llamar de nuevo', event: 'buen_lead', action: 'tarea', task_title: 'Segundo llamado', delay_minutes: 60 });
  const tpl = (await ok('ger', 'GET', '/api/templates')).rows[0];
  await ok('ger', 'POST', '/api/automation_rules', { name: 'Bienvenida', event: 'lead_creado', action: 'email', template_id: tpl.id }); await no(400, 'ger', 'POST', '/api/automation_rules', { name: 'x', event: 'venta', action: 'email' });
  const { id } = await ok('v1', 'POST', '/api/leads', { name: 'Hugo', phone: '1144440070', email: 'h@example.com', model: 'BYD BYD DOLPHIN MINI', business_type: 'plan' });
  await new Promise((r) => setTimeout(r, 50));
  let f = await ok('v1', 'GET', `/api/leads/${id}/full`);
  assert.equal(f.lead.model, 'Dolphin Mini'); assert.match(f.activities[0].body, /Bienvenida.*no ejecutada.*SMTP/);
  assert.ok((await ok('v1', 'GET', '/api/leads?uncontacted=1')).rows.some((l) => l.id === id));
  await no(400, 'v1', 'PATCH', `/api/tasks/${f.tasks[0].id}`, { missed: true, due_at: '2020-01-01T10:00' }); await ok('v1', 'PATCH', `/api/tasks/${f.tasks[0].id}`, { missed: true, outcome: 'No atendió', due_at: '2030-02-01T10:00' });
  await ok('v1', 'PATCH', `/api/tasks/${f.tasks[0].id}`, { done: true, outcome: 'Hablamos' });
  await no(404, 'v2', 'POST', `/api/leads/${id}/qualify`, { quality: 'buena' }); await ok('v1', 'POST', `/api/leads/${id}/qualify`, { quality: 'buena' });
  await no(400, 'v1', 'POST', `/api/leads/${id}/qualify`, { quality: 'mala' }); await no(400, 'ger', 'PATCH', `/api/leads/${id}`, { business_type: '0km' });
  await ok('v1', 'PUT', `/api/leads/${id}/needs`, { usage: 'Ciudad', otra: 'x' }); await ok('v1', 'PUT', `/api/leads/${id}/favorite`, { on: true });
  assert.equal((await ok('v1', 'POST', `/api/leads/${id}/assist`, { body: 'Ayuda con el usado' })).to, 'sup');
  const upl = (who, body) => fetch(`${base}/api/leads/${id}/documents?name=dni.pdf`, { method: 'POST', headers: { cookie: as[who], 'content-type': 'application/octet-stream' }, body });
  assert.equal((await upl('v1', '<script>')).status, 400); assert.equal((await upl('v2', '%PDF-1.4')).status, 404);
  const doc = await (await upl('v1', '%PDF-1.4 x')).json(); await no(404, 'v2', 'GET', `/api/leads/${id}/documents/${doc.id}`);
  assert.match((await call('v1', 'GET', `/api/leads/${id}/documents/${doc.id}`)).h.get('content-disposition'), /attachment/);
  await new Promise((r) => setTimeout(r, 50));
  f = await ok('v1', 'GET', `/api/leads/${id}/full`); assert.ok(f.tasks.some((t) => t.title === 'Segundo llamado')); assert.ok(f.lead.first_contact_at); assert.ok(f.favorite); assert.equal(JSON.parse(f.lead.needs).otra, undefined);
  const { id: bad } = await ok('v1', 'POST', '/api/leads', { name: 'Iris', phone: '1144440071' });
  await no(400, 'v1', 'POST', `/api/leads/${bad}/qualify`, { quality: 'mala' }); await ok('v1', 'POST', `/api/leads/${bad}/qualify`, { quality: 'mala', loss_reason_id: 1 });
  assert.equal((await ok('v1', 'GET', `/api/leads/${bad}`)).status, 'perdido');
});
