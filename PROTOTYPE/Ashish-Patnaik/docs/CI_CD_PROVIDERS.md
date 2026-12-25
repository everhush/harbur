# CI/CD Provider Evaluation

Harbur never embeds a CI engine inside its stateless web app. Instead, it dispatches immutable SHA-256 snapshot metadata over signed HTTP webhooks and receives authenticated status, log, artifact, and release callbacks.

This table compares supported and evaluated options honestly — **zero modified runner software** required.

| Provider | Model | Outbound-Only | Workflow Format | Free Tier / Quota | Verified Status | Recommendation |
| --- | --- | --- | --- | --- | --- | --- |
| **External Signed Webhook Runner (`runner/external-runner.mjs`)** | Self-hosted | Yes | `.github/workflows/*.yml` | Free / unlimited local | **Live tested end-to-end** | Reference contract proving stateless dispatch, callbacks, artifacts & recovery |
| **Forgejo Runner** | Self-hosted | Yes (polls server) | `.github/workflows/*.yml` | Free & open source | Evaluated | **Top self-hosted choice** for production teams with existing Actions YAML |
| **Gitea `act_runner`** | Self-hosted | Yes (polls server) | `.github/workflows/*.yml` | Free & open source | Evaluated | Strong alternative with wide Docker-based action compatibility |
| **GitHub Actions (`repository_dispatch`)** | Hosted | Yes | `.github/workflows/*.yml` | Unlimited public repos; 2,000 min/mo private | Evaluated | **Best zero-infra hosted bridge** via a thin dispatch repo |
| **Buildkite** | Hybrid | Yes (local agents) | `pipeline.yml` | Free tier with bring-your-own-agent | Evaluated | Great hybrid option: hosted UI + private local execution |
| **Buddy** | Hosted | No | `buddy.yml` / Webhook | 5 projects & 120 runs/month free | Evaluated | Simple hosted preview builds, lower free quota |

## Why Outbound-Only Matters

Teams running Harbur on Vercel, Netlify, or a laptop should never have to expose public firewall ports on their build machines. Outbound-only runners (like Forgejo Runner, Gitea `act_runner`, Buildkite agents, or our reference runner pulling snapshot ZIPs over HTTPS) keep secrets and compute private while letting Harbur remain 100% stateless.

## Failure & Recovery Contract

- **Runner unreachable:** Harbur records status `provider_unavailable` with a clear diagnostic message instead of hanging indefinitely.
- **Step fails:** External runner sends `status: "failure"`, stderr logs, and exit diagnostics.
- **Retry:** Maintainers click **Retry Same Snapshot** (or call `POST /api/v2/repos/:o/:r/ci/runs/:id/retry`). Harbur re-dispatches the **exact original immutable SHA-256 snapshot** — never drifting to a newer commit.
- **Security:** Every callback requires HMAC-SHA256 verification, timestamp skew ≤ 5 minutes, and a unique nonce to stop replay attacks.

## Cost Summary for GSoC Evaluation

- **Reference runner + local server:** `$0`
- **Forgejo / Gitea Runner on an existing machine or free-tier VM:** `$0`
- **GitHub Actions public repo bridge:** `$0`
No paid CI subscriptions are required.
