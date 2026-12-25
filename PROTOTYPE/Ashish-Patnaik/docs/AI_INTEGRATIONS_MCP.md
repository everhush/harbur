# AI Integrations & Remote MCP (`POST /api/v2/mcp`)

Harbur exposes a standards-compliant **Remote Model Context Protocol (MCP)** JSON-RPC 2.0 endpoint designed for authorized **OpenAI ChatGPT** and **Anthropic Claude** connectors.

> **Honest status note:** This prototype implements and tests the real MCP JSON-RPC 2.0 protocol locally. It does **not** claim official OpenAI App Directory approval, Anthropic connector listing, or native third-party endorsement.

## Implemented MCP Tools

| Tool | Required Scope | Sensitive? | Confirmation Required? | Purpose |
| --- | --- | --- | --- | --- |
| `list_repositories` | `repo:read` | No | No | List visible repos & latest SHA-256 revisions |
| `list_issues` | `issue:read` | No | No | Inspect repository issues |
| `create_issue` | `issue:write` | No | No | Open a new issue |
| `get_pr_diff` | `pr:read` | No | No | Compute live current-base unified diff |
| `dispatch_workflow` | `ci:dispatch` | **Yes** | **`confirmed: true`** | Trigger external CI/CD workflow |
| `merge_pull_request` | `pr:merge` | **Yes** | **`confirmed: true`** | CAS-merge approved PR snapshot |
| `publish_release` | `release:write` | **Yes** | **`confirmed: true`** | Publish release bound to immutable snapshot |

## Safety Gate Example

Calling a sensitive tool without explicit user confirmation is rejected cleanly with error code `-32001`:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "error": {
    "code": -32001,
    "message": "Confirmation required: \"merge_pull_request\" is a sensitive write action. Pass { \"confirmed\": true } after explicit user approval."
  }
}
```

## Platform Feasibility Notes (ChatGPT & Claude)

- **Anthropic Claude (Remote MCP Connectors):** Directly supports HTTPS Remote MCP endpoints with Bearer/OAuth auth. Requires stable HTTPS URL, clear tool descriptions, and least-privilege scopes.
- **OpenAI ChatGPT (Actions / MCP):** Works cleanly with either the OpenAPI 3.1 schema (`/api/v2/openapi.json`) or Remote MCP. Public directory distribution requires privacy policy, OAuth consent screens, domain verification, and platform review.
- **Recommended path for Harbur:** Keep **read tools** available with a `viewer` token by default, require **explicit user confirmation** on every write action (`dispatch_workflow`, `merge_pull_request`, `publish_release`), and log every invocation in the immutable audit trail.
