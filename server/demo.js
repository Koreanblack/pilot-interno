// Carga datos FICTICIOS para probar. Se niega a correr sobre una base con usuarios.
import { openDb, now, today } from './db.js';
import { hashPassword } from './auth.js';
import { intake } from './leads.js';
const db = openDb(process.env.DB_PATH || './data/demo.db');
if (db.get('SELECT 1 FROM users LIMIT 1')) { console.error('La base ya tiene usuarios: no se cargó nada.'); process.exit(1); }
const pw = 'demo-grupo-jack', h = hashPassword(pw);
db.tx(() => {
  const b = ['Sucursal A', 'Sucursal B'].map((name) => db.insert('branches', { name, address: 'Dirección de ejemplo' }));
  const u = {}; for (const [k, name, role, br] of [['admin', 'Admin Demo', 'admin'], ['gerente', 'Gerente Demo', 'gerente'], ['supervisor', 'Supervisor Demo', 'supervisor', b[0]], ['ventas1', 'Vendedor Uno', 'vendedor', b[0]], ['ventas2', 'Vendedor Dos', 'vendedor', b[0]], ['ventas3', 'Vendedor Tres', 'vendedor', b[1]], ['administracion', 'Administración Demo', 'administracion'], ['taller', 'Taller Demo', 'postventa']]) u[k] = db.insert('users', { name, email: `${k}@demo.local`, password_hash: h, role, branch_id: br, created_at: now() });
  const M = db.all('SELECT * FROM models'); M.forEach((m, i) => db.update('models', m.id, { list_price: [20000, 30000, 40000, 50000][i] ?? 30000 }));
  const colors = ['Blanco', 'Negro', 'Gris', 'Azul'];
  for (let i = 0; i < 14; i++) { const m = M[i % 3]; db.insert('vehicles', { condition: i === 0 ? 'demo' : '0km', model_id: m.id, year: 2026, vin: `DEMO${String(i).padStart(5, '0')}`, color: colors[i % 4], branch_id: b[i % 2], status: i % 5 === 4 ? 'en_transito' : 'disponible', cost: [17000, 26000, 35000][i % 3], price: [20000, 30000, 40000][i % 3], arrived_at: today(-i * 6), published: i % 2, created_at: now() }); }
  const S = ['Sitio web', 'WhatsApp', 'Instagram', 'Salón', 'Mercado Libre'], st = ['nuevo', 'contactado', 'calificado', 'test_drive', 'negociacion', 'perdido', 'nuevo'];
  for (let i = 0; i < 28; i++) {
    const { id } = intake(db, { name: `Cliente Ejemplo ${i + 1}`, phone: `11 0000 ${String(1000 + i)}`, email: `cliente${i + 1}@example.com`, source: S[i % 5], model: M[i % 3].name, branch: i % 3 ? 'Sucursal A' : 'Sucursal B', message: 'Consulta de ejemplo' });
    const s = st[i % 7], t = now(-(i % 20) * 864e5);
    db.update('leads', id, { status: s, created_at: t, updated_at: t, temperature: ['frio', 'tibio', 'caliente'][i % 3], first_contact_at: s === 'nuevo' ? null : now(-(i % 20) * 864e5 + (10 + i) * 60e3), ...(s === 'perdido' && { loss_reason_id: (i % 8) + 1, closed_at: now() }) });
    if (s !== 'nuevo') db.run('UPDATE tasks SET done_at=? WHERE lead_id=?', now(), id);
  }
  for (const k of ['ventas1', 'ventas2', 'ventas3']) db.insert('goals', { user_id: u[k], month: today().slice(0, 7), target: 6 });
  for (let i = 0; i < 4; i++) db.insert('work_orders', { contact_id: i + 1, branch_id: b[0], vehicle: M[i % 3].name, plate: `DM${i}00AA`, km: 9000 + i * 900, complaint: 'Service programado', technician: i ? 'Técnico Demo' : null, status: ['recibido', 'en_proceso', 'espera_repuestos', 'listo'][i], created_at: now() });
});
console.log(`Demo lista. Usuarios: admin@demo.local, gerente@demo.local, supervisor@demo.local, ventas1@demo.local, administracion@demo.local, taller@demo.local. Contraseña: ${pw}`);
