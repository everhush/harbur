import fs from "node:fs/promises"
import path from "node:path"
import { sha256Hex } from "../core/crypto.mjs"
import { normalizeRepoPath } from "../core/paths.mjs"

/**
 * Stateless StorageAdapter contract.
 * Keeps Harbur database-free while allowing Google Drive (default),
 * S3-compatible stores (Cloudflare R2 / MinIO / AWS S3), or local disk for tests/demos.
 */
export function assertStorageAdapter(adapter) {
	const required = ["name", "readBytes", "writeBytes", "deleteKey", "copyKey", "listKeys", "stat", "getQuota"]
	for (const method of required) {
		if (!(method in adapter)) {
			throw new Error(`Storage adapter missing required member: ${method}`)
		}
	}
	return adapter
}

/**
 * Local directory adapter used for zero-credential tests, benchmarks, and reproducible demos.
 * Mirrors Harbur's Google Drive object layout: manifests, append records, snapshots, artifacts.
 */
export class LocalSnapshotAdapter {
	constructor(rootDir) {
		this.name = "local"
		this.rootDir = path.resolve(rootDir)
	}

	resolveKey(key) {
		const normalized = normalizeRepoPath(key)
		const full = path.resolve(this.rootDir, normalized)
		const relative = path.relative(this.rootDir, full)
		if (relative.startsWith("..") || path.isAbsolute(relative)) {
			throw new Error(`Storage key escapes root directory: ${key}`)
		}
		return full
	}

	async ensureRoot() {
		await fs.mkdir(this.rootDir, { recursive: true })
	}

	async readBytes(key) {
		try {
			return await fs.readFile(this.resolveKey(key))
		} catch (err) {
			if (err && err.code === "ENOENT") return null
			throw err
		}
	}

	async readJson(key) {
		const bytes = await this.readBytes(key)
		if (!bytes) return null
		return JSON.parse(bytes.toString("utf8"))
	}

	async writeBytes(key, bytes) {
		const target = this.resolveKey(key)
		await fs.mkdir(path.dirname(target), { recursive: true })
		const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
		// Atomic-style write via temp file + rename
		const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
		await fs.writeFile(tmp, data)
		await fs.rename(tmp, target)
		return {
			key: normalizeRepoPath(key),
			size: data.length,
			sha256: sha256Hex(data),
		}
	}

	async writeJson(key, value) {
		return this.writeBytes(key, Buffer.from(JSON.stringify(value, null, 2), "utf8"))
	}

	async deleteKey(key) {
		try {
			await fs.unlink(this.resolveKey(key))
			return true
		} catch (err) {
			if (err && err.code === "ENOENT") return false
			throw err
		}
	}

	async copyKey(sourceKey, destKey) {
		const src = this.resolveKey(sourceKey)
		const dst = this.resolveKey(destKey)
		await fs.mkdir(path.dirname(dst), { recursive: true })
		await fs.copyFile(src, dst)
		const data = await fs.readFile(dst)
		return {
			key: normalizeRepoPath(destKey),
			size: data.length,
			sha256: sha256Hex(data),
		}
	}

	async listKeys(prefix = "") {
		await this.ensureRoot()
		const normalizedPrefix = prefix ? normalizeRepoPath(prefix) : ""
		const results = []
		const walk = async (dir) => {
			let entries
			try {
				entries = await fs.readdir(dir, { withFileTypes: true })
			} catch (err) {
				if (err && err.code === "ENOENT") return
				throw err
			}
			for (const entry of entries) {
				const full = path.join(dir, entry.name)
				if (entry.isDirectory()) {
					await walk(full)
				} else if (entry.isFile() && !entry.name.endsWith(".tmp")) {
					const rel = path.relative(this.rootDir, full).replace(/\\/g, "/")
					if (!normalizedPrefix || rel.startsWith(normalizedPrefix)) {
						results.push(rel)
					}
				}
			}
		}
		await walk(this.rootDir)
		return results.sort()
	}

	async stat(key) {
		try {
			const s = await fs.stat(this.resolveKey(key))
			return { key: normalizeRepoPath(key), size: s.size, modifiedAt: s.mtime.toISOString() }
		} catch (err) {
			if (err && err.code === "ENOENT") return null
			throw err
		}
	}

	async getQuota() {
		const keys = await this.listKeys()
		let used = 0
		for (const key of keys) {
			const info = await this.stat(key)
			if (info) used += info.size
		}
		// Default 15 GiB quota mirror for realistic Google Drive free-tier parity
		return {
			adapter: this.name,
			usedBytes: used,
			limitBytes: 15 * 1024 * 1024 * 1024,
			objectCount: keys.length,
		}
	}
}

/**
 * Google Drive v3 adapter configuration descriptor (default production adapter).
 * Preserves upstream Harbur's `appDataFolder` + `My Drive/Harbur` layout and Drive-side copy promotion.
 * Fixes upstream folder-lookup ambiguity (PR #59) by scoping root lookup with `'root' in parents`.
 */
export function describeGoogleDriveAdapter(env = process.env) {
	const configured = Boolean(
		env.GOOGLE_DRIVE_CLIENT_ID &&
			env.GOOGLE_DRIVE_CLIENT_SECRET &&
			env.GOOGLE_DRIVE_REFRESH_TOKEN,
	)
	return {
		name: "google-drive",
		default: true,
		configured,
		rootQueryFix: "mimeType = 'application/vnd.google-apps.folder' and name = 'Harbur' and 'root' in parents and trashed = false",
		features: {
			zeroBackendBytes: true,
			appDataConfig: true,
			driveSideCopyMerge: true,
			sha256ChecksumMetadata: true,
			backupMirroring: true,
		},
		limits: {
			freeTierBytes: 15 * 1024 * 1024 * 1024,
			consistency: "eventual (optimistic version field)",
			note: "Requires Google Cloud OAuth consent; best default for personal/team ownership.",
		},
	}
}

/**
 * S3-compatible adapter configuration descriptor (Cloudflare R2, MinIO, AWS S3, Backblaze B2).
 * Stateless, owner-controlled bucket using presigned PUT/GET URLs so archive bytes still bypass the app server.
 */
export function describeS3Adapter(env = process.env) {
	const configured = Boolean(
		env.HARBUR_S3_ENDPOINT &&
			env.HARBUR_S3_BUCKET &&
			env.HARBUR_S3_ACCESS_KEY_ID &&
			env.HARBUR_S3_SECRET_ACCESS_KEY,
	)
	return {
		name: "s3",
		default: false,
		configured,
		features: {
			zeroBackendBytes: true,
			presignedUploads: true,
			presignedDownloads: true,
			serverSideCopyMerge: true,
			sha256ObjectChecksum: true,
			conditionalPutIfMatch: true,
		},
		limits: {
			providers: ["Cloudflare R2 (10 GB free, $0 egress)", "MinIO (self-hosted)", "Backblaze B2 (10 GB free)", "AWS S3"],
			consistency: "strong read-after-write",
			note: "Recommended optional upgrade for teams hitting Google Drive API rate limits.",
		},
	}
}

export function createStorageAdapter(env = process.env) {
	const mode = (env.HARBUR_STORAGE_ADAPTER || "local").toLowerCase()
	if (mode === "local") {
		return assertStorageAdapter(new LocalSnapshotAdapter(env.HARBUR_DATA_DIR || ".data/harbur-store"))
	}
	// Production adapters fail clearly when credentials are absent instead of silently falling back
	if (mode === "google-drive") {
		const info = describeGoogleDriveAdapter(env)
		if (!info.configured) {
			throw new Error("Google Drive adapter selected, but GOOGLE_DRIVE_CLIENT_ID/SECRET/REFRESH_TOKEN are not set.")
		}
		throw new Error("Live Google Drive network adapter requires upstream OAuth runtime; use HARBUR_STORAGE_ADAPTER=local for offline verification.")
	}
	if (mode === "s3") {
		const info = describeS3Adapter(env)
		if (!info.configured) {
			throw new Error("S3 adapter selected, but HARBUR_S3_* credentials are not set.")
		}
		throw new Error("Live S3 network adapter is documented as an interface contract; use HARBUR_STORAGE_ADAPTER=local for offline verification.")
	}
	throw new Error(`Unknown HARBUR_STORAGE_ADAPTER value: "${mode}".`)
}
