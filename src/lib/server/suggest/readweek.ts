// One read of a week's replies, whoever starts it: the "Read replies" button
// and a block's Re-read (one sender each, from the page), the morning cron and
// its catch-up (everyone due, as a batch), and later a "review" sent on
// WhatsApp. Suggestions only — nothing here writes to the register.
//
// A scheduled batch:
// - takes its slot ("morning:2026-12-28") first. The slot is unique, so a cron
//   Vercel delivers twice exits on the second copy without reading anyone.
// - reads only senders with messages newer than their last read (toRead), each
//   at most once: the first alone (so the shared prompt is cached for the
//   rest), then three at a time on the one Prisma client.
// - starts no sender past its time budget, and none whose worst case would
//   take the batch's estimated cost past the cap. Those are "left", along with
//   any sender still hitting a 429, an overloaded API or a timeout after one
//   retry. The catch-up job or the button reads them later.
// - with nobody due, makes no API call and records "nothing new".

import type { Tx } from '../db.js';
import { costUsd } from './cost.js';
import { MAX_TOKENS } from './prompt.js';
import { readSender, toRead, Transient, type ReadDeps, type ReadResult, type ReadTriggerName } from './run.js';

const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

/** A scheduled batch's limits inside the 300 s Hobby allows: no sender starts after 150 s, a call is cut at 120 s, a retry must fit by 280 s; $2 at most; the first alone, then three at a time. */
export const SCHEDULED = { budget: { startByMs: 150_000, stopByMs: 280_000, callMs: 120_000 }, costCapUsd: 2, concurrency: 3, backoffMs: 5_000 };

/** A sender's worst case: a large input (the venue list, the week's messages, 8 flyers) and every output token allowed. */
export const WORST_INPUT_TOKENS = 40_000;
export const worstCaseUsd = (model: string) => costUsd(model, { input: WORST_INPUT_TOKENS, output: MAX_TOKENS, cacheRead: 0, cacheWrite: 0 });

export interface WeekReadOptions {
	week: string;
	trigger: ReadTriggerName;
	/** Read exactly these (the button, Re-read) — else everyone due. */
	phones?: string[];
	/** A scheduled batch's slot, unique per job per day. Without one, nothing is recorded beyond each sender's run. */
	slot?: string;
	/** The catch-up: wait for this slot's batch to finish first, if it's still running. */
	after?: string;
	/** Start no sender past startByMs; retry a 429 / timeout only if it can finish by stopByMs. */
	budget?: { startByMs: number; stopByMs: number; callMs: number };
	costCapUsd?: number;
	concurrency?: number;
	backoffMs?: number;
	sleep?: (ms: number) => Promise<void>;
	onEach?: (r: ReadResult) => void;
}

export type WeekRead =
	| { status: 'duplicate'; slot: string; results: [] }
	| { status: 'nothing-new' | 'done' | 'partial'; batchId: string | null; results: ReadResult[]; left: string[]; stoppedBy: 'time' | 'cost' | null; costUsd: number }
	| { status: 'failed'; batchId: string | null; results: ReadResult[]; error: string };

const isDuplicate = (e: unknown) => (e as { code?: string } | null)?.code === 'P2002';
const message = (e: unknown) => (e instanceof Error ? e.message.slice(0, 300) : 'the read failed');

export async function readWeek(o: WeekReadOptions, deps: ReadDeps): Promise<WeekRead> {
	const now = deps.now ?? (() => new Date());
	const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const t0 = now().getTime();
	const elapsed = () => now().getTime() - t0;
	const db = deps.db as unknown as Tx;

	let batchId: string | null = null;
	if (o.slot) {
		// A second delivery after the first: the slot is taken. Two at once: the unique key refuses one.
		if (await db.inboxReadBatch.findUnique({ where: { slot: o.slot }, select: { id: true } })) return { status: 'duplicate', slot: o.slot, results: [] };
		try {
			batchId = (await db.inboxReadBatch.create({ data: { slot: o.slot, week: asDate(o.week), trigger: o.trigger, startedAt: now() } })).id;
		} catch (e) {
			if (isDuplicate(e)) return { status: 'duplicate', slot: o.slot, results: [] };
			throw e;
		}
	}
	const results: ReadResult[] = [];
	try {
		if (o.after) await waitFor(o.after, db, now, sleep, () => !o.budget || elapsed() < o.budget.startByMs);

		const due = o.phones ? o.phones.map((phone) => ({ phone, name: phone })) : await toRead(o.week, db);
		if (!due.length) {
			if (batchId) await db.inboxReadBatch.update({ where: { id: batchId }, data: { finishedAt: now() } });
			return { status: 'nothing-new', batchId, results, left: [], stoppedBy: null, costUsd: 0 };
		}

		const queue = [...due];
		const left: string[] = [];
		const worst = worstCaseUsd(deps.model);
		let spent = 0;
		let reserved = 0;
		let stoppedBy: 'time' | 'cost' | null = null;

		const readOne = async (s: { phone: string; name: string }): Promise<ReadResult | 'left'> => {
			for (let attempt = 0; ; attempt++) {
				try {
					return await readSender(o.week, s.phone, deps, { trigger: o.trigger, batchId: batchId ?? undefined, transient: batchId ? 'throw' : undefined });
				} catch (e) {
					if (!(e instanceof Transient)) return { phone: s.phone, name: s.name, ok: false, runId: '', error: message(e), costUsd: 0 };
					const backoff = o.backoffMs ?? 5_000;
					const fits = !o.budget || elapsed() + backoff + o.budget.callMs < o.budget.stopByMs;
					if (attempt > 0 || !fits) return 'left'; // still rate-limited or cut off: the catch-up or the button reads them
					await sleep(backoff);
				}
			}
		};

		const worker = async (limit = Infinity) => {
			for (let taken = 0; queue.length && !stoppedBy && taken < limit; taken++) {
				if (o.budget && elapsed() > o.budget.startByMs) stoppedBy = 'time';
				else if (o.costCapUsd != null && spent + reserved + worst > o.costCapUsd) stoppedBy = 'cost';
				if (stoppedBy) break;
				const s = queue.shift()!; // taken once: no sender is read twice in one batch
				reserved += worst;
				try {
					const r = await readOne(s);
					if (r === 'left') left.push(s.phone);
					else {
						spent += r.costUsd;
						results.push(r);
						o.onEach?.(r);
					}
				} finally {
					reserved -= worst;
				}
			}
		};
		// The first sender alone: its request writes the shared prefix (the prompt and the venue list) to the
		// cache, so the rest read it at a tenth of the price instead of each writing it again. Then n at a time.
		const width = Math.max(1, Math.min(o.concurrency ?? 1, queue.length));
		if (width > 1) await worker(1);
		await Promise.all(Array.from({ length: Math.max(1, Math.min(width, queue.length)) }, () => worker()));
		left.push(...queue.map((s) => s.phone));

		let cost = spent;
		if (batchId) {
			cost = (await db.inboxSuggestionRun.aggregate({ where: { batchId }, _sum: { costUsd: true } }))._sum.costUsd ?? 0;
			await db.inboxReadBatch.update({
				where: { id: batchId },
				data: { finishedAt: now(), due: due.length, read: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, left, costUsd: cost, stoppedBy }
			});
		}
		return { status: left.length ? 'partial' : 'done', batchId, results, left, stoppedBy, costUsd: cost };
	} catch (e) {
		if (batchId) await db.inboxReadBatch.update({ where: { id: batchId }, data: { finishedAt: now(), error: message(e) } }).catch(() => {});
		return { status: 'failed', batchId, results, error: message(e) };
	}
}

/** The catch-up waits for the morning batch if it's still running (and not stuck), so the two never read the same sender at once. */
async function waitFor(slot: string, db: Tx, now: () => Date, sleep: (ms: number) => Promise<void>, more: () => boolean) {
	for (;;) {
		const b = await db.inboxReadBatch.findUnique({ where: { slot }, select: { finishedAt: true, startedAt: true } });
		const running = b && !b.finishedAt && now().getTime() - b.startedAt.getTime() < 6 * 60_000;
		if (!running || !more()) return;
		await sleep(10_000);
	}
}

/** "Read replies" without a browser (a script): every sender due, one after another; one failing never stops the rest. */
export async function readAll(week: string, deps: ReadDeps, onEach?: (r: ReadResult) => void) {
	return (await readWeek({ week, trigger: 'BUTTON', onEach }, deps)).results;
}

// ─── On the page: the last reads, one line each ─────────────────────────

export type FooterKind = 'morning' | 'catch-up' | 'whatsapp';

export interface MorningView {
	kind?: FooterKind;
	at: string; //           when the batch started
	read: number;
	costUsd: number;
	failed: { phone: string; error: string }[]; // read and failed, with no good read of them since
	left: string[]; //       not reached, and not read since
	stoppedBy: 'time' | 'cost' | null;
	error: string | null; // the batch itself failed
}

/**
 * The footer: the latest day's morning batch and its catch-up (each its own
 * line), and the latest WhatsApp review of the week. A sender read since (by
 * the button, the catch-up, a review) no longer counts as failed or left.
 */
export async function footerReads(week: string, db: Tx): Promise<(MorningView & { kind: FooterKind })[]> {
	const include = { runs: { select: { contactPhone: true, error: true, startedAt: true } } } as const;
	const [latest, whatsapp] = await Promise.all([
		db.inboxReadBatch.findFirst({ where: { week: asDate(week), trigger: 'SCHEDULED', slot: { not: null } }, orderBy: { startedAt: 'desc' }, select: { slot: true } }),
		db.inboxReadBatch.findFirst({ where: { week: asDate(week), trigger: 'WHATSAPP' }, orderBy: { startedAt: 'desc' }, include })
	]);
	const day = latest?.slot?.split(':')[1];
	const scheduled = day ? await db.inboxReadBatch.findMany({ where: { slot: { in: [`morning:${day}`, `catch-up:${day}`] } }, include }) : [];
	const shown = [
		...(['morning', 'catch-up'] as const).flatMap((kind) => scheduled.filter((b) => b.slot === `${kind}:${day}`).map((b) => ({ kind, b }))),
		...(whatsapp ? [{ kind: 'whatsapp' as const, b: whatsapp }] : [])
	];
	if (!shown.length) return [];
	const first = new Date(Math.min(...shown.map((x) => x.b.startedAt.getTime())));
	const phones = [...new Set(shown.flatMap(({ b }) => [...b.runs.map((r) => r.contactPhone), ...b.left]))];
	const later = await db.inboxSuggestionRun.findMany({
		where: { week: asDate(week), contactPhone: { in: phones }, error: null, startedAt: { gte: first } },
		select: { contactPhone: true, startedAt: true }
	});
	const readSince = (phone: string, at: Date) => later.some((r) => r.contactPhone === phone && r.startedAt > at);
	return shown.map(({ kind, b }) => ({
		kind,
		at: b.startedAt.toISOString(),
		read: b.read,
		costUsd: b.costUsd,
		failed: [...new Map(b.runs.filter((r) => r.error && !readSince(r.contactPhone, r.startedAt)).map((r) => [r.contactPhone, { phone: r.contactPhone, error: r.error! }])).values()],
		left: b.left.filter((p) => !readSince(p, b.startedAt)),
		stoppedBy: (b.stoppedBy as 'time' | 'cost' | null) ?? null,
		error: b.error
	}));
}
