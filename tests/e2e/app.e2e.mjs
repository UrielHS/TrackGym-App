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
    assert(await page.$('#chartExerciseSelect optgroup'), 'Los ejercicios no se agrupan por músculo');
    const muscles = await page.$$eval('#chartMuscleSelect option', o => o.map(x => x.textContent));
    assert(muscles[0].includes('Todos') && muscles.length === 3, 'Filtro por músculo: ' + muscles);
    await page.select('#chartMuscleSelect', 'Espalda');
    await wait(100);
    const backOnly = await page.$$eval('#chartExerciseSelect option', o => o.map(x => x.value));
    assert(backOnly.length === 1 && backOnly[0] === 'Remo con Barra', 'Filtro Espalda: ' + backOnly);
    await page.select('#chartMuscleSelect', '');
    await wait(100);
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

await step('Olvidé mi contraseña: pide correo y solicita el enlace', async () => {
    await page.evaluate(() => { document.getElementById('loginEmail').value = ''; });
    await page.click('#btnForgotPassword');
    assert(await visible('#loginErrorBox'), 'No pidió el correo');
    await typeInto('#loginEmail', 'atleta@test.com');
    await page.click('#btnForgotPassword');
    await page.waitForSelector('#forgotMessage:not(.hidden)', { timeout: 3000 });
    const r = await page.evaluate(() => window.__mockReset);
    assert(r[0] === 'atleta@test.com' && r[1] === BASE, 'Solicitud: ' + r);
});

await step('Cerrar sesión sin señal conserva lo pendiente solo para esa cuenta', async () => {
    const login = async (mail, pass) => {
        await page.evaluate(() => window.appHandler.switchAuthTab('login'));
        await typeInto('#loginEmail', mail);
        await typeInto('#loginPassword', pass);
        await page.click('#btnLoginSubmit');
        await page.waitForSelector('#authModal.hidden', { timeout: 5000 });
        await wait(500);
    };
    const cloud = () => page.evaluate(() => window.__mockDb.gym_sessions.find(s => s.date === '2026-01-15').duration);
    await login('atleta@test.com', 'secreta1');
    const original = await cloud();
    promptAnswer = '33:33';
    await page.evaluate(() => { window.__mockFailNext = 1; window.appHandler.editDuration('2026-01-15'); });
    await wait(300);
    // Se cae también el reintento, y queda un entrenamiento en curso
    await page.evaluate(() => { window.startWorkout(); window.__mockFailNext = 1; return window.appHandler.handleSignOut(); });
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 5000 });
    await wait(200);
    assert((await cloud()) === original, 'No debía haberse subido');
    // Otra cuenta no ve nada de lo pendiente
    await page.evaluate(() => { window.__mockFailNext = 0; window.appHandler.switchAuthTab('signup'); });
    for (const [s, v] of [['#signupName', 'Otra'], ['#signupEmail', 'otra@test.com'], ['#signupPassword', 'secreta2'], ['#signupConfirmPassword', 'secreta2']]) await typeInto(s, v);
    await page.click('#btnSignupSubmit');
    await page.waitForSelector('#authModal.hidden', { timeout: 5000 });
    await wait(500);
    const leak = await page.evaluate(() => [localStorage.getItem('hypertrack_pending_sync'), localStorage.getItem('hypertrack_active_workout'), localStorage.getItem('hypertrack_gymData')].join());
    assert(leak === ',,[]', 'Datos de otra cuenta visibles: ' + leak);
    await page.evaluate(() => window.appHandler.handleSignOut());
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 5000 });
    await login('atleta@test.com', 'secreta1');
    assert((await cloud()) === '33:33', 'No se recuperó lo pendiente: ' + (await cloud()));
    assert(await page.evaluate(() => !!localStorage.getItem('hypertrack_active_workout')), 'Se perdió el entrenamiento en curso');
    await page.evaluate(() => window.finishWorkout());
    await page.evaluate(() => window.appHandler.handleSignOut());
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 5000 });
    pageErrors.splice(0, pageErrors.length, ...pageErrors.filter(e => !/sincronizar|guardando sesión/i.test(e)));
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

await step('Grupo muscular: no se hereda, se respeta el elegido y se puede reclasificar', async () => {
    await tab('add');
    const muscle = () => page.$eval('#inputMuscle', el => el.value);
    await page.click('#suggestionsList [data-suggest-name]');
    assert((await muscle()) === 'Pecho', 'El chip no propuso Pecho');
    await page.evaluate(() => { document.getElementById('setsContainer').innerHTML = ''; window.addSetRow(); });
    await fillSet('#setsContainer', 0, 8, 50);
    await page.click('#addExerciseForm button[type=submit]');
    await wait(200);
    assert((await muscle()) === '', 'El siguiente ejercicio heredó el grupo: ' + (await muscle()));
    await page.select('#inputMuscle', 'Hombro');
    await page.click('#suggestionsList [data-suggest-name]');
    assert((await muscle()) === 'Hombro', 'La rutina pisó el grupo elegido');
    assert(await visible('#muscleHint'), 'No avisó que el grupo no coincide');
    await page.click('#btnUseKnownMuscle');
    assert((await muscle()) === 'Pecho', 'Usar grupo conocido');
    await page.select('#inputMuscle', 'Hombro');
    await page.click('#btnReclassify');
    await wait(400);
    const r = await page.evaluate(() => [window.__mockDb.gym_routines[0].data.active[0].muscle,
        ...window.__mockDb.gym_sessions.flatMap(s => s.exercises).filter(e => e.name.includes('Neil')).map(e => e.muscle)]);
    assert(r.length > 1 && r.every(m => m === 'Hombro'), 'Reclasificación: ' + r);
    assert(!(await visible('#muscleHint')), 'El aviso sigue visible');
});

await step('Historial: se puede corregir el grupo muscular de un registro', async () => {
    await page.evaluate(() => window.finishWorkout());
    await wait(400);
    const todayMuscles = await page.evaluate(() => window.__mockDb.gym_sessions.flatMap(s => s.exercises).filter(e => e.name.includes('Neil')).map(e => e.muscle).join());
    assert(!todayMuscles.includes('Pecho'), 'El entrenamiento en curso conservó el grupo viejo: ' + todayMuscles);
    const date = await page.evaluate(() => window.__mockDb.gym_sessions.find(s => s.exercises.some(e => e.name === 'Sentadilla')).date);
    await page.evaluate(d => window.appHandler.openEditExerciseModal(d, 0), date);
    await page.select('#editExerciseMuscle', 'Espalda');
    await page.evaluate(() => window.saveEditExercise());
    await wait(300);
    const m = await page.evaluate(d => window.__mockDb.gym_sessions.find(s => s.date === d).exercises[0].muscle, date);
    assert(m === 'Espalda', 'Grupo: ' + m);
});

await step('Historial: mover un ejercicio a otro día sin arrastrar el resto', async () => {
    // Un día con dos entrenamientos juntos, como el que se mezcló
    await page.evaluate(() => {
        const s = window.__mockDb.gym_sessions.find(x => x.date === '2026-01-15');
        return window.appHandler.openEditExerciseModal('2026-03-05', 0);
    });
    await page.$eval('#editExerciseDate', el => { el.value = '2026-01-15'; });
    await page.evaluate(() => window.saveEditExercise());
    await wait(400);
    let db = await page.evaluate(() => window.__mockDb.gym_sessions);
    const joined = db.find(s => s.date === '2026-01-15');
    assert(!db.some(s => s.date === '2026-03-05'), 'Quedó el día vacío');
    assert(joined.exercises.length === 2, 'No se juntó: ' + JSON.stringify(joined));
    const moved = joined.exercises[1].name;
    // Separarlo: solo ese ejercicio regresa a su día
    await page.evaluate(() => window.appHandler.openEditExerciseModal('2026-01-15', 1));
    await page.$eval('#editExerciseDate', el => { el.value = '2026-03-05'; });
    await page.evaluate(() => window.saveEditExercise());
    await wait(400);
    db = await page.evaluate(() => window.__mockDb.gym_sessions);
    assert(db.find(s => s.date === '2026-03-05')?.exercises.map(x => x.name).join() === moved, 'Destino: ' + JSON.stringify(db));
    assert(db.find(s => s.date === '2026-01-15').exercises.length === 1, 'Origen no quedó con 1');
});

await step('La fecha de registro se pone al día si la app quedó abierta desde ayer', async () => {
    await page.evaluate(() => {
        const input = document.getElementById('inputDate');
        input.value = '2020-01-01'; // como si la pestaña se hubiera abierto otro día
        window.startWorkout();
    });
    const d = await page.evaluate(() => document.getElementById('inputDate').value);
    const today = await page.evaluate(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; });
    assert(d === today, 'Fecha vieja: ' + d);
    await page.evaluate(() => window.finishWorkout()); // vacío: se cancela (el diálogo se acepta)
    await wait(150);
    // Si el usuario elige otra fecha a propósito, se respeta
    await page.evaluate(() => {
        const input = document.getElementById('inputDate');
        input.value = '2026-01-02';
        input.dispatchEvent(new Event('change'));
        window.startWorkout();
    });
    assert((await page.evaluate(() => document.getElementById('inputDate').value)) === '2026-01-02', 'No respetó la fecha elegida');
    await page.evaluate(() => window.finishWorkout());
    await wait(150);
});

await step('Entrenamiento olvidado abierto desde otro día: se cierra en su día y el nuevo va a hoy', async () => {
    const old = { startTime: Date.now() - 3 * 86400000, date: '2026-01-04', exercises: [{ name: 'Hip thrust', muscle: 'Glúteo', sets: [{ reps: 10, weight: 60, unit: 'kg', isDropSet: false }] }] };
    await page.evaluate(w => localStorage.setItem('hypertrack_active_workout', JSON.stringify(w)), old);
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 8000 });
    await wait(400);
    await tab('add');
    await typeInto('#inputName', 'Remo con Barra');
    await page.select('#inputMuscle', 'Espalda');
    await fillSet('#setsContainer', 0, 8, 55);
    await page.click('#addExerciseForm button[type=submit]');
    await wait(500);
    const db = await page.evaluate(() => window.__mockDb.gym_sessions);
    const closed = db.find(s => s.date === '2026-01-04');
    assert(closed?.exercises.map(e => e.name).join() === 'Hip thrust', 'El olvidado no quedó en su día: ' + JSON.stringify(closed));
    assert(!closed.duration, 'Duración falsa de días: ' + closed.duration);
    const today = await page.evaluate(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; });
    const active = await page.evaluate(() => JSON.parse(localStorage.getItem('hypertrack_active_workout')));
    assert(active.date === today && active.exercises.length === 1 && active.exercises[0].name === 'Remo con Barra', 'El nuevo no empezó hoy: ' + JSON.stringify(active));
    await page.evaluate(() => window.finishWorkout());
    await wait(400);
});

await step('Revisor: detecta, unifica, falla sin perder datos y deshace', async () => {
    await tab('add');
    for (const [n, g] of [['Curl con mancuerna', 'Bicep'], ['curl mancuernas', 'Pecho']]) {
        await typeInto('#inputName', n);
        await page.select('#inputMuscle', g);
        await fillSet('#setsContainer', 0, 10, 12);
        await page.click('#addExerciseForm button[type=submit]');
        await wait(150);
    }
    await page.evaluate(() => window.finishWorkout());
    await wait(400);
    await tab('settings');
    const names = () => page.evaluate(() => window.__mockDb.gym_sessions.flatMap(s => s.exercises).filter(e => /curl/i.test(e.name)).map(e => `${e.name}/${e.muscle}/${e.sets.length}`).join());
    const before = await names();
    const apply = () => page.evaluate(() => {
        const box = [...document.querySelectorAll('article[data-review-keys]')].find(b => /curl/.test(b.dataset.reviewKeys) && JSON.parse(b.dataset.reviewKeys).length === 2);
        box.querySelector('.rv-name').value = 'Curl con mancuerna';
        box.querySelector('.rv-muscle').value = 'Bicep';
        box.querySelector('[data-review-apply]').click();
    });
    await page.evaluate(() => { window.__mockFailNext = 1; });
    await apply();
    await wait(400);
    assert((await names()) === before, 'Un fallo modificó datos');
    pageErrors.splice(0, pageErrors.length, ...pageErrors.filter(e => !/sincronizando sesiones|No se pudo guardar el cambio/i.test(e)));
    await page.screenshot({ path: SHOTS + 'review.png' });
    await apply();
    await wait(400);
    assert((await names()) === 'Curl con mancuerna/Bicep/2', 'Unificado: ' + (await names()));
    await page.click('[data-review-undo]');
    await wait(400);
    assert((await names()) === before, 'Deshacer: ' + (await names()));
});

await step('Superadmin: un usuario normal no lo ve ni puede abrirlo', async () => {
    assert(!(await visible('[data-target="admin"]')), 'Botón visible para usuario normal');
    await tab('admin');
    assert((await text('#adminUsers')).includes('solo para el superadmin'), 'Panel accesible');
});

await step('Buzón: enviar historia de usuario (texto escapado)', async () => {
    await tab('feedback');
    await typeInto('#fbAs', 'atleta');
    await typeInto('#fbWant', '<img src=x onerror=alert(1)> vibración');
    await typeInto('#fbSo', 'no mirar la pantalla');
    await page.click('#btnFeedbackSubmit');
    await wait(300);
    assert((await text('#feedbackList')).includes('<img src=x'), 'No aparece la historia');
    assert(!(await page.$('#feedbackList img')), 'HTML sin escapar');
});

await step('Superadmin: ve usuarios, uso y responde el buzón', async () => {
    await page.evaluate(() => {
        window.__mockDb.admins.push(window.__mockDb.profiles[0].id);
        window.__mockSimulateRefocus(); // persiste el mock
    });
    await page.reload({ waitUntil: 'networkidle2' });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 8000 });
    await wait(500);
    assert(await visible('[data-target="admin"]'), 'El superadmin no ve su pestaña');
    await tab('admin');
    await wait(200);
    // Las cuentas de superadmin (la propia) no cuentan por defecto
    let list = await text('#adminUsers');
    assert(list.includes('otra@test.com') && !list.includes('atleta@test.com'), 'Debía ocultar al superadmin: ' + list);
    assert((await text('#adminStats')).includes('1'), 'Resumen sin filtrar');
    await page.click('#adminShowAdmins');
    await wait(100);
    assert((await text('#adminUsers')).includes('atleta@test.com'), 'No se incluyó al superadmin');
    assert((await text('#adminCount')).includes('2 usuarios'), 'Conteo: ' + (await text('#adminCount')));
    await page.click('[data-admin-filter="nunca"]');
    await wait(100);
    assert((await text('#adminUsers')).includes('Ningún usuario'), 'Filtro por estado');
    await page.click('[data-admin-filter=""]');
    await page.select('#adminSort', 'nombre');
    await wait(100);
    list = await text('#adminUsers');
    assert(list.indexOf('Atleta') < list.indexOf('Otra'), 'Orden por nombre: ' + list);
    await page.click('#adminUsers details summary');
    assert(await page.$('#adminUsers details[open]'), 'No se expande el detalle');
    // Paginación: con 12 usuarios extra se ven 10 y un botón para el resto
    await page.evaluate(() => {
        window.__mockExtraUsers = Array.from({ length: 12 }, (_, i) => ({ id: 'extra-' + i, email: `extra${i}@test.com`, user_metadata: { display_name: 'Extra ' + i } }));
    });
    await tab('dashboard');
    await tab('admin');
    await wait(300);
    assert((await page.$$eval('#adminUsers details', d => d.length)) === 10, 'Primera página: ' + (await page.$$eval('#adminUsers details', d => d.length)));
    await page.click('#adminUsers [data-admin-more]');
    await wait(100);
    assert((await page.$$eval('#adminUsers details', d => d.length)) > 10, 'No cargó más usuarios');
    await page.evaluate(() => { window.__mockExtraUsers = []; });
    // Pestañas: el buzón y el uso no se mezclan con la lista de usuarios
    assert(await page.$('[data-admin-pane="buzon"].hidden'), 'El buzón debía estar en su pestaña');
    assert((await text('#adminTabs')).includes('Buzón'), 'Sin pestañas');
    await page.click('[data-admin-tab="uso"]');
    await wait(100);
    assert(await visible('#adminUsage'), 'No se ve la pestaña Uso');
    assert((await text('#adminUsage')).includes('Guardar entrenamiento'), 'Sin uso: ' + (await text('#adminUsage')));
    assert(!(await visible('#adminUsers')), 'La lista de usuarios seguía visible');
    await page.click('[data-admin-tab="buzon"]');
    await wait(100);
    assert((await text('#adminFeedbackFilters')).includes('Pendientes'), 'Sin filtros del buzón');
    await page.select('#adminFeedback .fb-status', 'hecha');
    await typeInto('#adminFeedback .fb-reply', 'Va en la próxima versión');
    await page.click('#adminFeedback [data-save-feedback]');
    await wait(300);
    assert((await text('#adminFeedback')).includes('No hay nada pendiente'), 'Lo hecho debía salir de Pendientes');
    await page.click('[data-feedback-filter="hecha"]');
    await wait(100);
    assert((await page.$eval('#adminFeedback .fb-reply', el => el.value)) === 'Va en la próxima versión', 'No aparece en Hechas');
    await page.$eval('main', m => { m.scrollTop = 0; });
    await page.screenshot({ path: SHOTS + 'admin.png' });
    await page.setViewport({ width: 390, height: 844 });
    await wait(200);
    const overflow = await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth > m.clientWidth; });
    await page.screenshot({ path: SHOTS + 'admin-mobile.png' });
    assert(!overflow, 'Scroll horizontal en móvil');
    await tab('settings');
    await page.screenshot({ path: SHOTS + 'settings-mobile.png' });
    await tab('feedback');
    await wait(200);
    await page.screenshot({ path: SHOTS + 'feedback-mobile.png' });
    const t = await text('#feedbackList');
    assert(t.includes('Hecha') && t.includes('Va en la próxima versión'), 'El usuario no ve la respuesta: ' + t);
    await page.setViewport({ width: 1280, height: 900 });
});

await step('Invitación por correo: pide crear contraseña y la guarda', async () => {
    await page.goto('about:blank');
    await page.goto(BASE + '#access_token=x&type=invite', { waitUntil: 'networkidle2' });
    await page.waitForSelector('#setPasswordModal:not(.hidden)', { timeout: 8000 });
    await typeInto('#newPassword', 'nueva123');
    await typeInto('#newPasswordConfirm', 'otra1234');
    await page.click('#btnSetPassword');
    await wait(200);
    assert(await visible('#setPasswordError'), 'No validó contraseñas distintas');
    await typeInto('#newPasswordConfirm', 'nueva123');
    await page.click('#btnSetPassword');
    await page.waitForSelector('#setPasswordModal.hidden', { timeout: 5000 });
    const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__mock')).users[0].password);
    assert(saved === 'nueva123', 'No se guardó');
    await page.goto('about:blank');
    await page.goto(BASE, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 8000 });
    assert(!(await visible('#setPasswordModal')), 'Se pide de nuevo sin enlace');
});

await step('Cuenta: cambiar correo y contraseña desde Ajustes', async () => {
    await tab('settings');
    assert(await visible('#accountCard'), 'No se ve la tarjeta de cuenta');
    const before = await text('#accountEmail');
    await typeInto('#newEmail', before);
    await page.click('#btnChangeEmail');
    await wait(200);
    assert((await text('#changeEmailMessage')).includes('ya es tu correo'), 'Aceptó el mismo correo');
    await typeInto('#newEmail', 'otra@test.com');
    await page.click('#btnChangeEmail');
    await wait(300);
    assert((await text('#changeEmailMessage')).includes('ya está registrado'), 'Sin error de correo repetido: ' + (await text('#changeEmailMessage')));
    await typeInto('#newEmail', 'Nuevo@Test.com');
    await page.click('#btnChangeEmail');
    await wait(400);
    assert((await text('#accountEmail')) === 'nuevo@test.com', 'No cambió en Ajustes: ' + (await text('#accountEmail')));
    assert((await text('#navUserSection')).includes('nuevo@test.com'), 'No cambió en el menú');
    assert((await page.evaluate(() => window.__mockEmailRedirect)) === BASE, 'Redirección del enlace');
    await page.click('#btnChangePassword');
    assert(await page.$('#setPasswordModal:not(.hidden)'), 'No abrió el cambio de contraseña');
    assert((await text('#setPasswordTitle')) === 'Cambia tu contraseña', 'Título del modal');
    await page.click('#btnCancelSetPassword');
    assert(await page.$('#setPasswordModal.hidden'), 'No se pudo cancelar');
    await page.click('#btnChangePassword');
    await typeInto('#newPassword', 'cambio99');
    await typeInto('#newPasswordConfirm', 'cambio99');
    await page.click('#btnSetPassword');
    await page.waitForSelector('#setPasswordModal.hidden', { timeout: 5000 });
    const me = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__mock')).users.find(u => u.email === 'nuevo@test.com'));
    assert(me?.password === 'cambio99', 'No se guardó la contraseña nueva');
    await page.goto('about:blank');
    await page.goto(BASE, { waitUntil: 'networkidle2' });
    await page.waitForSelector('#btnNavbarSignOut', { timeout: 8000 });
    assert((await text('#navUserSection')).includes('nuevo@test.com'), 'El correo nuevo no sobrevivió a recargar');
});

await step('Borrar todos los registros', async () => {
    await page.evaluate(() => window.deleteAllRecords());
    await wait(300);
    assert((await page.evaluate(() => window.__mockDb.gym_sessions.length)) === 0, 'Quedan sesiones');
});

await step('Guía y aviso de privacidad: enlazados y publicados', async () => {
    await tab('settings');
    const links = await page.$$eval('#settings a', a => a.map(x => x.getAttribute('href')));
    assert(links.includes('/docs/guia/') && links.includes('/privacidad'), 'Enlaces en Ajustes: ' + links);
    for (const path of ['privacidad', 'docs/guia/', 'docs/guia/Guia-de-usuario-Ferro.pdf']) {
        const status = await page.evaluate(async p => (await fetch(p)).status, BASE + path);
        assert(status === 200, `${path}: ${status}`);
    }
    const guide = await browser.newPage();
    await guide.goto(BASE + 'docs/guia/', { waitUntil: 'networkidle2' });
    // Las imágenes cargan al hacer scroll: se comprueba que cada archivo exista
    const broken = await guide.$$eval('img', async imgs => (await Promise.all(imgs.map(async i => (await fetch(i.src)).ok ? null : i.src))).filter(Boolean));
    await guide.close();
    assert(broken.length === 0, 'Imágenes rotas en la guía: ' + broken);
});

await step('Eliminar cuenta: pide contraseña y confirmación, y borra todo', async () => {
    await tab('settings');
    const me = await page.evaluate(() => JSON.parse(sessionStorage.getItem('__mock')).session.user);
    await page.click('#btnOpenDeleteAccount');
    assert(await page.$('#deleteAccountModal:not(.hidden)'), 'No abrió la ventana');
    await typeInto('#deleteAccountPassword', 'mala');
    await typeInto('#deleteAccountConfirm', 'borrar');
    await page.click('#btnDeleteAccount');
    await wait(200);
    assert((await text('#deleteAccountError')).includes('ELIMINAR'), 'No pidió la palabra exacta');
    await typeInto('#deleteAccountConfirm', 'eliminar');
    await page.click('#btnDeleteAccount');
    await wait(300);
    assert((await text('#deleteAccountError')).includes('contraseña'), 'Aceptó una contraseña mala: ' + (await text('#deleteAccountError')));
    await typeInto('#deleteAccountPassword', 'cambio99');
    await page.click('#btnDeleteAccount');
    await page.waitForSelector('#authModal:not(.hidden)', { timeout: 5000 })
        .catch(async () => { throw new Error('No cerró la sesión: ' + (await text('#deleteAccountError'))); });
    const left = await page.evaluate(id => {
        const m = JSON.parse(sessionStorage.getItem('__mock'));
        return [m.users.some(u => u.id === id), ...['profiles', 'gym_sessions', 'gym_routines', 'feedback'].map(t => m.db[t].some(r => (r.user_id ?? r.id) === id))];
    }, me.id);
    assert(!left.some(Boolean), 'Quedaron datos de la cuenta: ' + left);
    const local = await page.evaluate(() => Object.keys(localStorage).filter(k => /hypertrack_(pending|active)|ferro_unsynced/.test(k) && localStorage.getItem(k) && localStorage.getItem(k) !== '[]'));
    assert(local.length === 0, 'Quedaron datos en el dispositivo: ' + local);
    await page.evaluate(() => window.appHandler.switchAuthTab('login'));
    await typeInto('#loginEmail', me.email);
    await typeInto('#loginPassword', 'cambio99');
    await page.click('#btnLoginSubmit');
    await wait(300);
    assert((await text('#loginErrorBox')).includes('Credenciales incorrectas'), 'La cuenta sigue existiendo');
});

await step('Sin errores de JavaScript en toda la prueba', async () => {
    assert(pageErrors.length === 0, pageErrors.join('\n      '));
});

await browser.close();
server.close();

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} pasos correctos`);
process.exit(failed.length ? 1 : 0);
