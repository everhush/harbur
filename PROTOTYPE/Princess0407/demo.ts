import { repositoryFileBytes } from "./diff.ts"
import { file, openPullRequest, REPO, withFiles } from "./fixtures.ts"
import { mergeLegacy } from "./legacy-merge.ts"
import { mergeScoped } from "./scoped-merge.ts"
import type { DriveState, RepositoryFile } from "./types.ts"

const math = (add: string, double: string) =>
	`export function add(a: number, b: number) {\n\treturn ${add}\n}\n\nexport function double(n: number) {\n\treturn ${double}\n}\n`

const base = withFiles(
	file("src/math.ts", math("a + b", "n * 2")),
	file("config.yaml", "retries: 1\ntimeout: 10\n"),
)

const changed = (path: string, text: string) => [
	...base.filter((entry) => entry.path !== path),
	file(path, text),
]

const scenarios: [string, RepositoryFile[], RepositoryFile[], string?][] = [
	[
		"Phase 1: different files -> merged",
		changed("src/app.ts", "export const app = 2\n"),
		changed("src/util.ts", "export const util = 2\n"),
	],
	[
		"Phase 2: same file, different functions -> merged",
		changed("src/math.ts", math("b + a", "n * 2")),
		changed("src/math.ts", math("a + b", "n + n")),
		"src/math.ts",
	],
	[
		"Same function -> rejected",
		changed("src/math.ts", math("b + a", "n * 2")),
		changed("src/math.ts", math("Number(a) + b", "n * 2")),
	],
	[
		"Both change top-level code -> rejected",
		changed("src/app.ts", "export const app = 2\n"),
		changed("src/app.ts", "export const app = 3\n"),
	],
	[
		"Unsupported file type -> rejected, as in Phase 1",
		changed("config.yaml", "retries: 2\ntimeout: 10\n"),
		changed("config.yaml", "retries: 1\ntimeout: 20\n"),
	],
]

for (const [title, filesA, filesB, show] of scenarios) {
	const start: DriveState = {
		repositoryZipFileIds: { [REPO]: "zip-base" },
		snapshots: new Map([["zip-base", base]]),
	}
	const afterA = mergeLegacy(start, REPO, openPullRequest(1, filesA), filesA).state
	console.log(`\n${title}`)
	const phase1Only: typeof mergeLegacy = (...args) => mergeScoped(...args, () => null)
	for (const [name, merge] of [
		["legacy", mergeLegacy],
		...(show ? [["phase 1 only", phase1Only] as const] : []),
		["scoped", mergeScoped],
	] as const) {
		try {
			const { state } = merge(afterA, REPO, openPullRequest(2, filesB), filesB)
			console.log(`  ${name}: merged`)
			if (show) {
				const files = state.snapshots.get(state.repositoryZipFileIds[REPO])!
				const result = files.find((entry) => entry.path === show)!
				const text = Buffer.from(repositoryFileBytes(result)).toString("utf8")
				console.log(`\n  ${show} after both PRs:\n${text.replace(/^/gm, "    ").trimEnd()}`)
			}
		} catch (error) {
			console.log(`  ${name}: rejected - ${(error as Error).message}`)
		}
	}
}
