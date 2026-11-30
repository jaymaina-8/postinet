# Phase 6A review package

Target project: `ewzslshgbjhecfruvsna`. None of these files have been executed.

## Preconditions

- Independently confirm the target project and current schema.
- Run `00_verify_security_readonly.sql` and save only metadata/count output, never tokens.
- Take and verify a protected backup outside Git.
- Confirm no credential-parent or destination-owner mismatch counts are nonzero.
- Test the application build and mocked provider suite from the same revision that will be deployed.

## Safe sequence

1. Stage A: run `10_add_server_only_credential_parents.sql`. This takes an access-exclusive lock on the credential table while changing its primary key and adding parent constraints. Existing Instagram/TikTok rows and account IDs are preserved.
2. Stage B-C: run `20_backfill_facebook_youtube_credentials.sql`. It copies credentials entirely inside PostgreSQL and uses `ON CONFLICT DO NOTHING`, so a newer credential written concurrently is not replaced.
3. Stage D: deploy the Phase 6A application. It resolves the authenticated session server-side, verifies both post owner and destination owner, reads isolated credentials first, temporarily falls back to legacy Facebook/YouTube columns, and dual-writes OAuth/refresh rotations.
4. Re-run the read-only verification and require zero missing credentials and zero ownership mismatches.
5. Stage E: signed-in tests for connect, reconnect, disconnect, immediate publish, schedule, refresh, YouTube reconciliation/thumbnail, Instagram carousel and TikTok Sandbox. Do not publish real content during migration rehearsal.
6. Stage F: run `30_enforce_browser_security_boundary.sql`, then repeat browser-role and server-flow tests. This is the point where effective browser access to legacy credentials and administrator flags is removed.
7. Stage G is not part of this approval. `40_optional_legacy_credential_cleanup.sql` is deliberately guarded and requires separate approval after sustained verification.

## Compatibility and locking

Stage A changes the credential table primary key from `platform_account_id` to `credential_id`, makes `platform_account_id` nullable, and retains a unique constraint so existing `ON CONFLICT (platform_account_id)` code remains valid. Facebook gets a real foreign key to `connected_accounts`; all other platforms retain their foreign key to `platform_accounts`. The table is small but the access-exclusive lock blocks concurrent credential writes, so apply during a short maintenance window.

Stage F removes table-level browser DML grants before granting explicit metadata columns. Applying it before the compatible application is deployed can break currently deployed browser queries and is prohibited.

## Rollback and failure recovery

- Before Stage F, application rollback is safe because legacy Facebook/YouTube columns remain populated and existing Instagram/TikTok parent IDs remain unique.
- If Stage A fails, its transaction rolls back. Do not retry until the reported constraint or schema mismatch is understood.
- If Stage B fails its completeness assertion, its transaction rolls back. Correct parent/ownership data; do not export tokens.
- If Stage D fails, roll back the application deployment and keep the additive schema. Do not remove credential rows.
- If Stage F causes a regression, roll back the application first, then restore only the previously captured grants/policies from the verified pre-change metadata. Do not use table drops or credential deletes as rollback.
- Reversing the Stage A primary-key change is unnecessary and risky; leave additive columns in place unless a separately reviewed migration proves no Facebook credential rows exist.
