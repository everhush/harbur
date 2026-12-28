import assert from "node:assert/strict"
import { test } from "node:test"
import { diffRepositoryFiles } from "./diff.ts"
import { baseFiles, file, initialState, openPullRequest, REPO, withFiles } from "./fixtures.ts"
import { mergeLegacy, proposalSha256 } from "./legacy-merge.ts"
import { mergeScoped } from "./scoped-merge.ts"
import type { DriveState } from "./types.ts"

const STALE =
	"Repository changed after this pull request was created. Recreate the pull request from the current repository."

const filesA = withFiles(file("src/app.ts", "export const app = 2\n"))
const filesB = withFiles(file("src/util.ts", "export const util = 2\n"))
const prA = openPullRequest(1, filesA)
const prB = openPullRequest(2, filesB)

test("legacy: merging PR A blocks PR B although they touch different files", () => {
	const afterA = mergeLegacy(initialState(), REPO, prA, filesA).state
	assert.throws(() => mergeLegacy(afterA, REPO, prB, filesB), { message: STALE })
})

const merged = (state: DriveState) => state.snapshots.get(state.repositoryZipFileIds[REPO])!

test("scoped: PR B merges after PR A and both changes survive", () => {
	const afterA = mergeLegacy(initialState(), REPO, prA, filesA).state
	const result = mergeScoped(afterA, REPO, prB, filesB)
	assert.equal(result.pullRequest.state, "merged")
	assert.equal(result.pullRequest.baseRepositoryZipFileId, afterA.repositoryZipFileIds[REPO])
	assert.equal(
		proposalSha256(merged(result.state)),
		proposalSha256(
			withFiles(
				file("src/app.ts", "export const app = 2\n"),
				file("src/util.ts", "export const util = 2\n"),
			),
		),
	)
})

test("scoped: overlapping PR is rejected and only the shared path is named", () => {
	const filesC = withFiles(
		file("src/app.ts", "export const app = 3\n"),
		file("src/util.ts", "export const util = 3\n"),
	)
	const afterA = mergeScoped(initialState(), REPO, prA, filesA).state
	assert.throws(() => mergeScoped(afterA, REPO, openPullRequest(3, filesC), filesC), {
		message:
			"Conflicting changes to: src/app.ts (top-level code). 1 other file(s) in this PR are unaffected and would merge cleanly.",
	})
})

test("with an unmoved base, legacy and scoped merge the same files, deletions included", () => {
	const files = baseFiles.filter((entry) => entry.path !== "src/util.ts")
	const pr = openPullRequest(4, files)
	const legacy = mergeLegacy(initialState(), REPO, pr, files)
	const scoped = mergeScoped(initialState(), REPO, pr, files)
	assert.equal(proposalSha256(merged(scoped.state)), proposalSha256(merged(legacy.state)))
})

test("diff ignores file order and compares bytes", () => {
	const reordered = [...baseFiles].reverse()
	assert.deepEqual(
		diffRepositoryFiles(baseFiles, reordered).map((d) => [d.path, d.status]),
		[
			["README.md", "unchanged"],
			["src/app.ts", "unchanged"],
			["src/util.ts", "unchanged"],
		],
	)
	const sameSize = withFiles(file("src/app.ts", "export const app = 9\n"))
	assert.equal(
		diffRepositoryFiles(baseFiles, sameSize).find((d) => d.path === "src/app.ts")?.status,
		"modified",
	)
})

test("scoped: a proposal altered after creation is rejected", () => {
	assert.throws(() => mergeScoped(initialState(), REPO, prA, filesB), {
		message: "Pull request proposal ZIP changed after creation.",
	})
})

test("scoped: a moved base whose original snapshot is gone falls back to rejecting", () => {
	const state = mergeLegacy(initialState(), REPO, prA, filesA).state
	state.snapshots.delete("zip-base")
	assert.throws(() => mergeScoped(state, REPO, prB, filesB), { message: STALE })
})

test("scoped: a path cannot become both a file and a folder", () => {
	const filesDocsFile = withFiles(file("docs", "notes\n"))
	const filesDocsFolder = withFiles(file("docs/a.md", "a\n"))
	const after = mergeScoped(
		initialState(),
		REPO,
		openPullRequest(5, filesDocsFile),
		filesDocsFile,
	).state
	assert.throws(
		() => mergeScoped(after, REPO, openPullRequest(6, filesDocsFolder), filesDocsFolder),
		{ message: "Conflicting changes: docs would be both a file and a folder." },
	)
})
