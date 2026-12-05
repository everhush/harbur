import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { APP_ENV, APP_SESSION } from "../../src/lib/app-config"
import { getAppSession } from "../../src/lib/session.server"

const jar = vi.hoisted(() => new Map<string, string>())
vi.mock("@tanstack/react-start/server", () => ({
	getCookie: (name: string) => jar.get(name),
	setCookie: (name: string, value: string) => {
		jar.set(name, value)
	},
}))

describe("encrypted application sessions", () => {
	beforeEach(() => {
		jar.clear()
		vi.stubEnv(
			APP_ENV.googleDriveClientSecret,
			"test-only-session-secret-not-used-in-production",
		)
	})
	afterEach(() => vi.unstubAllEnvs())

	it("persists an authenticated user in a sealed cookie and destroys it on logout", async () => {
		const session = await getAppSession()
		expect(session.user).toBeUndefined()
		session.user = { id: "user-1", email: "test@example.com", role: "user" }
		await session.save()
		const name = `${APP_SESSION.developmentCookieName}_v2`
		expect(jar.get(name)).not.toContain("test@example.com")
		expect((await getAppSession()).user).toEqual(session.user)
		;(await getAppSession()).destroy()
		expect((await getAppSession()).user).toBeUndefined()
	})

	it("does not trust a legacy or tampered session cookie", async () => {
		jar.set(APP_SESSION.developmentCookieName, "legacy-cookie")
		jar.set(`${APP_SESSION.developmentCookieName}_v2`, "invalid-cookie")
		expect((await getAppSession()).user).toBeUndefined()
	})

	it("fails closed without a configured secret", async () => {
		vi.stubEnv(APP_ENV.googleDriveClientSecret, "")
		await expect(getAppSession()).rejects.toThrow("not configured")
	})
})
