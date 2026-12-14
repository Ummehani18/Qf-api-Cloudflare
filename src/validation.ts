import { ApiError } from "./errors";

export const MAX_CHAPTER_ID = 114;
export const MAX_URL_LENGTH = 2048;
export const MAX_TRANSLATIONS = 5;
export const MAX_PER_PAGE = 50;
export const DEFAULT_PER_PAGE = 50;
export const MAX_PAGE = 1000;
export const DEFAULT_RECITER_ID = "7";

const badRequest = (code: string, message: string) => new ApiError(400, code, message);

export function parseChapterId(raw: string): number {
	if (!/^[1-9]\d{0,2}$/.test(raw)) {
		throw badRequest("invalid_chapter_id", `Surah id must be an integer from 1 to ${MAX_CHAPTER_ID}.`);
	}
	const id = Number(raw);
	if (id > MAX_CHAPTER_ID) {
		throw badRequest("invalid_chapter_id", `Surah id must be an integer from 1 to ${MAX_CHAPTER_ID}.`);
	}
	return id;
}

/** Verse key format "chapter:verse", e.g. "112:3". Verse upper bound is enforced by the upstream API. */
export function parseVerseKey(raw: string): string {
	const match = /^([1-9]\d{0,2}):([1-9]\d{0,2})$/.exec(raw);
	if (!match || Number(match[1]) > MAX_CHAPTER_ID) {
		throw badRequest("invalid_verse_key", 'Verse key must look like "chapter:verse", for example "112:3".');
	}
	return `${Number(match[1])}:${Number(match[2])}`;
}

/** Reject query parameters that the route does not define. */
export function assertAllowedParams(url: URL, allowed: readonly string[]): void {
	for (const key of url.searchParams.keys()) {
		if (!allowed.includes(key)) {
			throw badRequest("unknown_query_parameter", `Unsupported query parameter "${key.slice(0, 40)}".`);
		}
	}
	for (const key of allowed) {
		if (url.searchParams.getAll(key).length > 1) {
			throw badRequest("duplicate_query_parameter", `Query parameter "${key}" may only be given once.`);
		}
	}
}

export function parseLanguage(url: URL): string | undefined {
	const raw = url.searchParams.get("language");
	if (raw === null) return undefined;
	if (!/^[a-z]{2,3}$/.test(raw)) {
		throw badRequest("invalid_language", "language must be a 2-3 letter lowercase code, for example \"en\".");
	}
	return raw;
}

export function parseIntParam(url: URL, name: string, min: number, max: number, fallback: number): number {
	const raw = url.searchParams.get(name);
	if (raw === null) return fallback;
	if (!/^\d{1,6}$/.test(raw)) {
		throw badRequest(`invalid_${name}`, `${name} must be an integer from ${min} to ${max}.`);
	}
	const value = Number(raw);
	if (value < min || value > max) {
		throw badRequest(`invalid_${name}`, `${name} must be an integer from ${min} to ${max}.`);
	}
	return value;
}

export function parseBooleanParam(url: URL, name: string): boolean {
	const raw = url.searchParams.get(name);
	if (raw === null) return false;
	if (raw === "true" || raw === "1") return true;
	if (raw === "false" || raw === "0") return false;
	throw badRequest(`invalid_${name}`, `${name} must be "true" or "false".`);
}

/** Comma-separated translation resource ids, e.g. "20,85". */
export function parseTranslationIds(url: URL): number[] {
	const raw = url.searchParams.get("translations");
	if (raw === null || raw === "") return [];
	const parts = raw.split(",");
	if (parts.length > MAX_TRANSLATIONS) {
		throw badRequest("invalid_translations", `At most ${MAX_TRANSLATIONS} translations may be requested.`);
	}
	const ids = new Set<number>();
	for (const part of parts) {
		if (!/^[1-9]\d{0,5}$/.test(part)) {
			throw badRequest("invalid_translations", "translations must be a comma-separated list of numeric ids.");
		}
		ids.add(Number(part));
	}
	return [...ids];
}

/** Reciter / recitation resource id as a numeric string. */
export function parseReciterId(url: URL): string {
	const raw = url.searchParams.get("reciter");
	if (raw === null) return DEFAULT_RECITER_ID;
	if (!/^[1-9]\d{0,5}$/.test(raw)) {
		throw badRequest("invalid_reciter", "reciter must be a numeric reciter id.");
	}
	return raw;
}
