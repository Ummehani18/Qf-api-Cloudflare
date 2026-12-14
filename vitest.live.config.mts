import { defineConfig } from "vitest/config";

/**
 * Live integration tests. They call the real Quran Foundation Production API using the
 * credentials in .dev.vars, so they run in plain Node (no Workers pool) and are NOT part of `npm test`.
 * Run with: npm run test:live
 */
export default defineConfig({
	test: {
		include: ["test/live/**/*.live.ts"],
		environment: "node",
		testTimeout: 30_000,
	},
});
