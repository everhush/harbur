export const APP_NAME = "Harbur"
export const APP_VERSION = "2.0.0-prototype"
export const API_VERSION = "v2"

export const SCOPES = Object.freeze([
	"repo:read",
	"repo:write",
	"snapshot:read",
	"snapshot:write",
	"issue:read",
	"issue:write",
	"pr:read",
	"pr:write",
	"pr:review",
	"pr:merge",
	"ci:read",
	"ci:dispatch",
	"ci:callback",
	"artifact:read",
	"release:write",
	"team:manage",
	"audit:read",
	"mcp:use",
])

export const ROLE_SCOPES = Object.freeze({
	viewer: ["repo:read", "snapshot:read", "issue:read", "pr:read", "ci:read", "artifact:read"],
	contributor: [
		"repo:read",
		"snapshot:read",
		"issue:read",
		"issue:write",
		"pr:read",
		"pr:write",
		"ci:read",
		"artifact:read",
		"mcp:use",
	],
	triage: [
		"repo:read",
		"snapshot:read",
		"issue:read",
		"issue:write",
		"pr:read",
		"pr:write",
		"ci:read",
		"ci:dispatch",
		"artifact:read",
		"mcp:use",
	],
	merge: [
		"repo:read",
		"snapshot:read",
		"snapshot:write",
		"issue:read",
		"issue:write",
		"pr:read",
		"pr:write",
		"pr:review",
		"pr:merge",
		"ci:read",
		"ci:dispatch",
		"artifact:read",
		"release:write",
		"mcp:use",
	],
	settings: [...SCOPES.filter((s) => s !== "ci:callback")],
	admin: [...SCOPES],
})

export const LIMITS = Object.freeze({
	maxRepoNameLength: 100,
	maxOwnerLength: 64,
	maxTitleChars: 256,
	maxBodyChars: 100_000,
	maxFilesPerZip: 5_000,
	maxSingleFileBytes: 10 * 1024 * 1024,
	maxZipCompressedBytes: 50 * 1024 * 1024,
	maxZipExpandedBytes: 100 * 1024 * 1024,
	maxZipCompressionRatio: 100,
	maxCallbackSkewMs: 5 * 60 * 1000,
	maxDiffLinesPerFile: 1_500,
	appendCompactionThreshold: 5,
	downloadTicketTtlMs: 60 * 1000,
	maxRatePerWindow: 120,
	rateWindowMs: 60 * 1000,
	maxAuditEntries: 500,
	maxLogBytesPerRun: 512 * 1024,
	maxSearchLimit: 50,
})

export const BUILTIN_LABELS = Object.freeze([
	{ id: "bug", name: "bug", color: "#d73a49", description: "Something is broken" },
	{ id: "enhancement", name: "enhancement", color: "#2ea44f", description: "New feature or improvement" },
	{ id: "ci", name: "ci", color: "#8b5cf6", description: "CI/CD workflow or runner integration" },
	{ id: "security", name: "security", color: "#f59e0b", description: "Security or authorization topic" },
	{ id: "docs", name: "docs", color: "#0366d6", description: "Documentation and guides" },
	{ id: "question", name: "question", color: "#06b6d4", description: "Further information requested" },
])

export const VCS_SEGMENTS = new Set([
	".git",
	".hg",
	".svn",
	"_FOSSIL_",
	".fslckout",
	".fossil-settings",
	"CVS",
])

export const REPO_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const OWNER_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,63}$/
export const SHA256_REGEX = /^[0-9a-f]{64}$/
