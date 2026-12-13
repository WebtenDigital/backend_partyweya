// A venue's numbers: every one found, in the order to try them, and which one a
// call actually answered. No labels — a bio's "0773814441 / 0703944142" says
// nothing about which is the manager's, and that is learned on a call.

export interface Numbers {
	phones: string[];
	verifiedPhone: string | null;
}

const digits = (n: string) => n.replace(/\D/g, '');
export const samePhone = (a: string, b: string) => digits(a) === digits(b);

/**
 * A number in E.164, Uganda the default: "0772 123 456", "256772123456",
 * "+256 (772) 123-456" and "772123456" are all +256772123456. A number already
 * written with its country (+44…, 00 44…) keeps it. Null when it can't be a
 * phone number. The one normaliser for the WhatsApp inbox and for comparing
 * against the register — whose numbers are compared through it, never rewritten.
 */
export function toE164(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const s = raw.trim().replace(/[\s\-().]/g, '');
	if (/^\+\d{8,15}$/.test(s)) return s;
	if (/^00\d{8,15}$/.test(s)) return `+${s.slice(2)}`;
	if (!/^\d+$/.test(s)) return null;
	if (/^256\d{9}$/.test(s)) return `+${s}`; //       2567… → +2567…
	if (/^0\d{9}$/.test(s)) return `+256${s.slice(1)}`; // 07… (and 04… landlines) → +256…
	if (/^7\d{8}$/.test(s)) return `+256${s}`; //      772123456, the leading 0 dropped
	return null; //                                    digits with no country we can be sure of
}

/** "0773814441 / 0703944142" or "0773814441, 0703944142", straight out of a bio. */
export function splitPhones(input: string | null | undefined): string[] {
	const out: string[] = [];
	for (const part of (input ?? '').split(/[/,]/)) {
		const n = part.trim();
		if (n && !out.some((o) => samePhone(o, n))) out.push(n);
	}
	return out;
}

/** How a list is shown and typed: joined with " / ". */
export const showPhones = (phones: string[]) => phones.join(' / ');

/** The number to dial: the one that was answered, else the first. */
export const dialNumber = (v: Numbers) => v.verifiedPhone ?? v.phones[0] ?? null;

/**
 * A new list, typed or pasted. Verification survives only while the verified
 * number is still on it — changing or removing it means nobody has answered
 * what's there now.
 */
export function withPhones(current: Numbers, phones: string[]) {
	const kept = current.verifiedPhone ? phones.find((p) => samePhone(p, current.verifiedPhone!)) : undefined;
	return kept ? { phones, verifiedPhone: kept } : { phones, verifiedPhone: null, phoneVerifiedAt: null };
}

/** A call reached someone on `answered`: it's the verified number, and goes first. */
export function answeredOn(phones: string[], answered: string) {
	const n = phones.find((p) => samePhone(p, answered)) ?? answered;
	return { phones: [n, ...phones.filter((p) => !samePhone(p, n))], verifiedPhone: n };
}
