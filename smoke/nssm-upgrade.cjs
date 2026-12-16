'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const archive = process.argv[2]
const install = process.env.INSTALL_ROOT
const runtime = process.env.TAX_MANAGER_HOME
const previousVersion = process.env.BASELINE_VERSION
const version = '2.1.4'
const tools = path.join(install, 'tools/nssm')
const server = 'http://127.0.0.1:5277'
const ui = 'http://127.0.0.1:5173'
const database = path.join(runtime, 'database.sqlite')
const { update, verifyManifest } = require(path.join(tools, 'web-updater.js'))
const { probe, probeWebRelease } = require(path.join(tools, 'local-service-probes.js'))
const readJson = filename => JSON.parse(fs.readFileSync(filename, 'utf8'))
const config = {
  installRoot: install,
  runtimeHome: runtime,
  channel: 'stable',
  manifestUrl: 'https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable/latest-web.json',
  publicKey: fs.readFileSync(path.join(__dirname, 'stable-public.pem'), 'utf8'),
  serverStatusUrl: server + '/api/v1/update-status',
  uiHealthUrl: ui + '/health',
  yarnPath: null,
  get maintenanceHour() { return new Date().getHours() },
}
const intentionalFailure = new Error('Simulated new UI health failure for rollback coverage')

async function waitFor(check, timeout = 120000) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      if (await check()) return
    } catch (error) {
      if (error === intentionalFailure) throw error
      last = error
    }
    await delay(1000)
  }
  throw last || new Error('Timed out waiting for service health')
}

function sqlite(sql) {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const [sqlitePath, file, sql] = process.argv.slice(1)
    const db = new (require(sqlitePath).Database)(file, error => {
      if (error) throw error
      db.get(sql, (error, row) => {
        if (error) throw error
        db.close(error => {
          if (error) throw error
          console.log(JSON.stringify(row ?? null))
        })
      })
    })
  `, path.join(install, 'node_modules/sqlite3'), database, sql], { encoding: 'utf8' }))
}

async function healthy(expected, uiProbe = probeWebRelease) {
  await waitFor(async () => {
    const status = await probe(config.serverStatusUrl)
    assert.equal(status.ready, true)
    assert.equal(status.version, expected)
    await uiProbe(config.uiHealthUrl, expected)
    return true
  })
  assert.equal(fs.existsSync(path.join(runtime, 'update-maintenance.json')), false)
}

async function check() {
  const manifestText = fs.readFileSync(path.join(__dirname, 'candidate-manifest.json'), 'utf8')
  const envelope = JSON.parse(manifestText)
  const release = verifyManifest(envelope, config.publicKey, 'stable')
  assert.equal(release.version, version)
  assert.equal(createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), release.sha256)
  assert.equal(readJson(path.join(install, 'package.json')).version, previousVersion)
  const channel = readJson(path.join(tools, 'update-channel.json'))
  assert.equal(channel.autoUpdates, true)
  await healthy(previousVersion)
  sqlite('CREATE TABLE release_smoke_guard (marker TEXT NOT NULL)')
  sqlite("INSERT INTO release_smoke_guard VALUES ('existing record')")
  const assertRecord = () => assert.equal(sqlite('SELECT marker FROM release_smoke_guard').marker, 'existing record')

  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    if (String(url) !== config.manifestUrl) return realFetch(url, options)
    const response = new Response(manifestText)
    Object.defineProperty(response, 'url', { value: config.manifestUrl })
    return response
  }
  const options = {
    download: async (url, destination) => {
      assert.equal(url, release.url)
      fs.copyFileSync(archive, destination, fs.constants.COPYFILE_EXCL)
    },
  }
  try {
    await update(config, true)
    await assert.rejects(update(config, false, {
      ...options,
      waitFor,
      async probeWebRelease(url, expected) {
        await probeWebRelease(url, expected)
        if (expected === version) throw intentionalFailure
      },
    }), error => error === intentionalFailure)
    await healthy(previousVersion)
    assertRecord()
    console.log('Rollback restored the previous services and the database record.')
    await update(config, false, options)
    await healthy(version)
    assertRecord()
    assert.equal(readJson(path.join(runtime, 'updates/last-update.json')).version, version)
  } finally {
    globalThis.fetch = realFetch
  }

  execFileSync(process.execPath, ['-e', `
    const { createRequire } = require('node:module')
    const requireInstalled = createRequire(process.argv[1])
    const assert = require('node:assert/strict')
    const bcrypt = requireInstalled('bcrypt')
    assert.ok(bcrypt.compareSync('smoke', bcrypt.hashSync('smoke', 4)))
    requireInstalled('odbc')
    const queueRequire = createRequire(requireInstalled.resolve('node-persistent-queue'))
    for (const { Database } of [requireInstalled('sqlite3'), queueRequire('sqlite3')]) {
      const db = new Database(':memory:')
      db.get('SELECT 1 AS value', (error, row) => {
        if (error) throw error
        assert.equal(row.value, 1)
        db.close()
      })
    }
  `, path.join(install, 'package.json')], { stdio: 'inherit' })

  const endpoint = ui + '/api/v1/public/setup/licensing'
  const companiesResponse = await fetch(endpoint + '/companies')
  assert.equal(companiesResponse.status, 200)
  const companies = await companiesResponse.json()
  assert.ok(companies.length > 0)
  const statusResponse = await fetch(endpoint + '/status', { headers: { 'x-company-id': String(companies[0].id) } })
  assert.equal(statusResponse.status, 200)
  const status = await statusResponse.json()
  assert.equal(status.mode, 'monitor')
  assert.equal(status.status, 'unconfigured')
  assert.equal(status.allowed, true)
  console.log(`Windows ${process.version}: successful update ${previousVersion} to ${version}, services healthy, database record preserved, Setup Licensing in monitor mode, SHA-256 ${release.sha256}.`)
}

check().catch(error => {
  console.error(error)
  process.exitCode = 1
})
