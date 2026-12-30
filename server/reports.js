import { now, today } from './db.js';
import { fail } from './auth.js';
import { scopeOf, can } from './resources.js';

const day = (v, dflt) => (/^\d{4}-\d\d-\d\d$/.test(v || '') ? v : dflt);

export function report(db, u, q) {
  if (!can(u, 'leads')) fail(403, 'No tenés permiso');
  const from = day(q.from, `${today().slice(0, 8)}01`), to = `${day(q.to, today())}T99`;
  const L = scopeOf(u, 'leads'), S = scopeOf(u, 'sales'), a = [from, to];
  const by = (col, join) => db.all(`SELECT COALESCE(${col},'Sin dato') name,COUNT(*) leads,SUM(t.status='ganado') won,SUM(t.status='perdido') lost,SUM(COALESCE(t.quality,'')='buena') good,SUM(COALESCE(t.quality,'')='mala') bad FROM leads t ${join} WHERE t.created_at BETWEEN ? AND ? AND ${L} GROUP BY 1 ORDER BY 2 DESC`, ...a);
  const count = (sql) => db.get(`SELECT COUNT(*) n FROM leads t WHERE t.created_at BETWEEN ? AND ? AND ${L} AND ${sql}`, ...a).n;
  const visited = (kind) => `EXISTS(SELECT 1 FROM ${kind} WHERE x.lead_id=t.id)`;
  return {
    from, to: to.slice(0, 10),
    funnel: [
      { name: 'Leads', n: count('1=1') }, { name: 'Contactados', n: count('t.first_contact_at IS NOT NULL') },
      { name: 'Test drive', n: count(`EXISTS(SELECT 1 FROM tasks x WHERE x.lead_id=t.id AND x.kind='test_drive')`) },
      { name: 'Presupuestados', n: count(visited('quotes x')) }, { name: 'Ganados', n: count(`t.status='ganado'`) },
    ],
    response_minutes: db.get(`SELECT ROUND(AVG((julianday(first_contact_at)-julianday(created_at))*1440)) n FROM leads t WHERE created_at BETWEEN ? AND ? AND first_contact_at IS NOT NULL AND ${L}`, ...a).n,
    by_source: by('s.name', 'LEFT JOIN sources s ON s.id=t.source_id'),
    by_model: by('m.name', 'LEFT JOIN models m ON m.id=t.model_id'),
    by_seller: by('us.name', 'LEFT JOIN users us ON us.id=t.user_id'),
    losses: db.all(`SELECT r.name,COUNT(*) n FROM leads t JOIN loss_reasons r ON r.id=t.loss_reason_id WHERE t.status='perdido' AND t.closed_at BETWEEN ? AND ? AND ${L} GROUP BY 1 ORDER BY 2 DESC`, ...a),
    sales: db.all(`SELECT t.currency,COUNT(*) n,SUM(t.price) amount FROM sales t WHERE t.status<>'anulada' AND t.created_at BETWEEN ? AND ? AND ${S} GROUP BY 1`, ...a),
    sales_by_month: db.all(`SELECT substr(t.created_at,1,7) name,COUNT(*) n FROM sales t WHERE t.status<>'anulada' AND ${S} GROUP BY 1 ORDER BY 1 DESC LIMIT 12`).reverse(),
  };
}

export function dashboard(db, u) {
  const out = { tasks: {}, goals: [] };
  const T = scopeOf(u, 'tasks'), n = (sql, ...p) => db.get(sql, ...p).n;
  out.tasks.overdue = n(`SELECT COUNT(*) n FROM tasks t WHERE done_at IS NULL AND due_at<? AND ${T}`, now().slice(0, 16));
  out.tasks.today = n(`SELECT COUNT(*) n FROM tasks t WHERE done_at IS NULL AND due_at LIKE ? AND ${T}`, `${today()}%`);
  if (can(u, 'leads')) {
    const L = scopeOf(u, 'leads'), month = today().slice(0, 7);
    out.leads = {
      open: n(`SELECT COUNT(*) n FROM leads t WHERE status NOT IN ('ganado','perdido') AND ${L}`),
      uncontacted: n(`SELECT COUNT(*) n FROM leads t WHERE status NOT IN ('ganado','perdido') AND first_contact_at IS NULL AND ${L}`),
      unassigned: n(`SELECT COUNT(*) n FROM leads t WHERE status NOT IN ('ganado','perdido') AND user_id IS NULL AND ${L}`),
      month: n(`SELECT COUNT(*) n FROM leads t WHERE created_at LIKE ? AND ${L}`, `${month}%`),
    };
    out.portfolio = db.all(`SELECT temperature name,COUNT(*) n FROM leads t WHERE status NOT IN ('ganado','perdido') AND ${L} GROUP BY 1 ORDER BY 2 DESC`);
    // El ranking es visible para todo el equipo comercial, como referencia compartida.
    out.ranking = db.all(`SELECT us.name,COUNT(*) n FROM sales s JOIN users us ON us.id=s.user_id WHERE s.status<>'anulada' AND s.created_at LIKE ? ${['supervisor', 'vendedor'].includes(u.role) ? `AND s.branch_id=${Number(u.branch_id) || 0}` : ''} GROUP BY us.id ORDER BY 2 DESC,1 LIMIT 10`, `${month}%`);
    out.goals = db.all(`SELECT us.name,t.target,(SELECT COUNT(*) FROM sales s WHERE s.user_id=t.user_id AND s.status<>'anulada' AND s.created_at LIKE t.month||'%') done FROM goals t JOIN users us ON us.id=t.user_id WHERE t.month=? AND ${scopeOf(u, 'goals')} ORDER BY us.name`, month);
  }
  if (can(u, 'sales')) out.sales = {
    active: n(`SELECT COUNT(*) n FROM sales t WHERE status='activa' AND ${scopeOf(u, 'sales')}`),
    month: n(`SELECT COUNT(*) n FROM sales t WHERE status<>'anulada' AND created_at LIKE ? AND ${scopeOf(u, 'sales')}`, `${today().slice(0, 7)}%`),
  };
  if (can(u, 'work_orders')) out.shop = {
    today: n(`SELECT COUNT(*) n FROM appointments WHERE starts_at LIKE ? AND status<>'cancelado'`, `${today()}%`),
    open: n(`SELECT COUNT(*) n FROM work_orders WHERE status<>'entregado'`), claims: n(`SELECT COUNT(*) n FROM claims WHERE status<>'resuelto'`),
  };
  return out;
}

export function audience(db, u, q) {
  if (!['admin', 'gerente', 'supervisor'].includes(u.role)) fail(403, 'No tenés permiso');
  const w = ['c.marketing_opt_out=0', scopeOf(u, 'leads')], a = [];
  for (const k of ['status', 'model_id', 'source_id', 'loss_reason_id']) if (q[k]) { w.push(`t.${k}=?`); a.push(String(q[k])); }
  if (Number(q.idle_days) > 0) { w.push('t.updated_at<?'); a.push(now(-Number(q.idle_days) * 864e5)); }
  return db.all(`SELECT c.id,c.name contact,c.phone,c.email,m.name model,us.name seller,MAX(t.id) lead_id,t.status FROM leads t JOIN contacts c ON c.id=t.contact_id LEFT JOIN models m ON m.id=t.model_id LEFT JOIN users us ON us.id=t.user_id WHERE ${w.join(' AND ')} GROUP BY c.id ORDER BY c.name LIMIT 5000`, ...a);
}
