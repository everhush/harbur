import { generateToken } from "../src/core/crypto.mjs"
import { createHarburServer } from "../src/server.mjs"
import { createExternalRunner } from "../runner/external-runner.mjs"
import { seedDemoData } from "./seed-demo.mjs"

const port = Number(process.env.PORT || 4310)
const runnerPort = Number(process.env.RUNNER_PORT || 4320)
const hmacSecret = process.env.HARBUR_HMAC_SECRET || generateToken("demo_hmac")

const runner = await createExternalRunner({ hmacSecret })
const runnerInfo = await runner.listen(runnerPort, "127.0.0.1")

const harbur = await createHarburServer({
	hmacSecret,
	runnerUrl: runnerInfo.url,
	env: { ...process.env, PORT: String(port), HARBUR_RUNNER_URL: runnerInfo.url },
})
await seedDemoData(harbur.store, runnerInfo.url)
const serverInfo = await harbur.listen(port, "127.0.0.1")

console.log(`
╔══════════════════════════════════════════════════════════════╗
║  Harbur GSoC 2027 Prototype — Ready!                         ║
╠══════════════════════════════════════════════════════════════╣
║  Web Workspace:    ${serverInfo.url.padEnd(40)}║
║  OpenAPI 3.1 Spec: ${(serverInfo.url + "/api/v2/openapi.json").padEnd(40)}║
║  Remote MCP:       ${(serverInfo.url + "/api/v2/mcp").padEnd(40)}║
║  External Runner:  ${runnerInfo.url.padEnd(40)}║
║  Storage Adapter:  ${harbur.store.storage.name.padEnd(40)}║
╚══════════════════════════════════════════════════════════════╝
Demo Admin Token (local only): harbur_demo_admin_local_only_0001
Press Ctrl+C to stop both processes cleanly.
`)

const shutdown = async () => {
	await harbur.close()
	await runner.close()
	process.exit(0)
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)
