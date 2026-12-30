# CRM BYD Grupo Jack

CRM propio para concesionario: leads, ventas, stock, administración de entregas y postventa. Node 22, Express y SQLite; sin compilación.

## Probar con datos ficticios

```bash
npm ci
npm run demo
DB_PATH=./data/demo.db COOKIE_SECURE=false npm start
```

Abrí http://localhost:3000. `npm run demo` muestra los usuarios y la contraseña.

## Producción

1. Copiá `.env.example` a `.env` y completá `ADMIN_EMAIL` y `ADMIN_PASSWORD`.
2. `npm ci --omit=dev && npm start`, o `docker build -t crm-jack . && docker run -p 3000:3000 -v crm:/data --env-file .env crm-jack`. Con Docker, `DB_PATH` debe ser `/data/crm.db`.
3. Poné un proxy con HTTPS delante y `TRUST_PROXY=1`.
4. En Configuración cargá sucursales, usuarios, **precios de lista** y reglas de asignación.
5. Programá `npm run backup` a diario y guardá la copia fuera del servidor.

Corre en **un solo proceso** con disco persistente: no sirve en Vercel ni en varias réplicas.

## Módulos

| Área | Incluye |
|---|---|
| Leads | Alta manual, API, CSV y WhatsApp; deduplicación, calificación, reglas y rotación, necesidades, documentos, tablero, historial, motivos de pérdida |
| Ventas | Agenda, test drives sin superposición, tasación, presupuesto con cuotas, tope de descuento |
| Administración | Trámites, cobros en USD/ARS, saldo, entrega, anulación |
| Stock | 0 km, usados y demo; costos ocultos a vendedores; catálogo en `/public/stock.json` |
| Postventa | Turnero web (`/turnos`), órdenes de reparación, encuestas, reclamos |
| Gestión | Reglas automáticas (email, WhatsApp, tarea), ranking, objetivos, reportes, audiencias, 6 roles, auditoría |

No incluye: telefonía IP, publicación en Mercado Libre/Facebook, envío masivo de emails, pasarela de pago, facturación ARCA ni planes de ahorro.

## Integraciones

- **Leads:** `POST /integrations/leads` con `X-API-Key` (se crea en Configuración → Integraciones).
- **WhatsApp Cloud API:** completá las variables `WHATSAPP_*` y apuntá el webhook a `/integrations/whatsapp`. Sin ellas se usa `wa.me`.

- **Email:** completá `SMTP_*`. Sin esas variables, las reglas de email quedan registradas como no ejecutadas.

## Pruebas

```bash
npm test
```
