import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveLink, driveName, libraryFolder, nightOfRow, pickPoster, posterPath, privateHost, refuseImageUrl, sniffImage, type LivePoster } from './posters.ts';

test('sniffImage: JPEG, PNG and WebP by their bytes — anything else is not an image', () => {
	assert.equal(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
	assert.equal(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), 'image/png');
	assert.equal(sniffImage(new Uint8Array([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')])), 'image/webp');
	assert.equal(sniffImage(new Uint8Array(Buffer.from('<!doctype html><html>'))), null);
	assert.equal(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])), null, 'GIF is not taken');
});

test('posterPath: one file per sha256, named by its type', () => {
	assert.equal(posterPath('abc', 'image/webp'), 'sha256/abc.webp');
	assert.equal(posterPath('abc', 'image/jpeg'), 'sha256/abc.jpg');
});

test('refuseImageUrl: Instagram (and other) posts and profiles refused; a direct image link passes', () => {
	for (const u of ['https://www.instagram.com/p/C1abc/', 'https://instagram.com/tabootuesdays', 'https://instagr.am/p/x', 'https://www.facebook.com/events/1', 'https://x.com/a/status/1', 'https://www.tiktok.com/@a'])
		assert.match(refuseImageUrl(u) ?? '', /post or profile page/, u);
	assert.equal(refuseImageUrl('https://cdn.example.com/flyers/taboo.jpg'), null);
	assert.match(refuseImageUrl('ftp://example.com/a.jpg') ?? '', /http/);
	assert.match(refuseImageUrl('https://user:pw@example.com/a.jpg') ?? '', /./);
	assert.match(refuseImageUrl('http://127.0.0.1/a.jpg') ?? '', /./);
	assert.match(refuseImageUrl('http://192.168.1.10/a.jpg') ?? '', /./);
	assert.match(refuseImageUrl('not a url') ?? '', /./);
});

test('privateHost: loopback, private ranges and localhost', () => {
	for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '[::1]', '0.0.0.0']) assert.ok(privateHost(h), h);
	for (const h of ['example.com', '8.8.8.8', '172.32.0.1']) assert.ok(!privateHost(h), h);
});

test('driveName / driveLink / libraryFolder', () => {
	assert.equal(driveName('Cayenne', 'Taboo Tuesdays', null), 'Cayenne - Taboo Tuesdays.jpg');
	assert.equal(driveName('Cayenne', 'Taboo Tuesdays', '2027-01-05'), 'Cayenne - Taboo Tuesdays - 2027-01-05.jpg');
	assert.equal(driveLink('F1'), 'https://drive.google.com/file/d/F1/view');
	assert.equal(libraryFolder(true), 'Posters - Library (dev)');
	assert.equal(libraryFolder(false), 'Posters - Library');
});

const P = (o: Partial<LivePoster>): LivePoster => ({ id: 'p', residencyId: null, occurrenceId: null, date: null, showsDate: false, showsGuest: false, driveFileId: 'F', driveStatus: 'STORED', retiredAt: null, ...o });

test('pickPoster: the date’s own, else the standing one, else none', () => {
	const standing = P({ id: 's', residencyId: 'R' });
	const dated = P({ id: 'd', residencyId: 'R', date: '2027-01-02', showsGuest: true });
	assert.deepEqual(pickPoster({ residencyId: 'R', occurrenceId: null, date: '2027-01-02' }, [standing, dated]), { poster: dated, rule: 'date' });
	assert.deepEqual(pickPoster({ residencyId: 'R', occurrenceId: null, date: '2027-01-09' }, [standing, dated]), { poster: standing, rule: 'standing' });
	assert.equal(pickPoster({ residencyId: 'Q', occurrenceId: null, date: '2027-01-09' }, [standing, dated]), null);
	// A one-off's own poster.
	const one = P({ id: 'o', occurrenceId: 'O', showsDate: true });
	assert.deepEqual(pickPoster({ residencyId: null, occurrenceId: 'O', date: '2026-12-31' }, [one]), { poster: one, rule: 'date' });
	// An override row of R on 2 Jan gets R's dated poster.
	assert.deepEqual(pickPoster({ residencyId: 'R', occurrenceId: 'OV', date: '2027-01-02' }, [standing, dated])?.rule, 'date');
});

test('pickPoster: never a standing poster that names a date or guest, a retired one, or one not yet in Drive', () => {
	const n = { residencyId: 'R', occurrenceId: null, date: '2027-01-09' };
	assert.equal(pickPoster(n, [P({ residencyId: 'R', showsGuest: true })]), null);
	assert.equal(pickPoster(n, [P({ residencyId: 'R', retiredAt: '2027-01-01T00:00:00Z' })]), null);
	assert.equal(pickPoster(n, [P({ residencyId: 'R', driveStatus: 'FAILED', driveFileId: null })]), null);
	assert.equal(pickPoster(n, [P({ residencyId: 'R', driveStatus: 'PENDING', driveFileId: null })]), null);
});

test('nightOfRow: STANDING rows are the standing night on a date; OVERRIDE and ONE-OFF rows are dated rows', () => {
	assert.deepEqual(nightOfRow({ key: 'R|2027-01-05', kind: 'STANDING', residencyId: 'R', date: '2027-01-05' }), { residencyId: 'R', occurrenceId: null, date: '2027-01-05' });
	assert.deepEqual(nightOfRow({ key: 'OV', kind: 'OVERRIDE', residencyId: 'R', date: '2027-01-05' }), { residencyId: 'R', occurrenceId: 'OV', date: '2027-01-05' });
	assert.deepEqual(nightOfRow({ key: 'O', kind: 'ONE-OFF', date: '2026-12-31' }), { residencyId: null, occurrenceId: 'O', date: '2026-12-31' });
});
