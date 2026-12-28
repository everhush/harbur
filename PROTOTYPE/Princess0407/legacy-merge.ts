// Today's behaviour: the gates of mergePullRequestInDriveState (src/lib/drive-state.ts:4239),
// same order, same messages. Its re-check at :4160 has no counterpart because nothing
// can change the state in the middle of this synchronous function.
import { createHash, randomUUID } from "node:crypto"
import { normalizeRepositoryPath, repositoryFileBytes } from "./diff.ts"
import type { DriveState, PullRequestRecord, RepositoryFile } from "./types.ts"

// Stands in for Drive's sha256Checksum of the proposal ZIP.
export function proposalSha256(files: RepositoryFile[]) {
	const entries = files
		.map((file) => [
			normalizeRepositoryPath(file.path),
			Buffer.from(repositoryFileBytes(file)).toString("base64"),
		])
		.sort(([a], [b]) => (a < b ? -1 : 1))
	return createHash("sha256").update(JSON.stringify(entries)).digest("hex")
}

export function assertOpen(pullRequest: PullRequestRecord) {
	if (pullRequest.state !== "open") {
		throw new Error("Only open pull requests can be merged.")
	}
	if (!pullRequest.baseRepositoryZipFileId) {
		throw new Error("Legacy pull requests must be recreated before merge.")
	}
}

export function assertProposalUnchanged(
	pullRequest: PullRequestRecord,
	proposalFiles: RepositoryFile[],
) {
	if (
		!pullRequest.proposalZipSha256 ||
		proposalSha256(proposalFiles) !== pullRequest.proposalZipSha256
	) {
		throw new Error("Pull request proposal ZIP changed after creation.")
	}
}

export function commitSnapshot(
	state: DriveState,
	repositoryId: string,
	pullRequest: PullRequestRecord,
	files: RepositoryFile[],
) {
	const zipFileId = randomUUID()
	return {
		state: {
			repositoryZipFileIds: { ...state.repositoryZipFileIds, [repositoryId]: zipFileId },
			snapshots: new Map(state.snapshots).set(zipFileId, files),
		},
		pullRequest: { ...pullRequest, state: "merged" as const },
	}
}

export const STALE_MESSAGE =
	"Repository changed after this pull request was created. Recreate the pull request from the current repository."

export function mergeLegacy(
	state: DriveState,
	repositoryId: string,
	pullRequest: PullRequestRecord,
	proposalFiles: RepositoryFile[],
) {
	assertOpen(pullRequest)
	if (state.repositoryZipFileIds[repositoryId] !== pullRequest.baseRepositoryZipFileId) {
		throw new Error(STALE_MESSAGE)
	}
	assertProposalUnchanged(pullRequest, proposalFiles)
	const copiedFiles = structuredClone(proposalFiles)
	if (proposalSha256(copiedFiles) !== pullRequest.proposalZipSha256) {
		throw new Error("Drive did not copy the proposal ZIP exactly.")
	}
	return commitSnapshot(state, repositoryId, pullRequest, copiedFiles)
}
