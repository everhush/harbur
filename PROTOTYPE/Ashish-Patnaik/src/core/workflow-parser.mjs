/**
 * Lightweight parser for familiar `.github/workflows/*.yml` definitions.
 * Extracts workflow name, triggers, jobs, runner labels, steps, artifacts, and release hints
 * without needing a heavy YAML dependency or modifying external runners.
 */
export function parseWorkflowYaml(path, yamlText) {
	const lines = yamlText.replace(/\r\n/g, "\n").split("\n")
	const result = {
		path,
		name: path.split("/").pop()?.replace(/\.ya?ml$/i, "") ?? "workflow",
		triggers: [],
		jobs: [],
		publishesArtifacts: false,
		publishesRelease: false,
	}

	let section = null
	let currentJob = null
	let currentStep = null

	const clean = (value) => value.trim().replace(/^["']|["']$/g, "")

	for (const rawLine of lines) {
		const line = rawLine.replace(/\s+#.*$/, "")
		if (!line.trim() || line.trim().startsWith("#")) continue

		const indent = rawLine.search(/\S/)
		const trimmed = line.trim()

		if (indent === 0) {
			if (trimmed.startsWith("name:")) {
				result.name = clean(trimmed.slice(5))
				section = null
			} else if (trimmed.startsWith("on:")) {
				const inline = trimmed.slice(3).trim()
				if (inline.startsWith("[") && inline.endsWith("]")) {
					result.triggers = inline
						.slice(1, -1)
						.split(",")
						.map((t) => clean(t))
						.filter(Boolean)
					section = null
				} else if (inline) {
					result.triggers = [clean(inline)]
					section = null
				} else {
					section = "on"
				}
			} else if (trimmed === "jobs:") {
				section = "jobs"
				currentJob = null
				currentStep = null
			} else {
				section = null
			}
			continue
		}

		if (section === "on") {
			const triggerMatch = /^([a-zA-Z0-9_-]+):/.exec(trimmed)
			if (triggerMatch && indent <= 4) {
				result.triggers.push(triggerMatch[1])
			} else if (trimmed.startsWith("- ")) {
				result.triggers.push(clean(trimmed.slice(2)))
			}
			continue
		}

		if (section === "jobs") {
			if (indent === 2 && /^[a-zA-Z0-9_-]+:$/.test(trimmed)) {
				currentJob = {
					id: trimmed.slice(0, -1),
					name: trimmed.slice(0, -1),
					runsOn: "ubuntu-latest",
					steps: [],
				}
				result.jobs.push(currentJob)
				currentStep = null
				continue
			}
			if (!currentJob) continue
			if (indent === 4) {
				if (trimmed.startsWith("name:")) {
					currentJob.name = clean(trimmed.slice(5))
				} else if (trimmed.startsWith("runs-on:")) {
					currentJob.runsOn = clean(trimmed.slice(8))
				}
			}
			if (trimmed.startsWith("- name:")) {
				currentStep = { name: clean(trimmed.slice(7)), run: "", uses: "", expectedExit: 0 }
				currentJob.steps.push(currentStep)
			} else if (trimmed.startsWith("- run:")) {
				currentStep = { name: "Run command", run: clean(trimmed.slice(6)), uses: "", expectedExit: 0 }
				currentJob.steps.push(currentStep)
			} else if (trimmed.startsWith("- uses:")) {
				const uses = clean(trimmed.slice(7))
				currentStep = { name: `Action ${uses}`, run: "", uses, expectedExit: 0 }
				currentJob.steps.push(currentStep)
				if (/upload-artifact/i.test(uses)) result.publishesArtifacts = true
				if (/release/i.test(uses)) result.publishesRelease = true
			} else if (currentStep) {
				if (trimmed.startsWith("run:")) {
					currentStep.run = clean(trimmed.slice(4))
				} else if (trimmed.startsWith("uses:")) {
					currentStep.uses = clean(trimmed.slice(5))
					if (/upload-artifact/i.test(currentStep.uses)) result.publishesArtifacts = true
					if (/release/i.test(currentStep.uses)) result.publishesRelease = true
				} else if (trimmed.startsWith("name:")) {
					currentStep.name = clean(trimmed.slice(5))
				} else if (/^artifact:/i.test(trimmed)) {
					result.publishesArtifacts = true
				} else if (/^release:/i.test(trimmed)) {
					result.publishesRelease = true
				}
			}
		}
	}

	if (result.triggers.length === 0) {
		result.triggers = ["snapshot", "workflow_dispatch"]
	}
	return result
}

export function discoverWorkflowsFromFiles(files) {
	return files
		.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(f.path))
		.map((f) => parseWorkflowYaml(f.path, f.data.toString("utf8")))
}
