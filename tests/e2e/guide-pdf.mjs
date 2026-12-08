// Genera docs/guia/Guia-de-usuario-Ferro.pdf a partir de docs/guia/index.html
// Uso: node tests/e2e/guide-pdf.mjs
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';

const executablePath = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome']
    .filter(Boolean).find(p => existsSync(p));
const OUT = fileURLToPath(new URL('../../docs/guia/Guia-de-usuario-Ferro.pdf', import.meta.url));

const server = await startServer(0);
const browser = await puppeteer.launch({ executablePath, headless: true });
const page = await browser.newPage();
await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
await page.setViewport({ width: 1100, height: 1400 });
await page.goto(`http://127.0.0.1:${server.address().port}/docs/guia/index.html`, { waitUntil: 'networkidle0' });

await page.evaluate(async () => {
    // Todo visible en papel: respuestas abiertas, imágenes cargadas
    document.querySelectorAll('details').forEach(d => { d.open = true; });
    document.querySelectorAll('img[loading="lazy"]').forEach(img => img.removeAttribute('loading'));
    await Promise.all([...document.images].map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r; })));
    await document.fonts.ready;
});
await page.addStyleTag({ content: `
    @page { size: A4; margin: 14mm 12mm; }
    html { scroll-behavior: auto; }
    nav.toc { display: none !important; }
    .layout { display: block !important; padding-block: 1rem !important; }
    .hero { grid-template-columns: minmax(0,1.3fr) minmax(0,.7fr) !important; padding-block: 1.5rem 2rem !important; }
    .split { grid-template-columns: minmax(0,1fr) 13rem !important; }
    .split.two { grid-template-columns: minmax(0,1fr) minmax(0,1fr) !important; }
    .topic { break-inside: auto; padding-block: 1.75rem !important; }
    .topic > header, .note, .phone, .st, tr, figure, ol.steps > li { break-inside: avoid; }
    h2, h3 { break-after: avoid; }
    .desk { break-before: page; }
    #empezar, #datos, #preguntas { break-before: page; }
    #empezar { padding-top: 0 !important; }
    .hero { min-height: 215mm; align-content: center; border-bottom: 0 !important; }
`});

await page.pdf({ path: OUT, format: 'A4', printBackground: true, preferCSSPageSize: true });
await browser.close();
server.close();
console.log('PDF en', OUT);
