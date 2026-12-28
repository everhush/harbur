import assert from "node:assert/strict"
import { test } from "node:test"
import { repositoryFileBytes } from "./diff.ts"
import { file, openPullRequest, REPO } from "./fixtures.ts"
import { mergeScoped } from "./scoped-merge.ts"
import type { DriveState, RepositoryFile } from "./types.ts"

// Merges PR A, then PR B, both opened against the same one-file base.
function mergeBoth(path: string, base: string, a: string | null, b: string) {
	const filesOf = (text: string | null) => (text === null ? [] : [file(path, text)])
	const start: DriveState = {
		repositoryZipFileIds: { [REPO]: "zip-base" },
		snapshots: new Map([["zip-base", filesOf(base)]]),
	}
	const afterA = mergeScoped(start, REPO, openPullRequest(1, filesOf(a)), filesOf(a)).state
	const { state } = mergeScoped(afterA, REPO, openPullRequest(2, filesOf(b)), filesOf(b))
	return state.snapshots.get(state.repositoryZipFileIds[REPO])!
}

const textOf = (files: RepositoryFile[]) =>
	Buffer.from(repositoryFileBytes(files[0])).toString("utf8")

const fileLevel = (path: string) => ({
	message: `Conflicting changes to: ${path}. 0 other file(s) in this PR are unaffected and would merge cleanly.`,
})
const named = (path: string, what: string) => fileLevel(`${path} (${what})`)

const code = "export function a() {\n\treturn 1\n}\n\nexport function b() {\n\treturn 1\n}\n"
const editA = code.replace("return 1", "return 2")
const editB = code.replace(/return 1\n}\n$/, "return 3\n}\n")

test("edits to different functions in one file merge, byte for byte", () => {
	const [merged] = mergeBoth("src/app.ts", code, editA, editB)
	const expected = "export function a() {\n\treturn 2\n}\n\nexport function b() {\n\treturn 3\n}\n"
	assert.deepEqual(Buffer.from(repositoryFileBytes(merged)), Buffer.from(expected))
	assert.equal(merged.size, Buffer.byteLength(expected))
})

test("edits to the same function are rejected, naming it", () => {
	const other = code.replace("return 1", "return 4")
	assert.throws(() => mergeBoth("src/app.ts", code, editA, other), named("src/app.ts", "a"))
})

test("a file that fails to parse keeps the file-level rejection", () => {
	const broken = editB.replace("function b() {", "function b( {")
	assert.throws(() => mergeBoth("src/app.ts", code, editA, broken), fileLevel("src/app.ts"))
})

test("unsupported extensions behave as before", () => {
	const yaml = "a: 1\nb: 1\n"
	assert.throws(
		() => mergeBoth("config.yaml", yaml, "a: 2\nb: 1\n", "a: 1\nb: 2\n"),
		fileLevel("config.yaml"),
	)
})

test("deleting a file that the other PR edited stays a file-level conflict", () => {
	assert.throws(() => mergeBoth("src/app.ts", code, null, editB), fileLevel("src/app.ts"))
})

test("JSON: different new keys merge", () => {
	const merged = mergeBoth(
		"package.json",
		'{\n  "name": "x"\n}\n',
		'{\n  "name": "x",\n  "a": 1\n}\n',
		'{\n  "name": "x",\n  "b": 2\n}\n',
	)
	assert.deepEqual(JSON.parse(textOf(merged)), { name: "x", a: 1, b: 2 })
})

test("JSON: the same key is rejected, naming it", () => {
	assert.throws(
		() => mergeBoth("package.json", '{"v": 1}', '{"v": 2}', '{"v": 3}'),
		named("package.json", "v"),
	)
})
