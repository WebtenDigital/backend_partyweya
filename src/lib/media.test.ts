// Inbox media (stage 1c), the pure part: what's stored, how it shows, sizes, expiry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiryOf, expiryPlan, imageSize, mediaNote, pathFor, retryable, sizeLabel, sourceOf, storeAs, viewOf, type Held } from './inbox/media.ts';

test('type filter: images and documents by their own MIME type; never voice, audio, video or stickers', () => {
	assert.equal(storeAs('IMAGE', 'image/jpeg'), 'image');
	assert.equal(storeAs('IMAGE', 'image/heic'), 'image');
	assert.equal(storeAs('DOCUMENT', 'image/jpeg'), 'image'); //       a photo sent "as a document" is an image
	assert.equal(storeAs('DOCUMENT', 'application/pdf'), 'pdf');
	assert.equal(storeAs('DOCUMENT', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'file');
	assert.equal(storeAs('DOCUMENT', 'video/mp4'), null); //           a video as a document is still a video
	assert.equal(storeAs('DOCUMENT', 'audio/ogg'), null);
	for (const kind of ['VOICE', 'AUDIO', 'VIDEO', 'STICKER']) assert.equal(storeAs(kind, 'image/webp'), null, kind);
	assert.equal(storeAs('TEXT', 'image/jpeg'), null);
	assert.equal(storeAs('IMAGE', 'image/gif'), null); //              not one of the four image types
	assert.equal(storeAs('IMAGE', 'IMAGE/JPEG; charset=binary'), 'image');
});

test('shown inline only where every browser can draw it: HEIC and other files are links', () => {
	assert.deepEqual(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf', 'application/msword'].map(viewOf), ['image', 'image', 'image', 'file', 'pdf', 'file']);
});

test('where to fetch: the coexistence shape and the messaging shape; no https link, nothing', () => {
	assert.deepEqual(sourceOf({ id: 'm1', url: 'https://rcs.telnyxcloudstorage.com/a/b', mime_type: 'application/pdf', filename: 'Flyer.pdf' }), {
		url: 'https://rcs.telnyxcloudstorage.com/a/b', mime: 'application/pdf', fileName: 'Flyer.pdf'
	});
	assert.deepEqual(sourceOf([{ url: 'https://x.example/p.png', content_type: 'image/png' }]), { url: 'https://x.example/p.png', mime: 'image/png', fileName: null });
	assert.equal(sourceOf({ id: 'media-1', mime_type: 'image/jpeg' }), null);
	assert.equal(sourceOf({ url: 'http://plain.example/x' }), null);
	assert.equal(sourceOf(null), null);
});

test('dedup: the storage path is the content’s hash, so the same flyer twice is one file', () => {
	const h = 'ab'.repeat(32);
	assert.equal(pathFor(h, 'image/jpeg', null), `sha256/${h}.jpg`);
	assert.equal(pathFor(h, 'image/jpeg', 'IMG-2026.JPEG'), `sha256/${h}.jpg`); // by type, not by name
	assert.equal(pathFor(h, 'application/vnd.ms-excel', 'Rates.XLS'), `sha256/${h}.xls`);
	assert.equal(pathFor(h, 'application/octet-stream', null), `sha256/${h}.bin`);
	assert.equal(+expiryOf(new Date('2026-12-15T10:00:00Z')), +new Date('2027-03-15T10:00:00Z'));
});

test('image sizes read from PNG, JPEG and WebP headers', () => {
	const png = new Uint8Array(24);
	png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x04, 0x38, 0, 0, 0x07, 0x80]);
	assert.deepEqual(imageSize(png), { width: 1080, height: 1920 });
	// JPEG: SOI, an APP0 segment, then SOF0 with height 1350, width 1080.
	const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x05, 0x46, 0x04, 0x38, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	assert.deepEqual(imageSize(jpeg), { width: 1080, height: 1350 });
	const webp = new Uint8Array(30);
	webp.set([...'RIFF'].map((c) => c.charCodeAt(0)), 0);
	webp.set([...'WEBPVP8X'].map((c) => c.charCodeAt(0)), 8);
	webp.set([0x37, 0x04, 0x00, 0x7f, 0x07, 0x00], 24); // 1080 × 1920, stored minus one
	assert.deepEqual(imageSize(webp), { width: 1080, height: 1920 });
	assert.equal(imageSize(new TextEncoder().encode('%PDF-1.7')), null);
});

test('expiry: a shared file goes only when no unexpired row still points at it', () => {
	const now = new Date('2027-03-20T00:00:00Z');
	const row = (id: string, path: string | null, expires: string | null, status: Held['status'] = 'STORED'): Held => ({ id, storagePath: path, status, expiresAt: expires ? new Date(expires) : null });
	const plan = expiryPlan(
		[
			row('a', 'sha256/flyer.jpg', '2027-03-15T00:00:00Z'), //  expired…
			row('b', 'sha256/flyer.jpg', '2027-04-01T00:00:00Z'), //  …but the same flyer, sent again, isn't: the file stays
			row('c', 'sha256/menu.pdf', '2027-03-19T00:00:00Z'), //   expired, alone: the file goes
			row('d', 'sha256/menu.pdf', '2027-03-01T00:00:00Z', 'EXPIRED'), // already expired: nothing to do
			row('e', 'sha256/old.png', '2027-03-18T00:00:00Z'), //    expired…
			row('f', 'sha256/old.png', '2027-03-19T00:00:00Z'), //    …and so is its twin: one delete
			row('g', null, null, 'FAILED')
		],
		now
	);
	assert.deepEqual(plan.expire.sort(), ['a', 'c', 'e', 'f']);
	assert.deepEqual(plan.deleteFiles.sort(), ['sha256/menu.pdf', 'sha256/old.png']);
});

test('retry and the notes a thread shows', () => {
	assert.equal(retryable({ status: 'FAILED', attempts: 3 }), true);
	assert.equal(retryable({ status: 'FAILED', attempts: 10 }), false);
	assert.equal(retryable({ status: 'STORED', attempts: 1 }), false);
	assert.equal(mediaNote({ status: 'FAILED', attempts: 2 }), 'couldn’t fetch — retrying');
	assert.equal(mediaNote({ status: 'FAILED', attempts: 10 }), 'failed after 10 tries');
	assert.equal(mediaNote({ status: 'EXPIRED', attempts: 1 }), 'flyer deleted after 90 days');
	assert.deepEqual([sizeLabel(812 * 1024), sizeLabel(4.2 * 1024 * 1024), sizeLabel(312 * 1024 * 1024)], ['812 KB', '4.2 MB', '312 MB']);
	assert.deepEqual([sizeLabel(0), sizeLabel(300)], ['0 KB', '1 KB']);
});
