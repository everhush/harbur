// Splits a file into its top-level declarations (or JSON keys) and everything else,
// so two sets of edits can be combined when they touch different declarations.
import { createRequire } from "node:module"
import { extname } from "node:path"
import { Language, type Node, Parser } from "web-tree-sitter"

// Upstream typing gap: web-tree-sitter 0.27.3 uses this name but lists @types/emscripten only as a
// dev dependency. No tracking link cited.
declare global {
	interface EmscriptenModule {}
}

const TOP_LEVEL = "top-level code"
const DECLARATIONS = new Set([
	"function_declaration",
	"generator_function_declaration",
	"class_declaration",
	"abstract_class_declaration",
	"function_definition",
	"class_definition",
])

const require = createRequire(import.meta.url)
await Parser.init()
const load = async (wasm: string) => {
	const parser = new Parser()
	parser.setLanguage(await Language.load(require.resolve(wasm)))
	return parser
}
const typescript = await load("tree-sitter-typescript/tree-sitter-typescript.wasm")
const tsx = await load("tree-sitter-typescript/tree-sitter-tsx.wasm")
const python = await load("tree-sitter-python/tree-sitter-python.wasm")
const json = await load("tree-sitter-json/tree-sitter-json.wasm")

const PARSERS: Record<string, Parser> = {
	".ts": typescript,
	".js": tsx,
	".jsx": tsx,
	".tsx": tsx,
	".py": python,
	".json": json,
}

type Chunk = { name: string | null; text: string }
type Parsed = { head: string; chunks: Chunk[]; separator: string; tail: string }

function declarationName(node: Node) {
	const declaration =
		node.childForFieldName("declaration") ?? node.childForFieldName("definition") ?? node
	if (!DECLARATIONS.has(declaration.type)) return null
	return declaration.childForFieldName("name")?.text ?? null
}

function codeChunks(source: string, root: Node): Parsed {
	const chunks: Chunk[] = []
	let end = 0
	let comments: Node[] = []
	const push = (name: string | null, to: number) => {
		chunks.push({ name, text: source.slice(end, to) })
		end = to
	}
	for (const node of root.children) {
		if (node.type === "comment") {
			comments.push(node)
			continue
		}
		const name = declarationName(node)
		// A comment directly above a declaration belongs to it; after a blank line it does not.
		let attached = comments.length
		let start = node.startIndex
		while (name && attached > 0) {
			const comment = comments[attached - 1]
			if (/\n\s*\n/.test(source.slice(comment.endIndex, start))) break
			start = comment.startIndex
			attached -= 1
		}
		for (const comment of comments.slice(0, attached)) push(null, comment.endIndex)
		comments = []
		push(name, node.endIndex)
	}
	for (const comment of comments) push(null, comment.endIndex)
	return { head: "", chunks, separator: "", tail: source.slice(end) }
}

function jsonChunks(source: string, root: Node): Parsed | null {
	const object = root.namedChildren[0]
	if (object?.type !== "object" || object.namedChildren.some((node) => node.type !== "pair")) {
		return null
	}
	try {
		JSON.parse(source)
	} catch {
		return null
	}
	let end = object.startIndex + 1
	const head = source.slice(0, end)
	const chunks = object.namedChildren.map((pair) => {
		const chunk = {
			name: JSON.parse(pair.childForFieldName("key")!.text) as string,
			text: source.slice(end, pair.endIndex),
		}
		end = pair.endIndex + 1
		return chunk
	})
	return { head, chunks, separator: ",", tail: source.slice(chunks.length ? end - 1 : end) }
}

function parse(path: string, source: string): Parsed | null {
	const parser = PARSERS[extname(path).toLowerCase()]
	if (!parser) return null
	let tree: ReturnType<Parser["parse"]> = null
	try {
		tree = parser.parse(source)
		// tree-sitter recovers from syntax errors instead of throwing, so check the tree.
		if (!tree || tree.rootNode.hasError) return null
		const parsed =
			parser === json ? jsonChunks(source, tree.rootNode) : codeChunks(source, tree.rootNode)
		const names = parsed?.chunks.flatMap((chunk) => chunk.name ?? [])
		// Redefinitions and overloads make a name ambiguous.
		return names && new Set(names).size === names.length ? parsed : null
	} catch {
		return null
	} finally {
		tree?.delete()
	}
}

const render = ({ head, chunks, separator, tail }: Parsed) =>
	head + chunks.map((chunk) => chunk.text).join(separator) + tail

const textOf = (parsed: Parsed, name: string) =>
	parsed.chunks.find((chunk) => chunk.name === name)?.text

const sameChunk = (a: Chunk, b: Chunk) =>
	a.name === b.name && (a.name !== null || a.text === b.text)

function apply(target: Parsed, source: Parsed, names: Set<string>): Parsed {
	const chunks = target.chunks.filter(
		(chunk) => !chunk.name || !names.has(chunk.name) || textOf(source, chunk.name) !== undefined,
	)
	source.chunks.forEach((chunk, index) => {
		if (!chunk.name || !names.has(chunk.name)) return
		const existing = chunks.findIndex((other) => other.name === chunk.name)
		if (existing >= 0) {
			chunks[existing] = chunk
			return
		}
		for (let previous = index - 1; previous >= 0; previous -= 1) {
			const anchor = chunks.findIndex((other) => sameChunk(other, source.chunks[previous]))
			if (anchor >= 0) {
				chunks.splice(anchor + 1, 0, chunk)
				return
			}
		}
		chunks.unshift(chunk)
	})
	return { ...target, chunks }
}

function changes(base: Parsed, version: Parsed) {
	const all = [...base.chunks, ...version.chunks].flatMap((chunk) => chunk.name ?? [])
	const names = new Set(all.filter((name) => textOf(base, name) !== textOf(version, name)))
	// Anything the named changes cannot reproduce (imports, statements, order) is top-level.
	const outside = render(apply(base, version, names)) !== render(version)
	return { names, outside }
}

// null means "cannot analyse this file": the caller keeps the file-level decision.
export function changedNodes(path: string, base: string, version: string) {
	const before = parse(path, base)
	const after = parse(path, version)
	if (!before || !after) return null
	const { names, outside } = changes(before, after)
	return outside ? new Set([...names, TOP_LEVEL]) : names
}

export function mergeFile(
	path: string,
	baseSource: string,
	currentSource: string,
	proposedSource: string,
): { content: string } | { conflicts: string[] } | null {
	const base = parse(path, baseSource)
	const current = parse(path, currentSource)
	const proposed = parse(path, proposedSource)
	if (!base || !current || !proposed) return null

	const ours = changes(base, current)
	const theirs = changes(base, proposed)
	const conflicts = [...theirs.names].filter((name) => ours.names.has(name))
	if (ours.outside && theirs.outside) conflicts.push(TOP_LEVEL)
	if (conflicts.length > 0) return { conflicts }

	const spliced = theirs.outside
		? apply(proposed, current, ours.names)
		: apply(current, proposed, theirs.names)
	const content = render(spliced)

	// Splicing text can break a file or run two lines together, so check the result.
	const merged = parse(path, content)
	const firsts = [current.chunks[0], proposed.chunks[0]]
	const joined = spliced.chunks.some(
		(chunk, index) =>
			index > 0 && !spliced.separator && firsts.includes(chunk) && !/^\s*\n/.test(chunk.text),
	)
	const texts = (file: Parsed) => JSON.stringify(file.chunks.map((chunk) => chunk.text))
	if (!merged || joined || texts(merged) !== texts(spliced)) return null
	const all = [base, current, proposed, merged].flatMap((file) =>
		file.chunks.flatMap((chunk) => chunk.name ?? []),
	)
	const faithful = all.every((name) => {
		const source = theirs.names.has(name) ? proposed : ours.names.has(name) ? current : base
		return textOf(merged, name) === textOf(source, name)
	})
	return faithful ? { content } : null
}
