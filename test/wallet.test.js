import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Wallet, WalletError } from '../src/wallet.js';

function twoAccounts(wallet, aBalance, bBalance = 0) {
  const a = wallet.createAccount().body.id;
  const b = wallet.createAccount().body.id;
  if (aBalance) wallet.deposit(a, aBalance);
  if (bBalance) wallet.deposit(b, bBalance);
  return [a, b];
}

// ---- Core ----

test('a transfer that works moves the money', () => {
  const w = new Wallet();
  const [a, b] = twoAccounts(w, 10_000, 500);
  w.transfer(a, b, 2_500);
  assert.equal(w.getBalance(a).balance, 7_500);
  assert.equal(w.getBalance(b).balance, 3_000);
});

test('a transfer that would go below zero is refused and changes nothing', () => {
  const w = new Wallet();
  const [a, b] = twoAccounts(w, 1_000, 500);
  assert.throws(() => w.transfer(a, b, 1_001), (e) => e instanceof WalletError && e.code === 'insufficient_funds' && e.status === 409);
  assert.equal(w.getBalance(a).balance, 1_000);
  assert.equal(w.getBalance(b).balance, 500);
});

test('bad amounts are rejected', () => {
  const w = new Wallet();
  const [a, b] = twoAccounts(w, 1_000);
  for (const bad of [0, -5, 1.5, '100', null, NaN]) {
    assert.throws(() => w.transfer(a, b, bad), { code: 'invalid_amount' });
    assert.throws(() => w.deposit(a, bad), { code: 'invalid_amount' });
  }
  assert.throws(() => w.transfer(a, a, 10), { code: 'same_account' });
  assert.throws(() => w.transfer(a, 'nope', 10), { code: 'account_not_found' });
});

// ---- Stretches ----

test('idempotency: the same key applies a transfer once; a different request with that key is refused', () => {
  const w = new Wallet();
  const [a, b] = twoAccounts(w, 1_000);
  const idem = { key: 'k1', fingerprint: 'transfer a->b 300' };
  const first = w.transfer(a, b, 300, idem);
  const second = w.transfer(a, b, 300, idem);
  assert.equal(second.replayed, true);
  assert.deepEqual(second.body, first.body);
  assert.equal(w.getBalance(a).balance, 700);
  assert.equal(w.getBalance(b).balance, 300);
  assert.throws(() => w.transfer(a, b, 999, { key: 'k1', fingerprint: 'different' }), { code: 'idempotency_key_reused' });
});

test('data survives a restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-'));
  const path = join(dir, 'w.db');
  try {
    const w1 = new Wallet(path);
    const [a, b] = twoAccounts(w1, 1_000);
    w1.transfer(a, b, 400);
    w1.close();
    const w2 = new Wallet(path);
    assert.equal(w2.getBalance(a).balance, 600);
    assert.equal(w2.getBalance(b).balance, 400);
    w2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent transfers from separate connections: no money appears or disappears', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-'));
  const path = join(dir, 'w.db');
  try {
    const setup = new Wallet(path);
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(setup.createAccount().body.id);
    ids.forEach((id) => setup.deposit(id, 1_000));
    const expectedTotal = 5_000;

    // 6 threads x 300 transfers, amounts big enough that many are refused.
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => {
        const w = new Worker(new URL('../test-support/transfer-worker.js', import.meta.url), {
          workerData: { path, ids, count: 300, seed: i + 1 },
        });
        w.on('message', resolve);
        w.on('error', reject);
      })),
    );

    const ok = results.reduce((n, r) => n + r.ok, 0);
    const refused = results.reduce((n, r) => n + r.refused, 0);
    assert.ok(ok > 0 && refused > 0, `want a mix of outcomes, got ok=${ok} refused=${refused}`);
    assert.equal(setup.totalBalance(), expectedTotal);
    for (const id of ids) assert.ok(setup.getBalance(id).balance >= 0);
    setup.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
