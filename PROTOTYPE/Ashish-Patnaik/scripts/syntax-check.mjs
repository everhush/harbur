import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dirname, "..")
const files = []

function walk(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === ".data" || entry.name === ".tmp") continue
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) walk(full)
		else if (entry.name.endsWith(".mjs") || entry.name.endsWith(".js")) files.push(full)
	}
}

walk(root)
for (const file of files) {
	execFileSync(process.execPath, ["--check", file], { stdio: "inherit" })
}
console.log(`Syntax check passed for ${files.length} JavaScript module(s).`)
