// Stage 2: read one sender's week and pre-fill the week review. One API call
// per sender per read; the answer goes through the server's checks
// (check.ts) and is stored as OPEN suggestions — never written to the
// register. A re-read replaces the sender's OPEN and STALE suggestions; the
// decided ones stay as history. A failed read is recorded and leaves the last
// suggestions as they were. Everything it needs is passed in (ReadDeps), so
// the tests run it against a fake API; live.ts gives the real ones.

import { currentIds } from '../move.js';
import type Anthropic from '@anthropic-ai/sdk';
import type { Db, Tx } from '../db.js';
import { MEDIA_ROW } from '../../inbox/media.js';
import type { FileStore } from '../storage.js';
import { loadReview } from '../weekreview.js';
import { threadOf } from '../../inbox/thread.js';
import { weekWindow, type Sender } from '../../inbox/weekreview.js';
import type { RunView, SuggestionView, SuggestPayload, WeekTally } from '../../inbox/suggest.js';
import { buildRequest, type FileIn, type MessageIn, type ReadInput, type SenderKindIn } from './prompt.js';
import { checkOutput, type Checked } from './check.js';
import { unifyNewVenues } from './newvenues.js';
import { costUsd, type Tokens } from './cost.js';
import type { RawOutput } from './schema.js';
import { sameReply, SAME_MODEL, SAME_REASON } from '../../inbox/same.js';

/** The API, as far as the runner uses it: the real client, or a test's fake. */
export interface MessagesApi {
	beta: { messages: { create(params: Anthropic.Beta.MessageCreateParamsNonStreaming): Promise<Anthropic.Beta.BetaMessage> } };
}
export interface ReadDeps {
	db: Db; //   the app's client — or, in a test, its transaction standing in for it
	files: FileStore | null;
	client: MessagesApi;
	model: string;
	now?: () => Date;
}

const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
export const MAX_FILES = 8;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; //   the API's per-image limit
const MAX_PDF_BYTES = 20 * 1024 * 1024;

// ─── Who is read ─────────────────────────────────────────────────────────

export interface Reader {
	phone: string;
	kind: SenderKindIn;
	name: string;
	sender: Sender | null; //   the week review's sender (null: a collector)
	nights: Awaited<ReturnType<typeof loadReview>>['blocks'][number]['rows'];
	lastInAt: string | null; // their newest message this week
	lastInId: string | null;
}

/**
 * Everyone "Read replies" can read this week: the week review's senders (acts
 * and venues it knows — by hand or from the register's numbers; unknown and
 * ignored numbers aren't among them) and the collectors who sent flyers.
 */
export async function readers(week: string, db: Tx, phone?: string): Promise<Reader[]> {
	const { from, to } = weekWindow(week);
	const [review, collectors, latest] = await Promise.all([
		loadReview(week, phone ? { phone } : {}, db),
		db.inboxContact.findMany({ where: { collector: true, ignored: false, ...(phone && { phone }) }, select: { phone: true, label: true, person: true } }),
		db.inboxMessage.findMany({
			// A command ("review", a button tap) is nobody's word: it never makes its number due.
			// Nor is a shared location: it's a pin question (lib/server/locations.ts), not a word on a night.
			where: { direction: 'IN', command: null, kind: { not: 'LOCATION' }, sentAt: { gte: from, lt: to }, ...(phone && { contactPhone: phone }) },
			select: { id: true, contactPhone: true, sentAt: true },
			orderBy: { sentAt: 'desc' }
		})
	]);
	const newest = new Map<string, { id: string; at: string }>();
	for (const m of latest) if (!newest.has(m.contactPhone)) newest.set(m.contactPhone, { id: m.id, at: m.sentAt.toISOString() });
	const out: Reader[] = review.blocks.map((b) => ({
		phone: b.sender.phone,
		kind: b.sender.kind,
		name: b.sender.name,
		sender: b.sender,
		nights: b.rows,
		lastInAt: newest.get(b.sender.phone)?.at ?? null,
		lastInId: newest.get(b.sender.phone)?.id ?? null
	}));
	for (const c of collectors) {
		if (!newest.has(c.phone)) continue; // nothing from them this week
		out.push({ phone: c.phone, kind: 'collector', name: c.label ?? c.person ?? 'Collector', sender: null, nights: [], lastInAt: newest.get(c.phone)!.at, lastInId: newest.get(c.phone)!.id });
	}
	return out;
}

/** Their latest run this week, per phone. */
async function latestRuns(week: string, db: Tx, phones?: string[]) {
	const runs = await db.inboxSuggestionRun.findMany({
		where: { week: asDate(week), ...(phones && { contactPhone: { in: phones } }) },
		orderBy: { startedAt: 'desc' }
	});
	const byPhone = new Map<string, (typeof runs)[number]>();
	for (const r of runs) if (!byPhone.has(r.contactPhone)) byPhone.set(r.contactPhone, r);
	return byPhone;
}

/** Who "Read replies" would read now: senders with messages newer than their last run this week (or never read, or a failed last run). */
export async function toRead(week: string, db: Tx) {
	const [all, runs] = await Promise.all([readers(week, db), latestRuns(week, db)]);
	return all
		.filter((r) => {
			const run = runs.get(r.phone);
			if (!run || run.error) return true;
			return !!r.lastInAt && (!run.lastMessageAt || run.lastMessageAt.toISOString() < r.lastInAt);
		})
		.map((r) => ({ phone: r.phone, name: r.name, kind: r.kind }));
}

// ─── One read ────────────────────────────────────────────────────────────

const PLAYABLE = new Set(['VOICE', 'AUDIO', 'VIDEO']);
const kampala = (d: Date) => d.toLocaleString('en-GB', { timeZone: 'Africa/Kampala', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

async function bytesOf(files: FileStore, path: string): Promise<Uint8Array | null> {
	const got = await files.get(path);
	if (!got) return null;
	return new Uint8Array(await new Response(got.body).arrayBuffer());
}

/** Built the request's input, and what the checks need: refs back to ids, and the notes the server adds itself. */
export async function inputFor(week: string, reader: Reader, deps: Pick<ReadDeps, 'db' | 'files'>) {
	const { from, to } = weekWindow(week);
	const [rows, venues] = await Promise.all([
		deps.db.inboxMessage.findMany({
			// Neither a command nor the system's own replies are part of what anyone said; a location
			// is asked about as a pin, never read for nights.
			where: { contactPhone: reader.phone, sentAt: { gte: from, lt: to }, command: null, direction: { not: 'OUT_SYSTEM' }, kind: { not: 'LOCATION' } },
			select: {
				id: true,
				kind: true,
				direction: true,
				text: true,
				caption: true,
				sentAt: true,
				editsMessageId: true,
				revokesMessageId: true,
				reviewedAt: true,
				reviewNote: true,
				media: { select: { ...MEDIA_ROW, storagePath: true } }
			}
		}),
		deps.db.venue.findMany({ select: { id: true, name: true, zoneName: true, areas: true, location: true, zone: { select: { division: true } } } })
	]);
	type Stored = { id: string; status: string; mimeType: string; storagePath: string | null; bytes: number | null };
	const shown = threadOf(rows);
	const mediaOf = (m: (typeof shown)[number]) => (m.row.media ?? null) as Stored | null;
	const notes: string[] = [];
	const messages: MessageIn[] = [];
	const refs = new Map<string, { id: string; from: 'sender' | 'partyweya'; mediaId: string | null; text: string | null }>();
	// The flyers to send: theirs, stored, readable — newest first, at most 8.
	const stored = [...shown]
		.reverse() // the thread is oldest first: reversed, flyers sent the same minute stay newest first under the (stable) sort
		.filter((m) => m.row.direction === 'IN' && !m.deleted && mediaOf(m)?.status === 'STORED' && !!mediaOf(m)?.storagePath)
		.sort((a, b) => +new Date(b.row.sentAt) - +new Date(a.row.sentAt));
	const sendable = stored.filter((m) => IMAGE_TYPES.has(m.row.media!.mimeType) || m.row.media!.mimeType === 'application/pdf');
	const chosen = new Set(sendable.slice(0, MAX_FILES).map((m) => m.row.id));
	const omitted = Math.max(0, sendable.length - MAX_FILES);
	const files: (FileIn & { messageId: string })[] = [];

	shown.forEach((m, i) => {
		const ref = `M${i + 1}`;
		const mine = m.row.direction === 'IN';
		const media = mediaOf(m);
		refs.set(ref, {
			id: m.row.id,
			from: mine ? 'sender' : 'partyweya',
			mediaId: media?.status === 'STORED' ? media.id : null,
			text: m.row.kind === 'TEXT' || m.orphan ? m.text : (m.row.caption ?? null)
		});
		let file: MessageIn['file'] = null;
		if (m.row.kind === 'IMAGE' || m.row.kind === 'DOCUMENT') {
			if (!media || media.status !== 'STORED') file = 'not stored';
			else if (chosen.has(m.row.id)) file = 'attached';
			else if (sendable.some((s) => s.row.id === m.row.id)) file = 'not attached (over 8)';
			else file = 'not readable';
		}
		if (mine && PLAYABLE.has(m.row.kind) && !m.deleted) notes.push(`${m.row.kind === 'VIDEO' ? 'video' : 'voice note'} — listen (${kampala(new Date(m.row.sentAt))})`);
		messages.push({
			ref,
			id: m.row.id,
			at: new Date(m.row.sentAt).toISOString(),
			from: mine ? 'sender' : 'partyweya',
			kind: m.row.kind,
			text: m.row.kind === 'TEXT' || m.orphan ? m.text : (m.row.caption ?? null),
			edited: m.edited,
			deleted: m.deleted,
			file
		});
	});

	if (deps.files) {
		for (const m of sendable.filter((x) => chosen.has(x.row.id))) {
			const media = mediaOf(m)! as Stored & { storagePath: string };
			const limit = media.mimeType === 'application/pdf' ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
			const ref = messages.find((x) => x.id === m.row.id)!;
			try {
				const bytes = await bytesOf(deps.files, media.storagePath);
				if (!bytes || bytes.length > limit) {
					ref.file = 'not readable';
					continue;
				}
				files.push({ messageRef: ref.ref, messageId: m.row.id, mediaType: media.mimeType, data: Buffer.from(bytes).toString('base64') });
			} catch {
				ref.file = 'not readable';
			}
		}
	} else {
		for (const m of messages) if (m.file === 'attached') m.file = 'not readable';
	}

	const sender = reader.sender;
	const input: ReadInput = {
		week,
		sender: {
			kind: reader.kind,
			name: reader.name,
			person: sender?.person ?? null,
			personRole: sender?.personRole ?? null,
			attachedWithPerson: !!sender && sender.via === 'contact' && !!sender.person
		},
		nights: reader.nights.map((n, i) => ({ ...n, ref: `N${i + 1}` })),
		messages,
		files: files.map(({ messageId: _, ...f }) => f),
		venues: venues.map((v) => ({ name: v.name, zone: v.zoneName, areas: v.areas }))
	};
	// Anything Claude can read: a text of theirs, a caption, or a flyer sent. Voice notes alone: no call, just the note.
	const readable = messages.some((m) => m.from === 'sender' && !m.deleted && (!!m.text?.trim() || m.file === 'attached'));
	return { input, refs, notes, omitted, sent: files.length, readable, venues };
}

class NoAnswer extends Error {}

/** Claude's tool call, from one response; a refusal or a missing call is an error. */
function answerOf(msg: Anthropic.Beta.BetaMessage): RawOutput {
	if (msg.stop_reason === 'refusal') throw new NoAnswer('the model declined to read this thread');
	if (msg.stop_reason === 'max_tokens') throw new NoAnswer('the answer was cut off (too long)');
	const call = msg.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use' && b.name === 'suggest');
	if (!call) throw new NoAnswer('no suggestions came back');
	const out = call.input as RawOutput;
	if (!out || !Array.isArray(out.suggestions) || !Array.isArray(out.forYsm)) throw new NoAnswer('the answer didn’t parse');
	return out;
}

const tokensOf = (u: Anthropic.Beta.BetaUsage): Tokens => ({
	input: u.input_tokens ?? 0,
	output: u.output_tokens ?? 0,
	cacheRead: u.cache_read_input_tokens ?? 0,
	cacheWrite: u.cache_creation_input_tokens ?? 0
});
const add = (a: Tokens, b: Tokens): Tokens => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });

export type ReadResult = { phone: string; name: string; ok: true; runId: string; suggestions: number; notes: number; costUsd: number } | { phone: string; name: string; ok: false; runId: string; error: string; costUsd: number };

/** What started a read, and the batch it belongs to (scheduled reads only). */
export type ReadTriggerName = 'BUTTON' | 'REREAD' | 'SCHEDULED' | 'WHATSAPP';
export interface ReadOptions {
	trigger?: ReadTriggerName;
	batchId?: string;
	/** A batch handles rate limits and timeouts itself: rethrow them as Transient, recording nothing. */
	transient?: 'throw';
}

/** A 429, an overloaded API, or a call cut off by its timeout: worth one retry, then left for later — not a failed read. */
export class Transient extends Error {}
export function isTransient(e: unknown) {
	const err = e as { status?: number; name?: string; error?: { error?: { type?: string } }; message?: string } | null;
	if (!err) return false;
	if (err.status === 429 || err.status === 529 || err.status === 503) return true;
	if (err.error?.error?.type === 'overloaded_error' || err.error?.error?.type === 'rate_limit_error') return true;
	return err.name === 'APIConnectionTimeoutError' || /timed? ?out/i.test(err.message ?? '');
}

/** Read one sender's week: one call (one retry if no tool call came back), checked, stored. */
export async function readSender(week: string, phone: string, deps: ReadDeps, opts: ReadOptions = {}): Promise<ReadResult> {
	const now = deps.now ?? (() => new Date());
	const started = now();
	const [reader] = await readers(week, deps.db, phone);
	if (!reader) throw new Error('That number has nothing to read this week — unknown, ignored, or no messages.');
	const built = await inputFor(week, reader, deps);
	let tokens: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let checked: { kept: Checked[]; notes: string[] } = { kept: [], notes: [] };
	let error: string | null = null;
	// An act whose whole answer is "same": every night billing it, EXACT, by rule — no call (lib/inbox/same.ts).
	const same = reader.kind === 'act' ? sameReply(built.input.messages) : null;
	if (same)
		checked = {
			kept: reader.nights
				.filter((n) => n.state !== 'off')
				.map((n) => ({
					action: 'CONFIRM' as const,
					key: n.key,
					residencyId: n.residencyId,
					occurrenceId: n.residencyId ? null : n.occurrenceId,
					date: n.date,
					payload: {},
					confidence: 'EXACT' as const,
					reason: SAME_REASON,
					evidenceMessageIds: same
				})),
			notes: []
		};

	if (built.readable && !same) {
		const params = buildRequest(built.input, deps.model);
		try {
			let out: RawOutput | null = null;
			for (let attempt = 0; attempt < 2 && !out; attempt++) {
				const msg = await deps.client.beta.messages.create(params);
				tokens = add(tokens, tokensOf(msg.usage));
				try {
					out = answerOf(msg);
				} catch (e) {
					if (!(e instanceof NoAnswer) || attempt === 1 || msg.stop_reason === 'refusal') throw e;
				}
			}
			const venues = built.venues.map((v) => ({ id: v.id, name: v.name, zone: v.zoneName, division: v.zone?.division ?? null, areas: v.areas, location: v.location }));
			checked = checkOutput(out!, { week, kind: reader.kind, sender: reader.sender, nights: built.input.nights, messages: built.refs, venues });
			// One new venue, one spelling: against this read's own and other senders' open ones this week (read, never changed).
			const others = await deps.db.inboxSuggestion.findMany({
				where: { week: asDate(week), status: 'OPEN', contactPhone: { not: phone }, action: { in: ['ADD', 'FLYER_LEAD'] } },
				orderBy: { createdAt: 'asc' },
				select: { payload: true }
			});
			const earlier = others.map((o) => (o.payload as SuggestPayload).night).flatMap((n) => (n && !n.venueId ? [n.venueName] : []));
			const one = unifyNewVenues(checked.kept, earlier);
			checked = { kept: one.kept, notes: [...checked.notes, ...one.notes] };
		} catch (e) {
			// A batch retries these itself and, failing that, leaves the sender for later: nothing recorded here.
			if (opts.transient === 'throw' && isTransient(e)) throw new Transient(e instanceof Error ? e.message.slice(0, 300) : 'rate limited');
			// Never the key, never the request: the error's own words, short.
			error = e instanceof NoAnswer ? e.message : e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 300) : 'the read failed';
		}
	}

	const notes = [...built.notes, ...checked.notes, ...(built.omitted ? [`${built.omitted} more flyer${built.omitted === 1 ? '' : 's'} not read (8 at most, newest first)`] : [])];
	const model = same ? SAME_MODEL : deps.model;
	const cost = costUsd(model, tokens);
	const run = await deps.db.$transaction(async (tx: Tx) => {
		const r = await tx.inboxSuggestionRun.create({
			data: {
				contactPhone: phone,
				week: asDate(week),
				lastMessageId: reader.lastInId,
				lastMessageAt: reader.lastInAt ? new Date(reader.lastInAt) : null,
				model,
				inputTokens: tokens.input,
				outputTokens: tokens.output,
				cacheReadTokens: tokens.cacheRead,
				cacheWriteTokens: tokens.cacheWrite,
				costUsd: cost,
				notes: error ? built.notes : notes,
				mediaSent: built.sent,
				mediaOmitted: built.omitted,
				error,
				startedAt: started,
				finishedAt: now(),
				trigger: opts.trigger ?? 'BUTTON',
				batchId: opts.batchId ?? null
			}
		});
		if (error) return r; // the last suggestions stay as they were
		// A re-read replaces what's still open (or stale); decided ones stay as history.
		await tx.inboxSuggestion.deleteMany({ where: { week: asDate(week), contactPhone: phone, status: { in: ['OPEN', 'STALE'] } } });
		if (checked.kept.length)
			await tx.inboxSuggestion.createMany({
				data: checked.kept.map((s) => ({
					week: asDate(week),
					contactPhone: phone,
					runId: r.id,
					residencyId: s.residencyId,
					occurrenceId: s.occurrenceId,
					date: s.date ? asDate(s.date) : null,
					action: s.action,
					payload: s.payload as never,
					confidence: s.confidence,
					reason: s.reason,
					evidenceMessageIds: s.evidenceMessageIds
				}))
			});
		return r;
	});
	return error
		? { phone, name: reader.name, ok: false, runId: run.id, error, costUsd: cost }
		: { phone, name: reader.name, ok: true, runId: run.id, suggestions: checked.kept.length, notes: notes.length, costUsd: cost };
}

// ─── On the page ─────────────────────────────────────────────────────────

const keyOf = (s: { residencyId: string | null; occurrenceId: string | null; date: Date | null }) =>
	s.residencyId ? `${s.residencyId}|${s.date!.toISOString().slice(0, 10)}` : s.occurrenceId;

/**
 * This week's suggestions and latest runs, by sender. A sender who wrote
 * after their run has their OPEN suggestions marked STALE here (greyed,
 * "new messages — re-read").
 */
export async function weekSuggestions(week: string, db: Tx, phones?: string[]) {
	const { from, to } = weekWindow(week);
	const runs = await latestRuns(week, db, phones);
	const newest = await db.inboxMessage.groupBy({
		by: ['contactPhone'],
		where: { direction: 'IN', command: null, sentAt: { gte: from, lt: to }, contactPhone: { in: [...runs.keys()] } },
		_max: { sentAt: true }
	});
	const lastIn = new Map(newest.map((n) => [n.contactPhone, n._max.sentAt]));
	const stalePhones = [...runs.values()]
		.filter((r) => !r.error && lastIn.get(r.contactPhone) && (!r.lastMessageAt || lastIn.get(r.contactPhone)! > r.lastMessageAt))
		.map((r) => r.contactPhone);
	if (stalePhones.length)
		await db.inboxSuggestion.updateMany({ where: { week: asDate(week), contactPhone: { in: stalePhones }, status: 'OPEN' }, data: { status: 'STALE' } });

	const rows = await db.inboxSuggestion.findMany({
		where: { week: asDate(week), status: { in: ['OPEN', 'STALE'] }, ...(phones && { contactPhone: { in: phones } }) },
		orderBy: { createdAt: 'asc' }
	});
	const evidence = await db.inboxMessage.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => r.evidenceMessageIds))] } }, select: { id: true, sentAt: true } });
	const at = new Map(evidence.map((m) => [m.id, m.sentAt.toISOString()]));
	const now = await currentIds(rows.map((r) => r.occurrenceId), db); // a one-off moved since: its id now
	const suggestions: Record<string, SuggestionView[]> = {};
	for (const r of rows)
		(suggestions[r.contactPhone] ??= []).push({
			id: r.id,
			contactPhone: r.contactPhone,
			key: keyOf({ ...r, occurrenceId: r.occurrenceId && (now.get(r.occurrenceId) ?? r.occurrenceId) }) ?? null,
			action: r.action,
			payload: r.payload as SuggestPayload,
			confidence: r.confidence,
			reason: r.reason,
			evidence: r.evidenceMessageIds.filter((id) => at.has(id)).map((id) => ({ id, at: at.get(id)! })),
			status: r.status as SuggestionView['status']
		});
	const runViews: Record<string, RunView> = {};
	for (const [phone, r] of runs)
		runViews[phone] = { id: r.id, at: r.startedAt.toISOString(), notes: r.notes, error: r.error, stale: stalePhones.includes(phone), mediaOmitted: r.mediaOmitted };
	return { suggestions, runs: runViews };
}

/** The footer's numbers for the week. */
export async function weekTally(week: string, db: Tx): Promise<WeekTally> {
	const [runs, byStatus] = await Promise.all([
		db.inboxSuggestionRun.findMany({ where: { week: asDate(week) }, select: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, costUsd: true, error: true } }),
		db.inboxSuggestion.groupBy({ by: ['status'], where: { week: asDate(week) }, _count: { _all: true } })
	]);
	const n = (s: string) => byStatus.find((b) => b.status === s)?._count._all ?? 0;
	return {
		runs: runs.length,
		failed: runs.filter((r) => r.error).length,
		inputTokens: runs.reduce((t, r) => t + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens, 0),
		outputTokens: runs.reduce((t, r) => t + r.outputTokens, 0),
		costUsd: runs.reduce((t, r) => t + r.costUsd, 0),
		open: n('OPEN'),
		accepted: n('ACCEPTED'),
		edited: n('EDITED'),
		dismissed: n('DISMISSED'),
		stale: n('STALE')
	};
}

/** Dismiss, with an optional reason. Only an open or stale suggestion. */
export async function dismissSuggestion(id: string, reason: string | null, db: Tx, now = new Date()) {
	const done = await db.inboxSuggestion.updateMany({
		where: { id, status: { in: ['OPEN', 'STALE'] } },
		data: { status: 'DISMISSED', dismissReason: reason?.trim().slice(0, 300) || null, decidedAt: now }
	});
	return done.count;
}
