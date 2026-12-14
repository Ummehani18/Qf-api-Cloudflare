import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_DEV_ORIGINS, parseAllowedOrigins } from "../src/http";
import { TEST_ENV, get, installUpstream, json, resetAll, type UpstreamMock } from "./helpers";

const LOCALHOST = "http://localhost:8081";
const LOOPBACK = "http://127.0.0.1:8081";
const PRODUCTION = "https://app.littledeen.example";
const STRANGER = "https://evil.example";
const EXPO_HOSTING = "https://little-deen--3i1utyrwsr.expo.app";
const EXPO_PRODUCTION = "https://little-deen.expo.app";

let upstream: UpstreamMock;
beforeEach(() => {
	resetAll();
	upstream = installUpstream();
});
afterEach(resetAll);

/** Every response must carry the same CORS decision, whatever route or status produced it. */
function expectAllowed(res: Response, origin: string): void {
	expect(res.headers.get("access-control-allow-origin"), "allow-origin").toBe(origin);
	expect(res.headers.get("vary"), "vary").toContain("Origin");
	expect(res.headers.get("access-control-allow-credentials"), "credentials").toBeNull();
}
function expectDenied(res: Response): void {
	expect(res.headers.get("access-control-allow-origin"), "allow-origin").toBeNull();
	expect(res.headers.get("vary"), "vary").toContain("Origin");
	expect(res.headers.get("access-control-allow-credentials"), "credentials").toBeNull();
}

describe("allowed origins", () => {
	it("always includes the local web development origins", () => {
		expect(parseAllowedOrigins(undefined)).toEqual([...LOCAL_DEV_ORIGINS]);
		expect(parseAllowedOrigins("")).toEqual([LOCALHOST, LOOPBACK]);
	});
	it("adds the configurable production domain without duplicates", () => {
		expect(parseAllowedOrigins(`${PRODUCTION}/, ${LOCALHOST}`)).toEqual([LOCALHOST, LOOPBACK, PRODUCTION]);
	});
	it("never accepts a wildcard or null origin from configuration", () => {
		expect(parseAllowedOrigins("*, null, NULL")).toEqual([LOCALHOST, LOOPBACK]);
	});
});

describe("Expo Hosting origin from wrangler.jsonc", () => {
// Uses the real ALLOWED_ORIGINS value from wrangler.jsonc, as deployed.
const configured = (env as { ALLOWED_ORIGINS?: string }).ALLOWED_ORIGINS;
const deployedEnv = { ...TEST_ENV, ALLOWED_ORIGINS: configured };
it("is configured together with both local origins, with no wildcard", () => {
expect(configured?.split(",").map((origin) => origin.trim())).toEqual([LOCALHOST, LOOPBACK, EXPO_HOSTING, EXPO_PRODUCTION]);
expect(configured).not.toContain("*");
});
it.each([
["preview", EXPO_HOSTING],
["production", EXPO_PRODUCTION],
])("%s origin gets its exact origin back on JSON, audio and preflight", async (_name, origin) => {
for (const path of ["/api/quran/reciters", "/api/quran/verses/112:1/audio", "/api/quran/juz/30"]) {
const res = await get(path, { env: deployedEnv, headers: { Origin: origin } });
expect(res.status, path).toBe(200);
expectAllowed(res, origin);
}
const preflight = await get("/api/quran/reciters", {
env: deployedEnv,
method: "OPTIONS",
headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
});
expect(preflight.status).toBe(204);
expectAllowed(preflight, origin);
});
it("still allows both local origins", async () => {
for (const origin of [LOCALHOST, LOOPBACK]) {
expectAllowed(await get("/api/quran/reciters", { env: deployedEnv, headers: { Origin: origin } }), origin);
}
});
it("blocks unrelated and look-alike origins", async () => {
for (const origin of [STRANGER, "http://little-deen--3i1utyrwsr.expo.app", "https://little-deen--3i1utyrwsr.expo.app.evil.example", "https://other--3i1utyrwsr.expo.app", "https://expo.app", "http://little-deen.expo.app", "https://little-deen.expo.app.evil.example", "https://evil.little-deen.expo.app", "https://other.expo.app"]) {
const res = await get("/api/quran/reciters", { env: deployedEnv, headers: { Origin: origin } });
expect(res.status).toBe(200);
expectDenied(res);
}
const preflight = await get("/api/quran/reciters", { env: deployedEnv, method: "OPTIONS", headers: { Origin: STRANGER, "Access-Control-Request-Method": "GET" } });
expect(preflight.status).toBe(403);
});
});

describe("preflight (OPTIONS)", () => {
	it.each([LOCALHOST, LOOPBACK, PRODUCTION])("answers %s on every API route", async (origin) => {
		const env = { ...TEST_ENV, ALLOWED_ORIGINS: PRODUCTION };
		for (const path of [
			"/api/quran/chapters",
			"/api/quran/juz/30",
			"/api/quran/chapters/112/verses",
			"/api/quran/translations",
			"/api/quran/reciters",
			"/api/quran/chapters/112/audio",
			"/api/quran/verses/112:1/audio",
		]) {
			const res = await get(path, {
				env,
				method: "OPTIONS",
				headers: { Origin: origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "content-type" },
			});
			expect(res.status, path).toBe(204);
			expectAllowed(res, origin);
			expect(res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
			expect(res.headers.get("access-control-allow-headers")).toContain("Content-Type");
			expect(Number(res.headers.get("access-control-max-age"))).toBeGreaterThan(0);
			expect(await res.text()).toBe("");
		}
		expect(upstream.content).toHaveLength(0);
		expect(upstream.tokenCalls).toHaveLength(0);
	});
	it("refuses a preflight from another origin and still sets Vary", async () => {
		const res = await get("/api/quran/chapters", {
			method: "OPTIONS",
			headers: { Origin: STRANGER, "Access-Control-Request-Method": "GET" },
		});
		expect(res.status).toBe(403);
		expectDenied(res);
	});
	it("a preflight without an Origin is a plain OPTIONS answer", async () => {
		const res = await get("/api/quran/chapters", { method: "OPTIONS" });
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
	});
});

describe("JSON responses", () => {
	it.each([
		"/api/quran/chapters",
		"/api/quran/juz/30",
		"/api/quran/chapters/112/verses",
		"/api/quran/translations",
		"/api/quran/reciters",
	])("%s carries CORS headers for both local origins", async (path) => {
		for (const origin of [LOCALHOST, LOOPBACK]) {
			const res = await get(path, { headers: { Origin: origin } });
			expect(res.status, `${origin} ${path}`).toBe(200);
			expectAllowed(res, origin);
			expect(res.headers.get("content-type")).toContain("application/json");
			expect(res.headers.get("cache-control")).toBe("public, max-age=300");
			expect(((await res.json()) as any).data).toBeDefined();
		}
	});
	it("uses the configured production domain", async () => {
		const res = await get("/api/quran/chapters", { env: { ...TEST_ENV, ALLOWED_ORIGINS: PRODUCTION }, headers: { Origin: PRODUCTION } });
		expectAllowed(res, PRODUCTION);
	});
	it("answers other origins with data but no allow-origin, and Vary so caches stay correct", async () => {
		const res = await get("/api/quran/chapters", { headers: { Origin: STRANGER } });
		expect(res.status).toBe(200);
		expectDenied(res);
	});
	it("sends Vary: Origin even without an Origin header, so a cached copy is not reused for a browser", async () => {
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(200);
		expectDenied(res);
	});
	it("never replies with a wildcard", async () => {
		for (const origin of [LOCALHOST, STRANGER, "null"]) {
			const res = await get("/api/quran/chapters", { headers: { Origin: origin } });
			expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
		}
	});
});

describe("audio responses", () => {
	it.each(["/api/quran/chapters/112/audio", "/api/quran/verses/112:1/audio"])("%s", async (path) => {
		for (const origin of [LOCALHOST, LOOPBACK]) {
			const res = await get(path, { headers: { Origin: origin } });
			expect(res.status).toBe(200);
			expectAllowed(res, origin);
			const body = (await res.json()) as any;
			expect(body.data.audio.audioUrl).toMatch(/^https:\/\//);
		}
	});
	it("a missing recitation is a readable error for the browser", async () => {
		installUpstream({ "/recitations/": () => json({ audio_files: [], pagination: { per_page: 10, current_page: 1, next_page: null, total_pages: 1, total_records: 0 } }) });
		const res = await get("/api/quran/verses/112:1/audio", { headers: { Origin: LOCALHOST } });
		expect(res.status).toBeGreaterThanOrEqual(400);
		expectAllowed(res, LOCALHOST);
	});
});

describe("error responses", () => {
	it("400 invalid request", async () => {
		const res = await get("/api/quran/chapters/0/verses", { headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(400);
		expectAllowed(res, LOCALHOST);
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(((await res.json()) as any).error.code).toBeDefined();
	});
	it("404 unknown route", async () => {
		const res = await get("/api/quran/nope", { headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(404);
		expectAllowed(res, LOCALHOST);
	});
	it("405 wrong method keeps Allow and CORS", async () => {
		const res = await get("/api/quran/chapters", { method: "POST", headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(405);
		expect(res.headers.get("allow")).toBe("GET, OPTIONS");
		expectAllowed(res, LOCALHOST);
	});
	it("414 URL too long", async () => {
		const res = await get(`/api/quran/chapters?language=${"a".repeat(3000)}`, { headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(414);
		expectAllowed(res, LOCALHOST);
	});
	it("502 when Quran Foundation fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		resetAll();
		installUpstream({ "/chapters": () => json({ error: "boom" }, 500) });
		const res = await get("/api/quran/chapters", { headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(502);
		expectAllowed(res, LOCALHOST);
	});
	it("429 exposes Retry-After to the browser", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		resetAll();
		installUpstream({ "/chapters": () => json({ error: "slow down" }, 429, { "retry-after": "30" }) });
		const res = await get("/api/quran/chapters", { headers: { Origin: LOCALHOST } });
		expect(res.status).toBe(429);
		expectAllowed(res, LOCALHOST);
		expect(res.headers.get("retry-after")).toBe("30");
		expect(res.headers.get("access-control-expose-headers")).toContain("Retry-After");
	});
	it("errors for other origins still carry Vary", async () => {
		const res = await get("/api/quran/nope", { headers: { Origin: STRANGER } });
		expect(res.status).toBe(404);
		expectDenied(res);
	});
});
