import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALLOWED_ORIGIN, TEST_ENV, get, installUpstream, resetAll, type UpstreamMock } from "./helpers";

let upstream: UpstreamMock;
beforeEach(() => {
	resetAll();
	upstream = installUpstream();
});
afterEach(resetAll);

describe("HTTP methods", () => {
	it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD"])("rejects %s with 405", async (method) => {
		const res = await get("/api/quran/chapters", { method });
		expect(res.status).toBe(405);
		expect(res.headers.get("allow")).toBe("GET, OPTIONS");
		if (method !== "HEAD") expect(((await res.json()) as any).error.code).toBe("method_not_allowed");
		expect(upstream.content).toHaveLength(0);
		expect(upstream.tokenCalls).toHaveLength(0);
	});

	it("rejects unsupported methods on every route", async () => {
		for (const path of [
			"/api/quran/chapters",
			"/api/quran/juz/30",
			"/api/quran/chapters/1/verses",
			"/api/quran/translations",
			"/api/quran/reciters",
			"/api/quran/chapters/1/audio",
			"/api/quran/verses/1:1/audio",
		]) {
			expect((await get(path, { method: "POST" })).status, path).toBe(405);
		}
	});

	it("rejects overly long URLs", async () => {
		const res = await get(`/api/quran/chapters?language=${"a".repeat(3000)}`);
		expect(res.status).toBe(414);
		expect(upstream.content).toHaveLength(0);
	});
});

describe("CORS", () => {
	it("allows a configured web origin", async () => {
		const res = await get("/api/quran/chapters", { headers: { Origin: ALLOWED_ORIGIN } });
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
		expect(res.headers.get("vary")).toContain("Origin");
	});

	it("never sends a wildcard", async () => {
		const res = await get("/api/quran/chapters", { headers: { Origin: ALLOWED_ORIGIN } });
		expect(res.headers.get("access-control-allow-origin")).not.toBe("*");
	});

	it("sends no CORS headers to other origins", async () => {
		const res = await get("/api/quran/chapters", { headers: { Origin: "https://evil.example" } });
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
	});

	it("matches origins exactly, not by prefix or suffix", async () => {
		for (const origin of [`${ALLOWED_ORIGIN}.evil.example`, `http://app.littledeen.example`, "null"]) {
			const res = await get("/api/quran/chapters", { headers: { Origin: origin } });
			expect(res.headers.get("access-control-allow-origin"), origin).toBeNull();
		}
	});

	it("serves native clients that send no Origin header", async () => {
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(200);
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
	});

	it("does not treat CORS as authentication: disallowed origins still get data", async () => {
		const res = await get("/api/quran/chapters", { headers: { Origin: "https://evil.example" } });
		expect(res.status).toBe(200);
	});

	it("answers a preflight from an allowed origin", async () => {
		const res = await get("/api/quran/chapters", {
			method: "OPTIONS",
			headers: { Origin: ALLOWED_ORIGIN, "Access-Control-Request-Method": "GET" },
		});
		expect(res.status).toBe(204);
		expect(res.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
		expect(res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
		expect(upstream.content).toHaveLength(0);
	});

	it("rejects a preflight from a disallowed origin", async () => {
		const res = await get("/api/quran/chapters", {
			method: "OPTIONS",
			headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" },
		});
		expect(res.status).toBe(403);
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
	});

	it("adds CORS headers to error responses so browsers can read them", async () => {
		const res = await get("/api/quran/chapters/0/verses", { headers: { Origin: ALLOWED_ORIGIN } });
		expect(res.status).toBe(400);
		expect(res.headers.get("access-control-allow-origin")).toBe(ALLOWED_ORIGIN);
	});

	it("allows no browser origin when ALLOWED_ORIGINS is empty", async () => {
		const res = await get("/api/quran/chapters", {
			env: { ...TEST_ENV, ALLOWED_ORIGINS: "" },
			headers: { Origin: ALLOWED_ORIGIN },
		});
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
	});

	it("supports several configured origins", async () => {
		const env = { ...TEST_ENV, ALLOWED_ORIGINS: `https://a.example, https://b.example/` };
		for (const origin of ["https://a.example", "https://b.example"]) {
			const res = await get("/api/quran/chapters", { env, headers: { Origin: origin } });
			expect(res.headers.get("access-control-allow-origin")).toBe(origin);
		}
	});
});

describe("response headers", () => {
	it("sets a short cache lifetime on success and no-store on errors", async () => {
		const ok = await get("/api/quran/chapters");
		expect(ok.headers.get("cache-control")).toBe("public, max-age=300");
		expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
		const bad = await get("/api/quran/chapters/0/verses");
		expect(bad.headers.get("cache-control")).toBe("no-store");
	});
});
