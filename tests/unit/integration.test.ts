import { afterEach, describe, expect, it, vi } from "vitest"
import { APP_ENV } from "../../src/lib/app-config"
import {
	appendRepositorySnapshot,
	type RepositorySnapshot,
} from "../../src/lib/drive-state"
import * as integrationServer from "../../src/lib/integration-server"
import { hasValidIntegrationToken } from "../../src/lib/integration-server"
import { Route as snapshotRoute } from "../../src/routes/api.integrations.v1.repositories.$owner.$repo.snapshots.$revision"

const previousToken = process.env[APP_ENV.integrationReadToken]

afterEach(() => {
	vi.restoreAllMocks()
	if (previousToken === undefined)
		delete process.env[APP_ENV.integrationReadToken]
	else process.env[APP_ENV.integrationReadToken] = previousToken
})

describe("deployment integration state", () => {
	it("appends durable, monotonic exact-revision events", () => {
		const snapshot: RepositorySnapshot = {
			revision: "a".repeat(64),
			sha256: "a".repeat(64),
			archiveBytes: 123,
			driveFileId: "drive-file-1",
			createdAt: "2026-08-09T00:00:00.000Z",
			source: "pull_request.merged",
			pullRequestNumber: 7,
		}
		const first = appendRepositorySnapshot(
			{
				repositorySnapshots: {},
				integrationEvents: [],
				integrationNextCursor: 1,
			},
			"owner/repository",
			snapshot,
		)
		const second = appendRepositorySnapshot(first, "owner/repository", {
			...snapshot,
			driveFileId: "drive-file-2",
		})

		expect(second.integrationEvents.map((event) => event.cursor)).toEqual([
			1, 2,
		])
		expect(
			new Set(second.integrationEvents.map((event) => event.id)).size,
		).toBe(2)
		expect(second.repositorySnapshots["owner/repository"]).toHaveLength(2)
		expect(second.integrationNextCursor).toBe(3)
	})

	it("requires an exact constant-time bearer credential for private access", () => {
		const token = "integration-test-token-that-is-long-enough"
		process.env[APP_ENV.integrationReadToken] = token
		expect(
			hasValidIntegrationToken(new Request("https://harbur.example")),
		).toBe(false)
		expect(() =>
			hasValidIntegrationToken(
				new Request("https://harbur.example", {
					headers: {
						Authorization: "Bearer incorrect-token-that-is-long-enough",
					},
				}),
			),
		).toThrow("invalid")
		expect(
			hasValidIntegrationToken(
				new Request("https://harbur.example", {
					headers: { Authorization: `Bearer ${token}` },
				}),
			),
		).toBe(true)
	})

	it.each(["public", "private"] as const)(
		"does not cache temporary snapshot 307 redirects for %s repositories",
		async (visibility) => {
			const revision = "a".repeat(64)
			const fetchUrl =
				"https://www.googleapis.com/drive/v3/files/temp?alt=media&key=test-key"
			vi.spyOn(integrationServer, "exactSnapshotArchive").mockResolvedValue({
				link: {
					name: `demo-${revision}.zip`,
					fetchUrl,
					fileId: "temp-file-id",
					folderId: "temp-folder-id",
					permissionId: "temp-permission-id",
				},
				repository: {
					id: "owner/demo",
					name: "demo",
					visibility,
				} as Awaited<
					ReturnType<typeof integrationServer.exactSnapshotArchive>
				>["repository"],
				snapshot: {
					revision,
					sha256: revision,
					archiveBytes: 123,
					driveFileId: "drive-file-1",
					createdAt: "2026-08-09T00:00:00.000Z",
					source: "repository.created",
				},
			})
			const handlers = snapshotRoute.options.server?.handlers
			const getHandler =
				handlers && typeof handlers === "object" ? handlers.GET : undefined
			expect(getHandler).toBeTypeOf("function")
			const response = await getHandler?.({
				request: new Request(
					`https://harbur.example/api/integrations/v1/repositories/owner/demo/snapshots/${revision}`,
				),
				params: {
					owner: "owner",
					repo: "demo",
					revision,
				},
			} as never)
			if (!(response instanceof Response)) {
				throw new Error("Expected snapshot handler to return a Response.")
			}

			expect(response.status).toBe(307)
			expect(response.headers.get("Location")).toBe(fetchUrl)
			expect(response.headers.get("Cache-Control")).toBe("private, no-store")
			expect(response.headers.get("Content-Disposition")).toBe(
				`attachment; filename="demo-${revision}.zip"`,
			)
			expect(response.headers.get("ETag")).toBe(`"${revision}"`)
			expect(response.headers.get("Vary")).toBe("Authorization")
			expect(response.headers.get("X-Content-SHA256")).toBe(revision)
		},
	)
})
