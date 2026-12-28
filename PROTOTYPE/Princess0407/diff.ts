// Direct port of Harbur's diffRepositoryFiles/repositoryFilesEqual (src/lib/pulls/index.ts:47-91),
// with the helpers they call from security/paths.ts and repositories/index.ts.
import type { FileDiff, RepositoryFile } from "./types.ts"

const BLOCKED_SEGMENTS = [".git", ".hg", ".svn", "_FOSSIL_", ".fslckout", ".fossil-settings", "CVS"]

export function normalizeRepositoryPath(path: string) {
	return path
		.normalize("NFC")
		.replaceAll("\\", "/")
		.replace(/^\/+/, "")
		.replace(/\/+/g, "/")
}

function isUnsafePath(path: string) {
	const normalized = normalizeRepositoryPath(path)
	const segments = normalized.split("/")
	return (
		path !== path.normalize("NFC") ||
		path.startsWith("/") ||
		path.startsWith("\\") ||
		/^[A-Za-z]:[\\/]/.test(path) ||
		normalized === "" ||
		normalized.length > 4096 ||
		segments.length > 256 ||
		segments.some(
			(segment) =>
				segment === "." ||
				segment === ".." ||
				segment.length > 255 ||
				[...segment].some((c) => c.charCodeAt(0) <= 0x1f || c.charCodeAt(0) === 0x7f) ||
				/[:*?"<>|]/.test(segment) ||
				/[ .]$/.test(segment) ||
				/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(segment.split(".")[0] ?? ""),
		)
	)
}

function assertRepositoryContentPath(path: string) {
	if (isUnsafePath(path)) throw new Error(`Unsafe repository path: ${path}`)
	const blocked = normalizeRepositoryPath(path)
		.split("/")
		.some((segment) =>
			BLOCKED_SEGMENTS.some((name) => name.toLowerCase() === segment.toLowerCase()),
		)
	if (blocked) throw new Error(`Blocked VCS path: ${path}`)
}

export function repositoryFileBytes(file: RepositoryFile): Uint8Array {
	if (typeof file.content !== "string") return file.content
	if (file.encoding === "base64") return Buffer.from(file.content, "base64")
	return new TextEncoder().encode(file.content)
}

function contentHashForBytes(bytes: Uint8Array) {
	let hash = 0x811c9dc5
	for (const byte of bytes) {
		hash ^= byte
		hash = Math.imul(hash, 0x01000193)
	}
	return (hash >>> 0).toString(16).padStart(8, "0")
}

function indexFiles(files: RepositoryFile[]) {
	return new Map(
		files.map((file) => [
			normalizeRepositoryPath(file.path),
			{
				...file,
				contentHash: file.contentHash ?? contentHashForBytes(repositoryFileBytes(file)),
			},
		]),
	)
}

export function diffRepositoryFiles(
	baseFiles: RepositoryFile[],
	uploadedFiles: RepositoryFile[],
): FileDiff[] {
	for (const file of uploadedFiles) assertRepositoryContentPath(file.path)
	const base = indexFiles(baseFiles)
	const incoming = indexFiles(uploadedFiles)
	const paths = [...new Set([...base.keys(), ...incoming.keys()])].sort()

	return paths.map((path) => {
		const before = base.get(path)
		const after = incoming.get(path)
		if (!before && after) {
			return { path, status: "added", afterHash: after.contentHash }
		}
		if (before && !after) {
			return { path, status: "deleted", beforeHash: before.contentHash }
		}
		if (before && after && !repositoryFilesEqual(before, after)) {
			return {
				path,
				status: "modified",
				beforeHash: before?.contentHash,
				afterHash: after?.contentHash,
			}
		}
		return {
			path,
			status: "unchanged",
			beforeHash: before?.contentHash,
			afterHash: after?.contentHash,
		}
	})
}

function repositoryFilesEqual(left: RepositoryFile, right: RepositoryFile) {
	if (left.size !== right.size) return false
	const leftBytes = repositoryFileBytes(left)
	const rightBytes = repositoryFileBytes(right)
	if (leftBytes.byteLength !== rightBytes.byteLength) return false
	for (let index = 0; index < leftBytes.byteLength; index += 1) {
		if (leftBytes[index] !== rightBytes[index]) return false
	}
	return true
}
