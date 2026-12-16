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
const version = '2.1.7'
const tools = path.join(install, 'tools/nssm')
const server = 'http://127.0.0.1:5277'
const ui = 'http://127.0.0.1:5173'
const database = path.join(runtime, 'database.sqlite')
const { update, verifyManifest } = require(path.join(tools, 'web-updater.js'))
const { probe, probeWebRelease } = require(path.join(tools, 'local-service-probes.js'))
const readJson = filename => JSON.parse(fs.readFileSync(filename, 'utf8'))
const installedChannel = readJson(path.join(tools, 'update-channel.json'))
const config = {
  installRoot: install,
  runtimeHome: runtime,
  channel: 'stable',
  manifestUrl: installedChannel.manifestUrl,
  publicKey: installedChannel.publicKey,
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

async function verifyImmediateInstall(assertRecord) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const nssm = path.join(tools, 'nssm.exe')
  const service = (action, name) => execFileSync(nssm, [action, name], { stdio: 'inherit' })

  // Exercise the candidate backend and runner with an older installed version
  // on this disposable machine, then apply the exact signed candidate again.
  service('stop', 'TaxManagerUI')
  service('stop', 'TaxManagerServer')
  const packagePath = path.join(install, 'package.json')
  fs.writeFileSync(packagePath, JSON.stringify({ ...readJson(packagePath), version: previousVersion }))
  service('start', 'TaxManagerServer')
  service('start', 'TaxManagerUI')
  await healthy(previousVersion)

  const feed = `https://raw.githubusercontent.com/${process.env.GITHUB_REPOSITORY}/${process.env.GITHUB_SHA}/smoke/candidate-manifest.json`
  const publicKey = path.join(runtime, 'smoke-public-key.pem')
  fs.writeFileSync(publicKey, installedChannel.publicKey)
  const maintenanceHour = (new Date().getHours() + 12) % 24
  execFileSync(powershell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(tools, 'configure-updates.ps1'),
    '-InstallRoot', install, '-RuntimeHome', runtime, '-NodePath', process.execPath,
    '-ManifestUrl', feed, '-PublicKeyPath', publicKey, '-MaintenanceHour', String(maintenanceHour),
    '-ServerHost', '127.0.0.1', '-UiHost', '127.0.0.1',
  ], { stdio: 'inherit', timeout: 60000 })
  const enrollmentPath = path.join(runtime, 'updates/config.json')
  const enrollment = fs.readFileSync(enrollmentPath)
  assert.equal(JSON.parse(enrollment).maintenanceHour, maintenanceHour)

  const credentials = readJson(path.join(runtime, 'config.json')).app
  const api = ui + '/api/v1'
  const csrf = await fetch(api + '/csrf-token', { signal: AbortSignal.timeout(5000) })
  assert.equal(csrf.status, 200)
  const { csrfToken } = await csrf.json()
  const cookie = csrf.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  const headers = { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-TOKEN': csrfToken }
  const login = await fetch(api + '/auth/login', {
    method: 'POST',
    headers,
    body: JSON.stringify({ email: credentials.APP_ADMIN_EMAIL, password: credentials.APP_ADMIN_PASSWORD }),
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(login.status, 200)
  const { token, user } = await login.json()
  assert.equal(typeof token, 'string')
  const userId = Number(user.id)
  assert.ok(Number.isSafeInteger(userId) && userId > 0)

  const request = (confirmed, requestHeaders = headers) => fetch(api + '/software-update/install', {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify({ version, confirmed }),
    signal: AbortSignal.timeout(45000),
  })
  const unauthorized = await request(true)
  assert.equal(unauthorized.status, 401)
  await unauthorized.body?.cancel()
  headers.Authorization = `Bearer ${token}`
  const notConfirmed = await request(false)
  assert.equal(notConfirmed.status, 422)
  await notConfirmed.body?.cancel()
  sqlite(`UPDATE users SET is_admin = 0 WHERE id = ${userId}`)
  try {
    const forbidden = await request(true)
    assert.equal(forbidden.status, 403)
    await forbidden.body?.cancel()
  } finally {
    sqlite(`UPDATE users SET is_admin = 1 WHERE id = ${userId}`)
  }
  assert.equal(fs.existsSync(path.join(runtime, 'updates/manual-update.json')), false)

  async function readCheckHistory() {
    const response = await fetch(api + '/software-update/last-check', { headers, signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    const history = await response.json()
    assert.equal(history.supported, true)
    return history.lastCheck
  }
  assert.equal(await readCheckHistory(), null)
  const available = await fetch(api + '/software-update', { headers, signal: AbortSignal.timeout(35000) })
  assert.equal(available.status, 200)
  assert.deepEqual(await available.json(), { status: 'available', installedVersion: previousVersion, availableVersion: version })
  const browserCheck = await readCheckHistory()
  assert.equal(browserCheck.status, 'ok')
  assert.ok(Number.isFinite(Date.parse(browserCheck.checkedAt)))
  assert.deepEqual(await readCheckHistory(), browserCheck)

  const queued = await request(true)
  const accepted = await queued.json()
  assert.equal(queued.status, 202, JSON.stringify(accepted))
  assert.ok(['queued', 'installing', 'installed'].includes(accepted.status))
  await waitFor(async () => {
    const response = await fetch(api + '/software-update/install', { headers, signal: AbortSignal.timeout(5000) })
    if (response.status !== 200) return false
    const status = await response.json()
    if (status.status === 'failed') {
      intentionalFailure.message = status.message
      throw intentionalFailure
    }
    return status.status === 'installed' && status.version === version
  }, 180000)
  await healthy(version)
  assertRecord()
  assert.deepEqual(fs.readFileSync(enrollmentPath), enrollment)
  console.log('Confirmed Update now started the existing Windows scheduled task outside its maintenance hour and preserved the enrollment and database record.')
  const immediateCheck = await readCheckHistory()
  assert.equal(immediateCheck.status, 'ok')
  assert.ok(Date.parse(immediateCheck.checkedAt) > Date.parse(browserCheck.checkedAt))
  await waitFor(async () => execFileSync(powershell, [
    '-NoProfile', '-NonInteractive', '-Command',
    "(Get-ScheduledTask -TaskName 'TaxManagerUpdater').State",
  ], { encoding: 'utf8', timeout: 15000 }).trim() === 'Ready', 30000)

  const scheduler = path.join(process.env.SystemRoot, 'System32', 'schtasks.exe')
  execFileSync(scheduler, ['/Run', '/TN', 'TaxManagerUpdater'], { stdio: 'inherit', timeout: 15000 })
  await waitFor(async () => {
    const lastCheck = await readCheckHistory()
    return lastCheck.status === 'ok' && Date.parse(lastCheck.checkedAt) > Date.parse(immediateCheck.checkedAt)
  }, 60000)
  await healthy(version)
  assert.deepEqual(fs.readFileSync(enrollmentPath), enrollment)
  console.log('Last checked refreshed for the browser and the Windows task and remained available after the service restart.')
}

async function check() {
  const manifestText = fs.readFileSync(path.join(__dirname, 'candidate-manifest.json'), 'utf8')
  const envelope = JSON.parse(manifestText)
  const release = verifyManifest(envelope, config.publicKey, 'stable')
  assert.equal(release.version, version)
  assert.equal(createHash('sha256').update(fs.readFileSync(archive)).digest('hex'), release.sha256)
  assert.equal(readJson(path.join(install, 'package.json')).version, previousVersion)
  assert.equal(installedChannel.autoUpdates, true)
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
  if (Number(process.versions.node.split('.')[0]) === 26) await verifyImmediateInstall(assertRecord)
  console.log(`Windows ${process.version}: successful update ${previousVersion} to ${version}, services healthy, database record preserved, Setup Licensing in monitor mode, SHA-256 ${release.sha256}.`)
}

check().catch(error => {
  console.error(error)
  process.exitCode = 1
})
