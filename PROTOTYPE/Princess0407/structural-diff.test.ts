import assert from "node:assert/strict"
import { test } from "node:test"
import { changedNodes, mergeFile } from "./structural-diff.ts"

const names = (path: string, base: string, version: string) => {
	const changed = changedNodes(path, base, version)
	return changed && [...changed].sort()
}

const ts = `import x from "x"

function a(): number {
	return 1
}

export class B {
	m() {}
}
`

test("TypeScript: names the function, the exported class, and top-level code", () => {
	assert.deepEqual(names("f.ts", ts, ts.replace("return 1", "return 2")), ["a"])
	assert.deepEqual(names("f.ts", ts, ts.replace("m() {}", "m() { a() }")), ["B"])
	assert.deepEqual(names("f.ts", ts, ts.replace('"x"', '"y"')), ["top-level code"])
})

test("JSX is parsed for .js, .jsx and .tsx", () => {
	for (const path of ["f.js", "f.jsx", "f.tsx"]) {
		const base = "function A() {\n\treturn <p>é</p>\n}\n"
		assert.deepEqual(names(path, base, base.replace("é", "ü")), ["A"])
	}
})

test("Python: functions, decorated functions and classes", () => {
	const base = "import os\n\n@cache\ndef a():\n    return 1\n\nclass B:\n    pass\n"
	assert.deepEqual(names("f.py", base, base.replace("return 1", "return 2")), ["a"])
	assert.deepEqual(names("f.py", base, base.replace("pass", "x = 1")), ["B"])
})

test("JSON: top-level keys", () => {
	const base = '{\n  "a": 1,\n  "b": { "c": 1 }\n}\n'
	assert.deepEqual(names("f.json", base, base.replace('"c": 1', '"c": 2')), ["b"])
})

test("returns the fallback sentinel instead of guessing", () => {
	assert.equal(changedNodes("f.yaml", "a: 1\n", "a: 2\n"), null)
	assert.equal(changedNodes("f.ts", ts, "function a( {\n"), null)
	assert.equal(changedNodes("f.py", "def a():\n    pass\n", "def a(:\n"), null)
	assert.equal(changedNodes("f.json", "{}", '{"a":1,}'), null)
	assert.equal(changedNodes("f.json", "[1]", "[2]"), null)
	assert.equal(changedNodes("f.py", "def a():\n    pass\n", "def a():\n    pass\n\ndef a():\n    pass\n"), null)
})

test("merge keeps both sides, including a changed import and an added function", () => {
	const ours = ts.replace('"x"', '"y"')
	const theirs = `${ts.replace("return 1", "return 2")}\nfunction c() {}\n`
	assert.deepEqual(mergeFile("f.ts", ts, ours, theirs), {
		content: `${theirs.replace('"x"', '"y"')}`,
	})
})

test("merge handles two functions appended at the end of a Python file", () => {
	const base = "def a():\n    pass\n"
	const result = mergeFile("f.py", base, `${base}\ndef b():\n    pass\n`, `${base}\ndef c():\n    pass\n`)
	assert.ok(result && "content" in result)
	assert.deepEqual(names("f.py", base, result.content), ["b", "c"])
})

test("merge reports top-level code when both sides changed it", () => {
	assert.deepEqual(
		mergeFile("f.ts", ts, ts.replace('"x"', '"y"'), `${ts}a()\n`),
		{ conflicts: ["top-level code"] },
	)
})

test("regression: a splice never yields `function g() {}a();`", () => {
	// Refusing is the only safe answer: any content here has to keep the two apart.
	assert.deepEqual(mergeFile("f.ts", "", "a();", "function g() {}"), null)
})
