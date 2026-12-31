export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(s);
const esc = (v) => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(esc).join('') : v == null || v === false ? '' : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
// Plantilla que escapa todo valor interpolado, salvo fragmentos creados con h``.
export const h = (st, ...v) => raw(st.reduce((a, s, i) => a + s + (i < v.length ? esc(v[i]) : ''), ''));
export const put = (el, x) => { el.innerHTML = esc(x); return el; };

export async function api(path, method = 'GET', body) {
  const r = await fetch(`/api/${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) }).catch(() => { throw new Error('Sin conexión con el servidor'); });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') { dispatchEvent(new Event('logout')); throw new Error('Sesión vencida'); }
  if (!r.ok) throw new Error(j.error || 'Error inesperado');
  return j;
}
let tt;
export function toast(m) { const t = $('#toast'); t.textContent = m; t.className = 'on'; clearTimeout(tt); tt = setTimeout(() => { t.className = ''; }, 3500); }

export const LABEL = { nuevo: 'Nuevo', contactado: 'Contactado', calificado: 'Calificado', test_drive: 'Test drive', negociacion: 'Negociación', borrador: 'En armado', presentada: 'Presentada', devuelta: 'Devuelta', aprobada: 'Aprobada', contado: 'Contado', financiado: 'Financiado', leads: 'Leads', stock: 'Stock', buena: 'Buen lead', mala: 'Mal lead', plan: 'Plan de ahorro', flota: 'Flota', tarea: 'Crear tarea', lead_creado: 'Lead creado', buen_lead: 'Calificado buen lead', mal_lead: 'Calificado mal lead', entrega: 'Unidad entregada', ganado: 'Ganado', perdido: 'Perdido', frio: 'Frío', tibio: 'Tibio', caliente: 'Caliente',
  en_transito: 'En tránsito', disponible: 'Disponible', reservado: 'Reservado', entregado: 'Entregado', baja: 'Baja', usado: 'Usado', demo: 'Demo', '0km': '0 km', pendiente: 'Pendiente', tasado: 'Tasado', rechazado: 'Rechazado', tomado: 'Tomado', ingresado: 'En stock',
  activa: 'Activa', entregada: 'Entregada', anulada: 'Anulada', confirmado: 'Confirmado', ausente: 'Ausente', cancelado: 'Cancelado', recibido: 'Recibido', en_proceso: 'En proceso', espera_repuestos: 'Espera repuestos', listo: 'Listo', abierto: 'Abierto', en_gestion: 'En gestión', resuelto: 'Resuelto',
  alta: 'Alta', media: 'Media', admin: 'Administrador', gerente: 'Gerente', supervisor: 'Supervisor', vendedor: 'Vendedor', administracion: 'Administración', postventa: 'Postventa', llamada: 'Llamada', whatsapp: 'WhatsApp', email: 'Email', visita: 'Visita', nota: 'Nota', otro: 'Otro', sistema: 'Sistema',
  mano_obra: 'Mano de obra', repuesto: 'Repuesto', venta: 'Venta', financiacion: 'Financiación', devolucion: 'Devolución', transferencia: 'Transferencia', efectivo: 'Efectivo', cheque: 'Cheque', seña: 'Seña' };
export const L = (v) => LABEL[v] || v || '—';
const OK = ['aprobada', 'buena', 'ganado', 'disponible', 'entregado', 'entregada', 'tasado', 'confirmado', 'listo', 'resuelto', 'ingresado', 'tomado'], BAD = ['devuelta', 'mala', 'perdido', 'anulada', 'cancelado', 'rechazado', 'alta', 'caliente', 'ausente', 'baja'], WARN = ['presentada', 'negociacion', 'reservado', 'pendiente', 'espera_repuestos', 'abierto', 'media'];
export const tag = (v) => v && h`<span class="tag ${OK.includes(v) ? 'ok' : BAD.includes(v) ? 'bad' : WARN.includes(v) ? 'warn' : ''}">${L(v)}</span>`;
export const money = (v, c) => (v == null ? '—' : `${c === 'ARS' ? '$' : 'US$'} ${Number(v).toLocaleString('es-AR', { maximumFractionDigits: 2 })}`);
export const date = (v) => (v ? `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(2, 4)}${v.length > 10 ? ` ${v.slice(11, 16)}` : ''}` : '—');
export const local = (ms = 0) => new Date(Date.now() + ms).toLocaleString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).replace(' ', 'T').slice(0, 16);

export const opts = (list, val, blank) => h`${blank != null && h`<option value="">${blank}</option>`}${list.map((o) => { const [v, t] = Array.isArray(o) ? o : typeof o === 'object' ? [o.id, o.name] : [o, L(o)]; return h`<option value="${v}" ${String(v) === String(val ?? '') ? raw('selected') : ''}>${t}</option>`; })}`;

function field(f, v) {
  const a = raw(`name="${f.k}" ${f.req ? 'required' : ''}`);
  if (f.t === 'check') return h`<label><input type="checkbox" name="${f.k}" ${v ? raw('checked') : ''}><br>${f.l}</label>`;
  const inp = f.t === 'area' ? h`<textarea rows="3" ${a}>${v}</textarea>` : f.opts ? h`<select ${a}>${opts(f.opts, v, f.req && v != null ? null : 'Elegir…')}</select>`
    : h`<input ${a} type="${f.t === 'num' ? 'number' : f.t || 'text'}" ${f.t === 'num' ? raw(`step="${f.step || 'any'}" min="0"`) : ''} value="${f.t === 'datetime-local' ? v?.slice(0, 16) : v}" ${f.t === 'password' ? raw('autocomplete="new-password" minlength="10"') : ''}>`;
  return h`<label class="${f.t === 'area' || f.w ? 'w' : ''}">${f.l}${f.req ? ' *' : ''}${inp}</label>`;
}
/** Abre un formulario modal. fields: {k,l,t,opts,req}. Se cierra solo si `save` no falla. */
export function form(title, fields, row, save, submit = 'Guardar') {
  const d = $('#dlg');
  put(d, h`<form><h2>${title}</h2><div class="form">${fields.map((f) => field(f, row?.[f.k] ?? f.v))}</div><p class="err" role="alert"></p><div class="acts"><button type="button" data-x>Cancelar</button><button class="pri">${submit}</button></div></form>`);
  $('[data-x]', d).onclick = () => d.close();
  const fm = $('form', d);
  fm.onsubmit = async (e) => {
    e.preventDefault(); const b = $('.pri', d), out = {};
    for (const f of fields) { const el = fm.elements[f.k]; out[f.k] = f.t === 'check' ? el.checked : el.value === '' ? null : f.t === 'num' ? Number(el.value) : el.value; }
    b.disabled = true; $('.err', d).textContent = '';
    try { await save(out); d.close(); } catch (x) { $('.err', d).textContent = x.message; } finally { b.disabled = false; }
  };
  d.showModal(); return fm;
}
export const table = (cols, rows, go) => rows.length ? h`<div class="tw"><table><thead><tr>${cols.map((c) => h`<th class="${c.n ? 'n' : ''}">${c.l}</th>`)}</tr></thead><tbody>${rows.map((r, i) => h`<tr ${go ? raw(`class="go" tabindex="0" data-row="${i}"`) : ''}>${cols.map((c) => h`<td class="${c.n ? 'n' : ''}">${c.f ? c.f(r) : r[c.k] ?? '—'}</td>`)}</tr>`)}</tbody></table></div>` : h`<div class="card empty">No hay registros para mostrar.</div>`;
export const bindRows = (el, rows, go) => $$('[data-row]', el).forEach((tr) => { const f = (e) => { if (!e.target.closest('a,button')) go(rows[tr.dataset.row]); }; tr.onclick = f; tr.onkeydown = (e) => { if (e.key === 'Enter') f(e); }; });
export const bars = (rows, k = 'n') => { const m = Math.max(1, ...rows.map((r) => r[k])); return rows.length ? rows.map((r) => h`<div class="br"><span>${r.name}</span><i style="width:${r[k] / m * 100}%"></i><b>${r[k]}</b></div>`) : h`<p class="mut">Sin datos en el período.</p>`; };
