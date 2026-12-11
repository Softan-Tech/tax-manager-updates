'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const crypto = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')

async function run() {
  const [mode, archive] = process.argv.slice(2)
  const home = process.env.TAX_MANAGER_HOME
  const install = process.env.INSTALL_ROOT
  const tools = path.join(install, 'tools/nssm')
  const { update } = require(path.join(tools, 'web-updater.js'))
  const { probe, probeWebRelease } = require(path.join(tools, 'local-service-probes.js'))
  const configFile = path.join(home, 'updates/config.json')
  const configBytes = fs.readFileSync(configFile)
  const config = JSON.parse(configBytes)
  const runtime = JSON.parse(fs.readFileSync(path.join(home, 'config.json')))
  assert.equal(runtime.app.APP_MODE, 'production')
  assert.equal(runtime.db.DB_DIALECT, 'sqlite')
  assert.equal(config.manifestUrl, 'https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable/latest-web.json')
  const origin = `http://${process.env.PUBLIC_HOST}:5173`
  assert.equal(new URL(config.uiHealthUrl).origin, origin)

  async function waitFor(check, timeout = 120000, deliberateFailure) {
    const until = Date.now() + timeout
    let lastError
    while (Date.now() < until) {
      try {
        if (await check()) return
      } catch (error) {
        if (error === deliberateFailure) throw error
        lastError = error
      }
      await delay(1000)
    }
    throw lastError || new Error('Timed out waiting for real Windows services.')
  }

  const checkRelease = version => waitFor(async () => {
    const status = await probe(config.serverStatusUrl)
    assert.equal(status.version, version)
    assert.equal(status.ready, true)
    await probeWebRelease(config.uiHealthUrl, version)
    const script = await fetch(origin + '/config.js')
    assert.equal(script.status, 200)
    assert.equal(script.headers.get('X-Tax-Manager-Service'), 'ui')
    assert.match(await script.text(), /VITE_API_URL: window\.location\.origin/)
    assert.equal(fs.existsSync(path.join(home, 'update-maintenance.json')), false)
    return true
  }, 40000)

  if (mode === 'fresh') {
    await checkRelease('2.1.2')
    assert.equal(new URL(config.serverStatusUrl).hostname, process.env.SERVER_HOST)
    assert.match(fs.readFileSync(path.join(install, 'web/renderer/config.js'), 'utf8'), /\? 5278 : 5277/)
    await update(config, true)
    console.log('Fresh 2.1.2 installation and LAN-bound UI/backend passed.')
    return
  }

  await checkRelease('2.1.0')
  const db = path.join(home, 'database.sqlite')
  const record = query => JSON.parse(execFileSync(process.execPath, ['-e', `
    const [modulePath,file,sql]=process.argv.slice(1)
    const { Database }=require(modulePath)
    const database=new Database(file, error=>{
      if(error) throw error
      database.get(sql,(failure,row)=>{
        if(failure) throw failure
        database.close(failure=>{
          if(failure) throw failure
          console.log(JSON.stringify(row ?? null))
        })
      })
    })
  `, path.join(install, 'node_modules/sqlite3'), db, query], { encoding: 'utf8' }))
  record('CREATE TABLE release_smoke_guard (marker TEXT NOT NULL)')
  record("INSERT INTO release_smoke_guard VALUES ('retained on release change')")

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  const url = new URL(path.basename(archive), config.manifestUrl).href
  const payload = Buffer.from(JSON.stringify({
    version: '2.1.2', minVersion: '2.1.0', channel: 'stable', platform: 'win32', arch: 'x64',
    url, databaseBackwardCompatible: true, sha256: crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex'),
  }))
  const candidateManifest = {
    payload: payload.toString('base64'),
    signature: crypto.sign(null, payload, privateKey).toString('base64'),
  }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (request, options) => {
    if (request !== config.manifestUrl) return realFetch(request, options)
    const response = new Response(JSON.stringify(candidateManifest))
    Object.defineProperty(response, 'url', { value: request })
    return response
  }
  config.publicKey = publicKey.export({ type: 'spki', format: 'pem' })
  Object.defineProperty(config, 'maintenanceHour', { get: () => new Date().getHours() })
  const options = { download: async (requested, destination) => {
    assert.equal(requested, url)
    fs.copyFileSync(archive, destination, fs.constants.COPYFILE_EXCL)
  } }
  const failure = new Error('Deliberate rollout health failure')
  try {
    await update(config, true)
    if (mode === 'rollback') {
      await assert.rejects(update(config, false, {
        ...options,
        waitFor: (check, timeout) => waitFor(check, timeout, failure),
        async probeWebRelease(healthUrl, expected) {
          await probeWebRelease(healthUrl, expected)
          if (expected === '2.1.2') throw failure
        },
      }), error => error === failure)
      await checkRelease('2.1.0')
    } else {
      await update(config, false, options)
      await checkRelease('2.1.2')
      assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'updates/last-update.json'))).version,'2.1.2')
    }
    assert.equal(record('SELECT marker FROM release_smoke_guard').marker, 'retained on release change')
    assert.deepEqual(fs.readFileSync(configFile), configBytes)
    console.log(`Windows ${mode} preserved the LAN UI, stable updater settings and SQLite marker.`)
  } finally {
    globalThis.fetch = realFetch
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
