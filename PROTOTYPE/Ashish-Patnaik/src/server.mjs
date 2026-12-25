import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { handleMcpRequest } from "./api/mcp.mjs"
import {
	AUTH_EVALUATION,
	CI_PROVIDERS_CATALOG,
	CLOUD_DEPLOY_CATALOG,
} from "./core/catalogs.mjs"
import { APP_NAME, APP_VERSION, LIMITS, ROLE_SCOPES, SCOPES } from "./core/config.mjs"
import {
	generateToken,
	sha256Hex,
	verifyHmacPayload,
} from "./core/crypto.mjs"
import { buildOpenApiSpec } from "./core/openapi.mjs"
import { HarburStore, HttpError } from "./core/store.mjs"
import {
	createStorageAdapter,
	describeGoogleDriveAdapter,
	describeS3Adapter,
} from "./storage/adapter.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.resolve(__dirname, "..", "public")

const MIME_TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "application/javascript; charset=utf-8",
	".mjs": "application/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
	".mp4": "video/mp4",
}

function setSecurityHeaders(res) {
	res.setHeader("X-Content-Type-Options", "nosniff")
	res.setHeader("X-Frame-Options", "SAMEORIGIN")
	res.setHeader("Referrer-Policy", "same-origin")
}

function sendJson(res, status, data, extraHeaders = {}) {
	setSecurityHeaders(res)
	const body = JSON.stringify(data)
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Cache-Control": "private, no-store",
		"Content-Length": Buffer.byteLength(body),
		...extraHeaders,
	})
	res.end(body)
}

function sendBytes(res, status, buffer, contentType, extraHeaders = {}) {
	setSecurityHeaders(res)
	res.writeHead(status, {
		"Content-Type": contentType,
		"Content-Length": buffer.length,
		...extraHeaders,
	})
	res.end(buffer)
}

async function readRawBody(req, maxBytes = 25 * 1024 * 1024) {
	const chunks = []
	let total = 0
	for await (const chunk of req) {
		total += chunk.length
		if (total > maxBytes) {
			throw new HttpError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds ${maxBytes} bytes.`)
		}
		chunks.push(chunk)
	}
	return Buffer.concat(chunks)
}

async function readJsonBody(req) {
	const raw = await readRawBody(req, 15 * 1024 * 1024)
	if (!raw.length) return { raw: Buffer.alloc(0), json: {} }
	try {
		return { raw, json: JSON.parse(raw.toString("utf8")) }
	} catch {
		throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON.")
	}
}

function toWebRequest(req, origin) {
	const headers = new Headers()
	for (const [k, v] of Object.entries(req.headers)) {
		if (typeof v === "string") headers.set(k, v)
		else if (Array.isArray(v)) headers.set(k, v.join(", "))
	}
	return new Request(`${origin}${req.url || "/"}`, { method: req.method, headers })
}

export async function createHarburServer(options = {}) {
	const env = options.env || process.env
	const storage = options.storage || createStorageAdapter(env)
	const hmacSecret = options.hmacSecret || env.HARBUR_HMAC_SECRET || generateToken("harbur_hmac")
	const runnerUrl = options.runnerUrl !== undefined ? options.runnerUrl : env.HARBUR_RUNNER_URL || null
	const timingEnabled = env.HARBUR_TIMING === "1"

	const store = await new HarburStore({ storage, hmacSecret, runnerUrl }).init()
	const rateWindows = new Map()

	function checkRateLimit(req) {
		const ip = req.socket?.remoteAddress || "local"
		const now = Date.now()
		const rec = rateWindows.get(ip)
		if (!rec || now - rec.start > LIMITS.rateWindowMs) {
			rateWindows.set(ip, { start: now, count: 1 })
			return
		}
		rec.count += 1
		if (rec.count > LIMITS.maxRatePerWindow * 5) {
			throw new HttpError(429, "RATE_LIMITED", "Too many requests. Please slow down.")
		}
	}

	const server = http.createServer(async (req, res) => {
		const startMs = Date.now()
		const method = req.method || "GET"
		const host = req.headers.host || `127.0.0.1:${options.port || 4310}`
		const origin = `http://${host}`
		const url = new URL(req.url || "/", origin)
		const pathname = url.pathname

		try {
			checkRateLimit(req)

			// --- Static assets & SPA shell ---
			if (!pathname.startsWith("/api/")) {
				let safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
				if (safeRel.includes("..")) {
					return sendJson(res, 400, { error: "Invalid path." })
				}
				let filePath = path.resolve(PUBLIC_DIR, safeRel)
				if (!filePath.startsWith(PUBLIC_DIR)) {
					return sendJson(res, 403, { error: "Forbidden." })
				}
				try {
					const stat = await fs.stat(filePath)
					if (stat.isDirectory()) filePath = path.join(filePath, "index.html")
				} catch {
					// Fallback to SPA shell for client-side routes
					filePath = path.join(PUBLIC_DIR, "index.html")
				}
				const ext = path.extname(filePath).toLowerCase()
				const data = await fs.readFile(filePath)
				return sendBytes(res, 200, data, MIME_TYPES[ext] || "application/octet-stream", {
					"Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
				})
			}

			// Authenticate optional Bearer token
			const webReq = toWebRequest(req, origin)
			let actor = null
			// Skip token auth header check on HMAC callback endpoints (they carry HMAC headers)
			if (!pathname.endsWith("/callback")) {
				actor = store.authenticate(webReq)
			}

			// --- Core discovery & metadata routes ---
			if (method === "GET" && pathname === "/api/v2/health") {
				const quota = await storage.getQuota()
				return sendJson(res, 200, {
					status: "ok",
					app: APP_NAME,
					version: APP_VERSION,
					stateless: true,
					databaseRequired: false,
					residentCiEngine: false,
					storage: quota,
					runnerConfigured: Boolean(runnerUrl),
					uptimeMs: Math.round(process.uptime() * 1000),
				})
			}

			if (method === "GET" && pathname === "/api/v2/capabilities") {
				return sendJson(res, 200, {
					apiVersion: "v2",
					compatibleWith: ["v1"],
					authentication: {
						type: "bearer-scoped",
						scopes: SCOPES,
						roles: Object.keys(ROLE_SCOPES),
						oauthModel: "google-oauth-code-flow-plus-drive-consent",
					},
					snapshots: {
						immutable: true,
						revision: "sha256",
						archive: "zip",
						redirectCacheControl: "private, no-store",
					},
					pullRequests: {
						model: "complete-snapshot-cas",
						staleBaseResponse: 409,
						independentReviewBoundToArtifacts: true,
					},
					storageAdapters: {
						active: storage.name,
						available: ["local", "google-drive", "s3"],
					},
					ci: {
						residentEngine: false,
						dispatchContract: "hmac-sha256-outbound-webhook",
						workflowFormat: ".github/workflows/*.yml",
						providers: CI_PROVIDERS_CATALOG.map((p) => p.id),
					},
					mcp: {
						enabled: true,
						endpoint: "/api/v2/mcp",
						protocolVersion: "2025-03-26",
						confirmationRequiredForSensitiveWrites: true,
					},
					openApiUrl: "/api/v2/openapi.json",
				})
			}

			if (method === "GET" && pathname === "/api/v2/openapi.json") {
				return sendJson(res, 200, buildOpenApiSpec(origin))
			}

			if (method === "GET" && pathname === "/api/v2/integrations/catalog") {
				return sendJson(res, 200, {
					ciProviders: CI_PROVIDERS_CATALOG,
					cloudProviders: CLOUD_DEPLOY_CATALOG,
					storageAdapters: {
						active: storage.name,
						googleDrive: describeGoogleDriveAdapter(env),
						s3Compatible: describeS3Adapter(env),
					},
					authEvaluation: AUTH_EVALUATION,
				})
			}

			if (method === "GET" && pathname === "/api/v2/events") {
				store.requireScope(actor, "repo:read")
				const after = Number(url.searchParams.get("after") ?? 0)
				const limit = Number(url.searchParams.get("limit") ?? 50)
				return sendJson(res, 200, store.getEvents(after, limit), { Vary: "Authorization" })
			}

			if (method === "GET" && pathname === "/api/v2/search") {
				const q = url.searchParams.get("q") || ""
				return sendJson(res, 200, store.search(actor, q))
			}

			if (method === "GET" && pathname === "/api/v2/audit") {
				store.requireScope(actor, "audit:read")
				return sendJson(res, 200, { entries: store.state.audit })
			}

			if (method === "GET" && pathname === "/api/v2/tokens") {
				store.requireScope(actor, "team:manage")
				return sendJson(res, 200, { tokens: store.listTokens() })
			}

			if (method === "POST" && pathname === "/api/v2/tokens") {
				store.requireScope(actor, "team:manage")
				const { json } = await readJsonBody(req)
				const created = await store.createToken({
					name: json.name,
					email: json.email || actor.email,
					role: json.role || "contributor",
					scopes: json.scopes,
					createdBy: actor,
				})
				return sendJson(res, 201, created)
			}

			let m = /^\/api\/v2\/tokens\/([^/]+)$/.exec(pathname)
			if (m && method === "DELETE") {
				store.requireScope(actor, "team:manage")
				const revoked = await store.revokeToken(actor, decodeURIComponent(m[1]))
				return sendJson(res, 200, { token: revoked })
			}

			// --- Remote MCP (ChatGPT / Claude) ---
			if (method === "POST" && pathname === "/api/v2/mcp") {
				const { json } = await readJsonBody(req)
				const response = await handleMcpRequest({ store, actor, body: json, baseUrl: origin })
				return sendJson(res, 200, response)
			}

			// --- Artifact download ---
			m = /^\/api\/v2\/artifacts\/([^/]+)\/download$/.exec(pathname)
			if (m && method === "GET") {
				const { record, buffer } = await store.readArtifact(decodeURIComponent(m[1]))
				return sendBytes(res, 200, buffer, record.contentType, {
					"Cache-Control": "private, no-store",
					"Content-Disposition": `attachment; filename="${record.name}"`,
					"X-Content-SHA256": record.sha256,
					ETag: `"${record.sha256}"`,
				})
			}

			// --- Repositories collection ---
			if (method === "GET" && pathname === "/api/v2/repos") {
				return sendJson(res, 200, { repositories: store.listRepos(actor) })
			}

			if (method === "POST" && pathname === "/api/v2/repos") {
				store.requireScope(actor, "repo:write")
				const { json } = await readJsonBody(req)
				const zipBuffer = json.zipBase64 ? Buffer.from(json.zipBase64, "base64") : null
				const created = await store.createRepo(actor, {
					owner: json.owner,
					name: json.name,
					description: json.description,
					visibility: json.visibility,
					files: json.files || [],
					zipBuffer,
					policy: json.policy,
				})
				return sendJson(res, 201, { repository: created })
			}

			// --- Repo-scoped routes ---
			m = /^\/api\/v2\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname)
			if (m) {
				const owner = decodeURIComponent(m[1])
				const repoName = decodeURIComponent(m[2])
				const rest = m[3] || ""

				if (rest === "" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, {
						repository: store.summarizeRepo(repo),
						members: repo.members,
						ciConnections: repo.ciConnections,
					})
				}

				if (rest === "" && method === "PATCH") {
					store.requireScope(actor, "repo:write")
					const { json } = await readJsonBody(req)
					return sendJson(res, 200, {
						repository: await store.updateRepoSettings(actor, owner, repoName, json),
					})
				}

				if (rest === "" && method === "DELETE") {
					store.requireScope(actor, "admin")
					return sendJson(res, 200, await store.deleteRepo(actor, owner, repoName))
				}

				// Snapshots
				if (rest === "/snapshots" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, { snapshots: [...repo.snapshots].reverse() })
				}

				if (rest === "/snapshots" && method === "POST") {
					store.requireScope(actor, "snapshot:write")
					const { json } = await readJsonBody(req)
					const zipBuffer = json.zipBase64 ? Buffer.from(json.zipBase64, "base64") : null
					const snapshot = await store.publishSnapshot(actor, owner, repoName, {
						files: json.files || null,
						zipBuffer,
						source: json.source || "repository.synced",
					})
					return sendJson(res, 201, { snapshot })
				}

				let sm = /^\/snapshots\/([^/]+)\/download$/.exec(rest)
				if (sm && method === "GET") {
					// Upstream Harbur fix (issue #60 / PR #61): NEVER cache temporary signed snapshot links as immutable!
					const { repo, snapshot, buffer } = await store.readSnapshotZip(
						owner,
						repoName,
						decodeURIComponent(sm[1]),
						actor,
					)
					return sendBytes(res, 200, buffer, "application/zip", {
						"Cache-Control": "private, no-store",
						"Content-Disposition": `attachment; filename="${repo.name}-${snapshot.revision.slice(0, 12)}.zip"`,
						"X-Content-SHA256": snapshot.sha256,
						ETag: `"${snapshot.sha256}"`,
						Vary: "Authorization",
					})
				}

				sm = /^\/snapshots\/([^/]+)\/files$/.exec(rest)
				if (sm && method === "GET") {
					const data = await store.listSnapshotFiles(owner, repoName, decodeURIComponent(sm[1]), actor)
					return sendJson(res, 200, data)
				}

				sm = /^\/snapshots\/([^/]+)\/file$/.exec(rest)
				if (sm && method === "GET") {
					const filePath = url.searchParams.get("path") || ""
					const data = await store.readSnapshotFile(owner, repoName, decodeURIComponent(sm[1]), filePath, actor)
					return sendJson(res, 200, data)
				}

				// Issues
				if (rest === "/issues" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					const stateFilter = url.searchParams.get("state")
					const issues = stateFilter
						? repo.issues.filter((i) => i.state === stateFilter)
						: repo.issues
					return sendJson(res, 200, { issues: [...issues].sort((a, b) => b.number - a.number) })
				}

				if (rest === "/issues" && method === "POST") {
					store.requireScope(actor, "issue:write")
					const { json } = await readJsonBody(req)
					const issue = await store.createIssue(actor, owner, repoName, json)
					return sendJson(res, 201, { issue })
				}

				sm = /^\/issues\/(\d+)$/.exec(rest)
				if (sm && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					const issue = repo.issues.find((i) => i.number === Number(sm[1]))
					if (!issue) throw new HttpError(404, "ISSUE_NOT_FOUND", `Issue #${sm[1]} not found.`)
					return sendJson(res, 200, { issue })
				}
				if (sm && method === "PATCH") {
					store.requireScope(actor, "issue:write")
					const { json } = await readJsonBody(req)
					const issue = await store.updateIssue(actor, owner, repoName, Number(sm[1]), json)
					return sendJson(res, 200, { issue })
				}

				sm = /^\/issues\/(\d+)\/comments$/.exec(rest)
				if (sm && method === "POST") {
					store.requireScope(actor, "issue:write")
					const { json } = await readJsonBody(req)
					const comment = await store.commentOnIssue(actor, owner, repoName, Number(sm[1]), json.body)
					return sendJson(res, 201, { comment })
				}

				// Pull Requests
				if (rest === "/pulls" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					const pulls = repo.pulls
						.map((p) => store.enrichPullRequest(repo, p))
						.sort((a, b) => b.number - a.number)
					return sendJson(res, 200, { pulls })
				}

				if (rest === "/pulls" && method === "POST") {
					store.requireScope(actor, "pr:write")
					const { json } = await readJsonBody(req)
					const zipBuffer = json.zipBase64 ? Buffer.from(json.zipBase64, "base64") : null
					const pull = await store.createPullRequest(actor, owner, repoName, {
						title: json.title,
						body: json.body,
						files: json.files || [],
						zipBuffer,
					})
					return sendJson(res, 201, { pull })
				}

				sm = /^\/pulls\/(\d+)$/.exec(rest)
				if (sm && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					const pr = repo.pulls.find((p) => p.number === Number(sm[1]))
					if (!pr) throw new HttpError(404, "PR_NOT_FOUND", `PR #${sm[1]} not found.`)
					return sendJson(res, 200, { pull: store.enrichPullRequest(repo, pr) })
				}

				sm = /^\/pulls\/(\d+)\/diff$/.exec(rest)
				if (sm && method === "GET") {
					const diff = await store.getPullRequestDiff(owner, repoName, Number(sm[1]), actor)
					return sendJson(res, 200, diff)
				}

				sm = /^\/pulls\/(\d+)\/review$/.exec(rest)
				if (sm && method === "POST") {
					store.requireScope(actor, "pr:review")
					const { json } = await readJsonBody(req)
					const pull = await store.reviewPullRequest(actor, owner, repoName, Number(sm[1]), json)
					return sendJson(res, 200, { pull })
				}

				sm = /^\/pulls\/(\d+)\/merge$/.exec(rest)
				if (sm && method === "POST") {
					store.requireScope(actor, "pr:merge")
					const result = await store.mergePullRequest(actor, owner, repoName, Number(sm[1]))
					return sendJson(res, 200, result)
				}

				// Teams
				if (rest === "/teams" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, { members: repo.members })
				}

				if (rest === "/teams" && method === "POST") {
					store.requireScope(actor, "team:manage")
					const { json } = await readJsonBody(req)
					const members = await store.upsertMember(actor, owner, repoName, json)
					return sendJson(res, 200, { members })
				}

				// Workflows & CI/CD
				if (rest === "/workflows" && method === "GET") {
					const revision = url.searchParams.get("revision") || "latest"
					return sendJson(res, 200, await store.discoverWorkflows(owner, repoName, revision, actor))
				}

				if (rest === "/ci/connections" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, { connections: repo.ciConnections })
				}

				if (rest === "/ci/connections" && method === "POST") {
					store.requireScope(actor, "team:manage")
					const { json } = await readJsonBody(req)
					const connection = await store.addCiConnection(actor, owner, repoName, json)
					return sendJson(res, 201, { connection })
				}

				if (rest === "/ci/dispatch" && method === "POST") {
					store.requireScope(actor, "ci:dispatch")
					const { json } = await readJsonBody(req)
					const result = await store.dispatchWorkflow(actor, owner, repoName, {
						workflowPath: json.workflowPath,
						revision: json.revision || "latest",
						connectionId: json.connectionId || null,
						mode: json.mode || "auto",
						baseUrl: origin,
					})
					return sendJson(res, 202, result)
				}

				if (rest === "/ci/runs" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, { runs: repo.runs })
				}

				sm = /^\/ci\/runs\/([^/]+)$/.exec(rest)
				if (sm && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					const run = repo.runs.find((r) => r.id === decodeURIComponent(sm[1]))
					if (!run) throw new HttpError(404, "RUN_NOT_FOUND", `Run "${sm[1]}" not found.`)
					return sendJson(res, 200, { run })
				}

				sm = /^\/ci\/runs\/([^/]+)\/retry$/.exec(rest)
				if (sm && method === "POST") {
					store.requireScope(actor, "ci:dispatch")
					const result = await store.retryRun(actor, owner, repoName, decodeURIComponent(sm[1]), origin)
					return sendJson(res, 202, result)
				}

				sm = /^\/ci\/runs\/([^/]+)\/callback$/.exec(rest)
				if (sm && method === "POST") {
					const { raw, json } = await readJsonBody(req)
					const timestamp = req.headers["x-harbur-timestamp"]
					const signature = req.headers["x-harbur-signature-256"]
					const nonce = req.headers["x-harbur-nonce"]

					const sigCheck = verifyHmacPayload({
						secret: hmacSecret,
						timestamp: typeof timestamp === "string" ? timestamp : "",
						signature: typeof signature === "string" ? signature : "",
						rawBody: raw,
					})
					if (!sigCheck.ok) {
						throw new HttpError(401, "INVALID_CALLBACK_SIGNATURE", sigCheck.reason)
					}
					const replayCheck = store.replayGuard.consume(typeof nonce === "string" ? nonce : "")
					if (!replayCheck.ok) {
						throw new HttpError(409, "REPLAY_DETECTED", replayCheck.reason)
					}
					const run = await store.applyRunnerCallback(owner, repoName, decodeURIComponent(sm[1]), json)
					return sendJson(res, 200, { run })
				}

				// Releases
				if (rest === "/releases" && method === "GET") {
					const repo = store.getRepoOrThrow(owner, repoName, actor)
					return sendJson(res, 200, { releases: repo.releases })
				}

				if (rest === "/releases" && method === "POST") {
					store.requireScope(actor, "release:write")
					const { json } = await readJsonBody(req)
					const release = await store.createRelease(actor, owner, repoName, json)
					return sendJson(res, 201, { release })
				}
			}

			return sendJson(res, 404, {
				error: "Not Found",
				code: "ROUTE_NOT_FOUND",
				path: pathname,
			})
		} catch (err) {
			if (err instanceof HttpError) {
				return sendJson(res, err.status, {
					error: err.message,
					code: err.code,
					details: err.details,
				})
			}
			console.error("[harbur:error]", err)
			return sendJson(res, 500, {
				error: err?.message || "Internal server error.",
				code: "INTERNAL_ERROR",
			})
		} finally {
			if (timingEnabled) {
				console.log(`[harbur:timing] ${method} ${pathname} ${res.statusCode} ${Date.now() - startMs}ms`)
			}
		}
	})

	return {
		server,
		store,
		hmacSecret,
		sha256Hex,
		async listen(port = Number(env.PORT || 4310), host = env.HOST || "127.0.0.1") {
			await new Promise((resolve) => server.listen(port, host, resolve))
			const addr = server.address()
			return { host, port: addr.port, url: `http://${host}:${addr.port}` }
		},
		async close() {
			await new Promise((resolve) => server.close(resolve))
		},
	}
}

// Direct CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const instance = await createHarburServer()
	const info = await instance.listen()
	console.log(`[harbur] Server listening at ${info.url} (storage=${instance.store.storage.name})`)
}
