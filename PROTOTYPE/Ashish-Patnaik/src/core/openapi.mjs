import { APP_NAME, APP_VERSION, SCOPES } from "./config.mjs"

export function buildOpenApiSpec(baseUrl = "http://127.0.0.1:4310") {
	return {
		openapi: "3.1.0",
		info: {
			title: `${APP_NAME} General-Purpose API`,
			version: APP_VERSION,
			description:
				"Stateless snapshot-based code collaboration, scoped authorization, external CI/CD dispatch & signed callbacks, downloadable artifacts, releases, audit logs, and Remote MCP.",
			license: { name: "Apache-2.0" },
		},
		servers: [{ url: baseUrl }],
		components: {
			securitySchemes: {
				bearerAuth: {
					type: "http",
					scheme: "bearer",
					description: `Scoped token (${SCOPES.join(", ")}). Stored strictly as SHA-256 digests.`,
				},
				hmacCallback: {
					type: "apiKey",
					in: "header",
					name: "X-Harbur-Signature-256",
					description: "HMAC-SHA256 signature over `${timestamp}.${rawBody}` paired with X-Harbur-Timestamp and X-Harbur-Nonce.",
				},
			},
		},
		paths: {
			"/api/v2/capabilities": { get: { summary: "Discover API version, storage adapter, CI providers, scopes, and MCP support" } },
			"/api/v2/openapi.json": { get: { summary: "Fetch OpenAPI 3.1 schema" } },
			"/api/v2/health": { get: { summary: "Stateless health and storage quota check" } },
			"/api/v2/events": { get: { summary: "Poll monotonic snapshot & collaboration events", security: [{ bearerAuth: [] }] } },
			"/api/v2/search": { get: { summary: "Fuzzy search across visible repos, issues, PRs, runs, and releases" } },
			"/api/v2/audit": { get: { summary: "Read immutable audit log of sensitive operations", security: [{ bearerAuth: [] }] } },
			"/api/v2/tokens": {
				get: { summary: "List token metadata (never plaintext)", security: [{ bearerAuth: [] }] },
				post: { summary: "Issue a new scoped Bearer token", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/tokens/{tokenId}": { delete: { summary: "Revoke a scoped token", security: [{ bearerAuth: [] }] } },
			"/api/v2/repos": {
				get: { summary: "List visible repositories" },
				post: { summary: "Create repository with initial immutable snapshot ZIP", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}": {
				get: { summary: "Get repository manifest, stats, and latest snapshot" },
				patch: { summary: "Update repository settings, visibility, and policy", security: [{ bearerAuth: [] }] },
				delete: { summary: "Delete repository", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/snapshots": {
				get: { summary: "List immutable SHA-256 snapshots" },
				post: { summary: "Upload a new snapshot archive", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/snapshots/{revision}/download": {
				get: { summary: "Download exact snapshot ZIP (Cache-Control: private, no-store on signed redirects)" },
			},
			"/api/v2/repos/{owner}/{repo}/snapshots/{revision}/files": {
				get: { summary: "List files inside an immutable snapshot ZIP" },
			},
			"/api/v2/repos/{owner}/{repo}/snapshots/{revision}/file": {
				get: { summary: "Read a single UTF-8 file from a snapshot ZIP" },
			},
			"/api/v2/repos/{owner}/{repo}/issues": {
				get: { summary: "List repository issues" },
				post: { summary: "Create an issue", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/issues/{number}": {
				get: { summary: "Get issue detail and comments" },
				patch: { summary: "Update issue state/title/labels", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/issues/{number}/comments": {
				post: { summary: "Add comment to issue", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/pulls": {
				get: { summary: "List pull requests" },
				post: { summary: "Open snapshot-based pull request", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/pulls/{number}": {
				get: { summary: "Get pull request detail and CAS freshness status" },
			},
			"/api/v2/repos/{owner}/{repo}/pulls/{number}/diff": {
				get: { summary: "Compute line-numbered current-base unified diff" },
			},
			"/api/v2/repos/{owner}/{repo}/pulls/{number}/review": {
				post: { summary: "Record independent artifact-bound review", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/pulls/{number}/merge": {
				post: { summary: "CAS-promote proposal ZIP into immutable snapshot (409 on stale base)", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/teams": {
				get: { summary: "List repository members and roles" },
				post: { summary: "Add or update member role", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/workflows": {
				get: { summary: "Discover .github/workflows/*.yml definitions from latest snapshot" },
			},
			"/api/v2/repos/{owner}/{repo}/ci/connections": {
				get: { summary: "List configured external CI/CD connections" },
				post: { summary: "Register an external CI/CD provider connection", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/ci/dispatch": {
				post: { summary: "Dispatch immutable snapshot to external CI/CD runner with HMAC signature", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/ci/runs": {
				get: { summary: "List CI workflow runs" },
			},
			"/api/v2/repos/{owner}/{repo}/ci/runs/{runId}": {
				get: { summary: "Get CI run details, live logs, and artifacts" },
			},
			"/api/v2/repos/{owner}/{repo}/ci/runs/{runId}/callback": {
				post: { summary: "Authenticated HMAC-signed callback from external CI runner", security: [{ hmacCallback: [] }, { bearerAuth: [] }] },
			},
			"/api/v2/repos/{owner}/{repo}/ci/runs/{runId}/retry": {
				post: { summary: "Retry failed or provider-unavailable run using same immutable snapshot", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/artifacts/{artifactId}/download": {
				get: { summary: "Download CI build artifact with verified X-Content-SHA256" },
			},
			"/api/v2/repos/{owner}/{repo}/releases": {
				get: { summary: "List releases tied to immutable snapshots" },
				post: { summary: "Publish manual or workflow-triggered release", security: [{ bearerAuth: [] }] },
			},
			"/api/v2/integrations/catalog": {
				get: { summary: "CI/CD, cloud deployment, storage, and auth feasibility catalog" },
			},
			"/api/v2/mcp": {
				post: { summary: "Standards-compliant Remote MCP JSON-RPC 2.0 endpoint for ChatGPT/Claude", security: [{ bearerAuth: [] }] },
			},
		},
	}
}
