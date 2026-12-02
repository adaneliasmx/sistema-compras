// Minimal redirect server — Render only
// Redirects ALL requests 301 to Railway (www.erp-cuesto.com)
const http = require('http');

const TARGET = (process.env.REDIRECT_TARGET || 'https://www.erp-cuesto.com').replace(/\/$/, '');
const PORT = process.env.PORT || 10000;

const server = http.createServer((req, res) => {
  // Health check so Render doesn't kill the service
  if (req.url === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  }
  res.writeHead(301, { Location: TARGET + req.url });
  res.end();
});

server.listen(PORT, () => {
  console.log(`Redirect server listening on :${PORT} -> ${TARGET}`);
});
