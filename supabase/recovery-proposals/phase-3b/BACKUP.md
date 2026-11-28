# Manual backup for ewzslshgbjhecfruvsna

The owner reports no managed backups on the Free plan. No logical backup has been captured. Use native PostgreSQL client tools on Windows. This route does not require Docker, a Supabase CLI login, or a Supabase API key.

1. Install PostgreSQL command-line tools from https://www.postgresql.org/download/windows/. Choose a client major version at least as new as the project's server version. Open a fresh PowerShell and verify `pg_dump --version`, `pg_dumpall --version`, `pg_restore --version` and `psql --version`. If the tools are outside PATH, use the full paths to their executables in the PostgreSQL installation's bin directory.
2. In the verified project's Dashboard select **Connect**, then **Session pooler**. Use the exact pooler host, port 5432, database and username shown. Confirm the username is `postgres.ewzslshgbjhecfruvsna` and the host matches this project's Connect panel. Use the existing database password at the hidden client prompt. Keep it out of the connection string, shell history, logs and chat. Download the project's root certificate from the Dashboard for hostname and certificate verification. If you do not have the existing password, stop and coordinate access with the owner. Password rotation is a separate change.
3. Choose a new directory outside the Git repository on an encrypted local volume, outside cloud sync and shared folders. Inspect its permissions before dumping. Limit read access to the owner and approved system administrators. Obtain filesystem approval if the agent will write outside the workspace.

```powershell
# Fill in the non-secret Dashboard host and local paths before running.
$backupDir = 'C:\Protected\Postinet\phase-3b-YYYYMMDD'
$poolerHost = '<exact-session-pooler-host-from-Connect>'
$env:PGSSLROOTCERT = 'C:\Protected\Postinet\supabase-ca.crt'
$env:PGSSLMODE = 'verify-full'
$env:PGOPTIONS = '-c default_transaction_read_only=on'
$dbArgs = @('-h', $poolerHost, '-p', '5432', '-U', 'postgres.ewzslshgbjhecfruvsna')

# Verify the target in Connect again before each remote command.
psql @dbArgs -d postgres -W -X -v ON_ERROR_STOP=1 -c 'SHOW server_version;' -c 'SHOW transaction_read_only;'
if ($LASTEXITCODE -ne 0) { throw 'Database preflight failed' }

$archive = Join-Path $backupDir 'postinet.dump'
$roleFile = Join-Path $backupDir 'roles.sql'
pg_dump @dbArgs -d postgres -W --format=custom --lock-wait-timeout=10s -f $archive
if ($LASTEXITCODE -ne 0) { throw 'Database dump failed. Treat its output as incomplete.' }

pg_dumpall @dbArgs -l postgres -W --roles-only --no-role-passwords -f $roleFile
if ($LASTEXITCODE -ne 0) { throw 'Role export failed. Check managed-service permissions.' }

$toc = pg_restore --list $archive
if ($LASTEXITCODE -ne 0 -or -not $toc) { throw 'Archive contents unreadable' }
$toc | Select-String 'TABLE DATA (public|auth|storage) |SEQUENCE SET|POLICY|TRIGGER|ACL'
Get-Item $archive, (Join-Path $backupDir 'roles.sql') | Select-Object Name, Length
Get-FileHash $archive, (Join-Path $backupDir 'roles.sql') -Algorithm SHA256
```

Inspect the archive privately for all seven application tables, `auth.users`, `auth.identities`, `storage.buckets`, `storage.objects`, sequence state, functions, constraints, ACLs and policies. Compare counts in a restore rehearsal. A readable archive listing verifies archive metadata. Restore and row counts are separate checks. Check roles and grants privately and record any managed-role permissions the service refused to dump. Role passwords are intentionally excluded. The archive itself may contain credentials, session records, and personal data.

Copy the actual `content` object bytes separately via authorized Storage download or S3-compatible tools, retaining keys and verifying counts/checksums. Record an empty bucket only after verifying the object count. PostgreSQL stores Storage metadata. Dashboard configuration, OAuth secrets, signing settings and external scheduler settings need their own secure recovery record.

Rehearse on a separate, disposable restore target with matching PostgreSQL and Supabase components. Disable scheduler and outbound connectivity on the restore target before loading. Review and provision only required custom roles, reconcile managed Auth/Storage schema versions, then restore compatible data and objects with errors treated as failures. Verify signup, row counts, ACLs, FK behavior and Storage object retrieval. Never run a full restore over the existing project. Use per-migration inverse SQL for an ACL or policy regression after reviewing the pre-change capture.
