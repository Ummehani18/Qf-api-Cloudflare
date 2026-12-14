import { ApiError } from "./errors";
import { ATTRIBUTION } from "./http";
import { withAuthRetry, type QuranClient } from "./quran-client";
import {
	DEFAULT_PER_PAGE,
	MAX_PAGE,
	MAX_PER_PAGE,
	assertAllowedParams,
	parseBooleanParam,
	parseChapterId,
	parseIntParam,
	parseLanguage,
	parseReciterId,
	parseTranslationIds,
	parseVerseKey,
} from "./validation";

/** Juz Amma (Juz 30) spans Surahs 78 to 114, which is 37 Surahs. */
export const JUZ_AMMA_FIRST_CHAPTER = 78;
export const JUZ_AMMA_LAST_CHAPTER = 114;
export const JUZ_AMMA_CHAPTER_COUNT = 37;

export interface RouteContext {
	url: URL;
	params: string[];
	client: () => QuranClient;
}

export interface RouteResult {
	data: unknown;
	pagination?: unknown;
}

export interface Route {
	pattern: RegExp;
	name: string;
	handler: (ctx: RouteContext) => Promise<RouteResult>;
}

const LANGUAGE_ONLY = ["language"] as const;

function languageOption(url: URL): { language?: never } | { language: string } {
	const language = parseLanguage(url);
	return language ? { language } : {};
}

async function chapters(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, LANGUAGE_ONLY);
	const options = languageOption(ctx.url);
	const data = await withAuthRetry(() => ctx.client().chapters.findAll(options as never));
	return { data };
}

async function juzAmma(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, LANGUAGE_ONLY);
	const options = languageOption(ctx.url);
	const all = await withAuthRetry(() => ctx.client().chapters.findAll(options as never));
	const data = all.filter((c) => c.id >= JUZ_AMMA_FIRST_CHAPTER && c.id <= JUZ_AMMA_LAST_CHAPTER);
	if (data.length !== JUZ_AMMA_CHAPTER_COUNT) {
		// Never return a partial Juz Amma as if it were complete.
		throw new ApiError(502, "upstream_error", "The Quran data provider returned incomplete chapter data.");
	}
	return { data: { juzNumber: 30, chapters: data } };
}

async function chapterVerses(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, ["translations", "words", "page", "perPage", "language"]);
	const chapterId = parseChapterId(ctx.params[0]);
	const translations = parseTranslationIds(ctx.url);
	const words = parseBooleanParam(ctx.url, "words");
	const page = parseIntParam(ctx.url, "page", 1, MAX_PAGE, 1);
	const perPage = parseIntParam(ctx.url, "perPage", 1, MAX_PER_PAGE, DEFAULT_PER_PAGE);
	const language = languageOption(ctx.url);

	const client = ctx.client();
	const [response, editions] = await Promise.all([
		withAuthRetry(() =>
			client.verses.findByChapterResponse(chapterId as never, {
				...language,
				page,
				perPage,
				words,
				...(translations.length > 0 ? { translations } : {}),
				fields: { textUthmani: true },
				translationFields: { resourceName: true, languageName: true },
				...(words ? { wordFields: { textUthmani: true } } : {}),
			} as never),
		),
		translations.length > 0
			? withAuthRetry(() => client.resources.findAllTranslations(language as never))
			: Promise.resolve(undefined),
	]);

	let translationEditions: unknown[] = [];
	if (editions) {
		const byId = new Map(editions.map((e) => [e.id, e]));
		const missing = translations.filter((id) => !byId.has(id));
		if (missing.length > 0) {
			throw new ApiError(400, "unknown_translation", `Unknown translation id: ${missing.join(", ")}.`);
		}
		translationEditions = translations.map((id) => {
			const e = byId.get(id)!;
			return {
				id: e.id,
				name: e.name,
				authorName: e.authorName,
				slug: e.slug,
				languageName: e.languageName,
			};
		});
	}

	// Never substitute another edition. Gaps in the provider's data are reported, not hidden.
	const missingTranslations: { verseKey: string; translationId: number }[] = [];
	for (const verse of response.verses) {
		for (const id of translations) {
			const found = verse.translations?.some(
				(t) => t.resourceId === id && typeof t.text === "string" && t.text.trim() !== "",
			);
			if (!found) missingTranslations.push({ verseKey: verse.verseKey, translationId: id });
		}
	}
	// An edition absent from every verse means the provider failed to deliver it at all.
	for (const id of translations) {
		const missingCount = missingTranslations.filter((m) => m.translationId === id).length;
		if (response.verses.length > 0 && missingCount === response.verses.length) {
			throw new ApiError(
				502,
				"translation_unavailable",
				`The Quran data provider returned no text for translation ${id}.`,
			);
		}
	}

	return {
		data: { chapterId, verses: response.verses, translationEditions, missingTranslations },
		pagination: response.pagination,
	};
}

async function translations(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, LANGUAGE_ONLY);
	const options = languageOption(ctx.url);
	const data = await withAuthRetry(() => ctx.client().resources.findAllTranslations(options as never));
	return { data };
}

async function reciters(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, LANGUAGE_ONLY);
	const options = languageOption(ctx.url);
	const client = ctx.client();
	// Verse-level audio uses `recitations` ids; chapter-level audio uses `chapterReciters` ids.
	const [recitations, chapterReciters] = await Promise.all([
		withAuthRetry(() => client.resources.findAllRecitations(options as never)),
		withAuthRetry(() => client.resources.findAllChapterReciters(options as never)),
	]);
	return { data: { recitations, chapterReciters } };
}

async function chapterAudio(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, ["reciter", "language"]);
	const chapterId = parseChapterId(ctx.params[0]);
	const reciterId = parseReciterId(ctx.url);
	const options = languageOption(ctx.url);
	const client = ctx.client();

	const [audio, reciterList] = await Promise.all([
		withAuthRetry(() => client.audio.findChapterRecitationById(reciterId, chapterId as never)),
		withAuthRetry(() => client.resources.findAllChapterReciters(options as never)),
	]);
	const reciter = reciterList.find((r) => String(r.id) === reciterId);
	if (!reciter) throw new ApiError(404, "reciter_not_found", "No chapter reciter exists with that id.");

	return {
		data: {
			chapterId,
			reciter,
			audio: {
				id: audio.id,
				chapterId: audio.chapterId,
				format: audio.format,
				fileSize: audio.fileSize,
				audioUrl: audio.audioUrl,
			},
		},
	};
}

/**
 * The playable URL of an ayah recitation file. Quran Foundation's audio docs say to use http(s)
 * URLs as they are and to prepend `https:` to protocol-relative `//host/...` URLs. The SDK's
 * `audioUrl` instead prefixes `https://verses.quran.com/` to protocol-relative URLs, which gives a
 * broken address (for example for the Husary and Tablawi recitations), so the raw `url` is used
 * whenever it is absolute or protocol-relative. Relative paths keep the SDK's normalised URL.
 */
export function ayahAudioUrl(file: { url?: unknown; audioUrl?: unknown }): string | null {
	const raw = typeof file.url === "string" ? file.url.trim() : "";
	if (/^https:\/\//i.test(raw)) return raw;
	// (http:// upgraded below so a browser on https never blocks the file as mixed content.)
	if (/^http:\/\//i.test(raw)) return `https://${raw.slice(7)}`;
	if (raw.startsWith("//")) return `https:${raw}`;
	const normalised = typeof file.audioUrl === "string" ? file.audioUrl.trim() : "";
	return /^https:\/\//i.test(normalised) ? normalised : null;
}

function playableAudioUrl(file: { url?: unknown; audioUrl?: unknown }): string {
	const url = ayahAudioUrl(file);
	if (!url) throw new ApiError(404, "not_found", "No audio was found for that verse.");
	return url;
}

async function verseAudio(ctx: RouteContext): Promise<RouteResult> {
	assertAllowedParams(ctx.url, ["reciter", "language"]);
	let rawKey: string;
	try {
		rawKey = decodeURIComponent(ctx.params[0]);
	} catch {
		rawKey = "";
	}
	const verseKey = parseVerseKey(rawKey);
	const reciterId = parseReciterId(ctx.url);
	const options = languageOption(ctx.url);
	const client = ctx.client();

	const [result, recitationList] = await Promise.all([
		withAuthRetry(() => client.audio.findVerseRecitationsByKey(verseKey as never, reciterId)),
		withAuthRetry(() => client.resources.findAllRecitations(options as never)),
	]);
	const reciter = recitationList.find((r) => String(r.id) === reciterId);
	if (!reciter) throw new ApiError(404, "reciter_not_found", "No recitation exists with that id.");
	const file = result.audioFiles.find((f) => f.verseKey === verseKey);
	if (!file) throw new ApiError(404, "not_found", "No audio was found for that verse.");

	return {
		data: {
			verseKey,
			reciter,
			audio: { verseKey: file.verseKey, audioUrl: playableAudioUrl(file), format: file.format },
		},
	};
}

export const routes: Route[] = [
	{ name: "chapters", pattern: /^\/api\/quran\/chapters$/, handler: chapters },
	{ name: "juz30", pattern: /^\/api\/quran\/juz\/30$/, handler: juzAmma },
	{ name: "chapterVerses", pattern: /^\/api\/quran\/chapters\/([^/]+)\/verses$/, handler: chapterVerses },
	{ name: "translations", pattern: /^\/api\/quran\/translations$/, handler: translations },
	{ name: "reciters", pattern: /^\/api\/quran\/reciters$/, handler: reciters },
	{ name: "chapterAudio", pattern: /^\/api\/quran\/chapters\/([^/]+)\/audio$/, handler: chapterAudio },
	{ name: "verseAudio", pattern: /^\/api\/quran\/verses\/([^/]+)\/audio$/, handler: verseAudio },
];

export function successBody(result: RouteResult) {
	return {
		data: result.data,
		...(result.pagination ? { pagination: result.pagination } : {}),
		meta: { attribution: ATTRIBUTION },
	};
}
