import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assert, assertDoctorOk, assertEslintSurface, assertMarkdownSurface, assertNodeFree, assertPatchesActive, assertStylelintSurface, initApp, makeTempDir, makeToolPath, run, runAllowFailure } from './harness'

/**
 * A minimal package manifest, used for assertions.
 */
interface PackageManifest {
  /** Bun-owned patch map; must stay empty in the consumer. */
  patchedDependencies?: Record<string, string>,
  /** Packages Bun is allowed to run install lifecycle scripts for. */
  trustedDependencies?: string[],
}

/**
 * Runs the full clean-install contract against the current checkout:
 * a trusted Git install, a genuinely Node-free PATH, `basis doctor`, host
 * lint/typecheck, a true clean reinstall, and strict isolated linking.
 */
const main = (): void => {
  const repoRoot = join(import.meta.dir, '..', '..')
  const workspace = makeTempDir('basis-consumer-')
  const source = join(workspace, 'basis-source')
  const tag = 'basis-self-install-e2e'
  const { path } = makeToolPath(workspace)
  const env = { PATH: path }

  try {
    run(['git', 'clone', '--quiet', '--local', '--no-hardlinks', repoRoot, source], workspace, env)
    // Force a lightweight tag so the fixture works even on hosts that enable
    // global tag signing (which would otherwise require a tag message).
    run(['git', '-c', 'tag.gpgsign=false', 'tag', tag], source, env)
    const spec = `git+file://${source}#${tag}`

    /*
     * Trusted install into a fresh host via the documented command. The hook
     * applies Basis-owned patches and validates declared host dependencies; it
     * provisions no browser, because snapshot capture runs Chromium in Docker.
     */
    const app = join(workspace, 'app')
    initApp(app, spec, { includeBasis: false })
    assert(
      !existsSync(join(app, 'mise.toml')),
      'the clean install must not require a consumer toolchain file',
    )
    writeFileSync(
      join(app, 'AGENTS.md'),
      '# Application instructions\n\nKeep this application-specific guidance.\n',
    )
    writeFileSync(join(app, 'ordinary.test.ts'), `import { checksum } from 'basis/utilities'
import { expect, test } from 'bun:test'

test('basis test unit executes ordinary tests', () => {
  expect(checksum('consumer')).toHaveLength(64)
})
`)
    run(['bun', 'add', '--dev', '--trust', spec], app)

    const installedBunfig = readFileSync(join(app, 'bunfig.toml'), 'utf8')
    assert(installedBunfig.includes('basis/serve'), 'development server plugin installed')
    assert(installedBunfig.includes('basis/testing/bun'), 'mandatory test preload installed')
    const installedAgents = readFileSync(join(app, 'AGENTS.md'), 'utf8')
    assert(installedAgents.includes('Keep this application-specific guidance.'), 'unrelated agent guidance preserved')
    assert(
      installedAgents.split('<!-- >>> basis:agent-guidance >>> -->').length === 2,
      'one Basis agent-guidance section installed',
    )
    const hookPath = resolve(app, run(['git', 'rev-parse', '--git-path', 'hooks/pre-commit'], app, env).trim())
    assert(existsSync(hookPath), 'Basis pre-commit hook installed')
    assert(readFileSync(hookPath, 'utf8').includes('bun basis compliance'), 'pre-commit invokes Basis compliance')

    const basisBinEarly = join(app, 'node_modules', '.bin', 'basis')
    assertDoctorOk(app, env)
    run(['bun', basisBinEarly, 'test', 'unit'], app, env)
    run(['bun', basisBinEarly, 'compliance'], app, env)

    writeFileSync(
      join(app, 'failure.test.ts'),
      'import { expect, test } from \'bun:test\'\n\ntest(\'native failure propagates\', () => { expect(1).toBe(2) })\n',
    )
    const failedTest = runAllowFailure(['bun', basisBinEarly, 'test', 'unit'], app, env)
    assert(failedTest.exitCode !== 0, 'native test failure propagates through the Basis CLI')
    rmSync(join(app, 'failure.test.ts'), { force: true })

    run(['git', 'config', 'user.name', 'Basis Fixture'], app, env)
    run(['git', 'config', 'user.email', 'basis@example.com'], app, env)
    run(['git', 'config', 'commit.gpgsign', 'false'], app, env)
    writeFileSync(
      join(app, 'src', 'NonCompliant.ts'),
      'export const launch = (): unknown => Bun.spawn([\'bun\', \'./server.ts\'])\n',
    )
    run(['git', 'add', 'src/NonCompliant.ts'], app, env)
    const failedCommit = runAllowFailure(
      ['git', '-c', 'commit.gpgsign=false', 'commit', '-m', 'noncompliant source'],
      app,
      env,
    )
    assert(failedCommit.exitCode !== 0, 'noncompliant source fails the pre-commit hook')
    assert(
      `${failedCommit.stdout}\n${failedCommit.stderr}`.includes('no-direct-process-spawn'),
      'pre-commit failure reports the Basis compliance gate',
    )

    writeFileSync(join(app, 'src', 'NonCompliant.ts'), 'export const value = 1\n')
    run(['git', 'add', 'src/NonCompliant.ts'], app, env)
    run(['git', '-c', 'commit.gpgsign=false', 'commit', '-m', 'compliant source'], app, env)

    writeFileSync(
      join(app, 'AGENTS.md'),
      '# Application instructions\n\nKeep this application-specific guidance.\n',
    )
    rmSync(hookPath, { force: true })
    writeFileSync(join(app, 'bunfig.toml'), '[serve.static]\nplugins = ["basis/serve"]\n')
    assert(
      runAllowFailure(['bun', basisBinEarly, 'doctor'], app, env).exitCode !== 0,
      'doctor fails without mandatory configuration',
    )
    assert(
      runAllowFailure(['bun', basisBinEarly, 'compliance'], app, env).exitCode !== 0,
      'compliance fails without mandatory configuration',
    )

    run(['bun', 'install', '--force'], app, env)
    const restoredAgents = readFileSync(join(app, 'AGENTS.md'), 'utf8')
    assert(
      restoredAgents.includes('Keep this application-specific guidance.'),
      'reinstall preserves unrelated agent guidance',
    )
    assert(
      restoredAgents.split('<!-- >>> basis:agent-guidance >>> -->').length === 2,
      'reinstall does not duplicate the Basis agent-guidance section',
    )
    assert(readFileSync(hookPath, 'utf8').includes('bun basis compliance'), 'reinstall restores the pre-commit hook')
    assert(
      readFileSync(join(app, 'bunfig.toml'), 'utf8').includes('basis/testing/bun'),
      'reinstall restores the mandatory test preload',
    )
    assertDoctorOk(app, env)
    run(['bun', basisBinEarly, 'compliance'], app, env)

    mkdirSync(join(app, 'emitters'), { recursive: true })
    writeFileSync(join(app, 'graph.ts'), `import { FieldType, Graph } from 'basis/server'

export default new Graph({
  entities: [{
    fields: [{ field: 'title', type: FieldType.String }],
    name: 'EmitThing',
  }],
})
`)
    writeFileSync(join(app, 'emitters', 'custom.ts'), `import { emitter } from 'basis/codegen'

export default emitter({ extension: 'txt', folder: 'custom' }, graph => [{
  content: graph.definitions.entities.map(entity => entity.name).join('\\n'),
  name: 'summary',
}])
`)

    run(['bun', basisBinEarly, 'emit'], app, env)
    assert(existsSync(join(app, 'generated', 'typescript', 'index.ts')), 'built-in TypeScript emitter ran')
    assert(existsSync(join(app, 'generated', 'json-schema', 'schemas.json')), 'built-in JSON Schema emitter ran')
    assert(
      readFileSync(join(app, 'generated', 'custom', 'summary.txt'), 'utf8').includes('EmitThing'),
      'application emitter received the constructed Graph',
    )
    rmSync(join(app, 'generated'), { force: true, recursive: true })

    assertNodeFree(app, env)
    assertEslintSurface(app, env)
    assertStylelintSurface(app, env)
    assertMarkdownSurface(app, env)
    assertPatchesActive(app)
    assertDoctorOk(app, env)

    const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as PackageManifest
    assert((manifest.trustedDependencies ?? []).includes('basis'), 'basis is trusted')
    assert(
      Object.keys(manifest.patchedDependencies ?? {}).length === 0,
      'consumer has no copied patchedDependencies',
    )

    const basisBin = join(app, 'node_modules', '.bin', 'basis')
    run(['bun', basisBin, 'lint'], app, env)

    // A consumer repo with no ESLint config still lints: Basis supplies its own.
    rmSync(join(app, 'eslint.config.mjs'), { force: true })
    run(['bun', basisBin, 'lint'], app, env)

    run(['bun', basisBin, 'typecheck'], app, env)
    assert(
      existsSync(join(app, 'generated', 'custom', 'summary.txt')),
      'typecheck lifecycle automatically reran application emitters',
    )

    // True clean reinstall: drop node_modules and the lockfile, install again.
    rmSync(join(app, 'node_modules'), { force: true, recursive: true })
    rmSync(join(app, 'bun.lock'), { force: true })
    run(['bun', 'install'], app)
    assertPatchesActive(app)
    assertDoctorOk(app, env)

    // Strict isolated linking must be patched as well.
    const isolated = join(workspace, 'isolated')
    initApp(isolated, spec)
    run(['bun', 'install', '--linker=isolated'], isolated)
    assertNodeFree(isolated, env)
    assertEslintSurface(isolated, env)
    assertStylelintSurface(isolated, env)
    assertPatchesActive(isolated)
    assertDoctorOk(isolated, env)

    /*
     * A consumer that declares a host capability the machine cannot provide
     * must fail the install loudly, naming the capability, rather than settling
     * into a state that looks installed but cannot run.
     */
    const rejected = join(workspace, 'rejected')
    initApp(rejected, spec, { hostDependencies: ['basis-missing-host-command'] })
    const failure = runAllowFailure(['bun', 'install'], rejected, env)
    assert(failure.exitCode !== 0, 'install fails when a declared host dependency is missing')
    const output = `${failure.stdout}\n${failure.stderr}`
    assert(output.includes('basis-missing-host-command'), 'install names the missing host dependency')

    process.stdout.write(`[basis] consumer self-install: ok (${workspace})\n`)
  } finally {
    if (process.env.BASIS_KEEP_FIXTURE === '1') {
      process.stdout.write(`[basis] fixture kept at ${workspace}\n`)
    } else {
      rmSync(workspace, { force: true, recursive: true })
    }
  }
}

main()
