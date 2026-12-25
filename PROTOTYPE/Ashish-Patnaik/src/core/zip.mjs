import { deflateRawSync, inflateRawSync } from "node:zlib"
import { LIMITS } from "./config.mjs"
import { fnv1aHex, sha256Hex } from "./crypto.mjs"
import { isVcsPath, normalizeRepoPath } from "./paths.mjs"

// Standard CRC-32 lookup table
const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
	let c = i
	for (let j = 0; j < 8; j++) {
		c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
	}
	CRC_TABLE[i] = c >>> 0
}

export function crc32(buf) {
	let crc = 0xffffffff
	for (let i = 0; i < buf.length; i++) {
		crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
	}
	return (crc ^ 0xffffffff) >>> 0
}

/**
 * Create a deterministic, portable ZIP buffer from a map/array of files.
 * Entries are sorted alphabetically so identical trees produce identical SHA-256 revisions.
 *
 * @param {Array<{ path: string, content: string | Buffer | Uint8Array }>} files
 * @returns {{ buffer: Buffer, sha256: string, fileCount: number, totalBytes: number }}
 */
export function createZipBuffer(files) {
	const entries = []
	const seen = new Set()

	for (const file of files) {
		const normalized = normalizeRepoPath(file.path)
		if (isVcsPath(normalized)) continue
		const lower = normalized.toLowerCase()
		if (seen.has(lower)) {
			throw new Error(`Duplicate file path collision in ZIP: ${normalized}`)
		}
		seen.add(lower)
		const data =
			typeof file.content === "string"
				? Buffer.from(file.content, "utf8")
				: Buffer.from(file.content)
		if (data.length > LIMITS.maxSingleFileBytes) {
			throw new Error(`File exceeds max single file size (${LIMITS.maxSingleFileBytes} bytes): ${normalized}`)
		}
		entries.push({ path: normalized, data })
	}

	if (entries.length > LIMITS.maxFilesPerZip) {
		throw new Error(`Too many files in ZIP (${entries.length} > ${LIMITS.maxFilesPerZip}).`)
	}

	entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

	const localParts = []
	const centralParts = []
	let offset = 0
	let totalBytes = 0

	// Fixed DOS timestamp (2026-01-01 00:00:00) for reproducible SHA-256 ZIPs
	const dosTime = 0x0000
	const dosDate = 0x5c21

	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.path, "utf8")
		const uncompressed = entry.data
		totalBytes += uncompressed.length
		const compressed = deflateRawSync(uncompressed, { level: 3 })
		const useDeflate = compressed.length < uncompressed.length
		const payload = useDeflate ? compressed : uncompressed
		const method = useDeflate ? 8 : 0
		const crc = crc32(uncompressed)

		// Local file header (30 bytes + name)
		const local = Buffer.alloc(30 + nameBuf.length)
		local.writeUInt32LE(0x04034b50, 0)
		local.writeUInt16LE(20, 4) // version needed
		local.writeUInt16LE(0x0800, 6) // UTF-8 flag
		local.writeUInt16LE(method, 8)
		local.writeUInt16LE(dosTime, 10)
		local.writeUInt16LE(dosDate, 12)
		local.writeUInt32LE(crc, 14)
		local.writeUInt32LE(payload.length, 18)
		local.writeUInt32LE(uncompressed.length, 22)
		local.writeUInt16LE(nameBuf.length, 26)
		local.writeUInt16LE(0, 28)
		nameBuf.copy(local, 30)

		localParts.push(local, payload)

		// Central directory header (46 bytes + name)
		const central = Buffer.alloc(46 + nameBuf.length)
		central.writeUInt32LE(0x02014b50, 0)
		central.writeUInt16LE(20, 4) // version made by
		central.writeUInt16LE(20, 6) // version needed
		central.writeUInt16LE(0x0800, 8) // UTF-8 flag
		central.writeUInt16LE(method, 10)
		central.writeUInt16LE(dosTime, 12)
		central.writeUInt16LE(dosDate, 14)
		central.writeUInt32LE(crc, 16)
		central.writeUInt32LE(payload.length, 20)
		central.writeUInt32LE(uncompressed.length, 24)
		central.writeUInt16LE(nameBuf.length, 28)
		central.writeUInt16LE(0, 30) // extra length
		central.writeUInt16LE(0, 32) // comment length
		central.writeUInt16LE(0, 34) // disk number
		central.writeUInt16LE(0, 36) // internal attrs
		central.writeUInt32LE(0, 38) // external attrs
		central.writeUInt32LE(offset, 42)
		nameBuf.copy(central, 46)
		centralParts.push(central)

		offset += local.length + payload.length
	}

	const centralDir = Buffer.concat(centralParts)
	const eocd = Buffer.alloc(22)
	eocd.writeUInt32LE(0x06054b50, 0)
	eocd.writeUInt16LE(0, 4)
	eocd.writeUInt16LE(0, 6)
	eocd.writeUInt16LE(entries.length, 8)
	eocd.writeUInt16LE(entries.length, 10)
	eocd.writeUInt32LE(centralDir.length, 12)
	eocd.writeUInt32LE(offset, 16)
	eocd.writeUInt16LE(0, 20)

	const buffer = Buffer.concat([...localParts, centralDir, eocd])
	return {
		buffer,
		sha256: sha256Hex(buffer),
		fileCount: entries.length,
		totalBytes,
	}
}

/**
 * Safely extract and validate a ZIP archive against Harbur's security limits:
 * - No path traversal or duplicate collisions
 * - No encrypted entries or symlinks (UNIX mode 0120000)
 * - Compression method limited to Store (0) or Deflate (8)
 * - Zip-bomb protection (per-file ratio, max single file, max total expanded, max count)
 * - CRC-32 integrity check on every extracted file
 *
 * @param {Buffer | Uint8Array} input
 * @returns {Array<{ path: string, data: Buffer, size: number, fnv1a: string, sha256: string }>}
 */
export function extractZipBuffer(input) {
	const buf = Buffer.isBuffer(input) ? input : Buffer.from(input)
	if (buf.length > LIMITS.maxZipCompressedBytes) {
		throw new Error(`ZIP exceeds maximum compressed size (${LIMITS.maxZipCompressedBytes} bytes).`)
	}
	if (buf.length < 22) {
		throw new Error("Invalid ZIP archive: file too small.")
	}

	// Locate End of Central Directory record
	let eocdOffset = -1
	const minOffset = Math.max(0, buf.length - 65557)
	for (let i = buf.length - 22; i >= minOffset; i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			eocdOffset = i
			break
		}
	}
	if (eocdOffset === -1) {
		throw new Error("Invalid ZIP archive: missing End of Central Directory record.")
	}

	const entryCount = buf.readUInt16LE(eocdOffset + 10)
	const cdOffset = buf.readUInt32LE(eocdOffset + 16)
	if (entryCount > LIMITS.maxFilesPerZip) {
		throw new Error(`ZIP entry count exceeds limit (${entryCount} > ${LIMITS.maxFilesPerZip}).`)
	}

	const files = []
	const seen = new Set()
	let ptr = cdOffset
	let totalExpanded = 0

	for (let i = 0; i < entryCount; i++) {
		if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
			throw new Error("Invalid ZIP archive: corrupt Central Directory header.")
		}
		const flags = buf.readUInt16LE(ptr + 8)
		const method = buf.readUInt16LE(ptr + 10)
		const expectedCrc = buf.readUInt32LE(ptr + 16)
		const compSize = buf.readUInt32LE(ptr + 20)
		const uncompSize = buf.readUInt32LE(ptr + 24)
		const nameLen = buf.readUInt16LE(ptr + 28)
		const extraLen = buf.readUInt16LE(ptr + 30)
		const commentLen = buf.readUInt16LE(ptr + 32)
		const externalAttrs = buf.readUInt32LE(ptr + 38)
		const localHeaderOffset = buf.readUInt32LE(ptr + 42)

		if ((flags & 1) !== 0) {
			throw new Error("Encrypted ZIP entries are rejected.")
		}
		if (method !== 0 && method !== 8) {
			throw new Error(`Unsupported ZIP compression method: ${method}.`)
		}
		// Reject symlinks (UNIX S_IFLNK = 0o120000)
		const unixMode = (externalAttrs >>> 16) & 0o170000
		if (unixMode === 0o120000) {
			throw new Error("Symlink entries inside ZIP archives are rejected.")
		}

		const rawName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8")
		ptr += 46 + nameLen + extraLen + commentLen

		// Skip directory placeholders
		if (rawName.endsWith("/")) continue

		const normalized = normalizeRepoPath(rawName)
		const lower = normalized.toLowerCase()
		if (seen.has(lower)) {
			throw new Error(`Duplicate or case-colliding path in ZIP: ${normalized}`)
		}
		seen.add(lower)

		if (uncompSize > LIMITS.maxSingleFileBytes) {
			throw new Error(`ZIP entry exceeds max single file size: ${normalized}`)
		}
		if (compSize > 0 && uncompSize / compSize > LIMITS.maxZipCompressionRatio) {
			throw new Error(`ZIP compression ratio exceeds safety limit (possible zip bomb): ${normalized}`)
		}
		if (compSize === 0 && uncompSize > 0) {
			throw new Error(`Invalid ZIP entry sizes for ${normalized}.`)
		}

		totalExpanded += uncompSize
		if (totalExpanded > LIMITS.maxZipExpandedBytes) {
			throw new Error(`ZIP exceeds maximum expanded size (${LIMITS.maxZipExpandedBytes} bytes).`)
		}

		if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
			throw new Error(`Corrupt local file header for ${normalized}.`)
		}
		const lNameLen = buf.readUInt16LE(localHeaderOffset + 26)
		const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28)
		const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen
		const dataEnd = dataStart + compSize
		if (dataEnd > buf.length) {
			throw new Error(`Truncated ZIP entry payload for ${normalized}.`)
		}

		const slice = buf.subarray(dataStart, dataEnd)
		const data =
			method === 0
				? Buffer.from(slice)
				: inflateRawSync(slice, { maxOutputLength: LIMITS.maxSingleFileBytes })

		if (data.length !== uncompSize) {
			throw new Error(`ZIP expanded length mismatch for ${normalized}.`)
		}
		if (crc32(data) !== expectedCrc) {
			throw new Error(`CRC-32 checksum mismatch for ${normalized}.`)
		}

		files.push({
			path: normalized,
			data,
			size: data.length,
			fnv1a: fnv1aHex(data),
			sha256: sha256Hex(data),
		})
	}

	return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}
