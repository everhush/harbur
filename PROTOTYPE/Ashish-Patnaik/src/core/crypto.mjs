import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { LIMITS } from "./config.mjs"

export function sha256Hex(input) {
	return createHash("sha256").update(input).digest("hex")
}

export function fnv1aHex(bytes) {
	const view = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : bytes
	let hash = 0x811c9dc5
	for (let i = 0; i < view.length; i++) {
		hash ^= view[i]
		hash = Math.imul(hash, 0x01000193)
	}
	return (hash >>> 0).toString(16).padStart(8, "0")
}

export function safeEqual(left, right) {
	if (typeof left !== "string" || typeof right !== "string") return false
	const a = createHash("sha256").update(left).digest()
	const b = createHash("sha256").update(right).digest()
	return timingSafeEqual(a, b)
}

export function generateToken(prefix = "harbur_tok") {
	return `${prefix}_${randomBytes(24).toString("base64url")}`
}

export function hashToken(token) {
	return sha256Hex(`harbur-token-v2:${token}`)
}

export function signHmacPayload(secret, timestamp, rawBody) {
	const payload = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8")
	const digest = createHmac("sha256", secret)
		.update(`${timestamp}.${payload}`)
		.digest("hex")
	return `sha256=${digest}`
}

export function verifyHmacPayload({ secret, timestamp, signature, rawBody, maxSkewMs = LIMITS.maxCallbackSkewMs }) {
	if (!secret || !timestamp || !signature) {
		return { ok: false, reason: "Missing signature, timestamp, or secret." }
	}
	const ts = Number(timestamp)
	if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > maxSkewMs) {
		return { ok: false, reason: "Signature timestamp is outside the allowed skew window." }
	}
	const expected = signHmacPayload(secret, String(timestamp), rawBody)
	if (!safeEqual(expected, signature)) {
		return { ok: false, reason: "HMAC signature verification failed." }
	}
	return { ok: true }
}

export function createSignedTicket(secret, payload, ttlMs = LIMITS.downloadTicketTtlMs) {
	const envelope = {
		...payload,
		exp: Date.now() + ttlMs,
	}
	const encoded = Buffer.from(JSON.stringify(envelope), "utf8").toString("base64url")
	const sig = createHmac("sha256", secret).update(encoded).digest("base64url")
	return `${encoded}.${sig}`
}

export function verifySignedTicket(secret, ticket) {
	if (typeof ticket !== "string" || !ticket.includes(".")) {
		return { ok: false, reason: "Malformed ticket." }
	}
	const [encoded, sig] = ticket.split(".")
	if (!encoded || !sig) return { ok: false, reason: "Malformed ticket." }
	const expected = createHmac("sha256", secret).update(encoded).digest("base64url")
	if (!safeEqual(expected, sig)) {
		return { ok: false, reason: "Invalid ticket signature." }
	}
	try {
		const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
		if (typeof payload.exp !== "number" || Date.now() > payload.exp) {
			return { ok: false, reason: "Ticket expired." }
		}
		return { ok: true, payload }
	} catch {
		return { ok: false, reason: "Unreadable ticket payload." }
	}
}

/**
 * Simple in-memory replay guard for HMAC-signed CI callbacks.
 * Bounded to prevent unbounded memory growth.
 */
export class NonceReplayGuard {
	constructor(maxEntries = 10_000, ttlMs = LIMITS.maxCallbackSkewMs) {
		this.maxEntries = maxEntries
		this.ttlMs = ttlMs
		this.seen = new Map()
	}

	consume(nonce) {
		if (!nonce || typeof nonce !== "string" || nonce.length > 128) {
			return { ok: false, reason: "Missing or invalid X-Harbur-Nonce header." }
		}
		const now = Date.now()
		if (this.seen.size >= this.maxEntries) {
			for (const [key, exp] of this.seen) {
				if (exp <= now) this.seen.delete(key)
			}
			if (this.seen.size >= this.maxEntries) {
				const oldest = this.seen.keys().next().value
				if (oldest !== undefined) this.seen.delete(oldest)
			}
		}
		const existing = this.seen.get(nonce)
		if (existing && existing > now) {
			return { ok: false, reason: "Replay detected: nonce already used." }
		}
		this.seen.set(nonce, now + this.ttlMs)
		return { ok: true }
	}
}

export function generateId(prefix) {
	return `${prefix}_${randomBytes(8).toString("hex")}`
}
