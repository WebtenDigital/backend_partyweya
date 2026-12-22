// The one tool Claude answers with: `suggest`, under a strict JSON schema, so
// the output always parses. Every field is required (strict tool use wants
// that); a value that doesn't apply is null or an empty list. Nights and
// messages are referred to by the short refs the input gives them (N1, M3),
// never by database ids — the server maps them back and checks them (check.ts).

import type Anthropic from '@anthropic-ai/sdk';

export const ACTIONS = ['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'ADD', 'OFFER', 'FLYER_LEAD'] as const;
export type SuggestActionName = (typeof ACTIONS)[number];
export const CONFIDENCES = ['EXACT', 'LIKELY', 'UNSURE'] as const;
export type Confidence = (typeof CONFIDENCES)[number];
export const OFFER_KINDS = ['DRINK', 'FOOD', 'ENTRY', 'THEME'] as const;
export const CATEGORIES = ['LIVE_BAND', 'DJ', 'KARAOKE', 'QUIZ', 'ACOUSTIC', 'POETRY', 'COMEDY', 'BRUNCH', 'PAGEANT', 'CONCERT', 'SPORTS_SCREENING', 'THEMED_NIGHT', 'MOVIE_NIGHT', 'OTHER'] as const; // the register's Category

export interface RawOffer {
	kind: (typeof OFFER_KINDS)[number];
	label: string;
	condition: string | null;
	until: string | null; //   YYYY-MM-DD
	scope: 'date' | 'weekly';
}
export interface RawNight {
	venueName: string; //       as the sender wrote it
	venueMatch: string | null; // the venue list's name it matched, or null
	venuePlace?: string | null; // the town or area the message names for the venue ("Hoima"), or null — checked against the match (place.ts)
	date: string; //            YYYY-MM-DD — the night's date (a weekly night: its first in or after the week)
	repeat: 'once' | 'weekly';
	name: string | null;
	acts: string[];
	category: (typeof CATEGORIES)[number] | null;
}
export interface RawPayload {
	startTime: string | null;
	endTime: string | null;
	price: string | null;
	lineup: string[];
	offer: RawOffer | null;
	night: RawNight | null;
	flyer: string | null; //    FLYER_LEAD: the flyer's message ref
}
export interface RawSuggestion {
	action: SuggestActionName;
	target: string | null; //   a night ref (N1); null for ADD and FLYER_LEAD
	payload: RawPayload;
	confidence: Confidence;
	reason: string;
	evidence: string[]; //      message refs (M2, M5)
}
export interface RawOutput {
	suggestions: RawSuggestion[];
	forYsm: string[];
}

const str = { type: 'string' } as const;
const strOrNull = { type: ['string', 'null'] } as const;
const strings = { type: 'array', items: { type: 'string' } } as const;

export const SUGGEST_TOOL: Anthropic.Tool = {
	name: 'suggest',
	description:
		'Return every suggestion for this sender’s week, and the notes for YSM, in one call. ' +
		'An empty suggestions list is a valid answer: no suggestion means leave the night as it is.',
	strict: true,
	input_schema: {
		type: 'object',
		additionalProperties: false,
		required: ['suggestions', 'forYsm'],
		properties: {
			suggestions: {
				type: 'array',
				items: {
					type: 'object',
					additionalProperties: false,
					required: ['action', 'target', 'payload', 'confidence', 'reason', 'evidence'],
					properties: {
						action: {
							type: 'string',
							enum: [...ACTIONS],
							description:
								'CONFIRM · TIME (confirm + time) · PRICE (set price) · LINEUP (this week’s lineup / who’s on) · OFF (off this week) · REMOVE (no longer plays here) · ADD (a night not in their list) · OFFER (add offer) · FLYER_LEAD (a collector’s flyer)'
						},
						target: { ...strOrNull, description: 'The night ref from THEIR NIGHTS (e.g. "N2"). null for ADD and FLYER_LEAD.' },
						payload: {
							type: 'object',
							additionalProperties: false,
							required: ['startTime', 'endTime', 'price', 'lineup', 'offer', 'night', 'flyer'],
							properties: {
								startTime: { ...strOrNull, description: '24-hour HH:MM. TIME, ADD, FLYER_LEAD.' },
								endTime: { ...strOrNull, description: '24-hour HH:MM when an end is stated; null for "till late".' },
								price: {
									...strOrNull,
									description:
										'PRICE, ADD, FLYER_LEAD: as stated, one part per tier joined by ";" — "Free", "Entry 20K", "Gate 30K; Advance 20K", "Adults 125K; Kids 4–10 75K", "Entry 20K; Table of 8 300K".'
								},
								lineup: { ...strings, description: 'LINEUP: everyone billed that date, the act(s) already billed first, then any guest. Else [].' },
								offer: {
									anyOf: [
										{ type: 'null' },
										{
											type: 'object',
											additionalProperties: false,
											required: ['kind', 'label', 'condition', 'until', 'scope'],
											properties: {
												kind: { type: 'string', enum: [...OFFER_KINDS] },
												label: { ...str, description: '"Half-price cocktails", "Free entry for ladies", "80s night"' },
												condition: { ...strOrNull, description: '"before 9pm", "with a bucket"' },
												until: { ...strOrNull, description: 'YYYY-MM-DD, the last day, when stated' },
												scope: { type: 'string', enum: ['date', 'weekly'], description: 'date: this date only; weekly: every week (a standing night)' }
											}
										}
									]
								},
								night: {
									anyOf: [
										{ type: 'null' },
										{
											type: 'object',
											additionalProperties: false,
											required: ['venueName', 'venueMatch', 'venuePlace', 'date', 'repeat', 'name', 'acts', 'category'],
											properties: {
												venueName: { ...str, description: 'The venue as the message or flyer writes it.' },
												venueMatch: {
													...strOrNull,
													description: 'The exact name from the VENUE LIST it matches, or null if none. A place named in the message must agree with the match’s zone or areas.'
												},
												venuePlace: { ...strOrNull, description: 'The town or area the message names for this venue ("Hoima" in "Arrows bar Hoima", "Kololo"), or null if none.' },
												date: { ...str, description: 'YYYY-MM-DD.' },
												repeat: { type: 'string', enum: ['once', 'weekly'] },
												name: { ...strOrNull, description: 'The night’s name when one is given ("Xmas Brunch"), else null.' },
												acts: { ...strings, description: 'Who is billed, as written.' },
												category: { anyOf: [{ type: 'null' }, { type: 'string', enum: [...CATEGORIES] }] }
											}
										}
									]
								},
								flyer: { ...strOrNull, description: 'FLYER_LEAD: the message ref of the flyer (e.g. "M4"). Else null.' }
							}
						},
						confidence: { type: 'string', enum: [...CONFIDENCES] },
						reason: { ...str, description: 'One line, plain English, quoting at most a few words of the message.' },
						evidence: { ...strings, description: 'The message refs it came from (e.g. ["M2"]). At least one.' }
					}
				}
			},
			forYsm: { ...strings, description: 'Short notes that are not actions: a call asked for, a voice note, "pending", a programme for another week, a conflict for Wednesday’s call.' }
		}
	}
};
