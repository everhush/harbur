# Testing, Security Verification & Benchmarks

All checks run with **zero external packages** using Node.js 22/24 built-in tooling (`node --test`, `node --check`, `perf_hooks`).

## How to Run

```bash
npm run check   # Syntax verification across all 20 .mjs/.js files
npm test        # Unit + full E2E integration & security tests
npm run bench   # Latency (100 req/endpoint) & RSS memory check
```

## Verified Test Matrix (8/8 Passing, ~519 ms)

| Suite | Coverage | Result |
| --- | --- | --- |
| `tests/core.test.mjs` | Path traversal/NUL blocking, VCS segment stripping, valid repo names | Pass |
| `tests/core.test.mjs` | Deterministic ZIP SHA-256 consistency (same tree → same hash) | Pass |
| `tests/core.test.mjs` | Duplicate / case-colliding ZIP path rejection | Pass |
| `tests/core.test.mjs` | Corrupt & truncated ZIP archive rejection | Pass |
| `tests/core.test.mjs` | Byte-exact diff engine, unified hunks with line numbers, binary detection | Pass |
| `tests/core.test.mjs` | `.github/workflows/*.yml` parser (triggers, jobs, artifacts, release flags) | Pass |
| `tests/core.test.mjs` | HMAC-SHA256 signing, skew rejection, ticket tampering, nonce replay guard | Pass |
| `tests/api-e2e.test.mjs` | Full live server + **separate external runner process** covering: discovery, OpenAPI 3.1, `401`/`403` scope checks, private repo isolation (`404`), `Cache-Control: private, no-store`, SHA-256 verified ZIP download, issues & labels, no-op PR rejection, self-review block (`403`), unreviewed merge block (`409`), clean CAS merge, **stale-base `409 STALE_BASE_CONFLICT`**, passing CI + artifact SHA-256 download + auto-release, failing CI + stderr logs, invalid HMAC callback (`401`), replay callback (`409`), offline runner `provider_unavailable` + recovery retry, Remote MCP confirmation gate (`-32001` → allowed), and immediate token revocation (`401`) | Pass |

## Measured Performance Benchmarks

Measured locally on **Node v24.15.0** (Windows x64) with the zero-config `local` snapshot adapter:

| Endpoint | Avg | p50 | p95 | Requests |
| --- | ---: | ---: | ---: | ---: |
| `GET /api/v2/capabilities` | **1.42 ms** | 0.93 ms | 2.92 ms | 100 |
| `GET /api/v2/repos` | **0.77 ms** | 0.65 ms | 1.70 ms | 100 |
| `GET .../snapshots/latest/files` | **2.48 ms** | 2.32 ms | 3.24 ms | 100 |
| `GET .../pulls/2/diff` | **4.47 ms** | 3.35 ms | 5.47 ms | 100 |

- **Process RSS memory:** **80.4 MB**
- **Runtime dependencies:** **0**
- **High/critical npm vulnerabilities:** **0**
- **Database required:** **No**

*Note: Production Google Drive latency depends on Google's API response times (typically 150–600 ms per metadata request). These local numbers confirm Harbur's own routing, ZIP extraction, SHA-256 hashing, and unified diff engine add minimal overhead.*

## Known Limits

1. The replay nonce guard is in-memory per serverless instance; multi-instance production deployments should enforce idempotency using run-step sequence IDs stored alongside the run document.
2. Large ZIP uploads in production should stay on direct browser-to-Drive / presigned-S3 PUT URLs so archive bytes bypass the app server.
3. Live Google Drive OAuth, S3 network calls, and Forgejo Runner polling should be verified against a dedicated staging Google Drive account during the GSoC coding period.
