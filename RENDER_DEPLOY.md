# Guía de Despliegue en Render (Node.js + PostgreSQL)

Este proyecto está listo para desplegarse en **Render** con un solo clic mediante [`render.yaml`](render.yaml), conservando además el respaldo PHP/MySQL en `api/` y `database/` por si algún día se requiere hosting compartido.

## Arquitectura creada en Render
1. **`valeria-nutricion-web`** — Static Site (página pública, portal de pacientes y panel de la nutrióloga).
2. **`valeria-nutricion-api`** — Web Service Starter en Node.js / Express (Mercado Pago Checkout Pro, bloqueos temporales de 15 min, autenticación JWT, agenda, cuestionarios, expedientes y encuestas).
3. **`valeria-nutricion-db`** — Base de datos PostgreSQL administrada (crea automáticamente las 11 tablas de `backend/sql/schema.pg.sql` al arrancar la API).
4. **`valeria-nutricion-cron`** — Cron Job cada 30 minutos para enviar recordatorios automáticos 24 h y 2 h antes de cada cita.

---

## Pasos para desplegar (5 pasos)

### Paso 1. Crear el Blueprint en Render
1. Entra a https://dashboard.render.com e inicia sesión con GitHub.
2. Haz clic en **New + → Blueprint**.
3. Selecciona el repositorio `LTCBlackjack/valeria-nutricion-web`.
4. Render leerá automáticamente `render.yaml` y te pedirá las variables marcadas con `sync: false`.

### Paso 2. Configurar variables secretas
Llena estas variables en `valeria-nutricion-api` (y las de correo/URL en `valeria-nutricion-cron`):
- `SITE_URL`: URL del sitio público (ej. `https://valeria-nutricion-web.onrender.com` o tu dominio final `https://tudominio.com`).
- `CORS_ORIGIN`: orígenes permitidos separados por coma (ej. `https://tudominio.com,https://valeria-nutricion-web.onrender.com`).
- `ADMIN_INITIAL_PASSWORD`: contraseña segura inicial de la nutrióloga *(luego puede cambiarla dentro del panel)*.
- `MP_ACCESS_TOKEN` y `MP_PUBLIC_KEY`: credenciales de producción de **Mercado Pago Developers**.
- **Envío de correos** *(Render no incluye buzón de correo)*:
  - Opción recomendada: `RESEND_API_KEY` (crear cuenta gratis en Resend y verificar tu dominio).
  - Opción alterna: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`.
- `SENDER_EMAIL`: remitente verificado (ej. `citas@tudominio.com`).

> Nota: `DATABASE_URL` y `JWT_SECRET` se generan y conectan solos gracias a `render.yaml`.

### Paso 3. Conectar el Frontend con la API
Una vez desplegado `valeria-nutricion-api`, copia su URL pública (ej. `https://valeria-nutricion-api.onrender.com`) y escríbela en la línea principal de [`js/api-config.js`](js/api-config.js):

```js
window.VDT_API_BASE = window.VDT_API_BASE || 'https://valeria-nutricion-api.onrender.com';
```

Sube ese cambio a `main` en GitHub; Render actualizará el Static Site automáticamente en ~1 minuto.

### Paso 4. Verificar la conexión
1. Abre `https://TU-API.onrender.com/api/health` → debe responder `{"ok":true,"status":"healthy","db":"connected"}`.
2. Abre la página pública → los horarios, especialidades y reservas ya leerán y escribirán en PostgreSQL.
3. En Mercado Pago Developers, confirma que la URL del webhook apunte a `https://TU-API.onrender.com/api/webhooks/mercadopago`.

### Paso 5. Dominio personalizado (cuando esté listo)
En `valeria-nutricion-web` → **Settings → Custom Domains**, agrega el dominio final (`tudominio.com` / `www.tudominio.com`), apunta los registros DNS que indica Render y actualiza `SITE_URL` y `CORS_ORIGIN`.

---

## Modo vista previa en GitHub Pages
Mientras `window.VDT_API_BASE` permanezca vacío (`''`), el sitio funciona en modo vista previa estática usando `localStorage` sin errores. En cuanto se configura la URL de la API en Render, todas las vistas trabajan 100% contra PostgreSQL.
