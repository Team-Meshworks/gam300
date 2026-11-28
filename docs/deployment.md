# Development and production

| Branch | GitHub environment | VM URL                     | Private application port |
| ------ | ------------------ | -------------------------- | ------------------------ |
| `dev`  | `development`      | https://team32.dp-ext8.com:8443 | `127.0.0.1:8082`         |
| `main` | `production`       | https://team32.dp-ext8.com      | `127.0.0.1:8081`         |

On 10 November 2026 the domain gateway was activated. Production remained on the older
web-only release `4f5fa8c98e2556419d23b38f334b017280429feb`; development remained on
full-stack release `a5fb998dca0b7ff8fffd8c9dd985a64819a8d0c3`. No application image
or database was promoted, and existing publication and QR records were not rewritten.

Integrate feature work into `dev`. Release through a `dev` to `main` pull request.
CI runs read-only checks on pull requests into `dev` and `main`. Pushes to either
branch, including merge commits, run full validation before image publication.
Manual dispatch also runs full validation on feature branches. Deployment is a
separate manual action that consumes the verified image.

The promotion rule requires a PR into `main` to come from this repository's
`dev` branch. Reviewers verify the source repository and branch before merging.
The GitHub environments allow only their matching branches.

CI builds `dev` with `NODE_ENV=development` and Vite's `development` mode, including
framework development diagnostics. `main` uses
`NODE_ENV=production` and `production` mode. Manual runs use the selected supported
branch's mode. Both images contain built static files served by Caddy, with the same
health checks. Account access is handled by Spatia's login and API session checks.
Recovery depends on whether the release includes the
server stack; see [Deploy and recover](#deploy-and-recover).
Existing images keep their original build mode. After these workflow changes reach
`dev` or `main`, deploy a new successful CI run to apply the branch's build mode.

GitHub currently rejects branch protection for this private repository with an upgrade
requirement. Automatic workflow checks and environment branch restrictions are configured, but
GitHub does not prevent direct pushes or require passing checks before a merge. Keep the
repository private. Feature PR reviewers must verify approval and local check results
before merging into `dev`. Before promoting to `main`, verify the `dev` source branch
and a successful CI run for the exact `dev` commit being promoted. CI checks the
integrated `main` commit after merging; deploy only after that run succeeds.
Revisit enforced required checks when private-repository branch protection becomes available.

Wiki.js is available at https://51.79.242.181:9443 with sign-in required. Its separate
Compose project binds to `127.0.0.1:8083`; the gateway redirects legacy HTTP port 8080
to HTTPS. See [wiki operations](wiki.md) for accounts and backups.
Earlier M1 releases contain the editor only. Server-inclusive releases add the API and
PostgreSQL; Wiki.js's database is not the application database. Browser storage belongs to each
origin, so development and production drafts are separate.

## Local development

Install Git LFS and use the Node/npm versions in `apps/web/.nvmrc` and `apps/web/package.json`.
After cloning, run `git lfs install` and `git lfs pull`, then use `npm ci` from `apps/web/`.
The normal `npm run dev` workflow remains available.

For the same container used by deployment, install Docker with Linux containers and
Compose, then run from the repository root:

```sh
bash run.sh
```

On Windows, use `run.bat`. Open http://localhost:8081. Stop this local application with
`docker compose --project-name spatia-local down`.
The Dockerfile builds with pinned Node/npm and serves the result through pinned Caddy.
The launchers restore Git LFS delivery assets and check prerequisites. The container
build runs lint, formatting, browser-policy and unit tests, TypeScript and build
checks before the web service starts. Real browser proof runs separately on a
non-root sandbox-capable host. CI sets `RUN_BUILD_CHECKS=false` and runs the source
checks alongside packaging. The image still typechecks its own inputs before bundling.
CI tests the final Caddy image from that host. Host Node/npm and
Chrome are unnecessary just to start the container. This launcher starts the web service
only; use the API Compose configuration below to include PostgreSQL and the API required
for authoring.
Only delivery assets enter the build; editable source files and local secrets are excluded.
The existing asset validator runs with `--delivery-only` inside the build: it checks
GLB contents and manifest hashes without needing Blender sources. A remaining LFS
pointer fails with an instruction to run `git lfs pull`. Licence warnings stay visible.
The runtime keeps its read-only filesystem and user `1000:1000`; its temporary storage
mounts belong to that user. Health checks require both `/healthz` and the editor page.

Local Compose and the launchers default to the M1 development build. The Dockerfile's
default remains production; CI selects the branch's mode explicitly. The launchers
set `/version.txt` to the checkout commit unless `REVISION` is supplied. For an explicit
development build from PowerShell:

```powershell
$env:BUILD_MODE = "development"
./run.bat
```

Set `BUILD_MODE` to `production` to build the production variant. Without Docker, from
`apps/web/`, use `$env:NODE_ENV = "development"` followed by
`npm run build:editor -- --mode development` and `npm run preview`. Set `NODE_ENV`
and `--mode` to `production` for the production variant; changing only Vite's mode
does not enable development controls.

To check the built controls locally, set `BUILD_MODE` to the matching mode and run
`node tests/editor-build.check.mjs http://localhost:4173/` from `apps/web/` while preview is running.

Browser checks use the locked Playwright package. From `apps/web/`, run once:

```sh
npm run browser:install
npm run browser:verify
```

With the container running:

```sh
npm run test:deployment -- http://localhost:8081/
```

Run browser checks from a non-root sandbox-capable host with the pinned Node/npm
and verified official Chrome. The Docker build image deliberately does not install
or launch a browser; running it as root is not an alternative to sandbox proof.
From `apps/web/`, with the development container running on its normal host port:

```sh
node tests/deployment.check.mjs http://127.0.0.1:8081/
BUILD_MODE=development node tests/editor-build.check.mjs http://127.0.0.1:8081/
```

In PowerShell, set `$env:BUILD_MODE = "development"` before the second command.
For production, select `production` in both the image build and test environment.
The deployment check exercises packaged editor and recovery flows. From the repository root, `node tools/check-browser.mjs`
checks the four source-level authoring suites against Vite and the built preview.
CI runs both source fixtures and packaged-application checks on its non-root host.
Do not add `--no-sandbox`, privileged containers, or weakened host security settings.

## Local API and PostgreSQL integration

For optional full-stack testing, `compose.server.yaml` adds the API and PostgreSQL
to the editor. It requires a running Docker Linux engine. Standard editor development
uses the setup above; shared environment addresses are listed at the top of this guide.

Set `SPATIA_DATABASE_PASSWORD` and `SPATIA_API_PASSWORD` privately in your environment
or an ignored root `.env` file. Use different randomly generated hexadecimal passwords
of at least 32 characters. Keep them stable when restarting an existing database;
changing `POSTGRES_PASSWORD` does not rotate an already initialised PostgreSQL account.
Do not print resolved Compose configuration or commit credentials.

`API_IMAGE` and `MIGRATION_IMAGE` select prebuilt API and migration images; local builds
default to `spatia-api:local` and `spatia-migrations:local`.

To enable publication, set `PUBLICATION_ORIGIN` to the externally reachable HTTPS
origin, for example `https://localhost:8444` for this local stack. Use only an origin:
no credentials, path, query or fragment. Compose passes it to the API as
`Publication__Origin`; if it is unset or invalid, publishing remains unavailable.
For another device, configure the actual HTTPS origin reachable and trusted by that
device. Request headers do not choose the returned publication URL.

From the repository root:

```sh
docker compose -f compose.yaml -f compose.server.yaml -p spatia-server config --quiet
docker compose -f compose.yaml -f compose.server.yaml -p spatia-server up -d --build --wait
```

The editor and API share `https://localhost:8444`; `SERVER_PORT` changes the host port.
Caddy issues a local certificate. Its CA certificate is stored in the gateway data
volume at `/data/caddy/pki/authorities/local/root.crt`; use that certificate with your
test client's CA option without installing it in the operating system trust store.
Browsers show a certificate warning for this local CA by default.
Keep TLS verification enabled in integration checks. Check the editor, `/healthz` and
`/api/v1/auth/session`; an anonymous session request must return 401.

Startup applies migrations before granting the API restricted database access. The
database has no host port; the running API receives its own password and persists
cookie-encryption keys separately. Stop the stack while retaining its database and keys:

```sh
docker compose -f compose.yaml -f compose.server.yaml -p spatia-server down
```

Do not add `--volumes` when keeping project or account data.

## What CI does

Pushes to `main` and `dev` and manual dispatches run the full build and regression suites.
Pull requests targeting either branch get a read-only web check. Oxlint, Bun type checking,
Vitest and both Vite builds run in parallel with the other source checks. For PRs that only
edit web unit tests or TypeScript modules with a colocated test, Vitest runs the changed tests,
each changed module's colocated test, and tests related through its import graph. Documentation
and registered browser fixtures add no Vitest tests to a PR. An unknown input or a full run
exercises the entire unit suite.
The native builds and standalone Docker build also typecheck. npm installs the pinned Bun binary.
The release image is built concurrently with the source checks and is tested behind Caddy.
Both build modes enforce the 500 kB JavaScript chunk budget.

The PR selector skips the frontend browser fixtures for documentation, web unit-test and
C# test-only changes. C# test edits still run all server shards. The selector chooses
the groups that own changed browser entry scripts, nested fixtures or preview HTML routes. Application code,
shared helpers, configuration, assets, server changes and an unavailable comparison run the
full browser set. Each browser group runs against its own Vite server. The catalog in
[`browser-checks.json`](../.github/ci/browser-checks.json) records seconds per command, its
optional route and any nested fixture paths. List a nested fixture under every group that uses it.
Leave shared infrastructure and inputs also consumed by C# outside those lists so that CI runs
the full suites for those changes. CI assigns the longest commands first to the least-loaded of six runners.
Player walking runs independently from the preview parity checks. Locally, `npm run test:player-parity` runs both.
CI schedules the desktop, phone and tablet editor checks separately. `npm run test:browser`
runs all three, including both orientations on each mobile device.
Each group retains logs, screenshots and measured durations in `browser-seconds.tsv`.
Update the catalog with representative full-run timings when the workload changes.

Windows and macOS validate setup, dependency boundaries, browser policy and native builds
on full runs. Every source check validates imports and cycles. The separate module-removal
proof runs on architecture tooling, dependency, build configuration or CI planner changes,
and on manual runs. Two jobs divide the modules. The first also checks the unmodified
application and exercises the forbidden-import probes. The packaged checks exercise workspace
routes, the admin dashboard, development-only sample controls and the real Caddy configuration. Publishing requires
successful source, packaging, native, server, fixture and applicable architecture checks.
CI reuses the runner's Chrome only when browser verification passes the version and
sandbox policy. Otherwise it restores or downloads the pinned official Chrome `.deb`,
checks its SHA-256, installs it and verifies the browser again. Package absence, hash
mismatch or installation failure fails the job. Update the browser policy floor and the
action's package version and hash together when raising the security floor.

The recovery check includes place–move–undo–save–reload and JSON transfer into a fresh
browser context. Its output and the editor check output are retained under `apps/web/test-results/`.

The packaged checks copy `/srv` and `/srv-restricted` from the editor image into separate
runner temporary directories. `checks-<sha>` retains package logs, validation results, screenshots
and the test CA certificate. `source-<sha>` retains the web check logs, JUnit XML and architecture
graphs. Both jobs upload available diagnostics on failure.
After the Caddy access and browser checks pass, `web-<sha>` contains one copy of the
verified public web root for 14 days, including on manual feature-branch runs. QA and M3
reviewers can extract it and serve the static files. Signed-in authoring and catalogue
access require the API, database and authenticated gateway.

CI #421 stored 128.38 MiB in `checks-<sha>`. Its ZIP contained 118.54 MiB of compressed
restricted files, two 3.57 MiB public trees and 2.63 MiB of diagnostics. Using those
entries, the two new archives would total about 6.21 MiB plus ZIP overhead and the new
catalogue test log. That saves about 122 MiB and projects 607.6 MiB of stored artifacts
for a comparable run, down from 729.71 MiB. Organization billing covers a different scope.
[Baseline run and artifacts](https://github.com/Team-Meshworks/gam300/actions/runs/44320426331)

Three server test runners each use a disposable, loopback-only PostgreSQL 18.6 service on
a memory-backed volume. Each restores NuGet, installs web dependencies and extracts Caddy in parallel.
The Release build packages the installed GLB validator and checks it against a real model before
discovering the full TUnit inventory. The planner distributes serialized browser work before
filling each runner by recorded group duration. Opt-in `ClassName.DisplayName` timings in
`server-browser-seconds.json` allow independent browser cases to be assigned separately.
Unlisted cases stay with their class. The format
checks run once alongside project-format validation. EF migration checks run once on the first
server runner. Each runner verifies its TRX against its selected cases. All three runners must report
the same partition digest, verifying all UIDs. Full runs always exercise every shard. PRs also exercise every shard for
changes outside documentation, web unit tests and registered frontend browser fixtures. See the [server guide](../apps/server/README.md#toolchain-and-checks).

The check job has no package-write permission. After a successful push or manual run on
`dev` or `main`, and after the web, native compatibility and server jobs pass, a separate
publishing job pushes the exact tested images to the private GHCR package
`ghcr.io/team-meshworks/gam300`. Each release records its immutable digest, source commit,
branch and CI run ID. The short-lived image-transfer artifact is retained for two days;
test/web artifacts for 14 days and the small release bundle for 90 days. Retain registry
images and release bundles needed for reviewed recovery; old images may become unavailable.
Feature branches can run validation through manual dispatch; run the relevant checks
locally before requesting review.

**Private GHCR handoff proposal.** The package API returned 403 for `gam300` with the
available credential, which lacks `read:packages`. Its 404 for the proposed `gam300-ci`
package leaves staging visibility and Actions grants unverified. Before enabling staging,
verify private package visibility and repository access. Grant staging writes only on a
push or manual dispatch of `dev` or `main` in `Team-Meshworks/gam300`. Run that job on
a GitHub-hosted runner. Feature, PR and fork checks need only read access.
[GitHub package access settings](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)

Record the three tested local image IDs and match each against its staging manifest's
config digest. Pass those immutable manifest references, the producing run and attempt,
and deployment files to the gated publisher. After all required checks pass, including
the selected architecture proof, copy each manifest by digest into the release package.
Require all three destination digests to match before writing `release.json`.
Test a publish-only retry with an earlier producer attempt and keep staging data available
for at least the current two-day retry window. Deployment continues to use the manual
environment gate, current branch head, selected CI run and release-package digests.

To roll back the archive layout, revert this workflow change through review and rerun CI.
That restores both public copies and the raw restricted catalogue to future private
diagnostic archives.

Superseded CI runs are cancelled. Deployments are serialized per environment, and a VM
file lock also prevents concurrent changes to the same deployment.

The web check also starts the editor/API/PostgreSQL stack and verifies HTTPS,
CSRF bootstrap, anonymous access denial, migrations and the restricted database role.
The migration image runs a framework-dependent EF bundle on the pinned ASP.NET runtime;
the check reruns it against the same database and verifies migration history is unchanged.
Failure logs are retained; disposable CI volumes are removed after the check.
Releases include the tested editor, API and migration images, both Compose
configurations and the gateway configuration. `release.json` records the image
digests as `image`, `apiImage` and `migrationImage`.

### Run CI on demand

Open **Actions > CI > Run workflow**, select `dev` or `main`, then choose **Run workflow**.
With an authenticated GitHub CLI, the equivalent is:

```sh
gh workflow run ci.yml --ref dev
```

Choose `dev` for a development release or `main` for a production release.
Feature branches can also be selected for manual validation. Merging into either supported branch
automatically runs CI on the resulting commit. Deployment requires the selected
run to match the current branch head and deploys that run's tested images.

Manual dispatch requires repository write access, and the workflow must exist on the
default branch. Workflow changes follow the same feature to dev to main promotion path.
See GitHub's
[manual workflow guide](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).

## Deploy and recover

1. Wait for the intended branch's push CI run or manually run **CI**. Copy its run ID from the summary
   or the number at the end of its GitHub URL.
2. Open **Actions > Deploy > Run workflow**.
3. Select `dev` for development or `main` for production. Enter the CI run ID.
4. The workflow verifies the run's workflow identity, branch, event, success and commit,
   then checks the branch head again after environment approval and before Docker login.
   Older runs and development images for production are rejected.
5. Check the deployment result and open the environment's URL.

Server deployments require a release containing all three images. The supported workflow
does not deploy older runs, including as a rollback. A failed image pull leaves the existing
release running. Releases may briefly interrupt service.

Development and production use separate databases and credentials. After pulling the
candidate images, a server deployment stops the API and application gateway, starts
PostgreSQL only and takes a fresh private backup of the actual retained database in
`backups/` before candidate startup. Every attempt, including a retry, takes a new
backup. Database volumes are preserved after failures.

**Development cutover.** The same manual **Deploy** button handles the create pause.
After pulling all three images, the runner pauses project creation, duplication and
class creation on both development HTTPS addresses. These routes return 503 with
`Retry-After: 120`. Authenticated legacy-resolution PUTs are also paused. The
runner backs up the outer Caddyfile before installing the development imports on an
existing VM. The pause marker lives in the outer gateway's persistent configuration
volume, so the block also applies while the application gateway is stopped.

The runner drains the application gateway before stopping the API. It keeps a private
`before-<commit>-clean.*.dump` before installing the insert guards on `projects`
and `classrooms`. Every attempt then takes a `before-<commit>-guarded.*.dump`
under those guards and reads the archive with `pg_restore`. A retry keeps the
guards from the failed attempt in place. The guarded dump contains the triggers.
Use these labels and the recovery procedure below when selecting a backup.

The API starts after migrations, grants and insert-guard installation complete.
Once the public and internal checks pass, Deploy verifies zero-row inserts as
the API role, removes the gateway pause and checks the create routes. The canonical
domain must return the Spatia session challenge to an anonymous create. An IP
alias excluded by the API host allowlist may return 400 after the pause is lifted.
If a health check fails, leave the pause in place and retry **Deploy** with the
successful CI run for the current `dev` head.

For a signed-in development smoke check, configure both `DEPLOY_SMOKE_USERNAME`
and `DEPLOY_SMOKE_PASSWORD` as secrets in the GitHub `development` environment
for a dedicated low-privilege creator account. Deploy signs in, reads the current
session and verifies access to the project list before reopening. A partial pair
fails preflight. With both absent, Deploy records the signed-in check as skipped.

A failed backup, startup or health check leaves the API and application gateway stopped;
the deployment does not restart an older API against the retained database. A subsequent
successful CI release for the current branch head can be deployed normally. A successful
rollout removes an obsolete `server-recovery-required` marker; existing recovery records
and backups are retained. Editor-only releases retain their runtime rollback. An interrupted
process may leave candidate services running; inspect their state before recovery.

Deploy the receipt and generation migrations with the API before serving clients that use
server-backed creation recovery. The deployment checks the anonymous creation-operation
route and a bodyless legacy-resolution PUT through both the public and inner gateways. Both
must return 401 with the `SpatiaSession` challenge, distinguishing the application response
from an outer Basic challenge. The checks use no application credentials and make no writes.
After migrations and grants, the database setup selects receipt fields and all nine
`public.legacy_creation_bindings` columns with `LIMIT 0` as the API role. Missing columns or
insufficient read permission stop startup. Apply `20261114170716_AddLegacyCreationBindings`
with the receipt and generation migrations. The legacy-binding migration does not backfill
historical creates. Downgrades are blocked when the respective history exists.

Stop and drain old hosts and unkeyed writers during rollout, before enabling the release or
header-only keys. Old hosts could ignore the header or accept an unkeyed request without a
resolution. After the upgraded fleet is serving, unchanged integrations may resume and use
the explicit resolution flow. Clients can prepare body keys where supported. A new key cannot
identify an earlier unkeyed commit. Older server binaries cannot safely replace the upgraded
server after the migrations. Review backup and forward recovery before rollout, and follow the
[creation recovery contract](api-recovery.md#project-and-class-creation) for pre-upgrade work.

Do not blindly restore a backup: migrations are not reversed and restoring a backup can
discard later writes. Database restoration requires a reviewed procedure during downtime.
Keep backups outside the VM as well.

The existing HTTPS gateway remains in place. Spatia accounts provide sign-in, and API
and database services are not exposed directly.

The application Caddy HTTP listener accepts forwarded headers only from the explicit
application bridge gateway address (`SERVER_NETWORK_PREFIX`.1/32); it resolves the
client IP using strict proxy parsing and forwards one normalized address to the API.
The API trusts the inner Caddy's fixed address and consumes one forwarded hop. The local
HTTPS listener does not trust forwarded client headers. Preserve the outer gateway's
header sanitization and the loopback-only port binding; verify the observed bridge peer
and forwarding behavior in the target Linux Docker environment before deployment.

`/healthz` and `/version.txt` expose only liveness and the deployed commit. The login page
and UI bundles are public. Project data, administration data and the bundled development
catalogue require an authenticated API session. Both build modes emit catalogue media and
thumbnails under `/restricted-assets/`; the image moves them to `/srv-restricted`, outside
the public `/srv` file root. `server.Caddyfile` checks `/api/v1/auth/asset-access` before
forwarding any catalogue request to the web service's private port 8081. Anonymous,
expired, disabled and password-change-only sessions cannot read those bytes. All catalogue
responses use `Cache-Control: private, no-store`, including HEAD and range requests.

Keep the web service's port 8081 unpublished. The standalone `compose.yaml` stack exposes
only public UI files and cannot serve the catalogue; use `compose.server.yaml` for signed-in
asset access. Vite's local development/preview server is not the deployment access boundary.
Run `node apps/web/tests/restricted-catalogue.check.mjs` to check both build modes, and after
an editor build run `CADDY_BINARY=/path/to/caddy node deploy/restricted-assets.check.mjs` to
verify direct byte denial, authenticated delivery, both organization deletion methods and a
legacy-resolution PUT through the pinned Caddy gateways. The browser uses POST for deletion;
versioned DELETE remains compatible.
CI also checks the real image's separate roots and an anonymous GLB request against the
API stack. These access controls do not approve redistribution: SCRUM-73 still requires
redistribution-ready replacements before the development catalogue is publication-ready.

The in-progress development publication integration captures referenced built-in delivery
bytes in private, immutable, content-addressed PostgreSQL blobs after verifying their manifest
hash. Each asset is linked to its publication and served only after normal publication access
and membership checks; an unlisted link permits anonymous recipients to read its assets.
Approved database assets continue through their existing path. Production does not resolve
or serve built-in development publication assets. Apply the
`20261109000000_AddDevelopmentPublicationAssets` migration before running this integration,
and include retained blobs in database backups and restore checks. Sample redistribution
terms remain unconfirmed; this integration is not rights approval or evidence of deployment.

## VM setup

The VM uses Ubuntu 24.04 x86-64, Docker Engine and the Compose plugin. Runtime applications
bind only to loopback; a separate `vthere-gateway` Compose project owns HTTP 80/8080 and
HTTPS 443/8443/9443. Preserve SSH access when managing these TCP firewall rules.
Do not expose Docker's socket or a database port over the network.

`deploy/gateway.Caddyfile` requests a Let's Encrypt IP certificate with the `shortlived`
profile. Caddy renews it automatically; its certificate volume must remain persistent.
Port 80 must remain reachable for ACME validation. This works without a purchased domain.
See [Let's Encrypt IP certificates](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)
and [Caddy TLS configuration](https://caddyserver.com/docs/caddyfile/directives/tls).

The live gateway serves the domain using a standard Let's Encrypt certificate and retains
IP routes and wiki routing. Its certificate volume must persist for automatic renewal.
The observed domain certificate has Let's Encrypt YE1 issuer, the domain as CN and SAN,
and expires 7 February 2027. The production outer Basic gate was removed; Spatia's session
and API authorization remain in force. Development's `PUBLICATION_ORIGIN` is the domain
URL on port 8443. The deployment script sets the API host allowlist from that URL.

Both GitHub environment `APP_URL` variables were updated to the domain URLs and read back.
Server deployment derives `PUBLICATION_ORIGIN` from `APP_URL`; maintain those values when
deploying. Before future gateway changes, back up its files and validate the candidate
Caddy configuration before recreation (its admin API is disabled). Preserve the
certificate volume and wiki routing, then verify HTTPS, both app routes and authorization.
The 10 November gateway backup is `/home/vthere-runner/vthere/gateway/domain-backup.PtGFGK`
(root-owned, mode 700). The local SSH key path is `C:/Users/dalto/.ssh/gam300-deploy`.

Create a private gateway directory on the VM and copy `deploy/gateway.compose.yaml`,
`deploy/gateway.Caddyfile` and `deploy/.env.example` there. Rename the example to `.env`,
set `SITE_IP` and restrict the file to its owner. The app's `/login` page handles
sign-in; the gateway does not add HTTP Basic authentication. Protected account
pages redirect confirmed signed-out sessions to `/login`, while API requests retain
their normal 401/403 responses. Start the gateway from that directory:

```sh
docker compose -f gateway.compose.yaml up -d
```

Existing outer gateways may retain HTTP Basic authentication in addition to Spatia's
application login. Development cutover installs its create rule in the development
sites of that gateway and preserves the configured login and TLS settings.
For a gated environment, set GitHub environment secrets `DEPLOY_BASIC_AUTH_USERNAME`
and `DEPLOY_BASIC_AUTH_PASSWORD` to its existing Basic username and plaintext password
(not the Caddy password hash). Leave both unset for an ungated environment.
The workflow passes these only to public HTTPS health probes using curl configuration
on stdin, without storing them in release files or command arguments. Login and CSRF
must succeed through the gate, while a request without a Spatia session must still
return 401. Private loopback API probes receive no Basic credentials.

These secrets must be configured before attempting a gated deployment. Store them as
environment secrets, not variables. Check the live gateway before deciding whether an
environment still requires them.
A missing or incorrect pair fails the probes; it does not disable either login layer.

The root `/` shows sign-in for signed-out users and routes signed-in creators and
educators to `/home` and administrators to `/admin/dashboard`. Selected server projects
open at `/?projectId=<id>` after the account and edit permission are verified. Browser
recovery remains scoped to the account and project. Existing unscoped browser drafts are
not automatically attached to a project; retain their browser data until a recovery path
is provided. Session and CSRF cookie names include the environment because browser cookies
are shared across ports on the VM IP. Upgrading these cookie names requires one fresh
application sign-in. Models load when referenced by the active scene or selected for
placement; failed requests retain the scene and expose Retry, with a separate sign-in
link for expired sessions. The packaged `editor-session-loading.check.mjs` regression
covers this flow using real GLBs and a simulated account API; the server HTTPS suite
provides real Identity/database coverage.

Use a dedicated `vthere-runner` account for the self-hosted runner, with Docker access and
the custom `vthere-deploy` label. Install it as a system service using GitHub's runner setup
instructions. This runner executes manual deployment jobs only; CI checks run on
GitHub-hosted Ubuntu. Docker access grants control over the host: repository
writers and deployment workflow changes must be trusted. Revisit runner isolation before
making the repository public or accepting untrusted workflow changes.

Create GitHub environments `development` and `production`, restrict their deployment branches
to `dev` and `main` respectively, and set each environment's `APP_URL` variable to its URL.
The deploy job uses its short-lived `GITHUB_TOKEN` with package-read permission and removes
its temporary Docker credentials after the run. No VM password or permanent registry token
is stored in the repository.

Application state is kept under `/home/vthere-runner/vthere/{development,production}`.
`current/` records the running image/configuration; `previous/` records the prior successful
deployment. From an SSH session, inspect production with:

```sh
sudo -u vthere-runner docker compose -p vthere-production \
  --env-file /home/vthere-runner/vthere/production/current/.env \
  -f /home/vthere-runner/vthere/production/current/compose.yaml ps
```

Replace `ps` with `logs --tail 100` or `restart web` as needed; replace `production` with
`development` for the other environment. A restart uses the currently deployed image.
For a server-inclusive release, also pass `-f current/compose.server.yaml` using its
absolute path before the command to include API, database and gateway services.
Use the deployment workflow to change versions. Do not run global Docker prune or
volume-removal commands on this VM: Wiki.js and its database share the Docker daemon.

## Assets and storage

Large GLBs, Blender sources and the existing Blender backup use Git LFS. Small thumbnails,
manifests and source code stay in normal Git. Existing files are converted going forward;
the setup does not rewrite shared history or remove older Git blobs. Keep LFS objects
available for old commits used by builds. Very large recordings, datasets or installers
belong in access-controlled external storage, with provenance and a stable reference in Git.

Keep `.env` files, keys and registry credentials out of Git. The repository is private;
GHCR packages and CI artifacts containing development assets must retain appropriate access.

## Verification evidence

### Application folder move — 3 October 2026

The web package now lives in `apps/web/`. CI, Docker, the root launchers, asset loading,
architecture tooling and setup instructions use that location. All 79 tracked files
were preserved; application code, dependency manifests and asset bytes are unchanged.

Local Windows checks passed: lint, formatting, TypeScript, 189 unit tests, asset validation,
the launcher failure/success checks, architecture enforcement and all ten isolated module
removals, all four authoring browser suites, and development/production builds with their
build browser checks. Workflow YAML, referenced CI paths and Docker copy sources were also
checked. Asset validation retains the three existing distribution-licence warnings.

Docker is not installed on this machine, so the container build and packaged Caddy checks
remain for CI. No remote CI run or deployment was performed for this move.

### Visitor shortcut regression — 3 October 2026

The [failed dev CI run](https://github.com/Team-Meshworks/gam300/actions/runs/37038095171)
stopped at `Authoring resumes on exit`. An IndexedDB recovery backup could still be
pending after leaving Visitor mode, causing the shared keyboard handler to drop
Duplicate, Copy/Paste and Undo/Redo. Background backups now allow these edits;
Visitor mode and foreground file operations retain their keyboard guards.

The integration check holds a real backup's completion, verifies Visitor isolation,
then duplicates and undoes/redoes while the backup is pending. It also verifies that
edits made during the backup reach the next recovery record with their redo history.
This reproduced the original assertion before the fix and passed afterward.
Local lint, formatting, TypeScript, all 189 unit tests, and the integration and
history-recovery browser checks passed. CI still owns the Docker/Caddy verification.

### Deployed environments — 23 September 2026

Verified on 23 September 2026:

| Environment | Deployed commit                            | Successful CI                                                                    | Successful deployment                                                            |
| ----------- | ------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Development | `f4ca18e725fdffaa4fa3beb1d78a5bba8026febc` | [35863197853](https://github.com/Team-Meshworks/gam300/actions/runs/35863197853) | [35865493351](https://github.com/Team-Meshworks/gam300/actions/runs/35865493351) |
| Production  | `4f5fa8c98e2556419d23b38f334b017280429feb` | [35864105358](https://github.com/Team-Meshworks/gam300/actions/runs/35864105358) | [35865630988](https://github.com/Team-Meshworks/gam300/actions/runs/35865630988) |

Both live sites passed the Chromium deployment check over trusted HTTPS with the team
login: editor loading, server policy, model/textures, placement and undo. Anonymous
requests to the application require authentication; public health/revision endpoints
report the expected commits. The later wiki setup moved Wiki.js to trusted HTTPS on
9443; HTTP 8080 redirects there. Both application version responses stayed unchanged.

The [cross-branch guard check](https://github.com/Team-Meshworks/gam300/actions/runs/35865302138)
deliberately supplied a development CI run to production. Validation failed and the VM
deployment job was skipped. An earlier [production CI failure](https://github.com/Team-Meshworks/gam300/actions/runs/35863591012)
also blocked publishing; fixing its Vite/model request interception produced the successful
production run above. That CI failure was discovered during setup, not deliberately injected.

The runner service `actions.runner.Team-Meshworks-gam300.vthere-vm-deploy.service` is enabled
at boot. The application containers and gateway have restart policies; certificate data
persists in the gateway volume. Host reboot recovery and a real failed-release rollback
have not been exercised. Rollback logic is covered by the automated deployment script check.

Private-repository branch protection remains unavailable on the current GitHub plan.
Asset distribution rights and the full save/reload browser loop remain open integration
work. This evidence does not mark all of S34/T13-01 complete.
