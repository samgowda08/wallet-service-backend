import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

export class WalletError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS accounts (
    id      TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0)  -- paise; last line of defence
  );
  CREATE TABLE IF NOT EXISTS idempotency (
    key         TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,   -- hash of the request, to catch a key reused for a different request
    status      INTEGER NOT NULL,
    body        TEXT NOT NULL
  );
`;

function positiveAmount(amount) {
  // Integers only: paise are indivisible, and floats must never touch money.
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new WalletError(400, 'invalid_amount', 'amount must be a positive integer number of paise');
  }
  return amount;
}

export class Wallet {
  constructor(path = ':memory:') {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  // Runs fn inside one write transaction. BEGIN IMMEDIATE takes SQLite's write lock up
  // front, so concurrent writers (other threads, other processes) queue instead of
  // interleaving a read-then-write. If an idempotency key is given, the stored response
  // is replayed, and a first-time result is saved in the SAME transaction as its effect,
  // so "money moved" and "key recorded" can never disagree.
  #write(idem, fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (idem) {
        const row = this.db.prepare('SELECT fingerprint, status, body FROM idempotency WHERE key = ?').get(idem.key);
        if (row) {
          if (row.fingerprint !== idem.fingerprint) {
            throw new WalletError(422, 'idempotency_key_reused', 'this Idempotency-Key was already used for a different request');
          }
          this.db.exec('COMMIT');
          return { status: row.status, body: JSON.parse(row.body), replayed: true };
        }
      }
      const result = fn();
      if (idem) {
        this.db
          .prepare('INSERT INTO idempotency (key, fingerprint, status, body) VALUES (?, ?, ?, ?)')
          .run(idem.key, idem.fingerprint, result.status, JSON.stringify(result.body));
      }
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  #account(id) {
    const row = this.db.prepare('SELECT id, balance FROM accounts WHERE id = ?').get(id);
    if (!row) throw new WalletError(404, 'account_not_found', `no account ${id}`);
    return { ...row }; // plain object, not sqlite's null-prototype row
  }

  createAccount(idem) {
    return this.#write(idem, () => {
      const id = randomUUID();
      this.db.prepare('INSERT INTO accounts (id, balance) VALUES (?, 0)').run(id);
      return { status: 201, body: { id, balance: 0 } };
    });
  }

  deposit(id, amount, idem) {
    positiveAmount(amount);
    return this.#write(idem, () => {
      const acct = this.#account(id);
      if (acct.balance + amount > Number.MAX_SAFE_INTEGER) {
        throw new WalletError(400, 'balance_overflow', 'deposit would overflow the balance');
      }
      this.db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, id);
      return { status: 200, body: { id, balance: acct.balance + amount } };
    });
  }

  transfer(from, to, amount, idem) {
    positiveAmount(amount);
    if (from === to) throw new WalletError(400, 'same_account', 'cannot transfer to the same account');
    return this.#write(idem, () => {
      this.#account(from);
      this.#account(to);
      // The balance check is part of the UPDATE itself, so it cannot go stale.
      const debit = this.db
        .prepare('UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?')
        .run(amount, from, amount);
      if (debit.changes === 0) {
        throw new WalletError(409, 'insufficient_funds', 'balance is too low for this transfer');
      }
      this.db.prepare('UPDATE accounts SET balance = balance + ? WHERE id = ?').run(amount, to);
      return {
        status: 200,
        body: { from: this.#account(from), to: this.#account(to), amount },
      };
    });
  }

  getBalance(id) {
    return this.#account(id);
  }

  // For tests and audits: all money in the system.
  totalBalance() {
    return this.db.prepare('SELECT COALESCE(SUM(balance), 0) AS total FROM accounts').get().total;
  }
}
