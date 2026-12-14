/**
 * Safe error model. Only the `code` and `message` defined here ever reach clients.
 * Upstream error bodies, headers, stack traces and tokens are never forwarded.
 */

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		readonly headers: Record<string, string> = {},
	) {
		super(message);
		this.name = "ApiError";
	}
}

interface HttpLikeError {
	status: number;
	headers?: { get?: (name: string) => string | null };
}

function isHttpLikeError(error: unknown): error is HttpLikeError {
	return (
		typeof error === "object" &&
		error !== null &&
		typeof (error as { status?: unknown }).status === "number"
	);
}

/** Status of an upstream error thrown by the SDK, if it has one. */
export function upstreamStatus(error: unknown): number | undefined {
	return isHttpLikeError(error) ? error.status : undefined;
}

function safeRetryAfter(error: HttpLikeError): Record<string, string> {
	const raw = error.headers?.get?.("retry-after");
	if (raw && /^\d{1,4}$/.test(raw.trim())) {
		return { "Retry-After": String(Math.min(Number(raw), 3600)) };
	}
	return {};
}

/** Convert anything thrown while talking to Quran Foundation into a safe ApiError. */
export function toApiError(error: unknown): ApiError {
	if (error instanceof ApiError) return error;

	if (isHttpLikeError(error)) {
		const { status } = error;
		if (status === 401) {
			return new ApiError(502, "upstream_auth_failed", "Could not authenticate with the Quran data provider.");
		}
		if (status === 403) {
			return new ApiError(502, "upstream_forbidden", "The Quran data provider denied this request.");
		}
		if (status === 404) {
			return new ApiError(404, "not_found", "The requested Quran resource was not found.");
		}
		if (status === 429) {
			return new ApiError(
				429,
				"rate_limited",
				"The Quran data provider is rate limiting requests. Try again shortly.",
				safeRetryAfter(error),
			);
		}
		if (status === 400 || status === 422) {
			return new ApiError(400, "invalid_request", "The Quran data provider rejected the request parameters.");
		}
		return new ApiError(502, "upstream_error", "The Quran data provider returned an error.");
	}

	// Token acquisition failures, network errors, parse errors, etc.
	return new ApiError(502, "upstream_unavailable", "The Quran data provider is unavailable.");
}

/** Log only non-sensitive facts about a failure (never messages, headers or payloads). */
export function logFailure(route: string, error: unknown): void {
	const name = error instanceof Error ? error.name : typeof error;
	console.error(JSON.stringify({ route, errorName: name, upstreamStatus: upstreamStatus(error) ?? null }));
}
