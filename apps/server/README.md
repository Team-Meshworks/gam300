# Server persistence, accounts and security

## HTTP API versioning

Use `/api/v1/...` for all HTTP API clients. Unversioned `/api/...` routes have been
removed and return a no-store 404 `application/problem+json` response with code
`api_not_found`, without redirects. Unknown API paths and unsupported versions return
the same 404. API asset URLs use `/api/v1/...`; authorization, CSRF, request limits
and error behavior continue to apply.

The path is the version selector; query parameters and headers do not negotiate a
version. Keep v1 compatible as it evolves; introduce a separately supported version
for breaking HTTP contract changes. API versions are independent of stored project
schema versions. Visitor links under `/p/{publicationId}`, `/healthz`, and
`/version.txt` are unchanged. Upgrade clients and server together and keep them
compatible during rollback: older clients using unversioned routes will stop working.

Administrator account and organization directory reads and reversible lifecycle
operations are described in the [directory API contract](../../docs/account-directory.md),
including authorization, fields, pagination, safeguards and session effects.
See [API write recovery](../../docs/api-recovery.md) for authentication challenges,
creation receipts, committed responses, asset limits and recovery after a lost reply.

This .NET 10 ASP.NET Core host contains a bounded draft-save reader, the Identity/
PostgreSQL account persistence foundation, project draft schema/access service, request-security boundary and private
administrator provisioning/reset operations. Accounts Part 5 adds explicit login, current-session,
logout and current-password change to the existing CSRF bootstrap and three administrator
POSTs. [Accounts Part 7](#scrum-45-part-7-authorized-project-list-and-open) adds protected
project list/open routes. The [backend follow-on](#scrum-6645-protected-save-and-project-lifecycle)
adds PUT, create/duplicate, assignment and archive/reopen, for fifteen production routes.
A parsed envelope remains untrusted: the service requires current authorization and
the bounded envelope checks. New mutations also pass the shared project validator and
packaged catalogue; a known exact retry is reconciled before mutable content validation.
The [Part 5d boundary](#scrum-66-part-5d-validated-document-and-storage-boundary)
is registered in the application and used by the read, save and creation routes.

`SaveEnvelopeReader.ReadAsync(HttpRequest, Guid, CancellationToken)` returns a
`SaveEnvelopeReadResult`. It contains either `Envelope` (a `ParsedSaveEnvelope`) or
`Error` (a `SaveEnvelopeError`); the caller supplies the parsed route project ID.
Successful parsing retains `UnvalidatedDocumentJson`, including unknown
and duplicate nested document properties, for later domain validation. Root
`projectId` is required exactly once and must match the route ID. A document containing
only that ID can parse successfully; parsing does not establish a valid project.

The request envelope contains exactly `expectedRevision`, `clientMutationId` and
`document`. Revisions use integer JSON tokens in `0..9007199254740991`; mutation and
document IDs use UUID D form. Input must be UTF-8 `application/json`, with omitted or
UTF-8 charset and absent or identity content encoding. The reader rejects a UTF-8 BOM.
It reads at most 6 MiB plus one overflow-detection byte, independently of declared
Content-Length, and accepts a document of at most 5 MiB in its original UTF-8 JSON
representation. Internal whitespace counts. Document nesting depth is at most 32,
with an additional level for the envelope. Production PUT applies the matching
Kestrel limit; deployment must also preserve this contract at its reverse proxy.

Expected failures return fixed status/code/path/message data without authored
content. Cancellation and stream I/O failures propagate, and the reader leaves the
request body open. It does not emit an HTTP response or grant access.

## Draft save retry contract

Each save committed by the receipt-enabled server has a receipt keyed by project and
`clientMutationId`, retained for the project's lifetime. It records the actor, original
expected revision, request digest, committed revision and saved time. Document, revision
and receipt commit in one transaction under the project-row lock used by assignment and
archive writes.
Current edit authorization and session checks apply before any replay or conflict is
disclosed. Archive denies saves; a later reopen can replay if the actor has edit access.
Receipts contain metadata and a digest, not another document; storage grows with each
successful save and there is no automatic expiry.

An exact retry returns its original `{projectId,revision,clientMutationId,savedAt}`
acknowledgement without writing another revision, even after newer saves or metadata
changes. That acknowledgement confirms the original commit; it does not assert that
its revision is still current. Reusing an accepted project mutation ID with a different
actor, original expected revision or original document representation returns an
authorized 409. A known exact receipt is checked before mutable document/catalogue
validation, after bounded envelope parsing and current authorization. Unknown IDs
still undergo full validation and require the current revision. Keep the exact pending
JSON and ID after an uncertain outcome; whitespace, key order, escapes and numeric
spelling are part of the server-derived [retry digest](#scrum-66-part-5d-validated-document-and-storage-boundary).

Migration `20261029122111_AddProjectSaveReceipts` backfills only the latest populated
legacy mutation slot, deriving its expected revision as the stored revision minus one.
It cannot reconstruct older or cleared slots. A populated slot at revision zero violates
the receipt constraint and rolls back the migration instead of being silently skipped;
investigate such data before retrying. Receipts are authoritative for replay; the legacy
latest fields remain, and metadata changes may clear them without deleting receipts.
Do not allow older server binaries to write during or after migration: mixed-version
writers can bypass the receipt table. Downgrading the schema drops receipts and loses
their retry history. Review a coordinated write boundary and data provenance before any
rollout; this implementation does not establish a deployed migration or erase old data.

### Receipt verification — 29 October 2026

On the receipt working tree based on `29e81ff`, the real PostgreSQL 18.6 full repeat
passed **557/557**, zero skipped, in **3m10.498s**. Earlier targeted tests failed against
the latest-only implementation, then 12 historical route/lifecycle cases and 14 receipt
cases passed after the change. Both full runs passed all 51 persistence cases after
correcting two test expectations from foreign-key violation to restrict violation.
The first full run passed 556/557; a test-only cookie-minting failure occurred before
the save, with cause undetermined. A sandboxed rerun executed zero tests because named
pipe IPC was denied; the unchanged five-case normal rerun passed 5/5. No code changed
between the full runs.

The guarded cold API and PostgreSQL restart passed in **21.964s**. Save A committed
revision 2 and B committed revision 3 with different content. After restart an exact A
retry returned its original acknowledgement without changing B. Changed reuse of A
returned 409; a fresh authorized Creator reopened B with its revision, content and saved time.
Existing session, storage and account lifecycle checks also passed. The nonsecret
result and test reports are local ignored artifacts under `.artifacts/`; they are not
part of the repository. This is backend verification, not client autosave integration,
deployed migration or parent acceptance.

### Bounded review and legacy retry decision — 31 October 2026

**What this change does:** [PR #28](https://github.com/Team-Meshworks/gam300/pull/28)
stores a receipt for each accepted save so a matching retry can return the original
acknowledgement after later revisions. Current authorization still controls replay;
the receipt, revision and document commit together.

The review compared head `6efd9f0c1804f6f34ea4465493eec2e3bf023a85` with
`29e81ff763243a048fc73dd340a2cb7dbd1d34ce` and found **no confirmed actionable
defect** in this backend slice. The [bounded endpoint](Spatia.Server/Projects/Saving/ProjectSaveEndpoints.cs)
passes the parsed request to the [save service](Spatia.Server/Projects/Saving/ProjectSaveService.cs),
which locks and reauthorizes before looking up a receipt. The [policy](Spatia.Server/Projects/Saving/ProjectSavePolicy.cs)
compares actor, expected revision and request digest; the [writer](Spatia.Server/Projects/Saving/ProjectSaveWriter.cs)
stages the document and receipt in the caller's transaction. The
[migration](Spatia.Server/Persistence/Migrations/20261029122111_AddProjectSaveReceipts.cs),
model constraints, lifecycle callers and rollback paths were also reviewed.

[CI run 76](https://github.com/Team-Meshworks/gam300/actions/runs/40886048672)
passed its server job on PostgreSQL 18.6 with 557 tests, none failed or skipped.
The [endpoint tests](tests/Projects/ProjectSaveEndpointTests.cs) cover historical retries,
access denial, concurrent saves and receipt/commit failures. The [persistence tests](tests/Projects/ProjectPersistenceTests.cs)
verify fresh migration, backfilled fields and invalid legacy-row rollback. They do
not establish a single old-server save → migration → HTTP retry run. The cold restart
and fresh-browser API result above is a separate earlier local record; no tests were
rerun for this review. The assumed load is a classroom pilot with concurrent editors;
no numerical capacity target or throughput measurement was available. Receipt metadata
grows with every accepted save and has no automatic expiry.

**Decision required before relying on the upgrade:** the SCRUM-66 owner and the
data/rollout owner must decide whether the documented legacy boundary is acceptable
for any real pre-upgrade data. The migration recovers only the latest populated
legacy slot. For a forgotten older ID, an authorized retry at its old revision
cannot be reconciled: it conflicts if the document is still valid, or can fail
validation first. Reuse with the current revision can be treated as a new valid
mutation. None of these outcomes proves whether the original save committed.

- If no required historical retry depends on missing records, explicitly accept the
  project-lifetime receipt guarantee from the receipt-enabled server and the limited
  backfill for earlier saves. Confirm the treatment of any uncertain legacy saves.
- If earlier receipts must be recoverable, the existing latest-only fields cannot
  reconstruct them. Keep that acceptance open and identify an authoritative source
  or agreed reconciliation path; do not fabricate missing acknowledgements.

The rollout owner must also define a coordinated write boundary that prevents old
and new writers from overlapping, and a rollback/restore approach that accounts for
older binaries bypassing receipts and schema downgrade dropping receipt history.
These are open decisions, not evidence that a rollout or legacy-data assessment has
occurred. The backend slice is ready for review; SCRUM-50 format and SCRUM-67/126
client integration remain separate from it and from parent-story acceptance.

## Toolchain and checks

Install .NET SDK **10.0.401**. `global.json` disables SDK roll-forward and selects
Microsoft.Testing.Platform. The test project uses TUnit **1.68.17**. The included NuGet
lockfiles fix its dependency graph. Restore normally retains NuGet vulnerability
checks. Changes to package versions require deliberately regenerating and reviewing
the lockfiles.

Run the canonical check block below from `apps/server/` so the scoped SDK pin applies.

CI executes the full suite across three Ubuntu runners with independent PostgreSQL 18.6 services.
Each discovers the current assembly and assigns groups of cases using recorded durations
in [`server-class-seconds.json`](../../.github/ci/server-class-seconds.json). Opt-in `ClassName.DisplayName`
timings in [`server-browser-seconds.json`](../../.github/ci/server-browser-seconds.json) allow independent
browser cases to be assigned separately. Unlisted cases stay with their class.
The planner distributes browser-locked work first, then fills each runner by total time. New classes start with
a weight of one second per discovered case. All three runners verify their TRX results against the
assigned cases and must agree on every UID in the partition. Each `server-checks-<shard>-<commit>`
artifact contains its report, case selection and measured group durations in `class-seconds.json`,
including individual case keys where registered.
Use all shards from representative full runs to refresh the weights. For
[`server-browser-seconds.json`](../../.github/ci/server-browser-seconds.json), sum the TRX durations
of cases marked `NotInParallel("Browser")` on the class or method. The standalone cold-restart acceptance remains a local operator check.

The assembly caps concurrency at four per runner. Browser scenarios and proxy checks share the
`Browser` lock. The API cases in mixed classes use their class lock, and only tests that change
process-wide configuration require global exclusion. Each fixture gets a fresh schema. Ordinary
fixtures apply the same generated migration SQL in one batch. Migration tests use the EF migrator
for their specific starting states, upgrades and rollbacks. The fixture keeps physical connections
independent for tests that exercise competing transactions.

The full suite includes `ProxyChainTests`, which starts two Caddy processes and a
local ASP.NET test host. Provide the pinned Caddy **2.11.4** executable through
`CADDY_BINARY` (or as `caddy` on `PATH`) and Node 24.22.2 on `PATH`;
`SPATIA_TEST_NODE` may specify the Node executable instead. CI extracts Caddy from
the pinned image. The filtered proxy test uses anonymous test-only endpoints and
does not require PostgreSQL:

```sh
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build -- --minimum-expected-tests 1 --treenode-filter '/*/*/ProxyChainTests/*'
```

This local loopback test does not establish Linux Docker bridge or VM behavior.

The build checks both projects with nullable analysis, style enforcement and warnings
as errors. The minimum-test option is passed to the test module after `--`, so skipped
tests do not satisfy it. The test runner uses local named pipes; a restricted
Windows sandbox denied those pipes before executing tests and before loading the
formatter workspace. The formatter and test commands were verified outside that
sandbox. A normal developer shell does not inherit that sandbox restriction.

Verified on 9 October 2026 against the working tree: locked restore passed; Release
build passed with zero warnings/errors; both formatting checks passed; **74 tests
executed and passed, zero skipped**. Tests cover strict envelope fields, revision/UUID
boundaries, root binding, preserved unvalidated JSON, malformed Unicode and JSON,
media/encoding, byte/depth limits, misleading lengths, short nonseekable reads,
cancellation, I/O failures and request-body lifetime. Generated reports are ignored
by Git:

- `test-results/Spatia.Server.Tests_net10.0_x64.trx`
- `test-results/Spatia.Server.Tests-windows-net10.0-report.html`

The first executed run found malformed Unicode property-name comparisons escaping
as exceptions; the reader now handles that comparison failure and the regression
cases pass. Earlier sandbox runner attempts executed zero tests and were failures.
The initial build's added IDE0005 warning override required unrelated XML-document
generation; that override was removed while retaining the scoped style rules.

The historical reader run above did not exercise PostgreSQL or Identity. The account
foundation and request-boundary checks below are separate historical slices. Later
sections record domain validation, account workflows and fresh-browser project persistence.

## Identity and organization persistence foundation

`Accounts.ApplicationUser` inherits `IdentityUser<Guid>` and initially sets `IsActive`
and `MustChangePassword` true. The inherited password hash, normalized username,
security/concurrency stamps and lockout fields remain owned by ASP.NET Core Identity.
Inherited user/role claim IDs remain integers. `ApplicationRoles` provides stable
Administrator, Educator and Creator names/UUIDs, seeded through the migration.

`Persistence.ApplicationDbContext` uses Npgsql and the default Identity v1 schema.
`AddSpatiaAccounts(IServiceCollection, string)` registers that context and standard
Identity user/role stores. It returns `IdentityBuilder` for subsequent configuration;
this registration keeps framework manager/password defaults. The request-security
composition below adds its policies. The administration service uses the same context and stores.

The database permits at most one global role and at most one organization membership
per user. Current-principal validation requires one fixed role and the matching active
organization membership for non-administrators. Administrator provisioning establishes
these records atomically.
`organization_memberships` requires an existing organization and the same user/role
pair in Identity's assignments, and permits only Educator or Creator membership.
Referenced organizations and role assignments cannot be deleted while a membership
uses them. Organization IDs are UUIDs and names are required with a 256-character
limit. The project draft schema and current project endpoints are described below.

Package pins are Identity EF/EF Core Design **10.0.12** and Npgsql EF **10.0.3**;
Microsoft EF dependencies resolve to **10.0.12** in the lockfiles. The repository-local
`dotnet-ef` manifest pins **10.0.12**. Restore the tool with `dotnet tool restore`.
`ApplicationDbContextFactory` requires `ConnectionStrings__Spatia`; it fails when the
variable is absent. Do not put real connection strings in source or command arguments.
The documented EF commands use the TUnit executable as their design-time startup.
The running API host is `Spatia.Server`.

The canonical check block below restores the tool and builds the startup executable
before running the three migration-tool checks with private configuration still set.

Review generated migrations and SQL before applying them. There is no startup-time
migration or public-schema database reset. Current startup configuration requires an
explicit database target.

## Disposable PostgreSQL checks

The database tests require `SPATIA_TEST_DATABASE_CONNECTION` and fail explicitly if
it is missing. The fixture accepts only a literal loopback host (`127.0.0.1` or `::1`)
and database **spatia_scrum45_test**, then confirms `current_database()` before it
creates a random `spatia_scrum45_<uuid>` schema. Each fixture uses that schema as its
search path, applies the actual production migration, and removes only the exact
schema it created. It never uses `EnsureCreated`, resets `public`, or clears other
data. Direct fixture connections disable pooling so reopened-scope durability uses new
connections. Duplicate-insert races use separate contexts.

Ordinary database and HTTPS application fixtures cache the current production migration
SQL and apply it in one batch to each new schema. Tests for upgrades, reapplication and
rollback use the EF migrator against their chosen starting state.
`PostgresAccountFixtureTests` compares both schema catalogs, seeds and history, then
checks independent same-ID records and cleanup. Independent fixtures share the
disposable test database but use separate schemas, application hosts and schema-scoped
connections. Each HTTPS host owns a bounded pool that is disposed with the host;
direct fixture scopes remain unpooled. If migrations gain EF seeding delegates,
revisit this setup path: generated SQL does not execute those delegates.

Use a dedicated disposable PostgreSQL instance. The local SCRUM-45 setup uses the
official **postgres:18.6** image, a unique container with `spatia.task=SCRUM-45` and
`spatia.disposable=true` labels, an automatically assigned port bound only to
`127.0.0.1`, and fresh image-owned anonymous storage. It creates only the test database
and a synthetic test user. Container credentials are random and passed via process
environment. A private connection file and non-secret container identity are saved
under ignored `.artifacts/`; these are local setup evidence, not tracked configuration.
Keep the exact owned container for controlled restart verification, then remove only
that recorded container/storage when authorized. Never point these tests at Wiki.js,
partner, pilot or shared databases.

For a fresh checkout with Docker running and its CLI on PATH, configure the test
process privately. These PowerShell commands create a unique container with no bind
mount or reused volume; keep its recorded ID for scoped cleanup:

```powershell
$taskArtifacts = Join-Path (Get-Location) '.artifacts'
$taskConnectionPath = Join-Path $taskArtifacts 'scrum45-postgres-connection.txt'
$taskMetadataPath = Join-Path $taskArtifacts 'scrum45-postgres-container.json'
if ((Test-Path -LiteralPath $taskConnectionPath) -or (Test-Path -LiteralPath $taskMetadataPath)) {
  throw 'A retained setup is already recorded; revalidate and reuse it instead.'
}
New-Item -ItemType Directory -Path $taskArtifacts -Force | Out-Null
$taskContainerName = 'spatia-scrum45-postgres-' + [Guid]::NewGuid().ToString('N').Substring(0, 12)
$env:POSTGRES_PASSWORD = [Convert]::ToBase64String([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
try {
  $taskContainerId = docker run --detach --name $taskContainerName --label spatia.task=SCRUM-45 --label spatia.disposable=true --publish 127.0.0.1::5432 --env POSTGRES_DB=spatia_scrum45_test --env POSTGRES_USER=spatia_test --env POSTGRES_PASSWORD postgres:18.6
  if ($LASTEXITCODE -ne 0) { throw 'Disposable container creation failed.' }
  $taskPort = docker inspect --format '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}' $taskContainerId
  if ($LASTEXITCODE -ne 0) { throw 'Cannot read the owned container port.' }
  $env:SPATIA_TEST_DATABASE_CONNECTION = 'Host=127.0.0.1;Port=' + $taskPort.Trim() + ';Database=spatia_scrum45_test;Username=spatia_test;Password=' + $env:POSTGRES_PASSWORD
} finally {
  Remove-Item Env:/POSTGRES_PASSWORD -ErrorAction SilentlyContinue
}
$taskReady = $false
for ($taskAttempt = 0; $taskAttempt -lt 30; $taskAttempt++) {
  docker exec $taskContainerId pg_isready -h 127.0.0.1 -p 5432 -U spatia_test -d spatia_scrum45_test 2>$null | Out-Null
  if ($LASTEXITCODE -eq 0) { $taskReady = $true; break }
  Start-Sleep -Seconds 1
}
if (-not $taskReady) { throw 'Owned disposable PostgreSQL did not become ready.' }
$env:ConnectionStrings__Spatia = $env:SPATIA_TEST_DATABASE_CONNECTION
$taskMounts = docker inspect --format '{{json .Mounts}}' $taskContainerId | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or @($taskMounts).Count -ne 1 -or $taskMounts[0].Type -ne 'volume' -or
    $taskMounts[0].Destination -ne '/var/lib/postgresql' -or $taskMounts[0].Name -notmatch '^[a-f0-9]{64}$') {
  throw 'Cannot record exactly one new anonymous image-owned volume.'
}
$taskImageDigest = 'postgres@sha256:74935e72241653ca55e0414067e6d8763aceb8a810eb51b452253ec3dcfc4336'
$taskDigests = docker image inspect postgres:18.6 --format '{{json .RepoDigests}}' | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $taskImageDigest -notin @($taskDigests)) { throw 'Official image digest mismatch.' }
New-Item -ItemType File -Path $taskConnectionPath | Out-Null
$taskIdentity = [Security.Principal.WindowsIdentity]::GetCurrent().User
$taskAcl = Get-Acl -LiteralPath $taskConnectionPath
$taskAcl.SetAccessRuleProtection($true, $false)
$taskAcl.SetOwner($taskIdentity)
$taskAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($taskIdentity, 'FullControl', 'Allow'))
Set-Acl -LiteralPath $taskConnectionPath -AclObject $taskAcl
[IO.File]::WriteAllText($taskConnectionPath, $env:SPATIA_TEST_DATABASE_CONNECTION)
[ordered]@{ containerId = $taskContainerId.Trim(); containerName = $taskContainerName; host = '127.0.0.1'
  port = [int]$taskPort.Trim(); database = 'spatia_scrum45_test'; username = 'spatia_test'
  imageDigest = $taskImageDigest; expectedVolume = $taskMounts[0].Name; connectionPath = $taskConnectionPath
} | ConvertTo-Json | Set-Content -LiteralPath $taskMetadataPath
$taskContainerId
$taskContainerName
$taskPort
```

Run the canonical check block below from `apps/server/` with this private configuration.
It restores packages and tooling, builds, then checks migrations and tests before removing both
connection environment variables. Preserve or remove only the recorded owned container
and its new anonymous volume; never clean containers or volumes globally.

For the retained SCRUM-45 container, revalidate its recorded identity, labels and owned
storage before starting it. Its published loopback port is assigned dynamically: read
the actual port after every restart and update the private connection file and non-
secret ownership metadata before loading them. The last observed port was 54350 and
may change. Then use this alternative configuration step:

```powershell
$env:SPATIA_TEST_DATABASE_CONNECTION = [System.IO.File]::ReadAllText((Join-Path (Get-Location) '.artifacts/scrum45-postgres-connection.txt'))
$env:ConnectionStrings__Spatia = $env:SPATIA_TEST_DATABASE_CONNECTION
```

Run the required checks:

```powershell
dotnet restore tests/Spatia.Server.Tests.csproj --locked-mode
dotnet tool restore
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
New-Item -ItemType Directory -Path .artifacts -Force | Out-Null
dotnet ef migrations list --no-connect --project Spatia.Server --startup-project tests --configuration Release --no-build
dotnet ef migrations has-pending-model-changes --project Spatia.Server --startup-project tests --configuration Release --no-build
dotnet ef migrations script --idempotent --project Spatia.Server --startup-project tests --configuration Release --no-build --output .artifacts/identity-migration.sql
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/quality-final -- --report-trx --minimum-expected-tests 1
Remove-Item Env:/SPATIA_TEST_DATABASE_CONNECTION
Remove-Item Env:/ConnectionStrings__Spatia
```

The added tests cover design/DI model agreement, guarded database targets, migration
and role seeds, standard store resolution, normalized username races, password hashing,
account flags/stamps/UTC lockout durability, single-role/organization constraints,
invalid memberships, restricted deletion and transactional rollback without orphan
users/assignments. These Part 2 schema/manager checks did not establish HTTP authorization behavior.
Part 3 adds the request-boundary checks below, and Part 4 adds actual administration.
Part 5 supplies explicit account-session operations; account lifecycle and project access remain later work.

Part 2 was verified on 14 October 2026 before the request-boundary additions:
locked restore, Release build (zero warnings/errors), both format checks, local tool
restore, no-connect migration listing, pending-model check and idempotent SQL generation
passed. **91 tests executed and passed, zero skipped**: 74 unchanged reader cases,
11 real PostgreSQL persistence cases and 6 model/guard cases. The final suite took
6.850 seconds and wrote the TRX/HTML paths listed above. A post-run database catalog
check confirmed zero `spatia_scrum45_*` fixture schemas remained. Reapplying the
migration preserved an existing synthetic account and the three role seeds.

The first new-source build found nullable assertion-return handling in the tests;
the shared test helper now handles it. The first executed suite passed 90/91 cases;
the restricted-deletion assertion was corrected to PostgreSQL `restrict_violation`
(`23001`), then the final suite passed. No production behavior was weakened.
The owned disposable container and configuration are retained for later verification.

## API request-security foundation

`Hosting.SpatiaApplication.Build(WebApplicationBuilder)` composes the real Kestrel
host. `Program` builds and runs it; no automatic schema migration or account
provisioning happens at startup. `GET /api/v1/auth/csrf` returns `{requestToken}` and an
ASP.NET antiforgery cookie. All browser JSON writes require a single `X-CSRF-TOKEN`
header; bootstrap again after the authenticated principal changes. The administration
and account-session routes below extend the original Part 3 boundary. No project
endpoint is shipped yet.

Startup requires `ConnectionStrings__Spatia`, `DataProtection__KeyDirectory` (an
absolute existing directory) and explicit non-wildcard `AllowedHosts`. Operators
must protect the database configuration and Data Protection directory with appropriate
filesystem/account permissions. This slice does not encrypt persisted key XML at rest;
operator account/filesystem protection is required. Keys persist with application isolation
`Spatia:<environment name>`. Provision an HTTPS certificate through standard Kestrel
configuration or a verified developer certificate. The host rejects HTTP with 400
rather than redirecting it. A non-secret development invocation, after privately
setting the database and key directory and configuring HTTPS, is:

```powershell
$env:AllowedHosts = 'localhost;127.0.0.1'
$env:ASPNETCORE_URLS = 'https://127.0.0.1:7443'
dotnet run --project Spatia.Server -c Release --no-build
```

`TrustedProxies__0`, `TrustedProxies__1`, and so on may identify explicit trusted
proxy IPs. With no entries, forwarded headers are ignored. With entries, the host
accepts one forwarded For/Proto hop from a known proxy and ignores Forwarded-Host.
Automatic forwarded-header configuration is rejected. Wildcard host values,
including unspecified-address aliases, are rejected at startup. The host's default
request-body ceiling is **16 KiB**. Kestrel counts HTTP/1 chunk framing within that
ceiling. This test writer emits one four-hex-digit chunk with no trailers, adding
13 framing bytes: its tested decoded boundary is 16,371 bytes, versus 16,384 bytes
with Content-Length. Chunk framing overhead is not universally 13 bytes. Part 6a
below lets the declared-length guard follow an endpoint's Kestrel limit after routing.
Every production account route keeps the default; no project endpoint exists yet.

The Identity application cookie is Secure, HttpOnly, SameSite=Lax and nonpersistent.
It has no sliding expiration. Its protected absolute cutoff remains eight hours from
sign-in across framework security-stamp refreshes, and the exact cutoff is expired.
Every cookie request rechecks the current database user, security stamp, fixed role
ID/name, membership and active organization. Cookie role/org claims cannot grant
permissions. `CurrentAccount` is the scoped HTTP feature containing current non-secret
account metadata. Invalid account state rejects/clears the cookie; database failure
returns 503 while preserving it. Forced-password state has no ordinary access, and
`CurrentAccount` policy permits it only on the intended auth path/verb allowlist.

`SecurityPolicies.FullAccount` is the default/fallback policy; `CurrentAccount` and
`Administrator` are explicit policies; administration uses `Administrator`. `AuthenticationRateLimit`
is 60 requests/minute per trusted effective IP; `AccountWriteRateLimit` is 20/minute
per validated current user, with IP fallback. The endpoint concurrency limit after
authentication is 64, with no queue. It does not bound the current-principal database
checks that run before authorization. Rate rejections return 429 plus Retry-After. Protected anonymous and
forbidden requests return 401/403 problem JSON with no sign-in redirects. API failures
include a fixed code and trace ID; transport/host-filter failures may be fixed empty
responses. Response logs contain method, route template, status, duration and trace
ID, with framework diagnostics suppressed even under conflicting category rules.
Passwords, cookies, tokens, connection strings, bodies and raw exception text are
excluded. Identity composition configures 12–128-character passwords and five-failure,
five-minute lockout options. Part 3 configured those options; Part 5 below supplies
the real login handler and verifies actual lockout behavior.

The new tests use built-in Kestrel, a short-lived synthetic test certificate and a certificate-
pinned HttpClient, real PostgreSQL owned schemas, a controlled clock and owned temporary
key directories. Synthetic sign-in/probe/write routes are appended solely by the test assembly;
they do not ship in the API. On Windows, the certificate is exported/reloaded in memory
with default temporary provider key storage for Schannel and disposed with its fixture;
no PFX file, certificate-store entry or global trust change is created. Test setup failures and cleanup are scoped to the exact
created schema and key directory. A browser case uses the existing apps/web Playwright
**1.63.0** package and Chromium to check real same-origin bootstrap, cookie visibility,
principal refresh and JSON-write rejection/acceptance. Its isolated browser context
allows the synthetic certificate only for this loopback test flow and blocks other
origins; it does not install a certificate or change global browser trust.

Run the canonical checks above from `apps/server/`, with the disposable PostgreSQL
instance running. The browser case also requires `npm ci` and `npm run browser:install`
from `apps/web/`, followed by `npm run browser:verify` on a non-root sandbox-capable
host. It uses this checkout's pinned Playwright dependency with verified official
Chrome, not the bundled Chromium cache. Set `CHROME_PATH` only when selecting an
existing official Chrome for Testing binary. Remove obsolete `PLAYWRIGHT_MODULE`,
`PLAYWRIGHT_CHANNEL` and `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` overrides; they fail
closed. No additional server test-host/time-provider/browser package is required.
Database configuration is removed from the Node child's environment.

Part 3 was verified on 14 October 2026 against the working tree based on `3e63b057`
after source review. Locked restore, Release build (zero warnings/errors), both format
checks, pinned EF tool restore, no-connect migration listing, pending-model check
(no model changes) and idempotent SQL generation passed. **163 tests executed and
passed, zero skipped**, in **24.149 seconds**: the 91 baseline cases plus 13 current-
principal, 16 cookie/CSRF/password/browser and 43 host-boundary cases. The final TRX
and HTML use the `test-results/` paths recorded above. The passed browser flow used
**Node 24.19.0**, **Playwright 1.63.0** and actual **Chromium 153.0.8010.12**;
non-secret runtime metadata is in `.artifacts/scrum45-browser-version.txt`.

The first formatting checks found final CRLF markers and initializer whitespace in
new files; scoped nonsemantic formatting fixed them. The first full run executed
163 cases with 125 passed and 38 failed: the synthetic creation-time certificate was
not usable by Windows Schannel, and the browser path assumed the wrong MTP working
directory. In-memory certificate export/reload and resolving the script from the
test assembly's known project layout fixed the fixture; one focused HTTPS case passed.
The second full run passed 162/163 in 25.034 seconds. Its remaining assertion treated
HTTP/1 chunk framing as free space; the pinned Kestrel budget includes it. The corrected
four declared/chunked boundary cases passed, then the final 163-case suite passed.
Production behavior was not weakened to satisfy these fixture corrections.

The historical Part 3 tests prove current request boundaries, JSON CSRF and retained-key application-
instance reconstruction. That run did not establish real administrator provisioning,
password login/logout workflows, project access, full frontend usability or database-
container restart acceptance. Persisted key XML remains unencrypted at rest and the
64-request concurrency limit begins after authentication; the operator protection and
preauthorization database-check limitations above remain.
Final cleanup verification found zero owned PostgreSQL fixture schemas, zero public
tables and no remaining fixture key directories. Root revalidated and stopped only
the recorded disposable container; it is exited, with its volume and protected local
configuration retained. No further application tests were run for documentation-only
corrections.

## Private bootstrap and administrator operations (Part 4)

`dotnet Spatia.Server/bin/Release/net10.0/Spatia.Server.dll bootstrap-admin` is the
private operator entry point. It builds the actual application services without
starting a listener. Supply exactly UTF-8 JSON `{userName,initialPassword}` through
redirected standard input, at most 16,384 bytes. Interactive input, additional command
arguments, unknown/duplicate/wrong-case JSON fields and incomplete input are rejected.
Passwords belong neither in arguments nor environment variables nor JSON files.
The database connection remains private process configuration.

The command takes a PostgreSQL role-assignment table lock and creates a new global
Administrator plus its standard role in one transaction. Any existing fixed-ID
administrator assignment causes refusal, including an inactive or forced-change
administrator. It never promotes, resets or re-enables an existing account. Exit codes
are **0 created**, **3 existing administrator**, **2 invalid input/username collision**
and **1 failure/cancellation or uncertain completion**. Output contains fixed messages.
There is no automatic administrator creation during ordinary startup.

After the canonical build above, configure the intended, reviewed/migrated application
database and protected key directory privately. Bootstrap does not apply migrations.
From `apps/server/` in PowerShell 7.4+, use a password prompt and a redirected child
stream, without saving the credential payload:

```powershell
$env:ConnectionStrings__Spatia = Read-Host 'Application connection string' -MaskInput
$env:DataProtection__KeyDirectory = Read-Host 'Existing protected absolute key directory'
$env:AllowedHosts = 'localhost'
$bootstrapUserName = Read-Host 'New administrator username'
$bootstrapSecurePassword = Read-Host 'Temporary password (12-128 unchanged characters)' -AsSecureString
$bootstrapProcess = $null
try {
  $bootstrapPassword = ConvertFrom-SecureString $bootstrapSecurePassword -AsPlainText
  $bootstrapJson = @{ userName = $bootstrapUserName; initialPassword = $bootstrapPassword } | ConvertTo-Json -Compress
  $bootstrapStart = [System.Diagnostics.ProcessStartInfo]::new('dotnet')
  $bootstrapStart.UseShellExecute = $false
  $bootstrapStart.CreateNoWindow = $true
  $bootstrapStart.RedirectStandardInput = $true
  $bootstrapStart.StandardInputEncoding = [System.Text.UTF8Encoding]::new($false, $true)
  $bootstrapStart.ArgumentList.Add((Join-Path (Get-Location) 'Spatia.Server/bin/Release/net10.0/Spatia.Server.dll'))
  $bootstrapStart.ArgumentList.Add('bootstrap-admin')
  $bootstrapProcess = [System.Diagnostics.Process]::Start($bootstrapStart)
  $bootstrapProcess.StandardInput.Write($bootstrapJson)
  $bootstrapProcess.StandardInput.Close()
  if (-not $bootstrapProcess.WaitForExit(30000)) {
    $bootstrapProcess.Kill($true)
    $bootstrapProcess.WaitForExit()
    throw 'Bootstrap outcome is uncertain; inspect private database state before retrying.'
  }
  'Bootstrap exit code: ' + $bootstrapProcess.ExitCode
} finally {
  $bootstrapPassword = $null
  $bootstrapJson = $null
  $bootstrapSecurePassword.Dispose()
  if ($null -ne $bootstrapProcess) {
    if (-not $bootstrapProcess.HasExited) {
      $bootstrapProcess.Kill($true)
      $bootstrapProcess.WaitForExit()
    }
    $bootstrapProcess.Dispose()
  }
  Remove-Item Env:/ConnectionStrings__Spatia -ErrorAction SilentlyContinue
  Remove-Item Env:/DataProtection__KeyDirectory -ErrorAction SilentlyContinue
  Remove-Item Env:/AllowedHosts -ErrorAction SilentlyContinue
}
```

The administrator initially requires a password change. At the Part 4 verification
gate, its tests minted sessions through routes in the test assembly. Part 5 below
adds real sign-in and first-password completion and replaces that browser shortcut.
Retained Data Protection XML is not
encrypted at rest: operator account and filesystem protection remain required.

All three writes require the current, active, unforced Administrator, the existing
CSRF header and the `AccountWrite` rate policy:

| Route | Required JSON | Result |
| --- | --- | --- |
| `POST /api/v1/admin/organizations` | `name` | 201 `{id,name,isActive}` |
| `POST /api/v1/admin/users` | `userName,initialPassword,role,orgId` | 201 `{userId,userName,role,orgId,isActive,mustChangePassword}` |
| `POST /api/v1/admin/users/{id}/password` | `newTemporaryPassword` | 204 |

Username and organization name are preserved unchanged, 1-256 characters and not
whitespace-only; username also follows standard Identity allowed-character rules.
Organization names containing NUL are rejected. Passwords are preserved unchanged,
12-128 characters, without composition rules. Only exact fixed role names are
accepted. `orgId` is a required key even when null: Administrators require null;
Educators/Creators require an active organization. Unknown, duplicate, wrong-case,
wrong-type and missing JSON properties are rejected. Fixed problems map invalid input
to 400, normalized username collision/optimistic concurrency to 409, unavailable
organization to 422 and an authorized missing reset target to 404. Passwords, reset
tokens, hashes, stamps and raw Identity descriptions are absent from responses/logs.

Provisioning commits account, role and required membership together. Reset generates
and consumes a standard Data Protection reset token inside the server, setting the
forced-change flag before the standard manager update, inside one outer transaction.
It rotates the security stamp and preserves account activation, memberships, role and
lockout state. It neither retries stale credentials nor automatically unlocks an
account. Existing target-account cookies, including the administrator's own cookie after self-reset,
fail the next current-stamp check with 401. The reset handler does not sign in or
refresh a session; a normal five-minute framework renewal may still emit an old-stamp
actor cookie with the original absolute cutoff. On self-reset, that renewed cookie
has the old stamp and fails next time; an administrator resetting another account
keeps its own actor session usable.
A lost response can mean an uncertain committed result; inspect state and use an
explicit administrator reset rather than blindly replaying credential operations.

Part 4 verification uses the same guarded database and HTTPS
fixtures, real redirected bootstrap processes, deterministic added/modified-user
save barriers and a test-only transaction-commit failure/cancellation interceptor.
The browser check now calls the real organization/account/reset routes and verifies
revocation of the target's old cookie; its sign-in remains a test-only helper.
The nonredirected-console refusal branch is source-reviewed only in the headless
harness. No full login/logout/first-password, product UI, project or database restart
acceptance is claimed. The actual execution evidence follows.
The initial locked restore and pinned tool restore passed. The first Release build
found five test-only compile errors: the captured-log API returns a joined string,
so assertions were corrected to use string containment. Release build then passed
with zero warnings/errors. Production formatting passed; test formatting initially
reported initializer whitespace and final line endings. Scoped nonsemantic formatting
corrected those differences, and test-format verification plus Release rebuild passed.
The no-connect migration list, pending-model check (no changes) and idempotent SQL
generation passed. No new packages, schema migration or production behavior change
was needed for verification.

The first full run executed **251 cases: 250 passed, one failed, zero skipped**, exit
2, in **93.214 seconds**. Its sole failure was the bootstrap concurrency observer's
application-name filter: PostgreSQL truncates its 66-byte tag to 63 bytes. A shorter
61-byte tag retaining the unique schema fixed the observer. Two malformed CLI fixtures
also received valid baseline usernames so an independent username failure could not
mask JSON-shape rejection. The corrected concurrency case passed **1/1 in 6.418 seconds**,
and the strict-JSON cases passed **10/10 in 8.354 seconds** after format/build checks.
Initial and focused TRX/HTML reports are retained under `test-results/part4-initial/`,
`test-results/part4-bootstrap-lock/` and `test-results/part4-bootstrap-json/`.
The final full run passed **251 executed / 251 passed / zero failed / zero skipped**,
exit **0**, in **77.283 seconds** (module 76.785 seconds). The final TRX confirms
74 unchanged reader, 11 persistence, 6 model/guard, 43 host, 13 principal, 16 security,
68 administration endpoint and 20 bootstrap cases. Reports use the canonical
`test-results/` TRX/HTML paths above. The actual browser run used **Node 24.19.0**,
**Playwright 1.63.0** and **Chromium 153.0.8010.12**, recording both administration
and CSRF pass markers in `.artifacts/scrum45-browser-version.txt`. No production
behavior changed to resolve the observer or malformed-input fixture corrections.

The retained disposable container was identity/label/volume/binding checked before
restart, with its dynamic loopback port refreshed privately to **58798** for this run.
The initial PowerShell connection-update guard failed before any private file write;
using the actual `DbConnectionStringBuilder` setter corrected the dictionary-adapter
issue. Credentials were not printed. Child processes were awaited/drained, and the
final local check found **zero fixture key directories**. `git diff --check` passed.
Root independently confirmed the final TRX counts/browser markers and queried the
exact owned database: **zero owned fixture schemas and zero public tables**. After
revalidating container identity, task labels, volume and loopback binding, root stopped
only that container with a ten-second timeout and confirmed **exited**. The same
volume and protected private configuration remain retained. Root also confirmed zero
fixture key directories, a passing final diff check, and the separate primary
SCRUM-66 checkout unchanged. Reader, schema and package sources were preserved.
No further application or database checks were run for final documentation-only
corrections. Retained setup is not a user-facing database-restart acceptance test.

## Explicit account sessions and password completion (Part 5)

The account host maps exactly eight production routes. The four account-session
operations share the existing HTTPS, current-database principal, cookie, CSRF,
logging and body-limit boundaries:

| Route | Required JSON / authority | Success |
| --- | --- | --- |
| `POST /api/v1/auth/login` | `userName,password`; anonymous or current full actor; CSRF; `Authentication` rate | 204 and a nonpersistent session cookie |
| `GET /api/v1/auth/session` | `CurrentAccount`, including forced sessions | 200 `{userId,displayName,role,orgId,mustChangePassword}` |
| `POST /api/v1/auth/logout` | `CurrentAccount`; CSRF; `AccountWrite` rate | 204 and application-cookie deletion |
| `POST /api/v1/auth/password` | `currentPassword,newPassword`; `CurrentAccount`; CSRF; `AccountWrite` rate | 204 and refreshed same-account cookie |

Login username is unchanged, 1-256 characters, not whitespace-only and contains no
NUL. Password inputs are unchanged 12-128 characters; strict JSON rejects extra,
duplicate, wrong-case, missing or invalid-null properties. Invalid login bounds are
400 `invalid_login_input`. Shape-valid unknown/wrong credentials, disabled or locked
accounts, invalid role/org state and unsupported two-factor-enabled accounts share
401 `login_failed` and the same fixed message. No timing-equality guarantee is made.
A forced-session actor cannot escape its allowlist by logging into another account;
that login returns 403. A full actor can switch with its current CSRF token, and a
failed switch preserves its existing session.

Login explicitly requests standard Identity lockout on password failure: five failed
attempts cause five minutes of lockout, persisted in PostgreSQL. This protects new
sign-ins and does not revoke an existing session. Standard Identity lockout time uses
system UTC; the test cookie clock is not substituted for it. Tests inspect the actual
five-minute window and move only the isolated account's lockout end into the past
for deterministic recovery, without sleeps.

The session response is current nonsecret database metadata with `displayName` equal
to username and nullable organization only for the global Administrator. It uses
no-store and requires a valid current cookie. Login issues a new eight-hour absolute
session. Password completion verifies the current claim stamp against the loaded
account, requires an ordinally different password, and commits standard hash/stamp
rotation plus `MustChangePassword=false` in one transaction. Failed results/errors or
uncommitted cancellation roll back. Wrong/invalid/same password returns fixed 400;
optimistic concurrency returns 409, while a loaded stamp mismatch returns 401.
An actor already tracked by routine stamp validation can instead lose a late reset
race with 409. Neither path retries stale credentials.

Only after commit does the password operation refresh the same verified/changed
entity's session, retaining the original absolute cutoff. Routine five-minute cookie
renewal and a password refresh near expiry do not start a new eight-hour lifetime.
Concurrent reset may leave a late issued cookie with an old stamp; it fails the next
current-database check. No password verification is followed by an unverified reload
that could authorize the new stamp. A lost response can still mean a committed
credential change: try the submitted new password before requesting an explicit
administrator reset for recovery.

Fetch a new `/api/v1/auth/csrf` token in a separate request after login, account switch,
password completion and logout. Anonymous/principal-change tokens do not interchange.
A same-user password change does not inherently invalidate an old CSRF token because
the standard binding uses identity rather than the security stamp. Logout requires a
current session and clears that browser's application cookie. It does not revoke a
separately captured cookie; this model has no individual-session revocation store.

Part 5 verification uses real HTTPS/PostgreSQL and only
standard test-side Identity/EF extension points to pause verified password snapshots,
old tracked writes and post-commit cookie creation. They check lockout durability,
rollback/cancellation, stale-stamp conflicts, forced completion and original expiry.
The browser now uses actual login/password/session/logout plus real administration;
only its HTML/protected observation probes remain test-only. It does not implement
the SCRUM-126 product UI. Part 6 restart/end-to-end acceptance and project integration
remain separate gates. No new dependency, schema or package change is required.
The locked restore, pinned tool restore and initial Release build passed with zero
warnings/errors. Production format verification passed; initial test formatting found
ten initializer whitespace differences in the new test classes. Scoped nonsemantic
formatting corrected them, then test verification and Release rebuild passed. EF
no-connect migration listing, pending-model inspection (no changes) and idempotent
SQL generation passed. The existing reviewed migration/package graph was preserved.

The first full Part 5 run executed **302 cases: 293 passed, nine failed, zero skipped**,
exit 2, in **124.725 seconds** (module 123.943 seconds). Eight failures came from the
test assertion helper disposing a cached response stream before a second JSON read;
parsing the buffered response string with a scoped `JsonDocument` fixed the helper.
The ninth was a test pause gate never installed: standard Identity
[`AddRoles`](https://raw.githubusercontent.com/dotnet/aspnetcore/v10.0.12/src/Identity/Extensions.Core/src/IdentityBuilder.cs)
replaced the earlier test claims factory. The test now uses the deferred
[`ConfigureContainer`](https://raw.githubusercontent.com/dotnet/aspnetcore/v10.0.12/src/DefaultBuilder/src/ConfigureHostBuilder.cs)
callback and asserts the wrapper actually resolves. No production behavior changed.
The corrected generic-login cases passed **8/8 in 8.431 seconds**, and the
post-commit/pre-refresh race passed **1/1 in 5.398 seconds**, after build/format checks.

The initial Part 5 TRX/HTML and browser metadata are retained in
`test-results/part5-initial/` and `.artifacts/scrum45-browser-version-part5-initial.txt`.
Focused reports are in `test-results/part5-login-focused/` and
`test-results/part5-refresh-focused/`. Part 4's final evidence remains in
`test-results/part4-final/` and `.artifacts/scrum45-browser-version-part4.txt`.
At the Part 5 gate, its test command wrote reports under `test-results/part5/`.
The final full suite passed **302 executed / 302 passed / zero failed / zero skipped**,
exit **0**, in **108.397 seconds** (module 107.892 seconds). The TRX confirms the
251 prior cases plus **44 account-session** and **7 credential-operation** cases.
The existing host/principal/browser cases now exercise the real route integration;
the 74 reader tests remain unchanged. Final reports are
`test-results/part5/Spatia.Server.Tests_net10.0_x64.trx` and
`test-results/part5/Spatia.Server.Tests-windows-net10.0-report.html`.

The actual final browser used **Node 24.19.0**, **Playwright 1.63.0** and
**Chromium 153.0.8010.12**, with administration, CSRF and session-lifecycle pass
markers in `.artifacts/scrum45-browser-version.txt`. This flow uses real login,
first-password completion, provisioning/reset, logout and account switching; it
does not substitute a product UI or establish Part 6 database-restart acceptance.
Release build and test-format verification passed again after the test-only
corrections. Production formatting and all EF checks had already passed; no later
model or schema change required repeating those checks.
No production/test/browser source changed after the final full run began; only
README evidence was updated. No unchanged passing suite was repeated for prose.

Before execution, the exact retained container ID/name/task labels/owned volume and
loopback binding were revalidated; only that container was started. Its dynamic port
was privately refreshed to **54350**, with no credential output. Successful test
helpers awaited their owned subprocesses and drained in-flight requests. Local final
checks found **zero fixture key directories** under both known artifact roots, and
`git diff --check` passed. Root independently parsed the final **302/302** counters
and all ten test-group counts, read all three final browser markers/versions and
confirmed the installed Playwright **1.63.0** package. Root confirmed **zero fixture
key directories** and no production/test/browser source modification after the final
run. Its guarded exact-container query returned **spatia_scrum45_test, zero owned
fixture schemas and zero public tables**. After revalidating ID/name/task labels,
owned volume and loopback binding **54350**, root stopped only that container with
a ten-second timeout and confirmed **exited**. The same volume and protected private
configuration remain retained. Root also verified an empty index, the 22 intended
changed/new server files and the primary SCRUM-66 checkout clean and unchanged.
Part 5 passed final review; no extra application/database execution followed these
documentation-only updates. Part 6 restart/end-to-end and product/project integration
acceptance remain separate work.

## Isolated API and database restart acceptance (Part 6)

Part 6 adds a separate, explicit acceptance runner; ordinary `dotnet test` does not
restart Docker or invoke it. It starts the actual Release `Spatia.Server.dll`, uses
the existing private bootstrap command and production account/project routes, and cold-starts
a different API process after restarting only the retained disposable PostgreSQL
container. It preserves the same generated schema, Data Protection key ring and
`Development` environment across that restart, admitting only the packaged development
sample assets. No production test route, dependency,
schema change or product frontend is added. This standalone acceptance replaces the
old in-process API-rebuild test. Run it after Data Protection/key-storage, account
persistence or relevant host changes; the ordinary TUnit suite no longer establishes
cold API/database restart behavior.

Run from `apps/server/` in **PowerShell 7.4+ on Windows**, after the canonical locked
restore/tool restore/Release build and source review. The runner does not restore or
build implicitly. Docker Desktop must already be running. The existing private
connection and nonsecret ownership files must identify the exact recorded SCRUM-45
container selected by that ownership record; the runner refuses mismatched identity, shared
storage, image or non-loopback mapping. A new checkout must establish and review
its own disposable setup and save the ownership/private files using the fresh-setup recipe above; no source identity edit is needed. Do not point it at a
partner, pilot, Wiki.js or shared database.

Use this checkout's locked Playwright dependency and verified official Chrome.
Run `npm ci`, `npm run browser:install` and `npm run browser:verify` in `apps/web/`
first. This restart runner does not install packages or browsers. For a custom
Chrome for Testing installation, set `CHROME_PATH` to its executable; otherwise
leave it unset to use installed Google Chrome. Old Playwright module/channel
browser overrides are rejected.

```powershell
Remove-Item Env:PLAYWRIGHT_MODULE, Env:PLAYWRIGHT_CHANNEL, Env:PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH -ErrorAction SilentlyContinue
pwsh -NoProfile -File tests/restart-acceptance.ps1 `
  -ExpectedVolume (Get-Content .artifacts/scrum45-postgres-container.json -Raw | ConvertFrom-Json).expectedVolume
```

The default Docker/.NET executable paths and ignored ownership/private connection
paths can be supplied through the corresponding script parameters. The expected
volume is nonsecret ownership evidence, not a database credential. An older retained
record without `expectedVolume` requires supplying its independently recorded volume
explicitly; the runner records that field only after verifying the actual mount. The script
rechecks the exact container ID/name/task/disposable labels, official image digest,
sole image-owned volume and loopback binding before mutations. TCP readiness uses
`pg_isready -h 127.0.0.1 -p 5432`; `current_database()` must match the test database, and actual `version()` must identify PostgreSQL 18.6.
Every restart rereads the automatically assigned host port and updates only the
protected private connection and nonsecret metadata. It never dumps container
configuration or emits a connection string.

Each run creates one `spatia_scrum45_<guid>` schema and one ignored
`.artifacts/restart-<guid>` directory. The existing EF CLI applies the reviewed
migration only with that schema's private search path. The directory has an explicit
current-user Windows ACL and contains a short-lived synthetic PFX plus the retained
key ring; its random PFX password is passed only in child process environment.
Bootstrap credentials go through redirected stdin. API/EF output is captured and
checked privately, and credential/project-body sentinels cannot enter the fixed result artifact.
The Node child receives no database or host-secret configuration. TLS checks are
relaxed only for these loopback synthetic-certificate readiness/browser requests;
no machine certificate store or trust configuration is changed.

The browser provisions an organization and forced Creator through a real full
Administrator session. It records exact account/org metadata, retains the admin
cookie privately, creates and assigns a project, and saves an edited fixture through
the public PUT before signaling the restart checkpoint. After the old API PID exits,
the exact PostgreSQL container stops/starts and a different API PID is ready, the
retained browser must recover the same admin session with byte-identical protected
cookie. The flow remains below the routine renewal interval, proving the same
absolute-cutoff ticket decrypted using persisted keys. The exact saved request must
replay with its original acknowledgement and revision. A separate fresh browser
context must initially be anonymous, then sign in to the persisted Creator with
the same IDs/org/forced state, change its initial password, list and reopen the complete
saved project at the acknowledged revision/time, then log out and lose access.
Another fresh context rejects the temporary password and signs in with the
replacement password. Cookie attributes, empty local/session storage, no IndexedDB
databases and no Cache Storage entries are checked.
Existing TUnit tests retain the separate lockout/expiry/stamp/CSRF and race coverage;
this acceptance does not duplicate those cases or claim a product UI.

The runner bounds and drains its child processes, leaves PostgreSQL running for
independent catalog inspection, and removes only its exact generated schema and
validated generated directory. If a child cannot stop or cleanup fails, it preserves
and records the residue rather than deleting resources still in use. Failure
recovery can start only the same revalidated owned container. The result is a new
nonsecret `.artifacts/restart-acceptance-<guid>.json` containing fixed stage/failure
information, API PIDs, actual PostgreSQL version, current port, cleanup flags and browser versions/pass markers. A child that cannot exit retains its owned PID in that evidence.
It does not print raw child output, credentials, cookies or tokens.

Part 6 passed on **18 October 2026** after independent source review. PowerShell
parsing (PowerShell **7.6.5**), Node syntax, locked restore, local tool restore,
Release build (**zero warnings/errors**) and both format checks passed. Docker's
engine was initially unavailable; the existing Desktop executable was started
hidden, and engine **29.8.0** became ready within the bounded check. No application
behavior or source correction was needed during execution.

The wrong-valid-volume negative check exited **1** before mutation. Independent
checks found the container still exited with unchanged start timestamp, unchanged
private configuration/metadata and no created schema/directory. Its fixed outcome
is retained in `.artifacts/restart-acceptance-e1126275ad044dac9bfbca9426f0fdfe.json`.
The first positive acceptance passed, exit **0**, in **20.556 seconds**. The actual
API PIDs changed **23804 → 24324** across the owned database restart. All three
browser markers passed with **Node 24.19.0**, **Playwright 1.63.0** and
**Chromium 153.0.8010.12**. The queried server was **PostgreSQL 18.6**, Debian
`18.6-1.pgdg13+2`. Its dynamically assigned loopback port was refreshed to **50391**.
Full nonsecret evidence is retained in
`.artifacts/restart-acceptance-6fd435a956194aca8bef37827a33c9ed.json`.

The runner confirmed its schema and temporary directory removed, no cleanup
failures and no retained child PIDs. Root independently revalidated the exact owned
container ID/name/task/disposable labels/anonymous volume/loopback binding, then
queried **spatia_scrum45_test, zero owned fixture schemas and zero public tables**;
its independent temporary-directory count was also zero. PostgreSQL remained running
at this Part 6 gate for the subsequent focused test-quality verification; the final
stop after that verification is recorded below. The previous **302-case Part 5**
suite was preserved and not repeated
for the isolated restart change. A later quality-suite result is not implied by this
acceptance. Parts 7–8 and product/frontend integration remain incomplete.

Parts 7–8 remain blocked on actual project implementations. The 18 October dependency
inspection found the primary SCRUM-66 checkout still contains only the bounded save
reader, and no C# production project store on the freshly fetched origin refs.
Part 7 needs SCRUM-66 schema/storage/current-authorized list/open; Part 8 additionally
needs the SCRUM-50 server validator for valid create/duplicate writes. These account
routes and test fixtures do not substitute either dependency.

## Test-quality review and final verification — 18 October 2026

The review removed **ten redundant executed cases** (seven methods and three
parameter cases), reducing the normal suite from 302 to **292**. The coverage map is:

- Direct duplicate inserts and a hand-built provisioning transaction are covered by
  actual provisioning endpoint duplicate races, sequential normalized conflicts and
  rollback checks that also verify final persisted counts.
- Synthetic cookie/identity-transition assertions are consolidated into real login,
  session, account-switch and browser flows; the three login roles still verify the
  bounded nonpersistent cookie, including absence of `Max-Age`.
- Repeated password-policy/options boundaries are covered by actual credential
  operations; one manager-level **129-character rejection with no persisted user**
  remains to detect loss of the composed maximum-length validator.
- The old in-process key/rebuild case is replaced by the separately executed Part 6
  **cold API process + PostgreSQL restart** acceptance above. Run that standalone
  command after key-storage/Data Protection, auth-persistence or relevant host
  changes; an ordinary TUnit pass does not establish restart behavior.

The **74 reader cases**, real migration/seed/store behavior, schema constraints,
current-principal/status/stamp checks, exact expiry, lockout, CSRF, safe errors/logging,
transaction rollback/cancellation and all **seven credential-operation cases** remain.
Production code, dependencies and migrations were unchanged by the quality review.

Release build passed with **zero warnings/errors** and both format checks passed.
The four focused methods executed **six cases, all passed**: duplicate race **1/1 in
5.413s**, real login **3/3 in 5.401s**, manager maximum **1/1 in 4.002s**, and migration
**1/1 in 3.634s**. Each has TRX/HTML evidence under
`test-results/quality-focused/{duplicate,login,password,migration}/`. They used
`--treenode-filter /*/*/*/<method>` with the actual method names in the source.

One final full suite then passed **292 executed / 292 passed / zero failed / zero
skipped**, exit **0**, in **93.541s** (module **93.059s**). Its groups are **74 reader,
8 persistence, 6 model, 44 session, 68 administration, 20 bootstrap, 7 credential,
43 host, 12 principal and 10 security**. Reports are
`test-results/quality-final/Spatia.Server.Tests_net10.0_x64.trx` and
`test-results/quality-final/Spatia.Server.Tests-windows-net10.0-report.html`.
There were no quality-run failures or test fixes. Restore/model/restart checks were
not repeated for these test-only edits; the accepted isolated Part 6 result remains
separate. No production/test/browser source changed after the final run started.

The final normal browser passed all three administration/CSRF/session markers with
**Node 24.19.0** and **Chromium 153.0.8010.12**, using the same installed **Playwright
1.63.0** module. Its metadata is `.artifacts/scrum45-browser-version.txt`; the accepted
Part 5 metadata was copied to `.artifacts/scrum45-browser-version-part5-final.txt`
before the wrapper ran. All prior TRX/HTML and restart outcomes were preserved.

Root independently confirmed the **292/292** counters and all ten group counts,
read the browser markers/versions, and found **zero `https-<32hex>` or
`restart-<32hex>` directories** under both server and test-output artifact roots.
Its guarded final query returned **spatia_scrum45_test, zero owned fixture schemas,
zero public tables**. Root revalidated the exact container ID/name/task/disposable
labels and sole owned anonymous volume, stopped only that container with
`--timeout 10`, and confirmed **exited** with its volume/private configuration retained.
This supersedes the earlier running-container gate. Parts 7–8 remain blocked as
recorded above. No extra application/database execution followed these final prose
updates.

## SCRUM-66 Part 3 — project draft schema

`Projects.Project` and `Projects.ProjectAssignment` use the existing
`ApplicationDbContext`, Identity UUID keys and PostgreSQL database. Migration
`20261018091152_AddProjectDraftStorage` adds only `projects`, `project_assignments`
and their constraints/indexes; it does not rewrite the initial Identity migration.
The project record stores organization/archive metadata, the authored JSON in
`jsonb`, a separate server revision/schema version, a UTC update instant and nullable
last-mutation actor/ID/digest. Assignments have one project/user pair with explicit
edit/manage/publish flags.

Database checks enforce revision `0..9007199254740991`, a positive schema version,
a JSON object whose root ID and schema version match the relational columns, and a
finite timestamp. The JSON check uses `IS TRUE` so missing or JSON-null metadata
cannot pass through SQL's NULL check semantics. Last-mutation metadata is either
entirely absent or complete with a 32-byte digest. Foreign keys use restricted
deletion and assignments are unique per project/user. Revision is an EF concurrency
token; callers must still implement the later atomic save and authorization protocol.

These checks are structural safeguards, not a project validator or access policy.
The test documents are trusted synthetic database fixtures and need not be complete
authored projects. `jsonb` cannot preserve duplicate JSON keys for later validation;
the original bounded request must pass SCRUM-50 validation before production writes.
There are no project ingestion/save/read endpoints, permission checks, project-row
locks or mutation-reconciliation service in this slice. A stale EF update check
does not establish the authorized-save concurrency acceptance criteria.

`ProjectPersistenceTests` reuses `PostgresAccountFixture`. Its optional migration
target is used only to start the upgrade regression at the actual initial Identity
migration, seed a real account/role/organization/membership, then apply the project
migration and verify preservation. Other callers still migrate to latest. Fixtures
create fresh owned schemas inside the guarded disposable database; they do not
create a new database or migrate public/shared data.

The focused cases cover round-trip storage, actual migration upgrade, relational
constraints/deletion, revision/document/timestamp/mutation boundaries, transactional
rollback and stale EF updates with persisted-state verification. The successful
roundtrip verifies the exact digest bytes `0..31`, JSON array order/values and
assignment flags after reopening the connection.

After revalidating the owned disposable target and privately configuring both
`SPATIA_TEST_DATABASE_CONNECTION` and `ConnectionStrings__Spatia`, these commands
ran from `apps/server/`:

```powershell
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part3-focused -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/ProjectDatabase_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part3 -- --report-trx --minimum-expected-tests 1
```

Verified on **18 October 2026**: the focused run passed **37 executed / 37 passed /
zero failed / zero skipped**, exit **0**, in **9.513 seconds** (module 9.047 seconds).
One complete full suite then passed **329 executed / 329 passed / zero failed /
zero skipped**, exit **0**, in **100.103 seconds** (module 99.629 seconds): the
committed 292-case baseline plus 37 project cases. Both TRX counters were independently
parsed. Each results directory above contains `Spatia.Server.Tests_net10.0_x64.trx`
and `Spatia.Server.Tests-windows-net10.0-report.html`. The full suite's existing
browser case retained its administration, CSRF and session pass markers with
**Node v24.19.0 / Chromium 153.0.8010.12**; no separate browser/restart acceptance
was run for this schema slice.

The initial test-source build reported ten nullable diagnostics because the pinned
TUnit exception assertion returns a nullable exception. Handling that return value
corrected the test source; the final Release build passed with **zero warnings and
zero errors**, and both project format checks passed. Production behavior and
existing account/reader tests were unchanged for these corrections.

The first runtime attempt was interrupted after connection-refused failures against
the retained configuration's stale port. PowerShell adapted an ordinary
`DbConnectionStringBuilder.ConnectionString` assignment as a dictionary entry, and
a nonterminating guard error allowed execution to continue. No complete aggregate
result was captured for that interrupted attempt. The corrected execution preflight
uses `$ErrorActionPreference = 'Stop'` and direct .NET `set_ConnectionString`,
`set_Item` and `get_ConnectionString` methods. Both process-memory environment
targets and actual `current_database()` were verified before retrying the focused
run. No application or migration source change was required.

The existing accounts-owned container was revalidated by its exact ID/name, official
image digest, task/disposable labels, sole owned volume and literal-loopback binding.
Its run port was **127.0.0.1:53094**; that port is historical and must be inspected
again after a later start. The private connection was read from the retained accounts
worktree, and its port changed only in process memory. The original private connection
and metadata files retained their hashes. No credentials were copied into this checkout.

Final guarded catalog inspection returned **spatia_scrum45_test, zero fixture schemas
and zero public tables**. Both known artifact roots had zero generated HTTPS/restart
temporary directories. The exact container was revalidated and stopped with
`--timeout 10`; its **exited** state and retained volume were confirmed. The fresh-schema
and actual Identity-upgrade evidence above does not establish current-authorized
project reads, row-lock save protocols, mutation reconciliation or fresh-browser project
persistence. Those later SCRUM-66 integration gates and SCRUM-50 validation remain.

## SCRUM-66 Part 4: current-authorized reads and shared row locks

`ProjectAccessService.ReadAsync(HttpContext, Guid, CancellationToken)` owns a
repeatable-read transaction. It rechecks current database account authority and
reads the permitted project/assignment projection in that same snapshot. Existing
caller transactions are rejected. Results contain either a detached immutable
`Snapshot` with explicitly unvalidated document JSON, or a `Failure` without any
document, revision or mutation metadata.

The existing cookie validator installs an internal session feature only after
successful validation. It retains the original protected eight-hour cutoff and
clock. Both service operations require that feature, an authenticated principal
with matching unique ID/stamp claims, and fresh database authority. They reject
forced-password sessions and recheck the original cutoff after awaited work.
Role and organization claims, imported JSON and returned UI permissions grant no access.

Creators require a same-organization edit assignment; they cannot manage, and
publishing additionally requires the publish flag. Educators require a
same-organization manager assignment and then have edit/manage/publish permission.
Valid global Administrators have those permissions across organizations, including
inactive target organizations, without needing an assignment. Archived projects
remain readable, with edit/publish false and management retained.

`LockAsync(HttpContext, Guid, ProjectLockPurpose, CancellationToken)` requires a
caller-owned read-committed transaction. It acquires the parameterized project-row
`FOR UPDATE` lock before rechecking current account, assignment and archive state.
`EditDraft` and `ManageAssignments` require a nonarchived project;
`ChangeArchiveState` permits an authorized manager to restore an archived project.
The caller must commit, roll back or dispose its transaction on every outcome,
including denial and cancellation. The helper never owns that transaction.

Assignment/archive writers must adopt this same lock protocol. Separate account
and organization changes receive current checks but have no stronger commit-order
revocation guarantee. A repeatable-read response can represent the complete earlier
snapshot when revocation commits afterward; a new operation checks again.

`ProjectAccessTests` uses actual protected cookies, current account resolution and
PostgreSQL through the existing HTTPS/schema fixtures. Its routes are test-only
operation probes, not product project endpoints. Synthetic project documents test
relational access and need not be complete authored projects. Bounded gates and
observed backend lock waits control races. Source review is complete. On 18 October,
`dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore` passed with
zero warnings/errors, followed by both production/test
`dotnet format <project> --verify-no-changes --no-restore` checks. The first test
build found a raw-string fixture syntax error; increasing its interpolation delimiter
corrected it. Test format verification found nine initializer whitespace issues,
which were corrected; the subsequent build and format checks passed. No package
or dependency changed, so restore was not repeated.

After revalidating the retained disposable PostgreSQL target and setting both
connection environments privately in process memory, these commands ran from
`apps/server/`:

```powershell
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part4-focused -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/ProjectAccess_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part4-fixture-corrected -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/ProjectAccess_IdsImportedHintsAndInsufficientFlags_DoNotGrantAccess*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part4 -- --report-trx --minimum-expected-tests 1
```

On **18 October 2026**, the first focused run executed **50 cases: 49 passed,
one failed, zero skipped**, exit **2**, in **26.750 seconds** (module 25.970).
The other-student setup directly inserted a synthetic account without the required
`NormalizedUserName`, causing PostgreSQL `23502` before the operation ran. Adding
that required fixture field corrected the setup; no production change was needed.
The subsequent Release build passed with zero warnings/errors and test formatting
passed. Initial TRX/HTML reports remain in `scrum66-part4-focused` and are also
preserved in `scrum66-part4-focused-initial`.

Discovery-only attempts to select one parameter row matched zero cases, including
exit **8** and **1** attempts; they executed no tests and establish no passing
evidence. The supported method-prefix filter above then ran the affected seven
cases: **7 executed / 7 passed / zero failed or skipped**, exit **0**, in
**8.060 seconds** (module 7.539). The other 43 unchanged focused cases were not
separately repeated.

One full integrated suite then passed **379 executed / 379 passed / zero failed
or skipped**, exit **0**, in **128.714 seconds** (module 128.200). Its TRX contains
379 passing result entries: the existing 329-case baseline and all 50 access cases.
Each results directory contains `Spatia.Server.Tests_net10.0_x64.trx` and
`Spatia.Server.Tests-windows-net10.0-report.html`. The shared cookie feature and
HTTPS-fixture changes justify this full regression run. The suite's existing
browser case retained administrator, CSRF and session markers with **Node v24.19.0 /
Chromium 153.0.8010.12**. No separate browser or restart acceptance was run.

The exact retained container was revalidated against its name, official PostgreSQL
18.6 image digest, SCRUM-45/disposable labels, sole owned volume and literal-loopback
binding before start and stop. Its historical run address was **127.0.0.1:56641**.
Fail-fast preflight used direct .NET connection-string accessors, verified both
process-memory environment targets against that current port and checked the actual
disposable database before execution. The original private configuration remained
unchanged. Final catalog checks returned **spatia_scrum45_test, zero fixture schemas,
zero public tables**; both known primary artifact roots contained zero generated
HTTPS/restart directories. The exact container was stopped with `--timeout 10` and
confirmed **exited**, retaining its volume and private configuration.

This evidence establishes the bounded read/lock/session protocol with actual
cookies and PostgreSQL. SCRUM-50 validation, atomic saves/retry reconciliation,
SCRUM-69 assignment/archive writer integration, product GET/PUT handlers and project
browser/restart acceptance remain later work. It does not complete SCRUM-66 or its
parent acceptance criteria.

## SCRUM-66 Part 5a: revision and retry decisions

The following Part 5a–5c sections are historical checkpoint notes. Their latest-only
retry behavior and future-work descriptions are superseded by the [current contract](#draft-save-retry-contract).

`ProjectSavePolicy.Decide` implements the document-independent revision and
latest-mutation rules. It takes an existing `ProjectAccessSnapshot`, expected
revision, mutation ID and an opaque 32-byte request digest. It returns
`WriteRequired`, `Replay`, `Conflict` or `RevisionExhausted` without modifying
state or returning a save acknowledgement. `Project.MaxRevision` shares the
existing exact-integer limit with the bounded envelope reader.

A latest retry replays only for the same mutation ID, actor, digest and original
revision (current revision minus one). Changed reuse conflicts. A different
mutation requires the current revision, even if its content is identical. New
writes cannot advance past the revision limit; the latest exact retry can still
replay at that limit. Invalid ranges, digest lengths, incomplete stored mutation
metadata and noneditable snapshots are rejected as caller errors.

This policy does not establish authorization or content validity. Its future
caller must use the actual `EditDraft` lock, retain the transaction, validate
through SCRUM-50 and compute the digest on the server using the agreed document
representation plus project/actor/original revision. No client digest is trusted.
SCRUM-50 TODOs mark those integration points. At the Part 5a checkpoint the policy
had only test callers; the subsequent Part 5b storage helper below also uses it.
The policy itself enables no save route, database write, validator or digest generator.

Only the latest mutation is remembered. An older retry after a newer revision
conflicts; arbitrary reuse of historical IDs with a fresh revision cannot be
detected by this one-slot model. SCRUM-69 assignment/archive writers must clear
all three last-mutation fields when advancing the common revision so the old save
cannot be replayed as a metadata edit. Their integration is still outstanding.

Verification from `apps/server/`:

```powershell
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part5a-policy -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/SavePolicy_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part5a-reader -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/SaveEnvelopeReaderTests/*'
```

The final Release build passed with zero warnings/errors; both formats passed.
Policy checks passed **28/28** (2.946 seconds), and affected reader checks passed
**74/74** (2.715 seconds), both exit 0 with zero failed/skipped. The TRX counters
and all 102 result entries were inspected. The first build found
five test-only CS1061 errors from awaiting TUnit's synchronous `Assert.Throws`;
using synchronous tests corrected them. Production logic needed no correction.

These are pure policy/parser checks. PostgreSQL, browser and the unchanged full
suite were not rerun; no transaction/commit/concurrency guarantee is claimed by
this slice. Validated atomic saves, digest generation, safe acknowledgements and
the remaining Part 5 integration still require SCRUM-50 and further database tests.

## SCRUM-66 Part 5b: conditional draft storage

`ProjectSaveWriter.TryStageAsync` stages a conditional update inside the caller's
ReadCommitted transaction. It reuses the revision/retry policy, then binds the
document, schema version, revision increment, database UTC timestamp and complete
mutation slot in one parameterized PostgreSQL update. The predicate requires the
same project, organization and revision, with the project still nonarchived.
It never inserts a missing project. See PostgreSQL's [UPDATE row-count
semantics](https://www.postgresql.org/docs/18/sql-update.html#SQL-UPDATE-OUTPUTS).

`true` means exactly one row was staged; `false` means the policy did not permit a
new write or no row matched. Neither result acknowledges a saved project. The
caller owns commit/rollback/disposal on every path, and SQL/cancellation errors
propagate. The helper does not refresh EF-tracked objects; read the staged
revision/time without tracking when preparing a future acknowledgement, and send
that acknowledgement only after a successful commit.

At the Part 5b checkpoint, the helper had no DI registration, production caller or
HTTP route. Part 5c below adds an unregistered internal coordinator. The TODOs
require its future production entry point to perform actual SCRUM-50 supported-version/field/
reference validation, obtain current `EditDraft` authority, and compute the request
digest on the server using the agreed representation. The SQL metadata checks and
synthetic test documents do not provide domain validation. HTTP conflict/replay
responses, lost-acknowledgement reconciliation and SCRUM-69 writer integration
remain unfinished; Parts 5–7 and parent acceptance are still open.

Verification from `apps/server/`, on **19 October 2026**:

```powershell
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part5b-writer -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/SaveWriter_*'
```

The final Release build passed with zero warnings/errors in **6.37 seconds** using
SDK **10.0.401**. Both format checks passed; their initial sandboxed attempts were
unable to access the local MSBuild pipe, and passed when that access was allowed.
No source fix was needed. The focused PostgreSQL run passed **16/16**, zero
failed/skipped, exit 0, in **7.571 seconds** (module **6.619 seconds**). Its TRX
counters and all 16 passing result entries were inspected. TRX/HTML reports are
under `test-results/scrum66-part5b-writer/`.

The checks cover all staged fields and preserved array order, independent-connection
visibility before/after commit, explicit rollback, an actual deferred-constraint
commit failure with related writes rolled back, SQL constraint failure, transaction
ownership/isolation, policy rejection, zero-row predicates without upsert, competing
same-revision writes after either commit or rollback, and cancellation during an
observed database lock wait. Bounded `pg_blocking_pids` observations control the
races. These lower-level checks do not replace current-authorization/validator/API
integration tests.

Only the retained disposable PostgreSQL **18.6** container was restarted after
checking its exact identity, image digest, labels, sole owned volume and loopback
binding. Its run port was **127.0.0.1:49900**; future runs must inspect it again.
The retained private connection's port was refreshed only in process memory.
Final guarded inspection returned `spatia_scrum45_test|0|0`: zero fixture schemas
and zero public tables. Both known artifact roots had zero generated HTTPS/restart
temporary directories, and the private connection/ownership files kept their
original hashes. The exact container was stopped and confirmed exited, retaining
its volume and configuration.

No dependency, schema, shared fixture, authentication or HTTP behavior changed.
The unchanged full suite, browser and restart acceptance were not repeated for this
unregistered storage helper. A complete validated, authorized save workflow and
saved-project browser/restart acceptance remain outstanding.

## SCRUM-66 Part 5c: authorized save transaction coordination

`ProjectSaveService.SaveAsync` composes the existing access lock, retry policy and
conditional writer. It owns a ReadCommitted transaction and rejects a caller-owned
transaction. Current `EditDraft` authority is checked before a revision or retry
result is disclosed. New writes read their authoritative revision/time without
tracking and return `ProjectSaveAcknowledgement` only after commit; matching latest
retries return the stored acknowledgement without another write. Access denial
contains neither an acknowledgement nor a current revision.

The original session cutoff is checked after awaited work and commit. Expiry before
commit rolls back; expiry, cancellation or a failure after a durable commit suppresses
success but cannot undo that commit. Exceptions propagate without automatic retry.
Reconciliation must retain the original mutation ID and request: an authorized
exact retry either applies an uncommitted save or recognizes the latest durable one.
The existing bounded guarantee for independent account/organization changes still
applies; SCRUM-69 assignment/archive writers must adopt the shared lock protocol.

At the 19 October Part 5c checkpoint, this coordinator had no DI registration or
production request caller. Tests supplied synthetic documents and opaque digests;
they proved transaction composition, not domain validation or a hosted save API.
Part 5d below replaces those inputs with real validation and server-derived digests.
Protected project GET/PUT and saved-project browser/restart acceptance remain separate.

Verification from `apps/server/`, on **19 October 2026**:

```powershell
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part5c-service -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/SaveService_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part5c-retry-corrected -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/SaveService_ChangedLatestMutationIdentityConflictsWithoutAnotherWrite*'
```

Release build passed with zero warnings/errors using SDK **10.0.401**; the build
after the fixture correction took **3.53 seconds**. Both format checks passed,
including the corrected test source. The first focused run passed **17/18**, with
one failed and zero skipped, exit 2, in **17.657 seconds** (module **16.614**).
The actor-change fixture tried to change a tracked composite-key property; EF
rejected that setup before the service call. Replacing that setup with a bound SQL
membership update required no production fix. Its three retry-identity cases then
passed **3/3**, zero failed/skipped, exit 0, in **7.419 seconds** (module **6.422**).
Both TRX reports and individual outcomes were inspected. All 18 distinct cases
have passing evidence across those runs; no fresh full 18-case pass is claimed.
The original and corrected TRX/HTML reports remain in the two result directories.

Actual protected Identity cookies, CSRF and PostgreSQL were used through test-only
operation probes. Cases cover committed save/latest replay/new revision/older retry,
changed digest/actor/original revision, denied matching retries, assignment revocation
during an observed lock wait, identical/different concurrent saves, commit failure,
uncertain post-commit failure/cancellation, session expiry before/after commit,
zero-row refusal, revision exhaustion and caller-transaction ownership. Bounded
`pg_blocking_pids` checks and commit/command interceptors control race timing.

The same retained disposable PostgreSQL **18.6** container was revalidated by exact
identity, image digest, labels, sole volume and loopback binding. This run used
**127.0.0.1:65120**; future runs must inspect the port again. Credentials and refreshed
port stayed in process memory. Final catalog inspection returned
`spatia_scrum45_test|0|0`; both known artifact roots had zero generated HTTPS/restart
directories, and private configuration hashes were unchanged. The exact container
was stopped and confirmed exited with its original volume retained.

The unchanged policy, reader, writer and full suites were not repeated. Browser and
restart acceptance were not rerun because the coordinator has no product endpoint
or affected browser flow. This completes only the independent Part 5c slice.

## SCRUM-66 Part 6a: endpoint-specific request limits

The host keeps its 16 KiB Kestrel default and rejects insecure transport before
routing. Its declared Content-Length guard now runs immediately after routing and
reads the active `IHttpMaxRequestBodySizeFeature` limit, before authentication,
rate limiting, authorization and CSRF. This allows a specifically marked endpoint
to use the larger save budget while existing account routes, wrong methods and
unmatched routes retain 16 KiB.

ASP.NET Core's [10.0.12 routing implementation](https://github.com/dotnet/aspnetcore/blob/v10.0.12/src/Http/Routing/src/EndpointRoutingMiddleware.cs)
already applies standard `RequestSizeLimitAttribute` metadata to Kestrel before body
reads. No custom limit middleware, marker type or path-matching exception is needed.
The existing `SaveEnvelopeReader.MaxRequestBytes` constant is now public so the
reader and eventual PUT metadata share the 6 MiB value. The separate document limit
remains 5 MiB and compressed request bodies remain unsupported.

Only `ProjectRequestBoundaryTests` maps a PUT probe with
`RequestSizeLimitAttribute(SaveEnvelopeReader.MaxRequestBytes)` and calls the real
bounded reader. It neither validates authored content nor saves it. Production
still exposes only the eight account routes. The host TODO requires actual
SCRUM-50 integration before project GET/PUT registration; reader and save-service
validation/digest TODOs remain. Part 6b below adds safe response mapping; validated
reads/writes and saved-project browser/restart acceptance remain Parts 5–7 work.

The focused HTTPS checks cover exact/overflow declared lengths and single-chunk
transport, the independent document budget, compressed oversized content,
session/forced-change/CSRF rejection and default limits on account/unmatched/
wrong-method requests. They verify safe no-store problem responses without leaking
the submitted marker to responses or logs. For the six-hex-digit test chunk,
15 framing bytes count toward Kestrel's 6 MiB cap. Framing overhead varies with
chunk layout; the reader counts decoded body bytes separately.

The declared-length boundary check uses `Expect: 100-continue` so the client can
receive the early 413 before uploading. Its first attempt without the handshake
hit an `HttpRequestException` while uploading after the server closed the rejected
connection. An already-uploading client can therefore observe a transport failure;
the correction changes test transport only and does not relax or drain past the
server's body limit. The chunked cases continue to stream their bodies.

Verification from `apps/server/`, on **19 October 2026**:

```powershell
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part6a-limits -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/RequestLimits_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part6a-limits-corrected -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/RequestLimits_EndpointMetadataAndReaderShareTheSixMiBBoundary*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part6a-full -- --report-trx --minimum-expected-tests 1
```

Release build passed with zero warnings/errors using SDK **10.0.401**; the final
build after the test-only handshake correction took **2.71 seconds**. Both formats
passed, including the corrected test file. The initial focused run passed **12/13**,
one failed/zero skipped, exit 2, in **11.358 seconds** (module **10.329**), with the
upload error described above. The affected four cases then passed **4/4**, zero
failed/skipped, exit 0, in **6.601 seconds** (module **5.750**).

One full backend run passed **454/454**, zero failed/skipped, exit 0, in
**149.978 seconds** (module **149.496**). This was warranted by the shared host
ordering change; it includes all 13 new boundary cases and the existing real-browser
account flow. All three TRX reports were inspected, including those 13 results and
the browser result in the final report. The fresh browser artifact records
**Node 24.19.0 / Chromium 153.0.8010.12** and passing administration, CSRF and session
markers; installed **Playwright 1.63.0** was also checked. TRX/HTML files remain in
the three result directories above; browser evidence is in
`.artifacts/scrum45-browser-version.txt`.

The first runtime preflight found Docker Desktop stopped and did not touch the
database. Its installed CLI started the local engine, then the retained disposable
PostgreSQL **18.6** container was revalidated by exact identity, image digest, labels,
sole volume and loopback binding before use. The run port was **127.0.0.1:63553**;
future starts require a fresh port check. Credentials and the updated port remained
only in process memory. Final guarded inspection returned `spatia_scrum45_test|0|0`,
with zero matching temporary directories in both artifact roots and unchanged
private configuration hashes. The exact container was stopped and confirmed exited
with its volume retained. With no containers running, Docker Desktop was returned
to its initial stopped state.

No dependency, schema, shared fixture or production route changed. Unchanged
restore/model/migration checks and separate restart acceptance were not repeated.
Part 6a is complete; full Part 6 and SCRUM-50 integration remain open.

### Remaining Part 6 work (19 October audit)

At this audit, project-specific HTTP result mapping was the next independent slice:
map existing access/save outcomes to safe problems, disclose current revisions only
on authorized conflicts, and return only committed save acknowledgements. The audit
and TODOs were committed as `8ef276d`; Part 6b below completes that mapping.

Production GET/PUT still require SCRUM-50's actual C# validator, shared fixtures,
supported-version handling and agreed request-digest representation. The host has
separate TODOs for validator/save-service registration, validated GET, validated PUT
with the shared 6 MiB metadata, and safe 422 validation errors. The internal read
snapshot also marks its public-envelope boundary: actor/organization/retry metadata
must not be serialized into the document/revision/time/permissions response.

This audit changes comments and documentation only. Source comparison verifies
unchanged executable lines; no application, PostgreSQL or browser suite was rerun.
The prior 454/454 result remains evidence for Part 6a, not completed project APIs.

## SCRUM-66 Part 6b: independent HTTP response mapping

`ProjectHttpResults` maps existing access failures and completed `ProjectSaveResult`
outcomes without exposing the internal result wrapper or read snapshot. It consumes
trusted service outcomes; it does not authenticate callers or establish commit proof.

| Outcome | HTTP status / problem code | Public data beyond the standard problem fields |
| --- | --- | --- |
| Missing or expired session | 401 / `authentication_required` | None |
| Password change required | 403 / `password_change_required` | None |
| Inaccessible project | 404 / `project_not_found` | None |
| Known forbidden operation | 403 / `access_denied` | None |
| Read-only project | 403 / `project_read_only` | None |
| Authorized revision conflict | 409 / `revision_conflict` | `currentRevision` only |
| Authorized revision exhaustion | 409 / `revision_exhausted` | `currentRevision` only |
| Committed save or committed retry acknowledgement | 200 / JSON | Exactly `projectId`, `revision`, `clientMutationId`, `savedAt` |

Denials are handled before response data. Unknown/uncommitted outcomes and conflict
revisions outside the supported range throw before writing a response. Every mapped
outcome sets `Cache-Control: no-store`; messages are fixed and no document, actor,
organization or retry digest is serialized. `ApiProblems` now returns the concrete
standard `ProblemHttpResult` through `TypedResults.Problem`, allowing the one conflict
extension while preserving its existing response contract. Existing callers compile
unchanged. Test-assembly visibility keeps the save-result factories internal while
allowing tests to supply outcomes without fake authentication or a database.

The tests execute actual ASP.NET result/problem serialization into an in-memory HTTP
response. They check status/content type, exact public fields, no-store, trace
correlation, acknowledgement values/UTC time, the fixed inaccessible-project message,
and absence of private request markers/route IDs in responses and captured logs.
They also reject incomplete/unknown outcomes and verify the shared problem factory
still emits its ordinary response without a revision.

Verification from `apps/server/`, on **19 October 2026**:

```powershell
dotnet build tests/Spatia.Server.Tests.csproj -c Release --no-restore
dotnet format Spatia.Server/Spatia.Server.csproj --verify-no-changes --no-restore
dotnet format tests/Spatia.Server.Tests.csproj --verify-no-changes --no-restore
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part6b-http -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/ProjectHttp_*'
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum66-part6b-http-corrected -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/ProjectHttp_*'
```

Final Release build passed with zero warnings/errors in **4.04 seconds**; both formats
passed, including the corrected test file. Restricted-sandbox format/test attempts
failed on local named-pipe access (zero tests); scoped approved execution succeeded.
The first executed run passed **7/16**, with nine failures caused by the test expecting
a fixed trace ID. ASP.NET Core's [10.0.12 problem writer](https://github.com/dotnet/aspnetcore/blob/v10.0.12/src/Http/Http.Extensions/src/DefaultProblemDetailsWriter.cs)
uses the current activity ID when present. Correcting that test assertion, with no
production change, produced **16/16 passed**, zero failed/skipped, in **2.916 seconds**
(module **1.901**). Both TRX/HTML reports remain in the directories above; their
counters and the 16 named passing results were inspected.

Part 6b is complete as an independent response-mapping slice. No project endpoint or
save-service registration was added. SCRUM-50 TODOs remain for original-input/domain
validation, supported versions/references, server-derived digests, the public GET
envelope, safe 422 errors and actual GET/PUT wiring. PostgreSQL, browser, restart and
the full suite were not repeated for this mapping; the prior 454/454 result belongs
to Part 6a. Full Parts 5–7 and parent acceptance remain incomplete.

## Account and project test-quality follow-up — 19 October 2026

The 16 existing credential-rejection cases now verify absence of side effects:
ten login/password JSON cases and six administrator-reset JSON cases. Before/after
database reads are untracked and compare password hashes, security/concurrency
stamps, forced-password state and lockout fields. Nonzero failure counts and expired
lockout timestamps make accidental resets detectable. Rejected login remains
anonymous; rejected password changes retain the same cookie and forced session;
rejected resets leave the target's existing session usable. No cases were added.

Two duplicate project cases were removed with their coverage retained:

| Removed test | Surviving coverage |
| --- | --- |
| `SavePolicy_MetadataRevisionWithClearedMutationSlotInvalidatesOldRetry` | `SavePolicy_NewMutationRequiresCurrentRevisionBelowLimit(12, 11, Conflict)` covers the same empty-slot stale revision. Populated-slot older retries and exact retries at the revision ceiling remain separate tests. |
| `ProjectHttp_InaccessibleIdsShareTheSamePublicNotFoundResponse` | The `NotFound` row of `ProjectHttp_DeniedSaveExposesOnlySafeProblemFields` retains the response/privacy checks and now asserts the fixed public title. `ProjectAccess_IdsImportedHintsAndInsufficientFlags_DoNotGrantAccess` retains missing/unauthorized-record coverage. The unused optional route-ID fixture argument was removed. |

The suite now defines **17 classes, 189 methods and 468 parameter-expanded cases**,
down from 191 methods/470 cases. The count follows identified overlap; it is not a
target. Production behavior, migrations, dependencies and shared fixtures are unchanged.

Locked package/tool restores, Release build (zero warnings/errors), both format checks,
no-connect migration listing, the pending-model check and idempotent SQL generation
passed. The focused runs passed with zero failures or skips:

| Focus | Passed | Report directory under `test-results/` |
| --- | ---: | --- |
| Authentication JSON matrix | 10/10 | `quality-improvements-auth-json` |
| Administration JSON matrix, including all six reset rows | 18/18 | `quality-improvements-admin-json` |
| Save policy | 27/27 | `quality-improvements-policy` |
| HTTP result mapping | 15/15 | `quality-improvements-http` |

One full Release run then passed **468/468**, zero failed/skipped, in **2m 35s**,
including the actual Chromium account flow (Node 24.19.0, Chromium 153.0.8010.12).
Both removed cases were absent from discovery; all seven missing/unauthorized
project-access rows and the named policy/mapper survivors passed. Each focused
directory retains its TRX and HTML report; the full report is under
`test-results/quality-improvements-full/`.

```powershell
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/quality-improvements-full -- --report-trx --minimum-expected-tests 1
```

Cleanup confirmed zero `spatia_scrum45_*` schemas, zero public tables and no temporary
HTTPS key directories. Only the exact retained disposable test container was stopped;
its volume and previous evidence remain. Docker Desktop was left in its existing state.
GitHub-hosted CI and a new cold restart were not run at that checkpoint. Project-route,
shared-format integration and saved-project restart/browser acceptance were still open.

## SCRUM-66 Part 5d: validated document and storage boundary

This section records the Part 5d checkpoint. Its validation-before-retry ordering is
superseded by the [current contract](#draft-save-retry-contract); the digest framing remains in use.

`ProjectSaveService.SaveAsync(context, projectId, envelope, cancellationToken)` now
owns validation and digest creation. It accepts no caller-supplied schema version or
digest. After obtaining the existing `EditDraft` lock and current account authority,
it validates the original document with `Spatia.ProjectFormat`, checks route identity,
serializes the accepted model, and uses the existing conditional write/commit/retry
protocol. A rejected document changes neither the draft nor the latest mutation slot.
Both the service and `ProjectDocumentService` are registered in the production host;
this part adds no public project route or database migration.

The server embeds the repository's `assets/manifest.json`. Development accepts only
the same three `development-only` sample IDs and kinds as the editor catalogue.
Other environments have no approved asset entries and reject sample-backed documents.
Fixture-only image/audio/video IDs never enter this catalogue. This is an explicit
development integration, not asset rights approval or protected asset delivery.

Both browser and C# validators reject NUL in authored strings in v1 and v2 because
PostgreSQL `jsonb` cannot represent it. Literal backslash-u0000 text and other valid
escaped text remain intact; no characters are silently removed. Existing IDs, array
order, full supported content and known rules remain authored data. Missing player
capabilities do not turn valid content into invalid storage.

Retry identity is SHA-256 over this exact UTF-8 sequence, with LF separators:

```text
spatia-save-v1\n
<route project UUID in lowercase D form>\n
<currently authorized actor UUID in lowercase D form>\n
<original expected revision in invariant decimal>\n
<original document JSON, with no additional terminator>
```

The first four lines above describe their trailing LF; there are no blank lines or
extra characters between fields. UUID fields are fixed width and the original
document is the final field. The mutation ID is checked separately in the retry slot.
Whitespace, object-key order, escapes and numeric spelling in the original document
are significant. Clients must retain the exact pending JSON and mutation ID across
uncertain writes; recreating an equivalent JSON string is not an exact retry.

Storage uses the shared serializer's normalized representation and validated schema
version, separately from retry identity. `ReadStored` parses PostgreSQL output and
reconstructs it through the same structure/reference/asset checks, verifies relational
project/schema identity and enforces the 5 MiB serialized authored limit. It does not
mistake PostgreSQL's added whitespace or expanded numeric exponents for uploaded bytes.
Upload reading still enforces 5 MiB original document and 6 MiB request budgets.

`ProjectHttpResults` maps document rejection to fixed `422 invalid_document` feedback,
with no raw validator path, input excerpt, revision or retry metadata. Unknown property
names can appear in library feedback and must never be serialized directly to clients.

The existing transaction tests now use valid v1/v2 fixtures and the registered
catalogue. Added checks cover exact digest framing, changed-content/whitespace/number
retries, invalid-input preservation, environment policy, stored metadata and a near-limit
real PostgreSQL round trip whose `jsonb` text exceeds 5 MiB.

Verification on **26 October 2026**: locked restore, Release build (zero warnings/errors),
both format checks and all three EF inspections passed; no pending model change or new
migration. The focused save suite passed **31/31**, catalogue/reconstruction **2/2**, and
the full backend suite **484/484**, zero failed/skipped, in **2m 49s**, including Chromium
account acceptance. Reports are retained under `test-results/scrum66-part5d-save-corrected`,
`scrum66-part5d-documents` and `scrum66-part5d-full`.

The initial focused save run (retained in `scrum66-part5d-save`) had 30 failures because
the test host changed only its web environment, leaving the DI host environment as
Testing; its fail-closed catalogue therefore rejected every sample document. The fixture
now selects its environment at host creation, including sibling hosts. The corrected
31-case run and full suite passed without weakening the catalogue policy.

Shared checks passed **133** C# corpus cases and **44** real cross-runtime exchanges;
all **347** web tests, TypeScript, ESLint, Prettier and the editor build passed. A sandbox
Vitest attempt could not read its temporary module cache; its normal-shell rerun passed.
Asset validation reported zero errors and the three existing licence-approval warnings.
PostgreSQL checks used only the retained loopback disposable 18.6 container and owned
schemas. No public project API, saved-project cold restart, hosted CI or deployment was
claimed by this part; those acceptance gates remain separate.

## SCRUM-45 Part 7: authorized project list and open

The production host maps `GET /api/v1/projects` and `GET /api/v1/projects/{id}` under
the existing `FullAccount` policy. Both recheck current Identity, organization and
project assignment authority through `ProjectAccessService`. They use the Part 5d
document boundary, with no schema, dependency or asset-approval change.

List accepts only these query fields, each at most once:

| Field | Contract |
| --- | --- |
| `limit` | Decimal integer 1–20; default 10. |
| `cursor` | A 36-character UUID in D form; the next page starts strictly after this ID in ascending UUID order. |
| `archived` | Exact `true` or `false`; default false. |

Unknown/duplicate query fields and invalid values return fixed
`400 invalid_project_query` feedback without echoing input. The cursor is a position,
not authority or a retained snapshot across requests. Each request takes a new
repeatable-read snapshot of current account authority, filtered IDs, assignments,
permissions and stored content. It reads at most `limit + 1` IDs and at most `limit`
documents. A revoked assignment disappears from the next request; a read already
using an earlier snapshot may complete coherently. Original session expiry still
prevents success after a paused read resumes.

The response is `{items,nextCursor}`. Each item contains exactly
`{projectId,title,revision,updatedAt,archived,permissions}`; a final page has a null
cursor. Titles come from validated stored documents, since the schema has no separate
title column. Legacy titles over 256 UTF-16 units are shortened with an ellipsis
without splitting a surrogate pair. The full document title remains intact.
This bounded implementation validates up to 20 full documents per page; it does not
establish large-catalogue performance or add a denormalized title column.

Open returns exactly `{projectId,revision,updatedAt,document,permissions}`. `document`
is the complete shared serializer output, including all supported v1/v2 scene and
rule content. Its UUID casing remains authored data. Both routes expose only computed
`{canEdit,canManage,canPublish}` flags, never the internal actor, organization,
assignment or latest-mutation fields. Archived projects retain permitted read/manage
access and have edit/publish false. UI permission flags do not grant server authority.

Missing and inaccessible projects both return `404 project_not_found`. Authorized
corrupt or unavailable stored content returns fixed `503 project_unavailable`; list
returns no partial page. Authorization/filtering happens before content validation.
Every success/problem is `no-store`, and no private body or malformed query value is
logged. The existing FullAccount policy returns `403 access_denied` for a forced-password
session; an authority change detected inside the access transaction uses the existing
`password_change_required` mapping. Development sample assets remain restricted to
Development; Production has no approved catalogue entries for those samples.

The new HTTPS/PostgreSQL tests exercise the production routes with two students in
one organization, foreign assignments, forged role claims, management/archive policy,
strict bounded pagination, complete v1/v2 responses, corrupt/unavailable content,
safe denials and controlled revocation/expiry races. The existing v1/v2 fixture helper
is shared with save tests without changing their scenario coverage. A separate
Chromium check performs real login, list/open, account switching, logout and a fresh
authenticated browser-context reopen. It uses a test page to call the production API;
it is not project-home UI or server-restart acceptance.

Verification on **26 October 2026**: Release build passed with zero warnings/errors;
both formatting checks passed. Focused checks passed **16/16** read-route cases,
**1/1** Chromium project flow, **50/50** existing access/locking cases and **1/1**
production route/policy inventory. One full backend run passed **501/501**, zero
failed/skipped, in **2m 53s**, including all 31 save-service regressions and both
Chromium flows. Browser output records **Node 24.19.0 / Chromium 153.0.8010.12**.

```powershell
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum45-part7-full -- --report-trx --minimum-expected-tests 1
```

TRX/HTML reports are retained in `test-results/scrum45-part7-full`, with copied
`project-browser-version.txt` and `account-browser-version.txt`. Focused reports are
in `scrum45-part7-reads-corrected`, `scrum45-part7-browser-corrected`,
`scrum45-part7-access` and `scrum45-part7-routes-corrected` under `test-results/`.
Initial failures remain in the corresponding directories without `-corrected`:
two malformed test rows were rejected by PostgreSQL before reaching the endpoint;
one forced-session expectation used the wrong existing policy code; the browser
expected normalized UUID casing; and the route inventory omitted the framework's
stored trailing slash. Corrected fixtures/assertions passed without weakening policy.
The sandbox formatter could not connect to MSBuild's named pipe; scoped normal-shell
formatting succeeded. Restore/EF checks and web/shared-format checks already passed
for Part 5d in this session and were not repeated for unchanged dependencies/models/web code.

Final cleanup found zero owned test schemas, zero public tables and no temporary
HTTPS key directories. The exact disposable test container was restored to its
original stopped state with its volume retained; Docker Desktop remained running
as found. Earlier account/restart evidence is preserved. Hosted CI and a new cold
restart were not run for this slice.

At the Part 7 checkpoint, PUT, lifecycle writers and saved-project restart evidence
were still outstanding; the following section records their backend implementation.
Protected asset delivery and the SCRUM-126/SCRUM-67 frontend work remain separate.

## SCRUM-69: current project grants

`GET /api/v1/projects/{id}/assignments` returns a current grant snapshot to a global
Administrator or an assigned same-organization Educator manager, including on an
archived project. For a class draft the manager also needs active class membership.
The response contains all stored rows and flags in user-ID order, including disabled
accounts and combinations the replacement API cannot represent. It contains no
names, roles or project document. For example:

```json
{"projectId":"11111111-1111-1111-1111-111111111111","organizationId":"22222222-2222-2222-2222-222222222222","revision":4,"archived":false,"assignments":[{"userId":"33333333-3333-3333-3333-333333333333","canEdit":true,"canManage":true,"canPublish":true}]}
```

There are no query parameters: any returns `400 invalid_project_query`. A visible
Creator gets `403 access_denied`; a missing or inaccessible project gets generic
`404 project_not_found`. Invalid or expired authentication gets 401. Results and
errors are `no-store`. Account, authority, metadata and grants come from one
repeatable-read snapshot; it can become stale immediately.

For a deliberate PATCH replacement, use the GET `revision` as `expectedRevision`.
Only canonical rows map to its three arrays: `canEdit`, `canManage`, `canPublish`
all true maps the ID to `managedByUserIds`; `canEdit` true and `canManage` false
maps it to `assignedCreatorIds`, also adding it to `canPublishUserIds` when publish
is true. Do not echo GET metadata or raw rows as PATCH fields. The caller must
surface unsupported flags, unresolved IDs and disabled or otherwise ineligible
grants and block replacement or handle them deliberately; never silently drop or
normalize them. PATCH reauthorizes and validates every account and the revision, so
GET does not guarantee a replacement will succeed. Directory reads are admin-only;
Educator selection and display need a separately authorized solution.

## SCRUM-66/45: protected save and project lifecycle

The current SCRUM-69/SCRUM-71
[lifecycle and publication-access handoff](../../docs/project-lifecycle-publication-access.md)
consolidates the implemented API/error contract, the publication-effects matrix,
open policy decisions and acceptance evidence. It records SCRUM-71's archive/reopen
confirmation and the discussion agreement on authenticated audiences and publication
management, separately from remaining proposals. The historical checks below establish
the direct-project backend, not completion of class, publication-access or
unsaved-editor recovery integration.

The production PUT now connects `SaveEnvelopeReader`, `ProjectSaveService` and
`ProjectHttpResults` under FullAccount, CSRF and the 6 MiB request limit. It returns
only committed save acknowledgements. Existing transport/security tests now exercise
that actual route and inspect persisted revisions, replacing the parsing-only probe.
The global concurrency limit applies; the 20/minute account-write limit is reserved
for account and lifecycle operations so it does not throttle one-second autosave.

Four lifecycle routes share FullAccount, CSRF and AccountWrite protection:

| Route | Request and result |
| --- | --- |
| `POST /api/v1/projects` | Required bounded `title`, optional `environmentAssetId` or complete `document` (mutually exclusive), and optional `orgId`. A keyed creation returns 201 metadata or 200 on exact replay. An unresolved unkeyed request requires explicit resolution. |
| `POST /api/v1/projects/{id}/duplicate` | Required integer `expectedRevision` and bounded `title`. A keyed creation returns 201 independent-copy metadata or 200 on exact replay. An unresolved unkeyed request requires explicit resolution. |
| `PATCH /api/v1/projects/{id}/assignments` | Required integer `expectedRevision`, `managedByUserIds`, `assignedCreatorIds`, `canPublishUserIds`; replaces the complete assignment set and returns 200 metadata. |
| `PATCH /api/v1/projects/{id}/archive` | Required integer `expectedRevision` and boolean `archived`; true archives, false reopens; returns 200 metadata. |

Metadata is exactly `{projectId,revision,updatedAt,archived}`. Titles are raw,
non-whitespace, 1–256 UTF-16 units without NUL. Native required JSON binding rejects
missing, duplicate, unknown and wrongly typed fields; integer revisions are strict
JSON numbers in the existing safe range. All responses are no-store. Creation shares
the 6 MiB transport cap and validates original/normalized imported documents against
the 5 MiB budget; the other lifecycle routes retain 16 KiB. Validation errors expose
fixed messages, never authored text or account details. Wrapped PostgreSQL insert
failures now use the existing safe `503 storage_unavailable` mapping.

For keyed creation, supply JSON `operationId` or a single raw 36-character hyphenated UUID
in `Idempotency-Key`. Both must agree if supplied. An unresolved unkeyed request is rejected
before any write and supplies a resolution URL. See [API write recovery](../../docs/api-recovery.md#resolving-an-unkeyed-integration).

Create derives organization from current membership; a supplied different organization
is forbidden. Administrator project creation is forbidden. With neither
`environmentAssetId` nor `document`, creation produces an empty schema-v2 scene with
`environmentAssetId: null`. An explicitly selected approved environment produces the
legacy v1 room/camera structure; imports preserve supported v1/v2 content. The two
inputs are mutually exclusive. Imported authority is rejected. Server-owned
project IDs, revision 0 and initial assignments commit together. A Creator gets edit
only; an Educator gets edit/manage/publish; a global Administrator needs no assignment.

Duplicate locks and reauthorizes an editable, nonarchived source at the requested
revision. It validates stored content, replaces only the top-level project ID/title,
preserves internal IDs/references and independently serializes the new draft in the
source organization. Initial authority is derived anew; source assignments, publishing
grants and retry history are not copied. The source is unchanged, including its revision.

Assignment/archive writers use the same row lock as PUT and duplication. Assignment
arrays contain at most 100 distinct nonempty UUIDs each: active same-org Educators are
managers, active same-org Creators are editors, and publishers are a subset of those
Creators. A newly provisioned user may be assigned before changing the temporary
password. Full replacement may remove the caller's management assignment. Invalid
accounts produce fixed `422 invalid_project_assignments`; foreign/inaccessible project
IDs remain indistinguishable from missing ones.

Each successful metadata request advances the common revision/time and clears all
three legacy remembered-save fields, even when the requested archive state is unchanged;
durable save receipts remain.
Stale requests return an authorized 409, and maximum revisions reject metadata changes.
The source at maximum revision can still be duplicated into a new revision-0 project.
Archived projects retain permitted reads/management, but saves, duplication, assignment
changes and publishing permission are blocked. Reopen derives permissions from current
assignments. Metadata operations never replace or erase the document.

Current creation clients consult actor-scoped server generations and retry an identified
request with its original payload. Existing keyed clients can continue without a guard.
An unresolved unkeyed request writes nothing and returns a resolution URL. The actor can
explicitly adopt an authorized existing resource or create a separate one. A historical
unkeyed request cannot be attributed from its name. See [API write recovery](../../docs/api-recovery.md#resolving-an-unkeyed-integration).
Metadata uncertainty requires reopening before selecting a new revision. PUT uses the
[durable retry contract](#draft-save-retry-contract). A protected write may commit before
the session expires, in which case the response can confirm the commit without returning
its representation.

The SCRUM-66/69 slice did not implement publication storage or delivery. SCRUM-85's
storage foundation is documented below; publish and visitor routes remain pending.
The existing backend handoff is to deny archived-project publication/asset retrieval
without erasing snapshots; reopening removes only that restriction and does not undo
independent revocation/audience policy. The [shared effects matrix](../../docs/project-lifecycle-publication-access.md#shared-publication-access-effects-matrix)
records SCRUM-71's confirmation of that rule and the agreed authenticated audience
and project-scoped management rules. Public/unlisted link continuity, request cutoff,
class provenance and retention still require owner decisions. The agreements are not
evidence of publication integration.

Focused verification on **26 October 2026** passed **8/8** PUT route cases, **13/13**
production transport/security cases, **21/21** lifecycle cases and the **15-route**
policy inventory. Lifecycle coverage includes v1/v2 import/copy integrity, real admin
provisioning/reassignment and student isolation, malformed/oversized inputs, archive
and exhausted revisions, rollback and expiry, and four controlled PostgreSQL lock
races between saves and assignment/archive operations in both commit orders.

The extended standalone restart acceptance passed in **19.727s**. The real Release
API changed PID **56716 → 49540** across the exact disposable PostgreSQL 18.6 restart,
preserving the schema, volume and key ring. All five browser markers passed: retained
session, committed-save retry, fresh-browser project reopen, account lifecycle and
replacement-password durability. It used Development catalogue policy, Node 24.19.0,
Playwright 1.63.0 and Chromium 153.0.8010.12. The fresh authorized context had no local
or session data, IndexedDB databases or Cache Storage entries. Its complete document,
revision, saved timestamp and computed permissions matched the committed API result.

Nonsecret restart evidence is `.artifacts/restart-acceptance-71093b57911948098622939d915d08b3.json`.
It records removed temporary keys/schema, no retained child processes and no cleanup
failures. Focused TRX/HTML directories under `test-results/` are `scrum66-put-corrected`,
`scrum66-put-limits`, `scrum45-lifecycle-corrected` and `scrum45-lifecycle-routes`.
Initial lifecycle reports preserve the oversized-upload client-reset fixture failure
and a CSRF error-code expectation mismatch; corrected runs passed without relaxing
server limits or authorization.

The final full backend regression passed **530/530**, zero failed/skipped, in
**3m 16.617s**. Independent TRX inspection confirmed all new route/lifecycle cases,
31 save-service cases, 50 access/locking cases and both existing Chromium flows.
Final Release build had zero warnings/errors; both formatting verifications and
`git diff --check` passed. Full TRX/HTML and the two browser-version outputs are in
`test-results/scrum66-45-backend-full/`. Unchanged dependencies, model and web/shared
code retain the earlier same-session checks; those passing checks were not repeated.

Final independent cleanup found `spatia_scrum45_test|0|0` (zero owned fixture schemas
and zero public tables), with no HTTPS/restart temporary directories. The exact owned
container was returned to its original stopped state, retaining its original volume;
Docker Desktop stayed as found. The earlier 439-file evidence archive remained intact.

## SCRUM-161 part 1: classes and rosters

The class foundation stores classes and retained educator/student memberships in
PostgreSQL, separate from authored project JSON. A classroom belongs to one active
organization when created. Database foreign keys bind each member to that same
organization and the member's existing Identity role. Removal marks a membership
inactive rather than deleting its history.

`POST /api/v1/classes` creates a class with a bounded `name`, optional `orgId` and
optional `managedByUserIds`. For keyed creation, supply JSON `operationId` or one raw hyphenated UUID in
`Idempotency-Key`. An educator's organization is derived from the current
account and that educator becomes a manager. An administrator supplies an active
organization and may select active educators in it. The response contains the new
class ID, organization ID and name. Exact authorized retries with the same ID return the
original receipt. An unresolved unkeyed request is rejected before creation and offers a resolution URL.

`GET /api/v1/classes` and `GET /api/v1/classes/{id}` expose classes only to current
managers, active enrolled students or an administrator. Only managers and
administrators can read `/roster` and `/eligible-students`. The latter returns
active creators in the class organization and whether each is enrolled. List routes
use an exclusive UUID `cursor`, default `limit=10` and maximum `limit=20`.

`PUT /api/v1/classes/{id}/members/{userId}` adds or reactivates an active educator or
creator from the class organization. `DELETE` on the same route deactivates the
membership; both operations are idempotent. Writes lock the class row and recheck
the caller's current authority after waiting. Unknown or unauthorized class IDs
return `class_not_found`; invalid member choices return `invalid_class_members`.
These routes require a full account, CSRF protection for writes and the existing
account-write rate limit.

This part does not create assignments or student drafts. Later SCRUM-161 work must
keep roster changes and affected drafts consistent under the shared project lock.
The selected deadline policy is an absolute Unix timestamp entered and displayed in
each user's device time. Copy/import provenance and how an unknown origin affects
publication are deferred until a dedicated project file format is defined. Those
assignment, provenance, review and publication integrations are not provided by
these roster routes.

On 29 October 2026 the focused class suite passed 8/8 cases, the route inventory,
migration-schema comparison and Identity-to-current upgrade checks each passed,
and the Release build, EF model check and both project formatting checks passed.
The complete server suite and restart acceptance remain for the final integration.

## SCRUM-161 part 2: shared draft creation

The existing project lifecycle now stages validated drafts and their initial
assignments inside a caller-owned read-committed transaction. The caller retains
commit and rollback control, so a later class batch can reuse the same document
validation and insertion path. The ordinary create and duplicate routes retain
their current authority and response behavior.

On 29 October 2026 both staging cases passed for the two supported project
formats, all 21 existing lifecycle cases passed, and the Release build and both
formatting checks passed. Assignment batch integration remains to be implemented.

## SCRUM-161 part 3: assignment and provenance storage

Assignment metadata stores the title, description, instructions and an absolute
deadline as integer Unix seconds. Clients enter and display that instant in their
own device's local time; the server does not store a class time zone. The supported
range matches `DateTimeOffset.FromUnixTimeSeconds`. The selected deadline is the
chosen instant, rather than the end of a calendar day; SCRUM-164 owns submission
behavior at or after that cutoff. Assignment and student-project mappings are
server-owned and kept outside the authored project document.

The database ties each mapping to the assignment's class and organization, an
enrolled Creator-role account and a project in the same organization. A project
origin can be recorded as ordinary or as class work tied to a retained student
mapping. A missing origin record means unverified, including existing projects
whose creation history cannot be established. The policy for copies, imports and
other unverified content is deferred until a dedicated project file format is
defined. The storage alone does not create assignments, classify existing projects
or enforce the review/publication policy; SCRUM-164 and SCRUM-85 own those consumers.
The project/organization composite foreign keys are declared in the migration
alongside EF's single-project relationships, so tracked ordinary projects retain
their existing update behavior. Future migrations must preserve those constraints.

On 29 October 2026 seven focused PostgreSQL cases passed, including timestamp
bounds and invalid mappings. The migration-schema comparison, Identity-to-current
upgrade, Release build, EF model check and both formatting checks also passed.

## SCRUM-161 part 4: assignment request validation

An assignment creation request has a stable request UUID, source project and
revision, Unix-second deadline, required title/description/instructions and one
to twenty distinct student IDs. Text must be nonblank, contain no NUL or unpaired
UTF-16 surrogate, and the title is limited to 256 characters. The host's request
limit bounds the complete body.

The server-derived SHA-256 retry digest binds the class, actor, request ID,
source, metadata and student set. Reordering the same students does not change
the digest; changing the actor or content does. This validation does not grant
authority or create an assignment.
The two focused request-validation and retry-digest cases passed on 29 October 2026.

## SCRUM-161 part 5: assignment transaction

An internal coordinator locks and reauthorizes the class and source project,
checks the current roster and source revision, then creates at most twenty
independent student drafts, their assignment mappings and server-known class
origins in one transaction. A failure before commit rolls the entire batch back.
If the commit succeeds but its response is lost, retrying the identical request ID
returns the original draft IDs; reusing it with changed details returns a conflict.
Assignment metadata remains outside project JSON.

`POST /api/v1/classes/{id}/assignments` exposes this coordinator to an authorized
class manager or administrator. It accepts `requestId`, `sourceProjectId`,
`sourceRevision`, `dueAtUnixSeconds`, `title`, `description`, `instructions` and
`studentIds`. A source project in the same organization must be manageable by the
caller. The request uses the host's 16 KiB limit and the normal full-account,
CSRF and write-rate boundaries. A new batch returns 201; an identical committed
retry returns 200 with the original mapping. Changed intent for a request ID
returns 409. Invalid or ineligible input creates no partial assignment.
For a new template, create a source with the existing project lifecycle first;
an assignment failure never removes that source project.

Copy/import origin policy remains deferred to M3's SCRUM-173. SCRUM-164 and
SCRUM-85 own the review and publication integrations; this route does not claim
to enforce either. The independent draft, retry and roster checks run against
this production route. Fourteen focused assignment cases, the production-route
inventory, the Release build and both formatting checks passed on 30 October 2026.

`GET /api/v1/classes/{id}/assignments` lists visible assignments using an exclusive
UUID `cursor`, default `limit=10` and maximum `limit=20`. `GET` on
`/api/v1/classes/{id}/assignments/{assignmentId}` returns one visible assignment.
Each result includes its title, description, instructions, Unix-second deadline
and visible student/project mappings; source projects and request digests are not
returned. Students see only their own mapped project when their edit grant and
class membership are current. Educators see only projects for which they retain a
manage grant and active class membership; administrators retain existing access.
An inaccessible assignment returns `class_assignment_not_found`. Reads use one
consistent database snapshot, the shared project-visibility query and
`Cache-Control: no-store`.
Three focused read cases covered grant and roster filtering, pagination and
preservation of the same Unix instant across device offsets and adjacent seconds.
The server-restart, eight roster, route-inventory, Release-build and formatting
checks also passed on 30 October 2026. These checks do not implement or validate
the editor's actual local-time conversion or the submission cutoff.

## SCRUM-161 part 6: class membership and draft access

For a server-created student draft with a retained assignment mapping, project
reads and writes require both the existing project grant and current class
membership. A student can access only their own mapped draft; an educator must
still be a manager of its class. Administrators retain their existing access.
Ordinary projects use their existing permission rules. Removing a member preserves
the drafts and project grants; re-adding that member restores only grants that
still exist. Adding a new class manager does not create project grants.
The project assignment endpoint rejects attempts to give a class draft to a
different student. Its original student's grant may be removed and restored
without moving the draft or changing its class-origin mapping.

Removal locks the class first, then the affected original student projects in
project-ID order, and rechecks the caller after waiting. A project write already
holding its lock finishes before removal; a write that waits behind removal
rechecks membership and is denied. Removing an educator waits for every mapped
project in that class, so the transaction grows with the number of drafts.
This protects known original drafts only; copy/import policy remains deferred.
Three focused access and concurrency cases passed on 29 October 2026, along with
the Release build and both formatting checks. The original-student assignment
rule and the 21 project-lifecycle regression cases passed on 30 October 2026.

## Assignment editing (local implementation)

`PATCH /api/v1/classes/{classId}/assignments/{assignmentId}` accepts a mutation ID,
expected assignment revision, title, description, instructions, Unix-second deadline,
and the complete selected student ID list. The server checks current class and project
authority and active roster eligibility. Assignment edits and affected student drafts
commit together under the existing locks; a stale revision conflicts, and an identical
retry of the most recent edit returns its recorded revision. Reusing that mutation ID
with different content or actor conflicts. This receipt is for the latest edit, not an
unbounded history of retries.

Removing a student deactivates the mapping without deleting their draft; selecting them
again restores the existing mapping. Newly selected students receive independent drafts
from the original source revision; if that source has changed, adding students conflicts.
Metadata or membership changes advance affected draft revisions, so existing revision
review rules continue to apply. Previously captured submission deadlines and immutable
published snapshots are preserved. Assignment metadata remains server-owned.

The educator date-only UI currently converts a selected date to local 23:59:59 before
sending Unix seconds, per the user's 8 November request. The API continues to store an
instant. This differs from the current SCRUM-161/162 Jira criteria for explicitly chosen
date and time without end-of-day rounding; reconcile the product contract in Jira before
claiming those criteria are satisfied.

## SCRUM-161 part 7: restart and reassignment evidence

The assignment storage and independent drafts were checked after stopping the
server and starting a fresh instance against the same database. Two additional
cases exercised project-assignment replacement racing with class removal in both
orders. The original draft, revision and class mapping survived; re-adding a
student did not restore a project grant that had separately been removed. All
three cases passed on 29 October 2026. Client-side local-time conversion and
copy/import policy remain pending.

Before exposing the assignment creation route, the complete server run passed
563 of 565 cases; the two browser cases could not find Playwright in this worktree.
Both passed on a separate rerun using the local Playwright/Chromium cache and an
existing browser-output directory. The rerun used Node 24.19.0 and Chromium
153.0.8010.12. No application code changed between those two runs.

## SCRUM-161 M2 acceptance check

* Class and roster APIs authorize current accounts, limit results and student
  selection to the class organization, and retain removed memberships.
* Assignment creation validates required metadata, stores integer Unix seconds
  and atomically creates independent drafts from a manageable source project.
  Identical retries return the committed mappings; failures leave no partial batch.
* Student and educator reads use current class membership and the shared project
  grants. Tests cover cross-organization input, direct-ID denial, roster and
  reassignment races, distinct drafts and a server restart.
* Metadata and class mapping stay outside authored project JSON. Ordinary project
  creation uses the existing lifecycle path and has not gained new requirements.
* The backend preserves the selected instant without an end-of-day conversion.
  SCRUM-162 owns device-local entry and display; SCRUM-164 owns submission cutoff
  and review behavior. SCRUM-173 owns the deferred file-origin policy.

On 30 October 2026 the complete server suite passed 570 tests with no failures or
skips, including both browser checks. The Release build and server/test formatting
checks passed.

On 30 October 2026 the backend was also tested together with the exact draft
publication PR #27 head `5acec3242446f35e57a8169c1b5a01c5eeca1b8b`. The two
branches conflict in the EF model snapshot; the disposable combined workspace
used a regenerated snapshot and had no pending model changes. A fresh database,
an upgrade from publication-first with an existing edition, and an upgrade from
class-first with existing mappings all passed. The combined class and publication
regressions passed 171 cases. The unavailable publication integration rejected a
known class draft and created no edition. At that point SCRUM-164 review and the production
publication adapter were not implemented, so that run did not verify approval or
publication of a reviewed assignment.

A separate SCRUM-162 local integration connected the creation, assignment-list
and detail screens to this backend in a disposable browser/server test. It
verified two student drafts, direct access denial between students, a lost
response retried across tabs with one committed assignment, and local deadline
display in Singapore and New York. The screens still need the SCRUM-126 host and
SCRUM-67 navigation coordination before they are reachable in production.

SCRUM-126 project-home UI, SCRUM-67 autosave/recovery integration, publication/asset
delivery, hosted CI and deployment remain separate. Production still has no approved
asset catalogue. These backend checks do not complete parent Story/Epic acceptance.

## Saved project asset delivery

`GET /api/v1/projects/{projectId}/assets` checks current project read authority and
returns catalogue metadata for approved assets referenced by the saved server
document, including hidden or deleted entries unless removed from projects. It
does not depend on the active catalogue's 1,000-entry limit. Entries use
project-scoped bytes URLs; those requests recheck project access and the saved
reference. The list is `private, no-store`, and asset bytes are `no-store`.
`GET /api/v1/assets` remains the active catalogue for new selections.

## Immutable publication snapshots (SCRUM-85)

`AddPublicationSnapshots` adds a durable `publications` ledger. Each row holds its
stable publication ID, source project and exact source revision, publishing actor,
schema version, complete jsonb document, jsonb asset-reference manifest, 32-byte
server-derived request digest and database-generated timestamp. The document and
manifest share one row and one transaction: the asset list cannot become visible
partly populated or be extended after the edition commits.

`PublicationAssetManifest` serializes exact, case-sensitive asset IDs with lowercase
SHA-256 byte identities in deterministic ordinal order. Each ID appears once. This
is a storage representation, not an asset catalogue or a grant of access. The
coordinator must obtain approved immutable references from SCRUM-73 and verify
complete document coverage; structural validity alone proves neither approval nor
availability/retention of the bytes. No mutable file path or delivery URL is stored
as an immutable identity.

PostgreSQL checks document/project/schema agreement, bounded source revisions,
complete manifest entries, distinct asset IDs, finite timestamps, required fields
and digest length. The additive `ProtectPublicationHistory` migration extends
`TR_publications_immutable` to reject **every UPDATE and DELETE**, including direct
SQL, manifest replacement and request-identity changes. This prevents a runtime
role from deleting an edition and replacing it under the same ID. Foreign keys
restrict deletion of referenced projects/accounts instead of cascading into
publication history. There is no runtime purge or bypass, expiry rule or approved
retention policy in this change.
Audience and revocation state belong to SCRUM-71 and must remain separate from the
immutable snapshot.

`PublicationRetryPolicy` compares an ID's persisted project, actor, source revision
and request digest. The exact identity replays; changed identity conflicts. A new
ID requires a new insert. Different IDs may refer to the same saved revision; there
is deliberately no uniqueness constraint on project/revision. Later draft edits or
newer editions do not replace the older ID's retry record. The global primary key
also prevents two projects from claiming the same publication ID.

The integrated backend exposes protected publication creation and retrieval for a
bounded initial case. SCRUM-85 acceptance still requires the visitor UI and linked
browser/device and restart evidence, plus unresolved origin and lifecycle decisions.
UI, QR, catalogue processing and deployment remain with their owning issues.
[Draft PR #27](https://github.com/Team-Meshworks/gam300/pull/27) does not complete
the parent story.

### Publication HTTP contract

`GET /api/v1/projects/{id}/publication-readiness` requires a full account and checks
current publish authority and the saved revision. It returns the revision, readiness
state and available completion and approval indicators with `private, no-store`.
Readiness is informational: the publish request rechecks authority, revision and
dependencies under the project lock. An unset or invalid publication origin reports
the dependency as unavailable.

`GET /api/v1/projects/{id}/publication-viewers` requires a full account and current
project publish authority. It returns `{items: [{userId, userName}], nextCursor}`
for active eligible accounts in the active project organization, excluding accounts
that must change their password. Optional `limit` is 1–20 and `cursor` is a UUID;
responses are `private, no-store`. The route does not expose class rosters.

`POST /api/v1/projects/{id}/publications` requires a current full account, CSRF token
and account-write rate limit. The request is bounded to 16 KiB and has the shape:

```json
{"publicationId":"<uuid>","confirmedRevision":0,"intent":{"audience":"Authenticated","viewerIds":["<uuid>"]}}
```

The ID is client-generated and nonempty. `confirmedRevision` is the saved project
revision, including metadata revisions. `viewerIds` contains at most 100 distinct,
nonempty IDs of eligible active full accounts in the project's organization. The
intent permits exactly those two fields. The server rechecks current publishing
authority and, for a known class draft, approval of the exact revision under the
project lock. This first integration supports schema-v1 class-approved drafts and
authenticated audiences only. Nonempty hotspots or interactions are rejected because
the current visitor does not render them. Missing trusted origin evidence, public/unlisted
creation and unsupported runtime capabilities remain unavailable; a missing class
mapping does not establish ordinary origin. Audience writes also cannot promote an
existing edition to public or unlisted while those decisions remain unresolved;
existing public and unlisted editions retain their read policy. The approved asset resolver pins every
required asset's immutable identity in the same transaction as snapshot and access
state. A rejected request commits no partial edition.

Configure `Publication:Origin` as a trusted absolute HTTPS origin with no user
information, path, query or fragment. Request Host and forwarded headers do not
choose it. After commit, a new request returns 201 and a replay returns 200 with
`publicationId`, `projectId`, `sourceRevision`, `createdAt`, `snapshotUrl` and
`visitorUrl`. The snapshot URL points to the protected JSON API; the visitor URL
points to `/p/<publicationId>` on the configured origin. The protected
`GET /api/v1/publications/{id}/manifest` supplies the visitor's asset metadata under
the same access policy. The server returns
`private, no-store`; missing or unsafe origin configuration makes publishing
unavailable. Use the same publication ID, confirmed revision and exact intent bytes
for an uncertain retry. A changed identity conflicts (409), and a replay rechecks
current authority and publication state without recreating or restoring access.
See the coordinator contract below for identity framing and failure behavior.

### Transaction coordinator (Part 2)

`PublicationCoordinator` owns one read-committed transaction. It uses
`ProjectAccessService.LockAsync(..., Publish)` and the existing project-row lock
shared by draft saves, assignment changes and archive operations. Publishing checks
current account, organization membership, session, archive state and `CanPublish`;
it does not require a creator to have `CanManage` or grant any additional authority.
Account/stamp/role/session authority is checked again after potentially slow work
and before commit. The other lock purposes keep their existing behavior and enum
values.

For a new ID, the confirmed revision must equal the locked draft revision, including
metadata revisions. Known class drafts use SCRUM-161's retained student mapping and
SCRUM-164's `ReviewApproval.CheckLockedAsync` under that same lock. The latest
submission must match the current revision and its latest decision must be approved.
A missing mapping is unverified origin, not an ordinary-project exemption: the
private integration must explicitly supply authoritative ordinary-origin evidence.
No production provider supplies that evidence yet; copy/import policy stays deferred
to SCRUM-173/175. Asset and audience providers cannot bypass a known class draft's
approval requirement. The coordinator validates the stored v1/v2 document through
`ProjectDocumentService` and checks the target player's capabilities, then copies
the locked draft's jsonb into the snapshot. Stored validation preserves saved numeric
values and checks the compact document's byte budget without normalizing rotations
again; PostgreSQL's whitespace and numeric expansion do not count as upload bytes.
Imports and draft writes retain their existing normalization. It accepts no replacement
document from a publish caller. Every authored environment, model, image, audio and video ID must appear in
the complete pinned manifest; an owning resolver may also supply required derived
resources. Missing, duplicate or incorrectly cased references cannot commit.

`PublicationRequest` is the coordinator input. Its bounded object-valued
`IntentJson` retains the complete original intent.
SHA-256 framing is `spatia-publication-v1`, publication UUID, route/project UUID,
authorized actor UUID, invariant decimal confirmed revision, then the original
UTF-8 intent, with a newline after each preceding field. Whitespace, key order,
number spelling and extra fields all participate in retry identity. The HTTP
integration validates the complete intent schema and rejects unknown fields.
Public/unlisted creation and unresolved lifecycle choices are not selected here.

The durable ID lookup precedes current-revision and document checks. An exact retry
can acknowledge its historical edition after later saves or publications, while
rechecking current project and publication access. It cannot reset revocation,
stage policy again, request approval of a newer draft or recapture newer assets.
Changed project, actor, revision or intent returns a bounded ID conflict without
the conflicting edition's content. `INSERT ... ON CONFLICT (id) DO NOTHING` handles
simultaneous global ID claims from different project locks without aborting the
transaction. A subsequent read reconciles the winning row; unrelated constraint
errors propagate and roll back instead of masquerading as successful retries.

`IPublicationIntegration` has three phases under the
retained transaction and lock:

- Read-only preparation: validate the whole intent and new-edition policy; resolve
  approved immutable assets and actual runtime capabilities. Only an authoritative
  origin contract may set `OrdinaryOriginVerified` for an unmapped project. Missing
  rows, client content and the development catalogue do not supply that evidence.
  Class approval is enforced independently by the coordinator before preparation.
- Stage the new edition's owned policy records after its insert, in the same context
  and transaction. Persist those writes before returning; never commit independently
  or emit external side effects. Failure rolls back policy and ledger together.
- Authorize an existing edition's replay against the current shared policy without
  restaging or changing history.

The authenticated integration resolves approved retained assets and stages access
state in the transaction. It provides no trusted ordinary-origin evidence and limits
creation to the v1 runtime. Review integration tests also exercise real submission
and decision HTTP endpoints with fixture asset providers. A committed
acknowledgement contains the persisted ID, project, revision and original timestamp,
and is constructed only after commit and a final cancellation/session check. A
failed or canceled commit may already be durable: retry the **same** ID and original
intent in a new request/context. No visitor URL is returned by this internal layer.

Use the existing disposable PostgreSQL fixture and pinned SDK/tool/dependencies.
The new migration uses PostgreSQL functions and a trigger, so use migrations rather
than `EnsureCreated` to create its schema. Migration rollback removes publication
data and its helper functions; it is not a retention operation and must not be used
to roll back a live publication rollout without an explicit data-preservation plan.
After the ordinary build and migration checks above, the focused tests are:

```powershell
dotnet test --project tests/Spatia.Server.Tests.csproj -c Release --no-build --results-directory test-results/scrum85-publication-focused -- --report-trx --minimum-expected-tests 1 --treenode-filter '/*/*/*/Publication*'
```

The publication filter includes both storage and coordinator tests. They exercise
real migration upgrade/reapply/idempotence, fresh-context persistence,
later draft edits, visibility before/after commit, rollback and failed batches,
concurrent same-ID claims in both commit/rollback outcomes, cross-project ID
uniqueness, immutable updates, manifest constraints and retry identity. Coordinator
tests additionally cover lock waits, concurrent saves/publishes, current account and
assignment changes, exact revision checks, runtime/asset rejection, atomic policy
rollback, unrelated database failures, cancellation and lost commit acknowledgements.
Snapshot regressions use actual saves to verify exact v1/v2 jsonb capture, unchanged
drafts and retries, and valid 5 MiB documents whose rotations would grow on another
normalization pass. Malformed, unknown-field, unresolvable-asset and oversized stored
documents remain rejected before any publication commits.
The coordinator-focused cases alone do not establish the HTTP or browser behavior.
On 5 November 2026, 12 publish endpoint cases passed against disposable PostgreSQL,
including class approval, retries and rollback without partial rows. Five review
integration cases, including both revocation/publish lock orders, and the route
inventory case also passed. The new rollback case initially expected 500; the
corrected assertion checks the existing 503 `storage_unavailable` response and
absence of both rows. A separate
HTTPS browser API test passed with verified Chrome 157.0.8103.38 and Node 24.22.1:
it created a class-approved authenticated edition, retrieved JSON and exact retained
asset bytes as the educator and named viewer, denied an unrelated account, and
checked replay and conflicting intent. A rebuilt rerun after the access gate merge
also rejected public and unlisted promotion of the new edition and confirmed the
named viewer retained access. Its first attempt failed because the isolated
worktree lacked Playwright; after linking installed dependencies, it passed. This
is not visitor UI, API restart or another-device acceptance evidence. Full server
regression remains relevant because the lock service and migration are shared.

Part 1 local verification on **29 October 2026** passed all **97/97** new tests, with zero
skipped, plus the Release build, both formatting checks and EF model/migration
checks. Full backend regression passed **628/629**, with the existing
`Browser_ProjectListOpenAndAccountSwitchUseCurrentSession` reaching its 30-second
timeout. An isolated rerun passed **1/1** in 9.481 seconds without changing source
or timeouts; the original full run is retained as a failure, not reported as clean.
TRX/HTML evidence is under `test-results/scrum85-part1-focused-corrected/`,
`test-results/scrum85-part1-full/` and `test-results/scrum85-part1-browser-retry/`.

### 31 October 2026: SCRUM-85 bounded code review

**What this change does:** Stores immutable publication snapshots and coordinates
permission, revision and retry checks under the shared project lock. The
integration remains fail-closed and exposes no production publication route.

**Findings:** No actionable defects were found in the reviewed storage and
coordinator foundation. The review covered the publication migration and
constraints, manifest and digest handling, authorization and transaction flow,
shared project-read and duplicate callers, and the existing rollback,
concurrency and saved-document tests. The expected load is a classroom pilot
using the server's 64-request global concurrency limit.

[CI run 83](https://github.com/Team-Meshworks/gam300/actions/runs/41089029015)
now reports success for head `467397934277337916821e43e03aa7e6a3e2548d`.
The formerly cancelled macOS job passed on the 31 October rerun (job
`124480059707`); server, web, Windows and shared-format jobs had already
passed on the same head. The server log reports 734 passed, 0 failed and 0
skipped. No tests were run locally during this review.

**Verdict:** The reviewed foundation is ready for integration; the PR remains
draft. Production approval/classification, immutable asset resolution,
audience/revocation and protected routes are still absent, as are real
publish/retrieval restart and browser/device acceptance.

### 1 November 2026: current dev and class-review integration

The publication branch now includes dev `60cb053`. Merge resolution preserves both
the publication ledger and dev's save receipts, classrooms, assignments and review
history. The combined EF snapshot was regenerated without adding a migration that
would recreate the existing publication table. An upgrade regression starts with
dev's applied migrations and retained data, applies the older missing publication
migration, inserts an edition, reapplies the idempotent script and verifies that the
draft, receipt, class mapping and review history survive.

The coordinator now calls the real exact-revision review check for known class
drafts. Integration tests submit and decide through the review HTTP endpoints, then
exercise the publication coordinator. They cover an unapproved draft, student
denial, approved publication, revocation, later saves and approvals, and historical
retry without rewriting or reapproving its snapshot. Two concurrent cases verify
both orderings of publication and review revocation using PostgreSQL's blocking
locks. Unknown origin remains unavailable unless an authoritative integration
explicitly verifies ordinary origin; fixture readiness cannot bypass class review.

Local verification used PostgreSQL **18.6**, the pinned SDK and Caddy **2.11.4**.
Release build, both formatting checks, the EF pending-model check and idempotent
migration generation passed. All **206 publication cases** passed. The first full
run passed **900/902**: one browser check encountered unmaterialized Git LFS assets,
and the receipt rollback test assumed no migration preceded its backfill. Delivery
assets were materialized and that assertion now checks the failed receipt migration
itself. The corrected full run passed **901/902**, with one Windows socket-allocation
failure opening a test database connection. PostgreSQL remained healthy; all **18**
cases in the affected administration method passed on a targeted rerun, with no
source or timeout changes. Neither failed full run is reported as clean. Local
TRX/HTML evidence is in `.artifacts/scrum85-full/`,
`.artifacts/scrum85-full-corrected/` and `.artifacts/scrum85-socket-retry/`.

Production asset retention and runtime integration (SCRUM-73), audience/revocation
and protected delivery policy (SCRUM-71), the publish/retrieval HTTP routes and
committed HTTPS URL remain outstanding. SCRUM-70/127 must consume that URL and supply
linked browser/device acceptance. Partner retention/lifecycle decisions and
SCRUM-173/175's deferred origin policy have not been invented here. PR #27 remains
draft, and these internal tests do not demonstrate production publication.

### SCRUM-161 backend review, 30 October 2026

The live Jira criteria were refreshed and still specify backend class/roster access,
server-owned assignment metadata, independent drafts, bounded retry/failure behavior,
restart persistence and preservation of each draft's original student. Device-local UI,
submission/review behavior and deferred file-origin policy remain with SCRUM-162,
SCRUM-164 and SCRUM-173 respectively.

The GitHub comparison confirmed `dev` is still `29e81ff763243a048fc73dd340a2cb7dbd1d34ce`.
Publication PR #27 remains an open draft at `5acec3242446f35e57a8169c1b5a01c5eeca1b8b`.
Local Git fetch could not authenticate, so these read-only GitHub checks established
remote freshness without changing the feature branch or publishing anything.

Two backend acceptance tests now verify a full 20-student batch, rejection of a
21-student request before any write, and replay after an exception following the
actual database commit. The latter checks the durable draft IDs before retrying;
both cases prove that replay preserves the original independent drafts and grants.
All nine assignment coordinator cases passed, with no failures or skips. Locked
restore, the Release build and test formatting checks passed. Application behavior
was unchanged; the review added regression evidence rather than another feature.

The acceptance review maps the current Jira requirements to these existing checks:

| SCRUM-161 requirement | Verification |
| --- | --- |
| Authorized classes, rosters and eligible students | `ClassroomEndpointTests`: current roles, same-organization selection, pagination, removal history and authorization after waiting for a class lock. |
| Required assignment metadata and exact Unix-second deadline | `ClassAssignmentIntentTests`, `ClassAssignmentPersistenceTests` and `AssignmentReads_UnixSecondsPreserveInstantsAcrossOffsetsAndAdjacentSeconds`: request/database bounds, required fields and unchanged instants. |
| Independent editable drafts and bounded failure/retry behavior | `AssignmentCoordinator_*`: distinct projects and grants, all-or-nothing rollback, concurrent retries, stale source rejection, 20-student boundary and lost commit acknowledgement. |
| Current student ownership without losing existing work | `AssignmentAccess_*`: cross-student transfer rejection, grant removal/restoration, roster races and preservation of content, revision and mappings. |
| Persistence after server restart | `AssignmentPersistence_ServerRestartRetainsRosterMetadataAndIndependentDrafts`: a fresh application instance reads the saved class, assignment and independent drafts. |
| Server-owned metadata outside project JSON; ordinary creation unchanged | `ClassAssignmentDatabase_MetadataAndClassOriginPersistOutsideProjectJson`, `ProjectDraftStagingTests` and `ProjectLifecycleTests`. |

Blockers were checked before the scope review, backend tests and migration review.
The refreshed issue has no blocking issue links or comments. Its required Identity,
project lifecycle/revision services and locks are available on the verified `dev`
base; .NET 10, pinned dependencies and the guarded disposable PostgreSQL fixture
are available locally. No additional SCRUM-161 feature was identified.

The new disposable worktree `.artifacts/scrum161-review-publication` combines
`072d191` with publication PR #27's exact head for compatibility checks only.
The application code merged without conflicts. The README and EF snapshot require
resolution when these branches are integrated. The snapshot was regenerated from
the combined model; the temporary scaffold migration was removed because the
publication migration already creates that schema. Both standalone and combined
models report no pending changes. Neither this test merge nor its publication code
was added to the SCRUM-161 feature branch.

All four compatibility cases passed: a fresh database, publication-first upgrade
preserving an existing edition, class-first upgrade preserving its draft/mapping,
and rejection of a known class draft when publication approval is unavailable.
The upgrade tests use real migrations and isolated schemas in the disposable test
database. Their harness and resolved snapshot remain in the disposable worktree.
Future integration must preserve the organization constraints installed by
`PreserveProjectOrganizationUpdates`, including the composite foreign keys that
are deliberately maintained outside EF's alternate-key model.

The combined class and assignment regression run also passed all 39 cases, with
no failures or skips. Local TRX/HTML evidence is under
`.artifacts/scrum161-test-results/review-20261030-compatibility` and
`.artifacts/scrum161-test-results/review-20261030-combined-class`.

The final standalone server run passed all 573 tests with no failures or skips,
including both browser boundary checks. Its TRX/HTML evidence is under
`.artifacts/scrum161-test-results/review-20261030-full`. The changed-test formatting
check, locked restore, Release builds and scoped Git whitespace checks passed.

SCRUM-161's backend criteria are implemented and verified locally, with no known
remaining in-scope feature or unresolved development blocker. The verified `dev`
commit is already an ancestor, so no new `dev` merge is needed for this review.
The remaining step for this branch is code review and eventual integration, which
has not been published. Hosted CI, deployment, frontend work and other Jira tasks
were not part of this pass; no Jira status, PR or remote branch was changed.

## SCRUM-164: private review evidence foundation

Review submissions retain a document snapshot, the exact source revision, the
student-to-project mapping, immutable asset identities and the due instant that
applied at submission. A submission exactly at that instant is on time; later
submissions are late, not rejected. Educator decisions are append-only, and the
database rejects changes to stored evidence. Migration rollback refuses to discard
existing review records. Writers must validate the document and resolve trusted
asset identities before insertion. The storage foundation does not itself approve
publication.

`ReviewApproval.CheckLockedAsync` is the review handoff for a publisher that has
already reauthorized the actor and acquired the project lock. It also confirms
the current project revision under that lock. Known class drafts require an
approval on the latest submission of that exact revision; a later submission,
return, revocation or project revision removes eligibility for a new publication.
An unmapped project returns unverified origin rather than an ordinary-project
exemption. Existing published editions are not changed by this check.

`POST /api/v1/projects/{id}/submissions` accepts a student-confirmed saved revision
and a unique submission ID. It stores the saved document and its deadline under
the project lock. An identical retry returns the original submission; changed
intent or a stale revision is rejected. The response includes the recorded due
instant and whether the server recorded the submission after it. Only the mapped
student with current access can submit. The default asset resolver rejects the
request until the asset owner can supply approved, retained immutable bytes and
their identities. Publication integration remains separate.

Authorized students and educators can list private submissions and retrieve the
saved document, asset identities and decision history through the corresponding
GET routes. Lists use an exclusive UUID cursor and a maximum page size of 20.
The detail response reports the latest decision and whether the submission is
the latest one for the current project revision; old approvals are history only.
An educator with current class membership and project management authority can
approve or return the current submission. An approval can also be revoked or
returned; after either, the student must submit again before another decision.
Identical decision retries return the stored result. The project lock serializes
submission, decision, draft edits and membership or grant changes. Changes to
the draft or a later submission remove review approval for a future publication,
without modifying existing published editions. Administrators gain no separate
review authority. New writes recheck account authority before commit. The
publisher must still enforce its own authorization and consume the review check;
it is not connected by these routes.

### Review request and response contract

All four routes require a current full account and return `no-store` responses.
Writes require `X-CSRF-TOKEN` and use the account-write rate limit. The mapped
student needs current edit and class membership to submit; decisions require a
current Educator manager with class membership. Authorized students and educators
can read archived history, but archived projects reject new submissions and
decisions. Administrator directory powers do not grant review access.

| Route | Request | Successful response |
| --- | --- | --- |
| `POST /api/v1/projects/{id}/submissions` | `{submissionId, expectedRevision, completionConfirmed: true}` | 201 for a new submission, 200 for an identical retry: `{submissionId, projectId, revision, submittedAt, dueAtUnixSeconds, isLate}`. |
| `GET /api/v1/projects/{id}/submissions` | Optional `limit` (default 10, maximum 20) and exclusive UUID `cursor` | `{projectId, classId, assignmentId, items, nextCursor}`; each item has `submissionId`, `revision`, `sequence`, `submittedAt`, `dueAtUnixSeconds`, `isLate`, `isCurrentSubmission`. |
| `GET /api/v1/projects/{id}/submissions/{submissionId}` | Same pagination parameters, applied to decision history | Submission detail described below, including the saved document and latest decision. |
| `POST /api/v1/projects/{id}/submissions/{submissionId}/decisions` | `{decisionId, expectedRevision, outcome, feedback}` | 201 for a new decision, 200 for an identical retry: `{decisionId, submissionId, sequence, outcome, feedback, decidedAt}`. |

Write IDs must be nonempty UUIDs, and `expectedRevision` is an integer JSON number
in `0..9007199254740991`. `outcome` is `approved`, `returned` or `revoked`;
`feedback` is required, may be empty, and permits at most 4000 UTF-16 units with
no NUL. A revocation requires an existing approval. A return or revocation ends
decisions on that submission; a new submission can use the same saved revision
if the student has not edited it. Submitting or deciding does not advance the
project revision. A submission's sequence and a decision's sequence order their
respective histories; they are not project revisions.

Detail includes `submissionId`, `projectId`, `studentId`, `revision`, `sequence`,
`submittedAt`, `dueAtUnixSeconds`, `isLate`, `isCurrentSubmission`, `document`,
`assetReferences`, `latestDecision`, `decisions` and `nextCursor`. Asset references
are `{assetId, sha256}`. Each decision in a read response uses
`{id, educatorId, sequence, outcome, feedback, decidedAt}`; the write acknowledgement
calls its identifier `decisionId`. `latestDecision` can be null and is independent
of the requested history page. Pages are ordered by UUID; use the sequence fields
for chronological order. Every read has its own coherent database snapshot, so a
cursor does not freeze later pages or grant access.

`isCurrentSubmission` means the latest submission still matches the current
project revision. It does not mean approved, editable or publishable. The server
records `submittedAt` at insertion and preserves the applicable due instant;
`submittedAt > dueAtUnixSeconds` is late, with the Unix seconds converted to an
instant. An equal instant is on time. Clients must not convert this to an end-of-day
deadline or replace it with a device clock.

| Rejection | Consumer behavior |
| --- | --- |
| 400 `invalid_submission_input`, `invalid_review_decision` or `invalid_review_query` | Correct the input; no new review evidence was accepted. Binding and CSRF checks can also reject malformed requests before these handlers. |
| 401 authentication failure; 403 account, operation or `project_read_only` restriction | Preserve pending intent and recover the original account/access; never replay as another user. |
| 404 `project_not_found` or `review_not_found` | Treat the requested work as unavailable; these codes disclose no other student's content or existence. |
| 409 `revision_conflict`, `submission_conflict` or `review_decision_conflict` | Refresh authorized project and review state. An older submission or decision cannot authorize a newer revision. Do not silently substitute a new ID or overwrite newer work. |
| 503 `project_unavailable` | No new evidence was accepted by this attempt. Valid saved content must become available before a new submission can succeed. |
| 503 `storage_unavailable`, transport failure or an otherwise unconfirmed write | The transaction might already have committed. Reconcile using the same ID, actor and original request fields before offering another write. |

An identical authorized retry returns its original acknowledgement even after
later edits, resubmissions or review decisions; it does not restore the old state.
In particular, replaying an earlier approval cannot undo a later revocation.
Retries resolve stored evidence before asset validation, so an unavailable asset
provider does not prevent reconciliation of a committed submission. Current
authorization and archive restrictions still apply before replay. A response can
be lost after commit, including when a session expires, so absence of a successful
acknowledgement is not proof of rollback.

### Asset and publisher handoffs

`IReviewAssetResolver.ResolveAsync` runs inside the submission's existing
read-committed transaction and project lock. When every required environment,
object and media asset resolves to a valid approved retained reference, the
submission records the complete manifest of asset IDs and lowercase SHA-256 hashes.

As a temporary exception, submission proceeds when resolution is unavailable or
incomplete, recording the exact saved document and an empty asset manifest. It does
not invent hashes or retain the unresolved asset bytes. Consequently, that evidence
cannot establish the exact historical appearance of those assets. The exception
relaxes the immutable-asset review evidence requirement and does not establish
SCRUM-164 acceptance. Publication still independently requires approved retained
assets and remains subject to its existing authorization and review gates.

The publisher must reauthorize its actor and keep the same project lock and
transaction from `ReviewApproval.CheckLockedAsync` through publication commit.
Only `Approved` satisfies review for known class work. `ApprovalRequired` denies
the current review gate; `StaleProject` requires a fresh authorized snapshot;
`UnverifiedOrigin` grants no ordinary-origin exemption. The helper neither grants
`CanPublish` nor checks publication audience, asset rights or visitor delivery.
SCRUM-70/85 consume it alongside those separate checks. A revocation that commits
first is observed by the waiting check; a revocation waiting behind an approval
check cannot proceed until that caller ends its transaction.

`ReviewCommitTests` exercises failed commits and lost acknowledgements for both
submissions and decisions, including restart with the default unavailable asset
resolver, newer draft content and later revocation. The controlled
`ReviewApproval_AndRevocationRespectTheCallerTransaction` cases verify both lock
orders through the actual decision route. These checks use fixture asset identities
and establish the review transaction contract, not production asset retention or
publication delivery.

### Historical standalone integration evidence

A disposable integration with draft publication PR #27 at `5acec324` regenerated
the combined EF snapshot and found no pending model changes. Fresh databases and
both upgrade orders passed, preserving an existing edition or review evidence.
A test-only adapter denied unverified and unapproved work, published a currently
approved revision and left its edition unchanged after later review changes.
This does not enable production publication or supply its audience or asset policy.
The database context, EF snapshot and this guide need conflict resolution when
the feature branches are actually integrated.

The complete local server suite passed 612 tests with no failures or skips,
including the browser checks. The Release build, both formatting checks and the
review branch's EF pending-model check also passed.
