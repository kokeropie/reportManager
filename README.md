# Report Server

Lightweight SSRS-style web app: upload `.rdl` reports, run them against MSSQL or MySQL/MariaDB, export CSV/XLSX. See `raw/PRD-Report-Server.md`.

**Status:** All three phases are built. Phase 1: app database, login and roles, user admin, connections manager with encrypted passwords and a Test button. Phase 2: folders, RDL upload and parsing, report-to-connection mapping, parameter form, query runner for MSSQL and MySQL, paged HTML viewer. Phase 3: CSV and XLSX export, audit log, health check, Windows service scripts.

It has been tested against all 19 files in `sampleReport/` for parsing, expressions, grouping, parameter binding and exports, but **never against a live MSSQL or MySQL database, a real browser session, or Windows Server 2012**. Do a first real run per database engine and walk through the checklist at the end of this file before relying on it.

## Requirements

- Node.js 20 or newer for the normal build (Ubuntu, Windows 10/11, Server 2016+). Windows Server 2012 R2 tops out at Node 16, so there is a separate `-node16.zip` release with older, pinned dependencies from `deploy/legacy/`. Node 16 is end-of-life and that build keeps known `npm audit` findings; use it only where the OS cannot run Node 20.
- MariaDB 10.5 or newer for the app's own data (the same engine as `dev_arjuna` / `dev_kenji`). No native Node modules are used, so `npm install` needs no compiler.

## Setup

**Easiest: the setup page.** Run `npm start` with no database settings in `.env` (or run `node server.js --setup` at any time to reconfigure). The server prints `SETUP MODE`, a URL and a one-time **setup code**. Open the URL, enter the code, the MariaDB server (host and port), the login and password, press **Test connection**, then **Save and start**. It creates the database if the login may, writes `.env` with generated secrets, creates the first admin and starts the app, all without a restart. The code is needed because anyone who can reach the port could otherwise reconfigure the server; on the Windows service it is in `logs\out.log`. It never changes an existing `ENCRYPTION_KEY`.

**Or by hand:**

1. In MariaDB, create an empty database and a login that can create tables in it (or edit and run `deploy/create-database.sql`):
   ```sql
   CREATE DATABASE reportserver CHARACTER SET utf8mb4;
   CREATE USER 'report_app'@'localhost' IDENTIFIED BY '<strong password>';
   GRANT ALL PRIVILEGES ON reportserver.* TO 'report_app'@'localhost';
   ```
   The login must be allowed from the machine the app runs on (`'user'@'host'`).
2. `npm install`
3. Copy `.env.example` to `.env` and fill it in. Generate the secrets with the commands in the file. **Back up `ENCRYPTION_KEY`**: without it, stored connection passwords cannot be decrypted.
4. `npm start`. On first start the tables and default folders (Accounting, Finance, Connection, MPM, ORN, ePRV) are created, and the first admin is created from `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Remove `ADMIN_PASSWORD` from `.env` afterwards.
5. Open `http://<server>:3000`.

## Using it

1. **Connections** (admin): add one per database the reports read from. Name a connection the same as the RDL's data source (for example `PTES_SVRINS02`) and uploads pick it automatically. Use a read-only database account if you can.
2. **Folders**: open a folder and upload `.rdl` files (several at once is fine). Each upload shows warnings, such as unsupported functions. Pick the connection for a report from the dropdown in the folder list.
3. Anyone signed in opens a report, fills in its parameters and clicks **View report**.

Query rules: only a single `SELECT` or `WITH` statement runs. `INSERT`, `UPDATE`, `DELETE`, `EXEC`, `INTO` and similar keywords are rejected at upload and again at run time. Reports run with a timeout (`QUERY_TIMEOUT_SECONDS`) and a row cap (`MAX_ROWS`).

More admins can be added from the **Users** page, or with `npm run create-admin -- <username> <password>`.

## Accounts, scheduled reports and saved files

- **One login per person.** An admin adds users on the **Users** page with a temporary password; the person is made to choose their own at first sign-in (after an admin reset too) and can change it any time from **Change password**. Single session per user is on by default for new installs (toggle on the Users page).
- **Renaming a user.** **Rename** on the Users page changes only the sign-in name. Password, role, subscriptions, saved files and folder access stay as they are (they are tied to the user id, not the name). The person is signed out and signs in with the new name. The change is written to the audit log (action `user-rename`, old and new name); older audit rows keep the name used at the time.
- **Dates.** A date parameter the RDL gives no default for starts as yesterday (start date) and today (end date). Defaults written in the RDL are kept.
- **Subscriptions.** On a report page press **Subscribe**: pick daily, certain weekdays, monthly or every N hours (at least 15 minutes), CSV or Excel, and a folder name. Parameters left at their default keep following it (a daily report always gets yesterday and today). Manage them under **My subscriptions** (run now, pause, history, delete).
- **Saved files.** Results are written to `OUTPUT_DIR\<user id>\<folder>\<name timestamp>.xlsx` (with ` (2)` and so on added if that name is already taken, for example two subscriptions with the same name running in the same second) and listed under **My files**. Users only see their own. Files and history older than `OUTPUT_RETENTION_DAYS` (30) are deleted, and each subscription keeps only its newest `SUBSCRIPTION_KEEP_FILES` (7) files.
- **Waiting for DB Sync.** A subscription whose report reads a database that DB Sync reloads waits until that restore has finished (SQL errors that DB Sync ignores still count as finished). If it has not finished by **08:00** server time, or has failed, the run is not made: it shows as failed with "Database restore not finished", does not count toward the 5 failures, and you press **Run now** after the restore. Reports on other connections run on time. Viewing or exporting a report by hand is not held back.
- The scheduler lives inside the app, runs on the **server's clock and time zone**, sleeps until the next job is due, runs a job missed during downtime once, and pauses a subscription after 5 failures in a row (the reason shows in My subscriptions).

## Auto-push saved files to SharePoint (Ubuntu)

Every file saved under `OUTPUT_DIR` (scheduled reports and "save to a server folder") is uploaded to SharePoint by the app itself.
Result: `Documents/<SHAREPOINT_DEST>/<username>/<folders the user made>/<file>`. Row limits and retention are not affected.

1. Edit `/opt/report-server/.env` (keep it `chmod 600`) and fill in:

   ```
   GRAPH_TENANT_ID=<Tenant ID>
   GRAPH_CLIENT_ID=<Client ID of REG_MIS_OND>
   GRAPH_CLIENT_SECRET=<the secret VALUE, not the secret ID>
   SHAREPOINT_DRIVE_ID=<Drive ID of the Documents library>
   SHAREPOINT_DEST=Report Output
   ```

   The values are the same as in `~/graph/graph.env`. Quotes are not needed. If the secret contains `#`, put it in double quotes.
2. `sudo systemctl restart report-server`. The log (`journalctl -u report-server -f`) shows `SharePoint push started`, then `SharePoint: uploaded N file(s)`.
3. The first pass also uploads files that already exist in `OUTPUT_DIR`. After that, a file is pushed within seconds of being saved, and a sweep every `SHAREPOINT_SYNC_MINUTES` (default 5) retries anything that failed.

Notes: the `<username>` folder is fixed on a user's first upload, so renaming the user later does not move their files. New users are included automatically. Nothing is ever deleted from SharePoint (the server still removes old files after `OUTPUT_RETENTION_DAYS`). If you use this, remove the `upload_reports.py` cron job so the two do not both run. Leave the four settings empty to turn it off.

## Exports and audit log

- On a report page, **Export CSV** and **Export Excel** run the query again with the same parameters and download the file. CSV is UTF-8 with a BOM, so Excel opens it correctly. XLSX has a bold frozen header row, column widths from the RDL, and real numbers and dates.
- Exports have their own row limit (`EXPORT_MAX_ROWS`, default 500,000). Above it the export is refused with a message, never cut short.
- Text values that start with `=`, `+` or `@` get a leading quote in both formats, so a database value can never turn into a spreadsheet formula.
- **Audit log** (admin menu): every report run and export, plus sign-ins, with the parameters, the computer's IP address and the browser. Failed runs are logged with the reason. Connection passwords are never recorded.

## Deploying on the Windows server

The app has no native modules, so a release zip built on any machine runs on the server without internet access, npm or a compiler.

**On your own computer:** `bash deploy/package-release.sh` creates three files in `release/`: `report-server-<version>-<date>.tar.gz` and `.zip` (Node 20+, current dependencies) and `report-server-<version>-<date>-node16.zip` (Node 16, legacy dependencies, for Windows Server 2012). Each contains the app plus production `node_modules`. Or clone the repository on the server and let the setup script run `npm ci`.

**On the server (Windows Server 2012 R2 or newer):**

1. Install Node.js (64-bit `.msi`). On Server 2012 R2 use Node 16 (https://nodejs.org/dist/latest-v16.x/) and the `-node16.zip` release; on Windows 10/11 or Server 2016+ use Node 20+ and the normal `.zip`. Check with `node -v`.
2. Unzip the release, for example to `C:\apps\report-server`.
3. Make sure MariaDB 10.5 or newer (here or on another machine) accepts the app's login. The setup script can create the database for you, or run `deploy\create-database.sql` yourself on the MariaDB server.
4. In an **elevated** PowerShell, in the app folder:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\deploy\setup-windows.ps1
   ```
   It asks for the MariaDB details and the first admin login, writes `.env` with freshly generated secrets, optionally creates the database, downloads NSSM if it is missing (or uses `C:\tools\nssm\nssm.exe`), installs the `ReportServer` service (starts automatically, restarts 5 seconds after a crash, logs to `logs\`, opens the firewall port), waits for `/healthz`, and removes the admin password from `.env`.
5. Open `http://<server-name>:3000` from another computer.
   - Check the server's **time zone** (scheduled reports use it).
   - Scheduled results go to `output\` inside the app folder unless you set `OUTPUT_DIR`. For a network share, run the service under an account that can write to it: `.\deploy\install-service.ps1 -NssmPath ... -OutputDir \\server\share\reports -ServiceUser DOMAIN\svc-reports -ServicePassword ...` (LocalSystem cannot sign in to shares).
6. **Back up `ENCRYPTION_KEY`** from `.env`. Without it the stored connection passwords cannot be decrypted.

To do the steps by hand instead: copy `.env.example` to `.env`, fill it in, test with `node server.js`, then run `deploy\install-service.ps1 -NssmPath <path to nssm.exe>`.

`/healthz` answers `{"ok":true}` when the app and its database are up, and 503 otherwise. Point any monitoring at it.

**HTTPS (recommended if the data is sensitive).** Put IIS with URL Rewrite and Application Request Routing in front, or any reverse proxy, forwarding to `http://localhost:3000`. Then set `TRUST_PROXY=true` and `COOKIE_SECURE=true` in `.env` and restart the service. Make sure the proxy sends `X-Forwarded-For` so the audit log records real client IPs.

**Updating.** Stop the service (`nssm stop ReportServer`), unzip the new release over the old folder (the zip contains no `.env`, `reports\`, `output\` or `logs\`, so those stay), start the service (`nssm start ReportServer`). New database tables are created automatically on start.

**Backups.** Back up four things: the app database, the `reports\` folder (the uploaded `.rdl` files), `output\` (saved scheduled results, if you care about keeping them), and `.env` (especially `ENCRYPTION_KEY`).

**Removing the service.** `.\deploy\uninstall-service.ps1 -NssmPath C:\tools\nssm\nssm.exe`. This does not delete the app, its data or the database.

**If it will not start.** Read `logs\error.log`. The usual causes are a missing `.env` value (the message names it), MariaDB refusing the login (logins are per host), or a wrong database login.

## Deploying on an Ubuntu server

The same app runs on Ubuntu (or any systemd Linux). Nothing in `src/` is Windows-specific, and the app database is MariaDB (install it with `sudo apt install mariadb-server`; the same server can also hold `dev_arjuna` and `dev_kenji`).

1. Install Node.js 20 or newer. For example Node 24 LTS: `curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs`.
2. On your own computer run `bash deploy/package-release.sh`. It now builds both the `.zip` and a `report-server-<version>-<date>.tar.gz`. Copy the `.tar.gz` to the server and unpack it, for example `sudo tar -xzf report-server-*.tar.gz -C /opt` (gives `/opt/report-server`). Or clone the repository there and let the script run `npm ci`.
3. Make sure MariaDB 10.5 or newer is running (here or elsewhere), and that this server can reach it (port 3306). Create the app database with `sudo mysql < deploy/create-database.sql` after editing the password in that file, or let the setup script create it.
4. In the app folder:
   ```bash
   sudo bash deploy/setup-ubuntu.sh
   ```
   It asks for the MariaDB details and the first admin login, writes `.env` (mode 600) with fresh secrets, optionally creates the empty database, creates a `reportserver` system user, installs and starts the `report-server` systemd service (starts on boot, restarts 5 seconds after a crash), waits for `/healthz`, and removes the admin password from `.env`. Use `PORT=8080 sudo -E bash deploy/setup-ubuntu.sh` for another port.
5. Open `http://<server>:3000`. If `ufw` is on, allow the port: `sudo ufw allow 3000/tcp`.
6. **Back up `ENCRYPTION_KEY`** from `.env`, and check the server time zone (`timedatectl`): scheduled reports use it.

Day to day: `sudo systemctl status|restart|stop report-server`, logs with `journalctl -u report-server -f` (the setup code in setup mode is printed there too). **Updating:** stop the service, unpack the new `.tar.gz` over the old folder (it holds no `.env`, `reports/`, `output/` or `logs/`), `sudo chown -R reportserver:reportserver /opt/report-server`, start the service. **Removing:** `sudo bash deploy/uninstall-service.sh` (keeps the app, data and database). For HTTPS put nginx or Caddy in front, forwarding to `http://localhost:3000`, then set `TRUST_PROXY=true` and `COOKIE_SECURE=true`.

Not yet run on a real Ubuntu server, same as the Windows scripts. Paths in subscriptions (`OUTPUT_DIR`) are case-sensitive on Linux.

## Moving from the old Windows server (SQL Server) to Ubuntu (MariaDB)

`scripts/migrate-from-mssql.js` copies users' passwords, folders, folder access and subscriptions from the old SQL Server app database into the new MariaDB one. Ids differ between the two databases, so it matches by name: users by username, folders by name, reports by folder + report name. It only adds or updates, never deletes, only reads the old database, and a second run changes nothing.

1. On Ubuntu, finish the normal setup first: connections created and every `.rdl` uploaded into the same folders as on Windows. A subscription whose report is not uploaded is skipped.
2. Make sure Ubuntu can reach the old SQL Server (`192.168.7.222\ins`): UDP 1434 for the instance name lookup plus the instance's TCP port.
3. In the app folder on Ubuntu, do a dry run. It asks for the SQL login and password (not shown, not stored) and writes nothing:
   ```bash
   cd /opt/report-server
   sudo OLD_DB_NAME=testPTES node scripts/migrate-from-mssql.js
   ```
   `sudo` is needed because `.env` is readable only by root and the service user. `testPTES` is the name of the old app database (`APP_DB_NAME` in the Windows `.env`); without it the script looks for `reportserver` and SQL Server answers "Login failed" even with the right password. Type the login and password without the quotes that the Windows `.env` has around them.
4. Read the output: every change is listed, with a count per table at the end. Fix anything marked `SKIPPED` (usually a report that is not uploaded yet) and run it again.
5. Write the changes:
   ```bash
   sudo OLD_DB_NAME=testPTES node scripts/migrate-from-mssql.js --apply
   ```
   No restart is needed; the running app picks up the new subscriptions by itself.
6. On the Windows server, pause the subscriptions or stop the service. Otherwise both servers run every schedule.

What it does:

- **Users.** Same username: the password from Windows replaces the one on Ubuntu (role and disabled state on Ubuntu are kept). Missing user: created as it was on Windows.
- **Folders.** Missing folders are created; which viewers may open a restricted folder is copied.
- **Subscriptions.** Copied with their parameters, schedule, format and output folder. The next run time is computed again from the schedule; a paused one stays paused. If the report sits in another folder on Ubuntu it is still matched when its name is unique.
- **Not copied.** Subscription run history, the saved output files (they live under `OUTPUT_DIR/<user id>/` and the ids differ), the audit log, connections and reports.

Optional settings, given in front of the command: `OLD_DB_SERVER` (another host or instance), `OLD_DB_PORT` (the instance's TCP port, when UDP 1434 is blocked), `OLD_DB_NAME` (default `reportserver`; the old server's database is `testPTES`), `OLD_DB_TRUST_CERT` (default `true`). With `sudo`, write them after it: `sudo OLD_DB_NAME=testPTES OLD_DB_PORT=1433 node scripts/migrate-from-mssql.js`.

Run once for real on 2026-11-11 (15 passwords, 25 subscriptions, nothing skipped). Still, always do the dry run first.

## Known notes

- `npm audit` reports 0 findings at the time of writing; `package.json` has `overrides` for `uuid` and `@azure/msal-node` to get there. Re-run it after any dependency change.
- Exports build the whole result in memory before streaming the file out (grouping needs all rows), so a 500,000-row export of a wide report can use several hundred MB of RAM while it runs.
- The PRD's option to allow stored procedures per report (FR-27) is not built. Only `SELECT` and `WITH` queries run.

## First real run checklist

1. `npm start` creates the tables and the first admin. Sign in.
2. Connections: add `PTES_SVRINS02`, press **Test**. Do the same for a MySQL connection.
3. Upload `Corporate Billing_All v2.rdl` into Finance. The connection should attach by itself.
4. Sign out, sign in as a viewer: no Connection folder, no upload buttons.
5. Run the report, compare rows and totals with SSRS for the same dates.
6. Export CSV and Excel and open them in Excel.
7. Open **Audit log** and find your runs.
8. As admin add a viewer user: the first sign-in must force a new password.
9. Subscribe to a report for a few minutes ahead (or press **Run now**), then find the file under **My files** and open it in Excel. Confirm the dates were yesterday and today.
10. Install the service and restart the server to confirm it comes back by itself.

## Tests

`npm test` (Node 18+ for the HTTP tests; they use fake services and need no database).

## Notes

- The app database and the report data sources are separate things. Report connections (the **Connection** folder) can point at any MSSQL or MySQL server.
- Set `COOKIE_SECURE=true` once the site is served over HTTPS, and `TRUST_PROXY=true` behind a reverse proxy.
