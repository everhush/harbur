import { JSDOM } from "jsdom"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { PullsPanel } from "../../src/components/app-pages/PullsPanel"
import { ANONYMOUS_ACTOR } from "../../src/lib/auth"
import type { PullRequestState } from "../../src/lib/pulls"
import { createRepositoryManifest } from "../../src/lib/repositories"
import type { Actor } from "../../src/lib/types"

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<typeof import("@tanstack/react-router")>()),
	useNavigate: () => vi.fn(),
}))

const now = "2026-12-25T00:00:00.000Z"
const author = {
	id: "author",
	email: "author@example.com",
	role: "user",
} as const
const repository = createRepositoryManifest({
	owner: "demo-owner",
	name: "demo",
	rootFolderId: "demo-folder",
	files: [],
	now,
})
repository.maintainers.push(
	{ userId: "triager", email: "triager@example.com", permissions: ["triage"] },
	{ userId: "reviewer", email: "reviewer@example.com", permissions: ["merge"] },
)
repository.access.push({
	email: "collaborator@example.com",
	addedAt: now,
	addedBy: "owner@example.com",
})

function actor(id: string): Actor {
	return { id, email: `${id}@example.com`, role: "user" }
}

describe("pull request Close button", () => {
	it.each<[string, Actor, PullRequestState, boolean]>([
		["signed-in viewer", actor("viewer"), "open", true],
		["merge-only maintainer", actor("reviewer"), "open", true],
		["anonymous viewer", ANONYMOUS_ACTOR, "open", true],
		["PR author", author, "open", false],
		["triage maintainer", actor("triager"), "open", false],
		[
			"collaborator with repository access",
			actor("collaborator"),
			"open",
			false,
		],
		["author of a closed PR", author, "closed", true],
	])(
		"shows the correct disabled state for %s",
		(_, viewer, state, disabled) => {
			const unused = async () => {
				throw new Error("Unexpected action while rendering")
			}
			const markup = renderToStaticMarkup(
				<PullsPanel
					actor={viewer}
					owner={repository.owner}
					repo={repository.name}
					repository={repository}
					users={{}}
					pullRequests={[
						{
							id: "pr-1",
							number: 1,
							authorEmail: author.email,
							title: "Test change",
							body: "",
							state,
							createdAt: now,
							comments: [],
						},
					]}
					pullRequestDiffs={{}}
					itemNumber={1}
					onCreatePullRequest={unused}
					onComment={unused}
					onEditMessage={unused}
					onEditTitle={unused}
					onReview={unused}
					onClose={unused}
					onDownloadArchive={unused}
					onMerge={unused}
					onSignIn={unused}
					uploadProgress={null}
				/>,
			)
			const { window } = new JSDOM(markup)
			const close = Array.from(window.document.querySelectorAll("button")).find(
				(button) => button.textContent === "Close",
			)
			expect(close?.disabled).toBe(disabled)
			window.close()
		},
	)
})
