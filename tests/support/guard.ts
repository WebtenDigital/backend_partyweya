// The first statement of every rolled-back test transaction.
//
// PW Dev never ends a transaction left open by a client that vanished
// (idle_in_transaction_session_timeout is 0; TCP keepalive notices after ~30
// min), and Supavisor drops the startup `options` that would set it per
// connection. So a test whose connection drops mid-way leaves its transaction
// open — holding the rows it inserted — and the next run's inserts of the same
// fixed ids wait on it until statement_timeout (2 min) cancels them, test after
// test. Seen 2026-12-21: five week-review tests failing at 120s each.
//
// Both settings are transaction-local (set_config(…, true)), so they end with
// the rollback and never touch the app's own sessions:
// - an abandoned test transaction is ended by the server after 60s idle;
// - a statement blocked on a lock fails after 15s with "lock timeout", which
//   says what happened, instead of a 2-minute "statement timeout".
// Tests run one at a time (--test-concurrency=1), so a test never waits on a
// lock legitimately.

type Raw = { $queryRawUnsafe(query: string): Promise<unknown> };

export async function guard(tx: Raw) {
	await tx.$queryRawUnsafe(`select set_config('idle_in_transaction_session_timeout', '60s', true), set_config('lock_timeout', '15s', true)`);
}
