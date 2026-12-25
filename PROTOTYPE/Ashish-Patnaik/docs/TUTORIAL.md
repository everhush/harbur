# Step-by-Step User Tutorial

Follow this guide to run Harbur locally, inspect snapshots, test PR stale-base protection, run passing and failing CI workflows through the separate external runner, download verified artifacts, and test the Remote MCP safety gate.

**Time needed:** ~3 minutes · **Cost:** `$0` · **Requirements:** Node.js 22+

---

## Step 1 — Start Harbur & the External CI Runner

```bash
cd PROTOTYPE/Ashish-Patnaik
npm run demo
```

You will see both processes start cleanly:
- **Harbur Workspace:** `http://127.0.0.1:4310`
- **External CI Runner:** `http://127.0.0.1:4320`

Open `http://127.0.0.1:4310` in your browser.

---

## Step 2 — Explore Repositories & Immutable Snapshots

1. On **Overview**, notice two seeded repositories:
   - `harbur-demo/web-toolkit` (**Public**)
   - `harbur-demo/internal-ops` (**Private**)
2. Open the **Snapshots & Files** tab.
3. Click **Browse** on the latest snapshot, then select `src/drive-lookup.mjs` to inspect its exact verified contents (including the `'root' in parents` Google Drive fix).
4. Click **Download ZIP** to fetch the exact immutable archive (`Cache-Control: private, no-store`, `X-Content-SHA256`).

---

## Step 3 — Test Stale-Base Protection & Fresh PR Merge

1. Open the **Pull Requests** tab.
2. Select **PR #1** (`Stale Base`). This PR was created before snapshot v2 landed.
3. Click **Test Stale Merge (409)** — Harbur refuses the merge with `STALE_BASE_CONFLICT` instead of quietly corrupting files.
4. Select **PR #2** (`Reviewed`, `Base Current`).
5. Review the clean line-numbered unified diff (`- public, max-age=31536000, immutable` → `+ private, no-store`).
6. Click **Merge Snapshot** to promote PR #2 into a brand-new immutable SHA-256 snapshot!

---

## Step 4 — Run Passing & Failing Workflows on the External Runner

1. Open the **CI/CD Runs** tab. You will see `.github/workflows/build-and-release.yml` and `.github/workflows/strict-lint.yml` parsed directly from the latest snapshot.
2. Click **▶ Run Passing Build**.
   - Harbur sends an **HMAC-SHA256 signed** dispatch to `http://127.0.0.1:4320`.
   - The runner downloads the snapshot ZIP, verifies its SHA-256, runs checks, and posts signed callbacks with logs, `build-report.json`, `SHA256SUMS.txt`, and an **automated release**.
3. Click either green artifact button to download it locally with verified integrity.
4. Click **▶ Run Failing Lint** to see a realistic failure with stderr violations and the **↻ Retry Same Snapshot** recovery button.

---

## Step 5 — Inspect Releases, Tokens, Audit Trail & Remote MCP

1. Open **Releases** to see both the manual `v1.0.0` release and the new CI-verified release tied to the exact snapshot SHA-256.
2. Open **Teams, Tokens & Audit** to see role assignments, SHA-256-hashed API tokens, and the immutable audit trail (try issuing and revoking a token!).
3. Open **Cloud & MCP** to review the CI/cloud provider matrices and click **Test MCP: Confirmation Gate** to watch `POST /api/v2/mcp` safely block an unconfirmed merge (`-32001`).

---

## Step 6 — Run Automated Tests & Benchmarks

```bash
npm run check
npm test
npm run bench
```

All syntax checks, unit/E2E tests, and benchmarks complete in under 2 seconds.
