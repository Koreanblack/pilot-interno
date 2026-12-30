import { $, h, put, date } from '/ui.js';
const call = async (u, body) => { const r = await fetch(`/public/${u}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const f = $('form'), show = (x) => { $('.err').textContent = x.message; }, done = (t, p) => put($('.login'), h`<h1>${t}</h1><p>${p}</p>`);
if (location.pathname === '/turnos') {
  call('branches').then((b) => put(f.branch_id, h`${b.map((x) => h`<option value="${x.id}">${x.name}${x.address && ` · ${x.address}`}</option>`)}`)).catch(show);
  const load = async () => { if (!f.date.value) return; try { const s = await call(`slots?branch=${f.branch_id.value}&date=${f.date.value}`); put(f.starts_at, s.length ? h`${s.map((x) => h`<option value="${x}">${x.slice(11)}</option>`)}` : h`<option value="">Sin horarios ese día</option>`); } catch (x) { show(x); } };
  f.date.onchange = load; f.branch_id.onchange = load;
  f.onsubmit = async (e) => { e.preventDefault(); try { const r = await call('appointments', Object.fromEntries(new FormData(f))); done('Turno reservado', `Te esperamos el ${date(r.starts_at)}. Tu código es ${r.code}.`); } catch (x) { show(x); load(); } };
} else {
  const t = location.pathname.split('/')[2];
  put($('.score'), h`${[...Array(11).keys()].map((n) => h`<label><input type="radio" name="score" required value="${n}"><span>${n}</span></label>`)}`);
  call(`surveys/${t}`).then((s) => { if (s.answered) done('¡Gracias!', 'Ya recibimos tu respuesta.'); else $('#hi').textContent = `Hola ${s.name}, contanos cómo te fue con ${s.kind === 'venta' ? 'la compra' : 'el taller'}.`; }).catch((x) => done('Encuesta no disponible', x.message));
  f.onsubmit = async (e) => { e.preventDefault(); const d = new FormData(f); try { await call(`surveys/${t}`, { score: Number(d.get('score')), comment: d.get('comment') }); done('¡Gracias!', 'Recibimos tu respuesta.'); } catch (x) { show(x); } };
}
