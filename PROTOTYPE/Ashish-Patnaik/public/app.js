// Harbur v2 Prototype Workspace — Lightweight, fast, zero-framework ES module UI.
// Connects exclusively to /api/v2/* endpoints.

const ADMIN_DEMO_TOKEN = "harbur_demo_admin_local_only_0001"
const REVIEWER_DEMO_TOKEN = "harbur_demo_reviewer_local_only_0002"

const state = {
	tab: "overview",
	activeToken: ADMIN_DEMO_TOKEN,
	repos: [],
	activeRepoId: "harbur-demo/web-toolkit",
	repoDetail: null,
	snapshots: [],
	selectedRevision: null,
	snapshotFiles: [],
	selectedFile: null,
	selectedFileData: null,
	issues: [],
	issueFilter: "all",
	selectedIssue: null,
	pulls: [],
	selectedPull: null,
	selectedPullDiff: null,
	workflows: [],
	runs: [],
	selectedRunId: null,
	releases: [],
	tokens: [],
	audit: [],
	catalog: null,
	health: null,
	searchQuery: "",
	searchResults: null,
	mcpOutput: null,
	pollTimer: null,
}

const esc = (s) =>
	String(s ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")

const shortSha = (sha) => (sha ? String(sha).slice(0, 12) : "—")
const fmtBytes = (b) => {
	const n = Number(b || 0)
	if (n < 1024) return `${n} B`
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
	return `${(n / (1024 * 1024)).toFixed(2)} MB`
}
const fmtTime = (iso) => {
	if (!iso) return "—"
	return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
}

function toast(msg, kind = "info") {
	const host = document.getElementById("toastHost")
	const el = document.createElement("div")
	el.className = `toast ${kind}`
	el.textContent = msg
	host.appendChild(el)
	setTimeout(() => el.remove(), 3800)
}

function openModal(title, html) {
	document.getElementById("modalTitle").textContent = title
	document.getElementById("modalBody").innerHTML = html
	document.getElementById("modalBackdrop").classList.remove("hidden")
}
function closeModal() {
	document.getElementById("modalBackdrop").classList.add("hidden")
}

async function api(path, opts = {}) {
	const headers = { ...(opts.headers || {}) }
	if (state.activeToken) headers.Authorization = `Bearer ${state.activeToken}`
	if (opts.body && !headers["Content-Type"]) headers["Content-Type"] = "application/json"
	const res = await fetch(path, {
		method: opts.method || "GET",
		headers,
		body: opts.body ? JSON.stringify(opts.body) : undefined,
	})
	const data = await res.json().catch(() => ({}))
	if (!res.ok) {
		const err = new Error(data.error || `HTTP ${res.status}`)
		err.status = res.status
		err.code = data.code
		throw err
	}
	return data
}

function activeRepoParts() {
	if (!state.activeRepoId) return null
	const [owner, name] = state.activeRepoId.split("/")
	return { owner, name }
}

function repoBase(path = "") {
	const p = activeRepoParts()
	if (!p) return ""
	return `/api/v2/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}${path}`
}

async function loadWorkspace() {
	const [health, reposRes, catalog] = await Promise.all([
		api("/api/v2/health"),
		api("/api/v2/repos"),
		api("/api/v2/integrations/catalog"),
	])
	state.health = health
	state.repos = reposRes.repositories || []
	state.catalog = catalog

	if (!state.repos.some((r) => r.id === state.activeRepoId) && state.repos.length) {
		state.activeRepoId = state.repos[0].id
	}

	// Update top bar badges
	document.getElementById("storageBadge").innerHTML = `<span class="dot dot-blue"></span><span>${esc(health.storage.adapter)}</span>`
	document.getElementById("runnerBadge").innerHTML = health.runnerConfigured
		? `<span class="dot dot-green"></span><span>Runner Ready</span>`
		: `<span class="dot dot-red"></span><span>No Runner</span>`

	const sel = document.getElementById("repoSelect")
	sel.innerHTML = state.repos
		.map((r) => `<option value="${esc(r.id)}" ${r.id === state.activeRepoId ? "selected" : ""}>${esc(r.id)} (${r.visibility})</option>`)
		.join("")

	await loadRepoData()
}

async function loadRepoData() {
	if (!activeRepoParts()) return
	const [detail, snaps, issues, pulls, wfs, runs, rels, toks, audit] = await Promise.all([
		api(repoBase()),
		api(repoBase("/snapshots")),
		api(repoBase("/issues")),
		api(repoBase("/pulls")),
		api(repoBase("/workflows")),
		api(repoBase("/ci/runs")),
		api(repoBase("/releases")),
		api("/api/v2/tokens").catch(() => ({ tokens: [] })),
		api("/api/v2/audit").catch(() => ({ entries: [] })),
	])
	state.repoDetail = detail
	state.snapshots = snaps.snapshots || []
	state.issues = issues.issues || []
	state.pulls = pulls.pulls || []
	state.workflows = wfs.workflows || []
	state.runs = runs.runs || []
	state.releases = rels.releases || []
	state.tokens = toks.tokens || []
	state.audit = audit.entries || []

	if (!state.selectedRevision && state.snapshots.length) {
		state.selectedRevision = state.snapshots[0].revision
	}
	if (state.selectedRevision) {
		const fRes = await api(repoBase(`/snapshots/${encodeURIComponent(state.selectedRevision)}/files`)).catch(() => ({ files: [] }))
		state.snapshotFiles = fRes.files || []
		if (!state.selectedFile && state.snapshotFiles.length) {
			state.selectedFile = state.snapshotFiles[0].path
		}
		if (state.selectedFile) {
			state.selectedFileData = await api(
				repoBase(`/snapshots/${encodeURIComponent(state.selectedRevision)}/file?path=${encodeURIComponent(state.selectedFile)}`),
			).catch(() => null)
		}
	}

	if (!state.selectedIssue && state.issues.length) state.selectedIssue = state.issues[0].number
	if (!state.selectedPull && state.pulls.length) {
		// Default to the approved fresh PR if present so reviewers see rich diff immediately
		state.selectedPull = state.pulls[0].number
	}
	if (state.selectedPull) {
		state.selectedPullDiff = await api(repoBase(`/pulls/${state.selectedPull}/diff`)).catch(() => null)
	}
	if (!state.selectedRunId && state.runs.length) {
		state.selectedRunId = state.runs[0].id
	}

	updateTabCounts()
	render()
}

function updateTabCounts() {
	document.getElementById("cnt-snapshots").textContent = String(state.snapshots.length)
	document.getElementById("cnt-issues").textContent = String(state.issues.filter((i) => i.state === "open").length)
	document.getElementById("cnt-pulls").textContent = String(state.pulls.filter((p) => p.state === "open").length)
	document.getElementById("cnt-runs").textContent = String(state.runs.length)
	document.getElementById("cnt-releases").textContent = String(state.releases.length)
}

function statusBadge(status) {
	const map = {
		success: "badge-green",
		merged: "badge-purple",
		open: "badge-green",
		closed: "badge-muted",
		failure: "badge-red",
		provider_unavailable: "badge-amber",
		running: "badge-blue",
		queued: "badge-blue",
	}
	return `<span class="badge ${map[status] || "badge-muted"}">${esc(String(status || "unknown").replace(/_/g, " "))}</span>`
}

function visibilityBadge(vis) {
	return vis === "private"
		? `<span class="badge badge-amber">Private</span>`
		: `<span class="badge badge-green">Public</span>`
}

function switchTab(tab) {
	state.tab = tab
	state.searchResults = null
	document.querySelectorAll(".tab").forEach((b) => {
		const active = b.dataset.tab === tab
		b.classList.toggle("active", active)
		b.setAttribute("aria-selected", active ? "true" : "false")
	})
	render()
}

function renderOverview() {
	const r = state.repoDetail?.repository
	if (!r) return `<div class="empty-state">No repositories yet.</div>`

	return `
		<div class="section-header">
			<div>
				<h1>${esc(r.id)} ${visibilityBadge(r.visibility)}</h1>
				<p class="subtitle">${esc(r.description || "Stateless snapshot repository backed by owner-controlled storage.")}</p>
			</div>
			<div class="btn-row">
				<a class="btn" href="${repoBase(`/snapshots/${r.latestSnapshot?.revision || "latest"}/download`)}" download>Download Snapshot ZIP</a>
				<button class="btn btn-primary" id="btnQuickCi" type="button">Run CI Workflow</button>
			</div>
		</div>

		<div class="grid-4">
			<div class="kpi">
				<div class="kpi-label">Latest Immutable Snapshot</div>
				<div class="kpi-value mono" style="font-size:16px; margin-top:7px;">${shortSha(r.latestSnapshot?.revision)}</div>
				<div class="kpi-foot">${r.snapshotCount} snapshot(s) · SHA-256 verified</div>
			</div>
			<div class="kpi">
				<div class="kpi-label">Open Issues / PRs</div>
				<div class="kpi-value">${r.openIssues} <span class="muted" style="font-size:15px;">/ ${r.openPulls}</span></div>
				<div class="kpi-foot">Merge rule: <strong>${esc(r.policy.requiredStatusForMerge)}</strong></div>
			</div>
			<div class="kpi">
				<div class="kpi-label">CI/CD Runs</div>
				<div class="kpi-value">${state.runs.length}</div>
				<div class="kpi-foot">${state.runs[0] ? `Last: ${esc(state.runs[0].status)}` : "External runner ready"}</div>
			</div>
			<div class="kpi">
				<div class="kpi-label">Verified Releases</div>
				<div class="kpi-value">${r.releaseCount}</div>
				<div class="kpi-foot">Bound to immutable snapshot ZIPs</div>
			</div>
		</div>

		<div class="grid-2">
			<div class="card">
				<div class="section-header" style="margin-bottom:10px;">
					<h2 style="font-size:15px; margin:0;">All Accessible Repositories</h2>
					<span class="badge badge-blue">Accurate Visibility Badges</span>
				</div>
				<div class="list-stack">
					${state.repos
						.map(
							(repo) => `
						<div class="card card-compact card-clickable ${repo.id === state.activeRepoId ? "card-selected" : ""}" data-select-repo="${esc(repo.id)}">
							<div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
								<strong class="mono">${esc(repo.id)}</strong>
								${visibilityBadge(repo.visibility)}
							</div>
							<div class="small muted mt-2">${esc(repo.description || "No description")}</div>
							<div class="small muted mt-2" style="display:flex; gap:12px;">
								<span>Rev: <code class="mono">${shortSha(repo.latestSnapshot?.revision)}</code></span>
								<span>${repo.snapshotCount} snapshots</span>
								<span>${repo.openIssues} issues</span>
								<span>${repo.openPulls} PRs</span>
							</div>
						</div>`,
						)
						.join("")}
				</div>
			</div>

			<div class="card">
				<div class="section-header" style="margin-bottom:10px;">
					<h2 style="font-size:15px; margin:0;">Recent Audit Trail</h2>
					<button class="btn btn-sm" data-goto-tab="security" type="button">View all</button>
				</div>
				<div class="list-stack">
					${state.audit
						.slice(0, 6)
						.map(
							(a) => `
						<div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:7px 10px; border-radius:7px; background:var(--bg);">
							<div>
								<span class="badge badge-muted mono">${esc(a.action)}</span>
								<span class="small mono" style="margin-left:6px;">${esc(a.target)}</span>
							</div>
							<span class="small muted">${esc(a.actor)} · ${fmtTime(a.at)}</span>
						</div>`,
						)
						.join("") || `<div class="muted small">No audit entries yet.</div>`}
				</div>
				<div class="alert alert-info mt-3" style="margin-bottom:0;">
					<strong>Stateless Architecture:</strong> No database, no resident CI engine. Every snapshot ZIP is SHA-256 verified, and temporary downloads use <code class="mono">Cache-Control: private, no-store</code>.
				</div>
			</div>
		</div>
	`
}

function renderSnapshots() {
	const filesHtml = state.snapshotFiles
		.map(
			(f) => `
		<button class="file-row ${f.path === state.selectedFile ? "active" : ""}" data-select-file="${esc(f.path)}" type="button">
			<span>${esc(f.path)}</span>
			<span class="muted">${fmtBytes(f.size)}</span>
		</button>`,
		)
		.join("")

	return `
		<div class="section-header">
			<div>
				<h2>Immutable Snapshots &amp; Files</h2>
				<p class="subtitle">Every snapshot is a deterministic ZIP archive addressed by its full SHA-256 digest.</p>
			</div>
			<div class="btn-row">
				<a class="btn" href="${repoBase(`/snapshots/${state.selectedRevision || "latest"}/download`)}" download>Download ZIP</a>
				<button class="btn btn-primary" id="btnNewSnapshot" type="button">+ Publish Snapshot</button>
			</div>
		</div>

		<div class="card mb-3">
			<div class="table-wrap">
				<table class="data-table">
					<thead><tr><th>Revision (SHA-256)</th><th>Source</th><th>Files</th><th>Size</th><th>Created</th><th>Action</th></tr></thead>
					<tbody>
						${state.snapshots
							.map(
								(s) => `
							<tr>
								<td class="mono">${shortSha(s.revision)}… ${s.revision === state.snapshots[0]?.revision ? `<span class="badge badge-blue">latest</span>` : ""}</td>
								<td><span class="badge badge-muted mono">${esc(s.source)}</span>${s.pullRequestNumber ? ` PR #${s.pullRequestNumber}` : ""}</td>
								<td>${s.fileCount}</td>
								<td>${fmtBytes(s.archiveBytes)}</td>
								<td class="muted">${fmtTime(s.createdAt)}</td>
								<td>
									<button class="btn btn-sm ${s.revision === state.selectedRevision ? "btn-primary" : ""}" data-select-snap="${esc(s.revision)}" type="button">Browse</button>
								</td>
							</tr>`,
							)
							.join("")}
					</tbody>
				</table>
			</div>
		</div>

		<div class="split-pane">
			<div class="card">
				<div class="card-title">Files in <code class="mono">${shortSha(state.selectedRevision)}</code></div>
				<div class="list-stack mt-2">${filesHtml || `<div class="muted small">No files</div>`}</div>
			</div>
			<div class="card">
				<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
					<strong class="mono">${esc(state.selectedFile || "Select a file")}</strong>
					${state.selectedFileData ? `<span class="muted small mono">SHA-256: ${shortSha(state.selectedFileData.sha256)} · ${fmtBytes(state.selectedFileData.size)}</span>` : ""}
				</div>
				<pre class="code-view">${esc(state.selectedFileData?.content || "Select a file on the left to inspect its exact snapshot contents.")}</pre>
			</div>
		</div>
	`
}

function renderIssues() {
	const filtered = state.issues.filter((i) => state.issueFilter === "all" || i.state === state.issueFilter)
	const selected = state.issues.find((i) => i.number === state.selectedIssue) || filtered[0] || null

	return `
		<div class="section-header">
			<div>
				<h2>Issues &amp; Discussions</h2>
				<p class="subtitle">Append-style collaboration records with deterministic numbering and label validation.</p>
			</div>
			<div class="btn-row">
				<button class="btn btn-sm ${state.issueFilter === "all" ? "btn-primary" : ""}" data-issue-filter="all" type="button">All (${state.issues.length})</button>
				<button class="btn btn-sm ${state.issueFilter === "open" ? "btn-primary" : ""}" data-issue-filter="open" type="button">Open</button>
				<button class="btn btn-sm ${state.issueFilter === "closed" ? "btn-primary" : ""}" data-issue-filter="closed" type="button">Closed</button>
				<button class="btn btn-primary" id="btnNewIssue" type="button">+ New Issue</button>
			</div>
		</div>

		<div class="split-pane">
			<div class="list-stack">
				${filtered
					.map(
						(i) => `
					<div class="card card-compact card-clickable ${selected?.number === i.number ? "card-selected" : ""}" data-select-issue="${i.number}">
						<div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
							<span class="mono muted">#${i.number}</span>
							${statusBadge(i.state)}
						</div>
						<div style="font-weight:600; margin-top:4px;">${esc(i.title)}</div>
						<div class="btn-row mt-2">
							${i.labels.map((l) => `<span class="badge badge-purple">${esc(l)}</span>`).join("")}
							<span class="small muted">${i.comments.length} comment(s)</span>
						</div>
					</div>`,
					)
					.join("") || `<div class="empty-state">No issues match filter.</div>`}
			</div>

			<div class="card">
				${
					selected
						? `
					<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px;">
						<div>
							<h3 style="margin:0 0 6px 0;">#${selected.number} ${esc(selected.title)}</h3>
							<div class="btn-row">${statusBadge(selected.state)} ${selected.labels.map((l) => `<span class="badge badge-purple">${esc(l)}</span>`).join("")} <span class="small muted">by ${esc(selected.authorName)} · ${fmtTime(selected.createdAt)}</span></div>
						</div>
						<button class="btn btn-sm" id="btnToggleIssueState" data-issue="${selected.number}" data-next="${selected.state === "open" ? "closed" : "open"}" type="button">
							${selected.state === "open" ? "Close Issue" : "Reopen Issue"}
						</button>
					</div>
					<div class="comment-box mt-3">${esc(selected.body)}</div>
					<div class="list-stack mt-3">
						${selected.comments
							.map(
								(c) => `
							<div class="comment-box">
								<div class="comment-meta"><strong>${esc(c.authorName)}</strong><span>${fmtTime(c.createdAt)}</span></div>
								<div>${esc(c.body)}</div>
							</div>`,
							)
							.join("")}
					</div>
					<div class="field mt-3">
						<label for="commentInput">Add comment</label>
						<textarea id="commentInput" style="min-height:70px;" placeholder="Write a reply..."></textarea>
					</div>
					<button class="btn btn-primary btn-sm" id="btnPostComment" data-issue="${selected.number}" type="button">Post Comment</button>
				`
						: `<div class="empty-state">Select an issue to view details.</div>`
				}
			</div>
		</div>
	`
}

function renderDiffCard(change) {
	if (change.binary) {
		return `<div class="diff-card"><div class="diff-head"><span>${esc(change.path)}</span><span class="badge badge-muted">binary ${change.status}</span></div></div>`
	}
	const rows = change.hunks
		.map(
			(h) => `
		<tr class="diff-hunk"><td colspan="3">${esc(h.header)}</td></tr>
		${h.lines
			.map(
				(l) => `
			<tr class="${l.type === "add" ? "diff-add" : l.type === "del" ? "diff-del" : ""}">
				<td class="diff-ln">${l.oldLine ?? ""}</td>
				<td class="diff-ln">${l.newLine ?? ""}</td>
				<td class="diff-code">${l.type === "add" ? "+" : l.type === "del" ? "-" : " "} ${esc(l.text)}</td>
			</tr>`,
			)
			.join("")}`,
		)
		.join("")

	return `
		<div class="diff-card">
			<div class="diff-head">
				<span>${esc(change.path)} <span class="badge badge-muted">${esc(change.status)}</span></span>
				<span><span style="color:var(--green);">+${change.additions}</span> <span style="color:var(--red);">-${change.deletions}</span></span>
			</div>
			<table class="diff-table"><tbody>${rows}</tbody></table>
		</div>`
}

function renderPulls() {
	const selected = state.pulls.find((p) => p.number === state.selectedPull) || state.pulls[0] || null
	const diff = state.selectedPullDiff

	return `
		<div class="section-header">
			<div>
				<h2>Pull Requests (Snapshot CAS Merge)</h2>
				<p class="subtitle">Proposals bind their creation-time base SHA-256. Stale PRs are rejected with HTTP 409 — never fake-rebased.</p>
			</div>
		</div>

		<div class="split-pane">
			<div class="list-stack">
				${state.pulls
					.map(
						(p) => `
					<div class="card card-compact card-clickable ${selected?.number === p.number ? "card-selected" : ""}" data-select-pull="${p.number}">
						<div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
							<span class="mono muted">PR #${p.number}</span>
							<div class="btn-row">
								${p.state === "open" && !p.baseIsCurrent ? `<span class="badge badge-amber">Stale Base</span>` : ""}
								${p.reviewValid ? `<span class="badge badge-green">Reviewed</span>` : ""}
								${statusBadge(p.state)}
							</div>
						</div>
						<div style="font-weight:600; margin-top:4px;">${esc(p.title)}</div>
						<div class="small muted mt-2 mono">base: ${shortSha(p.baseRevision)} → ${shortSha(p.proposalRevision)}</div>
						<div class="small muted mt-2">${p.stats.filesChanged} file(s) · <span style="color:var(--green);">+${p.stats.additions}</span> <span style="color:var(--red);">-${p.stats.deletions}</span></div>
					</div>`,
					)
					.join("") || `<div class="empty-state">No pull requests yet.</div>`}
			</div>

			<div class="card">
				${
					selected
						? `
					<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
						<div>
							<h3 style="margin:0 0 6px 0;">PR #${selected.number}: ${esc(selected.title)}</h3>
							<div class="btn-row">
								${statusBadge(selected.state)}
								${selected.baseIsCurrent ? `<span class="badge badge-green">Base Current</span>` : `<span class="badge badge-amber">Stale Base (CAS Blocked)</span>`}
								${selected.reviewValid ? `<span class="badge badge-green">Approved by ${esc(selected.reviewedBy)}</span>` : `<span class="badge badge-muted">Needs Independent Review</span>`}
							</div>
						</div>
						${
							selected.state === "open"
								? `<div class="btn-row">
									<button class="btn btn-sm" id="btnReviewPr" data-pr="${selected.number}" type="button">Approve (Reviewer)</button>
									<button class="btn btn-sm btn-primary" id="btnMergePr" data-pr="${selected.number}" type="button">${selected.baseIsCurrent ? "Merge Snapshot" : "Test Stale Merge (409)"}</button>
								</div>`
								: ""
						}
					</div>
					${selected.staleReason ? `<div class="alert alert-warn mt-3"><strong>Compare-and-Swap Protection:</strong> ${esc(selected.staleReason)}</div>` : ""}
					<p class="small muted mt-2">${esc(selected.body)}</p>
					<div class="small mono muted mt-2">
						PR Base: <code>${shortSha(selected.baseRevision)}</code> · Repo Latest: <code>${shortSha(selected.currentBaseRevision)}</code> · Proposal: <code>${shortSha(selected.proposalRevision)}</code>
					</div>
					${
						diff?.changes?.length
							? diff.changes.map(renderDiffCard).join("")
							: `<div class="empty-state mt-3">Computing current-base diff…</div>`
					}
				`
						: `<div class="empty-state">Select a pull request to inspect its diff.</div>`
				}
			</div>
		</div>
	`
}

function renderCi() {
	const selectedRun = state.runs.find((r) => r.id === state.selectedRunId) || state.runs[0] || null
	return `
		<div class="section-header">
			<div>
				<h2>External CI/CD Runs &amp; Workflows</h2>
				<p class="subtitle">Harbur stays stateless: signed HMAC dispatches execute in a separate runner process and return logs, artifacts &amp; releases.</p>
			</div>
			<div class="btn-row">
				<button class="btn btn-success" id="btnRunPass" type="button">▶ Run Passing Build</button>
				<button class="btn btn-danger" id="btnRunFail" type="button">▶ Run Failing Lint</button>
			</div>
		</div>

		<div class="grid-2 mb-3">
			${state.workflows
				.map(
					(w) => `
				<div class="card card-compact">
					<div style="display:flex; justify-content:space-between; align-items:center;">
						<strong>${esc(w.name)}</strong>
						<span class="badge badge-blue mono">${esc(w.path)}</span>
					</div>
					<div class="small muted mt-2">Triggers: ${w.triggers.map((t) => `<span class="badge badge-muted mono">${esc(t)}</span>`).join(" ")}</div>
					<div class="btn-row mt-2">
						${w.publishesArtifacts ? `<span class="badge badge-purple">Artifacts</span>` : ""}
						${w.publishesRelease ? `<span class="badge badge-green">Auto-Release</span>` : ""}
					</div>
				</div>`,
				)
				.join("")}
		</div>

		<div class="split-pane">
			<div class="list-stack">
				${state.runs
					.map(
						(r) => `
					<div class="card card-compact card-clickable ${selectedRun?.id === r.id ? "card-selected" : ""}" data-select-run="${esc(r.id)}">
						<div style="display:flex; justify-content:space-between; align-items:center;">
							<span class="mono small">${esc(r.id)}</span>
							${statusBadge(r.status)}
						</div>
						<div style="font-weight:600; margin-top:4px;">${esc(r.workflowName)}</div>
						<div class="small muted mt-2 mono">rev: ${shortSha(r.revision)} · ${r.durationMs ? `${r.durationMs}ms` : r.status}</div>
						${r.artifacts.length ? `<div class="small mt-2"><span class="badge badge-purple">${r.artifacts.length} artifact(s)</span> ${r.releaseTag ? `<span class="badge badge-green">${esc(r.releaseTag)}</span>` : ""}</div>` : ""}
					</div>`,
					)
					.join("") || `<div class="empty-state">No CI runs yet. Click <strong>Run Passing Build</strong> above to dispatch to the external runner!</div>`}
			</div>

			<div class="card">
				${
					selectedRun
						? `
					<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
						<div>
							<h3 style="margin:0 0 6px 0;">${esc(selectedRun.workflowName)} ${statusBadge(selectedRun.status)}</h3>
							<div class="small muted mono">Run ${esc(selectedRun.id)} · Snapshot ${shortSha(selectedRun.revision)} · Attempt #${selectedRun.attempt || 1}</div>
						</div>
						${
							selectedRun.status === "failure" || selectedRun.status === "provider_unavailable"
								? `<button class="btn btn-sm btn-primary" id="btnRetryRun" data-run="${esc(selectedRun.id)}" type="button">↻ Retry Same Snapshot</button>`
								: ""
						}
					</div>
					${selectedRun.error ? `<div class="alert alert-err mt-3">${esc(selectedRun.error)}</div>` : ""}
					${
						selectedRun.steps.length
							? `<div class="step-bar">${selectedRun.steps
									.map((s) => `<span class="step-chip ${esc(s.status)}">${s.status === "success" ? "✓" : "✕"} ${esc(s.name)} <span class="muted">${s.durationMs}ms</span></span>`)
									.join("")}</div>`
							: ""
					}
					<div class="log-console mt-2">
						${selectedRun.logs
							.map((l) => `<div class="${l.level === "error" ? "log-err" : l.level === "warn" ? "log-warn" : l.message.includes("✓") ? "log-ok" : ""}">[${esc(l.stream)}] ${esc(l.message)}</div>`)
							.join("")}
					</div>
					${
						selectedRun.artifacts.length
							? `<div class="mt-3">
								<strong class="small">Verified Downloadable Artifacts</strong>
								<div class="btn-row mt-2">
									${selectedRun.artifacts
										.map(
											(a) => `<a class="btn btn-sm btn-success" href="/api/v2/artifacts/${encodeURIComponent(a.id)}/download" download>↓ ${esc(a.name)} (${fmtBytes(a.sizeBytes)})</a>`,
										)
										.join("")}
								</div>
							</div>`
							: ""
					}
				`
						: `<div class="empty-state">Dispatch a workflow to watch live HMAC-signed callbacks stream from the external runner.</div>`
				}
			</div>
		</div>
	`
}

function renderReleases() {
	return `
		<div class="section-header">
			<div>
				<h2>Releases &amp; Verified Artifacts</h2>
				<p class="subtitle">Both workflow-triggered and manual releases bound permanently to immutable SHA-256 snapshot archives.</p>
			</div>
			<button class="btn btn-primary" id="btnNewRelease" type="button">+ Publish Manual Release</button>
		</div>
		<div class="list-stack">
			${state.releases
				.map(
					(rel) => `
				<div class="card">
					<div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
						<div class="btn-row">
							<strong style="font-size:16px;" class="mono">${esc(rel.tag)}</strong>
							<span>${esc(rel.title)}</span>
							<span class="badge ${rel.source === "workflow" ? "badge-purple" : "badge-blue"}">${esc(rel.source)}</span>
						</div>
						<span class="small muted">${esc(rel.publishedBy)} · ${fmtTime(rel.publishedAt)}</span>
					</div>
					<p class="small muted mt-2">${esc(rel.notes)}</p>
					<div class="btn-row mt-2">
						<a class="btn btn-sm" href="${repoBase(`/snapshots/${rel.revision}/download`)}" download>↓ Source ZIP (${shortSha(rel.revision)})</a>
						${rel.artifacts
							.map(
								(a) => `<a class="btn btn-sm btn-success" href="/api/v2/artifacts/${encodeURIComponent(a.id)}/download" download>↓ ${esc(a.name)}</a>`,
							)
							.join("")}
					</div>
				</div>`,
				)
				.join("") || `<div class="empty-state">No releases published yet.</div>`}
		</div>
	`
}

function renderSecurity() {
	const members = state.repoDetail?.members || []
	return `
		<div class="section-header">
			<div>
				<h2>Teams, Scoped Tokens &amp; Audit Log</h2>
				<p class="subtitle">Least-privilege RBAC tokens stored strictly as SHA-256 digests. Sensitive actions are logged immutably.</p>
			</div>
			<button class="btn btn-primary" id="btnNewToken" type="button">+ Issue Scoped Token</button>
		</div>

		<div class="grid-2">
			<div class="card">
				<h3 class="card-title">Repository Team Roles</h3>
				<div class="table-wrap mt-2">
					<table class="data-table">
						<thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
						<tbody>
							${members.map((m) => `<tr><td>${esc(m.name)}</td><td class="mono small">${esc(m.email)}</td><td><span class="badge badge-blue">${esc(m.role)}</span></td></tr>`).join("")}
						</tbody>
					</table>
				</div>
			</div>

			<div class="card">
				<h3 class="card-title">Scoped API Tokens (SHA-256 Digests Only)</h3>
				<div class="list-stack mt-2">
					${state.tokens
						.map(
							(t) => `
						<div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; background:var(--bg); border-radius:7px;">
							<div>
								<strong>${esc(t.name)}</strong> <span class="badge badge-purple">${esc(t.role)}</span>
								<div class="small mono muted">${esc(t.prefix)}… · ${t.scopes.length} scopes</div>
							</div>
							${t.revokedAt ? `<span class="badge badge-red">Revoked</span>` : `<button class="btn btn-sm btn-danger" data-revoke-token="${esc(t.id)}" type="button">Revoke</button>`}
						</div>`,
						)
						.join("")}
				</div>
			</div>
		</div>

		<div class="card mt-3">
			<h3 class="card-title">Immutable Audit Log</h3>
			<div class="table-wrap mt-2">
				<table class="data-table">
					<thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
					<tbody>
						${state.audit
							.slice(0, 25)
							.map(
								(a) => `
							<tr>
								<td class="muted small">${fmtTime(a.at)}</td>
								<td>${esc(a.actor)}</td>
								<td><span class="badge badge-muted mono">${esc(a.action)}</span></td>
								<td class="mono small">${esc(a.target)}</td>
								<td class="mono small muted">${esc(JSON.stringify(a.metadata || {}))}</td>
							</tr>`,
							)
							.join("")}
					</tbody>
				</table>
			</div>
		</div>
	`
}

function renderIntegrations() {
	const cat = state.catalog
	if (!cat) return `<div class="empty-state">Loading catalog…</div>`

	return `
		<div class="section-header">
			<div>
				<h2>Cloud, Storage, CI Providers &amp; Remote MCP</h2>
				<p class="subtitle">Honest compatibility &amp; cost evaluations — zero fake platform approvals or unsupported claims.</p>
			</div>
			<div class="btn-row">
				<button class="btn" id="btnMcpList" type="button">Test MCP: tools/list</button>
				<button class="btn btn-primary" id="btnMcpGate" type="button">Test MCP: Confirmation Gate</button>
			</div>
		</div>

		${state.mcpOutput ? `<div class="card mb-3"><div class="card-title">Live Remote MCP Response (<code class="mono">POST /api/v2/mcp</code>)</div><pre class="code-view" style="max-height:220px;">${esc(JSON.stringify(state.mcpOutput, null, 2))}</pre></div>` : ""}

		<div class="card mb-3">
			<h3 class="card-title">CI/CD Provider Evaluation</h3>
			<div class="table-wrap mt-2">
				<table class="data-table">
					<thead><tr><th>Provider</th><th>Kind</th><th>Outbound-Only</th><th>Workflow Format</th><th>Free Tier</th><th>Status</th></tr></thead>
					<tbody>
						${cat.ciProviders
							.map(
								(p) => `
							<tr>
								<td><strong>${esc(p.name)}</strong></td>
								<td><span class="badge badge-muted">${esc(p.kind)}</span></td>
								<td>${p.outboundOnly ? `<span class="badge badge-green">Yes</span>` : `<span class="badge badge-amber">No</span>`}</td>
								<td class="mono small">${esc(p.workflowFormat)}</td>
								<td class="small">${esc(p.freeTier)}</td>
								<td>${p.testedInPrototype ? `<span class="badge badge-green">Live Tested</span>` : `<span class="badge badge-blue">Evaluated</span>`}</td>
							</tr>`,
							)
							.join("")}
					</tbody>
				</table>
			</div>
		</div>

		<div class="grid-2">
			<div class="card">
				<h3 class="card-title">Cloud &amp; Serverless Targets</h3>
				<div class="table-wrap mt-2">
					<table class="data-table">
						<thead><tr><th>Provider</th><th>Role</th><th>Fit</th><th>Free Tier</th></tr></thead>
						<tbody>
							${cat.cloudProviders
								.map(
									(c) => `
								<tr>
									<td><strong>${esc(c.provider)}</strong></td>
									<td class="small">${esc(c.role)}</td>
									<td><span class="badge ${c.fit === "Recommended" ? "badge-green" : "badge-blue"}">${esc(c.fit)}</span></td>
									<td class="small muted">${esc(c.freeTier)}</td>
								</tr>`,
								)
								.join("")}
						</tbody>
					</table>
				</div>
			</div>

			<div class="card">
				<h3 class="card-title">Storage &amp; Auth Decisions</h3>
				<div class="alert alert-ok mt-2">
					<strong>Active Storage:</strong> <code class="mono">${esc(cat.storageAdapters.active)}</code><br/>
					Google Drive remains default (with root query fix <code class="mono">'root' in parents</code>). S3-compatible adapter (R2/MinIO/B2/S3) is ready as an optional interface.
				</div>
				<div class="alert alert-info" style="margin-bottom:0;">
					<strong>Better Auth Evaluation:</strong> ${esc(cat.authEvaluation.recommendation)}<br/>
					<span class="small">${esc(cat.authEvaluation.reason)}</span>
				</div>
			</div>
		</div>
	`
}

function renderSearchResults() {
	const sr = state.searchResults
	return `
		<div class="section-header">
			<div>
				<h2>Search results for “${esc(sr.query)}”</h2>
				<p class="subtitle">Matches visible repositories, issues, pull requests, and verified releases.</p>
			</div>
			<button class="btn btn-sm" id="btnClearSearch" type="button">Clear search</button>
		</div>
		<div class="grid-2">
			<div class="card">
				<h3 class="card-title">Repositories (${sr.repositories.length})</h3>
				${sr.repositories.map((r) => `<div class="small mono mt-2">• ${esc(r.id)} (${esc(r.visibility)})</div>`).join("") || `<div class="small muted mt-2">None</div>`}
			</div>
			<div class="card">
				<h3 class="card-title">Issues (${sr.issues.length}) &amp; PRs (${sr.pulls.length})</h3>
				${sr.issues.map((i) => `<div class="small mt-2">Issue #${i.number}: ${esc(i.title)}</div>`).join("")}
				${sr.pulls.map((p) => `<div class="small mt-2">PR #${p.number}: ${esc(p.title)}</div>`).join("")}
				${!sr.issues.length && !sr.pulls.length ? `<div class="small muted mt-2">None</div>` : ""}
			</div>
		</div>
	`
}

function render() {
	const root = document.getElementById("viewRoot")
	if (state.searchResults) {
		root.innerHTML = renderSearchResults()
	} else {
		switch (state.tab) {
			case "overview": root.innerHTML = renderOverview(); break
			case "snapshots": root.innerHTML = renderSnapshots(); break
			case "issues": root.innerHTML = renderIssues(); break
			case "pulls": root.innerHTML = renderPulls(); break
			case "ci": root.innerHTML = renderCi(); break
			case "releases": root.innerHTML = renderReleases(); break
			case "security": root.innerHTML = renderSecurity(); break
			case "integrations": root.innerHTML = renderIntegrations(); break
		}
	}
	bindViewEvents()
}

function bindViewEvents() {
	document.querySelectorAll("[data-select-repo]").forEach((el) => {
		el.addEventListener("click", async () => {
			state.activeRepoId = el.dataset.selectRepo
			state.selectedRevision = null
			state.selectedFile = null
			state.selectedIssue = null
			state.selectedPull = null
			state.selectedRunId = null
			document.getElementById("repoSelect").value = state.activeRepoId
			await loadRepoData()
		})
	})

	document.querySelectorAll("[data-goto-tab]").forEach((el) => {
		el.addEventListener("click", () => switchTab(el.dataset.gotoTab))
	})

	document.querySelectorAll("[data-select-snap]").forEach((el) => {
		el.addEventListener("click", async () => {
			state.selectedRevision = el.dataset.selectSnap
			state.selectedFile = null
			await loadRepoData()
		})
	})

	document.querySelectorAll("[data-select-file]").forEach((el) => {
		el.addEventListener("click", async () => {
			state.selectedFile = el.dataset.selectFile
			state.selectedFileData = await api(
				repoBase(`/snapshots/${encodeURIComponent(state.selectedRevision)}/file?path=${encodeURIComponent(state.selectedFile)}`),
			)
			render()
		})
	})

	document.querySelectorAll("[data-issue-filter]").forEach((el) => {
		el.addEventListener("click", () => {
			state.issueFilter = el.dataset.issueFilter
			render()
		})
	})
	document.querySelectorAll("[data-select-issue]").forEach((el) => {
		el.addEventListener("click", () => {
			state.selectedIssue = Number(el.dataset.selectIssue)
			render()
		})
	})

	document.querySelectorAll("[data-select-pull]").forEach((el) => {
		el.addEventListener("click", async () => {
			state.selectedPull = Number(el.dataset.selectPull)
			state.selectedPullDiff = await api(repoBase(`/pulls/${state.selectedPull}/diff`)).catch(() => null)
			render()
		})
	})

	document.querySelectorAll("[data-select-run]").forEach((el) => {
		el.addEventListener("click", () => {
			state.selectedRunId = el.dataset.selectRun
			render()
		})
	})

	document.getElementById("btnQuickCi")?.addEventListener("click", () => switchTab("ci"))
	document.getElementById("btnClearSearch")?.addEventListener("click", () => {
		state.searchResults = null
		document.getElementById("globalSearch").value = ""
		render()
	})

	// New Issue modal
	document.getElementById("btnNewIssue")?.addEventListener("click", () => {
		openModal(
			"Create Issue",
			`<div class="field"><label>Title</label><input id="mIssueTitle" placeholder="Describe the bug or idea" /></div>
			 <div class="field"><label>Description</label><textarea id="mIssueBody" placeholder="Steps to reproduce or proposal details"></textarea></div>
			 <div class="field"><label>Label</label><select id="mIssueLabel"><option value="bug">bug</option><option value="enhancement">enhancement</option><option value="ci">ci</option><option value="docs">docs</option><option value="security">security</option></select></div>
			 <button class="btn btn-primary" id="mIssueSubmit" type="button">Create Issue</button>`,
		)
		document.getElementById("mIssueSubmit").addEventListener("click", async () => {
			try {
				const res = await api(repoBase("/issues"), {
					method: "POST",
					body: {
						title: document.getElementById("mIssueTitle").value,
						body: document.getElementById("mIssueBody").value,
						labels: [document.getElementById("mIssueLabel").value],
					},
				})
				state.selectedIssue = res.issue.number
				closeModal()
				toast(`Created issue #${res.issue.number}`, "ok")
				await loadRepoData()
			} catch (e) { toast(e.message, "err") }
		})
	})

	document.getElementById("btnPostComment")?.addEventListener("click", async (e) => {
		const num = e.currentTarget.dataset.issue
		const body = document.getElementById("commentInput").value.trim()
		if (!body) return
		try {
			await api(repoBase(`/issues/${num}/comments`), { method: "POST", body: { body } })
			toast("Comment posted", "ok")
			await loadRepoData()
		} catch (err) { toast(err.message, "err") }
	})

	document.getElementById("btnToggleIssueState")?.addEventListener("click", async (e) => {
		const { issue, next } = e.currentTarget.dataset
		try {
			await api(repoBase(`/issues/${issue}`), { method: "PATCH", body: { state: next } })
			toast(`Issue #${issue} marked ${next}`, "ok")
			await loadRepoData()
		} catch (err) { toast(err.message, "err") }
	})

	// PR Review & Merge
	document.getElementById("btnReviewPr")?.addEventListener("click", async (e) => {
		const prNum = e.currentTarget.dataset.pr
		const prev = state.activeToken
		state.activeToken = REVIEWER_DEMO_TOKEN
		try {
			await api(repoBase(`/pulls/${prNum}/review`), {
				method: "POST",
				body: { decision: "approve", comment: "Artifact-bound review confirmed against current base snapshot." },
			})
			toast(`PR #${prNum} approved by independent reviewer`, "ok")
		} catch (err) {
			toast(err.message, "err")
		} finally {
			state.activeToken = prev
			await loadRepoData()
		}
	})

	document.getElementById("btnMergePr")?.addEventListener("click", async (e) => {
		const prNum = e.currentTarget.dataset.pr
		try {
			const res = await api(repoBase(`/pulls/${prNum}/merge`), { method: "POST" })
			toast(`Merged PR #${prNum} → snapshot ${shortSha(res.snapshot.revision)}`, "ok")
			state.selectedRevision = res.snapshot.revision
			await loadRepoData()
		} catch (err) {
			toast(`Blocked (${err.status}): ${err.message}`, "err")
		}
	})

	// CI Dispatch (Passing / Failing / Retry)
	const triggerCi = async (workflowPath, mode, label) => {
		try {
			const res = await api(repoBase("/ci/dispatch"), {
				method: "POST",
				body: { workflowPath, mode },
			})
			state.selectedRunId = res.run.id
			toast(`Dispatched ${label} (${res.run.id})`, "ok")
			await loadRepoData()
			// Poll briefly until external runner finishes callback
			clearInterval(state.pollTimer)
			let attempts = 0
			state.pollTimer = setInterval(async () => {
				attempts++
				const latest = await api(repoBase("/ci/runs")).catch(() => null)
				if (latest?.runs) {
					state.runs = latest.runs
					const current = state.runs.find((r) => r.id === state.selectedRunId)
					updateTabCounts()
					if (current && !["queued", "running"].includes(current.status)) {
						clearInterval(state.pollTimer)
						await loadRepoData()
						toast(`Run ${current.id} finished: ${current.status}`, current.status === "success" ? "ok" : "err")
					} else {
						render()
					}
				}
				if (attempts > 15) clearInterval(state.pollTimer)
			}, 450)
		} catch (err) { toast(err.message, "err") }
	}

	document.getElementById("btnRunPass")?.addEventListener("click", () =>
		triggerCi(".github/workflows/build-and-release.yml", "force-pass", "Build, Test & Release"),
	)
	document.getElementById("btnRunFail")?.addEventListener("click", () =>
		triggerCi(".github/workflows/strict-lint.yml", "force-fail", "Strict Lint"),
	)
	document.getElementById("btnRetryRun")?.addEventListener("click", async (e) => {
		try {
			const res = await api(repoBase(`/ci/runs/${encodeURIComponent(e.currentTarget.dataset.run)}/retry`), { method: "POST" })
			state.selectedRunId = res.run.id
			toast(`Retried run as ${res.run.id}`, "ok")
			await loadRepoData()
			setTimeout(() => loadRepoData(), 700)
		} catch (err) { toast(err.message, "err") }
	})

	// New Snapshot
	document.getElementById("btnNewSnapshot")?.addEventListener("click", () => {
		openModal(
			"Publish Snapshot Revision",
			`<div class="field"><label>File Path</label><input id="mSnapPath" value="CHANGELOG.md" /></div>
			 <div class="field"><label>File Content</label><textarea id="mSnapContent">## Unreleased\n- Published immutable snapshot from Harbur v2 UI.\n</textarea></div>
			 <button class="btn btn-primary" id="mSnapSubmit" type="button">Publish Snapshot</button>`,
		)
		document.getElementById("mSnapSubmit").addEventListener("click", async () => {
			try {
				const files = [{ path: document.getElementById("mSnapPath").value, content: document.getElementById("mSnapContent").value }]
				const res = await api(repoBase("/snapshots"), { method: "POST", body: { files } })
				state.selectedRevision = res.snapshot.revision
				closeModal()
				toast(`Published snapshot ${shortSha(res.snapshot.revision)}`, "ok")
				await loadRepoData()
			} catch (err) { toast(err.message, "err") }
		})
	})

	// New Release
	document.getElementById("btnNewRelease")?.addEventListener("click", () => {
		openModal(
			"Publish Manual Release",
			`<div class="field"><label>Tag</label><input id="mRelTag" value="v1.1.0" /></div>
			 <div class="field"><label>Title</label><input id="mRelTitle" value="Production Collaboration Milestone" /></div>
			 <div class="field"><label>Notes</label><textarea id="mRelNotes">Release pinned to latest immutable SHA-256 snapshot.</textarea></div>
			 <button class="btn btn-primary" id="mRelSubmit" type="button">Publish Release</button>`,
		)
		document.getElementById("mRelSubmit").addEventListener("click", async () => {
			try {
				const res = await api(repoBase("/releases"), {
					method: "POST",
					body: {
						tag: document.getElementById("mRelTag").value,
						title: document.getElementById("mRelTitle").value,
						notes: document.getElementById("mRelNotes").value,
					},
				})
				closeModal()
				toast(`Published release ${res.release.tag}`, "ok")
				await loadRepoData()
			} catch (err) { toast(err.message, "err") }
		})
	})

	// New Scoped Token
	document.getElementById("btnNewToken")?.addEventListener("click", () => {
		openModal(
			"Issue Scoped Bearer Token",
			`<div class="field"><label>Token Label</label><input id="mTokName" placeholder="CI Bridge / MCP Connector" /></div>
			 <div class="field"><label>Role</label><select id="mTokRole"><option value="viewer">viewer (read-only)</option><option value="contributor">contributor</option><option value="triage">triage</option><option value="merge">merge</option></select></div>
			 <button class="btn btn-primary" id="mTokSubmit" type="button">Create Token</button>`,
		)
		document.getElementById("mTokSubmit").addEventListener("click", async () => {
			try {
				const res = await api("/api/v2/tokens", {
					method: "POST",
					body: { name: document.getElementById("mTokName").value, role: document.getElementById("mTokRole").value },
				})
				openModal(
					"Token Created (Shown Once)",
					`<div class="alert alert-warn">Harbur stores only the SHA-256 digest of this token. Copy it now if needed:</div>
					 <pre class="code-view">${esc(res.token)}</pre>`,
				)
				toast("Scoped token issued", "ok")
				await loadRepoData()
			} catch (err) { toast(err.message, "err") }
		})
	})

	document.querySelectorAll("[data-revoke-token]").forEach((el) => {
		el.addEventListener("click", async () => {
			try {
				await api(`/api/v2/tokens/${encodeURIComponent(el.dataset.revokeToken)}`, { method: "DELETE" })
				toast("Token revoked", "ok")
				await loadRepoData()
			} catch (err) { toast(err.message, "err") }
		})
	})

	// Remote MCP interactive checks
	document.getElementById("btnMcpList")?.addEventListener("click", async () => {
		state.mcpOutput = await api("/api/v2/mcp", { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } })
		toast("Fetched Remote MCP tool manifest", "ok")
		render()
	})
	document.getElementById("btnMcpGate")?.addEventListener("click", async () => {
		state.mcpOutput = await api("/api/v2/mcp", {
			method: "POST",
			body: {
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "merge_pull_request", arguments: { owner: "harbur-demo", repo: "web-toolkit", number: 2, confirmed: false } },
			},
		})
		toast("MCP safety gate blocked unconfirmed write!", "ok")
		render()
	})
}

// Global shell listeners
document.querySelectorAll(".tab").forEach((btn) => {
	btn.addEventListener("click", () => switchTab(btn.dataset.tab))
})
document.getElementById("btnHome").addEventListener("click", () => switchTab("overview"))
document.getElementById("repoSelect").addEventListener("change", async (e) => {
	state.activeRepoId = e.target.value
	state.selectedRevision = null
	state.selectedFile = null
	await loadRepoData()
})
document.getElementById("modalClose").addEventListener("click", closeModal)
document.getElementById("modalBackdrop").addEventListener("click", (e) => {
	if (e.target.id === "modalBackdrop") closeModal()
})
document.getElementById("themeToggle").addEventListener("click", () => {
	const html = document.documentElement
	html.dataset.theme = html.dataset.theme === "dark" ? "light" : "dark"
})

let searchDebounce = null
document.getElementById("globalSearch").addEventListener("input", (e) => {
	clearTimeout(searchDebounce)
	const q = e.target.value.trim()
	if (!q) {
		state.searchResults = null
		render()
		return
	}
	searchDebounce = setTimeout(async () => {
		state.searchResults = await api(`/api/v2/search?q=${encodeURIComponent(q)}`)
		render()
	}, 180)
})

loadWorkspace().catch((err) => {
	document.getElementById("viewRoot").innerHTML = `<div class="alert alert-err">Failed to load workspace: ${esc(err.message)}</div>`
})
