# API Reference (`/api/v2`)

Every operation available in the Harbur UI is also exposed over clean, documented JSON endpoints. The live OpenAPI 3.1 specification is served at `GET /api/v2/openapi.json`.

## Authentication

Pass a scoped Bearer token on protected endpoints:

```http
Authorization: Bearer harbur_tok_...
```

Tokens are stored strictly as SHA-256 digests. Role bundles map to fine-grained scopes:

| Role | Included Scopes |
| --- | --- |
| `viewer` | `repo:read`, `snapshot:read`, `issue:read`, `pr:read`, `ci:read`, `artifact:read` |
| `contributor` | `viewer` + `issue:write`, `pr:write`, `mcp:use` |
| `triage` | `contributor` + `ci:dispatch` |
| `merge` | `triage` + `snapshot:write`, `pr:review`, `pr:merge`, `release:write` |
| `settings` | All scopes except `ci:callback` |
| `admin` | All scopes |

## Error Format

```json
{
  "error": "Merge blocked: repository moved from ...",
  "code": "STALE_BASE_CONFLICT",
  "details": { "expectedBase": "...", "currentBase": "..." }
}
```

Common codes: `400` invalid input / no-op PR, `401` missing/invalid/revoked token or bad HMAC, `403` missing scope or self-review blocked, `404` missing or private repo, `409` stale base CAS conflict or replay detected, `429` rate limited.

## Endpoints

| Group | Method & Path | Scope | Notes |
| --- | --- | --- | --- |
| **Meta** | `GET /api/v2/health` | Public | Stateless check, storage quota, runner config |
| | `GET /api/v2/capabilities` | Public | API version, storage adapters, CI/MCP flags |
| | `GET /api/v2/openapi.json` | Public | OpenAPI 3.1 JSON schema |
| | `GET /api/v2/integrations/catalog` | Public | CI, cloud, storage & auth evaluations |
| **Search & Events** | `GET /api/v2/search?q=...` | Optional | Searches visible repos, issues, PRs, releases |
| | `GET /api/v2/events?after=0&limit=50` | `repo:read` | Monotonic cursor polling (v1-compatible) |
| **Security** | `GET /api/v2/audit` | `audit:read` | Immutable audit log |
| | `GET/POST /api/v2/tokens` | `team:manage` | List metadata / issue scoped token |
| | `DELETE /api/v2/tokens/:id` | `team:manage` | Immediate revocation |
| **Repos** | `GET /api/v2/repos` | Optional | Public list or public + authorized private |
| | `POST /api/v2/repos` | `repo:write` | Create repo from files or base64 ZIP |
| | `GET /api/v2/repos/:o/:r` | Optional | Repo manifest, team & CI connections |
| | `PATCH /api/v2/repos/:o/:r` | `repo:write` | Update description, visibility & policy |
| | `DELETE /api/v2/repos/:o/:r` | `admin` | Delete repository |
| **Snapshots** | `GET /api/v2/repos/:o/:r/snapshots` | Optional | List immutable SHA-256 revisions |
| | `POST /api/v2/repos/:o/:r/snapshots` | `snapshot:write` | Publish new snapshot ZIP |
| | `GET .../snapshots/:rev/download` | Optional | Exact ZIP (`Cache-Control: private, no-store`, `X-Content-SHA256`) |
| | `GET .../snapshots/:rev/files` | Optional | List files inside snapshot ZIP |
| | `GET .../snapshots/:rev/file?path=...` | Optional | Read single file content |
| **Issues** | `GET/POST /api/v2/repos/:o/:r/issues` | Optional / `issue:write` | List or open issue |
| | `GET/PATCH .../issues/:num` | Optional / `issue:write` | Read, edit, label, close/reopen |
| | `POST .../issues/:num/comments` | `issue:write` | Append comment |
| **Pull Requests** | `GET/POST /api/v2/repos/:o/:r/pulls` | Optional / `pr:write` | Open snapshot PR (no-ops rejected) |
| | `GET .../pulls/:num` | Optional | Includes `baseIsCurrent`, `reviewValid`, `canMergeNow` |
| | `GET .../pulls/:num/diff` | Optional | Line-numbered current-base unified diff |
| | `POST .../pulls/:num/review` | `pr:review` | Independent artifact-bound approval |
| | `POST .../pulls/:num/merge` | `pr:merge` | CAS merge (`409` if base moved) |
| **Teams** | `GET/POST /api/v2/repos/:o/:r/teams` | Optional / `team:manage` | Manage member roles |
| **CI/CD** | `GET .../workflows` | Optional | Parse `.github/workflows/*.yml` |
| | `GET/POST .../ci/connections` | Optional / `team:manage` | Register external CI provider |
| | `POST .../ci/dispatch` | `ci:dispatch` | Signed outbound dispatch to external runner |
| | `GET .../ci/runs` | Optional | List runs with statuses & artifacts |
| | `GET .../ci/runs/:id` | Optional | Run detail, steps, logs, artifacts |
| | `POST .../ci/runs/:id/callback` | HMAC + Nonce | Authenticated runner status/log/artifact callback |
| | `POST .../ci/runs/:id/retry` | `ci:dispatch` | Retry same immutable snapshot |
| | `GET /api/v2/artifacts/:id/download` | Public | Artifact bytes + `X-Content-SHA256` |
| **Releases** | `GET/POST /api/v2/repos/:o/:r/releases` | Optional / `release:write` | List or publish manual/workflow release |
| **Remote MCP** | `POST /api/v2/mcp` | `mcp:use` + tool scope | JSON-RPC 2.0 MCP endpoint |

## Quick `curl` Examples

```bash
# Discover capabilities
curl http://127.0.0.1:4310/api/v2/capabilities

# Trigger external passing CI workflow
curl -X POST http://127.0.0.1:4310/api/v2/repos/harbur-demo/web-toolkit/ci/dispatch \
  -H "Authorization: Bearer harbur_demo_admin_local_only_0001" \
  -H "Content-Type: application/json" \
  -d '{"workflowPath":".github/workflows/build-and-release.yml","mode":"force-pass"}'

# Check Remote MCP confirmation gate (blocked safely without confirmed: true)
curl -X POST http://127.0.0.1:4310/api/v2/mcp \
  -H "Authorization: Bearer harbur_demo_admin_local_only_0001" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"publish_release","arguments":{"owner":"harbur-demo","repo":"web-toolkit","tag":"v2.0.0","confirmed":false}}}'
```
