// Worker thread for the concurrency test: its own DB connection, hammering transfers.
import { workerData, parentPort } from 'node:worker_threads';
import { Wallet, WalletError } from '../src/wallet.js';

const { path, ids, count, seed } = workerData;
const wallet = new Wallet(path);
let s = seed;
const rand = (n) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s % n; };

let ok = 0, refused = 0;
for (let i = 0; i < count; i++) {
  const from = ids[rand(ids.length)];
  let to = ids[rand(ids.length)];
  if (to === from) to = ids[(ids.indexOf(from) + 1) % ids.length];
  try {
    wallet.transfer(from, to, 1 + rand(400));
    ok++;
  } catch (e) {
    if (!(e instanceof WalletError && e.code === 'insufficient_funds')) throw e;
    refused++;
  }
}
wallet.close();
parentPort.postMessage({ ok, refused });
