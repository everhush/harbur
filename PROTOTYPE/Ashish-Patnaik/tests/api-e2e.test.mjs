import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { createExternalRunner } from "../runner/external-runner.mjs"
import { signHmacPayload } from "../src/core/crypto.mjs"
import { createHarburServer } from "../src/server.mjs"
import { LocalSnapshotAdapter } from "../src/storage/adapter.mjs"

async function jsonReq(baseUrl, pathName, { method = "GET", token = null, body = undefined, headers = {} } = {}) {
	const h = { ...headers }
	if (token) h.Authorization = `Bearer ${token}`
	if (body !== undefined) h["Content-Type"] = "application/json"
	const res = await fetch(`${baseUrl}${pathName}`, {
		method,
		headers: h,
		body: body !== undefined ? JSON.stringify(body) : undefined,
	})
	const text = await res.text()
	let data = null
	try { data = JSON.parse(text) } catch { data = text }
	return { status: res.status, headers: res.headers, data }
}

test("full end-to-end collaboration, CAS merge, external CI runner, security, and MCP flow", async () => {
	const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "harbur-e2e-"))
	const hmacSecret = "e2e-test-hmac-secret"
	const runner = await createExternalRunner({ hmacSecret, sync: true })
	const runnerInfo = await runner.listen(0, "127.0.0.1")

	const storage = new LocalSnapshotAdapter(tmpDir)
	const harbur = await createHarburServer({ storage, hmacSecret, runnerUrl: runnerInfo.url })
	const serverInfo = await harbur.listen(0, "127.0.0.1")
	const base = serverInfo.url

	try {
		// 1. Bootstrap tokens
		const adminTok = (await harbur.store.createToken({ name: "Admin", email: "admin@test.local", role: "admin" })).token
		const revTok = (await harbur.store.createToken({ name: "Reviewer", email: "rev@test.local", role: "merge" })).token
		const viewerTok = (await harbur.store.createToken({ name: "Viewer", email: "viewer@test.local", role: "viewer" })).token

		// 2. Discovery & OpenAPI
		const cap = await jsonReq(base, "/api/v2/capabilities")
		assert.equal(cap.status, 200)
		assert.equal(cap.data.ci.residentEngine, false)
		assert.equal(cap.data.snapshots.redirectCacheControl, "private, no-store")

		const spec = await jsonReq(base, "/api/v2/openapi.json")
		assert.equal(spec.status, 200)
		assert.equal(spec.data.openapi, "3.1.0")

		// 3. Scope enforcement & private repo isolation
		const noAuth = await jsonReq(base, "/api/v2/audit")
		assert.equal(noAuth.status, 401)
		const wrongScope = await jsonReq(base, "/api/v2/repos", {
			method: "POST",
			token: viewerTok,
			body: { owner: "acme", name: "app" },
		})
		assert.equal(wrongScope.status, 403)

		// 4. Create public & private repos
		const baseFiles = [
			{ path: "README.md", content: "# demo\n" },
			{ path: "src/app.mjs", content: "export const v = 1\n" },
			{ path: ".github/workflows/build-and-release.yml", content: "name: Build & Release\non: [snapshot]\njobs:\n  ci:\n    runs-on: ubuntu-latest\n    steps:\n      - name: test\n        run: npm test\n" },
			{ path: ".github/workflows/strict-lint.yml", content: "name: Lint\non: [pull_request]\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - name: lint\n        run: npm run lint\n" },
		]
		const pub = await jsonReq(base, "/api/v2/repos", {
			method: "POST",
			token: adminTok,
			body: { owner: "acme", name: "demo", visibility: "public", files: baseFiles },
		})
		assert.equal(pub.status, 201)
		const rev1 = pub.data.repository.latestSnapshot.revision

		await jsonReq(base, "/api/v2/repos", {
			method: "POST",
			token: adminTok,
			body: { owner: "acme", name: "secret-repo", visibility: "private", files: [{ path: "README.md", content: "private" }] },
		})
		const anonPrivate = await jsonReq(base, "/api/v2/repos/acme/secret-repo")
		assert.equal(anonPrivate.status, 404)

		// 5. Snapshot download sets private, no-store + X-Content-SHA256
		const dlRes = await fetch(`${base}/api/v2/repos/acme/demo/snapshots/${rev1}/download`)
		assert.equal(dlRes.status, 200)
		assert.equal(dlRes.headers.get("cache-control"), "private, no-store")
		assert.equal(dlRes.headers.get("x-content-sha256"), rev1)
		const dlBytes = Buffer.from(await dlRes.arrayBuffer())
		assert.equal(crypto.createHash("sha256").update(dlBytes).digest("hex"), rev1)

		// 6. Issue lifecycle + label validation
		const badIssue = await jsonReq(base, "/api/v2/repos/acme/demo/issues", {
			method: "POST",
			token: adminTok,
			body: { title: "Bad label", labels: ["nonexistent"] },
		})
		assert.equal(badIssue.status, 400)
		const goodIssue = await jsonReq(base, "/api/v2/repos/acme/demo/issues", {
			method: "POST",
			token: adminTok,
			body: { title: "Fix cache header", labels: ["bug"] },
		})
		assert.equal(goodIssue.status, 201)
		const cmt = await jsonReq(base, `/api/v2/repos/acme/demo/issues/${goodIssue.data.issue.number}/comments`, {
			method: "POST",
			token: revTok,
			body: { body: "Confirmed bug" },
		})
		assert.equal(cmt.status, 201)

		// 7. PR lifecycle: no-op rejected, self-review blocked, independent review, merge, stale CAS 409
		const noopPr = await jsonReq(base, "/api/v2/repos/acme/demo/pulls", {
			method: "POST",
			token: adminTok,
			body: { title: "No-op PR", files: baseFiles },
		})
		assert.equal(noopPr.status, 400)

		const pr1Files = baseFiles.map((f) => (f.path === "src/app.mjs" ? { ...f, content: "export const v = 2\n" } : f))
		const pr2Files = baseFiles.map((f) => (f.path === "README.md" ? { ...f, content: "# demo updated\n" } : f))

		const pr1 = await jsonReq(base, "/api/v2/repos/acme/demo/pulls", {
			method: "POST",
			token: adminTok,
			body: { title: "Bump v to 2", files: pr1Files },
		})
		assert.equal(pr1.status, 201)

		const pr2 = await jsonReq(base, "/api/v2/repos/acme/demo/pulls", {
			method: "POST",
			token: adminTok,
			body: { title: "Update README", files: pr2Files },
		})
		assert.equal(pr2.status, 201)

		// Author cannot approve own PR
		const selfReview = await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr1.data.pull.number}/review`, {
			method: "POST",
			token: adminTok,
			body: { decision: "approve" },
		})
		assert.equal(selfReview.status, 403)

		// Merge without review blocked
		const unreviewedMerge = await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr1.data.pull.number}/merge`, {
			method: "POST",
			token: revTok,
		})
		assert.equal(unreviewedMerge.status, 409)

		// Independent reviewer approves both
		assert.equal(
			(await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr1.data.pull.number}/review`, {
				method: "POST",
				token: revTok,
				body: { decision: "approve" },
			})).status,
			200,
		)
		assert.equal(
			(await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr2.data.pull.number}/review`, {
				method: "POST",
				token: revTok,
				body: { decision: "approve" },
			})).status,
			200,
		)

		// Merge PR #1 succeeds
		const merge1 = await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr1.data.pull.number}/merge`, {
			method: "POST",
			token: revTok,
		})
		assert.equal(merge1.status, 200)
		assert.equal(merge1.data.pullRequest.state, "merged")

		// Merge PR #2 MUST fail with 409 STALE_BASE_CONFLICT
		const staleMerge = await jsonReq(base, `/api/v2/repos/acme/demo/pulls/${pr2.data.pull.number}/merge`, {
			method: "POST",
			token: revTok,
		})
		assert.equal(staleMerge.status, 409)
		assert.equal(staleMerge.data.code, "STALE_BASE_CONFLICT")

		// 8. External CI/CD Runner end-to-end: PASS + artifacts + auto-release
		const passDispatch = await jsonReq(base, "/api/v2/repos/acme/demo/ci/dispatch", {
			method: "POST",
			token: adminTok,
			body: { workflowPath: ".github/workflows/build-and-release.yml", mode: "force-pass" },
		})
		assert.equal(passDispatch.status, 202)
		const passRun = await jsonReq(base, `/api/v2/repos/acme/demo/ci/runs/${passDispatch.data.run.id}`)
		assert.equal(passRun.data.run.status, "success")
		assert.equal(passRun.data.run.artifacts.length, 2)
		assert.ok(passRun.data.run.releaseTag)

		// Verify downloadable artifact SHA-256
		const art = passRun.data.run.artifacts[0]
		const artRes = await fetch(`${base}/api/v2/artifacts/${art.id}/download`)
		assert.equal(artRes.status, 200)
		const artBuf = Buffer.from(await artRes.arrayBuffer())
		assert.equal(crypto.createHash("sha256").update(artBuf).digest("hex"), art.sha256)

		// 9. External CI/CD Runner: FAIL workflow + error logs
		const failDispatch = await jsonReq(base, "/api/v2/repos/acme/demo/ci/dispatch", {
			method: "POST",
			token: adminTok,
			body: { workflowPath: ".github/workflows/strict-lint.yml", mode: "force-fail" },
		})
		const failRun = await jsonReq(base, `/api/v2/repos/acme/demo/ci/runs/${failDispatch.data.run.id}`)
		assert.equal(failRun.data.run.status, "failure")
		assert.ok(failRun.data.run.error)

		// 10. Callback security: invalid signature (401) & replay attack (409)
		const cbPath = `/api/v2/repos/acme/demo/ci/runs/${failDispatch.data.run.id}/callback`
		const cbBody = JSON.stringify({ status: "running" })
		const ts = String(Date.now())
		const validSig = signHmacPayload(hmacSecret, ts, cbBody)
		const badSig = await jsonReq(base, cbPath, {
			method: "POST",
			body: { status: "running" },
			headers: { "X-Harbur-Timestamp": ts, "X-Harbur-Nonce": "n-bad", "X-Harbur-Signature-256": "sha256=deadbeef" },
		})
		assert.equal(badSig.status, 401)
		const replay1 = await jsonReq(base, cbPath, {
			method: "POST",
			body: { status: "running" },
			headers: { "X-Harbur-Timestamp": ts, "X-Harbur-Nonce": "n-replay", "X-Harbur-Signature-256": validSig },
		})
		assert.equal(replay1.status, 200)
		const replay2 = await jsonReq(base, cbPath, {
			method: "POST",
			body: { status: "running" },
			headers: { "X-Harbur-Timestamp": ts, "X-Harbur-Nonce": "n-replay", "X-Harbur-Signature-256": validSig },
		})
		assert.equal(replay2.status, 409)

		// 11. Provider unavailable recovery + retry
		runner.setOnline(false)
		const offlineDispatch = await jsonReq(base, "/api/v2/repos/acme/demo/ci/dispatch", {
			method: "POST",
			token: adminTok,
			body: { workflowPath: ".github/workflows/build-and-release.yml", mode: "force-pass" },
		})
		assert.equal(offlineDispatch.data.run.status, "provider_unavailable")
		runner.setOnline(true)
		const retried = await jsonReq(base, `/api/v2/repos/acme/demo/ci/runs/${offlineDispatch.data.run.id}/retry`, {
			method: "POST",
			token: adminTok,
		})
		const retriedRun = await jsonReq(base, `/api/v2/repos/acme/demo/ci/runs/${retried.data.run.id}`)
		assert.equal(retriedRun.data.run.status, "success")
		assert.equal(retriedRun.data.run.attempt, 2)

		// 12. Remote MCP JSON-RPC + confirmation gate
		const mcpInit = await jsonReq(base, "/api/v2/mcp", {
			method: "POST",
			token: adminTok,
			body: { jsonrpc: "2.0", id: 1, method: "initialize" },
		})
		assert.equal(mcpInit.data.result.serverInfo.name, "harbur-remote-mcp")

		const mcpBlocked = await jsonReq(base, "/api/v2/mcp", {
			method: "POST",
			token: adminTok,
			body: {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "publish_release", arguments: { owner: "acme", repo: "demo", tag: "v9.9.9", confirmed: false } },
			},
		})
		assert.equal(mcpBlocked.data.error.code, -32001)

		const mcpAllowed = await jsonReq(base, "/api/v2/mcp", {
			method: "POST",
			token: adminTok,
			body: {
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "publish_release", arguments: { owner: "acme", repo: "demo", tag: "v9.9.9", confirmed: true } },
			},
		})
		assert.equal(mcpAllowed.data.result.isError, false)

		// 13. Token revocation takes effect immediately
		const tempTok = await jsonReq(base, "/api/v2/tokens", {
			method: "POST",
			token: adminTok,
			body: { name: "Temp", role: "viewer" },
		})
		assert.equal(tempTok.status, 201)
		await jsonReq(base, `/api/v2/tokens/${tempTok.data.metadata.id}`, { method: "DELETE", token: adminTok })
		const afterRevoke = await jsonReq(base, "/api/v2/events", { token: tempTok.data.token })
		assert.equal(afterRevoke.status, 401)
	} finally {
		await harbur.close()
		await runner.close()
		await fs.rm(tmpDir, { recursive: true, force: true })
	}
})
