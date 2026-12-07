import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const example = fileURLToPath(new URL('../exampleSite/', import.meta.url))
const headerFiles = ['netlify.toml', 'server.toml']

function readPolicy (file) {
  const contents = readFileSync(file, 'utf8')
  const header = /Content-Security-Policy = """([\s\S]*?)"""/.exec(contents)
  assert.ok(header, file)
  const directives = header[1].replace(/\\\r?\n/g, '').split(';')
    .map(directive => directive.trim().split(/\s+/))
    .filter(([name]) => name !== '')
  return Object.fromEntries(directives.map(([name, ...sources]) => [name, sources]))
}

function build (config) {
  const output = mkdtempSync(path.join(os.tmpdir(), 'mod-csp-ports-'))
  try {
    const result = spawnSync('hugo', ['-e', 'production', '--minify', '--noBuildLock', '--config', config], {
      cwd: example,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      timeout: 30000,
      env: {
        ...process.env,
        HUGO_PUBLISHDIR: path.join(output, 'public'),
        HUGO_RESOURCEDIR: path.join(output, 'resources')
      }
    })
    assert.ifError(result.error)
    const log = result.stdout + result.stderr
    assert.equal(result.status, 0, log)
    const policies = headerFiles.map(name => readPolicy(path.join(output, 'public', name)))
    assert.deepEqual(policies[0], policies[1])
    return { policy: policies[0], log }
  } finally {
    rmSync(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

test('generated headers retain configured CSP ports and reject malformed sources', () => {
  const { policy: original } = build('hugo.toml')
  const { policy, log } = build('hugo.toml,../tests/csp-ports.toml')
  const acceptedPorts = [
    'http://localhost:18433', 'http://127.0.0.1:18434', 'widget.example:8443',
    'https://*.cards.example:8443', 'https://root.example:08443/',
    'https://edge.example:65535', 'https://zero.example:0',
    'https://preview.example:*', 'https://*.preview.example:*'
  ]
  const malformed = [
    'https://empty.example:', 'https://letters.example:eighty', 'https://sign.example:-1',
    'https://range.example:65536', 'https://huge.example:99999999999999999999',
    'https://many.example:443:444', 'https://user@authority.example:8443',
    'https://bad_label.example:8443', 'https://empty..label.example:8443',
    'https://subpath.example:8443/frame', 'https://query.example:8443/?x=1',
    'https://fragment.example:8443/#frame', 'https://space.example: 8443',
    '//relative.example:8443'
  ]
  assert.deepEqual(policy['frame-src'], ["'self'", 'https://existing.example', ...acceptedPorts])
  for (const source of acceptedPorts) assert.ok(!log.includes("Unsupported source value '" + source + "'"), source)
  for (const source of malformed) assert.ok(log.includes("Unsupported source value '" + source + "'"), source)

  const { 'frame-src': _frames, 'script-src': scripts, ...other } = policy
  const { 'script-src': originalScripts, ...originalOther } = original
  assert.deepEqual(scripts, [...originalScripts, "'strict-dynamic'", "'nonce-Q1NQ'", "'sha256-QUJDRA=='"])
  assert.deepEqual(other, originalOther)
})
