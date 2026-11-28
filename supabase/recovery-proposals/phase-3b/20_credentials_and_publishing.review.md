# Deferred privilege changes

Promote this design to SQL after the effective ACL audit and staging tests.

For `connected_accounts` and `platform_accounts`, revoke client table-level SELECT, INSERT and UPDATE from PUBLIC, anon and authenticated. Remove explicit column grants on `access_token`, `refresh_token`, and `facebook_page_access_token` where present. Grant authenticated SELECT for account identifiers, display names, provider and expiry metadata only. Keep existing server-owned OAuth and refresh paths. Test privilege inheritance before release. Preserve the connection rows and destination identifiers as the source of truth.

For `posts`, route draft creation and edits through an authenticated operation or allowlisted client columns. Preserve the existing default draft status. Move all browser writes to status, provider receipts and processing fields to authorized server operations before revoking table-level INSERT and UPDATE. Remove direct grants on all protected columns, including `published_once`, `published_at`, `posted_at`, provider IDs, YouTube processing fields and schedule time. The server should verify owner, platform, destination and current status in the same mutation. Treat provider acceptance with a lost response as pending reconciliation.

For `scheduled_posts`, review the legacy consumers before revoking client writes. Owner RLS alone does not prove that a schedule and its parent post belong to the same user. Enforce both ownership checks wherever the legacy relation is read or written. Preserve existing rows and FK actions.

In Phase 3C, add encrypted server-only credential records linked by foreign key to the existing registries. Use independent keys for each environment and store a key version. Preserve backend access during staging validation, then retire plaintext reads and writes in a separately reviewed cutover.
