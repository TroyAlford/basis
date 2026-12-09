import { Action, DDL, Graph, Security } from 'basis/server'
import { tempDirectory } from 'basis/testing'
import { run as runProcess } from 'basis/utilities'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ManagedPostgresService } from '../../libraries/server/source/ManagedPostgresService'
import { assert, assertDoctorOk, assertEslintSurface, assertMarkdownSurface, assertNodeFree, assertPatchesActive, assertStylelintSurface, initApp, makeToolPath, run } from './harness'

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
const consumerGraph = new Graph({
  entities: [{
    fields: [{ field: 'label', type: 'String' }],
    name: 'ConsumerProbe',
    security: {
      [Action.Create]: Security.Public,
      [Action.Read]: Security.Public,
    },
  }],
  schema: 'consumer_fixture',
})

const main = async (): Promise<void> => {
  const repoRoot = join(import.meta.dir, '..', '..')
  const workspace = tempDirectory('basis-consumer-')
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
    mkdirSync(join(app, 'tests with space'), { recursive: true })
    writeFileSync(join(app, 'tests with space', 'ordinary.test.ts'), `import { checksum } from 'basis/utilities'
import { expect, test } from 'bun:test'

test('basis test unit executes ordinary tests in a spaced directory', () => {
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
    assert(
      readFileSync(hookPath, 'utf8').includes('exec bun ./node_modules/.bin/basis compliance'),
      'pre-commit invokes the installed Basis executable directly',
    )
    assert((statSync(hookPath).mode & 0o111) !== 0, 'Basis pre-commit hook is executable')

    const basisBinEarly = join(app, 'node_modules', '.bin', 'basis')
    assertDoctorOk(app, env)
    const unitResult = runProcess('bun', ['basis', 'test', 'unit'], { cwd: app, env })
    assert(unitResult.exitCode === 0, 'canonical command executes the unit lane')
    assert(
      `${unitResult.stdout}\n${unitResult.stderr}`
        .includes('basis test unit executes ordinary tests in a spaced directory'),
      'canonical command executes a nested test path containing a space',
    )
    run(['bun', 'basis', 'compliance'], app, env)
    assert(
      runProcess('bun', ['basis', 'test', 'nope'], { cwd: app, env }).exitCode !== 0,
      'invalid test subcommand fails',
    )

    writeFileSync(
      join(app, 'failure.test.ts'),
      'import { expect, test } from \'bun:test\'\n\ntest(\'native failure propagates\', () => { expect(1).toBe(2) })\n',
    )
    const failedTest = runProcess('bun', ['basis', 'test', 'unit'], { cwd: app, env })
    assert(failedTest.exitCode !== 0, 'native test failure propagates through the Basis CLI')
    rmSync(join(app, 'failure.test.ts'), { force: true })

    writeFileSync(
      join(app, 'graph.ts'),
      `import { Action, Graph, Security } from 'basis/server'

const graph = new Graph({
  entities: [{
    fields: [{ field: 'label', type: 'String' }],
    name: 'ConsumerProbe',
    security: {
      [Action.Create]: Security.Public,
      [Action.Read]: Security.Public,
    },
  }],
  schema: 'consumer_fixture',
})

export default graph
`,
    )
    const modelInstall = tempDirectory('consumer-model')
    const service = new ManagedPostgresService({ installation: modelInstall })
    let sql: Bun.SQL | null = null
    try {
      const connection = await service.ensure(false)
      sql = new Bun.SQL(connection.ownerUrl)
      await sql.connect()
      const actual = await DDL.introspect(sql)
      const plan = DDL.plan({
        actual,
        appRole: 'basis_app',
        desired: consumerGraph,
      })
      const artifact = DDL.review(plan, {
        appRole: 'basis_app',
        schema: consumerGraph.schema,
        version: '0001-consumer',
      })
      mkdirSync(join(app, 'migrations'), { recursive: true })
      writeFileSync(
        join(app, 'migrations', '0001-consumer.json'),
        `${JSON.stringify(artifact, null, 2)}\n`,
      )
      writeFileSync(
        join(app, 'migrations', 'manifest.json'),
        `${JSON.stringify({ migrations: ['0001-consumer.json'], version: 'consumer-fixture-001' }, null, 2)}\n`,
      )
    } finally {
      await sql?.close().catch(() => undefined)
      await service.removeContainer().catch(() => undefined)
      await service.removeVolume().catch(() => undefined)
      rmSync(modelInstall, { force: true, recursive: true })
    }
    writeFileSync(
      join(app, 'src', 'serve.ts'),
      `import { HttpVerb, Server } from 'basis/server'
import graph from '../graph'

export const server = new Server()
  .root(import.meta.dir + '/..')
  .graph(graph)
  .database()

server.api([HttpVerb.Get], 'consumer/probe', async (_params, { db, request }) => {
  const label = new URL(request.url).searchParams.get('label') ?? ''
  return Response.json(await db.query('ConsumerProbe', {
    fields: ['label'],
    where: { label },
  }))
})
`,
    )
    writeFileSync(
      join(app, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: { jsx: 'react-jsx', lib: ['ESNext', 'DOM'] },
        extends: 'basis/tsconfig/bun.json',
        include: ['src', 'tests', 'graph.ts', 'installed.e2e.ts'],
      }, null, 2),
    )
    writeFileSync(
      join(app, 'installed.e2e.ts'),
      `import { e2e } from 'basis/testing'
import { expect } from 'bun:test'
import { randomUUID } from 'node:crypto'

const label = 'consumer-' + randomUUID()

e2e.serial('exposes the installed transactional write', async ({ database, server }) => {
  await database.create('ConsumerProbe', { label, name: label })
  const response = await server.request('/api/consumer/probe?label=' + encodeURIComponent(label))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{ label }])
})

e2e.serial('rolls back the installed write before the next test', async ({ database }) => {
  expect(await database.query('ConsumerProbe', {
    fields: ['label'],
    where: { label },
  })).toEqual([])
})
`,
    )
    run(['bun', 'basis', 'test', 'e2e'], app, env)

    run(['git', 'config', 'user.name', 'Basis Fixture'], app, env)
    run(['git', 'config', 'user.email', 'basis@example.com'], app, env)
    run(['git', 'config', 'commit.gpgsign', 'false'], app, env)
    writeFileSync(
      join(app, 'src', 'NonCompliant.ts'),
      'export const launch = (): unknown => Bun.spawn([\'bun\', \'./server.ts\'])\n',
    )
    run(['git', 'add', 'src/NonCompliant.ts'], app, env)
    const failedCommit = runProcess('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'noncompliant source'], {
      cwd: app,
      env,
    })
    assert(failedCommit.exitCode !== 0, 'noncompliant source fails the pre-commit hook')
    assert(
      `${failedCommit.stdout}\n${failedCommit.stderr}`.includes('no-direct-process-spawn'),
      'pre-commit failure reports the Basis compliance gate',
    )

    writeFileSync(join(app, 'src', 'NonCompliant.ts'), 'export const value = 1\n')
    run(['git', 'add', 'src/NonCompliant.ts'], app, env)
    run(['git', '-c', 'commit.gpgsign=false', 'commit', '-m', 'compliant source'], app, env)

    const manifestPath = join(app, 'package.json')
    const shadowManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      scripts?: Record<string, string>,
    }
    shadowManifest.scripts = { ...(shadowManifest.scripts ?? {}), basis: 'true' }
    writeFileSync(manifestPath, `${JSON.stringify(shadowManifest, null, 2)}\n`)
    writeFileSync(join(app, 'src', 'Shadow.ts'), 'export const shadow = 1\n')
    run(['git', 'add', 'package.json', 'src/Shadow.ts'], app, env)
    const shadowCommit = runProcess('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'shadowing basis script'], {
      cwd: app,
      env,
    })
    assert(shadowCommit.exitCode !== 0, 'a basis package script cannot shadow the compliance hook')
    assert(
      `${shadowCommit.stdout}\n${shadowCommit.stderr}`.includes('script named "basis"'),
      'shadowing script is reported by the actual Basis executable',
    )
    delete shadowManifest.scripts.basis
    writeFileSync(manifestPath, `${JSON.stringify(shadowManifest, null, 2)}\n`)
    run(['git', 'add', 'package.json'], app, env)
    run(['git', '-c', 'commit.gpgsign=false', 'commit', '-m', 'remove shadowing script'], app, env)

    chmodSync(hookPath, 0o644)
    assert(
      runProcess('bun', [basisBinEarly, 'doctor'], { cwd: app, env }).exitCode !== 0,
      'doctor rejects a nonexecutable pre-commit hook',
    )
    assert(
      runProcess('bun', [basisBinEarly, 'compliance'], { cwd: app, env }).exitCode !== 0,
      'compliance rejects a nonexecutable pre-commit hook',
    )
    run(['bun', 'install', '--force'], app, env)
    assert((statSync(hookPath).mode & 0o111) !== 0, 'reinstall restores executable hook permissions')
    assertDoctorOk(app, env)

    const canonicalHook = readFileSync(hookPath, 'utf8')
    writeFileSync(
      hookPath,
      canonicalHook.replace('# >>> basis:pre-commit >>>', 'exit 0\n# >>> basis:pre-commit >>>'),
    )
    chmodSync(hookPath, 0o755)
    assert(
      runProcess('bun', [basisBinEarly, 'doctor'], { cwd: app, env }).exitCode !== 0,
      'doctor rejects executable content before the Basis hook block',
    )
    assert(
      runProcess('bun', [basisBinEarly, 'compliance'], { cwd: app, env }).exitCode !== 0,
      'compliance rejects executable content before the Basis hook block',
    )
    rmSync(hookPath, { force: true })
    run(['bun', 'install', '--force'], app, env)
    assert(
      !readFileSync(hookPath, 'utf8').includes('exit 0'),
      'reinstall restores the canonical Basis hook',
    )

    writeFileSync(join(app, 'bunfig.toml'), '[test]\npreload = ["basis/testing/bun"]\n')
    assert(
      runProcess('bun', [basisBinEarly, 'doctor'], { cwd: app, env }).exitCode !== 0,
      'doctor rejects a missing development server configuration',
    )
    assert(
      runProcess('bun', [basisBinEarly, 'compliance'], { cwd: app, env }).exitCode !== 0,
      'compliance rejects a missing development server configuration',
    )
    run(['bun', 'install', '--force'], app, env)
    assert(
      readFileSync(join(app, 'bunfig.toml'), 'utf8').includes('basis/serve'),
      'reinstall restores the development server plugin',
    )

    const marker = join(app, 'native-ran.txt')
    writeFileSync(
      join(app, 'guard.test.ts'),
      [
        'import { writeFileSync } from \'node:fs\'',
        'import { test } from \'bun:test\'',
        '',
        `test('must not run', () => { writeFileSync(${JSON.stringify(marker)}, 'ran') })`,
        '',
      ].join('\n'),
    )
    writeFileSync(join(app, 'bunfig.toml'), '[serve.static]\nplugins = ["basis/serve"]\n')
    const missingPreload = runProcess('bun', ['basis', 'test', 'unit'], { cwd: app, env })
    assert(missingPreload.exitCode !== 0, 'canonical test command rejects a missing preload')
    assert(!existsSync(marker), 'native test callback did not run without the mandatory preload')
    rmSync(join(app, 'guard.test.ts'), { force: true })
    run(['bun', 'install', '--force'], app, env)
    assert(
      readFileSync(join(app, 'bunfig.toml'), 'utf8').includes('basis/testing/bun'),
      'reinstall restores the mandatory test preload',
    )

    const reversedAgents = [
      '# Application instructions',
      '',
      'Keep this application-specific guidance.',
      '',
      '<!-- <<< basis:agent-guidance <<< -->',
      'old basis section',
      '<!-- >>> basis:agent-guidance >>> -->',
      '',
    ].join('\n')
    writeFileSync(join(app, 'AGENTS.md'), reversedAgents)
    assert(
      runProcess('bun', ['install', '--force'], { cwd: app, env }).exitCode !== 0,
      'installation rejects reversed agent-guidance markers',
    )
    assert(
      readFileSync(join(app, 'AGENTS.md'), 'utf8') === reversedAgents,
      'reversed agent-guidance markers do not corrupt unrelated instructions',
    )
    writeFileSync(
      join(app, 'AGENTS.md'),
      '# Application instructions\n\nKeep this application-specific guidance.\n',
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
    assert(
      readFileSync(hookPath, 'utf8').includes('exec bun ./node_modules/.bin/basis compliance'),
      'reinstall restores the canonical pre-commit hook',
    )
    assert(
      readFileSync(join(app, 'bunfig.toml'), 'utf8').includes('basis/testing/bun'),
      'reinstall restores the mandatory test preload',
    )
    assertDoctorOk(app, env)
    run(['bun', 'basis', 'compliance'], app, env)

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
     * A Basis installation below an existing Git root cannot own the effective
     * hook. Installation must fail instead of reporting a partial environment.
     */
    const parent = join(workspace, 'git-parent')
    initApp(parent, spec)
    const nested = join(parent, 'nested-app')
    initApp(nested, spec)
    rmSync(join(nested, '.git'), { force: true, recursive: true })
    const nestedFailure = runProcess('bun', ['install'], { cwd: nested, env })
    assert(nestedFailure.exitCode !== 0, 'non-root Git installation fails')
    assert(
      `${nestedFailure.stdout}\n${nestedFailure.stderr}`.includes('Git repository root'),
      'non-root Git installation names the required remediation',
    )

    /*
     * A consumer that declares a host capability the machine cannot provide
     * must fail the install loudly, naming the capability, rather than settling
     * into a state that looks installed but cannot run.
     */
    const rejected = join(workspace, 'rejected')
    initApp(rejected, spec, { hostDependencies: ['basis-missing-host-command'] })
    const failure = runProcess('bun', ['install'], { cwd: rejected, env })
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

await main()
