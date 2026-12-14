import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ARABIC_VERSE,
	expectNoSecrets,
	get,
	installUpstream,
	json,
	resetAll,
	translationResources,
	type UpstreamMock,
} from "./helpers";

const KANNADA_TEXT = "ಹೇಳಿರಿ: ಅವನು ಅಲ್ಲಾಹನು, ಏಕೈಕನು.";
const ENGLISH_TEXT = "Say, He is Allah, [who is] One,";

const catalogue = [
	...translationResources,
	{
		id: 771,
		name: "Kannada Translation",
		author_name: "Kannada Translation",
		slug: "kannada-quran",
		language_name: "kannada",
		translated_name: { name: "Kannada Translation", language_name: "kannada" },
	},
];

const texts: Record<number, { text: string; name: string; lang: string }> = {
	20: { text: ENGLISH_TEXT, name: "Saheeh International", lang: "english" },
	771: { text: KANNADA_TEXT, name: "Kannada Translation", lang: "kannada" },
};

/** Fake verses endpoint that honours the `translations` query like the real API. */
function versesFor(omit: number[] = []) {
	return (url: URL) => {
		const ids = (url.searchParams.get("translations") ?? "")
			.split(",")
			.filter(Boolean)
			.map(Number)
			.filter((id) => !omit.includes(id) && id in texts);
		return json({
			verses: [
				{
					id: 6222,
					verse_number: 1,
					verse_key: "112:1",
					page_number: 604,
					juz_number: 30,
					text_uthmani: ARABIC_VERSE,
					...(ids.length > 0
						? {
								translations: ids.map((id) => ({
									id: 1000 + id,
									resource_id: id,
									resource_name: texts[id].name,
									language_name: texts[id].lang,
									text: texts[id].text,
								})),
							}
						: {}),
				},
			],
			pagination: { per_page: 50, current_page: 1, next_page: null, total_pages: 1, total_records: 1 },
		});
	};
}

let upstream: UpstreamMock;
const install = (verses = versesFor()) => {
	upstream = installUpstream({
		"/verses/by_chapter/": verses,
		"/resources/translations": () => json({ translations: catalogue }),
	});
};

beforeEach(() => {
	resetAll();
	install();
});
afterEach(resetAll);

const versesCalls = () => upstream.content.filter((c) => c.url.pathname.includes("by_chapter"));
const BASE = "/api/quran/chapters/112/verses";

describe("verses without translations (unchanged behaviour)", () => {
	it("returns Arabic only, empty translationEditions, and sends no translations to the provider", async () => {
		const res = await get(BASE);
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.verses[0].textUthmani).toBe(ARABIC_VERSE);
		expect(data.verses[0].translations).toBeUndefined();
		expect(data.translationEditions).toEqual([]);
		expect(versesCalls()[0].url.searchParams.has("translations")).toBe(false);
		// No catalogue lookup is needed when nothing is requested.
		expect(upstream.content.some((c) => c.url.pathname.endsWith("/resources/translations"))).toBe(false);
	});

	it("treats an empty translations value as none", async () => {
		const res = await get(`${BASE}?translations=`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as any).data.translationEditions).toEqual([]);
	});
});

describe("one translation", () => {
	it("returns English (20) with Arabic unchanged and edition metadata", async () => {
		const res = await get(`${BASE}?translations=20`);
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		const verse = data.verses[0];
		expect(verse.textUthmani).toBe(ARABIC_VERSE);
		expect(verse.translations).toHaveLength(1);
		expect(verse.translations[0]).toMatchObject({ resourceId: 20, text: ENGLISH_TEXT, resourceName: "Saheeh International" });
		expect(data.translationEditions).toEqual([
			{ id: 20, name: "Saheeh International", authorName: "Saheeh International", slug: "en-sahih-international", languageName: "english" },
		]);
		expect(versesCalls()[0].url.searchParams.get("translations")).toBe("20");
	});

	it("returns Kannada (771) exactly as provided", async () => {
		const res = await get(`${BASE}?translations=771`);
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.verses[0].textUthmani).toBe(ARABIC_VERSE);
		expect(data.verses[0].translations[0].text).toBe(KANNADA_TEXT);
		expect(data.translationEditions[0]).toMatchObject({ id: 771, languageName: "kannada", slug: "kannada-quran" });
	});
});

describe("multiple translations", () => {
	it("returns both editions in the requested order", async () => {
		const res = await get(`${BASE}?translations=771,20`);
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.verses[0].translations.map((t: any) => t.resourceId).sort()).toEqual([20, 771]);
		expect(data.translationEditions.map((e: any) => e.id)).toEqual([771, 20]);
		expect(versesCalls()[0].url.searchParams.get("translations")).toBe("771,20");
	});

	it("de-duplicates repeated ids", async () => {
		const res = await get(`${BASE}?translations=20,20`);
		expect(res.status).toBe(200);
		expect(((await res.json()) as any).data.translationEditions).toHaveLength(1);
	});
});

describe("invalid translation ids", () => {
	it.each([
		["abc"],
		["20,abc"],
		["0"],
		["-20"],
		["20.5"],
		["20,,771"],
		["20,"],
		[",20"],
		["20 771"],
		["1234567"],
		["1,2,3,4,5,6"],
		["20;DROP"],
		["%00"],
	])("rejects translations=%s with a clear 400", async (value) => {
		const res = await get(`${BASE}?translations=${value}`);
		expect(res.status).toBe(400);
		const { error } = (await res.json()) as any;
		expect(error.code).toBe("invalid_translations");
		expect(error.message).toMatch(/translations/);
		expect(upstream.content).toHaveLength(0);
	});

	it("rejects an id that is well-formed but not in the catalogue, without substituting another", async () => {
		const res = await get(`${BASE}?translations=20,99999`);
		expect(res.status).toBe(400);
		const { error } = (await res.json()) as any;
		expect(error.code).toBe("unknown_translation");
		expect(error.message).toContain("99999");
	});

	it("rejects repeated translations parameters", async () => {
		const res = await get(`${BASE}?translations=20&translations=771`);
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error.code).toBe("duplicate_query_parameter");
	});
});

describe("missing translation data and upstream errors", () => {
	it("fails with 502 when the provider omits a requested edition for every verse", async () => {
		install(versesFor([771]));
		const res = await get(`${BASE}?translations=20,771`);
		expect(res.status).toBe(502);
		expect(((await res.json()) as any).error.code).toBe("translation_unavailable");
	});

	it("reports a per-verse gap in missingTranslations without hiding or replacing it", async () => {
		// Mirrors real data: Surah 78 verse 2 has an empty Kannada (771) text at Quran Foundation.
		install(() => {
			const verse = (n: number, kannada: string) => ({
				id: n,
				verse_number: n,
				verse_key: `78:${n}`,
				text_uthmani: ARABIC_VERSE,
				translations: [
					{ id: n * 10, resource_id: 20, text: ENGLISH_TEXT },
					{ id: n * 10 + 1, resource_id: 771, text: kannada },
				],
			});
			return json({
				verses: [verse(1, KANNADA_TEXT), verse(2, "")],
				pagination: { per_page: 50, current_page: 1, next_page: null, total_pages: 1, total_records: 2 },
			});
		});
		const res = await get("/api/quran/chapters/78/verses?translations=20,771");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.missingTranslations).toEqual([{ verseKey: "78:2", translationId: 771 }]);
		expect(data.verses[1].translations.find((t: any) => t.resourceId === 771).text).toBe("");
		expect(data.verses[1].translations.find((t: any) => t.resourceId === 20).text).toBe(ENGLISH_TEXT);
	});

	it("reports no gaps when everything is present", async () => {
		const res = await get(`${BASE}?translations=20,771`);
		expect(((await res.json()) as any).data.missingTranslations).toEqual([]);
	});

	it("fails with 502 when the provider returns no translations at all", async () => {
		install(versesFor([20]));
		const res = await get(`${BASE}?translations=20`);
		expect(res.status).toBe(502);
		expect(((await res.json()) as any).error.code).toBe("translation_unavailable");
	});

	it("fails with 502 when the only verse has an empty translation text", async () => {
		install((url) => {
			const body = {
				verses: [{ id: 1, verse_number: 1, verse_key: "112:1", text_uthmani: ARABIC_VERSE, translations: [{ id: 1, resource_id: 20, text: "" }] }],
				pagination: { per_page: 50, current_page: 1, next_page: null, total_pages: 1, total_records: 1 },
			};
			return url ? json(body) : json(body);
		});
		const res = await get(`${BASE}?translations=20`);
		expect(res.status).toBe(502);
	});

	it.each([
		[401, 502, "upstream_auth_failed"],
		[403, 502, "upstream_forbidden"],
		[429, 429, "rate_limited"],
		[500, 502, "upstream_error"],
	])("maps a %s from the verses API to %s %s", async (upstreamStatus, status, code) => {
		install(() => json({ message: "internal detail ACCESS-TOKEN-VALUE-123" }, upstreamStatus));
		const res = await get(`${BASE}?translations=20`);
		expect(res.status).toBe(status);
		expect(((await res.clone().json()) as any).error.code).toBe(code);
		await expectNoSecrets(res);
	});

	it("maps a translation catalogue failure to a safe error", async () => {
		upstream = installUpstream({
			"/verses/by_chapter/": versesFor(),
			"/resources/translations": () => json({ message: "boom" }, 500),
		});
		const res = await get(`${BASE}?translations=20`);
		expect(res.status).toBe(502);
		expect(((await res.clone().json()) as any).error.code).toBe("upstream_error");
	});

	it("does not leak credentials in translation responses", async () => {
		await expectNoSecrets(await get(`${BASE}?translations=20,771`));
	});
});
