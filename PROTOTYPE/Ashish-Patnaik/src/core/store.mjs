import { BUILTIN_LABELS, LIMITS, ROLE_SCOPES, SCOPES } from "./config.mjs"
import {
	NonceReplayGuard,
	generateId,
	generateToken,
	hashToken,
	safeEqual,
	sha256Hex,
	signHmacPayload,
} from "./crypto.mjs"
import { diffFileTrees } from "./diff.mjs"
import { assertValidOwnerName, assertValidRepoName, isUtf8Text } from "./paths.mjs"
import { discoverWorkflowsFromFiles } from "./workflow-parser.mjs"
import { createZipBuffer, extractZipBuffer } from "./zip.mjs"

export class HttpError extends Error {
	constructor(status, code, message, details = undefined) {
		super(message)
		this.status = status
		this.code = code
		this.details = details
	}
}

const STATE_KEY = "harbur.state.v2.json"

function defaultState() {
	return {
		schema: "harbur.prototype.state.v2",
		updatedAt: new Date().toISOString(),
		repositories: {},
		tokens: {},
		audit: [],
		events: [],
		nextCursor: 0,
		artifacts: {},
	}
}

export class HarburStore {
	constructor({ storage, hmacSecret, runnerUrl = null }) {
		this.storage = storage
		this.hmacSecret = hmacSecret
		this.runnerUrl = runnerUrl
		this.replayGuard = new NonceReplayGuard()
		this.state = null
		this.writeChain = Promise.resolve()
	}

	async init() {
		await this.storage.ensureRoot()
		const loaded = await this.storage.readJson(STATE_KEY)
		this.state = loaded && loaded.schema === "harbur.prototype.state.v2" ? loaded : defaultState()
		return this
	}

	async persist() {
		this.state.updatedAt = new Date().toISOString()
		const payload = JSON.stringify(this.state, null, 2)
		this.writeChain = this.writeChain.then(() =>
			this.storage.writeBytes(STATE_KEY, Buffer.from(payload, "utf8")),
		)
		await this.writeChain
	}

	audit(actor, action, target, metadata = {}) {
		const entry = {
			id: generateId("aud"),
			at: new Date().toISOString(),
			actor: actor?.name || actor?.email || "anonymous",
			actorId: actor?.id || "anonymous",
			action,
			target,
			metadata,
		}
		this.state.audit.unshift(entry)
		if (this.state.audit.length > LIMITS.maxAuditEntries) {
			this.state.audit.length = LIMITS.maxAuditEntries
		}
		return entry
	}

	emitEvent(type, repoId, payload = {}) {
		this.state.nextCursor += 1
		const event = {
			cursor: this.state.nextCursor,
			type,
			repoId,
			at: new Date().toISOString(),
			payload,
		}
		this.state.events.push(event)
		if (this.state.events.length > 1_000) {
			this.state.events.splice(0, this.state.events.length - 1_000)
		}
		return event
	}

	// --- Scoped Token Auth ---

	async createToken({ name, email, role = "contributor", scopes = null, createdBy = null, fixedToken = null }) {
		if (!name || typeof name !== "string") {
			throw new HttpError(400, "INVALID_TOKEN_NAME", "Token name is required.")
		}
		const chosenScopes = Array.isArray(scopes) && scopes.length
			? scopes.filter((s) => SCOPES.includes(s))
			: ROLE_SCOPES[role] || ROLE_SCOPES.viewer

		if (chosenScopes.length === 0) {
			throw new HttpError(400, "INVALID_SCOPES", "At least one valid scope is required.")
		}

		const plaintext = fixedToken || generateToken("harbur_tok")
		const id = generateId("tok")
		const record = {
			id,
			name: name.trim(),
			email: (email || "demo@harbur.local").trim().toLowerCase(),
			role,
			scopes: Array.from(new Set(chosenScopes)),
			tokenHash: hashToken(plaintext),
			prefix: plaintext.slice(0, 14),
			createdAt: new Date().toISOString(),
			createdBy: createdBy?.email || "system",
			revokedAt: null,
			lastUsedAt: null,
		}
		this.state.tokens[id] = record
		this.audit(createdBy, "token.created", id, { name: record.name, role, scopes: record.scopes })
		await this.persist()
		return {
			token: plaintext,
			metadata: this.sanitizeToken(record),
		}
	}

	sanitizeToken(record) {
		const { tokenHash, ...rest } = record
		return rest
	}

	listTokens() {
		return Object.values(this.state.tokens)
			.map((t) => this.sanitizeToken(t))
			.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
	}

	async revokeToken(actor, tokenId) {
		const record = this.state.tokens[tokenId]
		if (!record) throw new HttpError(404, "TOKEN_NOT_FOUND", "Token not found.")
		if (!record.revokedAt) {
			record.revokedAt = new Date().toISOString()
			this.audit(actor, "token.revoked", tokenId, { name: record.name })
			await this.persist()
		}
		return this.sanitizeToken(record)
	}

	authenticate(request) {
		const auth = request.headers.get("authorization")
		if (!auth) return null
		const match = /^Bearer ([^\s]+)$/.exec(auth.trim())
		if (!match) {
			throw new HttpError(401, "INVALID_AUTH_HEADER", "Authorization header must use Bearer token format.")
		}
		const suppliedHash = hashToken(match[1])
		for (const record of Object.values(this.state.tokens)) {
			if (safeEqual(record.tokenHash, suppliedHash)) {
				if (record.revokedAt) {
					throw new HttpError(401, "TOKEN_REVOKED", "This token has been revoked.")
				}
				record.lastUsedAt = new Date().toISOString()
				return {
					id: record.id,
					name: record.name,
					email: record.email,
					role: record.role,
					scopes: new Set(record.scopes),
				}
			}
		}
		throw new HttpError(401, "TOKEN_INVALID", "Invalid Bearer token.")
	}

	requireScope(actor, scope) {
		if (!actor) {
			throw new HttpError(401, "AUTH_REQUIRED", `Authentication required (scope: ${scope}).`)
		}
		if (!actor.scopes.has(scope) && !actor.scopes.has("admin")) {
			throw new HttpError(403, "SCOPE_DENIED", `Missing required scope "${scope}".`)
		}
	}

	// --- Repository Access & Listing ---

	repoKey(owner, name) {
		return `${owner}/${name}`
	}

	canViewRepo(actor, repo) {
		if (repo.visibility === "public") return true
		if (!actor) return false
		if (actor.role === "admin" || actor.scopes.has("team:manage")) return true
		return repo.members.some((m) => m.email.toLowerCase() === actor.email.toLowerCase())
	}

	getRepoOrThrow(owner, name, actor = null) {
		const key = this.repoKey(owner, name)
		const repo = this.state.repositories[key]
		if (!repo) throw new HttpError(404, "REPO_NOT_FOUND", `Repository "${key}" not found.`)
		if (!this.canViewRepo(actor, repo)) {
			throw new HttpError(404, "REPO_NOT_FOUND", `Repository "${key}" not found or private.`)
		}
		return repo
	}

	summarizeRepo(repo) {
		const latest = repo.snapshots[repo.snapshots.length - 1] ?? null
		const lastRun = repo.runs[0] ?? null
		return {
			id: repo.id,
			owner: repo.owner,
			name: repo.name,
			description: repo.description,
			visibility: repo.visibility,
			policy: repo.policy,
			storageAdapter: this.storage.name,
			defaultBranch: repo.defaultBranch,
			openIssues: repo.issues.filter((i) => i.state === "open").length,
			openPulls: repo.pulls.filter((p) => p.state === "open").length,
			snapshotCount: repo.snapshots.length,
			releaseCount: repo.releases.length,
			latestSnapshot: latest,
			latestCiStatus: lastRun ? { runId: lastRun.id, status: lastRun.status, workflowName: lastRun.workflowName } : null,
			labels: repo.labels,
			createdAt: repo.createdAt,
			updatedAt: repo.updatedAt,
		}
	}

	listRepos(actor) {
		return Object.values(this.state.repositories)
			.filter((repo) => this.canViewRepo(actor, repo))
			.map((repo) => this.summarizeRepo(repo))
			.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
	}

	async createRepo(actor, { owner, name, description = "", visibility = "public", files = [], zipBuffer = null, policy = null }) {
		const cleanOwner = assertValidOwnerName(owner)
		const cleanName = assertValidRepoName(name)
		const id = this.repoKey(cleanOwner, cleanName)
		if (this.state.repositories[id]) {
			throw new HttpError(409, "REPO_EXISTS", `Repository "${id}" already exists.`)
		}

		const zip = zipBuffer
			? {
					buffer: Buffer.from(zipBuffer),
					sha256: sha256Hex(zipBuffer),
					fileCount: extractZipBuffer(zipBuffer).length,
					totalBytes: Buffer.byteLength(zipBuffer),
				}
			: createZipBuffer(files.length ? files : [{ path: "README.md", content: `# ${cleanName}\n\n${description || "Snapshot repository hosted on Harbur."}\n` }])

		const extracted = extractZipBuffer(zip.buffer)
		const storageKey = `repos/${id}/snapshots/${zip.sha256}.zip`
		await this.storage.writeBytes(storageKey, zip.buffer)

		const now = new Date().toISOString()
		const snapshot = {
			revision: zip.sha256,
			sha256: zip.sha256,
			storageKey,
			archiveBytes: zip.buffer.length,
			fileCount: extracted.length,
			source: "repository.created",
			createdAt: now,
			createdBy: actor?.email || "system",
		}

		const repo = {
			id,
			owner: cleanOwner,
			name: cleanName,
			description: description.trim(),
			defaultBranch: "main",
			visibility: visibility === "private" ? "private" : "public",
			policy: {
				issuesEnabled: policy?.issuesEnabled ?? true,
				prsEnabled: policy?.prsEnabled ?? true,
				allowUserCloseOwnIssues: policy?.allowUserCloseOwnIssues ?? true,
				requiredStatusForMerge: policy?.requiredStatusForMerge ?? "reviewed",
			},
			labels: [...BUILTIN_LABELS],
			members: [
				{
					email: actor?.email || "owner@harbur.local",
					name: actor?.name || "Owner",
					role: "settings",
					addedAt: now,
				},
			],
			snapshots: [snapshot],
			issues: [],
			pulls: [],
			ciConnections: [],
			runs: [],
			releases: [],
			createdAt: now,
			updatedAt: now,
		}

		this.state.repositories[id] = repo
		this.emitEvent("repository.snapshot", id, { revision: snapshot.revision, source: snapshot.source })
		this.audit(actor, "repo.created", id, { visibility: repo.visibility, revision: snapshot.revision })
		await this.persist()
		return this.summarizeRepo(repo)
	}

	async updateRepoSettings(actor, owner, name, patch) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (typeof patch.description === "string") repo.description = patch.description.trim().slice(0, 500)
		if (patch.visibility === "public" || patch.visibility === "private") {
			repo.visibility = patch.visibility
		}
		if (patch.policy && typeof patch.policy === "object") {
			for (const key of ["issuesEnabled", "prsEnabled", "allowUserCloseOwnIssues"]) {
				if (typeof patch.policy[key] === "boolean") repo.policy[key] = patch.policy[key]
			}
			if (patch.policy.requiredStatusForMerge === "none" || patch.policy.requiredStatusForMerge === "reviewed") {
				repo.policy.requiredStatusForMerge = patch.policy.requiredStatusForMerge
			}
		}
		repo.updatedAt = new Date().toISOString()
		this.audit(actor, "repo.settings_updated", repo.id, { visibility: repo.visibility, policy: repo.policy })
		await this.persist()
		return this.summarizeRepo(repo)
	}

	async deleteRepo(actor, owner, name) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		delete this.state.repositories[repo.id]
		this.audit(actor, "repo.deleted", repo.id)
		this.emitEvent("repository.deleted", repo.id, {})
		await this.persist()
		return { deleted: repo.id }
	}

	// --- Snapshots & Files ---

	async publishSnapshot(actor, owner, name, { files = null, zipBuffer = null, source = "repository.synced", pullRequestNumber = null }) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const built = zipBuffer
			? { buffer: Buffer.from(zipBuffer), sha256: sha256Hex(zipBuffer) }
			: createZipBuffer(files || [])
		const extracted = extractZipBuffer(built.buffer)
		const storageKey = `repos/${repo.id}/snapshots/${built.sha256}.zip`
		await this.storage.writeBytes(storageKey, built.buffer)

		const snapshot = {
			revision: built.sha256,
			sha256: built.sha256,
			storageKey,
			archiveBytes: built.buffer.length,
			fileCount: extracted.length,
			source,
			pullRequestNumber: pullRequestNumber ?? undefined,
			createdAt: new Date().toISOString(),
			createdBy: actor?.email || "system",
		}
		if (!repo.snapshots.some((s) => s.revision === snapshot.revision)) {
			repo.snapshots.push(snapshot)
		}
		repo.updatedAt = snapshot.createdAt
		this.emitEvent("repository.snapshot", repo.id, {
			revision: snapshot.revision,
			source: snapshot.source,
			pullRequestNumber: snapshot.pullRequestNumber,
		})
		this.audit(actor, "snapshot.published", `${repo.id}@${snapshot.revision.slice(0, 12)}`, {
			source,
			archiveBytes: snapshot.archiveBytes,
		})
		await this.persist()
		return snapshot
	}

	async readSnapshotZip(owner, name, revision, actor = null) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const snapshot =
			revision === "latest"
				? repo.snapshots[repo.snapshots.length - 1]
				: repo.snapshots.find((s) => s.revision === revision)
		if (!snapshot) {
			throw new HttpError(404, "SNAPSHOT_NOT_FOUND", `Snapshot "${revision}" not found.`)
		}
		const buffer = await this.storage.readBytes(snapshot.storageKey)
		if (!buffer) {
			throw new HttpError(502, "SNAPSHOT_MISSING_BLOB", "Snapshot metadata exists but archive blob is missing.")
		}
		return { repo, snapshot, buffer }
	}

	async listSnapshotFiles(owner, name, revision, actor = null) {
		const { snapshot, buffer } = await this.readSnapshotZip(owner, name, revision, actor)
		const files = extractZipBuffer(buffer).map((f) => ({
			path: f.path,
			size: f.size,
			fnv1a: f.fnv1a,
			sha256: f.sha256,
			binary: !isUtf8Text(f.data),
		}))
		return { revision: snapshot.revision, fileCount: files.length, files }
	}

	async readSnapshotFile(owner, name, revision, filePath, actor = null) {
		const { snapshot, buffer } = await this.readSnapshotZip(owner, name, revision, actor)
		const extracted = extractZipBuffer(buffer)
		const match = extracted.find((f) => f.path === filePath)
		if (!match) throw new HttpError(404, "FILE_NOT_FOUND", `File "${filePath}" not found in snapshot.`)
		const binary = !isUtf8Text(match.data)
		return {
			revision: snapshot.revision,
			path: match.path,
			size: match.size,
			sha256: match.sha256,
			binary,
			content: binary ? match.data.toString("base64") : match.data.toString("utf8"),
		}
	}

	// --- Issues ---

	async createIssue(actor, owner, name, { title, body = "", labels = [] }) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (!repo.policy.issuesEnabled) {
			throw new HttpError(403, "ISSUES_DISABLED", "Issues are disabled for this repository.")
		}
		if (!title || !title.trim()) throw new HttpError(400, "INVALID_TITLE", "Issue title is required.")
		const allowed = new Set(repo.labels.map((l) => l.name))
		for (const label of labels) {
			if (!allowed.has(label)) {
				throw new HttpError(400, "INVALID_LABEL", `Unknown label "${label}".`)
			}
		}
		const number = repo.issues.reduce((max, i) => Math.max(max, i.number), 0) + 1
		const now = new Date().toISOString()
		const issue = {
			id: generateId("iss"),
			number,
			title: title.trim().slice(0, LIMITS.maxTitleChars),
			body: body.slice(0, LIMITS.maxBodyChars),
			state: "open",
			labels,
			authorEmail: actor.email,
			authorName: actor.name,
			comments: [],
			createdAt: now,
			updatedAt: now,
		}
		repo.issues.push(issue)
		repo.updatedAt = now
		this.emitEvent("issue.created", repo.id, { number: issue.number, title: issue.title })
		this.audit(actor, "issue.created", `${repo.id}#${issue.number}`)
		await this.persist()
		return issue
	}

	async commentOnIssue(actor, owner, name, number, body) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const issue = repo.issues.find((i) => i.number === Number(number))
		if (!issue) throw new HttpError(404, "ISSUE_NOT_FOUND", `Issue #${number} not found.`)
		if (!body || !body.trim()) throw new HttpError(400, "EMPTY_COMMENT", "Comment body is required.")
		const comment = {
			id: generateId("cmt"),
			authorEmail: actor.email,
			authorName: actor.name,
			body: body.trim().slice(0, LIMITS.maxBodyChars),
			createdAt: new Date().toISOString(),
		}
		issue.comments.push(comment)
		issue.updatedAt = comment.createdAt
		this.emitEvent("issue.commented", repo.id, { number: issue.number, commentId: comment.id })
		await this.persist()
		return comment
	}

	async updateIssue(actor, owner, name, number, patch) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const issue = repo.issues.find((i) => i.number === Number(number))
		if (!issue) throw new HttpError(404, "ISSUE_NOT_FOUND", `Issue #${number} not found.`)
		if (typeof patch.title === "string" && patch.title.trim()) {
			issue.title = patch.title.trim().slice(0, LIMITS.maxTitleChars)
		}
		if (patch.state === "open" || patch.state === "closed") {
			const isAuthor = issue.authorEmail.toLowerCase() === actor.email.toLowerCase()
			const isTriager = actor.role === "admin" || actor.scopes.has("team:manage") || actor.scopes.has("pr:merge")
			if (!isTriager && !(isAuthor && repo.policy.allowUserCloseOwnIssues)) {
				throw new HttpError(403, "FORBIDDEN", "Not allowed to change issue state.")
			}
			issue.state = patch.state
			this.emitEvent(`issue.${patch.state}`, repo.id, { number: issue.number })
			this.audit(actor, `issue.${patch.state}`, `${repo.id}#${issue.number}`)
		}
		if (Array.isArray(patch.labels)) {
			const allowed = new Set(repo.labels.map((l) => l.name))
			for (const label of patch.labels) {
				if (!allowed.has(label)) throw new HttpError(400, "INVALID_LABEL", `Unknown label "${label}".`)
			}
			issue.labels = patch.labels
		}
		issue.updatedAt = new Date().toISOString()
		await this.persist()
		return issue
	}

	// --- Pull Requests (Snapshot-based + CAS merge) ---

	async createPullRequest(actor, owner, name, { title, body = "", files = [], zipBuffer = null }) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (!repo.policy.prsEnabled) {
			throw new HttpError(403, "PRS_DISABLED", "Pull requests are disabled for this repository.")
		}
		if (!title || !title.trim()) throw new HttpError(400, "INVALID_TITLE", "PR title is required.")

		const baseSnapshot = repo.snapshots[repo.snapshots.length - 1]
		const baseZip = await this.storage.readBytes(baseSnapshot.storageKey)
		const baseFiles = extractZipBuffer(baseZip)

		const proposalZip = zipBuffer
			? { buffer: Buffer.from(zipBuffer), sha256: sha256Hex(zipBuffer) }
			: createZipBuffer(files)
		const proposalFiles = extractZipBuffer(proposalZip.buffer)
		const diff = diffFileTrees(baseFiles, proposalFiles)
		if (diff.stats.filesChanged === 0) {
			throw new HttpError(400, "NOOP_PR", "Proposal snapshot is identical to the current repository base.")
		}

		const number = repo.pulls.reduce((max, p) => Math.max(max, p.number), 0) + 1
		const proposalKey = `repos/${repo.id}/pulls/pr-${number}-${proposalZip.sha256.slice(0, 12)}.zip`
		await this.storage.writeBytes(proposalKey, proposalZip.buffer)

		const now = new Date().toISOString()
		const pr = {
			id: generateId("pr"),
			number,
			title: title.trim().slice(0, LIMITS.maxTitleChars),
			body: body.slice(0, LIMITS.maxBodyChars),
			state: "open",
			authorEmail: actor.email,
			authorName: actor.name,
			baseRevision: baseSnapshot.revision,
			proposalRevision: proposalZip.sha256,
			proposalStorageKey: proposalKey,
			proposalBytes: proposalZip.buffer.length,
			stats: diff.stats,
			reviewedBy: null,
			reviewedAt: null,
			reviewedBaseRevision: null,
			reviewedProposalRevision: null,
			comments: [],
			createdAt: now,
			updatedAt: now,
			mergedAt: null,
			mergedRevision: null,
		}
		repo.pulls.push(pr)
		repo.updatedAt = now
		this.emitEvent("pr.created", repo.id, { number: pr.number, baseRevision: pr.baseRevision, proposalRevision: pr.proposalRevision })
		this.audit(actor, "pr.created", `${repo.id}!${pr.number}`, { filesChanged: diff.stats.filesChanged })
		await this.persist()
		return this.enrichPullRequest(repo, pr)
	}

	enrichPullRequest(repo, pr) {
		const latest = repo.snapshots[repo.snapshots.length - 1]
		const baseIsCurrent = latest?.revision === pr.baseRevision
		const reviewValid =
			Boolean(pr.reviewedBy) &&
			pr.reviewedBaseRevision === pr.baseRevision &&
			pr.reviewedProposalRevision === pr.proposalRevision
		return {
			...pr,
			currentBaseRevision: latest?.revision ?? null,
			baseIsCurrent,
			staleReason:
				pr.state === "open" && !baseIsCurrent
					? "Repository snapshot changed after this PR was created. Recreate the PR against the latest snapshot — Harbur never fakes a rebase."
					: null,
			reviewValid,
			canMergeNow:
				pr.state === "open" &&
				baseIsCurrent &&
				(repo.policy.requiredStatusForMerge === "none" || reviewValid),
		}
	}

	async getPullRequestDiff(owner, name, number, actor = null) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const pr = repo.pulls.find((p) => p.number === Number(number))
		if (!pr) throw new HttpError(404, "PR_NOT_FOUND", `Pull request #${number} not found.`)
		const latest = repo.snapshots[repo.snapshots.length - 1]
		const baseSnapshot = repo.snapshots.find((s) => s.revision === (pr.state === "open" ? latest.revision : pr.baseRevision))
		const baseZip = await this.storage.readBytes(baseSnapshot.storageKey)
		const proposalZip = await this.storage.readBytes(pr.proposalStorageKey)
		const diff = diffFileTrees(extractZipBuffer(baseZip), extractZipBuffer(proposalZip))
		return {
			pullNumber: pr.number,
			comparedBaseRevision: baseSnapshot.revision,
			prBaseRevision: pr.baseRevision,
			proposalRevision: pr.proposalRevision,
			baseIsCurrent: latest.revision === pr.baseRevision,
			...diff,
		}
	}

	async reviewPullRequest(actor, owner, name, number, { decision = "approve", comment = "" } = {}) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const pr = repo.pulls.find((p) => p.number === Number(number))
		if (!pr) throw new HttpError(404, "PR_NOT_FOUND", `Pull request #${number} not found.`)
		if (pr.state !== "open") throw new HttpError(400, "PR_NOT_OPEN", "Only open pull requests can be reviewed.")
		if (pr.authorEmail.toLowerCase() === actor.email.toLowerCase()) {
			throw new HttpError(403, "SELF_REVIEW_BLOCKED", "Independent review required: authors cannot approve their own PR.")
		}
		if (decision === "approve") {
			pr.reviewedBy = actor.name
			pr.reviewedByEmail = actor.email
			pr.reviewedAt = new Date().toISOString()
			pr.reviewedBaseRevision = pr.baseRevision
			pr.reviewedProposalRevision = pr.proposalRevision
		}
		if (comment.trim()) {
			pr.comments.push({
				id: generateId("cmt"),
				authorEmail: actor.email,
				authorName: actor.name,
				body: `[Review: ${decision}] ${comment.trim()}`,
				createdAt: new Date().toISOString(),
			})
		}
		pr.updatedAt = new Date().toISOString()
		this.audit(actor, `pr.review.${decision}`, `${repo.id}!${pr.number}`, {
			boundBase: pr.baseRevision.slice(0, 12),
			boundProposal: pr.proposalRevision.slice(0, 12),
		})
		await this.persist()
		return this.enrichPullRequest(repo, pr)
	}

	async mergePullRequest(actor, owner, name, number) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (!repo.policy.prsEnabled) {
			throw new HttpError(403, "PRS_DISABLED", "Pull requests are disabled.")
		}
		const pr = repo.pulls.find((p) => p.number === Number(number))
		if (!pr) throw new HttpError(404, "PR_NOT_FOUND", `Pull request #${number} not found.`)
		if (pr.state !== "open") {
			throw new HttpError(409, "PR_NOT_OPEN", `PR #${number} is already ${pr.state}.`)
		}

		// Compare-and-Swap (CAS) check: base snapshot MUST still be current
		const latest = repo.snapshots[repo.snapshots.length - 1]
		if (latest.revision !== pr.baseRevision) {
			throw new HttpError(
				409,
				"STALE_BASE_CONFLICT",
				`Merge blocked: repository moved from ${pr.baseRevision.slice(0, 12)} to ${latest.revision.slice(0, 12)}. Recreate PR against latest snapshot.`,
				{ expectedBase: pr.baseRevision, currentBase: latest.revision },
			)
		}

		if (repo.policy.requiredStatusForMerge === "reviewed") {
			const reviewValid =
				Boolean(pr.reviewedBy) &&
				pr.reviewedBaseRevision === pr.baseRevision &&
				pr.reviewedProposalRevision === pr.proposalRevision
			if (!reviewValid) {
				throw new HttpError(
					409,
					"REVIEW_REQUIRED",
					"An independent, artifact-bound approval is required before merging.",
				)
			}
		}

		// Storage-side copy promotion (never mutates old snapshot; keeps full immutable history)
		const destKey = `repos/${repo.id}/snapshots/${pr.proposalRevision}.zip`
		const copied = await this.storage.copyKey(pr.proposalStorageKey, destKey)
		if (copied.sha256 !== pr.proposalRevision) {
			throw new HttpError(502, "CHECKSUM_MISMATCH", "Copied proposal ZIP checksum did not match recorded revision.")
		}

		const now = new Date().toISOString()
		const newSnapshot = {
			revision: pr.proposalRevision,
			sha256: pr.proposalRevision,
			storageKey: destKey,
			archiveBytes: copied.size,
			fileCount: extractZipBuffer(await this.storage.readBytes(destKey)).length,
			source: "pull_request.merged",
			pullRequestNumber: pr.number,
			createdAt: now,
			createdBy: actor.email,
		}
		repo.snapshots.push(newSnapshot)
		pr.state = "merged"
		pr.mergedAt = now
		pr.mergedRevision = newSnapshot.revision
		pr.updatedAt = now
		repo.updatedAt = now

		this.emitEvent("repository.snapshot", repo.id, {
			revision: newSnapshot.revision,
			source: "pull_request.merged",
			pullRequestNumber: pr.number,
		})
		this.audit(actor, "pr.merged", `${repo.id}!${pr.number}`, {
			promotedRevision: newSnapshot.revision.slice(0, 12),
			previousBase: latest.revision.slice(0, 12),
		})
		await this.persist()
		return { pullRequest: this.enrichPullRequest(repo, pr), snapshot: newSnapshot }
	}

	// --- Teams & Members ---

	async upsertMember(actor, owner, name, { email, memberName, role }) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (!email || !ROLE_SCOPES[role]) {
			throw new HttpError(400, "INVALID_MEMBER", "Valid email and role are required.")
		}
		const cleanEmail = email.trim().toLowerCase()
		const existing = repo.members.find((m) => m.email.toLowerCase() === cleanEmail)
		if (existing) {
			existing.role = role
			if (memberName) existing.name = memberName.trim()
		} else {
			repo.members.push({
				email: cleanEmail,
				name: (memberName || cleanEmail.split("@")[0]).trim(),
				role,
				addedAt: new Date().toISOString(),
			})
		}
		repo.updatedAt = new Date().toISOString()
		this.audit(actor, "team.member_updated", repo.id, { email: cleanEmail, role })
		await this.persist()
		return repo.members
	}

	// --- CI/CD Connections, Dispatch, Signed Callbacks, Artifacts & Releases ---

	async discoverWorkflows(owner, name, revision = "latest", actor = null) {
		const { snapshot, buffer } = await this.readSnapshotZip(owner, name, revision, actor)
		const workflows = discoverWorkflowsFromFiles(extractZipBuffer(buffer))
		return { revision: snapshot.revision, workflows }
	}

	async addCiConnection(actor, owner, name, { provider, label, endpointUrl, enabled = true }) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		if (!provider || !label) {
			throw new HttpError(400, "INVALID_CONNECTION", "provider and label are required.")
		}
		const conn = {
			id: generateId("ci"),
			provider,
			label: label.trim(),
			endpointUrl: endpointUrl?.trim() || null,
			enabled: Boolean(enabled),
			outboundOnly: true,
			status: endpointUrl ? "configured" : "manual-poll",
			createdAt: new Date().toISOString(),
			lastDispatchAt: null,
		}
		repo.ciConnections.push(conn)
		this.audit(actor, "ci.connection_added", repo.id, { provider, label: conn.label })
		await this.persist()
		return conn
	}

	async dispatchWorkflow(actor, owner, name, { workflowPath = ".github/workflows/ci.yml", revision = "latest", connectionId = null, mode = "auto", baseUrl = "http://127.0.0.1:4310" }) {
		const { repo, snapshot, buffer } = await this.readSnapshotZip(owner, name, revision, actor)
		const files = extractZipBuffer(buffer)
		const workflows = discoverWorkflowsFromFiles(files)
		const workflow = workflows.find((w) => w.path === workflowPath) || workflows[0] || {
			path: workflowPath,
			name: "Snapshot Verification",
			triggers: ["workflow_dispatch"],
			jobs: [{ id: "verify", name: "verify", runsOn: "ubuntu-latest", steps: [{ name: "Inspect snapshot", run: "npm test" }] }],
			publishesArtifacts: true,
			publishesRelease: false,
		}

		const connection =
			(connectionId && repo.ciConnections.find((c) => c.id === connectionId)) ||
			repo.ciConnections.find((c) => c.enabled) ||
			null

		const runId = generateId("run")
		const now = new Date().toISOString()
		const run = {
			id: runId,
			repoId: repo.id,
			workflowPath: workflow.path,
			workflowName: workflow.name,
			provider: connection?.provider || "webhook-external",
			connectionId: connection?.id || null,
			revision: snapshot.revision,
			mode,
			status: "queued",
			triggeredBy: actor.name,
			startedAt: null,
			completedAt: null,
			durationMs: null,
			createdAt: now,
			attempt: 1,
			steps: [],
			logs: [
				{ at: now, level: "info", stream: "harbur", message: `Queued immutable snapshot ${snapshot.revision.slice(0, 12)} for ${workflow.name} (${workflow.path}).` },
			],
			artifacts: [],
			releaseTag: null,
			error: null,
		}

		repo.runs.unshift(run)
		this.audit(actor, "ci.dispatched", `${repo.id}:${run.id}`, {
			workflow: workflow.path,
			revision: snapshot.revision.slice(0, 12),
			provider: run.provider,
		})
		this.emitEvent("ci.dispatched", repo.id, { runId: run.id, revision: snapshot.revision, workflowPath: workflow.path })

		// Build signed outbound dispatch payload (no resident CI engine!)
		const targetUrl = connection?.endpointUrl || this.runnerUrl
		const dispatchPayload = {
			event: "harbur.workflow.dispatch",
			runId: run.id,
			repo: { id: repo.id, owner: repo.owner, name: repo.name },
			snapshot: {
				revision: snapshot.revision,
				sha256: snapshot.sha256,
				downloadUrl: `${baseUrl}/api/v2/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/snapshots/${snapshot.revision}/download`,
			},
			workflow: { path: workflow.path, name: workflow.name },
			mode,
			callbackUrl: `${baseUrl}/api/v2/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/ci/runs/${run.id}/callback`,
		}

		if (connection) connection.lastDispatchAt = now
		await this.persist()

		if (targetUrl) {
			const rawBody = JSON.stringify(dispatchPayload)
			const timestamp = String(Date.now())
			const nonce = generateId("nce")
			const signature = signHmacPayload(this.hmacSecret, timestamp, rawBody)

			try {
				const res = await fetch(`${targetUrl.replace(/\/$/, "")}/dispatch`, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"X-Harbur-Timestamp": timestamp,
						"X-Harbur-Nonce": nonce,
						"X-Harbur-Signature-256": signature,
					},
					body: rawBody,
					signal: AbortSignal.timeout(4_000),
				})
				if (!res.ok) {
					const errText = await res.text().catch(() => "")
					run.status = "provider_unavailable"
					run.error = `External CI provider returned HTTP ${res.status}: ${errText.slice(0, 160)}`
					run.logs.push({ at: new Date().toISOString(), level: "error", stream: "harbur", message: run.error })
					await this.persist()
				}
			} catch (err) {
				run.status = "provider_unavailable"
				run.error = `External CI runner unreachable (${err?.message || "network error"}). Retry when runner returns online.`
				run.logs.push({ at: new Date().toISOString(), level: "warn", stream: "harbur", message: run.error })
				await this.persist()
			}
		} else {
			run.logs.push({
				at: new Date().toISOString(),
				level: "info",
				stream: "harbur",
				message: "No external runner endpoint configured; awaiting signed callback via POST /ci/runs/:runId/callback.",
			})
			await this.persist()
		}

		return { run, dispatch: { targetUrl, event: dispatchPayload.event, signed: true } }
	}

	async retryRun(actor, owner, name, runId, baseUrl) {
		const repo = this.getRepoOrThrow(owner, name, actor)
		const prev = repo.runs.find((r) => r.id === runId)
		if (!prev) throw new HttpError(404, "RUN_NOT_FOUND", `Run "${runId}" not found.`)
		const result = await this.dispatchWorkflow(actor, owner, name, {
			workflowPath: prev.workflowPath,
			revision: prev.revision,
			connectionId: prev.connectionId,
			mode: prev.mode === "force-fail" ? "force-pass" : prev.mode,
			baseUrl,
		})
		result.run.attempt = (prev.attempt || 1) + 1
		result.run.retriedFrom = prev.id
		result.run.logs.push({
			at: new Date().toISOString(),
			level: "info",
			stream: "harbur",
			message: `Retried from previous run ${prev.id} using exact immutable snapshot ${prev.revision.slice(0, 12)}.`,
		})
		await this.persist()
		return result
	}

	async applyRunnerCallback(owner, name, runId, payload) {
		const repo = this.getRepoOrThrow(owner, name)
		const run = repo.runs.find((r) => r.id === runId)
		if (!run) throw new HttpError(404, "RUN_NOT_FOUND", `Run "${runId}" not found.`)

		const now = new Date().toISOString()
		if (payload.status && ["queued", "running", "success", "failure", "cancelled", "provider_unavailable"].includes(payload.status)) {
			run.status = payload.status
			if (payload.status === "running" && !run.startedAt) run.startedAt = now
			if (["success", "failure", "cancelled"].includes(payload.status)) {
				run.completedAt = now
				if (run.startedAt) {
					run.durationMs = Math.max(1, new Date(now).getTime() - new Date(run.startedAt).getTime())
				} else {
					run.durationMs = payload.durationMs ?? 100
				}
			}
		}
		if (Array.isArray(payload.steps)) {
			run.steps = payload.steps.map((s) => ({
				name: String(s.name || "step"),
				status: String(s.status || "success"),
				durationMs: Number(s.durationMs || 0),
			}))
		}
		if (Array.isArray(payload.logs)) {
			let totalLen = run.logs.reduce((acc, l) => acc + l.message.length, 0)
			for (const line of payload.logs) {
				const msg = String(line.message || line).slice(0, 4000)
				if (totalLen + msg.length > LIMITS.maxLogBytesPerRun) break
				totalLen += msg.length
				run.logs.push({
					at: line.at || now,
					level: line.level || "info",
					stream: line.stream || "runner",
					message: msg,
				})
			}
		}
		if (payload.error) run.error = String(payload.error).slice(0, 500)

		// Store uploaded artifacts (base64 encoded in callback payload)
		if (Array.isArray(payload.artifacts)) {
			for (const art of payload.artifacts) {
				if (!art.name || !art.contentBase64) continue
				const bytes = Buffer.from(art.contentBase64, "base64")
				const sha256 = sha256Hex(bytes)
				const id = generateId("art")
				const storageKey = `artifacts/${repo.id}/${run.id}/${id}-${art.name.replace(/[^A-Za-z0-9._-]/g, "_")}`
				await this.storage.writeBytes(storageKey, bytes)
				const record = {
					id,
					runId: run.id,
					repoId: repo.id,
					name: art.name,
					contentType: art.contentType || "application/octet-stream",
					sizeBytes: bytes.length,
					sha256,
					storageKey,
					createdAt: now,
				}
				this.state.artifacts[id] = record
				run.artifacts.push({
					id: record.id,
					name: record.name,
					contentType: record.contentType,
					sizeBytes: record.sizeBytes,
					sha256: record.sha256,
					createdAt: record.createdAt,
				})
			}
		}

		// Optional workflow-triggered release promotion
		if (payload.release && payload.release.tag && run.status === "success") {
			const rel = {
				id: generateId("rel"),
				tag: String(payload.release.tag),
				title: String(payload.release.title || payload.release.tag),
				notes: String(payload.release.notes || `Automated release from CI run ${run.id}.`),
				revision: run.revision,
				source: "workflow",
				runId: run.id,
				artifacts: run.artifacts.map((a) => ({ id: a.id, name: a.name, sha256: a.sha256, sizeBytes: a.sizeBytes })),
				publishedBy: `ci:${run.provider}`,
				publishedAt: now,
			}
			repo.releases.unshift(rel)
			run.releaseTag = rel.tag
			this.emitEvent("release.published", repo.id, { tag: rel.tag, revision: rel.revision, source: "workflow" })
		}

		repo.updatedAt = now
		if (["success", "failure", "cancelled"].includes(run.status)) {
			this.emitEvent(`ci.${run.status}`, repo.id, { runId: run.id, revision: run.revision })
		}
		await this.persist()
		return run
	}

	async readArtifact(artifactId) {
		const record = this.state.artifacts[artifactId]
		if (!record) throw new HttpError(404, "ARTIFACT_NOT_FOUND", `Artifact "${artifactId}" not found.`)
		const buffer = await this.storage.readBytes(record.storageKey)
		if (!buffer) throw new HttpError(502, "ARTIFACT_BLOB_MISSING", "Artifact blob missing from storage.")
		return { record, buffer }
	}

	async createRelease(actor, owner, name, { tag, title, notes = "", revision = "latest", artifactIds = [] }) {
		const { repo, snapshot } = await this.readSnapshotZip(owner, name, revision, actor)
		if (!tag || !tag.trim()) throw new HttpError(400, "INVALID_TAG", "Release tag is required.")
		if (repo.releases.some((r) => r.tag === tag.trim())) {
			throw new HttpError(409, "RELEASE_EXISTS", `Release "${tag}" already exists.`)
		}
		const artifacts = artifactIds
			.map((id) => this.state.artifacts[id])
			.filter((a) => a && a.repoId === repo.id)
			.map((a) => ({ id: a.id, name: a.name, sha256: a.sha256, sizeBytes: a.sizeBytes }))

		const now = new Date().toISOString()
		const release = {
			id: generateId("rel"),
			tag: tag.trim(),
			title: (title || tag).trim(),
			notes: notes.trim(),
			revision: snapshot.revision,
			source: "manual",
			runId: null,
			artifacts,
			publishedBy: actor.name,
			publishedAt: now,
		}
		repo.releases.unshift(release)
		repo.updatedAt = now
		this.emitEvent("release.published", repo.id, { tag: release.tag, revision: release.revision, source: "manual" })
		this.audit(actor, "release.published", `${repo.id}@${release.tag}`, { revision: release.revision.slice(0, 12) })
		await this.persist()
		return release
	}

	// --- Search & Events ---

	search(actor, query) {
		const q = (query || "").trim().toLowerCase()
		const repos = this.listRepos(actor)
		if (!q) {
			return { query: "", repositories: repos, issues: [], pulls: [], releases: [] }
		}
		const matches = (text) => typeof text === "string" && text.toLowerCase().includes(q)
		const matchedRepos = repos.filter(
			(r) => matches(r.id) || matches(r.description) || matches(r.latestSnapshot?.revision),
		)
		const issues = []
		const pulls = []
		const releases = []
		for (const r of Object.values(this.state.repositories)) {
			if (!this.canViewRepo(actor, r)) continue
			for (const i of r.issues) {
				if (matches(i.title) || matches(i.body) || i.labels.some(matches)) {
					issues.push({ repoId: r.id, number: i.number, title: i.title, state: i.state, labels: i.labels })
				}
			}
			for (const p of r.pulls) {
				if (matches(p.title) || matches(p.body)) {
					pulls.push({ repoId: r.id, number: p.number, title: p.title, state: p.state })
				}
			}
			for (const rel of r.releases) {
				if (matches(rel.tag) || matches(rel.title) || matches(rel.notes)) {
					releases.push({ repoId: r.id, tag: rel.tag, title: rel.title, revision: rel.revision })
				}
			}
		}
		return {
			query: q,
			repositories: matchedRepos.slice(0, LIMITS.maxSearchLimit),
			issues: issues.slice(0, LIMITS.maxSearchLimit),
			pulls: pulls.slice(0, LIMITS.maxSearchLimit),
			releases: releases.slice(0, LIMITS.maxSearchLimit),
		}
	}

	getEvents(after = 0, limit = 50) {
		const cleanAfter = Math.max(0, Number(after) || 0)
		const cleanLimit = Math.min(100, Math.max(1, Number(limit) || 50))
		const events = this.state.events.filter((e) => e.cursor > cleanAfter).slice(0, cleanLimit)
		const nextCursor = events.at(-1)?.cursor ?? cleanAfter
		return {
			events,
			nextCursor,
			hasMore: this.state.events.some((e) => e.cursor > nextCursor),
		}
	}
}
