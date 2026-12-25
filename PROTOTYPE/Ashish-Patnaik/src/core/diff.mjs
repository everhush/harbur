import { LIMITS } from "./config.mjs"
import { isUtf8Text } from "./paths.mjs"

/**
 * Compute byte-exact file diff summary between base and proposal file trees.
 * Returns only changed files (matching Harbur's rule of never retaining unchanged trees).
 */
export function diffFileTrees(baseFiles, proposalFiles) {
	const baseMap = new Map(baseFiles.map((f) => [f.path, f]))
	const propMap = new Map(proposalFiles.map((f) => [f.path, f]))
	const allPaths = Array.from(new Set([...baseMap.keys(), ...propMap.keys()])).sort()

	const changes = []
	for (const filePath of allPaths) {
		const before = baseMap.get(filePath)
		const after = propMap.get(filePath)

		if (before && after && before.sha256 === after.sha256) continue

		const status = !before ? "added" : !after ? "deleted" : "modified"
		const binary =
			(before && !isUtf8Text(before.data)) || (after && !isUtf8Text(after.data))

		if (binary) {
			changes.push({
				path: filePath,
				status,
				binary: true,
				oldSize: before?.size ?? 0,
				newSize: after?.size ?? 0,
				additions: 0,
				deletions: 0,
				hunks: [],
			})
			continue
		}

		const oldText = before ? before.data.toString("utf8") : ""
		const newText = after ? after.data.toString("utf8") : ""
		const patch = buildUnifiedHunks(oldText, newText, 3)

		changes.push({
			path: filePath,
			status,
			binary: false,
			oldSize: before?.size ?? 0,
			newSize: after?.size ?? 0,
			additions: patch.additions,
			deletions: patch.deletions,
			truncated: patch.truncated,
			hunks: patch.hunks,
		})
	}

	const stats = {
		filesChanged: changes.length,
		additions: changes.reduce((sum, c) => sum + c.additions, 0),
		deletions: changes.reduce((sum, c) => sum + c.deletions, 0),
	}

	return { stats, changes }
}

function splitLines(text) {
	if (!text) return []
	const lines = text.replace(/\r\n/g, "\n").split("\n")
	if (lines.length && lines[lines.length - 1] === "") lines.pop()
	return lines
}

/**
 * Produce unified diff hunks with old/new line numbers and N lines of context.
 * Uses bounded LCS so large files never stall the event loop.
 */
export function buildUnifiedHunks(oldText, newText, context = 3) {
	const a = splitLines(oldText)
	const b = splitLines(newText)

	if (a.length > LIMITS.maxDiffLinesPerFile || b.length > LIMITS.maxDiffLinesPerFile) {
		return {
			additions: Math.max(0, b.length - a.length),
			deletions: Math.max(0, a.length - b.length),
			truncated: true,
			hunks: [],
		}
	}

	// Trim common prefix and suffix for O(changed^2) performance
	let prefix = 0
	while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
		prefix++
	}
	let suffix = 0
	while (
		suffix < a.length - prefix &&
		suffix < b.length - prefix &&
		a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
	) {
		suffix++
	}

	const midA = a.slice(prefix, a.length - suffix)
	const midB = b.slice(prefix, b.length - suffix)
	const ops = []

	for (let i = 0; i < prefix; i++) {
		ops.push({ type: "context", text: a[i], oldLine: i + 1, newLine: i + 1 })
	}

	// Standard DP LCS on trimmed middle slice
	const m = midA.length
	const n = midB.length
	if (m * n > 250_000) {
		// Fallback for huge middle changes: show removal then addition
		for (let i = 0; i < m; i++) {
			ops.push({ type: "del", text: midA[i], oldLine: prefix + i + 1, newLine: null })
		}
		for (let j = 0; j < n; j++) {
			ops.push({ type: "add", text: midB[j], oldLine: null, newLine: prefix + j + 1 })
		}
	} else {
		const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1))
		for (let i = m - 1; i >= 0; i--) {
			for (let j = n - 1; j >= 0; j--) {
				dp[i][j] =
					midA[i] === midB[j]
						? dp[i + 1][j + 1] + 1
						: Math.max(dp[i + 1][j], dp[i][j + 1])
			}
		}
		let i = 0
		let j = 0
		while (i < m && j < n) {
			if (midA[i] === midB[j]) {
				ops.push({
					type: "context",
					text: midA[i],
					oldLine: prefix + i + 1,
					newLine: prefix + j + 1,
				})
				i++
				j++
			} else if (dp[i + 1][j] >= dp[i][j + 1]) {
				ops.push({ type: "del", text: midA[i], oldLine: prefix + i + 1, newLine: null })
				i++
			} else {
				ops.push({ type: "add", text: midB[j], oldLine: null, newLine: prefix + j + 1 })
				j++
			}
		}
		while (i < m) {
			ops.push({ type: "del", text: midA[i], oldLine: prefix + i + 1, newLine: null })
			i++
		}
		while (j < n) {
			ops.push({ type: "add", text: midB[j], oldLine: null, newLine: prefix + j + 1 })
			j++
		}
	}

	const tailOldStart = a.length - suffix
	const tailNewStart = b.length - suffix
	for (let k = 0; k < suffix; k++) {
		ops.push({
			type: "context",
			text: a[tailOldStart + k],
			oldLine: tailOldStart + k + 1,
			newLine: tailNewStart + k + 1,
		})
	}

	let additions = 0
	let deletions = 0
	const changeIdx = []
	ops.forEach((op, idx) => {
		if (op.type === "add") {
			additions++
			changeIdx.push(idx)
		} else if (op.type === "del") {
			deletions++
			changeIdx.push(idx)
		}
	})

	if (changeIdx.length === 0) {
		return { additions: 0, deletions: 0, truncated: false, hunks: [] }
	}

	// Group changed indices into hunks with context windows
	const ranges = []
	for (const idx of changeIdx) {
		const start = Math.max(0, idx - context)
		const end = Math.min(ops.length - 1, idx + context)
		if (ranges.length && start <= ranges[ranges.length - 1][1] + 1) {
			ranges[ranges.length - 1][1] = end
		} else {
			ranges.push([start, end])
		}
	}

	const hunks = ranges.map(([start, end]) => {
		const lines = ops.slice(start, end + 1)
		const oldLines = lines.filter((l) => l.oldLine !== null)
		const newLines = lines.filter((l) => l.newLine !== null)
		const oldStart = oldLines.length ? oldLines[0].oldLine : 0
		const newStart = newLines.length ? newLines[0].newLine : 0
		return {
			header: `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`,
			oldStart,
			oldLines: oldLines.length,
			newStart,
			newLines: newLines.length,
			lines,
		}
	})

	return { additions, deletions, truncated: false, hunks }
}
