import { getCookie, setCookie } from "@tanstack/react-start/server"
import { getIronSession } from "iron-session"
import { createHash } from "node:crypto"
import { APP_ENV, APP_SESSION } from "./app-config"
import type { Actor } from "./types"

type AppSession = {
	user?: {
		id: string
		email: string
		role: Actor["role"]
	}
}

// The stable TanStack Start release removed the old encrypted-session API.
// A new cookie name prevents accidental acceptance of legacy cookie formats.
export async function getAppSession() {
	const secret = process.env[APP_ENV.googleDriveClientSecret]
	if (!secret) {
		throw new Error("Server Google client secret is not configured.")
	}
	const production = process.env.NODE_ENV === "production"
	return await getIronSession<AppSession>(
		{ read: getCookie, write: setCookie },
		{
			password: createHash("sha256")
				.update(`${APP_SESSION.passwordPrefix}:v2:${secret}`)
				.digest("hex"),
			cookieName: `${production ? APP_SESSION.productionCookieName : APP_SESSION.developmentCookieName}_v2`,
			ttl: APP_SESSION.maxAgeSeconds,
			cookieOptions: {
				httpOnly: true,
				sameSite: "lax",
				secure: production,
				path: "/",
			},
		},
	)
}
