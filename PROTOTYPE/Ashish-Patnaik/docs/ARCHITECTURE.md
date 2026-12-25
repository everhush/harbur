# Architecture & Security Design

This document explains how the prototype extends **everhush/harbur** while keeping every upstream invariant intact.

## 1. Non-Negotiable Design Rules

1. **Stateless server:** No relational database, no Redis, no long-lived worker inside the app.
2. **User-owned storage:** Google Drive remains the default. All storage access goes through a minimal `StorageAdapter` contract.
3. **Immutable snapshot collaboration:** Deterministic ZIP archives addressed by full **SHA-256** digest. No Git emulation, no fake rebasing.
4. **External CI/CD only:** No resident CI runner engine inside Harbur. Builds run outside the app via signed HTTP dispatch and callback contracts.
5. **Least privilege by default:** Scoped Bearer tokens (SHA-256 hashed), timing-safe comparisons, and confirmation gates for sensitive MCP writes.

## 2. Module Layout

```text
PROTOTYPE/Ashish-Patnaik/
  src/
    server.mjs              HTTP API v2 router, static SPA server, security headers, rate limiter
    api/mcp.mjs             Standards-compliant Remote MCP JSON-RPC 2.0 handler
    storage/adapter.mjs     StorageAdapter interface + Local, Google Drive & S3 descriptors
    core/
      config.mjs            Scopes, roles, limits, built-in labels, validation regexes
      crypto.mjs            SHA-256, FNV-1a, HMAC-SHA256, timing-safe checks, replay guard, tickets
      paths.mjs             Path normalization, VCS filtering, traversal & NUL blocking
      zip.mjs               Deterministic ZIP builder & safe bounded extractor (CRC32 + zip-bomb guards)
      diff.mjs              Byte-exact tree diff + bounded LCS unified line-numbered hunks
      workflow-parser.mjs   Lightweight `.github/workflows/*.yml` parser
      store.mjs             Stateless domain engine (repos, snapshots, issues, PRs, CI, releases, audit)
      catalogs.mjs          Honest CI, cloud, storage & auth evaluation catalogs
      openapi.mjs           Live OpenAPI 3.1 contract generator
  runner/
    external-runner.mjs     Completely independent CI/CD runner process (zero imports from Harbur)
  public/                   Lightweight, accessible HTML/CSS/ESM UI (dark/light themes)
  scripts/                  Demo launcher, seeder, syntax checker, benchmark
  tests/                    Unit + full end-to-end tests using Node's built-in test runner
  docs/                     Complete guides & evaluations
  assets/                   Walkthrough video + screenshots
```

## 3. Security Controls

### Deterministic ZIP Safety (`src/core/zip.mjs`)
- Rejects encrypted entries, symlinks (`S_IFLNK`), unsupported compression methods, path traversal (`..`), NUL bytes, and case-colliding duplicate filenames.
- Enforces max file count, max single file size, max compressed/expanded totals, and max 100:1 compression ratio (zip-bomb guard).
- Verifies CRC-32 checksum on every extracted file.
- Sorts entries alphabetically with a fixed DOS timestamp so identical trees always yield the exact same **SHA-256 revision**.

### Scoped Bearer Tokens (`src/core/store.mjs`)
- Tokens use format `harbur_tok_<random>` and are **never stored in plaintext** — only SHA-256 digests (`harbur-token-v2:<token>`) are persisted.
- Verification uses `crypto.timingSafeEqual` on SHA-256 hashes to prevent timing side channels.
- Revoking a token takes effect immediately on the very next request.

### Signed External CI/CD Protocol (`runner/external-runner.mjs`)
```mermaid
sequenceDiagram
    participant H as Harbur Server
    participant R as External Runner (Separate Process)
    H->>R: POST /dispatch (X-Harbur-Timestamp, X-Harbur-Nonce, X-Harbur-Signature-256)
    R->>R: Verify HMAC-SHA256 signature
    R->>H: GET /snapshots/:sha256/download (Cache-Control: private, no-store)
    R->>R: Verify downloaded ZIP SHA-256 matches revision
    R->>H: POST /ci/runs/:id/callback (signed + nonce, status: running + logs)
    R->>H: POST /ci/runs/:id/callback (signed + nonce, status: success/failure, artifacts, release)
    H->>H: Verify HMAC + 5-min timestamp skew + replay nonce guard
```

- **Tampered payloads** return `401 INVALID_CALLBACK_SIGNATURE`.
- **Replayed nonces** return `409 REPLAY_DETECTED`.
- **Expired timestamps** (> 5 minutes skew) return `401 INVALID_CALLBACK_SIGNATURE`.
- **Offline runners** transition runs cleanly to `provider_unavailable` with a one-click **Retry Same Snapshot** recovery path.

### Compare-and-Swap (CAS) Pull Request Merges
- Every PR records `baseRevision` (SHA-256) and `proposalRevision` (SHA-256).
- Independent reviews bind explicitly to both `reviewedBaseRevision` and `reviewedProposalRevision`. Authors cannot self-approve (`403 SELF_REVIEW_BLOCKED`).
- On merge, Harbur verifies `latestSnapshot.revision === pr.baseRevision`. If the repository moved, merge is rejected with **`409 STALE_BASE_CONFLICT`** — Harbur never pretends to rebase.
- Clean merges use storage-side `copyKey` and double-check the copied object's SHA-256 digest.

## 4. Upstream Discrepancies Addressed in This Prototype

1. **Snapshot download redirect caching (upstream Issue #60 / PR #61):**
   All snapshot and artifact downloads explicitly return `Cache-Control: private, no-store`, `Vary: Authorization`, and `X-Content-SHA256`.
2. **Google Drive root folder lookup ambiguity (upstream PR #59):**
   The Google Drive adapter descriptor enforces `'root' in parents` so nested folders named `Harbur` cannot be selected accidentally.
3. **Private repository UI badge:**
   The workspace header and repository cards display accurate **Public** / **Private** badges derived directly from `repository.visibility`.
4. **Admin/API parity:**
   Every workspace capability is backed by a documented `/api/v2/*` endpoint with clear error codes and OpenAPI 3.1 metadata.
