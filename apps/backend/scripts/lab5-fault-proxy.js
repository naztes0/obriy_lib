import { createServer, request as httpRequest } from 'node:http';

// Test-only, one-shot fault for the next POST /api/v1/loans.
// Start with LAB5_FAULT=drop|delay|http500 and point Vite's BACKEND_URL at port 3001.
const mode = process.env.LAB5_FAULT;
if (!['drop', 'delay', 'http500'].includes(mode)) {
  throw new Error('Set LAB5_FAULT to drop, delay, or http500');
}

const target = new URL(process.env.LAB5_UPSTREAM ?? 'http://127.0.0.1:3000');
if (target.protocol !== 'http:') throw new Error('LAB5_UPSTREAM must use http');
const port = Number(process.env.LAB5_PROXY_PORT ?? 3001);
let faultPending = true;

const server = createServer((incoming, outgoing) => {
  const inject = faultPending && incoming.method === 'POST' && incoming.url === '/api/v1/loans';
  if (inject) faultPending = false;

  if (inject && mode === 'http500') {
    incoming.resume();
    outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
    outgoing.end(JSON.stringify({ error: { code: 'LAB5_TEST_FAULT', message: 'Тестовий збій сервера.' } }));
    console.log('Injected one HTTP 500 before forwarding the issue command.');
    return;
  }

  const upstream = httpRequest({
    hostname: target.hostname,
    port: target.port || 80,
    path: incoming.url,
    method: incoming.method,
    headers: incoming.headers,
  }, (response) => {
    if (inject && mode === 'drop') {
      response.resume();
      response.once('end', () => {
        console.log('Dropped one response after the upstream command completed.');
        outgoing.destroy();
      });
      return;
    }
    if (inject && mode === 'delay') {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', () => {
        console.log('Delaying one completed response for 11 seconds.');
        setTimeout(() => {
          if (outgoing.destroyed) return;
          outgoing.writeHead(response.statusCode, response.headers);
          outgoing.end(Buffer.concat(chunks));
        }, 11_000);
      });
      return;
    }
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });

  upstream.once('error', (error) => {
    console.error('Upstream error:', error.message);
    if (!outgoing.headersSent) outgoing.writeHead(502);
    outgoing.end();
  });
  incoming.pipe(upstream);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Lab 5 fault proxy on http://127.0.0.1:${port}; mode=${mode}; upstream=${target.origin}`);
});
