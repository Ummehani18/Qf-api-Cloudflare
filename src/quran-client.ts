import { createServerClient } from "@quranjs/api/server";
import { ApiError, upstreamStatus } from "./errors";

export type QuranClient = ReturnType<typeof createServerClient>;

export interface CredentialEnv {
	QF_CLIENT_ID?: string;
	QF_CLIENT_SECRET?: string;
}

let cached: { key: string; client: QuranClient } | undefined;

/**
 * Returns a server client for the Quran Foundation Production API. The SDK owns OAuth token
 * acquisition and in-memory caching; the client is reused across requests within an isolate.
 */
export function getQuranClient(env: CredentialEnv): QuranClient {
	const clientId = env.QF_CLIENT_ID?.trim();
	const clientSecret = env.QF_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) {
		throw new ApiError(500, "server_misconfigured", "The service is not configured correctly.");
	}

	const key = `${clientId}:${clientSecret}`;
	if (cached?.key === key) return cached.client;

	const client = createServerClient({
		clientId,
		clientSecret,
		contentScopeMode: "granular",
		// The SDK's Language enum is not exported from the server entry; "en" is its ENGLISH value.
		defaults: { language: "en" as never },
		// Resolve global fetch at call time so it is always called with the right `this`.
		fetch: (input, init) => fetch(input, init),
	});
	cached = { key, client };
	return client;
}

/** Test helper: drop the cached client (and with it the SDK's cached token). */
export function resetQuranClientForTests(): void {
	cached = undefined;
}

/**
 * Run an upstream call. On a 401 the SDK has already evicted its cached app token, so one
 * retry fetches a fresh token. A second 401 is surfaced as an upstream authentication failure.
 */
export async function withAuthRetry<T>(call: () => Promise<T>): Promise<T> {
	try {
		return await call();
	} catch (error) {
		if (upstreamStatus(error) === 401) return call();
		throw error;
	}
}
