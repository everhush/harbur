import { createZipBuffer } from "../src/core/zip.mjs"

export async function seedDemoData(store, runnerUrl = null) {
	if (Object.keys(store.state.repositories).length > 0) {
		return null
	}

	// Create deterministic synthetic demo tokens (safe, non-secret local dev values)
	const adminTok = await store.createToken({
		name: "Demo Admin Token",
		email: "anand@example.org",
		role: "admin",
		fixedToken: "harbur_demo_admin_local_only_0001",
	})
	const reviewerTok = await store.createToken({
		name: "Demo Reviewer Token",
		email: "rituraj@example.org",
		role: "merge",
		fixedToken: "harbur_demo_reviewer_local_only_0002",
	})
	const contribTok = await store.createToken({
		name: "Demo Contributor Token",
		email: "ashish@example.org",
		role: "contributor",
		fixedToken: "harbur_demo_contrib_local_only_0003",
	})

	const adminActor = { id: adminTok.metadata.id, name: "Anand", email: "anand@example.org", role: "admin", scopes: new Set(adminTok.metadata.scopes) }
	const reviewerActor = { id: reviewerTok.metadata.id, name: "Rituraj", email: "rituraj@example.org", role: "merge", scopes: new Set(reviewerTok.metadata.scopes) }
	const contribActor = { id: contribTok.metadata.id, name: "Ashish", email: "ashish@example.org", role: "contributor", scopes: new Set(contribTok.metadata.scopes) }

	const v1Files = [
		{
			path: "README.md",
			content: `# web-toolkit\n\nA lightweight browser utility kit managed with **Harbur** immutable ZIP snapshots.\n\n## Features\n- Zero-Git folder uploads\n- Immutable SHA-256 revisions\n- External CI/CD runner checks via \`.github/workflows/\`\n`,
		},
		{
			path: "src/index.mjs",
			content: `export function greet(name = "Harbur") {\n  return \`Hello, \${name}!\`\n}\n\nexport function cacheHeader(isTemporary) {\n  return isTemporary ? "public, max-age=31536000, immutable" : "private, no-store"\n}\n`,
		},
		{
			path: "src/drive-lookup.mjs",
			content: `export function buildFolderQuery(name) {\n  return \`mimeType = 'application/vnd.google-apps.folder' and name = '\${name}' and trashed = false\`\n}\n`,
		},
		{
			path: ".github/workflows/build-and-release.yml",
			content: `name: Build, Test & Release\non:\n  - snapshot\n  - workflow_dispatch\njobs:\n  verify:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Verify snapshot SHA-256\n        run: echo "Checking digest"\n      - name: Build & test bundle\n        run: npm test\n      - name: Upload artifacts\n        uses: actions/upload-artifact@v4\n      - name: Publish release\n        uses: softprops/action-gh-release@v2\n`,
		},
		{
			path: ".github/workflows/strict-lint.yml",
			content: `name: Strict Lint & Security Audit\non:\n  - pull_request\n  - workflow_dispatch\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Run static checks\n        run: node --check src/index.mjs\n`,
		},
	]

	await store.createRepo(adminActor, {
		owner: "harbur-demo",
		name: "web-toolkit",
		description: "Public snapshot repository with workflows, PR diffs, CI artifacts, and releases.",
		visibility: "public",
		files: v1Files,
		policy: { requiredStatusForMerge: "reviewed", issuesEnabled: true, prsEnabled: true, allowUserCloseOwnIssues: true },
	})

	// Add team members
	await store.upsertMember(adminActor, "harbur-demo", "web-toolkit", {
		email: "rituraj@example.org",
		memberName: "Rituraj",
		role: "merge",
	})
	await store.upsertMember(adminActor, "harbur-demo", "web-toolkit", {
		email: "ashish@example.org",
		memberName: "Ashish",
		role: "contributor",
	})

	// Register external CI connection
	await store.addCiConnection(adminActor, "harbur-demo", "web-toolkit", {
		provider: "webhook-external",
		label: "External Reference Runner (outbound-only HTTP)",
		endpointUrl: runnerUrl || "http://127.0.0.1:4320",
		enabled: true,
	})

	// Add a private repo to prove accurate visibility badges & scoping
	await store.createRepo(adminActor, {
		owner: "harbur-demo",
		name: "internal-ops",
		description: "Private team runbook & deployment metadata (requires scoped access).",
		visibility: "private",
		files: [
			{ path: "README.md", content: "# internal-ops\n\nPrivate repository visible only to authorized members.\n" },
			{ path: "runbook.md", content: "## Recovery checklist\n1. Verify backup Drive quota\n2. Retry failed CI runs on same SHA-256\n" },
		],
	})

	// Create issues
	const issue1 = await store.createIssue(contribActor, "harbur-demo", "web-toolkit", {
		title: "Avoid caching temporary 307 snapshot redirects as immutable",
		body: "Temporary Drive redirect links expire after 60 seconds. Serving `Cache-Control: public, max-age=31536000, immutable` breaks downstream CI fetchers.",
		labels: ["bug", "security"],
	})
	await store.commentOnIssue(reviewerActor, "harbur-demo", "web-toolkit", issue1.number, "Good catch! Confirmed — temporary redirects should always return `private, no-store`.")

	await store.createIssue(adminActor, "harbur-demo", "web-toolkit", {
		title: "Connect external Forgejo Runner for `.github/workflows/`",
		body: "Keep Harbur stateless. Dispatch signed snapshot events and collect status, logs, and downloadable artifacts over authenticated callbacks.",
		labels: ["enhancement", "ci"],
	})

	// Create PR #1 (built on v1 — will become STALE after v2 snapshot publishes, proving CAS protection!)
	const stalePrFiles = v1Files.map((f) =>
		f.path === "README.md"
			? { ...f, content: f.content + "\n## Contributor Notes\nDraft edit created against the older v1 snapshot.\n" }
			: f,
	)
	await store.createPullRequest(contribActor, "harbur-demo", "web-toolkit", {
		title: "docs: add contributor notes (stale-base demo)",
		body: "This PR was intentionally created before snapshot v2 landed to demonstrate Harbur's honest CAS stale-base rejection.",
		files: stalePrFiles,
	})

	// Publish snapshot v2 (fixes folder lookup) so PR #1 becomes stale
	const v2Files = v1Files.map((f) =>
		f.path === "src/drive-lookup.mjs"
			? {
					...f,
					content: `export function buildFolderQuery(name) {\n  // Scope lookup strictly to My Drive root to avoid matching nested folders\n  return \`mimeType = 'application/vnd.google-apps.folder' and name = '\${name}' and 'root' in parents and trashed = false\`\n}\n`,
			  }
			: f,
	)
	await store.publishSnapshot(adminActor, "harbur-demo", "web-toolkit", {
		zipBuffer: createZipBuffer(v2Files).buffer,
		source: "repository.synced",
	})

	// Create PR #2 (fresh against v2 — fixes temporary redirect Cache-Control!)
	const pr2Files = v2Files.map((f) =>
		f.path === "src/index.mjs"
			? {
					...f,
					content: `export function greet(name = "Harbur") {\n  return \`Hello, \${name}!\`\n}\n\nexport function cacheHeader(isTemporary) {\n  return isTemporary ? "private, no-store" : "public, max-age=3600"\n}\n`,
			  }
			: f,
	)
	const pr2 = await store.createPullRequest(contribActor, "harbur-demo", "web-toolkit", {
		title: "fix: return private, no-store for temporary snapshot redirects",
		body: "Resolves #1 by ensuring expiring snapshot redirect URLs are never cached by CDNs or proxies.",
		files: pr2Files,
	})

	// Seed an independent artifact-bound review on PR #2 so it's ready to merge in the live demo!
	await store.reviewPullRequest(reviewerActor, "harbur-demo", "web-toolkit", pr2.number, {
		decision: "approve",
		comment: "Verified diff against current base snapshot. Temporary redirect headers are now safe.",
	})

	// Seed a baseline manual release bound to v2 snapshot
	await store.createRelease(adminActor, "harbur-demo", "web-toolkit", {
		tag: "v1.0.0",
		title: "Initial Verified Snapshot Release",
		notes: "Baseline release tied directly to the immutable v2 SHA-256 snapshot archive.",
		revision: "latest",
	})

	return {
		adminToken: adminTok.token,
		reviewerToken: reviewerTok.token,
		contributorToken: contribTok.token,
	}
}
