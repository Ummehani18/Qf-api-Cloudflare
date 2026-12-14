import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { handleRequest, type AppEnv } from "../../src/index";
import { resetQuranClientForTests } from "../../src/quran-client";

/** Parse KEY=VALUE lines from .dev.vars without printing or logging any value. */
function loadDevVars(): Record<string, string> {
	const file = path.resolve(process.cwd(), ".dev.vars");
	if (!fs.existsSync(file)) return {};
	const vars: Record<string, string> = {};
	for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const i = trimmed.indexOf("=");
		if (i < 1) continue;
		vars[trimmed.slice(0, i).trim()] = trimmed.slice(i + 1).trim().replace(/^["']|["']$/g, "");
	}
	return vars;
}

let env: AppEnv;

async function live(pathAndQuery: string): Promise<{ status: number; body: any }> {
	const res = await handleRequest(new Request(`https://live.test${pathAndQuery}`), env);
	return { status: res.status, body: await res.json() };
}

beforeAll(() => {
	const vars = loadDevVars();
	if (!vars.QF_CLIENT_ID || !vars.QF_CLIENT_SECRET) {
		// Fail loudly: a skipped live test must never be mistaken for a pass.
		throw new Error("QF_CLIENT_ID / QF_CLIENT_SECRET not found in .dev.vars; cannot run live tests.");
	}
	env = { QF_CLIENT_ID: vars.QF_CLIENT_ID, QF_CLIENT_SECRET: vars.QF_CLIENT_SECRET, ALLOWED_ORIGINS: "" };
	resetQuranClientForTests();
});

describe("live Quran Foundation Production API", () => {
	it("authenticates and returns all 114 chapters", async () => {
		const { status, body } = await live("/api/quran/chapters");
		expect(status).toBe(200);
		expect(body.data).toHaveLength(114);
		expect(body.data[111]).toMatchObject({ id: 112, nameSimple: "Al-Ikhlas", versesCount: 4 });
	});

	it("returns all 37 Surahs of Juz Amma (78-114)", async () => {
		const { status, body } = await live("/api/quran/juz/30");
		expect(status).toBe(200);
		expect(body.data.chapters).toHaveLength(37);
		expect(body.data.chapters.map((c: { id: number }) => c.id)).toEqual(
			Array.from({ length: 37 }, (_, i) => 78 + i),
		);
	});

	it("returns verses with Arabic text and a named translation edition", async () => {
		const { status, body } = await live("/api/quran/chapters/112/verses?translations=20");
		expect(status).toBe(200);
		expect(body.data.verses).toHaveLength(4);
		expect(body.data.verses[0].verseKey).toBe("112:1");
		expect(body.data.verses[0].textUthmani).toMatch(/[\u0600-\u06FF]/);
		expect(body.data.verses[0].translations[0].resourceId).toBe(20);
		expect(body.data.translationEditions[0]).toMatchObject({ id: 20 });
		expect(body.data.translationEditions[0].name).toBeTruthy();
		expect(body.data.translationEditions[0].authorName).toBeTruthy();
	});

	it("returns English (20) and Kannada (771) for every verse of Surah 78", async () => {
		const { status, body } = await live("/api/quran/chapters/78/verses?translations=20,771");
		expect(status).toBe(200);
		expect(body.data.verses).toHaveLength(40);
		expect(body.data.translationEditions.map((e: { id: number }) => e.id)).toEqual([20, 771]);
		// Quran Foundation's Kannada edition has gaps (e.g. 78:2); the Worker must report them.
		const missing = new Set(
			body.data.missingTranslations.map((m: { verseKey: string; translationId: number }) => `${m.verseKey}/${m.translationId}`),
		);
		for (const verse of body.data.verses) {
			expect(verse.textUthmani).toMatch(/[\u0600-\u06FF]/);
			const byId = new Map(verse.translations.map((t: { resourceId: number; text: string }) => [t.resourceId, t.text]));
			expect(byId.get(20)).toMatch(/[A-Za-z]/);
			if (missing.has(`${verse.verseKey}/771`)) expect((byId.get(771) as string).trim()).toBe("");
			else expect(byId.get(771)).toMatch(/[\u0C80-\u0CFF]/);
		}
		expect(missing.has("78:2/771")).toBe(true);
	});

	it("returns word data when requested", async () => {
		const { status, body } = await live("/api/quran/chapters/112/verses?words=true&perPage=1");
		expect(status).toBe(200);
		expect(body.data.verses[0].words.length).toBeGreaterThan(0);
	});

	it("lists translations", async () => {
		const { status, body } = await live("/api/quran/translations");
		expect(status).toBe(200);
		expect(body.data.length).toBeGreaterThan(10);
		expect(body.data.some((t: { id: number }) => t.id === 20)).toBe(true);
	});

	it("lists reciters", async () => {
		const { status, body } = await live("/api/quran/reciters");
		expect(status).toBe(200);
		expect(body.data.recitations.length).toBeGreaterThan(3);
		expect(body.data.chapterReciters.length).toBeGreaterThan(3);
	});

	it("returns chapter audio metadata", async () => {
		const { status, body } = await live("/api/quran/chapters/112/audio");
		expect(status).toBe(200);
		expect(body.data.audio.audioUrl).toMatch(/^https:\/\/.+\.mp3$/);
		expect(body.data.reciter.name).toBeTruthy();
	});

	it("returns verse audio metadata", async () => {
		const { status, body } = await live("/api/quran/verses/112:1/audio");
		expect(status).toBe(200);
		expect(body.data.audio.audioUrl).toMatch(/^https:\/\/.+\.mp3$/);
		expect(body.data.reciter.reciterName).toBeTruthy();
	});

	it("does not leak credentials in any live response", async () => {
		const res = await handleRequest(new Request("https://live.test/api/quran/chapters"), env);
		const text = (await res.text()) + JSON.stringify([...res.headers.entries()]);
		expect(text).not.toContain(env.QF_CLIENT_SECRET!);
	});
});
