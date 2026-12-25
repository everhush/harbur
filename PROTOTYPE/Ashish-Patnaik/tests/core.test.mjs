import assert from "node:assert/strict"
import test from "node:test"
import { NonceReplayGuard, signHmacPayload, verifyHmacPayload, verifySignedTicket, createSignedTicket } from "../src/core/crypto.mjs"
import { diffFileTrees } from "../src/core/diff.mjs"
import { isVcsPath, normalizeRepoPath, assertValidRepoName } from "../src/core/paths.mjs"
import { parseWorkflowYaml } from "../src/core/workflow-parser.mjs"
import { createZipBuffer, extractZipBuffer } from "../src/core/zip.mjs"

test("path normalization blocks traversal and NUL bytes", () => {
	assert.equal(normalizeRepoPath("\\src\\\\index.mjs"), "src/index.mjs")
	assert.throws(() => normalizeRepoPath("../secret.env"))
	assert.throws(() => normalizeRepoPath("src/../../etc/passwd"))
	assert.throws(() => normalizeRepoPath("bad\0path.txt"))
	assert.equal(isVcsPath(".git/config"), true)
	assert.equal(isVcsPath("src/.hg/store"), true)
	assert.equal(isVcsPath("src/app.mjs"), false)
	assert.equal(assertValidRepoName("harbur-2027.v2"), "harbur-2027.v2")
	assert.throws(() => assertValidRepoName("-bad-name"))
})

test("ZIP builder is deterministic and strips VCS metadata", () => {
	const filesA = [
		{ path: "b.txt", content: "second" },
		{ path: ".git/HEAD", content: "ref: refs/heads/main" },
		{ path: "a.txt", content: "first" },
	]
	const filesB = [
		{ path: "a.txt", content: "first" },
		{ path: "b.txt", content: "second" },
	]
	const zipA = createZipBuffer(filesA)
	const zipB = createZipBuffer(filesB)
	assert.equal(zipA.sha256, zipB.sha256)
	const extracted = extractZipBuffer(zipA.buffer)
	assert.deepEqual(
		extracted.map((f) => f.path),
		["a.txt", "b.txt"],
	)
})

test("ZIP builder rejects case-colliding duplicate paths", () => {
	assert.throws(() =>
		createZipBuffer([
			{ path: "README.md", content: "a" },
			{ path: "readme.md", content: "b" },
		]),
	)
})

test("ZIP extractor rejects corrupt archives and truncated files", () => {
	assert.throws(() => extractZipBuffer(Buffer.from("not-a-zip")))
	assert.throws(() => extractZipBuffer(Buffer.alloc(32, 0)))
})

test("diff engine returns exact hunks with line numbers and handles binary files", () => {
	const base = [
		{ path: "app.mjs", data: Buffer.from("line1\nline2\nold\nline4\n"), sha256: "a", size: 22 },
		{ path: "same.txt", data: Buffer.from("unchanged"), sha256: "same", size: 9 },
		{ path: "icon.bin", data: Buffer.from([0, 1, 2, 3]), sha256: "b1", size: 4 },
	]
	const prop = [
		{ path: "app.mjs", data: Buffer.from("line1\nline2\nnew\nline4\n"), sha256: "c", size: 22 },
		{ path: "same.txt", data: Buffer.from("unchanged"), sha256: "same", size: 9 },
		{ path: "icon.bin", data: Buffer.from([0, 1, 2, 9]), sha256: "b2", size: 4 },
		{ path: "added.txt", data: Buffer.from("hello\n"), sha256: "d", size: 6 },
	]
	const diff = diffFileTrees(base, prop)
	assert.equal(diff.stats.filesChanged, 3)
	assert.equal(diff.stats.additions, 2)
	assert.equal(diff.stats.deletions, 1)
	const appChange = diff.changes.find((c) => c.path === "app.mjs")
	assert.equal(appChange.hunks.length, 1)
	assert.match(appChange.hunks[0].header, /^@@ -1,4 \+1,4 @@$/)
	const binChange = diff.changes.find((c) => c.path === "icon.bin")
	assert.equal(binChange.binary, true)
})

test("workflow YAML parser reads triggers, jobs, artifacts, and release flags", () => {
	const yaml = `
name: Release CI
on:
  - snapshot
  - workflow_dispatch
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Run tests
        run: npm test
      - name: Upload artifact
        uses: actions/upload-artifact@v4
      - name: Publish release
        uses: softprops/action-gh-release@v2
`
	const parsed = parseWorkflowYaml(".github/workflows/release.yml", yaml)
	assert.equal(parsed.name, "Release CI")
	assert.deepEqual(parsed.triggers, ["snapshot", "workflow_dispatch"])
	assert.equal(parsed.jobs.length, 1)
	assert.equal(parsed.publishesArtifacts, true)
	assert.equal(parsed.publishesRelease, true)
})

test("HMAC signatures, tickets, and replay guard reject tampering and replays", () => {
	const secret = "test-secret-123"
	const body = JSON.stringify({ status: "success" })
	const ts = String(Date.now())
	const sig = signHmacPayload(secret, ts, body)
	assert.equal(verifyHmacPayload({ secret, timestamp: ts, signature: sig, rawBody: body }).ok, true)
	assert.equal(verifyHmacPayload({ secret, timestamp: ts, signature: sig, rawBody: '{"status":"hacked"}' }).ok, false)
	assert.equal(verifyHmacPayload({ secret, timestamp: String(Date.now() - 600_000), signature: sig, rawBody: body }).ok, false)

	const guard = new NonceReplayGuard()
	assert.equal(guard.consume("nonce-1").ok, true)
	assert.equal(guard.consume("nonce-1").ok, false)

	const ticket = createSignedTicket(secret, { repo: "a/b" }, 5_000)
	assert.equal(verifySignedTicket(secret, ticket).ok, true)
	assert.equal(verifySignedTicket("wrong-secret", ticket).ok, false)
})
