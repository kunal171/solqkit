import { DatabaseSync } from "node:sqlite";
import { SponsorError } from "./errors.mjs";

const dayMs = 24 * 60 * 60 * 1000;

/** Receipt reservations also account for every attempted use of sponsor funds. */
export function openReceipts(path, scope) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS deployment (
        slot INTEGER PRIMARY KEY CHECK (slot = 1),
        scope TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS enrollments (
        app TEXT NOT NULL,
        id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        wallet TEXT NOT NULL,
        authority TEXT NOT NULL,
        signature TEXT NOT NULL,
        lastValidBlockHeight INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'finalized', 'failed', 'expired')),
        createdAt INTEGER NOT NULL,
        PRIMARY KEY (app, id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS one_pending_enrollment_per_wallet
        ON enrollments(wallet) WHERE state = 'pending';
      CREATE INDEX IF NOT EXISTS enrollment_budget ON enrollments(createdAt, app);
    `);
    db.prepare("INSERT OR IGNORE INTO deployment VALUES (1, ?)").run(scope);
    if (db.prepare("SELECT scope FROM deployment").get().scope !== scope) {
      throw new Error("Receipt database belongs to another wallet deployment or payer.");
    }
    // Existing enrollment-only databases keep their receipt rows and quota history.
    db.exec("BEGIN IMMEDIATE");
    const columns = new Set(db.prepare("PRAGMA table_info(enrollments)").all().map(({ name }) => name));
    if (!columns.has("kind")) {
      db.exec("ALTER TABLE enrollments ADD COLUMN kind TEXT NOT NULL DEFAULT 'enrollment' CHECK (kind IN ('enrollment', 'withdrawal'))");
    }
    if (!columns.has("nonce")) db.exec("ALTER TABLE enrollments ADD COLUMN nonce TEXT");
    if (!columns.has("intent")) db.exec("ALTER TABLE enrollments ADD COLUMN intent TEXT");
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS one_sponsored_withdrawal_per_nonce
        ON enrollments(wallet, nonce) WHERE kind = 'withdrawal' AND state IN ('pending', 'finalized');
      COMMIT;
    `);
  } catch (error) {
    db.close();
    throw error;
  }

  const find = db.prepare("SELECT * FROM enrollments WHERE app = ? AND id = ?");
  const walletPending = db.prepare("SELECT 1 FROM enrollments WHERE wallet = ? AND state = 'pending'");
  const withdrawalUsed = db.prepare("SELECT 1 FROM enrollments WHERE kind = 'withdrawal' AND wallet = ? AND nonce = ? AND state IN ('pending', 'finalized')");
  const budget = db.prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN app = ? THEN 1 END) AS app FROM enrollments WHERE createdAt > ?");
  const insert = db.prepare(`
    INSERT INTO enrollments
      (app, id, fingerprint, wallet, authority, signature, lastValidBlockHeight, state, createdAt, kind, nonce, intent)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
  `);
  const update = db.prepare("UPDATE enrollments SET state = ? WHERE app = ? AND id = ? AND state = 'pending'");

  function requireUnchanged(row, fingerprint) {
    if (row.fingerprint !== fingerprint) throw new SponsorError(409, "This request ID is already in use.");
    return row;
  }

  return {
    find: (app, id) => find.get(app, id),
    requireUnchanged,
    reserve(app, row, globalLimit, now = Date.now()) {
      // Serialize the quota and wallet checks with the insert across DB connections.
      db.exec("BEGIN IMMEDIATE");
      try {
        const previous = find.get(app.id, row.id);
        if (previous) {
          if (previous.kind !== (row.kind ?? "enrollment")) throw new SponsorError(409, "This request ID is already in use.");
          requireUnchanged(previous, row.fingerprint);
          db.exec("COMMIT");
          return { row: previous, created: false };
        }
        if (walletPending.get(row.wallet)) throw new SponsorError(409, "A sponsored wallet transaction is already pending.");
        if (row.kind === "withdrawal" && withdrawalUsed.get(row.wallet, row.nonce)) {
          throw new SponsorError(409, "This wallet nonce has already been used.");
        }
        const used = budget.get(app.id, now - dayMs);
        if (used.total >= globalLimit || used.app >= app.dailyLimit) {
          throw new SponsorError(429, "Wallet sponsorship budget reached.");
        }
        insert.run(
          app.id, row.id, row.fingerprint, row.wallet, row.authority, row.signature, row.lastValidBlockHeight, now,
          row.kind ?? "enrollment", row.nonce ?? null, row.intent ?? null,
        );
        const stored = find.get(app.id, row.id);
        db.exec("COMMIT");
        return { row: stored, created: true };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    finish(app, id, state) {
      update.run(state, app, id);
      return find.get(app, id);
    },
    close: () => db.close(),
  };
}
