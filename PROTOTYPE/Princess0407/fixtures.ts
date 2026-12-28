import { proposalSha256 } from "./legacy-merge.ts"
import type { DriveState, PullRequestRecord, RepositoryFile } from "./types.ts"

export const REPO = "demo-repo"

export function file(path: string, text: string): RepositoryFile {
	return { path, content: text, size: Buffer.byteLength(text) }
}

export const baseFiles = [
	file("README.md", "# Demo\n"),
	file("src/app.ts", "export const app = 1\n"),
	file("src/util.ts", "export const util = 1\n"),
]

export function initialState(): DriveState {
	return {
		repositoryZipFileIds: { [REPO]: "zip-base" },
		snapshots: new Map([["zip-base", baseFiles]]),
	}
}

export function withFiles(...changed: RepositoryFile[]) {
	const paths = new Set(changed.map((entry) => entry.path))
	return [...baseFiles.filter((entry) => !paths.has(entry.path)), ...changed]
}

export function openPullRequest(
	number: number,
	proposalFiles: RepositoryFile[],
): PullRequestRecord {
	return {
		id: `pr-${number}`,
		number,
		state: "open",
		baseRepositoryZipFileId: "zip-base",
		proposalZipSha256: proposalSha256(proposalFiles),
	}
}
