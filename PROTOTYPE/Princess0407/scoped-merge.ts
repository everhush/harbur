// A moved base only blocks a merge when both sides changed the same code.
import { diffRepositoryFiles, normalizeRepositoryPath, repositoryFileBytes } from "./diff.ts"
import {
	assertOpen,
	assertProposalUnchanged,
	commitSnapshot,
	STALE_MESSAGE,
} from "./legacy-merge.ts"
import { mergeFile } from "./structural-diff.ts"
import type { DriveState, PullRequestRecord, RepositoryFile } from "./types.ts"

function changedPaths(before: RepositoryFile[], after: RepositoryFile[]) {
	return diffRepositoryFiles(before, after)
		.filter((diff) => diff.status !== "unchanged")
		.map((diff) => diff.path)
}

const byPath = (files: RepositoryFile[]) =>
	new Map(files.map((file) => [normalizeRepositoryPath(file.path), file]))

// Non-UTF-8 bytes would be corrupted by a round trip through a string, so they are not merged.
function decode(file: RepositoryFile | undefined) {
	if (!file) return null
	try {
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
			repositoryFileBytes(file),
		)
	} catch {
		return null
	}
}

export function mergeScoped(
	state: DriveState,
	repositoryId: string,
	pullRequest: PullRequestRecord,
	proposalFiles: RepositoryFile[],
	// The demo passes () => null to show the file-level (Phase 1) decision.
	mergeSameFile: typeof mergeFile = mergeFile,
) {
	assertOpen(pullRequest)
	assertProposalUnchanged(pullRequest, proposalFiles)
	const currentZipFileId = state.repositoryZipFileIds[repositoryId]
	const baseFiles = state.snapshots.get(pullRequest.baseRepositoryZipFileId!)
	const currentFiles = state.snapshots.get(currentZipFileId)
	// Harbur deletes a replaced ZIP that no snapshot references, so the base can be gone.
	if (!baseFiles || !currentFiles) throw new Error(STALE_MESSAGE)

	const baseChanged = new Set(changedPaths(baseFiles, currentFiles))
	const prChanged = changedPaths(baseFiles, proposalFiles)
	const base = byPath(baseFiles)
	const rebased = byPath(currentFiles)
	const proposed = byPath(proposalFiles)
	const merged = new Map<string, RepositoryFile>()
	const conflicts: string[] = []
	for (const path of prChanged.filter((changed) => baseChanged.has(changed))) {
		const before = decode(base.get(path))
		const ours = decode(rebased.get(path))
		const theirs = decode(proposed.get(path))
		const result =
			before === null || ours === null || theirs === null
				? null
				: mergeSameFile(path, before, ours, theirs)
		if (result && "content" in result) {
			merged.set(path, { path, content: result.content, size: Buffer.byteLength(result.content) })
		} else {
			conflicts.push(result ? `${path} (${result.conflicts.join(", ")})` : path)
		}
	}
	if (conflicts.length > 0) {
		throw new Error(
			`Conflicting changes to: ${conflicts.join(", ")}. ${prChanged.length - conflicts.length} other file(s) in this PR are unaffected and would merge cleanly.`,
		)
	}

	for (const path of prChanged) {
		const file = merged.get(path) ?? proposed.get(path)
		if (file) rebased.set(path, file)
		else rebased.delete(path)
	}
	for (const path of rebased.keys()) {
		const segments = path.split("/")
		for (let depth = 1; depth < segments.length; depth += 1) {
			const folder = segments.slice(0, depth).join("/")
			if (rebased.has(folder)) {
				throw new Error(`Conflicting changes: ${folder} would be both a file and a folder.`)
			}
		}
	}

	return commitSnapshot(
		state,
		repositoryId,
		{ ...pullRequest, baseRepositoryZipFileId: currentZipFileId },
		[...rebased.values()],
	)
}
