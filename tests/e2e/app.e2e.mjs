// Prueba E2E completa de la app en Chrome real con Supabase simulado.
// Uso: npm run test:e2e   (CHROME_PATH=/ruta/a/chrome opcional)
import puppeteer from 'puppeteer-core';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
].filter(Boolean);
const executablePath = CHROME_CANDIDATES.find(p => existsSync(p));
if (!executablePath) {
    console.error('No se encontró Chrome. Define CHROME_PATH.');
    process.exit(1);
}

const mockSource = await readFile(here('./supabase-mock.js'), 'utf8');
const server = await startServer(0);
const BASE = `http://127.0.0.1:${server.address().port}/`;
const SHOTS = here('./screenshots/');
await mkdir(SHOTS, { recursive: true });

const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });

const pageErrors = [];
page.on('pageerror', e => pageErrors.push(e.message));
page.on('console', m => {
    if (m.type() === 'error' && !/favicon|404/.test(m.text())) pageErrors.push('console: ' + m.text());
});
let promptAnswer = '55:00';
page.on('dialog', d => d.type() === 'prompt' ? d.accept(promptAnswer) : d.accept());
page.on('download', () => {});

await page.setRequestInterception(true);
page.on('request', req => {
    if (req.url().includes('@supabase/supabase-js')) {
        return req.respond({ status: 200, contentType: 'text/javascript', body: mockSource });
    }
    req.continue();
});

const results = [];
async function step(name, fn) {
    try {
        await fn();
        results.push({ name, ok: true });
        console.log(`  ✔ ${name}`);
    } catch (err) {
        results.push({ name, ok: false, err: err.message });
        console.log(`  ✘ ${name}\n      ${err.message}`);
        await page.screenshot({ path: `${SHOTS}fail-${results.length}.png` }).catch(() => {});
    }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const visible = (sel) => page.$eval(sel, el => !el.classList.contains('hidden') && el.offsetParent !== null).catch(() => false);
const text = (sel) => page.$eval(sel, el => el.innerText);
const tab = async (id) => { await page.evaluate(t => window.switchTab(t), id); await wait(150); };
const typeInto = async (sel, value) => { await page.click(sel, { clickCount: 3 }); await page.type(sel, String(value)); };
async function fillSet(scopeSel, index, reps, weight) {
    const groups = await page.$$(`${scopeSel} .set-group .main-set`);
    const row = groups[index];
    await row.$eval('.reps-input', (el, v) => { el.value = v; }, reps);
    await row.$eval('.weight-input', (el, v) => { el.value = v; }, weight);
}

const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const today = DAYS[new Date().getDay()];

console.log(`\nE2E sobre ${BASE}\n`);
await page.goto(BASE, { waitUntil: 'networkidle2' });

await step('Carga inicial: muestra modal de acceso sin credenciales precargadas', async () => {
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 8000 });
    const html = await page.content();
    assert(!html.includes('TrackGym2026!'), 'La contraseña del admin sigue en el HTML');
    assert(!html.includes('fillAdminCredentials'), 'El botón de credenciales admin sigue presente');
});

await step('Registro con contraseñas distintas muestra error', async () => {
    await page.evaluate(() => window.appHandler.switchAuthTab('signup'));
    await typeInto('#signupName', 'Atleta Prueba');
    await typeInto('#signupEmail', 'atleta@test.com');
    await typeInto('#signupPassword', 'secreta1');
    await typeInto('#signupConfirmPassword', 'secreta2');
    await page.click('#btnSignupSubmit');
    await wait(200);
    assert(await visible('#signupErrorBox'), 'No apareció el error');
});

await step('Crear cuenta inicia sesión, cierra el modal y muestra el usuario', async () => {
    await typeInto('#signupConfirmPassword', 'secreta1');
    await page.click('#btnSignupSubmit');
    await page.waitForSelector('#authModal.hidden', { timeout: 5000 });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 5000 });
    const nav = await text('#navUserSection');
    assert(nav.includes('Atleta Prueba'), 'El nombre no aparece en la barra: ' + nav);
});

await step('Eventos repetidos de sesión (volver a la pestaña) no recargan datos', async () => {
    const before = await page.evaluate(() => window.__mockCalls.filter(c => c.op === 'select' && c.table === 'gym_sessions').length);
    await page.evaluate(() => window.__mockSimulateRefocus());
    await wait(300);
    const after = await page.evaluate(() => window.__mockCalls.filter(c => c.op === 'select' && c.table === 'gym_sessions').length);
    assert(after === before, `Se recargaron sesiones (${before} → ${after})`);
});

await step('Rutina: añadir ejercicio para hoy', async () => {
    await tab('routine');
    await page.select('#routineDay', today);
    await page.select('#routineMuscle', 'Pecho');
    await typeInto('#routineName', "Press O'Neil Inclinado");
    await page.click('#addRoutineForm button[type=submit]');
    await wait(300);
    const t = await text('#routineDaysContainer');
    assert(t.includes("Press O'Neil Inclinado"), 'El ejercicio no aparece en la rutina');
    const stored = await page.evaluate(() => window.__mockDb.gym_routines[0]?.data?.active?.length);
    assert(stored === 1, 'La rutina no se guardó en la nube');
});

await step('Rutina: editar, archivar y restaurar', async () => {
    const id = await page.evaluate(() => window.__mockDb.gym_routines[0].data.active[0].id);
    await page.evaluate(i => window.appHandler.openEditRoutineModal(i), id);
    await typeInto('#editRoutineName', "Press O'Neil Inclinado");
    await page.evaluate(() => window.saveEditRoutine());
    await wait(200);
    await page.evaluate(i => window.appHandler.archiveRoutineExercise(i), id);
    await wait(200);
    await page.evaluate(() => window.toggleRoutineView('archived'));
    assert((await text('#archivedListContainer')).includes("O'Neil"), 'No aparece en archivados');
    await page.evaluate(i => window.appHandler.restoreRoutineExercise(i), id);
    await wait(200);
    await page.evaluate(() => window.toggleRoutineView('active'));
    assert((await text('#routineDaysContainer')).includes("O'Neil"), 'No se restauró');
});

await step('Registrar: la fecha por defecto es la fecha local de hoy', async () => {
    await tab('add');
    const v = await page.$eval('#inputDate', el => el.value);
    const d = new Date();
    const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    assert(v === expected, `Fecha ${v} ≠ ${expected}`);
});

await step('Registrar: chip de rutina con apóstrofe carga el ejercicio', async () => {
    await page.waitForSelector('#suggestionsList [data-suggest-name]', { timeout: 3000 });
    await page.click('#suggestionsList [data-suggest-name]');
    const name = await page.$eval('#inputName', el => el.value);
    const muscle = await page.$eval('#inputMuscle', el => el.value);
    assert(name === "Press O'Neil Inclinado" && muscle === 'Pecho', `Valores: ${name} / ${muscle}`);
});

await step('Registrar: iniciar entrenamiento, 2 series + drop set, guardar ejercicio', async () => {
    await page.evaluate(() => window.startWorkout());
    await wait(1100);
    assert(await visible('#activeWorkoutPanel'), 'Panel de entrenamiento no visible');
    const timer = await text('#workoutTimerDisplay');
    assert(timer !== '00:00:00', 'El cronómetro no avanza');
    await page.evaluate(() => window.addSetRow());
    await fillSet('#setsContainer', 0, 10, 60);
    await fillSet('#setsContainer', 1, 8, 65);
    const dsBtn = (await page.$$('#setsContainer button[title="Añadir Drop Set"]'))[1];
    await dsBtn.click();
    await page.$eval('#setsContainer .drop-set .reps-input', el => { el.value = 12; });
    await page.$eval('#setsContainer .drop-set .weight-input', el => { el.value = 40; });
    await page.click('#addExerciseForm button[type=submit]');
    await wait(200);
    const list = await text('#activeWorkoutList');
    assert(list.includes('3 series'), 'Lista en curso: ' + list);
});

await step('Descanso: el temporizador cuenta hacia atrás y se detiene', async () => {
    await page.evaluate(() => window.startRestTimer(60));
    await wait(1200);
    const t = await text('#restTimerDisplay');
    assert(t === '00:59' || t === '00:58', 'Temporizador: ' + t);
    await page.evaluate(() => window.stopRestTimer());
    assert((await text('#restTimerDisplay')) === '00:00', 'No se detuvo');
});

await step('Finalizar entrenamiento guarda la sesión en la nube y abre Historial', async () => {
    await page.evaluate(() => window.finishWorkout());
    await wait(400);
    const rows = await page.evaluate(() => window.__mockDb.gym_sessions);
    assert(rows.length === 1 && rows[0].exercises[0].sets.length === 3, 'Sesión en nube: ' + JSON.stringify(rows));
    assert(rows[0].duration, 'La sesión no tiene duración');
    assert(await visible('#history'), 'No se abrió el historial');
    assert((await text('#historyList')).includes("O'Neil"), 'No aparece en historial');
});

await step('Historial: editar ejercicio con drop set NO duplica series (regresión)', async () => {
    const date = await page.evaluate(() => window.__mockDb.gym_sessions[0].date);
    await page.evaluate(d => window.appHandler.openEditExerciseModal(d, 0), date);
    await wait(150);
    const groups = await page.$$eval('#editSetsContainer .set-group', g => g.length);
    assert(groups === 2, 'Grupos en el modal: ' + groups);
    const nested = await page.$$eval('#editSetsContainer .set-group .set-group', g => g.length);
    assert(nested === 0, 'Hay grupos anidados');
    await page.evaluate(() => window.saveEditExercise());
    await wait(300);
    const sets = await page.evaluate(() => window.__mockDb.gym_sessions[0].exercises[0].sets);
    assert(sets.length === 3, 'Series tras guardar: ' + sets.length);
    assert(sets.filter(s => s.isDropSet).length === 1, 'Drop sets duplicados');
});

await step('Registrar tras editar en el historial no falla (regresión .reps-input)', async () => {
    await tab('add');
    await typeInto('#inputName', 'Remo con Barra');
    await page.select('#inputMuscle', 'Espalda');
    await fillSet('#setsContainer', 0, 10, 50);
    await page.click('#addExerciseForm button[type=submit]');
    await wait(200);
    assert((await text('#activeWorkoutList')).includes('Remo con Barra'), 'No se añadió');
    await page.evaluate(() => window.finishWorkout());
    await wait(400);
    const ex = await page.evaluate(() => window.__mockDb.gym_sessions[0].exercises.map(e => e.name));
    assert(ex.includes('Remo con Barra'), 'No se fusionó en la sesión de hoy: ' + ex);
});

await step('Asistente Ghost: nombre parcial encuentra la carga previa y la copia', async () => {
    await tab('add');
    await page.$eval('#inputMuscle', el => { el.value = ''; });
    await typeInto('#inputName', 'press inclin');
    await wait(150);
    assert(await visible('#ghostHistoryCard'), 'No aparece la tarjeta Ghost');
    await page.evaluate(() => window.copyGhostSets());
    const name = await page.$eval('#inputName', el => el.value);
    const weights = await page.$$eval('#setsContainer .main-set .weight-input', els => els.map(e => e.value));
    assert(name === "Press O'Neil Inclinado", 'Nombre: ' + name);
    assert(weights.join(',') === '60,65', 'Pesos copiados: ' + weights);
    const ds = await page.$$eval('#setsContainer .drop-set', e => e.length);
    assert(ds === 1, 'Drop set no copiado');
});

await step('Cancelar entrenamiento vacío', async () => {
    await page.evaluate(() => window.startWorkout());
    await page.evaluate(() => window.finishWorkout());
    await wait(150);
    assert(!(await visible('#activeWorkoutPanel')), 'El panel sigue activo');
});

await step('Dashboard: estadísticas, recuperación, gráficas y cambio de ejercicio', async () => {
    await tab('dashboard');
    assert((await text('#totalSessionsStat')) === '1', 'Sesiones totales');
    const fatigue = await text('#fatigueContainer');
    assert(/Fatigado/i.test(fatigue), 'Mapa de fatiga: ' + fatigue);
    const options = await page.$$eval('#chartExerciseSelect option', o => o.map(x => x.value));
    assert(options.length === 2, 'Opciones de gráfica: ' + options);
    const before = await page.evaluate(() => window.Chart.getChart('progressChart')?.data.datasets[0].data.join());
    await page.select('#chartExerciseSelect', 'Remo con Barra');
    await wait(200);
    const after = await page.evaluate(() => window.Chart.getChart('progressChart')?.data.datasets[0].data.join());
    assert(before !== after, `La gráfica no cambió al elegir otro ejercicio (${before} / ${after})`);
    assert((await text('#suggestionsGrid')).includes('Remo con Barra'), 'Sin sugerencias');
});

await step('Historial: búsqueda y filtro por músculo', async () => {
    await tab('history');
    await page.select('#historyFilterMuscle', 'Espalda');
    await wait(100);
    const t = await text('#historyList');
    assert(t.includes('Remo con Barra') && !t.includes("O'Neil"), 'Filtro incorrecto');
    await page.select('#historyFilterMuscle', '');
    await typeInto('#historySearch', 'zzzz');
    await wait(100);
    assert((await text('#historyList')).includes('No se encontraron'), 'Búsqueda sin resultados');
    await page.$eval('#historySearch', el => { el.value = ''; el.dispatchEvent(new Event('input')); });
});

await step('Historial: editar duración y cambiar fecha', async () => {
    const date = await page.evaluate(() => window.__mockDb.gym_sessions[0].date);
    promptAnswer = '1:05:00';
    await page.evaluate(d => window.appHandler.editDuration(d), date);
    await wait(300);
    assert((await page.evaluate(() => window.__mockDb.gym_sessions[0].duration)) === '1:05:00', 'Duración no guardada');
    await page.evaluate(d => window.appHandler.openEditDateModal(d), date);
    await page.$eval('#editDateInput', el => { el.value = '2026-01-15'; });
    await page.evaluate(() => window.saveEditDate());
    await wait(300);
    const dates = await page.evaluate(() => window.__mockDb.gym_sessions.map(s => s.date));
    assert(dates.length === 1 && dates[0] === '2026-01-15', 'Fechas en nube: ' + dates);
});

await step('Fallo de red al borrar: avisa con toast y no rompe la app', async () => {
    await page.evaluate(() => { window.__mockFailNext = 1; });
    await page.evaluate(() => window.appHandler.deleteExercise('2026-01-15', 1));
    await wait(300);
    const toast = await text('#toast-msg');
    assert(/nube/i.test(toast), 'Toast: ' + toast);
    // Los errores de consola de este paso son esperados (fallo simulado)
    pageErrors.splice(0, pageErrors.length, ...pageErrors.filter(e => !/sincronizar|guardando sesión/i.test(e)));
});

await step('Sin señal al guardar: la sesión queda pendiente y se sube al reabrir la app', async () => {
    const pending = await page.evaluate(() => JSON.parse(localStorage.getItem('hypertrack_pending_sync') || '[]'));
    assert(pending.includes('2026-01-15'), 'No quedó marcada como pendiente: ' + pending);
    const cloudBefore = await page.evaluate(() => window.__mockDb.gym_sessions.find(s => s.date === '2026-01-15').exercises.length);
    assert(cloudBefore === 2, 'La nube debería conservar aún 2 ejercicios');
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 8000 });
    await wait(500);
    const cloudAfter = await page.evaluate(() => window.__mockDb.gym_sessions.find(s => s.date === '2026-01-15').exercises.length);
    assert(cloudAfter === 1, 'La sesión pendiente no se subió al reabrir: ' + cloudAfter);
    const left = await page.evaluate(() => localStorage.getItem('hypertrack_pending_sync'));
    assert(!left, 'La cola de pendientes no se vació');
});

await step('Importar CSV con fechas DD/MM/AAAA', async () => {
    await tab('settings');
    const csv = 'Fecha,Grupo Muscular,Ejercicio,Repeticiones,Peso,Unidad,Es Drop Set\n05/03/2026,Pierna,Sentadilla,8,100,kg,No\n05/03/2026,Pierna,Sentadilla,6,110,kg,No\n';
    const path = SHOTS + 'import.csv';
    await writeFile(path, csv);
    const input = await page.$('#importExcelFile');
    await input.uploadFile(path);
    await page.waitForSelector('#customModal:not(.hidden)', { timeout: 5000 });
    const body = await text('#modalBody');
    assert(body.includes('2 series'), 'Modal: ' + body);
    await page.evaluate(() => window.closeModal());
    const s = await page.evaluate(() => window.__mockDb.gym_sessions.find(x => x.date === '2026-03-05'));
    assert(s && s.exercises[0].sets.length === 2, 'Importación en nube');
});

await step('Exportar historial a Excel', async () => {
    await page.evaluate(() => window.exportExcel());
    await wait(200);
    assert((await text('#toast-msg')).includes('Excel'), 'Sin confirmación de exportación');
});

await step('Vista móvil: barra superior permite cerrar sesión', async () => {
    // Sin isMobile: en Puppeteer cambiarlo recarga la página y reinicia el Supabase simulado
    await page.setViewport({ width: 390, height: 844 });
    await tab('dashboard');
    await wait(200);
    await page.screenshot({ path: SHOTS + 'mobile-dashboard.png', fullPage: false });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert(!overflow, 'Hay scroll horizontal en móvil');
    assert(await page.$('#btnMobileSignOut'), 'No hay botón de cerrar sesión en móvil');
    await page.click('#btnMobileSignOut');
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 5000 });
    assert(await page.$('#btnMobileOpenAuth'), 'No se actualizó la barra móvil');
});

await step('Iniciar sesión de nuevo recupera los datos de la nube', async () => {
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluate(() => window.appHandler.switchAuthTab('login'));
    await typeInto('#loginEmail', 'atleta@test.com');
    await typeInto('#loginPassword', 'mala');
    await page.click('#btnLoginSubmit');
    await wait(300);
    assert((await text('#loginErrorBox')).includes('Credenciales incorrectas'), 'Sin error de credenciales');
    await typeInto('#loginPassword', 'secreta1');
    await page.click('#btnLoginSubmit');
    await page.waitForSelector('#authModal.hidden', { timeout: 5000 });
    await wait(300);
    await tab('dashboard');
    await page.screenshot({ path: SHOTS + 'desktop-dashboard.png' });
    assert((await text('#totalSessionsStat')) === '2', 'Sesiones tras login: ' + (await text('#totalSessionsStat')));
});

await step('Borrar todos los registros', async () => {
    await page.evaluate(() => window.deleteAllRecords());
    await wait(300);
    assert((await page.evaluate(() => window.__mockDb.gym_sessions.length)) === 0, 'Quedan sesiones');
});

await step('Sin errores de JavaScript en toda la prueba', async () => {
    assert(pageErrors.length === 0, pageErrors.join('\n      '));
});

await browser.close();
server.close();

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} pasos correctos`);
process.exit(failed.length ? 1 : 0);
