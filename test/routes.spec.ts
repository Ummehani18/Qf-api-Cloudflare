import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	ARABIC_VERSE,
	allChapters,
	get,
	installUpstream,
	json,
	resetAll,
	type UpstreamMock,
} from "./helpers";

let upstream: UpstreamMock;
beforeEach(() => {
	resetAll();
	upstream = installUpstream();
});
afterEach(resetAll);

describe("GET /api/quran/chapters", () => {
	it("returns chapter metadata with attribution", async () => {
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("application/json");
		const body = (await res.json()) as any;
		expect(body.data).toHaveLength(114);
		expect(body.data[0]).toMatchObject({ id: 1, nameSimple: "Chapter 1", versesCount: 5 });
		expect(body.meta.attribution).toBe("Quran data provided by Quran Foundation.");
	});

	it("requests granular scope and uses Production endpoints", async () => {
		await get("/api/quran/chapters");
		expect(upstream.tokenCalls[0].url.origin).toBe("https://oauth2.quran.foundation");
		expect(upstream.content[0].url.origin).toBe("https://apis.quran.foundation");
	});

	it("passes a valid language through and rejects an invalid one", async () => {
		expect((await get("/api/quran/chapters?language=ar")).status).toBe(200);
		expect(upstream.content.at(-1)!.url.searchParams.get("language")).toBe("ar");
		const bad = await get("/api/quran/chapters?language=EN");
		expect(bad.status).toBe(400);
		expect(((await bad.json()) as any).error.code).toBe("invalid_language");
	});
});

describe("GET /api/quran/juz/30", () => {
	it("returns exactly the 37 Surahs 78-114", async () => {
		const res = await get("/api/quran/juz/30");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.juzNumber).toBe(30);
		expect(data.chapters).toHaveLength(37);
		const ids = data.chapters.map((c: { id: number }) => c.id);
		expect(ids[0]).toBe(78);
		expect(ids.at(-1)).toBe(114);
		expect(ids).toEqual(Array.from({ length: 37 }, (_, i) => 78 + i));
	});

	it("refuses to return a partial Juz Amma", async () => {
		installUpstream({ "/chapters": () => json({ chapters: allChapters().filter((c) => c.id !== 100) }) });
		const res = await get("/api/quran/juz/30");
		expect(res.status).toBe(502);
		expect(((await res.json()) as any).error.code).toBe("upstream_error");
	});

	it("only supports juz 30", async () => {
		expect((await get("/api/quran/juz/29")).status).toBe(404);
	});
});

describe("GET /api/quran/chapters/:id/verses", () => {
	it("returns verses with Arabic text preserved exactly", async () => {
		const res = await get("/api/quran/chapters/112/verses");
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(body.data.chapterId).toBe(112);
		expect(body.data.verses[0].verseKey).toBe("112:1");
		expect(body.data.verses[0].textUthmani).toBe(ARABIC_VERSE);
		expect(body.pagination).toMatchObject({ currentPage: 1, totalRecords: 1 });
		expect(body.data.translationEditions).toEqual([]);
	});

	it("supports translations and returns edition and translator info", async () => {
		const res = await get("/api/quran/chapters/112/verses?translations=20");
		expect(res.status).toBe(200);
		const body = (await res.json()) as any;
		expect(upstream.content.some((c) => c.url.searchParams.get("translations") === "20")).toBe(true);
		expect(body.data.translationEditions).toEqual([
			{
				id: 20,
				name: "Saheeh International",
				authorName: "Saheeh International",
				slug: "en-sahih-international",
				languageName: "english",
			},
		]);
		// Provider text, including its footnote markup, is passed through untouched.
		expect(body.data.verses[0].translations[0].text).toContain("<sup foot_note=320204>1</sup>");
	});

	it("requests word data only when words=true", async () => {
		await get("/api/quran/chapters/112/verses");
		const plain = upstream.content.find((c) => c.url.pathname.includes("by_chapter"))!;
		expect(plain.url.searchParams.get("words")).not.toBe("true");

		await get("/api/quran/chapters/112/verses?words=true&page=2&perPage=10");
		const withWords = upstream.content.filter((c) => c.url.pathname.includes("by_chapter")).at(-1)!;
		expect(withWords.url.searchParams.get("words")).toBe("true");
		expect(withWords.url.searchParams.get("page")).toBe("2");
		expect(withWords.url.searchParams.get("per_page")).toBe("10");
	});

	it.each([
		["translations=0", "invalid_translations"],
		["translations=1234567", "invalid_translations"],
		["translations=abc", "invalid_translations"],
		["translations=1,2,3,4,5,6", "invalid_translations"],
		["words=maybe", "invalid_words"],
		["perPage=51", "invalid_perPage"],
		["perPage=0", "invalid_perPage"],
		["page=0", "invalid_page"],
		["page=1001", "invalid_page"],
		["evil=1", "unknown_query_parameter"],
		["page=1&page=2", "duplicate_query_parameter"],
	])("rejects query %s", async (query, code) => {
		const res = await get(`/api/quran/chapters/112/verses?${query}`);
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error.code).toBe(code);
		expect(upstream.content).toHaveLength(0);
	});

	it("rejects an unknown translation id", async () => {
		const res = await get("/api/quran/chapters/112/verses?translations=99999");
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).error.code).toBe("unknown_translation");
	});
});

describe("GET /api/quran/translations", () => {
	it("returns translation resources with translator names", async () => {
		const res = await get("/api/quran/translations");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data).toHaveLength(2);
		expect(data[0]).toMatchObject({ id: 20, name: "Saheeh International", authorName: "Saheeh International" });
	});
});

describe("GET /api/quran/reciters", () => {
	it("returns verse recitations and chapter reciters", async () => {
		const res = await get("/api/quran/reciters");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(data.recitations.map((r: any) => r.id)).toEqual([7, 2]);
		expect(data.recitations[0].reciterName).toBe("Mishari Rashid al-`Afasy");
		expect(data.chapterReciters[0]).toMatchObject({ id: 7, name: "Mishari Rashid al-`Afasy" });
	});
});

describe("GET /api/quran/chapters/:id/audio", () => {
	it("returns the chapter audio URL with reciter metadata", async () => {
		const res = await get("/api/quran/chapters/112/audio");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(upstream.content.some((c) => c.url.pathname.endsWith("/chapter_recitations/7/112"))).toBe(true);
		expect(data.chapterId).toBe(112);
		expect(data.audio.audioUrl).toBe("https://download.quranicaudio.com/qdc/mishari_al_afasy/murattal/112.mp3");
		expect(data.reciter).toMatchObject({ id: 7, name: "Mishari Rashid al-`Afasy" });
	});

	it("returns 404 for an unknown reciter", async () => {
		const res = await get("/api/quran/chapters/112/audio?reciter=999");
		expect(res.status).toBe(404);
		expect(((await res.json()) as any).error.code).toBe("reciter_not_found");
	});

	it("rejects a non-numeric reciter", async () => {
		const res = await get("/api/quran/chapters/112/audio?reciter=../../x");
		expect(res.status).toBe(400);
		expect(upstream.content).toHaveLength(0);
	});
});

describe("GET /api/quran/verses/:key/audio", () => {
	it("returns the verse audio URL with reciter metadata", async () => {
		const res = await get("/api/quran/verses/112:1/audio");
		expect(res.status).toBe(200);
		const { data } = (await res.json()) as any;
		expect(upstream.content.some((c) => c.url.pathname.endsWith("/recitations/7/by_ayah/112:1"))).toBe(true);
		expect(data.verseKey).toBe("112:1");
		expect(data.audio.audioUrl).toBe("https://verses.quran.com/Alafasy/mp3/112001.mp3");
		expect(data.reciter.id).toBe(7);
	});

	it("accepts a percent-encoded colon", async () => {
		expect((await get("/api/quran/verses/112%3A1/audio")).status).toBe(200);
	});
	it.each([
		["//mirrors.quranicaudio.com/everyayah/Husary_64kbps/112001.mp3", "https://mirrors.quranicaudio.com/everyayah/Husary_64kbps/112001.mp3"],
		["https://cdn.example.test/a/112001.mp3", "https://cdn.example.test/a/112001.mp3"],
		["http://cdn.example.test/a/112001.mp3", "https://cdn.example.test/a/112001.mp3"],
	])("plays %s from %s", async (url, expected) => {
		installUpstream({
			"/recitations/": () =>
				json({
					audio_files: [{ verse_key: "112:1", url }],
					pagination: { per_page: 10, current_page: 1, next_page: null, total_pages: 1, total_records: 1 },
				}),
		});
		const { data } = (await (await get("/api/quran/verses/112:1/audio")).json()) as any;
		expect(data.audio.audioUrl).toBe(expected);
	});

	it("returns 404 when the provider has no audio for the verse", async () => {
		installUpstream({ "/recitations/": () => json({ audio_files: [], pagination: { per_page: 10, current_page: 1, next_page: null, total_pages: 0, total_records: 0 } }) });
		const res = await get("/api/quran/verses/112:1/audio");
		expect(res.status).toBe(404);
	});
});

describe("validation of path parameters", () => {
	it.each(["0", "115", "999", "abc", "1.5", "-1", "01", "1e2", "%20", "1%2F2"])(
		"rejects Surah id %s",
		async (id) => {
			for (const suffix of ["verses", "audio"]) {
				const res = await get(`/api/quran/chapters/${id}/${suffix}`);
				expect(res.status).toBe(400);
				expect(((await res.json()) as any).error.code).toBe("invalid_chapter_id");
			}
			expect(upstream.content).toHaveLength(0);
		},
	);

	it.each(["1", "114", "78", "100"])("accepts Surah id %s", async (id) => {
		expect((await get(`/api/quran/chapters/${id}/verses`)).status).toBe(200);
	});

	it.each(["112", "0:1", "115:1", "112:0", "abc", "112:1:2", "112:", ":1", "112:-1", "1:1;rm", "112%3A1%3A2"])(
		"rejects verse key %s",
		async (key) => {
			const res = await get(`/api/quran/verses/${key}/audio`);
			expect(res.status).toBe(400);
			expect(((await res.json()) as any).error.code).toBe("invalid_verse_key");
			expect(upstream.content).toHaveLength(0);
		},
	);

	it("returns 404 for unknown routes", async () => {
		for (const path of ["/", "/api", "/api/quran", "/api/quran/chapters/1", "/api/quran/chapters/", "/proxy?url=https://evil.example"]) {
			const res = await get(path);
			expect(res.status, path).toBe(404);
		}
		expect(upstream.content).toHaveLength(0);
	});
});
