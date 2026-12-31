# CRM BYD Grupo Jack

CRM propio para concesionario: leads, ventas, stock, carpeta comercial y entregas. Node 22, Express y SQLite; sin compilación.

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
| Administración | Carpeta comercial (checklist con archivos; Administración aprueba o devuelve), trámites, cobros en USD/ARS, saldo, entrega, anulación |
| Stock | 0 km, usados y demo; costos ocultos a vendedores; planilla Excel diaria; catálogo en `/public/stock.json` |
| Gestión | Reglas automáticas (email, WhatsApp, tarea), ranking, objetivos, reportes, encuestas de entrega, 5 roles, auditoría |

No incluye: telefonía IP, publicación en Mercado Libre/Facebook, envío masivo de emails, pasarela de pago, facturación ARCA ni planes de ahorro.

## Integraciones

- **Leads:** `POST /integrations/leads` con `X-API-Key` (se crea en Configuración → Integraciones).
- **Stock diario:** `POST /integrations/stock?name=archivo.xlsx` con el Excel como cuerpo, `Content-Type: application/octet-stream` y `X-API-Key` con permiso Stock. También a mano en Stock → Actualizar desde Excel. Las unidades se cruzan por chasis; las que faltan pasan a baja, salvo que tengan venta. Si faltara más del 30%, se rechaza y pide confirmación manual.
- **WhatsApp Cloud API:** completá las variables `WHATSAPP_*` y apuntá el webhook a `/integrations/whatsapp`. Sin ellas se usa `wa.me`.

- **Email:** completá `SMTP_*`. Sin esas variables, las reglas de email quedan registradas como no ejecutadas.

## Pruebas

```bash
npm test
```
