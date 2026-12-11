# TaxManager Updates

Public Windows installers and update artifacts for TaxManager. Application source is maintained
separately in a private repository. This repository does not contain application source or client data.

## Install with a Windows agent

Give the Windows agent this page and the server address. Use this prompt.

> Do the five **Fresh NSSM setup** steps below on this machine. If the current bootstrap is already extracted, start there. Show me the download or extracted folder, exact file edit, installer command, and database target together for approval. Once approved, do the install and open the browser. Let me enter credentials when prompted. If a step fails, show me the exact error and stop there.

## Fresh NSSM setup

This is the first NSSM install with a new TaxManager database, even if there is an older standalone copy. You need Windows x64, Node.js 24 LTS x64, and Yarn Classic 1.22.

1. Use the extracted current bootstrap folder if available. Otherwise, download the **Windows x64 bootstrap ZIP** linked in the [stable release notes](https://github.com/Softan-Tech/tax-manager-updates/releases/tag/stable) and extract it.
2. Create or edit `ecosystem.config.js` in the extracted folder next to `tools`. Set `host` below to the server's assigned LAN IP, or `127.0.0.1` for access on the server only.

   ```js
   const host = '192.168.1.20'

   module.exports = {
     apps: [
       {
         name: 'tax-manager-server',
         env: {
           SERVER_HOST: host,
           SERVER_PORT: 5277,
           PUBLIC_HOST: host,
           VITE_API_URL: `http://${host}:5277`,
         },
       },
       {
         name: 'tax-manager-ui',
         env: { TAX_MANAGER_UI_HOST: host, TAX_MANAGER_UI_PORT: 5173 },
       },
     ],
   }
   ```

   NSSM uses this API URL for the UI's upstream connection. TaxManagerUI generates the browser's `/config.js` automatically so browser requests use the same origin as the UI.

3. From the extracted folder, run `tools\nssm\install-tax-manager.cmd` in an Administrator Command Prompt.
4. Open `http://<host>:5173/`. From the sign-in page, open **Setup → Primary DB**, enter the intended TaxManager database settings, and click **Save Runtime DB**. This initializes the database and saves the connection. Wait for the backend to come back online, or restart `TaxManagerServer` if the page asks you to.
5. Sign in. In **Companies**, configure the company's ERP database and DigiTax API credentials.

## Post-install checklist

- Open the UI at the intended address and verify sign-in, the active primary DB, and the company settings. For a LAN install, verify access from a LAN workstation.
- From the UI address, check that `/api/v1/health-check` reports `online` and `/config.js` uses `VITE_API_URL: window.location.origin`. Both `TaxManagerServer` and `TaxManagerUI` should be running.
- From the installed `tools\nssm` directory, run `tax-manager-service.cmd updates-check` to confirm the installed version and stable feed. The `TaxManagerUpdater` scheduled task handles automatic updates.

## Upgrading an existing database

If the operator requests a schema upgrade of an existing populated TaxManager primary database, follow `.agents/skills/tax-manager-windows-upgrade/SKILL.md` in the bootstrap ZIP before connecting it.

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
