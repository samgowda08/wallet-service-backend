import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Wallet, WalletError } from './wallet.js';

const INDEX_HTML = readFileSync(new URL('./index.html', import.meta.url));

export function createApp(wallet) {
  return createServer(async (req, res) => {
    const send = (status, body, extra = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...extra });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean);

      if (req.method === 'GET' && parts.length === 0) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(INDEX_HTML);
      }

      let raw = '';
      for await (const chunk of req) raw += chunk;
      let json = {};
      if (raw) {
        try { json = JSON.parse(raw); } catch { throw new WalletError(400, 'invalid_json', 'body must be JSON'); }
      }

      const key = req.headers['idempotency-key'];
      const idem = req.method === 'POST' && key
        ? { key, fingerprint: createHash('sha256').update(`${req.method} ${url.pathname}\n${raw}`).digest('hex') }
        : undefined;

      let result;
      if (req.method === 'POST' && parts.length === 1 && parts[0] === 'accounts') {
        result = wallet.createAccount(idem);
      } else if (req.method === 'POST' && parts.length === 3 && parts[0] === 'accounts' && parts[2] === 'deposit') {
        result = wallet.deposit(parts[1], json.amount, idem);
      } else if (req.method === 'POST' && parts.length === 1 && parts[0] === 'transfers') {
        result = wallet.transfer(json.from, json.to, json.amount, idem);
      } else if (req.method === 'GET' && parts.length === 2 && parts[0] === 'accounts') {
        result = { status: 200, body: wallet.getBalance(parts[1]) };
      } else {
        throw new WalletError(404, 'not_found', 'no such route');
      }
      send(result.status, result.body, result.replayed ? { 'idempotent-replayed': 'true' } : {});
    } catch (err) {
      if (err instanceof WalletError) return send(err.status, { error: err.code, message: err.message });
      console.error(err);
      send(500, { error: 'internal_error' });
    }
  });
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('server.js')) {
  const port = Number(process.env.PORT ?? 3201);
  const wallet = new Wallet(process.env.DB_PATH ?? 'wallet.db');
  createApp(wallet).listen(port, () => console.log(`wallet listening on http://localhost:${port}`));
}
