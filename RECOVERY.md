# Postinet Phase 3A recovery

The recovery branch is `feature/postinet-recovery`. The corrected exports match the existing application schema. See the [Phase 3B handoff](supabase/recovery-proposals/phase-3b/README.md) for evidence, verification gates and production containment.

## Local runtime and publishing

Use Node 24 LTS. The local and GitHub Actions pin is in `.nvmrc`. The package engine selects the matching major for Vercel. Verify the Vercel project setting during a later authorized release. Run `npm ci`, `npm test`, `node scripts/auth-lock-check.js`, `npm run typecheck`, and `npm run build` from an isolated checkout. Never load the original project's credentials into a development launch.

`.env.example` lists the core Supabase URL, browser key and server key, the app URL, Meta client settings, Google YouTube client settings, and the scheduler secret. Google application login uses the separate Supabase Auth provider configuration. The graph version and callback overrides are optional in code. No OpenAI key is required by the current application. GitHub's manual deployment job references VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID and optional VERCEL_DEPLOY_AUTHOR_EMAIL.

`PUBLISHING_ENABLED` defaults to false. The only opt-in is literal `true` in a production Next.js runtime with Vercel's production environment marker. Immediate provider routes, schedule creation and the cron worker return HTTP 503 before work begins when disabled. The lower-level publisher functions independently enforce the guard. Schedule reads and cancellation remain available. Use Vercel Preview for staging and leave the flag unset or false everywhere during recovery. Never copy production variables into another Vercel project's Production environment. Existing remote deployments are unaffected until separately released.

## Credentials

1. Identify real exposed values privately. Prioritize the Supabase elevated key, Meta app secret and cron secret. Check the Google client and OpenAI secrets if present and real.
2. Inventory consumers and replace keys using provider dashboards or secret stores. Coordinate the GitHub and Vercel cron secret changes. Review the Supabase legacy JWT migration and revocation implications before retiring old keys.
3. Verify old credentials are retired and inspect provider access logs. Scan repository history through a redacting scanner. The example is safe to stage after reviewing the diff without printing deleted values.

## Database proposals

The observed baseline is the corrected metadata in `database-audit/`. The wrong-project SQL is archived under `supabase/recovery-proposals/archive-wrong-project/`. Forward proposals remain outside the automatic migration directory. Missing effective ACLs, sequence metadata and function source block an executable baseline.

The owner confirmed Supabase Dashboard and Vercel configuration both point to `ewzslshgbjhecfruvsna`. It is the approved pre-launch development and testing target. Verify the project reference before every operation. Read-only inspection is authorized. Present exact SQL, impact and rollback for approval before any database write. The corrected exports show no cron relation or migration ledger. Verify external scheduler configuration separately.

The later Phase 3B inventory files disagree about whether the cron relation exists. Verify it directly before testing. The owner reports no managed backups. Follow the [manual backup runbook](supabase/recovery-proposals/phase-3b/BACKUP.md) and verify archive coverage before requesting migration approval.

If the SQL Editor displays only the last result, run and export each SELECT separately. For the cron section, verify that the cron schema exists first. The proposal does not recreate the five-minute job or managed extensions blindly. Enable extensions from the exported list only where the verified baseline or staging tests require them.

## Staging and release

1. Use the existing verified project for Phase 3B testing. Use synthetic accounts and retain the `content` bucket contract until the media cutover.
2. Verify backup and restore coverage for the database and separate Storage recovery. Review incremental SQL and wait for approval before applying it. Keep outbound publishing disabled and validate signup, Storage and two-owner access using synthetic fixtures.
3. Retain `user_profile`, existing account registries and destination IDs. Protect the existing schema with forward changes. Move credentials to server-only encrypted storage in Phase 3C. Workspace work is outside Phase 3B.
4. Add single-use, session-bound OAuth state, signed asset uploads, destination-level scheduling leases and an attempt ledger. Reconcile ambiguous provider results before retrying. Add integration coverage before any production release.
5. Keep legacy columns and mapping records through a rollback window. A rollback must preserve provider receipts and leave compromised credentials revoked. Pause publishing and reconcile accepted deliveries before resuming the worker.

## Changed areas

Repository and runtime: `.gitignore`, `.env.example`, `.nvmrc`, package manifest and lockfile, Next and TypeScript configuration, and the local manual Vercel deployment workflow.

Application and verification: publishing policy, Facebook and YouTube immediate routes and provider clients, scheduler route, cron route, auth redirect helper, and `tests/recovery.test.ts`. The OAuth state, workspace and scheduler test entries remain TODO until those implementations exist.

Database and handoff: `supabase/recovery-proposals/`, `db/recovery_metadata_audit.sql`, and this document.

## Verification results

- Node 24.14.0 and npm 11.9.0 were used. Installed direct dependency versions matched the lockfile, so no reinstall was needed. The existing install reports an extraneous transitive runtime package. A fresh install and vulnerability audit are separate staging checks.
- `npm test` passed four tests with three TODO entries. TODO entries did not exercise OAuth state, workspace isolation, or scheduler idempotency.
- The auth integrity check, explicit TypeScript check, and optimized production build passed. Build-time TypeScript checking is enabled. The initial type check caught test typing and module resolution errors that were corrected.
- The build used placeholder values, a loopback Supabase URL and disabled publishing. It emitted an outdated Browserslist data warning.
- `git diff --check` passed. The proposed SQL has not been executed or validated against a disposable database.
