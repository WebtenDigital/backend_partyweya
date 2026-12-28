// npm run test:db — posters through the app's own code (savePoster and the
// readers), in rolled-back transactions. Storage, Drive and the web are fakes:
// a Map for each bucket, a recorder for Drive, a stub for fetch — nothing
// leaves this machine and nothing is spent. Numbers are +999 (no country).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { copyToDrive, flyerPosterMarks, markPosters, nightPosters, posterFile, posterFromFlyer, posterGaps, retryDrive, savePoster, weekPosters, type PosterDeps, type PosterInput } from '../src/lib/server/posters.ts';
import { flyerMarks } from '../src/lib/server/flyer.ts';
import { expireDue } from '../src/lib/server/media.ts';
import { googleDrive, grantState, sealToken, forgetToken, type Drive } from '../src/lib/server/drive.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { STANDING_IS_GENERIC } from '../src/lib/posters.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});
class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await fn(tx);
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 120_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

// ── Fakes ────────────────────────────────────────────────────────────────

function memoryFiles() {
	const files = new Map<string, Uint8Array>();
	const puts: string[] = [];
	const store: FileStore = {
		put: async (path, bytes) => void (puts.push(path), files.set(path, bytes)),
		remove: async (paths) => paths.forEach((p) => files.delete(p)),
		sign: async (path) => `https://signed.example/${path}`,
		get: async (path) => {
			const b = files.get(path);
			return b ? { body: new Blob([b as BlobPart]).stream(), length: b.length } : null;
		}
	};
	return { files, puts, store };
}
/** Drive that keeps what it's sent; `failing` makes every upload throw. */
function fakeDrive(o: { failing?: boolean } = {}) {
	const uploads: { name: string; bytes: Uint8Array; mime: string; id: string }[] = [];
	const drive: Drive & { failing: boolean } = {
		failing: !!o.failing,
		async upload(name, bytes, mime) {
			if (this.failing) throw new Error('Drive upload: HTTP 503');
			const id = `drive-file-${uploads.length + 1}`;
			uploads.push({ name, bytes, mime, id });
			return id;
		}
	};
	return { drive, uploads };
}
const image = (w: number, h: number, colour: string, as: 'png' | 'webp' | 'jpeg' = 'png') =>
	sharp({ create: { width: w, height: h, channels: 3, background: colour } })[as]().toBuffer().then((b) => new Uint8Array(b));

function deps(o: Partial<PosterDeps> = {}) {
	const posters = memoryFiles();
	const inbox = memoryFiles();
	const d = fakeDrive();
	return { posters, inbox, d, deps: { files: posters.store, inbox: inbox.store, drive: d.drive, ...o } as PosterDeps };
}

// ── The register ─────────────────────────────────────────────────────────

const WEEK = '2026-12-28'; // a Monday; Sat 2 Jan 2027 is in it
const VENUE = 'zz-pf-venue';
const TABOO = 'zz-pf-taboo'; //   Tuesdays
const SATS = 'zz-pf-saturdays'; // Saturdays
const NYE = 'zz-pf-nye'; //       a one-off, Thu 31 Dec
const day = (d: string) => new Date(`${d}T00:00:00Z`);
async function nights(tx: Tx) {
	await tx.venue.create({ data: { id: VENUE, name: 'ZZ Poster Lounge' } });
	await tx.residency.create({ data: { id: TABOO, venueId: VENUE, eventName: 'ZZ Taboo Tuesdays', category: 'THEMED_NIGHT', dayOfWeek: 2, register: 'HIGH_ENERGY', startTime: '21:00' } });
	await tx.residency.create({ data: { id: SATS, venueId: VENUE, eventName: 'ZZ Saturday Live', category: 'LIVE_BAND', dayOfWeek: 6, register: 'SOCIAL', startTime: '21:00' } });
	await tx.occurrence.create({ data: { id: NYE, venueId: VENUE, date: day('2026-12-31'), eventName: 'ZZ NYE', category: 'THEMED_NIGHT', startTime: '22:00' } });
}
const input = (o: Partial<PosterInput> & Pick<PosterInput, 'from'>): PosterInput => ({ night: { residencyId: TABOO }, scope: 'standing', showsDate: false, showsGuest: false, ...o });
const upload = (bytes: Uint8Array) => ({ kind: 'UPLOAD' as const, bytes });

// ── The ten ──────────────────────────────────────────────────────────────

test('1 · a standing Taboo Tuesdays poster is every later Tuesday’s, by the standing rule — and its Drive copy is a JPEG of at most 1500 px', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const r = await savePoster(input({ from: upload(await image(2400, 3000, '#c03', 'webp')) }), t.deps);
		assert.equal(r.drive.status, 'STORED');
		assert.match(r.message, /every week — in Drive/);
		for (const week of [WEEK, '2027-01-04', '2027-01-11']) {
			const tue = (await weekPosters(week, tx)).find((n) => n.residencyId === TABOO);
			assert.ok(tue, `Taboo Tuesdays is on in ${week}`);
			assert.equal(tue.rule, 'standing');
			assert.equal(tue.posterUrl, `https://drive.google.com/file/d/${r.drive.fileId}/view`);
		}
		// The original kept as sent (webp); Drive gets a JPEG, its long side 1500 px, named .jpg.
		assert.deepEqual(t.posters.puts.map((p) => p.endsWith('.webp')), [true]);
		const [sent] = t.d.uploads;
		assert.equal(sent.mime, 'image/jpeg');
		assert.equal(sent.name, 'ZZ Poster Lounge - ZZ Taboo Tuesdays.jpg');
		const meta = await sharp(sent.bytes).metadata();
		assert.equal(meta.format, 'jpeg');
		assert.equal(Math.max(meta.width!, meta.height!), 1500);
		// Nothing about the night changed.
		const night = await tx.residency.findUniqueOrThrow({ where: { id: TABOO }, select: { startTime: true, lineup: true, lastConfirmed: true } });
		assert.deepEqual(night, { startTime: '21:00', lineup: [], lastConfirmed: null });
	}));

test('2 · Sat 2 Jan’s own poster beats the standing one; Sat 9 Jan gets the standing one', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const standing = await savePoster(input({ night: { residencyId: SATS }, from: upload(await image(800, 1000, '#036')) }), t.deps);
		const dated = await savePoster(input({ night: { residencyId: SATS }, scope: 'date', date: '2027-01-02', showsDate: true, showsGuest: true, from: upload(await image(800, 1000, '#063')) }), t.deps);
		const jan2 = (await weekPosters(WEEK, tx)).find((n) => n.residencyId === SATS && n.date === '2027-01-02')!;
		assert.equal(jan2.rule, 'date');
		assert.equal(jan2.posterUrl, `https://drive.google.com/file/d/${dated.drive.fileId}/view`);
		const jan9 = (await weekPosters('2027-01-04', tx)).find((n) => n.residencyId === SATS && n.date === '2027-01-09')!;
		assert.equal(jan9.rule, 'standing');
		assert.equal(jan9.posterUrl, `https://drive.google.com/file/d/${standing.drive.fileId}/view`);
		// The build pages' rows get the same, in place.
		const { rows } = await loadWeek(WEEK, tx);
		const mine = rows.filter((r) => r.residencyId === SATS);
		await markPosters(mine, tx);
		assert.deepEqual(mine.map((r) => [r.date, r.posterRule]), [['2027-01-02', 'date']]);
	}));

test('3 · a second standing poster retires the first, which stays in the history', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const first = await savePoster(input({ from: upload(await image(600, 800, '#111')) }), t.deps);
		const second = await savePoster(input({ from: upload(await image(600, 800, '#222')) }), t.deps);
		const list = await nightPosters({ residencyId: TABOO }, tx);
		assert.deepEqual(list.map((p) => [p.id, !!p.retiredAt]), [[second.id, false], [first.id, true]]);
		const tue = (await weekPosters(WEEK, tx)).find((n) => n.residencyId === TABOO)!;
		assert.equal(tue.posterUrl, `https://drive.google.com/file/d/${second.drive.fileId}/view`);
		assert.equal(t.d.uploads.length, 2, 'the retired poster’s Drive file stays — nothing is deleted');
	}));

test('4 · a standing poster that shows a guest is refused, with the “this date only” message — nothing stored', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		await assert.rejects(savePoster(input({ showsGuest: true, from: upload(await image(600, 800, '#333')) }), t.deps), (e: Error) => e.message === STANDING_IS_GENERIC);
		await assert.rejects(savePoster(input({ showsDate: true, from: upload(await image(600, 800, '#333')) }), t.deps), /this date only/);
		// A one-date night has no standing poster either.
		await assert.rejects(savePoster(input({ night: { occurrenceId: NYE }, from: upload(await image(600, 800, '#333')) }), t.deps), /this date only/);
		assert.equal(await tx.poster.count({ where: { residencyId: TABOO } }), 0);
		assert.equal(t.posters.puts.length, 0);
	}));

test('5 · “Use as poster” on an EVIDENCE flyer: in posters and Drive, a POSTER settlement — and it outlives inbox-media’s 90 days', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const bytes = await image(1080, 1350, '#906', 'jpeg');
		const at = new Date('2026-12-20T10:00:00Z');
		await tx.inboxContact.create({ data: { phone: '+999500000001', label: 'ZZ Collector', collector: true } });
		const m = await tx.inboxMessage.create({ data: { telnyxEventId: `zz-pf-evt-${Date.now()}`, direction: 'IN', contactPhone: '+999500000001', eventType: 'message.received', kind: 'IMAGE', sentAt: at, receivedAt: at, raw: {} } });
		const media = await tx.inboxMedia.create({
			data: { messageId: m.id, mimeType: 'image/jpeg', status: 'STORED', storagePath: 'sha256/zz-pf-flyer.jpg', sha256: 'zz-pf-flyer', bytes: bytes.length, storedAt: at, expiresAt: new Date(+at + 90 * 86_400_000) }
		});
		t.inbox.files.set('sha256/zz-pf-flyer.jpg', bytes);
		// Attached as evidence for Sat 2 Jan's Saturday Live (what "Lead from this flyer" → already in writes).
		await tx.inboxSettlement.create({
			data: { week: day(WEEK), senderPhone: '+999500000001', senderKind: 'flyer', residencyId: SATS, date: day('2027-01-02'), action: 'EVIDENCE', value: { flyer: true, mediaId: media.id, messageId: m.id, eventName: 'ZZ Saturday Live' }, messageIds: [m.id], appliedBy: 'TEST' }
		});
		const before = await flyerMarks([m.id], tx);
		assert.deepEqual(before[media.id].poster, { standing: true, done: null }, 'offered, standing choosable');

		const r = await posterFromFlyer({ mediaId: media.id, scope: 'date', showsDate: true, showsGuest: false }, t.deps);
		assert.match(r.message, /ZZ Saturday Live, 2027-01-02 only — in Drive/);
		const p = await tx.poster.findUniqueOrThrow({ where: { id: r.posterId } });
		assert.deepEqual([p.source, p.residencyId, p.date?.toISOString().slice(0, 10), p.messageId, p.driveStatus], ['WHATSAPP', SATS, '2027-01-02', m.id, 'STORED']);
		assert.ok(t.posters.files.has(p.storagePath), 'copied into the posters bucket');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { action: 'POSTER', messageIds: { has: m.id } } });
		assert.deepEqual([s.senderKind, (s.value as { posterId: string }).posterId, (s.value as { scope: string }).scope], ['flyer', p.id, 'date']);
		assert.match((await flyerPosterMarks([m.id], tx))[media.id].line, /→ poster: ZZ Saturday Live, 2027-01-02 only/);
		assert.match((await flyerMarks([m.id], tx))[media.id].poster!.done!, /poster/);

		// 91 days on: inbox-media's file is gone, the poster isn't.
		const later = new Date(+at + 91 * 86_400_000);
		assert.deepEqual(await expireDue({ db: tx, files: t.inbox.store, now: () => later }), { expired: 1, filesDeleted: 1 });
		assert.equal(t.inbox.files.size, 0);
		assert.ok(await posterFile(p.id, t.posters.store), 'the poster’s original is still served');
		const jan2 = (await weekPosters(WEEK, tx)).find((n) => n.residencyId === SATS && n.date === '2027-01-02')!;
		assert.equal(jan2.rule, 'date');
		// …and once expired, the flyer can't be made a poster again (the file is gone): the night page's upload is the way.
		await assert.rejects(posterFromFlyer({ mediaId: media.id, scope: 'date', showsDate: true, showsGuest: false }, t.deps), /no longer stored/);
	}));

test('6 · an Instagram link refused, a direct .jpg stored, a 12 MB image refused', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const jpg = await image(900, 1200, '#480', 'jpeg');
		const asked: string[] = [];
		const web: typeof fetch = async (u) => {
			asked.push(String(u));
			if (String(u).endsWith('/big.jpg')) return new Response(new Uint8Array(12 * 1024 * 1024) as BodyInit, { headers: { 'content-type': 'image/jpeg' } });
			if (String(u).endsWith('/moved')) return new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/p/C1abc/' } });
			return new Response(jpg as BodyInit, { headers: { 'content-type': 'image/jpeg' } });
		};
		const t = deps({ fetch: web });
		const on = (url: string) => input({ night: { occurrenceId: NYE }, scope: 'date', showsDate: true, from: { kind: 'URL', url } });
		await assert.rejects(savePoster(on('https://www.instagram.com/p/C1abc/'), t.deps), /post or profile page/);
		assert.equal(asked.length, 0, 'an Instagram link is never fetched');
		await assert.rejects(savePoster(on('https://cdn.example.com/moved'), t.deps), /post or profile page/, 'nor is one it redirects to');
		await assert.rejects(savePoster(on('https://cdn.example.com/big.jpg'), t.deps), /over 10 MB/);
		const ok = await savePoster({ ...on('https://cdn.example.com/flyers/nye.jpg'), originalUrl: 'https://www.instagram.com/p/C1abc/' }, t.deps);
		const p = await tx.poster.findUniqueOrThrow({ where: { id: ok.id } });
		assert.deepEqual([p.source, p.imageUrl, p.originalUrl, p.mimeType, p.width, p.height], ['URL', 'https://cdn.example.com/flyers/nye.jpg', 'https://www.instagram.com/p/C1abc/', 'image/jpeg', 900, 1200]);
		assert.equal(await tx.poster.count({ where: { occurrenceId: NYE } }), 1, 'the refused ones left nothing');
	}));

test('7 · the same image twice: one file, two rows', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const same = await image(700, 900, '#5a5');
		const a = await savePoster(input({ from: upload(same) }), t.deps);
		const b = await savePoster(input({ night: { residencyId: SATS }, from: upload(same) }), t.deps);
		assert.equal(t.posters.puts.length, 1);
		const [pa, pb] = await Promise.all([a, b].map((x) => tx.poster.findUniqueOrThrow({ where: { id: x.id } })));
		assert.equal(pa.storagePath, pb.storagePath);
		assert.notEqual(pa.id, pb.id);
	}));

test('8 · /api/posters?week=2026-12-28: one row per night, with the Drive link and the rule', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		const nye = await savePoster(input({ night: { occurrenceId: NYE }, scope: 'date', showsDate: true, from: upload(await image(600, 800, '#a00')) }), t.deps);
		await savePoster(input({ from: upload(await image(600, 800, '#0a0')) }), t.deps);
		const got = await weekPosters(WEEK, tx);
		const { rows } = await loadWeek(WEEK, tx);
		assert.equal(got.length, rows.length, 'every night of the week');
		assert.equal(new Set(got.map((n) => n.night)).size, got.length, 'once each');
		const mine = got.filter((n) => n.venue === 'ZZ Poster Lounge').map(({ eventName, date, rule, posterUrl }) => ({ eventName, date, rule, link: !!posterUrl }));
		assert.deepEqual(mine, [
			{ eventName: 'ZZ Taboo Tuesdays', date: '2026-12-29', rule: 'standing', link: true },
			{ eventName: 'ZZ NYE', date: '2026-12-31', rule: 'date', link: true },
			{ eventName: 'ZZ Saturday Live', date: '2027-01-02', rule: null, link: false }
		].sort((x, y) => x.date.localeCompare(y.date)));
		assert.equal(got.find((n) => n.night === NYE)!.posterUrl, `https://drive.google.com/file/d/${nye.drive.fileId}/view`);
	}));

test('9 · Drive fails: the poster is saved FAILED, the API says none; a retry stores its file id', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const t = deps();
		t.d.drive.failing = true;
		const r = await savePoster(input({ from: upload(await image(600, 800, '#00a')) }), t.deps);
		assert.equal(r.drive.status, 'FAILED');
		assert.match(r.message, /Drive copy failed \(Drive upload: HTTP 503\)/);
		let p = await tx.poster.findUniqueOrThrow({ where: { id: r.id } });
		assert.deepEqual([p.driveStatus, p.driveFileId, p.driveAttempts], ['FAILED', null, 1]);
		assert.ok(t.posters.files.has(p.storagePath), 'the poster itself is kept');
		assert.equal((await weekPosters(WEEK, tx)).find((n) => n.residencyId === TABOO)!.posterUrl, null);
		assert.deepEqual((await posterGaps(tx)).failed.map((f) => [f.id, f.href]), [[r.id, `/residencies/${TABOO}`]]);

		t.d.drive.failing = false;
		assert.deepEqual(await retryDrive(t.deps, { ids: [r.id] }), { stored: 1, failed: 0 });
		p = await tx.poster.findUniqueOrThrow({ where: { id: r.id } });
		assert.deepEqual([p.driveStatus, p.driveFileId, p.driveAttempts, p.driveError], ['STORED', 'drive-file-1', 2, null]);
		assert.equal((await weekPosters(WEEK, tx)).find((n) => n.residencyId === TABOO)!.rule, 'standing');
		assert.deepEqual((await posterGaps(tx)).failed, []);
		// Copying again changes nothing: one Drive file per poster.
		assert.equal((await copyToDrive(r.id, t.deps)).fileId, 'drive-file-1');
		assert.equal(t.d.uploads.length, 1);
	}));

test('10 · a revoked token: the poster is saved FAILED, and /posters shows the reconnect link', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		forgetToken();
		const key = Buffer.alloc(32, 7).toString('base64');
		await tx.driveGrant.deleteMany({});
		await tx.driveGrant.create({ data: { email: 'owner@example.test', refreshToken: sealToken(key, 'refresh-token-revoked'), folderId: 'folder-1', folderName: 'Posters - Library (dev)' } });
		const calls: string[] = [];
		const google: typeof fetch = async (u) => {
			calls.push(String(u));
			if (String(u).includes('oauth2.googleapis.com/token')) return Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, { status: 400 });
			return new Response('unexpected', { status: 500 });
		};
		const drive = googleDrive(tx, { clientId: 'id', clientSecret: 'secret', tokenKey: key, ownerEmail: 'owner@example.test', folderName: 'Posters - Library (dev)', fetch: google });
		const t = deps({ drive });
		const r = await savePoster(input({ from: upload(await image(600, 800, '#aa0')) }), t.deps);
		assert.equal(r.drive.status, 'FAILED');
		assert.match(r.drive.error!, /revoked or has expired — reconnect on \/posters/);
		assert.ok(calls.every((c) => c.includes('oauth2.googleapis.com/token')), 'nothing uploaded with a dead token');
		// What /posters reads: the grant revoked (→ the reconnect link), the poster in the failed list.
		const g = await grantState(tx);
		assert.deepEqual([g.connected, g.email], [false, 'owner@example.test']);
		assert.match(g.error!, /^invalid_grant/);
		assert.deepEqual((await posterGaps(tx)).failed.map((f) => f.id), [r.id]);
		// Until reconnected, retries don't even ask Google.
		const before = calls.length;
		assert.deepEqual(await retryDrive(t.deps, { ids: [r.id] }), { stored: 0, failed: 1 });
		assert.equal(calls.length, before);
		forgetToken();
	}));
