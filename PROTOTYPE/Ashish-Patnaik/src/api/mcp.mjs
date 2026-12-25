import { HttpError } from "../core/store.mjs"

/**
 * Standards-compliant Remote MCP (Model Context Protocol) JSON-RPC 2.0 handler.
 * Designed for authorized OpenAI ChatGPT / Anthropic Claude connectors.
 *
 * Security invariants:
 * - Every tool call requires scoped Bearer authentication (mcp:use + tool-specific scope).
 * - Sensitive write actions (merge_pull_request, dispatch_workflow, publish_release)
 *   REQUIRE explicit `confirmed: true` so agents cannot mutate state silently.
 * - Makes zero claims of native store approval or private platform endorsement.
 */
export const MCP_TOOLS = Object.freeze([
	{
		name: "list_repositories",
		description: "List visible Harbur snapshot repositories and latest SHA-256 revisions.",
		requiredScope: "repo:read",
		sensitive: false,
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "list_issues",
		description: "List issues for a repository.",
		requiredScope: "issue:read",
		sensitive: false,
		inputSchema: {
			type: "object",
			required: ["owner", "repo"],
			properties: { owner: { type: "string" }, repo: { type: "string" } },
		},
	},
	{
		name: "create_issue",
		description: "Open a new issue in a Harbur repository.",
		requiredScope: "issue:write",
		sensitive: false,
		inputSchema: {
			type: "object",
			required: ["owner", "repo", "title"],
			properties: {
				owner: { type: "string" },
				repo: { type: "string" },
				title: { type: "string" },
				body: { type: "string" },
			},
		},
	},
	{
		name: "get_pr_diff",
		description: "Compute the live current-base unified diff for a snapshot-based PR.",
		requiredScope: "pr:read",
		sensitive: false,
		inputSchema: {
			type: "object",
			required: ["owner", "repo", "number"],
			properties: { owner: { type: "string" }, repo: { type: "string" }, number: { type: "integer" } },
		},
	},
	{
		name: "dispatch_workflow",
		description: "Trigger an external CI/CD workflow for an immutable snapshot. Requires confirmed: true.",
		requiredScope: "ci:dispatch",
		sensitive: true,
		inputSchema: {
			type: "object",
			required: ["owner", "repo", "confirmed"],
			properties: {
				owner: { type: "string" },
				repo: { type: "string" },
				workflowPath: { type: "string" },
				confirmed: { type: "boolean" },
			},
		},
	},
	{
		name: "merge_pull_request",
		description: "CAS-merge an approved PR snapshot. Rejects stale bases. Requires confirmed: true.",
		requiredScope: "pr:merge",
		sensitive: true,
		inputSchema: {
			type: "object",
			required: ["owner", "repo", "number", "confirmed"],
			properties: {
				owner: { type: "string" },
				repo: { type: "string" },
				number: { type: "integer" },
				confirmed: { type: "boolean" },
			},
		},
	},
	{
		name: "publish_release",
		description: "Publish a release bound to an immutable snapshot SHA-256. Requires confirmed: true.",
		requiredScope: "release:write",
		sensitive: true,
		inputSchema: {
			type: "object",
			required: ["owner", "repo", "tag", "confirmed"],
			properties: {
				owner: { type: "string" },
				repo: { type: "string" },
				tag: { type: "string" },
				title: { type: "string" },
				confirmed: { type: "boolean" },
			},
		},
	},
])

export async function handleMcpRequest({ store, actor, body, baseUrl }) {
	if (!body || body.jsonrpc !== "2.0" || !body.method) {
		return {
			jsonrpc: "2.0",
			id: body?.id ?? null,
			error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
		}
	}

	if (body.method === "initialize") {
		return {
			jsonrpc: "2.0",
			id: body.id ?? 1,
			result: {
				protocolVersion: "2025-03-26",
				serverInfo: { name: "harbur-remote-mcp", version: "2.0.0-prototype" },
				capabilities: { tools: { listChanged: false } },
			},
		}
	}

	if (body.method === "tools/list") {
		return {
			jsonrpc: "2.0",
			id: body.id ?? 1,
			result: { tools: MCP_TOOLS },
		}
	}

	if (body.method === "tools/call") {
		store.requireScope(actor, "mcp:use")
		const toolName = body.params?.name
		const args = body.params?.arguments || {}
		const tool = MCP_TOOLS.find((t) => t.name === toolName)
		if (!tool) {
			return {
				jsonrpc: "2.0",
				id: body.id ?? null,
				error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
			}
		}

		store.requireScope(actor, tool.requiredScope)
		if (tool.sensitive && args.confirmed !== true) {
			return {
				jsonrpc: "2.0",
				id: body.id ?? null,
				error: {
					code: -32001,
					message: `Confirmation required: "${tool.name}" is a sensitive write action. Pass { "confirmed": true } after explicit user approval.`,
				},
			}
		}

		let resultData
		try {
			switch (tool.name) {
				case "list_repositories":
					resultData = store.listRepos(actor)
					break
				case "list_issues":
					resultData = store.getRepoOrThrow(args.owner, args.repo, actor).issues
					break
				case "create_issue":
					resultData = await store.createIssue(actor, args.owner, args.repo, { title: args.title, body: args.body || "" })
					break
				case "get_pr_diff":
					resultData = await store.getPullRequestDiff(args.owner, args.repo, args.number, actor)
					break
				case "dispatch_workflow":
					resultData = await store.dispatchWorkflow(actor, args.owner, args.repo, {
						workflowPath: args.workflowPath || ".github/workflows/ci.yml",
						baseUrl,
					})
					break
				case "merge_pull_request":
					resultData = await store.mergePullRequest(actor, args.owner, args.repo, args.number)
					break
				case "publish_release":
					resultData = await store.createRelease(actor, args.owner, args.repo, {
						tag: args.tag,
						title: args.title || args.tag,
					})
					break
			}
		} catch (err) {
			if (err instanceof HttpError) {
				return {
					jsonrpc: "2.0",
					id: body.id ?? null,
					error: { code: -32000, message: err.message, data: { status: err.status, code: err.code } },
				}
			}
			throw err
		}

		return {
			jsonrpc: "2.0",
			id: body.id ?? 1,
			result: {
				content: [{ type: "text", text: JSON.stringify(resultData, null, 2) }],
				isError: false,
			},
		}
	}

	return {
		jsonrpc: "2.0",
		id: body.id ?? null,
		error: { code: -32601, message: `Unsupported MCP method: ${body.method}` },
	}
}
