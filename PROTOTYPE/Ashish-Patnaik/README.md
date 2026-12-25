# Harbur: Production-Grade Snapshot Collaboration & External CI/CD

> **GSoC 2027 Prototype Submission (`Ashish-Patnaik`)** — Extending [everhush/harbur](https://github.com/everhush/harbur) for [Issue #53](https://github.com/everhush/harbur/issues/53) while preserving every core boundary: **stateless server, zero database, user-owned storage, snapshot-first collaboration, and zero resident CI engine.**
>
> **Author:** [Ashish-Patnaik](https://github.com/Ashish-Patnaik) · **Target Branch:** `prototype-gsoc-2027`

![Harbur Workspace Overview](assets/screenshots/01-overview.png)

## Walkthrough Video (with Burned-In Subtitles)

- **Stream on Google Drive (recommended for reviewers):** [Watch Harbur GSoC 2027 Walkthrough (Google Drive)](https://drive.google.com/file/d/1VmQ38hg6X715s-dsKAmVsziTTjgDkFJ1/view?usp=sharing)
- **Repository copy (1.66 MB MP4):** [`assets/harbur-walkthrough.mp4`](assets/harbur-walkthrough.mp4) *(1280×720 H.264, 30 fps, 33.7s, recorded end-to-end with `open-capture` + Playwright CDP, burned-in English captions, synthetic demo data only)*
- **What the video demonstrates:** Repository overview & accurate Public/Private badges → Immutable SHA-256 snapshots & file browser → Issues & comments → Pull Request stale-base CAS rejection (`409 Conflict`) → Fresh line-numbered unified diff & merge → External CI/CD passing build + artifact downloads + auto-release → Failing lint run + retry recovery → Scoped tokens & audit trail → Cloud matrix & Remote MCP safety gate.

---

## Why This Prototype Matters

Harbur already proves a great idea: small teams, students, and non-Git contributors can collaborate on code using simple folder uploads and immutable ZIP snapshots stored in their own Google Drive.

This prototype shows how to take Harbur from a lightweight snapshot workspace to a **production-ready collaboration and CI/CD platform** — without sacrificing simplicity or adding heavy infrastructure:

| What Issue #53 Asks For | What Is Built & Verified Here |
| --- | --- |
| **General-purpose APIs matching the UI** | Complete `/api/v2/*` REST API with live OpenAPI 3.1 schema (`/api/v2/openapi.json`), granular Bearer scopes, and immutable audit trail |
| **External CI/CD integration (no resident CI engine)** | Separate **External Runner process** (`runner/external-runner.mjs`) communicating solely over HTTP with HMAC-SHA256 signed dispatches & callbacks, timestamp/nonce replay protection, and `.github/workflows/*.yml` discovery |
| **Passing, failing, artifacts, releases & recovery** | Live passing build with verified `SHA256SUMS.txt` + `build-report.json` + auto-release, real failing lint with stderr logs, and `provider_unavailable` → retry recovery on the exact same snapshot |
| **Snapshot collaboration & CAS merge** | Deterministic SHA-256 ZIP archives, byte-exact line-numbered unified diffs, independent artifact-bound reviews, and strict **Compare-and-Swap (`409 STALE_BASE_CONFLICT`)** rejection |
| **User-owned pluggable storage** | Clean `StorageAdapter` contract keeping **Google Drive** as default (`'root' in parents` lookup fix), documenting **S3-compatible** (R2/MinIO/B2/S3), and shipping a zero-credential **Local Snapshot Adapter** |
| **Cloud, CI & AI/MCP evaluations** | Honest evaluations for Vercel, Netlify, R2, AWS, Azure, GCP, Docker, Forgejo/Gitea/Actions/Buildkite/Buddy, Better Auth vs Google OAuth, plus a **working Remote MCP JSON-RPC 2.0 endpoint** (`POST /api/v2/mcp`) with confirmation gates |
| **UI & known discrepancy fixes** | Accurate **Public/Private** visibility badges, `Cache-Control: private, no-store` on snapshot downloads (preventing stale redirect caching), dark/light theme, keyboard-friendly navigation |

---

## Architecture at a Glance

```mermaid
flowchart LR
    U[Browser UI / API Client / AI MCP] -->|HTTPS + Scoped Bearer Token| H[Stateless Harbur Server]
    H -->|StorageAdapter Contract| S[(Owner Storage: Drive / S3 / Local)]
    H -->|HMAC-SHA256 Outbound Dispatch| R[External CI Runner Process]
    R -->|1. Download Snapshot ZIP + Verify SHA-256| H
    R -->|2. Signed Callbacks: Status, Logs, Artifacts, Release| H
```

- **Zero runtime dependencies** (uses native Node.js 22/24 `http`, `crypto`, `zlib`, `fs`, `fetch`, `node:test`).
- **Zero database required** — all state lives in portable JSON + deterministic ZIP snapshots.
- **Zero secrets committed** — demo tokens are local-only synthetic fixtures; production tokens are stored solely as SHA-256 digests.

---

## Quick Start (Zero Installs, Runs in 1 Second)

Requires **Node.js 22+** (tested on **Node v24.15.0**). No `npm install` needed!

```bash
cd PROTOTYPE/Ashish-Patnaik
npm run demo
```

This starts both independent processes cleanly:
- **Harbur Web Workspace & API:** `http://127.0.0.1:4310`
- **External CI/CD Runner (separate process):** `http://127.0.0.1:4320`
- **OpenAPI 3.1 Schema:** `http://127.0.0.1:4310/api/v2/openapi.json`
- **Remote MCP Endpoint:** `http://127.0.0.1:4310/api/v2/mcp`

### Reproducible Checks

```bash
npm run check   # Syntax check across all 20 .mjs/.js modules
npm test        # Unit + full E2E suite (incl. separate runner, CAS 409, HMAC, replay, MCP)
npm run bench   # Latency & memory benchmark (100 reqs per endpoint)
```

### Measured Results (Node v24.15.0, Windows x64)

- **Syntax check:** `20/20` modules passed
- **Automated tests:** `8/8` test suites passed in **~519 ms**
- **Latency (100 requests each, warm local adapter):**
  - `GET /api/v2/capabilities` — avg **1.42 ms**, p95 **2.92 ms**
  - `GET /api/v2/repos` — avg **0.77 ms**, p95 **1.70 ms**
  - `GET .../snapshots/latest/files` — avg **2.48 ms**, p95 **3.24 ms**
  - `GET .../pulls/2/diff` — avg **4.47 ms**, p95 **5.47 ms**
- **Process RSS memory:** **80.4 MB** (no database, no framework bundle)

---

## Screenshots

| Immutable Snapshots & File Browser | PR Line-Numbered Diff & CAS Merge |
| --- | --- |
| ![Snapshots](assets/screenshots/02-snapshots.png) | ![PR Diff](assets/screenshots/03-pr-diff.png) |

| External CI Passing Run & Artifacts | External CI Failure & Retry Recovery |
| --- | --- |
| ![CI Pass](assets/screenshots/04-ci-pass.png) | ![CI Fail](assets/screenshots/05-ci-fail.png) |

| Cloud Matrix & Remote MCP Safety Gate |
| --- |
| ![Cloud & MCP](assets/screenshots/06-cloud-mcp.png) |

---

## Documentation Index

- **[Use Cases Guide](docs/USE_CASES.md)** — Real-world scenarios written in plain English.
- **[Step-by-Step Tutorial](docs/TUTORIAL.md)** — Run Harbur, connect the runner, trigger builds, inspect failures, download artifacts & releases.
- **[Architecture & Security](docs/ARCHITECTURE.md)** — Stateless design, CAS merge invariants, HMAC dispatch/callback protocol, and upstream fixes.
- **[API Reference](docs/API_REFERENCE.md)** — Every `/api/v2/*` endpoint, scoped permissions, error codes, and `curl` examples.
- **[CI/CD Provider Evaluation](docs/CI_CD_PROVIDERS.md)** — Reference Runner, Forgejo Runner, Gitea `act_runner`, GitHub Actions, Buildkite, Buddy.
- **[Cloud, Storage & Auth Evaluation](docs/CLOUD_AND_STORAGE_EVALUATION.md)** — Vercel, Netlify, Cloudflare R2, AWS, Azure, GCP, Docker, S3 vs Google Drive, Better Auth verdict.
- **[AI Integrations & Remote MCP](docs/AI_INTEGRATIONS_MCP.md)** — Standards-compliant JSON-RPC 2.0 MCP server, ChatGPT/Claude feasibility, and confirmation gates.
- **[Testing & Benchmarks](docs/TESTING_AND_BENCHMARKS.md)** — Full test matrix, security checks, cost analysis, and limitations.

---

## Honest Limitations & What Comes Next in GSoC

- This prototype demonstrates the **complete architecture and live end-to-end contract** using a zero-credential local snapshot adapter and a local external runner so reviewers can reproduce everything immediately without paid accounts.
- Live **Google Drive OAuth**, **S3-compatible (R2/MinIO)** network drivers, and real **Forgejo Runner / GitHub Actions** bridge deployments are documented as production integration phases inside the GSoC 2027 coding period.
- No paid services, native platform approvals, or unverified integrations are claimed.
- **Google Drive / Vercel / Netlify free tiers** are sufficient for full GSoC evaluation (`$0` required).

## AI Usage Disclosure

Per Everhush's [AI Usage Policy](https://everhush.org/ai-policy), AI coding assistance was used to help draft boilerplate, documentation structure, and test cases. Every architectural decision, security boundary, upstream compatibility check, automated test, benchmark run, and video recording was executed and verified locally against the real codebase.

## License

[Apache License 2.0](https://github.com/everhush/harbur/blob/master/LICENSE) (matching upstream `everhush/harbur`).
