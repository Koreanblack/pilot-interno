import { $, h, put } from '/ui.js';
const call = async (u, body) => { const r = await fetch(`/public/${u}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const f = $('form'), show = (x) => { $('.err').textContent = x.message; }, done = (t, p) => put($('.login'), h`<h1>${t}</h1><p>${p}</p>`);
{
  const t = location.pathname.split('/')[2];
  put($('.score'), h`${[...Array(11).keys()].map((n) => h`<label><input type="radio" name="score" required value="${n}"><span>${n}</span></label>`)}`);
  call(`surveys/${t}`).then((s) => { if (s.answered) done('¡Gracias!', 'Ya recibimos tu respuesta.'); else $('#hi').textContent = `Hola ${s.name}, contanos cómo te fue con la compra.`; }).catch((x) => done('Encuesta no disponible', x.message));
  f.onsubmit = async (e) => { e.preventDefault(); const d = new FormData(f); try { await call(`surveys/${t}`, { score: Number(d.get('score')), comment: d.get('comment') }); done('¡Gracias!', 'Recibimos tu respuesta.'); } catch (x) { show(x); } };
}
