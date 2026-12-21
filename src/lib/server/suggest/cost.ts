// The estimated cost of a run, from its token counts. Anthropic's list prices
// per million tokens (first-party API); a 5-minute cache write is 1.25× input.
// An estimate for the footer — the Console's bill is the real figure.

const PER_MILLION: Record<string, { input: number; output: number; cacheRead: number }> = {
	'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
	'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2 },
	'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
	'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 }
};

export interface Tokens {
	input: number; //       uncached input
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** USD, for a model in the table; an unknown model is priced as Sonnet 5.5. */
export function costUsd(model: string, t: Tokens) {
	const p = PER_MILLION[model] ?? PER_MILLION['claude-sonnet-5-5'];
	return (t.input * p.input + t.cacheWrite * p.input * 1.25 + t.cacheRead * p.cacheRead + t.output * p.output) / 1_000_000;
}
