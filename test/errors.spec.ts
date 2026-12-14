import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	TEST_ENV,
	expectNoSecrets,
	get,
	installUpstream,
	json,
	resetAll,
} from "./helpers";

let logs: string[];
beforeEach(() => {
	resetAll();
	logs = [];
	for (const method of ["log", "error", "warn", "info"] as const) {
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
		});
	}
});
afterEach(resetAll);

const errorBody = async (res: Response) => ((await res.clone().json()) as any).error;

describe("missing credentials", () => {
	it.each([
		["both missing", {}],
		["secret missing", { QF_CLIENT_ID: "id" }],
		["id missing", { QF_CLIENT_SECRET: "s" }],
		["blank values", { QF_CLIENT_ID: " ", QF_CLIENT_SECRET: " " }],
	])("returns a generic 500 when %s", async (_name, env) => {
		const mock = installUpstream();
		const res = await get("/api/quran/chapters", { env });
		expect(res.status).toBe(500);
		expect((await errorBody(res)).code).toBe("server_misconfigured");
		expect(mock.tokenCalls).toHaveLength(0);
		expect(mock.content).toHaveLength(0);
		const text = await res.text();
		expect(text).not.toMatch(/QF_CLIENT/);
	});
});

describe("authentication failures", () => {
	it("maps a rejected token request to a safe 502", async () => {
		const mock = installUpstream({}, () => json({ error: "invalid_client", error_description: `bad ${TEST_ENV.QF_CLIENT_SECRET}` }, 401));
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect(["upstream_auth_failed", "upstream_unavailable"]).toContain((await errorBody(res)).code);
		expect(mock.content).toHaveLength(0);
		await expectNoSecrets(res, logs);
	});

	it("maps an invalid_scope token response to a safe 502", async () => {
		installUpstream({}, () => json({ error: "invalid_scope", error_description: "scope not granted" }, 400));
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		await expectNoSecrets(res, logs);
	});

	it("retries once after a 401 and succeeds with a fresh token", async () => {
		const mock = installUpstream({
			"/chapters": (_url, n) =>
				n === 1 ? json({ message: "token expired" }, 401) : json({ chapters: [] }),
		});
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(200);
		expect(mock.content).toHaveLength(2);
		// The SDK evicts the rejected token, so the retry obtains a new one.
		expect(mock.tokenCalls).toHaveLength(2);
	});

	it("gives up after a second 401 and does not loop", async () => {
		const mock = installUpstream({ "/chapters": () => json({ message: "unauthorized Bearer abc" }, 401) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect((await errorBody(res)).code).toBe("upstream_auth_failed");
		expect(mock.content).toHaveLength(2);
		await expectNoSecrets(res, logs);
	});
});

describe("upstream error mapping", () => {
	it("maps 403 to a safe 502 without upstream details", async () => {
		installUpstream({ "/chapters": () => json({ message: "missing scope content.quran.read for client test-client-id" }, 403) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect((await errorBody(res)).code).toBe("upstream_forbidden");
		expect(await res.clone().text()).not.toContain("content.quran.read");
		await expectNoSecrets(res, logs);
	});

	it("maps 429 to 429 and forwards a numeric Retry-After", async () => {
		installUpstream({ "/chapters": () => json({ message: "slow down" }, 429, { "retry-after": "7" }) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("7");
		expect((await errorBody(res)).code).toBe("rate_limited");
		expect(res.headers.get("cache-control")).toBe("no-store");
	});

	it("does not forward a malformed Retry-After", async () => {
		installUpstream({ "/chapters": () => json({}, 429, { "retry-after": "<script>" }) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBeNull();
	});

	it("maps 5xx to a safe 502 and hides the upstream body", async () => {
		installUpstream({ "/chapters": () => new Response("Traceback: db password=hunter2\n at foo.rb:12", { status: 503 }) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect((await errorBody(res)).code).toBe("upstream_error");
		const text = await res.text();
		expect(text).not.toContain("hunter2");
		expect(text).not.toContain("Traceback");
	});

	it("maps an upstream 404 to 404", async () => {
		installUpstream({ "/chapters": () => json({ error: "nope" }, 404) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(404);
	});

	it("maps a network failure to a safe 502", async () => {
		installUpstream({
			"/chapters": () => {
				throw new TypeError("fetch failed: connect ECONNREFUSED 10.0.0.1:443");
			},
		});
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect(await res.text()).not.toContain("10.0.0.1");
	});

	it("rejects oversized responses instead of returning them", async () => {
		installUpstream({ "/chapters": () => json({ chapters: [{ id: 1, name_simple: "x".repeat(3_000_000) }] }) });
		const res = await get("/api/quran/chapters");
		expect(res.status).toBe(502);
		expect((await errorBody(res)).code).toBe("response_too_large");
	});
});

describe("secret exposure prevention", () => {
	it("never exposes credentials or tokens on success", async () => {
		installUpstream();
		for (const path of [
			"/api/quran/chapters",
			"/api/quran/juz/30",
			"/api/quran/chapters/112/verses?translations=20",
			"/api/quran/translations",
			"/api/quran/reciters",
			"/api/quran/chapters/112/audio",
			"/api/quran/verses/112:1/audio",
		]) {
			const res = await get(path);
			expect(res.status, path).toBe(200);
			await expectNoSecrets(res, logs);
		}
	});

	it("never exposes credentials or tokens on errors", async () => {
		installUpstream();
		for (const path of ["/api/quran/chapters/0/verses", "/api/quran/verses/x/audio", "/nope"]) {
			await expectNoSecrets(await get(path), logs);
		}
		await expectNoSecrets(await get("/api/quran/chapters", { method: "POST" }), logs);
	});

	it("sends credentials only to Quran Foundation hosts", async () => {
		installUpstream();
		await get("/api/quran/chapters");
		const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
		const hosts = new Set(calls.map(([input]) => new URL(String(input)).host));
		expect([...hosts].sort()).toEqual(["apis.quran.foundation", "oauth2.quran.foundation"]);
	});
});
