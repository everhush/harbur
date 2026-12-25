import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { createHarburServer } from "../src/server.mjs"
import { LocalSnapshotAdapter } from "../src/storage/adapter.mjs"
import { seedDemoData } from "./seed-demo.mjs"

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "harbur-bench-"))
const storage = new LocalSnapshotAdapter(tmpDir)
const harbur = await createHarburServer({ storage, runnerUrl: null })
await seedDemoData(harbur.store)
const { url } = await harbur.listen(0, "127.0.0.1")

async function measure(label, fn, iterations = 100) {
	const times = []
	for (let i = 0; i < iterations; i++) {
		const t0 = performance.now()
		await fn()
		times.push(performance.now() - t0)
	}
	times.sort((a, b) => a - b)
	const p50 = times[Math.floor(times.length * 0.5)].toFixed(2)
	const p95 = times[Math.floor(times.length * 0.95)].toFixed(2)
	const avg = (times.reduce((a, b) => a + b, 0) / times.length).toFixed(2)
	console.log(`${label.padEnd(36)} avg=${avg}ms  p50=${p50}ms  p95=${p95}ms  (${iterations} reqs)`)
}

try {
	await measure("GET /api/v2/capabilities", () => fetch(`${url}/api/v2/capabilities`).then((r) => r.text()))
	await measure("GET /api/v2/repos", () => fetch(`${url}/api/v2/repos`).then((r) => r.text()))
	await measure("GET .../snapshots/latest/files", () =>
		fetch(`${url}/api/v2/repos/harbur-demo/web-toolkit/snapshots/latest/files`).then((r) => r.text()),
	)
	await measure("GET .../pulls/2/diff", () =>
		fetch(`${url}/api/v2/repos/harbur-demo/web-toolkit/pulls/2/diff`).then((r) => r.text()),
	)
	const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1)
	console.log(`\nProcess RSS memory: ${rssMb} MB (zero runtime dependencies, zero DB)`)
} finally {
	await harbur.close()
	await fs.rm(tmpDir, { recursive: true, force: true })
}
