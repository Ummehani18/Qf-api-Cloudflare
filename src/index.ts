import { ApiError, logFailure, toApiError } from "./errors";
import {
	corsHeaders,
	errorResponse,
	jsonResponse,
	parseAllowedOrigins,
	preflightResponse,
	withHeaders,
} from "./http";
import { getQuranClient, type CredentialEnv } from "./quran-client";
import { routes, successBody } from "./routes";
import { MAX_URL_LENGTH } from "./validation";

export interface AppEnv extends CredentialEnv {
	/** Comma-separated list of browser origins allowed by CORS, e.g. "https://app.example.com". */
	ALLOWED_ORIGINS?: string;
}

/**
 * Every response leaves through this one function, so CORS headers are added in one place: to
 * JSON, errors (404, 405, 414, 5xx), preflights and anything a future route returns.
 */
export async function handleRequest(request: Request, env: AppEnv): Promise<Response> {
const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);
const response = await route(request, env, allowedOrigins);
return withHeaders(response, corsHeaders(request, allowedOrigins));
}

async function route(request: Request, env: AppEnv, allowedOrigins: string[]): Promise<Response> {
let routeName = "unmatched";
try {
if (request.url.length > MAX_URL_LENGTH) {
throw new ApiError(414, "uri_too_long", "The request URL is too long.");
}
const url = new URL(request.url);
if (request.method === "OPTIONS") {
return preflightResponse(request, allowedOrigins);
}
if (request.method !== "GET") {
throw new ApiError(405, "method_not_allowed", "Only GET requests are supported.", {
Allow: "GET, OPTIONS",
});
}
for (const matched of routes) {
const match = matched.pattern.exec(url.pathname);
if (!match) continue;
routeName = matched.name;
const result = await matched.handler({
url,
params: match.slice(1),
client: () => getQuranClient(env),
});
return jsonResponse(successBody(result));
}
throw new ApiError(404, "not_found", "No such route.");
} catch (error) {
const apiError = toApiError(error);
if (apiError.status >= 500 || apiError.status === 429) logFailure(routeName, error);
return errorResponse(apiError);
}
}

export default {
	async fetch(request, env): Promise<Response> {
		return handleRequest(request, env);
	},
} satisfies ExportedHandler<Env>;
