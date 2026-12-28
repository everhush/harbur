const { mergeFile } = await import("../structural-diff.ts")
// Random three-way merges: every line a side added or removed must show up in any successful result.
// Line order is not checked. The seed is fixed, so each run produces the same numbers.
let seed = 7
const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n
const pick = (list) => list[rnd(list.length)]
const langs = {
	"f.ts": {
		unit: (n, v) => `function ${n}() {\n\treturn "${v}"\n}`,
		other: (v) => pick([`import x${v} from "y"`, `run(${v})`, `// note ${v} 🚀`, `const k${v} = 1`]),
	},
	"f.py": {
		unit: (n, v) => `def ${n}():\n    return "${v}"`,
		other: (v) => pick([`import x${v}`, `run(${v})`, `# note ${v} 🚀`, `K${v} = 1`]),
	},
}
let merged = 0, conflicts = 0, refused = 0
const failures = []
for (const [path, lang] of Object.entries(langs)) {
	for (let i = 0; i < 6000; i++) {
		let tag = 0
		const make = () => (rnd(3) ? { n: pick("abcdef"), v: "u" + tag++ } : { o: lang.other("o" + tag++) })
		const unique = (items) => items.filter((it, j) => !it.n || items.findIndex((x) => x.n === it.n) === j)
		const base = unique(Array.from({ length: rnd(6) }, make))
		const edit = (side) => {
			const out = [...base]
			for (let e = 0; e <= rnd(2); e++) {
				const at = rnd(out.length + 1), kind = rnd(4)
				if (kind === 0) out.splice(at, 0, rnd(2) ? { n: pick("ghij"), v: side + e } : { o: lang.other(side + e) })
				else if (kind === 1) out.splice(at, 1)
				else if (kind === 2 && out[at]) out[at] = out[at].n ? { n: out[at].n, v: side + e } : { o: lang.other(side + e) }
				else if (out.length > 1) out.push(out.shift())
			}
			return unique(out)
		}
		const sep = pick(["\n", "\n\n"])
		const render = (items) => items.map((it) => (it.n ? lang.unit(it.n, it.v) : it.o)).join(sep) + "\n"
		const [B, A, C] = [render(base), render(edit("A")), render(edit("C"))]
		const result = mergeFile(path, B, A, C)
		if (!result) { refused++; continue }
		if (result.conflicts) { conflicts++; continue }
		merged++
		// every line either side added must survive, every line either side removed must be gone
		const count = (text) => text.split("\n").filter((l) => l.trim()).reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map())
		const [b, a, c, m] = [B, A, C, result.content].map(count)
		for (const line of new Set([...b.keys(), ...a.keys(), ...c.keys(), ...m.keys()])) {
			if (line === "}") continue // repeats once per function, so counts say nothing
			const want = (b.get(line) ?? 0) + ((a.get(line) ?? 0) - (b.get(line) ?? 0)) + ((c.get(line) ?? 0) - (b.get(line) ?? 0))
			if ((m.get(line) ?? 0) !== want) { failures.push({ path, B, A, C, M: result.content, line }); break }
		}
	}
}
console.log({ merged, conflicts, refused, failures: failures.length })
process.exitCode = failures.length ? 1 : 0
failures.sort((x, y) => x.M.length - y.M.length)
for (const f of failures.slice(0, 2)) console.log(JSON.stringify(f, null, 1))
