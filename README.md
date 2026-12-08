# Ferro (antes TrackGym)

Registro de entrenamiento de fuerza: rutinas semanales, series y drop sets, cronómetro de sesión y de descanso, 1RM estimado (Epley), volumen semanal por grupo muscular, mapa de recuperación de 72 h y sugerencias de sobrecarga progresiva.

Vanilla JS con ES Modules, Supabase (Auth + Postgres con Row Level Security) y despliegue estático en Vercel.

- Guía de usuario: [`docs/guia/index.html`](docs/guia/index.html) (también en PDF: [`docs/guia/Guia-de-usuario-Ferro.pdf`](docs/guia/Guia-de-usuario-Ferro.pdf))
- Propuesta de marca: [`docs/marca/index.html`](docs/marca/index.html)
- Recursos de marca: [`assets/brand/`](assets/brand/)

## Estructura

```text
index.html                 Interfaz (Tailwind CDN con los tokens de marca, Phosphor Icons, Chart.js, SheetJS)
manifest.webmanifest       App instalable (nombre, colores, íconos)
vercel.json                Cabeceras de seguridad
api/config.js              Función serverless /api/config: expone SUPABASE_URL y SUPABASE_ANON_KEY
src/app.js                 Estado, eventos, sesión de entrenamiento, sincronización con la nube
src/config/                Variables de entorno y cliente Supabase
src/services/              Auth y CRUD de sesiones/rutina, importación y exportación de Excel
src/modules/analytics.js   1RM, volumen, recuperación y sugerencias
src/modules/ui.js          Renderizado, gráficas y toasts
src/utils/sanitize.js      Escape de HTML y validación de entradas
supabase/                  Migración SQL con RLS y script de cuenta inicial
tests/unit/                Pruebas de la lógica (node:test)
tests/e2e/                 Prueba de la app completa en Chrome con Supabase simulado
```

## Desarrollo local

```bash
npm install          # solo instala puppeteer-core para las pruebas E2E
npm run serve        # http://127.0.0.1:5173
npm test             # pruebas unitarias
npm run test:e2e     # recorre la app completa en Chrome (CHROME_PATH opcional)
node tests/e2e/guide-screenshots.mjs   # regenera las capturas de la guía
node tests/e2e/guide-pdf.mjs           # regenera el PDF de la guía
```

La prueba E2E sustituye el CDN de supabase-js por un cliente en memoria (`tests/e2e/supabase-mock.js`), así que no toca tu base de datos.

## Supabase

1. En el SQL Editor ejecuta [`supabase/migration.sql`](supabase/migration.sql) (tablas, RLS y trigger de perfiles).
2. Crea tu cuenta desde la app o en Authentication > Users.
3. Para enlazar datos históricos sin dueño, pon tu UUID en `TARGET_USER_ID` al final de la migración y ejecuta ese bloque.

[`supabase/seed_admin_account.sql`](supabase/seed_admin_account.sql) crea una cuenta con contraseña escrita en el propio script. Si ya lo ejecutaste, **cambia esa contraseña** en Supabase: estuvo publicada en el repositorio y en la app.

### Superadmin, buzón y cierre de acceso anónimo

1. Vuelve a ejecutar `supabase/migration.sql` (la versión anterior fallaba por un error de sintaxis) y después [`supabase/admin_y_buzon.sql`](supabase/admin_y_buzon.sql). Elimina políticas antiguas permisivas, recrea "cada quien lo suyo" y agrega métricas de uso y buzón. La app funciona sin él, pero sin esas secciones.
2. Pon tu correo en [`supabase/hacer_superadmin.sql`](supabase/hacer_superadmin.sql) y ejecútalo.
3. Vuelve a abrir la app: aparece **Superadmin** (en el celular, dentro de Ajustes).

El rol vive en `app_admins`, sin escritura desde la app. El superadmin ve correo, actividad y conteos; no pesos ni notas.

### Eliminar cuenta y aviso de privacidad

- Ejecuta una vez [`supabase/borrar_cuenta.sql`](supabase/borrar_cuenta.sql). Crea `delete_my_account()`, que solo borra la cuenta de quien la llama. Sin ese script, el botón **Ajustes → Eliminar mi cuenta** avisa que la función aún no está activa.
- [`privacidad.html`](privacidad.html) se publica en `/privacidad`. **Antes de publicarlo, llena los datos marcados entre corchetes**: responsable, domicilio y correo de contacto.
- La guía se publica en `/docs/guia/` y se enlaza desde el registro, Ajustes y el menú de escritorio.

### Cambiar correo y contraseña

En **Ajustes → Tu cuenta** cada usuario puede cambiar su correo y su contraseña. Ejecuta una vez [`supabase/correo_perfil.sql`](supabase/correo_perfil.sql) para que el perfil guarde el correo nuevo.

- Con **Confirm email** apagado, el correo cambia al momento.
- Con **Confirm email** encendido, Supabase manda un enlace al correo nuevo y el cambio se aplica al abrirlo. Si además está activo **Secure email change**, también pide confirmar desde el correo anterior.

## Vercel

1. Importa el repositorio en Vercel.
2. Variables de entorno: `SUPABASE_URL` y `SUPABASE_ANON_KEY` (nunca la `service_role`).
3. Deploy. `vercel.json` ya no usa `routes`, que Vercel no permite combinar con `headers` ni `cleanUrls`.

## Seguridad

- RLS en `profiles`, `gym_sessions`, `gym_routines` y `workout_logs`: cada usuario solo lee y escribe sus filas (`auth.uid() = user_id`).
- El cliente solo usa la clave pública `anon`.
- Todo texto libre se escapa antes de insertarse en el DOM.
- La importación valida extensión, tamaño (10 MB), columnas y rangos numéricos.
