import readXlsx from 'read-excel-file/node';
import { now, today } from './db.js';
import { fail } from './auth.js';
import { lookup } from './leads.js';

const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Encabezados aceptados. Si la planilla usa otro nombre, se agrega acá.
const ALIAS = {
  vin: ['vin', 'chasis', 'nro chasis', 'n chasis', 'numero de chasis', 'numero chasis', 'nro de chasis', 'chassis', 'n de chasis', 'vin chasis', 'chasis vin'],
  model: ['modelo', 'model', 'vehiculo', 'unidad', 'descripcion', 'descripcion modelo'], version: ['version'],
  color: ['color', 'color exterior', 'color ext'], year: ['ano', 'anio', 'ano modelo', 'model year', 'my'],
  status: ['estado', 'status', 'situacion', 'disponibilidad'], location: ['ubicacion', 'sucursal', 'deposito', 'lugar', 'locacion'],
  plate: ['patente', 'dominio'], price: ['precio', 'precio lista', 'precio de lista', 'precio venta', 'pvp'], arrived_at: ['fecha ingreso', 'fecha de ingreso', 'ingreso', 'fecha arribo', 'arribo'],
};
const FIELD = Object.fromEntries(Object.entries(ALIAS).flatMap(([k, a]) => a.map((x) => [x, k])));

export async function parseStock(buf) {
  if (!Buffer.isBuffer(buf) || buf.subarray(0, 2).toString() !== 'PK') fail(400, 'El archivo debe ser un Excel .xlsx');
  let sheets;
  try { sheets = await readXlsx(buf); } catch { fail(400, 'No se pudo leer el Excel'); }
  let best = null;
  for (const { sheet, data } of sheets) data.slice(0, 40).forEach((row, i) => {
    const cols = {}; row.forEach((c, j) => { const f = FIELD[norm(c)]; if (f && !(f in cols)) cols[f] = j; });
    const score = Object.keys(cols).length;
    if ('vin' in cols && score > 1 && (!best || score > best.score)) best = { sheet, data, start: i + 1, cols, score, headers: row.filter((x) => x != null).map(String) };
  });
  if (!best) fail(400, `No encontré la columna de chasis. Encabezados vistos: ${sheets.flatMap((s) => s.data.slice(0, 3).flat()).filter((x) => typeof x === 'string').slice(0, 25).join(', ') || 'ninguno'}`);
  const seen = new Map(); let skipped = 0, repeated = 0;
  for (const r of best.data.slice(best.start)) {
    if (r.every((x) => x == null || x === '')) continue;
    const g = (k) => { const v = r[best.cols[k]]; return v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).trim().slice(0, 200) || null; };
    const vin = g('vin')?.replace(/\s/g, '').toUpperCase();
    if (!vin || !/^[A-Z0-9-]{6,25}$/.test(vin) || !/\d/.test(vin)) { skipped++; continue; }
    if (seen.has(vin)) repeated++;
    seen.set(vin, { vin, model: [g('model'), g('version')].filter(Boolean).join(' ') || null, color: g('color'), year: Number(g('year')) || null, status: g('status'), location: g('location'), plate: g('plate')?.toUpperCase() ?? null, price: Number(r[best.cols.price]) || 0, arrived_at: /^\d{4}-\d\d-\d\d$/.test(g('arrived_at') || '') ? g('arrived_at') : null });
  }
  if (!seen.size) fail(400, 'La planilla no tiene unidades con chasis válido');
  return { sheet: best.sheet, columns: Object.keys(best.cols), ignored: best.headers.filter((x) => !FIELD[norm(x)]), rows: [...seen.values()], skipped, repeated };
}

const status = (v) => { const x = norm(v); return !x ? null : /no disponible|bloquead|baja/.test(x) ? 'baja' : /entregad|vendid|facturad/.test(x) ? 'entregado' : /reserv|asignad|senad/.test(x) ? 'reservado' : /transito|puerto|viaje|aduana|produccion/.test(x) ? 'en_transito' : /disponible|libre|stock/.test(x) ? 'disponible' : undefined; };

/** Compara la planilla con la base. Con apply=false solo muestra qué cambiaría. */
export function syncStock(db, p, { apply = false, confirm = false, user = null, filename = null } = {}) {
  return db.tx(() => {
    const out = { sheet: p.sheet, columns: p.columns, ignored: p.ignored, total: p.rows.length, created: 0, updated: 0, removed: 0, kept: 0, skipped: p.skipped, repeated: p.repeated, unknown_status: [], unknown_models: [], sample: p.rows.slice(0, 5) };
    const linked = new Set(db.all(`SELECT vehicle_id FROM sales WHERE status<>'anulada'`).map((x) => x.vehicle_id)), inFile = new Set();
    // Se toma antes de insertar: las unidades nuevas no cuentan como faltantes.
    const before = db.all(`SELECT id FROM vehicles WHERE origin='planilla' AND status NOT IN ('baja','entregado')`).filter((v) => !linked.has(v.id));
    const note = (list, v) => { if (v && !list.includes(v) && list.length < 20) list.push(v); };
    for (const r of p.rows) {
      const old = db.get('SELECT * FROM vehicles WHERE vin=?', r.vin), st = status(r.status), model_id = lookup(db, 'models', r.model), branch_id = lookup(db, 'branches', r.location);
      if (st === undefined) note(out.unknown_status, r.status);
      if (!model_id) note(out.unknown_models, r.model);
      const row = { origin: 'planilla' };
      for (const [k, v] of Object.entries({ model_id, branch_id, description: r.model, color: r.color, year: r.year, plate: r.plate, location: r.location, arrived_at: r.arrived_at, price: r.price || null })) if (v) row[k] = v;
      if (old) {
        inFile.add(old.id);
        // Una unidad con venta en el CRM conserva su estado: manda la operación, no la planilla.
        if (linked.has(old.id)) out.kept++; else row.status = st ?? (old.status === 'baja' ? 'disponible' : old.status);
        const diff = Object.keys(row).some((k) => k !== 'origin' && row[k] !== old[k]);
        if (diff) out.updated++;
        if (apply) db.update('vehicles', old.id, row);
      } else {
        out.created++;
        if (apply) db.insert('vehicles', { vin: r.vin, condition: '0km', created_at: now(), arrived_at: today(), ...row, status: st ?? 'disponible', description: r.model || 'Sin modelo' });
      }
    }
    const gone = before.filter((v) => !inFile.has(v.id));
    out.removed = gone.length;
    // Una planilla cortada o equivocada no debe vaciar el stock.
    out.needs_confirm = gone.length >= 5 && gone.length > before.length * 0.3;
    if (apply) {
      if (out.needs_confirm && !confirm) fail(409, `La planilla daría de baja ${gone.length} de ${before.length} unidades. Revisala y confirmá a mano desde Stock`);
      for (const v of gone) db.update('vehicles', v.id, { status: 'baja' });
      db.insert('stock_imports', { filename: filename?.slice(0, 200), user_id: user?.id, total: out.total, created: out.created, updated: out.updated, removed: out.removed, created_at: now() });
    }
    return out;
  });
}
