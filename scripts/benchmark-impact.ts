#!/usr/bin/env bun
/* eslint-disable no-console -- this is an operator-facing benchmark command. */
import { run } from 'basis/utilities'
import { join } from 'node:path'

// Measure the proposed policy locally. CI reads the trusted merge-base version.
const root = join(import.meta.dir, '..')
const baseRef = process.argv[2] ?? 'origin/main'
const start = performance.now()
const result = run(process.execPath, [
  join(root, '.github/actions/change-impact/main.ts'),
  '--cwd',
  root,
  '--base-ref',
  baseRef,
  '--head-sha',
  'HEAD',
  '--config-path',
  '.github/ci-impact.json',
  '--config-source',
  'head',
], { cwd: root })

const elapsed = performance.now() - start
if (result.exitCode !== 0) {
  console.error(result.stderr.trim())
  process.exit(result.exitCode)
}

const decision = JSON.parse(result.stdout) as {
  changedFiles: unknown[],
  docsOnly: boolean,
  suites: Record<string, { needed: boolean, reason: string, selectedTests: string[] }>,
}

console.log('\n# Change-impact preflight benchmark\n')
console.log(`- Date: ${new Date().toISOString()}`)
console.log(`- Base ref: ${baseRef}`)
console.log(`- Changed files: ${decision.changedFiles.length}`)
console.log(`- Docs only: ${decision.docsOnly}`)
console.log(`- Analyzer wall clock: ${(elapsed / 1000).toFixed(3)} s`)
console.log('')
console.log('| Suite | Needed | Reason | Selected tests |')
console.log('| --- | --- | --- | --- |')
for (const [key, suite] of Object.entries(decision.suites)) {
  console.log(`| ${key} | ${suite.needed} | ${suite.reason} | ${suite.selectedTests.length} |`)
}
console.log('')
