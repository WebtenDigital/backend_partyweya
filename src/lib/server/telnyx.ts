// Telnyx webhook signatures. Telnyx signs `${telnyx-timestamp}|${raw body}`
// with Ed25519; the signature header is base64. Verified against the exact
// bytes received — never a re-serialised JSON — and refused when the
// timestamp is more than five minutes from now.
//
// The public key (TELNYX_PUBLIC_KEY, Mission Control → Keys & Credentials →
// Public Key) is base64. Telnyx's own samples disagree on what's inside —
// the raw 32-byte key (Go, C#) or a DER SubjectPublicKeyInfo (Java) — so both
// are accepted, and a PEM too.

import { createPublicKey, verify, type KeyObject } from 'node:crypto';

export const TOLERANCE_SECONDS = 5 * 60;
// The DER prefix that wraps a raw 32-byte Ed25519 key as a SubjectPublicKeyInfo.
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function publicKeyFrom(configured: string): KeyObject {
	const k = configured.trim();
	if (k.startsWith('-----BEGIN')) return createPublicKey(k);
	const bytes = Buffer.from(k, 'base64');
	const der = bytes.length === 32 ? Buffer.concat([ED25519_SPKI_PREFIX, bytes]) : bytes;
	return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export type Verdict = { ok: true } | { ok: false; reason: string };

export function verifyTelnyx(o: { rawBody: string; signature: string | null; timestamp: string | null; publicKey: string; now?: Date }): Verdict {
	if (!o.signature || !o.timestamp) return { ok: false, reason: 'missing signature headers' };
	const ts = Number(o.timestamp);
	if (!Number.isFinite(ts)) return { ok: false, reason: 'bad timestamp' };
	const age = (o.now ?? new Date()).getTime() / 1000 - ts;
	if (Math.abs(age) > TOLERANCE_SECONDS) return { ok: false, reason: `timestamp ${Math.round(age)} s off` };
	let key: KeyObject;
	try {
		key = publicKeyFrom(o.publicKey);
	} catch {
		return { ok: false, reason: 'unreadable public key' };
	}
	const good = verify(null, Buffer.from(`${o.timestamp}|${o.rawBody}`, 'utf8'), key, Buffer.from(o.signature, 'base64'));
	return good ? { ok: true } : { ok: false, reason: 'signature does not match' };
}
