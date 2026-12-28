# Scoped pull request merges for Harbur

In Harbur today, merging one pull request blocks every other open pull request on the repository, even when they touch different files. This prototype reproduces that and shows a fix in two phases:

- **Phase 1:** block a merge only when both sides changed the same file.
- **Phase 2:** when they did, still merge if their edits are in different top-level declarations or JSON keys.

It is a standalone reimplementation on synthetic data. It needs no credentials and no Drive account, and it does not modify Harbur's source.

## Run it

Requires Node.js 24 or later.

Phase 1 has zero dependencies; Phase 2 adds `web-tree-sitter` + 3 WASM grammars (~56 MB installed, not committed, `npm install` required). Phase 2 plugs into the Phase 1 merge, so the tests and demo need the install. The type check adds TypeScript and `@types/node` as dev dependencies, for about 90 MB installed in total.

```bash
cd PROTOTYPE/Princess0407
npm install
npm test
npm run demo
npm run typecheck
```

The grammars are used as WASM, so nothing is compiled. `.npmrc` sets `ignore-scripts=true` to stop the grammar packages trying to build native bindings. The native `tree-sitter` route was not used: the grammars ask for incompatible versions of it (`^0.21` and `^0.25`).

## What happens today

Line numbers refer to `everhush/harbur` `master` at `55c8dfa`.

1. `mergePullRequestWithProposal`, `src/lib/client-zip-workflows.ts:193` (client pre-check at line 208)
2. `mergePullRequestServer`, `src/lib/server-functions.ts:1835`
3. `mergePullRequestInDriveState`, `src/lib/drive-state.ts:4239` (gate at line 4261)
4. `completeRepositoryZipReplacement`, `src/lib/drive-state.ts:4130` (re-check at line 4160)

The staleness gates compare the identity of the whole snapshot:

```ts
state.repositoryZipFileIds[repositoryId] !== pullRequest.baseRepositoryZipFileId
```

The merge also checks the proposal's integrity, before and after the Drive copy:

```ts
proposalMetadata.sha256Checksum !== pullRequest.proposalZipSha256
copiedZip.sha256Checksum !== pullRequest.proposalZipSha256
```

None of these look at which files changed. Once any file in the repository changes, the merge fails with "Repository changed after this pull request was created. Recreate the pull request from the current repository."

## The fix

```
baseChanged = diff(PR base, current repository)
prChanged   = diff(PR base, proposal)

no shared path  -> apply the PR's changes on top of the current repository and merge
shared path     -> Phase 2; if it cannot merge the file, reject and name it
```

The integrity check on the proposal stays as it is. Only the scope of the staleness check changes.

Harbur already has the diff this needs: `diffRepositoryFiles` in `src/lib/pulls/index.ts:47-91`, which today only feeds the pull request diff view. `diff.ts` is a port of it, so maintainers would be reusing existing code and adding little.

| File | Contents |
| --- | --- |
| `diff.ts` | Port of `diffRepositoryFiles` and the helpers it calls |
| `legacy-merge.ts` | Today's gates, with Harbur's error messages |
| `scoped-merge.ts` | The fix |
| `structural-diff.ts` | Phase 2: top-level comparison and merge of one file |
| `scripts/fuzz.mjs` | Optional stress test |
| `*.test.ts` | Reproduction, conflict, structural and safety cases |
| `demo.ts` | Today's behaviour and the fix, side by side |

## Wiring it into Harbur

**The merge has to be built in the browser.** The server does not read ZIP bytes (see the comment at `drive-state.ts:4325`); it copies the proposal ZIP and makes the copy the repository. A scoped merge produces a ZIP that exists in neither place, so:

1. In `mergePullRequestWithProposal`, when the base has moved, load three ZIPs: the PR's base, the current repository and the proposal. `createPullRequestBaseZipDownloadLink` (`drive-state.ts:4567`) already serves the base.
2. Run the path check there. If nothing is shared, build the merged ZIP and upload it as a staged file.
3. Extend `mergePullRequestInDriveState` to accept that staged ZIP, record the base it was built on, and let it past the gate at line 4261 only if that base is still current.
4. Leave the re-check at line 4160 unchanged. Pass it the current ZIP ID as the base. Mirror sync shares this function, and the re-check still protects against a change made while the merge is running.

**Decisions for maintainers**

- **Trust.** The server cannot confirm that an uploaded merged ZIP follows the path rule without reading ZIPs. Either trust the maintainer who is merging, who already has merge permission, or have the server read ZIPs.
- **Reviews.** With `requiredStatusForMerge: "reviewed"`, a review covers the proposal on its old base. The merged result is different, so requiring a new review may be right.

**Keeping the base ZIP.** `PullRequestRecord` stores only `baseRepositoryZipFileId`. A replaced ZIP is deleted unless a repository snapshot references it (`drive-state.ts:4227-4232`). Repositories with snapshot history keep their bases; where one is missing, the prototype rejects the merge as Harbur does today. No new field is required. Caching changed paths on the record would not be enough, since building the merged ZIP needs the base and the set of changes on both sides.

## Limits

- Edits in different files or declarations can still conflict in meaning, for example when one PR renames a function that another starts calling. Neither check can see this.
- Two PRs making the same edit to the same declaration are reported as a conflict.
- The demo models ZIPs as file lists, and its SHA-256 covers paths and contents, not ZIP bytes.

## Phase 2: structural merging

### Scope

| Files | Parsed with | Unit of change |
| --- | --- | --- |
| `.ts` | TypeScript grammar | top-level function or class |
| `.js`, `.jsx`, `.tsx` | TSX grammar | top-level function or class |
| `.py` | Python grammar | top-level function or class, decorators included |
| `.json` (an object at the root) | JSON grammar | top-level key |

A comment directly above a declaration belongs to it.

When both PRs change the same file, it is merged if their changed units are different. If both changed the same unit, the merge is rejected and the unit is named: `Conflicting changes to: src/app.ts (a). ...`

### Limitations

- **Classes are one unit.** Two PRs editing different methods of the same class are rejected, not merged. Method-level granularity is out of scope for this prototype.
- **All other code is one region.** Imports, constants, arrow functions assigned to variables, TypeScript types and interfaces, and top-level statements are treated together as "top-level code". If both sides change any of it, the merge is rejected, even when the lines are far apart.
- **The same function is never merged.** Two edits to one function are always rejected, by design.
- **No semantic understanding** beyond the identity of these units.
- **No cross-language support.** Only the file types above are analysed.

### Fallback

In these cases the file gets Phase 1's decision: the merge is rejected and the file is named. This is intended behaviour.

- any other extension
- a syntax error in the base, current or proposed version
- a file that is not valid UTF-8
- two declarations with the same name, including TypeScript and Python redefinitions
- one side deleted the file, or both added it
- a JSON file whose root is not an object, or that contains comments
- a merged result that would not parse back into the expected pieces, such as two statements run onto one line

### Research basis

The idea of generic structured merge, one engine configured per language, comes from Duarte, Borba and Cavalcanti, *LastMerge: A language-agnostic structured tool for code integration* ([arXiv:2507.19687](https://arxiv.org/abs/2507.19687), 2025). Their abstract states:

> "Our results show no evidence that generic structured merge significantly impacts merge accuracy."

This supports building on generic parsers instead of a dedicated tool per language. It is not evidence about this prototype's accuracy. Their experiment compared Java tools only, and those tools merge whole syntax trees, while this prototype merges only top-level units in three languages.

### Wiring

Phase 2 reads file contents, so in Harbur it would run in the browser, at step 2 of the wiring above.

## Optional stress test

```bash
npm run fuzz
```

`scripts/fuzz.mjs` is not part of the test suite. It runs 12,000 random three-way merges (6,000 TypeScript, 6,000 Python). In every successful one it checks that each line a side added or removed is reflected in the result. It does not check line order or lone closing braces. The seed is fixed, so it should print:

```
{ merged: 5842, conflicts: 5859, refused: 299, failures: 0 }
```

`conflicts` are rejections that name what clashed; `refused` falls back to the file-level rejection. It exits with an error if any merge fails the check.

## Later phase (not built)

- Phase 3: an optional suggested resolution for real conflicts, applied only after confirmation.

## Submission gate compliance

- Only files inside `PROTOTYPE/Princess0407/` are added.
- 17 files, under 63 KB in total (limits: 500 files, 50 MiB total, 25 MiB per file).
- No secrets, credentials or `.env` files. `node_modules/` is ignored.

## License

Apache 2.0, matching `everhush/harbur`.
