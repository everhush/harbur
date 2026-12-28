// Shapes from Harbur's src/lib/types.ts and src/lib/pulls/index.ts, trimmed to what merging needs.
export type RepositoryFile = {
	path: string
	content: Uint8Array | string
	encoding?: "utf8" | "base64"
	size: number
	contentHash?: string
}

export type FileDiff = {
	path: string
	status: "added" | "modified" | "deleted" | "unchanged"
	beforeHash?: string
	afterHash?: string
}

export type PullRequestRecord = {
	id: string
	number: number
	state: "open" | "closed" | "merged"
	baseRepositoryZipFileId?: string
	proposalZipSha256?: string
}

// Stands in for Drive: each ZIP file ID maps to the files inside that ZIP.
export type DriveState = {
	repositoryZipFileIds: Record<string, string>
	snapshots: Map<string, RepositoryFile[]>
}
