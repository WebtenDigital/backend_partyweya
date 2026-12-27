// The WhatsApp review, step 1: "review" from REVIEW_PHONE runs the same read as
// the button and the morning job (readWeek), and the reply carries one action,
// [Apply plain confirms] — the rows that would arrive ticked on /inbox/week,
// and nothing else. Both run after the webhook has answered Telnyx (the route
// hands them to waitUntil), so a read of minutes never holds the reply.
//
// Never twice: a review's batch slot is its message ("whatsapp:<id>"), so a
// second start of the same message exits; an Apply takes its batch's
// appliedAt once, so a second tap writes nothing. A tap on a summary older
// than the latest read is refused. Only REVIEW_PHONE is ever written to.

import type { Db, Tx } from './db.js';
import { prisma } from './prisma.js';
import { loadReview, applyBlock } from './weekreview.js';
import { readWeek, SCHEDULED, type WeekReadOptions } from './suggest/readweek.js';
import { toRead, weekSuggestions, type ReadDeps } from './suggest/run.js';
import { sendAndStore, type Outbound, type WhatsAppSend } from './whatsapp.js';
import { attentionOf, unattached } from '../inbox/attention.js';
import { weekCollectors } from './collectors.js';
import type { Choice } from '../inbox/weekreview.js';
import {
	ALREADY_APPLIED,
	APPLY_TITLE,
	OUT_OF_DATE,
	READING,
	appliedText,
	applyButtonId,
	batchOfButton,
	showsApply,
	summaryText,
	type ReadOutcome,
	type Waiting
} from '../inbox/wa-review.js';
import { readingWeek } from '../build/week.js';
import { dayLabel } from '../build/search.js';

export interface ReviewDeps {
	send: WhatsAppSend;
	/** The reader (the API, Storage): asked for only when a read is due. */
	reader: () => ReadDeps;
	reviewPhone: string;
	/** /inbox/week for a week, as a full URL. */
	link: (week: string) => string;
	db?: Db;
	now?: () => Date;
	/** Overrides for the read (tests: a short back-off). */
	read?: Partial<WeekReadOptions>;
	/** The write: applyBlock (settle.ts underneath). A test stands in for it only to make a night fail. */
	apply?: typeof applyBlock;
}

const day = (d: Date) => d.toISOString().slice(0, 10);

interface Plain {
	phone: string;
	choice: Choice;
	label: string; // "Vipi Band at Georgia Hotel, Thu 24 Dec": named if it fails
}

/**
 * What /inbox/week shows as waiting: the rows that arrive ticked (plain confirms), and who needs me —
 * the page's own rule (lib/inbox/attention.ts) over the same senders, so "N need you" is the page's count.
 */
export async function waiting(week: string, db: Tx = prisma): Promise<Waiting & { rows: Plain[] }> {
	const [review, read, collectors] = await Promise.all([loadReview(week, {}, db), weekSuggestions(week, db), weekCollectors(week, db)]);
	const rows: Plain[] = [];
	const needYou: string[] = [];
	for (const b of review.blocks) {
		const a = attentionOf({ rows: b.rows, suggestions: read.suggestions[b.sender.phone] ?? [], run: read.runs[b.sender.phone], appliedAt: b.appliedAt, unattached: unattached(b.sender) });
		for (const p of a.plain) {
			const r = b.rows.find((x) => x.key === p.key)!;
			rows.push({ phone: b.sender.phone, choice: p.choice, label: `${r.eventName}, ${dayLabel(r.date)}` });
		}
		if (a.state === 'needs') needYou.push(b.sender.name);
	}
	const own = new Set(review.blocks.map((b) => b.sender.phone));
	for (const c of collectors)
		if (!own.has(c.phone) && attentionOf({ rows: [], suggestions: read.suggestions[c.phone] ?? [], run: read.runs[c.phone], appliedAt: null }).state === 'needs') needYou.push(c.name);
	return { plain: rows.length, needYou: needYou.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })), rows };
}

function outcomeOf(r: Awaited<ReturnType<typeof readWeek>>): ReadOutcome | null {
	if (r.status === 'duplicate') return null;
	if (r.status === 'failed') return { kind: 'failed', error: r.error };
	if (r.status === 'nothing-new') return { kind: 'nothing-new' };
	const failed = r.results.filter((x) => !x.ok).map((x) => x.name);
	// Nobody read and somebody failed: the read failed.
	if (failed.length && !r.results.some((x) => x.ok)) return { kind: 'failed', error: `couldn’t read ${failed.join(', ')}` };
	return {
		kind: r.status,
		read: r.results.filter((x) => x.ok).length,
		failed,
		costUsd: r.costUsd,
		left: r.left.length,
		stoppedBy: r.stoppedBy
	};
}

/** "review": read the week, then the summary. `messageId`: the stored command — one review per message, ever. */
export async function runReview(d: ReviewDeps, messageId: string) {
	const db = d.db ?? prisma;
	const now = d.now ?? (() => new Date());
	const week = readingWeek(now()); // Sunday from 12:00: the coming week
	const say = (m: Outbound) => sendAndStore(db, d.send, d.reviewPhone, m, now());
	try {
		// Nobody due: no "Reading replies…", only the answer.
		const due = await toRead(week, db);
		if (due.length) await say({ text: READING });
		// Nobody due: an empty list, so the batch is recorded as "nothing new" and no reader is needed.
		const r = await readWeek(
			{ week, trigger: 'WHATSAPP', slot: `whatsapp:${messageId}`, ...SCHEDULED, ...d.read, ...(!due.length && { phones: [] }) },
			due.length ? d.reader() : { ...placeholderReader, db }
		);
		const outcome = outcomeOf(r);
		if (!outcome) return { status: 'duplicate' as const };
		const w = outcome.kind === 'failed' ? { plain: 0, needYou: [] } : await waiting(week, db);
		const batchId = 'batchId' in r ? r.batchId : null;
		await say({
			text: summaryText(outcome, w, d.link(week)),
			...(showsApply(outcome, w) && batchId && { button: { id: applyButtonId(batchId), title: APPLY_TITLE } })
		});
		return { status: outcome.kind, week, batchId };
	} catch (e) {
		console.error('whatsapp review failed', e);
		await say({ text: summaryText({ kind: 'failed', error: e instanceof Error ? e.message : 'the review failed' }, { plain: 0, needYou: [] }, d.link(week)) }).catch((x) =>
			console.error('whatsapp review: the failure reply failed too', x)
		);
		return { status: 'failed' as const, week, batchId: null };
	}
}

// Nobody due means readWeek makes no call: it never touches the API or Storage.
const placeholderReader: ReadDeps = {
	db: prisma,
	files: null,
	model: 'none',
	client: {
		beta: {
			messages: {
				create: async () => {
					throw new Error('no read was due');
				}
			}
		}
	}
};

/** [Apply plain confirms]: the rows that arrive ticked, through settle.ts (applyBlock), once per summary. */
export async function runApply(d: ReviewDeps, buttonId: string | null) {
	const db = d.db ?? prisma;
	const now = d.now ?? (() => new Date());
	const say = (text: string) => sendAndStore(db, d.send, d.reviewPhone, { text }, now());
	const batchId = batchOfButton(buttonId);
	const batch = batchId ? await db.inboxReadBatch.findUnique({ where: { id: batchId } }) : null;
	if (!batch || batch.trigger !== 'WHATSAPP') return say(OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	if (batch.appliedAt) return say(ALREADY_APPLIED).then(() => ({ status: 'already' as const }));
	const week = day(batch.week);
	// A read since this summary (any read: the button, the morning, another review): its numbers no longer hold.
	const newer = await db.inboxSuggestionRun.findFirst({ where: { week: batch.week, startedAt: { gt: batch.finishedAt ?? now() } }, select: { id: true } });
	if (!batch.finishedAt || newer) return say(OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	// Taken once: a second tap (or a second delivery racing this one) finds it taken.
	const took = await db.inboxReadBatch.updateMany({ where: { id: batch.id, appliedAt: null }, data: { appliedAt: now() } });
	if (!took.count) return say(ALREADY_APPLIED).then(() => ({ status: 'already' as const }));
	try {
		const w = await waiting(week, db);
		const byPhone = new Map<string, Plain[]>();
		for (const r of w.rows) byPhone.set(r.phone, [...(byPhone.get(r.phone) ?? []), r]);
		let written = 0;
		const failed: { name: string; error: string }[] = [];
		for (const [phone, rows] of byPhone) {
			try {
				const r = await (d.apply ?? applyBlock)(
					week,
					phone,
					rows.map((x) => x.choice),
					now(),
					{ via: 'WHATSAPP' }
				);
				written += r.written;
				for (const [key, error] of Object.entries(r.errors)) failed.push({ name: rows.find((x) => x.choice.key === key)?.label ?? key, error });
			} catch (e) {
				for (const x of rows) failed.push({ name: x.label, error: e instanceof Error ? e.message : 'not written' });
			}
		}
		const after = await waiting(week, db);
		await say(appliedText({ written, failed, needYou: after.needYou.length }, d.link(week)));
		return { status: 'applied' as const, written, failed };
	} catch (e) {
		console.error('whatsapp apply failed', e);
		await say(`The apply failed — ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}. Open the review: ${d.link(week)}`).catch(() => {});
		return { status: 'failed' as const };
	}
}
