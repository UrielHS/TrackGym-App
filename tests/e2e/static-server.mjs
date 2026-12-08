// Servidor estático mínimo para desarrollo local y pruebas E2E (sin dependencias).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.json': 'application/json',
    '.webmanifest': 'application/manifest+json'
};

export function startServer(port = 0) {
    const server = http.createServer(async (req, res) => {
        const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (urlPath.startsWith('/api/')) {
            res.writeHead(404);
            return res.end();
        }
        // Como Vercel con cleanUrls: /privacidad → privacidad.html, /docs/guia/ → docs/guia/index.html
        let path = urlPath.endsWith('/') ? urlPath + 'index.html' : urlPath;
        if (!extname(path)) path += '.html';
        const rel = normalize(path);
        const file = join(ROOT, rel);
        if (!file.startsWith(ROOT)) {
            res.writeHead(403);
            return res.end();
        }
        try {
            const body = await readFile(file);
            res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
            res.end(body);
        } catch {
            res.writeHead(404);
            res.end('Not found');
        }
    });
    return new Promise(r => server.listen(port, '127.0.0.1', () => r(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    const port = Number(process.env.PORT) || 5173;
    startServer(port).then(() => console.log(`Servidor local en http://127.0.0.1:${port}`));
}
