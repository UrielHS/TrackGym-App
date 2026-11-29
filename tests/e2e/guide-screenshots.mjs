// Genera las capturas de la guía de usuario (docs/guia/img) con datos de ejemplo.
// Uso: node tests/e2e/guide-screenshots.mjs
import puppeteer from 'puppeteer-core';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const executablePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome']
    .filter(Boolean).find(p => existsSync(p));
const OUT = here('../../docs/guia/img/');
await mkdir(OUT, { recursive: true });

const mock = await readFile(here('./supabase-mock.js'), 'utf8');
const server = await startServer(0);
const BASE = `http://127.0.0.1:${server.address().port}/`;
const browser = await puppeteer.launch({ executablePath, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
await page.setRequestInterception(true);
page.on('request', r => r.url().includes('@supabase/supabase-js')
    ? r.respond({ status: 200, contentType: 'text/javascript', body: mock }) : r.continue());
page.on('dialog', d => d.accept());
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const shot = async (name, full = false) => {
    await wait(500);
    await page.evaluate(() => { const t = document.getElementById('toast'); if (t) t.style.transform = 'translateY(-150%)'; });
    await wait(350);
    await page.screenshot({ path: OUT + name + '.png', fullPage: full });
};
const tab = async (id) => { await page.evaluate(t => window.switchTab(t), id); await wait(300); };

const iso = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const set = (reps, weight, ds = false) => ({ reps, weight, unit: 'kg', isDropSet: ds });
const sessions = [
    [1, '58:20', [['Press de Banca', 'Pecho', [set(8, 80), set(8, 80), set(7, 80), set(12, 60, true)]], ['Press Inclinado Mancuerna', 'Pecho', [set(10, 30), set(9, 30)]], ['Extensión de Tríceps', 'Tricep', [set(12, 25), set(12, 25)]]]],
    [3, '1:04:10', [['Sentadilla', 'Pierna', [set(6, 110), set(6, 110), set(5, 110)]], ['Prensa', 'Pierna', [set(12, 200), set(10, 200)]]]],
    [4, '52:45', [['Remo con Barra', 'Espalda', [set(10, 70), set(10, 70), set(9, 70)]], ['Curl Bíceps', 'Bicep', [set(10, 14), set(9, 14), set(15, 10, true)]]]],
    [8, '55:00', [['Press de Banca', 'Pecho', [set(8, 77.5), set(8, 77.5), set(6, 77.5)]], ['Press Militar', 'Hombro', [set(8, 45), set(7, 45)]]]],
    [15, '57:30', [['Press de Banca', 'Pecho', [set(8, 75), set(7, 75), set(7, 75)]]]],
    [22, '50:10', [['Press de Banca', 'Pecho', [set(7, 72.5), set(7, 72.5)]]]],
    [29, '49:00', [['Press de Banca', 'Pecho', [set(8, 70), set(8, 70)]]]]
].map(([n, duration, ex]) => ({ date: iso(n), duration, exercises: ex.map(([name, muscle, sets]) => ({ name, muscle, sets })) }));
const DAYS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const todayName = DAYS[new Date().getDay()];
const routine = { active: [
    { id: 'r1', day: todayName, muscle: 'Pecho', name: 'Press de Banca' },
    { id: 'r2', day: todayName, muscle: 'Pecho', name: 'Press Inclinado Mancuerna' },
    { id: 'r3', day: todayName, muscle: 'Tricep', name: 'Extensión de Tríceps' },
    { id: 'r4', day: 'Martes', muscle: 'Espalda', name: 'Remo con Barra' },
    { id: 'r5', day: 'Martes', muscle: 'Bicep', name: 'Curl Bíceps' },
    { id: 'r6', day: 'Jueves', muscle: 'Pierna', name: 'Sentadilla' },
    { id: 'r7', day: 'Jueves', muscle: 'Pierna', name: 'Prensa' },
    { id: 'r8', day: 'Viernes', muscle: 'Hombro', name: 'Press Militar' }
].filter((r, i, a) => a.findIndex(x => x.day === r.day && x.name === r.name) === i), archived: [] };

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('#authModal:not(.hidden)');
await shot('01-acceso');

// Crear usuario, sembrar datos e iniciar sesión por la interfaz
await page.evaluate(async (sessions, routine) => {
    const c = window.supabase.createClient();
    const { data } = await c.auth.signUp({ email: 'ana@ejemplo.com', password: 'secreta1', options: { data: { display_name: 'Ana' } } });
    await c.auth.signOut();
    const uid = data.user.id;
    sessions.forEach(s => window.__mockDb.gym_sessions.push({ user_id: uid, ...s }));
    window.__mockDb.gym_routines.push({ id: 'my_routine', user_id: uid, data: routine });
}, sessions, routine);
await wait(300);
await page.evaluate(() => window.appHandler.openAuthModal('login'));
await page.type('#loginEmail', 'ana@ejemplo.com');
await page.type('#loginPassword', 'secreta1');
await page.click('#btnLoginSubmit');
await page.waitForSelector('#authModal.hidden');
await wait(600);

await tab('dashboard');
await page.select('#chartExerciseSelect', 'Press de Banca');
await shot('02-dashboard');
await page.evaluate(() => document.querySelector('main').scrollTo(0, document.getElementById('progressChart').closest('.glass-card').offsetTop - 20));
await shot('03-graficas');
await page.evaluate(() => document.querySelector('main').scrollTo(0, document.getElementById('suggestionsGrid').offsetTop - 120));
await shot('04-sugerencias');
await page.evaluate(() => document.querySelector('main').scrollTo(0, 0));

await tab('routine');
await shot('05-rutina');

await tab('add');
await page.evaluate(() => window.startWorkout());
await page.evaluate(() => window.startRestTimer(120));
await page.click('#suggestionsList [data-suggest-name]');
await shot('06-registrar');
await page.evaluate(() => document.querySelector('main').scrollTo(0, document.getElementById('ghostHistoryCard').offsetTop - 80));
await page.evaluate(() => window.copyGhostSets());
await shot('07-ghost');

await page.evaluate(() => { window.stopRestTimer(); });
await tab('history');
await shot('08-historial');

await tab('settings');
await shot('09-ajustes');

await page.setViewport({ width: 1366, height: 900, deviceScaleFactor: 1.5 });
await tab('dashboard');
await page.evaluate(() => document.querySelector('main').scrollTo(0, 0));
await shot('10-escritorio');

await browser.close();
server.close();
console.log('Capturas en', OUT);
