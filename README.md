# Wallet service

Accounts hold a balance in **paise** (integers only). Money moves between them. A balance can never go below zero.

**Run it:** `npm start` (Node 22.13+, no dependencies; data is kept in `wallet.db`). **Test it:** `npm test`.
Run from the project root. On Windows PowerShell, if `npm` is blocked by the execution policy, use `npm.cmd start` or `node src/server.js`. Set `PORT` (default 3000) and `DB_PATH` (default `wallet.db`) to change either.

## API

| Request | Result |
|---|---|
| `POST /accounts` | `201 {id, balance: 0}` |
| `POST /accounts/:id/deposit` `{"amount": 10000}` | `200 {id, balance}` |
| `POST /transfers` `{"from", "to", "amount"}` | `200 {from, to, amount}` / `409 insufficient_funds` |
| `GET /accounts/:id` | `200 {id, balance}` |

Errors are `{error, message}` with 400 (bad amount, same account), 404 (unknown account), 409 (insufficient funds), 422 (idempotency key reused for a different request).

Send an `Idempotency-Key` header on any POST: a repeat with the same key and body returns the original response (with `idempotent-replayed: true`) and has no further effect.

```
curl -X POST localhost:3000/accounts
curl -X POST localhost:3000/accounts/<id>/deposit -d '{"amount":10000}'
curl -X POST localhost:3000/transfers -H 'Idempotency-Key: abc' -d '{"from":"<a>","to":"<b>","amount":2500}'
```

## How it stays correct

- **Overdraft check is inside the UPDATE** (`... WHERE balance >= ?`), so it cannot go stale between "check" and "write". A `CHECK (balance >= 0)` constraint is a second line of defence.
- **Each operation is one `BEGIN IMMEDIATE` transaction**: debit and credit commit together or not at all, and concurrent writers queue on SQLite's write lock.
- **Idempotency record is written in the same transaction as the money movement**, so they can't disagree. Only successful results are stored; a refused transfer can be retried later with the same key.
- Amounts must be positive safe integers; floats never touch money.

## Tests (`test/wallet.test.js`)

Core: a transfer that works, a transfer that is refused (and leaves both balances untouched), bad input. Stretches: idempotent replay, survives restart, and 6 worker threads (separate DB connections) running 1,800 random transfers with a mix of successes and refusals, asserting the total is unchanged and no balance is negative. I checked this test can fail: with the write lock and balance guard removed, it fails.

## What I'd change

Balances are a mutable column. I'd store an append-only ledger of entries (every transfer = a debit and credit row) and derive balances from it, so every paise is traceable and the "total never changes" invariant can be audited from the data rather than only tested.

## Where I stopped

Not done: auth, listing accounts or transaction history, multiple currencies, and idempotency-key expiry (keys are kept forever).
