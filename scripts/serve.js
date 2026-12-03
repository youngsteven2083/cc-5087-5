import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const PORT = Number(process.env.PORT ?? 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  try {
    const rawPath = req.url.split('?')[0].split('#')[0];
    let urlPath;
    try {
      urlPath = decodeURIComponent(rawPath);
    } catch {
      res.writeHead(400).end('bad request');
      return;
    }
    const filePath = normalize(join(ROOT, urlPath === '/' ? '/index.html' : urlPath));
    if (filePath !== ROOT && !filePath.startsWith(ROOT + sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    if (err.code === 'ENOENT') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
    } else {
      res.writeHead(500).end(String(err));
    }
  }
});

server.listen(PORT, () => {
  console.log(`rhythm-station running at http://localhost:${PORT}`);
});
