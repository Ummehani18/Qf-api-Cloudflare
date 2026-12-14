import { vi } from "vitest";
import { handleRequest, type AppEnv } from "../src/index";
import { resetQuranClientForTests } from "../src/quran-client";

export const SECRET = "test-client-secret-VALUE";
export const ACCESS_TOKEN = "ACCESS-TOKEN-VALUE-123";
export const CLIENT_ID = "test-client-id";
export const ALLOWED_ORIGIN = "https://app.littledeen.example";

export const TEST_ENV: AppEnv = {
	QF_CLIENT_ID: CLIENT_ID,
	QF_CLIENT_SECRET: SECRET,
	ALLOWED_ORIGINS: ALLOWED_ORIGIN,
};

/** Strings that must never appear in any response body, header or log line. */
export const FORBIDDEN_STRINGS = [SECRET, ACCESS_TOKEN, "Bearer", "authorization", "x-auth-token"];

export type UpstreamHandler = (url: URL, callNumber: number) => Response | Promise<Response>;

export interface UpstreamCall {
	method: string;
	url: URL;
}

const CONTENT_PREFIX = "/content/api/v4";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});

// ---- Upstream fixtures. Wire format is snake_case; the SDK converts it to camelCase. ----

export const ARABIC_VERSE = "قُلْ هُوَ ٱللَّهُ أَحَدٌ";

export function chapterFixture(id: number) {
	return {
		id,
		revelation_place: "makkah",
		revelation_order: id,
		bismillah_pre: id !== 1 && id !== 9,
		name_simple: `Chapter ${id}`,
		name_complex: `Chapter ${id}`,
		name_arabic: `سورة ${id}`,
		verses_count: 5,
		pages: [id, id],
		translated_name: { language_name: "english", name: `Chapter ${id}` },
	};
}

export const allChapters = () => Array.from({ length: 114 }, (_, i) => chapterFixture(i + 1));

export const translationResources = [
	{
		id: 20,
		name: "Saheeh International",
		author_name: "Saheeh International",
		slug: "en-sahih-international",
		language_name: "english",
		translated_name: { name: "Saheeh International", language_name: "english" },
	},
	{
		id: 85,
		name: "M.A.S. Abdel Haleem",
		author_name: "Abdul Haleem",
		slug: "en-haleem",
		language_name: "english",
		translated_name: { name: "M.A.S. Abdel Haleem", language_name: "english" },
	},
];

export const recitationResources = [
	{ id: 7, reciter_name: "Mishari Rashid al-`Afasy", style: null, translated_name: { name: "Mishari Rashid al-`Afasy", language_name: "english" } },
	{ id: 2, reciter_name: "AbdulBaset AbdulSamad", style: "Murattal", translated_name: { name: "AbdulBaset AbdulSamad", language_name: "english" } },
];

export const chapterReciterResources = [
	{ id: 7, reciter_id: 7, name: "Mishari Rashid al-`Afasy", beta: false, style: { name: "Murattal" }, qirat: { name: "Hafs" }, translated_name: { name: "Mishari Rashid al-`Afasy", language_name: "english" } },
];

export const versesBody = () => ({
	verses: [
		{
			id: 6222,
			verse_number: 1,
			verse_key: "112:1",
			hizb_number: 60,
			rub_el_hizb_number: 240,
			page_number: 604,
			juz_number: 30,
			text_uthmani: ARABIC_VERSE,
			translations: [
				{ id: 96391, resource_id: 20, resource_name: "Saheeh International", text: 'Say, "He is Allah, [who is] One,<sup foot_note=320204>1</sup>' },
			],
		},
	],
	pagination: { per_page: 50, current_page: 1, next_page: null, total_pages: 1, total_records: 1 },
});

export const defaultUpstream: Record<string, UpstreamHandler> = {
	"/chapters": () => json({ chapters: allChapters() }),
	"/verses/by_chapter/": () => json(versesBody()),
	"/resources/translations": () => json({ translations: translationResources }),
	"/resources/recitations": () => json({ recitations: recitationResources }),
	"/resources/chapter_reciters": () => json({ reciters: chapterReciterResources }),
	"/chapter_recitations/": () =>
		json({ audio_file: { id: 1133, chapter_id: 112, file_size: 356480, format: "mp3", audio_url: "https://download.quranicaudio.com/qdc/mishari_al_afasy/murattal/112.mp3" } }),
	"/recitations/": () =>
		json({
			audio_files: [{ verse_key: "112:1", url: "Alafasy/mp3/112001.mp3" }],
			pagination: { per_page: 10, current_page: 1, next_page: null, total_pages: 1, total_records: 1 },
		}),
};

export interface UpstreamMock {
	content: UpstreamCall[];
	tokenCalls: UpstreamCall[];
}

/**
 * Replace global fetch with a mock of oauth2.quran.foundation and apis.quran.foundation.
 * `overrides` are keyed by content-path prefix (after /content/api/v4) and replace the defaults.
 * `token` overrides the OAuth token endpoint.
 */
export function installUpstream(
	overrides: Record<string, UpstreamHandler> = {},
	token?: UpstreamHandler,
): UpstreamMock {
	const mock: UpstreamMock = { content: [], tokenCalls: [] };
	const handlers = { ...defaultUpstream, ...overrides };
	const counters = new Map<string, number>();

	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
			const method = init?.method ?? "GET";

			if (url.pathname.endsWith("/oauth2/token")) {
				mock.tokenCalls.push({ method, url });
				if (token) return token(url, mock.tokenCalls.length);
				return json({ access_token: ACCESS_TOKEN, token_type: "bearer", expires_in: 3600 });
			}

			if (url.pathname.startsWith(CONTENT_PREFIX)) {
				mock.content.push({ method, url });
				const path = url.pathname.slice(CONTENT_PREFIX.length);
				// Longest matching prefix wins so "/recitations/" does not shadow "/resources/recitations".
				const key = Object.keys(handlers)
					.filter((prefix) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix))
					.sort((a, b) => b.length - a.length)[0];
				if (!key) return json({ error: "unmocked" }, 599);
				const n = (counters.get(key) ?? 0) + 1;
				counters.set(key, n);
				return handlers[key](url, n);
			}

			return json({ error: `unmocked host ${url.host}` }, 599);
		}),
	);
	return mock;
}

export function resetAll(): void {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	resetQuranClientForTests();
}

export async function get(
	path: string,
	options: { env?: AppEnv; headers?: Record<string, string>; method?: string } = {},
): Promise<Response> {
	const request = new Request(`https://api.test${path}`, {
		method: options.method ?? "GET",
		headers: options.headers,
	});
	return handleRequest(request, options.env ?? TEST_ENV);
}

export async function expectNoSecrets(response: Response, extraLogs: string[] = []): Promise<void> {
	const haystack = [
		await response.clone().text(),
		JSON.stringify([...response.headers.entries()]),
		...extraLogs,
	]
		.join("\n")
		.toLowerCase();
	for (const secret of FORBIDDEN_STRINGS) {
		if (haystack.includes(secret.toLowerCase())) {
			throw new Error(`Response or logs leaked forbidden string: ${secret}`);
		}
	}
}
