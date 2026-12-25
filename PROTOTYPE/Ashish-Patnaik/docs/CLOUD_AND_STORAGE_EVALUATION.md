# Cloud, Storage & Auth Evaluation

This document evaluates hosting/build providers, storage adapters, and database-free authentication options for Harbur using real limits, APIs, and costs.

---

## 1. Cloud, Serverless & Build Providers

| Provider | Best Role for Harbur | API / Trigger | Free Tier Notes | Fit |
| --- | --- | --- | --- | --- |
| **Vercel** | Primary stateless host & PR preview deploys | Deploy Hooks & REST v13 deployments | Free Hobby tier (non-commercial), 100 GB bandwidth | **Recommended** |
| **Netlify** | Alternate stateless host (upstream ships `netlify.toml`) | Build Hooks & File Digest Deploy API | 300 build minutes/month free | **Recommended** |
| **Cloudflare R2 / Workers** | Zero-egress S3-compatible snapshot storage + edge app | S3 API + Wrangler | 10 GB R2 free, **$0 egress**, 100k req/day Workers | **High** |
| **Google Cloud (GCP)** | Native home for Google Drive OAuth + Cloud Run / Cloud Build | Cloud Build REST API + Drive v3 | 2M Cloud Run req/mo + 120 build min/day | **High** |
| **Docker Ecosystem** | Portable self-hosting & reproducible CI builds | OCI image push to GHCR / Docker Hub | GHCR free for public packages | **Recommended** |
| **AWS** | S3 snapshots, CodeBuild, Lambda/Amplify | SigV4 S3 + CodeBuild API | 12-mo free tier (5 GB S3, 100 build min/mo) | Medium |
| **Microsoft Azure** | Blob storage, Container Apps, Static Web Apps | ARM REST / Actions bridge | Free SWA tier (100 GB bandwidth) | Medium |

**Key takeaway:** Standardize deployment on **Vercel / Netlify + Docker** for app hosting, and prioritize **Cloudflare R2 / S3** as the optional upgrade path when teams outgrow Google Drive API rate limits.

---

## 2. Storage Adapters (`src/storage/adapter.mjs`)

| Adapter | Status in Prototype | Consistency | Free Quota | Strengths & Trade-offs |
| --- | --- | --- | --- | --- |
| **Google Drive v3 (Default)** | Descriptor + `'root' in parents` lookup fix | Eventual (optimistic version) | 15 GB | Best accessibility for non-technical owners; zero billing card required; limited by Drive API latency/rate limits |
| **S3-Compatible (R2 / MinIO / B2 / S3)** | Interface contract documented | Strong read-after-write | 10 GB free (R2/B2) | `$0` egress on R2, conditional `If-Match` writes, fast presigned PUT/GET; requires bucket setup |
| **Local Snapshot Store** | **Fully implemented & tested** | Strong (atomic temp+rename) | Local disk | Instant offline CI, benchmarks, and reproducible zero-credential demos |

**Important boundary:** Even with Google Drive or S3, **archive bytes should bypass the app server** via temporary signed upload/download URLs or server-side copy calls.

---

## 3. Database-Free Authentication Evaluation (`Better Auth` vs Existing Google OAuth)

Issue #53 asked us to consider **Better Auth** only if it can cleanly replace *all* existing Google OAuth paths (sign-in, sessions, owner/backup Drive consent, scopes, and refresh tokens).

**Verdict: Keep the existing Google OAuth code flow + encrypted HttpOnly session (`iron-session`).**

Why:
- Harbur needs Google's authorization-code popup flow for **both** user login (`openid email`) **and** privileged owner/backup Drive consent (`drive.file`, `drive.appdata`) with persistent offline refresh tokens.
- Better Auth works best with a database session store; stripping out the database offers no material simplification over Harbur's already-working ~150-line OAuth + `iron-session` flow.
- **When to revisit:** Only if Harbur later wants non-Google logins (GitHub/passkeys) for ordinary contributors while keeping Google Drive owner consent isolated in an admin flow.
