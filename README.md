# TaxManager Updates

Public Windows installers and update artifacts for TaxManager. Application source is maintained
separately in a private repository. This repository does not contain application source or client data.

## Install with a Windows agent

Give your agent the [stable release](https://github.com/Softan-Tech/tax-manager-updates/releases/tag/stable) link. The release points back to this section. For a guided installation, paste the prompt below into the agent running on the client's Windows machine.

```text
Set up TaxManager Windows NSSM on this machine using the stable release at https://github.com/Softan-Tech/tax-manager-updates/releases/tag/stable.

Before every action, including read-only inventory, show me the exact command or action, the target machine or files, and any downtime or rollback steps. Wait for my approval. Keep credentials and client data out of the transcript.

Check the existing installation, version, NSSM service paths and ports, and updater enrollment. For a fresh install, read tax-manager-windows-install/SKILL.md from the Windows install Agent Skill and follow its instructions to verify and use the signed bootstrap.

For an existing client who needs the bootstrap, follow .agents/skills/tax-manager-windows-upgrade/SKILL.md inside the ZIP. Preserve the site's service and network settings. Verify the application, runtime configuration, and primary database backups and check migration status before requesting install approval. If the client already has the stable updater, check for updates from the installed copy and ask for approval before restarting services.

Confirm whether browser access is local or over the LAN. For LAN access, use the approved server address in PUBLIC_HOST and TAX_MANAGER_UI_HOST. Keep the API on loopback with SERVER_HOST=127.0.0.1, SERVER_PORT=5277, and VITE_API_URL=http://127.0.0.1:5277. Set these during service installation so the addresses persist across updates. The UI service generates /config.js at runtime.

After the approved installation, run the post-install checklist at https://github.com/Softan-Tech/tax-manager-updates/blob/main/README.md#post-install-checklist. Verify the expected company and records where applicable and report the checklist results.
```

- [Windows install Agent Skill](https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable/tax-manager-v2.1.2-windows-install-skill.zip)
- [2.1.2 Windows x64 bootstrap ZIP](https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable/tax-manager-v2.1.2-WINDOWS-X64-BOOTSTRAP.zip)

The bootstrap requires Node.js 24 x64 and Yarn Classic 1.22. Use the signed checksums and public key described in the Agent Skill to verify the download.

## Post-install checklist

Run these read-only checks after installation and repeat them after the first automatic update. Ask the operator to approve the commands and browser checks before running them. Use the verified installation path and the actual UI and backend addresses for this site.

1. **Check services and version.** Both `TaxManagerServer` and `TaxManagerUI` should be `Running`. Record the installed version and confirm that `TaxManagerUpdater` is enabled.
2. **Check both paths to the API.** The direct backend and the UI's proxied `/api/v1/health-check` should both return `online`. The UI's own `/health` should return `ok`.
3. **Check the served configuration.** Request `/config.js` from the URL users will open. Expect HTTP 200, `X-Tax-Manager-Service: ui`, and `VITE_API_URL: window.location.origin` in the response. This checks what the browser actually receives.
4. **Check the browser and updater.** Open the sign-in page at the intended UI address. In the browser's Network panel, confirm that `config.js` loads and an `/api/v1/` request goes to that same origin. For LAN access, repeat this step from an intended LAN workstation. Mark LAN access unverified if you could only check from the server. Run `updates-check` and record the version offered or the `Already running` result.

Default-path PowerShell example for the server. Set `$ui` to the site's actual LAN URL for a LAN install, and adjust `$api` and `$install` for custom settings.

```powershell
$install = Join-Path $env:ProgramFiles 'TaxManager'
$ui = 'http://localhost:5173'
$api = 'http://127.0.0.1:5277'

Get-Service TaxManagerServer,TaxManagerUI
Get-ScheduledTask -TaskName TaxManagerUpdater | Select-Object TaskName,State
(Get-Content -LiteralPath (Join-Path $install 'package.json') -Raw | ConvertFrom-Json).version
Invoke-RestMethod "$ui/health"
Invoke-RestMethod "$api/api/v1/health-check"
Invoke-RestMethod "$ui/api/v1/health-check"

$config = Invoke-WebRequest "$ui/config.js" -UseBasicParsing
$scriptText = if ($config.Content -is [byte[]]) {
    [Text.Encoding]::UTF8.GetString($config.Content)
} else {
    [string]$config.Content
}
[pscustomobject]@{
    ConfigStatus = $config.StatusCode
    ServedBy = $config.Headers['X-Tax-Manager-Service']
    UsesBrowserOrigin = $scriptText -match 'VITE_API_URL\s*:\s*window\.location\.origin'
}

& (Join-Path $install 'tools\nssm\tax-manager-service.cmd') updates-check
```

Report the intended UI URL, service states, installed version, direct and proxied health, the served configuration result, LAN verification, and the updater result. If any check fails, report the failing URL or command before proposing a change.

## Automatic web updates

With enrollment enabled, the `TaxManagerUpdater` task checks the stable feed hourly and applies eligible updates during its configured local maintenance hour. The default window is 02:00–02:59. Run `tax-manager-service.cmd updates-check` from the installed `tools\nssm` directory to verify the feed and learn whether an update is available.

The updater applies a higher version when the signed stable manifest, the Windows runtime, and the installed migration catalog match the release requirements. A release with a changed migration catalog goes through a manual upgrade with a verified database backup.

## Downloads and Feeds

Use the [stable release](https://github.com/Softan-Tech/tax-manager-updates/releases/tag/stable)
to download the Windows NSSM bootstrap and see the current release assets.

- Desktop update feed: `https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable`
- Signed web manifest: `https://github.com/Softan-Tech/tax-manager-updates/releases/download/stable/latest-web.json`
- Desktop metadata: `latest.yml`; associated versioned `.exe` and `.blockmap` files.
- Web metadata: `latest-web.json`; associated versioned update ZIP and `TaxManager-Web-VERSION-Setup.exe`.

Clients can download the public release assets without GitHub credentials.

## Maintainer Publishing Rules

1. Build and test on Windows. Increment the application version for each update.
2. Sign the web manifest with the Ed25519 private key held outside this repository. Clients must
   already have its trusted public key. OTA manifest signing is separate from Windows Authenticode signing.
3. Upload versioned binaries first. Never replace existing versioned assets with different builds.
4. Upload the matching latest metadata last (`--clobber` is permitted only for channel metadata).
5. Keep desktop and web assets together on `stable`; publishing one must not delete the other.
6. Keep the migration catalog identical for automatic web updates. Retain recovery binaries and backups.

Example: `gh release upload stable VERSIONED_FILE --repo Softan-Tech/tax-manager-updates`.
After verifying uploads, replace `latest.yml` or `latest-web.json` on that release.

Do not upload source archives, private keys, signing certificates, tokens, `.env` files, runtime
configuration, client ecosystem files, logs or databases. Inspect every release asset before publishing.

## Security

The web updater verifies signed metadata and ZIP checksums. Do not bypass those checks or trust
a replacement public key delivered with an untrusted update. Windows may show SmartScreen warnings
for installers without trusted Authenticode signatures.
