# 68. Nodwright private staging: Windows owner guide

Supersedes the short steps in doc 67. Written for someone who has not done this before. **Nothing here asks you to send a password, key or connection string to chat.** Secrets are shown to you only by Render or created on your own computer.

Time: about 30 minutes the first time.

## What you are doing
1. Put your computer's address on the database's allow list (so your PC can reach it).
2. Install four free tools.
3. Download the code and run one script that sets up the empty database.
4. Paste one value into Render, point the web service at the right branch.
5. Tell Claude "ready". Claude then sets the safe settings, deploys once and checks it.

## 1. Install the tools (once)
| Tool | Get it | Check in Git Bash |
|---|---|---|
| Git for Windows (includes **Git Bash**) | https://git-scm.com/download/win (accept defaults) | `git --version` |
| Node.js 22 LTS | https://nodejs.org (accept defaults) | `node --version` shows v22 |
| PostgreSQL 17 **command-line tools** | https://www.postgresql.org/download/windows/ - in the installer untick everything except "Command Line Tools" | `"/c/Program Files/PostgreSQL/17/bin/psql.exe" --version` |
| OpenSSL | comes with Git for Windows | `openssl version` |

Open **Git Bash** (Start menu) for everything below. Do not use PowerShell for the script; it is a bash script.

## 2. Allow your computer to reach the database
1. Find your public IP: open https://www.whatismyip.com in a browser. Note the IPv4 address.
2. Render dashboard -> **Databases -> nodwright-db -> Access Control**.
3. Add `YOUR.IP.ADDRESS/32` with description "owner setup".
4. Delete the existing `0.0.0.0/0` ("everywhere") entry. (Render's own web service still reaches the database over the private network.)

## 3. Download the code and initialise the database
```
cd ~
git clone --branch apex/design-transform https://github.com/1DEEMOE/scout-os.git nodwright-staging
cd nodwright-staging
corepack enable
pnpm install --frozen-lockfile
```
Get the admin connection string: Render -> nodwright-db -> **Connect -> External Database URL** -> copy. Then in Git Bash:
```
read -rs ADMIN_URL     # right-click -> Paste, press Enter. Nothing appears on screen; that is normal.
export ADMIN_URL
export PSQL="/c/Program Files/PostgreSQL/17/bin/psql.exe"
scripts/staging-db-init.sh --accepted-only
```
Expected output (numbers should match):
```
[1/5] ... [2/5] ... [3/5][4/5] skipped (--accepted-only)
[5/5] verification
tables=62
rls_forced=55
app_user_can_bypass_rls=false
OK. Connection strings written to ~/.nodwright-staging/render-env.txt (mode 600). Nothing secret was printed.
```
The script refuses to run on a database that is not named `nodwright` or that already holds other tables. It is safe to run again if it was interrupted.

Then clear the pasted value: `unset ADMIN_URL`.

## 4. Render settings (dashboard only)
1. Open the credentials file in Notepad: `notepad ~/.nodwright-staging/render-env.txt`. It has a `DATABASE_URL=` line. **Do not paste it anywhere except Render.**
2. Render -> **nodwright-web -> Environment -> Add**: key `DATABASE_URL`, value = everything after `DATABASE_URL=` on that line. It already uses Render's internal database host, which is what the web service needs.
3. Render -> **nodwright-web -> Settings -> Build & Deploy -> Branch**: `apex/design-transform`. Leave auto-deploy off.
4. Do **not** add Stripe, Google, SMTP or Anthropic variables. Leave the worker suspended.
5. Say **"ready"** in chat.

## 5. After Claude deploys (about 10 minutes)
Claude will give you the URL. Then:
1. The browser asks for the **gate login**: user `owner`; password is in Render -> nodwright-web -> Environment -> `WOS_STAGING_GATE_PASSWORD` (click Reveal).
2. On the sign-in page choose **Create account**, use your own email and a 12+ character password. No email is sent.
3. Create your workspace (the onboarding walks you through it). Name it with "(staging)" at the end if you plan to load demo data.
4. Tell Claude. Claude sets `WOS_DISABLE_SIGNUP=1` (only you can ever register) and you delete your IP from the allow list when you finish step 6 and 7.

## 6. Optional: load clearly-labelled synthetic demo data
Only after you have a workspace. Find its id in the browser address bar: `/orgs/<this part>/...`.
```
cd ~/nodwright-staging/apps/web
read -r EXT_HOST       # paste the External *hostname* from nodwright-db (looks like dpg-xxxx-a.oregon-postgres.render.com). A hostname is not a secret.
INT_URL="$(grep '^DATABASE_URL=' ~/.nodwright-staging/render-env.txt | cut -d= -f2-)"
export DATABASE_URL="$(echo "$INT_URL" | sed -E "s#@[^/]+/#@${EXT_HOST}/#")?sslmode=require"
export STAGING_SEED_CONFIRM=I-UNDERSTAND-THIS-ADDS-SYNTHETIC-DATA
export SEED_ORG_ID=<paste workspace id>
npx tsx scripts/staging-seed-demo.ts
```
The script only adds records, marks every one "Synthetic demo", never deletes or truncates, can be re-run safely, and refuses to run if the workspace name does not contain "(staging)".

## 7. Optional: run the hosted check yourself
```
cd ~/nodwright-staging/apps/web
pnpm exec playwright install chromium
read -rs GATE_PASSWORD; export GATE_PASSWORD GATE_USER=owner
read -rs ACCOUNT_PASSWORD; export ACCOUNT_PASSWORD
BASE_URL=https://nodwright-web.onrender.com ACCOUNT_EMAIL=<your email> MODE=signin ORG_ID=<workspace id> OUT=$HOME/smoke node ../../scripts/staging-smoke.mjs
```
Expected last line: `N passed, 0 failed`. Send Claude the file `~/smoke/results.json` (it contains no passwords).

## 8. When you are done
```
rm -rf ~/.nodwright-staging      # deletes the saved connection strings
```
and remove your IP from the database Access Control list.

## Troubleshooting
| You see | Do this |
|---|---|
| `psql: command not found` | `export PSQL="/c/Program Files/PostgreSQL/17/bin/psql.exe"` (adjust version folder) |
| `connection ... timed out` | Your IP changed or was not saved: repeat step 2 |
| `refusing: database must be 'nodwright'` | The URL points at a different database. Use the nodwright-db URL |
| `refusing: database is not empty` | Stop. Tell Claude; do not force it |
| `pnpm: command not found` | `corepack enable`; reopen Git Bash |
| Page asks for login again and again | Gate password copied with a space; copy it again |
| 503 on every page | Gate password shorter than 16 characters or missing. Tell Claude |
| Build failed on Render | Send Claude the failing deploy name (no secrets in logs); the first build has never been proven |
| Locked out of your account | Staging sends no email; tell Claude. A reset is a database action needing your approval |
