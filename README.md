# Harbur: Code collaboration with your own Google Drive storage

Publish and share project files, track issues, review changes and collaborate from your browser. Harbur is an open source, self-hostable alternative for small teams and personal projects that prefer simple folder uploads and downloads to Git's branch and rebase workflow.

[Explore Harbur](https://harbur.vercel.app/repo/rb/harbur) · [Report an issue](https://github.com/everhush/harbur/issues) · [Community](https://discord.gg/5HkAwUjNR)

![Harbur collaboration workspace showing repository browsing, issues and pull requests](assets/showcase-grid.png)

## What you can do

- Publish a project from a local folder or mirror a public GitHub repository.
- Browse public project documentation and download ZIP snapshots without signing in.
- Open issues and pull requests, discuss changes, review file differences and merge approved revisions.
- Keep prior repository snapshots available and manage public or private access.
- Store durable project data in an owner-controlled Google Drive with optional backup mirroring.

## Why Harbur?

Harbur uses portable ZIP snapshots rather than native Git hosting. A proposal includes a complete snapshot that reviewers can download and test. If the current repository changes before merge, Harbur rejects a stale proposal rather than pretending to rebase it. The stateless app does not require a separate database or long-running CI engine.

## Get started

Open a public project in the hosted instance to browse its documentation or download files. Sign in to participate where the owner permits access. To host your own instance, you need a Google account, a Google Cloud OAuth configuration, Node.js 24 and npm. Follow the [installation and Google Cloud setup guide](TECHNICAL.md#16-installation-and-google-cloud-setup) before deploying. Verify the target host's build and output configuration.

## Current limitations

Harbur is not a replacement for every Git feature. Storage latency, quotas and consistency depend on Google Drive. See the [known discrepancies](TECHNICAL.md#20-known-discrepancies-and-issues) and [failure model](TECHNICAL.md#12-concurrency-consistency-and-failure-model) before relying on it for important work.

## Development and documentation

The [technical reference](TECHNICAL.md) preserves the complete architecture, API contracts, setup, security, testing, maintenance notes and known limitations. See the [installation guide](TECHNICAL.md#16-installation-and-google-cloud-setup) and [integration contract](TECHNICAL.md#15-integration-consumer-contract).

## License

[Apache License 2.0](LICENSE).

## GSoC 2027 prototype submissions

Submit a pull request to the [`prototype-gsoc-2027` branch](https://github.com/everhush/harbur/tree/prototype-gsoc-2027/PROTOTYPE), placing independent work under `PROTOTYPE/<GitHub username>/`. Submit one consolidated prototype covering the project scope. Start its PR title with `[PROTOTYPE]` (e.g. `[PROTOTYPE] your-github-username`). Include source, reproducible run/test instructions, a showcase video link and a live demo URL where applicable. Follow the [official rules](https://discord.com/channels/1576086775686893618/1576086775686893620) and the [project-specific evaluation](https://discord.com/channels/1576086775686893618/1576595629273251901). Do not submit prototypes against the default development branch.

Automated submission validation limits: at most 500 changed files, 25 MiB per file (including showcase videos), and 50 MiB total per submission directory. Validation runs via PR comments (`issue_comment`), manual dispatch, and scheduled fallback reconciliation.
