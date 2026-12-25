import { VCS_SEGMENTS, OWNER_NAME_REGEX, REPO_NAME_REGEX } from "./config.mjs"

export function normalizeRepoPath(rawPath) {
	if (typeof rawPath !== "string" || rawPath.includes("\0")) {
		throw new Error("Invalid path: must be a string without NUL bytes.")
	}
	const normalized = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").replace(/\/$/, "")
	if (!normalized) {
		throw new Error("Invalid path: cannot be empty.")
	}
	const segments = normalized.split("/")
	for (const seg of segments) {
		if (seg === ".." || seg === "." || seg.length === 0) {
			throw new Error(`Unsafe path segment detected in "${rawPath}".`)
		}
	}
	return normalized
}

export function isVcsPath(normalizedPath) {
	return normalizedPath.split("/").some((seg) => VCS_SEGMENTS.has(seg))
}

export function assertValidRepoName(name) {
	if (typeof name !== "string" || !REPO_NAME_REGEX.test(name)) {
		throw new Error("Repository name must start with alphanumeric and contain only letters, digits, '.', '_', or '-' (max 100).")
	}
	return name
}

export function assertValidOwnerName(owner) {
	if (typeof owner !== "string" || !OWNER_NAME_REGEX.test(owner.trim())) {
		throw new Error("Owner name must be 1–64 chars starting with alphanumeric.")
	}
	return owner.trim()
}

export function isSafeImageExt(path) {
	return /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(path)
}

export function isUtf8Text(bytes) {
	if (bytes.includes(0)) return false
	try {
		new TextDecoder("utf-8", { fatal: true }).decode(bytes)
		return true
	} catch {
		return false
	}
}
