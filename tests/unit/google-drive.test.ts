import { afterEach, describe, expect, it, vi } from "vitest"
import { ensureGoogleDriveResultsFolder } from "../../src/lib/google-drive"

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	})
}

const nestedFolder = {
	id: "nested-shared-folder",
	name: "Harbur",
	parents: ["shared-parent-id"],
}

const rootFolder = {
	id: "root-harbur-folder",
	name: "Harbur",
	parents: ["root"],
}

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
})

describe("ensureGoogleDriveResultsFolder", () => {
	it("restricts the lookup to root-level folders and returns the root folder", async () => {
		let requestedQuery: string | null = null

		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				const url = new URL(String(input))
				requestedQuery = url.searchParams.get("q")

				const files = requestedQuery?.includes("'root' in parents")
					? [rootFolder]
					: [nestedFolder, rootFolder]

				return jsonResponse({ files })
			}),
		)

		const folder = await ensureGoogleDriveResultsFolder("fake-access-token")

		expect(requestedQuery).toContain("'root' in parents")
		expect(folder.id).toBe("root-harbur-folder")
	})

	it("does not reuse a nested folder and creates a new root-level folder instead", async () => {
		const createdFolder = {
			id: "newly-created-root-folder",
			name: "Harbur",
			webViewLink: "https://drive.google.com/newly-created-root-folder",
		}

		const fetchMock = vi.fn(
			async (input: string | URL | Request, init?: RequestInit) => {
				if (init?.method === "POST") {
					return jsonResponse(createdFolder)
				}

				const url = new URL(String(input))
				const query = url.searchParams.get("q") ?? ""
				const files = query.includes("'root' in parents") ? [] : [nestedFolder]

				return jsonResponse({ files })
			},
		)
		vi.stubGlobal("fetch", fetchMock)

		const folder = await ensureGoogleDriveResultsFolder("fake-access-token")

		expect(folder.id).toBe("newly-created-root-folder")
		const postCalls = fetchMock.mock.calls.filter(
			([, init]) => (init as RequestInit | undefined)?.method === "POST",
		)
		expect(postCalls).toHaveLength(1)
	})
})
