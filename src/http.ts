import { ApiError } from "./errors";

export const ATTRIBUTION = "Quran data provided by Quran Foundation.";

/** Success responses are cacheable for 5 minutes, far below Quran Foundation's 1-week storage limit. */
const SUCCESS_CACHE_CONTROL = "public, max-age=300";
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const SECURITY_HEADERS: Record<string, string> = {
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	"Cross-Origin-Resource-Policy": "cross-origin",
};

/**
 * Browser origins that are always allowed, for local web development (Expo web runs on 8081).
 * Production web domains are added with the ALLOWED_ORIGINS variable.
 */
export const LOCAL_DEV_ORIGINS: readonly string[] = ["http://localhost:8081", "http://127.0.0.1:8081"];

/**
 * The allowed origins: the local development origins plus the comma-separated ALLOWED_ORIGINS
 * variable. A wildcard or "null" is never accepted, so a mistake in the variable cannot open the
 * API to every site.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
	const configured = (raw ?? "")
		.split(",")
		.map((origin) => origin.trim().replace(/\/$/, ""))
		.filter((origin) => origin !== "" && origin !== "*" && origin.toLowerCase() !== "null");
	return [...new Set([...LOCAL_DEV_ORIGINS, ...configured])];
}

/**
 * CORS headers for any response. `Vary: Origin` is always sent, because the answer depends on the
 * Origin header and responses are cacheable: without it a browser could reuse a copy fetched
 * without CORS for an allowed origin. Only an allowed origin gets `Access-Control-Allow-Origin`
 * (its exact value, never `*`). Credentials are never allowed.
 */
export function corsHeaders(request: Request, allowedOrigins: string[]): Record<string, string> {
	const origin = request.headers.get("Origin");
	if (!origin || !allowedOrigins.includes(origin)) return { Vary: "Origin" };
	return {
		"Access-Control-Allow-Origin": origin,
		"Access-Control-Expose-Headers": "Retry-After",
		Vary: "Origin",
	};
}

export function isAllowedOrigin(request: Request, allowedOrigins: string[]): boolean {
	const origin = request.headers.get("Origin");
	return !!origin && allowedOrigins.includes(origin);
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	const text = JSON.stringify(body);
	if (text.length > MAX_RESPONSE_BYTES) {
		throw new ApiError(502, "response_too_large", "The response was too large to return.");
	}
	return new Response(text, {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": status === 200 ? SUCCESS_CACHE_CONTROL : "no-store",
			...SECURITY_HEADERS,
			...headers,
		},
	});
}

export function errorResponse(error: ApiError, extra: Record<string, string> = {}): Response {
	return jsonResponse(
		{ error: { code: error.code, message: error.message } },
		error.status,
		{ ...error.headers, ...extra },
	);
}

export function withHeaders(response: Response, headers: Record<string, string>): Response {
	const next = new Response(response.body, response);
	for (const [key, value] of Object.entries(headers)) next.headers.set(key, value);
	return next;
}

export function preflightResponse(request: Request, allowedOrigins: string[]): Response {
	const cors = corsHeaders(request, allowedOrigins);
	if (request.headers.get("Origin") && !cors["Access-Control-Allow-Origin"]) {
		return errorResponse(new ApiError(403, "origin_not_allowed", "This origin is not allowed."));
	}
	return new Response(null, {
		status: 204,
		headers: {
			Allow: "GET, OPTIONS",
			"Access-Control-Allow-Methods": "GET, OPTIONS",
			"Access-Control-Allow-Headers": "Accept, Content-Type",
			"Access-Control-Max-Age": "86400",
			"Cache-Control": "no-store",
			...SECURITY_HEADERS,
			...cors,
		},
	});
}
