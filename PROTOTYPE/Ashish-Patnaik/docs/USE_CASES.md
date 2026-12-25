# Real-World Use Cases

Harbur is designed for people and teams who want simple, trustworthy code collaboration **without** forcing everyone to learn Git branches, rebases, or merge conflicts — and **without** giving up ownership of their files.

Here is how this prototype supports real teams every day.

---

## 1. University Courses & Student Group Projects

**Problem:** Students spend half a lab session debugging `git push --force`, detached HEADs, and merge conflicts instead of building software.

**How Harbur solves it:**
- Each team uploads its project folder as a clean ZIP snapshot.
- Every change becomes a simple Pull Request with a clear, line-by-line diff.
- A TA or teammate approves the PR using an independent review check bound to the exact snapshot hash.
- When the team triggers CI, the **external runner** automatically verifies tests, reports exact error lines on failure, and produces downloadable grading reports (`build-report.json` + `SHA256SUMS.txt`).
- **Cost:** `$0` (Google Drive free tier + Vercel/Netlify free tier + self-hosted runner).

---

## 2. Small Non-Git Teams (Designers, Technical Writers, Ops)

**Problem:** Writers, analysts, and product managers want to edit docs, configs, or static sites without installing Git CLIs or paying for enterprise seats.

**How Harbur solves it:**
- Browse any repository directly from the web UI with accurate **Public / Private** badges.
- Download a complete folder ZIP, edit locally, and upload a new snapshot or PR.
- If someone else updated the repository first, Harbur **honestly blocks the stale merge (`409 Conflict`)** instead of quietly corrupting files.
- Releases give everyone one stable download link backed by a verified SHA-256 checksum.

---

## 3. Small Open-Source Maintainers Who Want Zero Infra Burden

**Problem:** Running a database, Redis queue, and dedicated Git server costs money and needs constant patching.

**How Harbur solves it:**
- The app stays **100% stateless** (80 MB RAM, zero DB, deploys cleanly on Vercel or Netlify).
- Data lives inside the maintainer's own **Google Drive** (or optional S3/R2 bucket) — easy to back up, mirror, or move anytime.
- `.github/workflows/*.yml` definitions stay familiar, while heavy builds run on **external outbound-only runners** (Forgejo Runner, Gitea `act_runner`, Buildkite, or GitHub Actions).
- Even if a runner goes offline, Harbur records `provider_unavailable` and lets maintainers **retry the exact same immutable snapshot** once it comes back online.

---

## 4. Backup & Disaster Recovery Against Hosting Outages

**Problem:** Harbur itself was inspired by GitHub outages. Teams need a simple way to keep collaborating even when their main Git host goes down.

**How Harbur solves it:**
- Mirror repositories as self-contained portable ZIP snapshots.
- Every snapshot is addressed by its full **SHA-256 hash**, so downloads and CI runs always verify they got the exact right bytes.
- Switch storage backends cleanly through the `StorageAdapter` contract (Google Drive default, optional Cloudflare R2 / MinIO / S3).
- Audit trails record who changed settings, issued tokens, reviewed PRs, merged snapshots, or published releases.

---

## 5. Safe AI-Assisted Developer Workflows (ChatGPT / Claude / Agents)

**Problem:** Giving an AI agent broad write tokens lets it accidentally merge broken code or trigger unintended releases.

**How Harbur solves it:**
- AI tools connect to Harbur's **Remote MCP endpoint** (`POST /api/v2/mcp`) using a **scoped Bearer token** stored only as a SHA-256 hash.
- Read actions (`list_repositories`, `list_issues`, `get_pr_diff`) work safely with least-privilege read scopes.
- Sensitive write actions (`dispatch_workflow`, `merge_pull_request`, `publish_release`) **refuse to run** unless `confirmed: true` is explicitly passed after user approval — returning a clear error (`-32001`).
- Every action leaves an immutable entry in the audit log.

---

## 6. Security-Conscious Teams & Reproducible Releases

**Problem:** Teams need proof that a published release binary matches the exact code that passed CI — without trusting a mutable tag or cached redirect.

**How Harbur solves it:**
- Temporary snapshot download responses set `Cache-Control: private, no-store` and `X-Content-SHA256`, preventing proxies or CDNs from serving expired or stale archives.
- External runners verify the downloaded ZIP's SHA-256 **before** executing a single step.
- Signed CI callbacks require a valid HMAC-SHA256 signature, a fresh timestamp (≤ 5 min skew), and a unique one-time nonce to block replay attacks.
- Every release links directly to its immutable source snapshot ZIP and verified build artifacts.
