# TikTok integration: implementation and review guide

## Status and safety boundary

The local implementation supports TikTok Login Kit, multiple creators, Direct Post, Send to TikTok, scheduled delivery, and status reconciliation. It does not establish TikTok production approval. Delivery flags fail closed and the global `PUBLISHING_ENABLED` guard also applies. The controlled Sandbox configuration is `PUBLISHING_ENABLED=true`, `TIKTOK_SANDBOX=true`, `TIKTOK_UPLOAD_ENABLED=true`, `TIKTOK_DIRECT_POST_ENABLED=true`, and `TIKTOK_DIRECT_POST_AUDITED=false`; this correction pass did not read or modify environment values. No migration, live upload, database-record change, deployment, scheduler change, app-review submission, or audit submission has been performed.

## Official endpoints

- Authorization: `GET https://www.tiktok.com/v2/auth/authorize/`
- Token exchange and rotation: `POST https://open.tiktokapis.com/v2/oauth/token/`
- Basic profile: `GET https://open.tiktokapis.com/v2/user/info/`
- Creator eligibility: `POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/`
- Direct Post initialization: `POST https://open.tiktokapis.com/v2/post/publish/video/init/`
- Assisted upload initialization: `POST https://open.tiktokapis.com/v2/post/publish/inbox/video/init/`
- Status: `POST https://open.tiktokapis.com/v2/post/publish/status/fetch/`
- Media transfer: sequential `PUT` requests to TikTok's short-lived `upload_url`

## Database approval package

The reviewed catalog export for Supabase project `ewzslshgbjhecfruvsna` confirmed the required TikTok columns, constraints, index, and dedicated credential isolation. Phase 5C skips the migration and its rollback. The read-only catalog check is in `db/verify_tiktok_mvp_readonly.sql`.

## Media choice and limitation

Postinet uses `FILE_UPLOAD`. The server accepts only the current user's exact Supabase `content` path and rejects redirects. It streams the stored object into a temporary file, checks the actual byte count, verifies the MP4, MOV, or WebM container, and measures the timeline from encoded video and audio packets. A supported video track with packets and a container-marked key packet is required. Direct Post checks the creator's current duration limit. Browser duration, filename, and Storage MIME metadata do not authorize delivery.

The Postinet TikTok cap is 20 MiB in every environment. The owner confirmed that Production Supabase is on the Free plan with a 50 MB global upload limit and that `content` inherits the limit with no MIME allowlist. Signed uploads still need end-to-end verification. The browser uploads directly to a signed Storage URL. Postinet transfers the inspected file in one PUT after saving the acceptance receipt and attempts cleanup when the operation settles.

MediaBunny 1.66.7 (MPL-2.0) runs in a terminable Node worker without a native decoder. The former 9.0.2-based GPL FFmpeg build retained the code implicated in CVE-2026-107678. A smaller patched FFmpeg build would preserve frame decoding but would still add a native runtime, ABI and packaging checks, more CPU use, and native decoder exposure. Container and packet inspection is enough for this MVP. It cannot guarantee successful frame decoding or detect all corrupt encoded payloads. TikTok still applies its own codec, dimensions, and account restrictions.

Each route instance admits two media operations at a time and one per owner. Slots cover temporary-file use through transfer, with at most 40 MiB scratch files per instance during normal operation. Draft validation allows six attempts per owner per minute per rate-limit instance. The parser has a 6-second worker timeout, heap limits, a 2 MiB cache, and bounded reads and packet scans. Storage has a 15-second deadline. These controls are process-local. Existing atomic post claims and credential compare-and-swap prevent duplicate work on the same record across instances. They do not provide a quota across distinct records or instances, and a client-side PostgREST request cannot hold a distributed advisory lock across later HTTP calls.

Draft preflight has a 65-second deadline. Immediate and scheduled delivery share a 190-second budget after claim, inside the unchanged 215-second scheduler allowance. Provider initialization requires 45 seconds remaining. Transfer is capped at 75 seconds and can be shorter to reserve time for receipt or failure handling and cleanup. Cancellation reaches the preparation phases. After initialization starts, receipt handling uses its own bounded signals so a browser disconnect cannot discard a receipt. Accepted or uncertain uploads are never reinitialized automatically. A failed TikTok row receives a manual retry marker only when the current attempt never reached initialization. A retry reuses its ID and destination and revalidates media and permissions.

## Compliance controls

- Creator identity, current privacy choices, interaction availability, eligibility, and duration limit are queried immediately before Direct Post.
- Privacy has no default. Unaudited clients are restricted to `SELF_ONLY`.
- Comments, Duet, and Stitch are disabled when unavailable.
- A top-level content-disclosure control reveals own-business and paid-partnership choices. AI-generated labeling, the applicable music/branded-content confirmation, media ownership, and explicit delivery consent are captured.
- Assisted delivery is labeled as awaiting creator action and never represented as public publication.
- No watermark or Postinet branding is added.
- Provider acceptance ID is persisted before media transfer; delayed status never causes re-initialization.
- Server-provided feature flags and granted scopes disable unavailable delivery modes while draft saving stays available.
- Confirmed provider error codes are mapped to actionable messages. Provider code, HTTP status, operation, and TikTok correlation ID are retained only in sanitized server logs.

## Application review findings

Implemented review controls: live creator-info retrieval; explicit destination identity; no default privacy; creator-supplied privacy options only; comment, Duet, and Stitch availability; editable caption; video preview; commercial and AI disclosures; music/branded-content confirmation; media ownership and explicit consent; private-only unaudited messaging; inbox-versus-publication status; provider receipt preservation; and publish-status polling.

Remaining manual or TikTok-controlled requirements:

- TikTok must approve the Content Posting API product and requested `video.upload` / `video.publish` scopes, then audit Direct Post before `TIKTOK_DIRECT_POST_AUDITED` can become true.
- During unaudited testing, authorized creator accounts must remain private and Direct Post must use `SELF_ONLY`. TikTok's unaudited user, active-creator, posting, and pending-share caps still apply.
- App details, privacy policy, terms, reviewer instructions, demonstration recording, and dedicated reviewer credentials must be completed in the TikTok developer portal. Credentials belong only in the portal's secure reviewer field.
- `FILE_UPLOAD` remains intentional because the current Supabase Storage hostname is not a verified TikTok URL property. Before review, either document this device-upload staging flow clearly or verify an owned media URL prefix and separately assess `PULL_FROM_URL`; do not switch transfer methods without another delivery regression pass.
- Optional status webhooks require manual TikTok configuration. Polling remains the implemented source of truth, so webhooks are not required for correctness.

## Sandbox manual test

1. Use the deployed Postinet origin registered as the Sandbox callback. Confirm the controlled Sandbox flags listed above, especially `TIKTOK_DIRECT_POST_AUDITED=false`.
2. In Accounts, select Connect TikTok. Approve the Sandbox authorization for `19xfootball` and verify the returned creator identity and capability badges.
3. Sign in to Postinet, connect `19xfootball`, deny one optional publishing permission, and confirm the dashboard reflects only granted capabilities.
4. Reconnect and grant the test scope. Confirm a second connected creator does not replace the first.
5. Run OAuth on the exact registered HTTPS callback origin so the callback receives the session and state cookies. Local and Vercel Preview can test OAuth only when the redirect URI matches that environment and is registered. The existing global publishing guard permits delivery only in Vercel Production when `PUBLISHING_ENABLED=true`. After approval, use a private Sandbox creator, an approved non-sensitive video, and only the TikTok mode under test.
6. Verify creator identity, no default privacy, interaction restrictions, disclosures, preview, editable caption, and explicit consent.
7. In the composer, select the TikTok account and upload a short H.264 MP4 under 20 MiB to Postinet storage. Save a draft, reopen it in History, and verify the selected account, caption, and preview. Keep delivery disabled during this pass.
8. Check the commercial disclosure and consent fields and confirm creator-specific Direct Post controls show only available settings. Disconnect the account in Postinet, then reconnect and confirm the restored scopes.
9. Test cancellation, denied scope, expired state, replayed callback, disconnect/reconnect, a second account, delayed processing, and a rate-limited mocked response.
10. Confirm Facebook, Instagram, and YouTube publish, schedule, drafts, processing, and YouTube thumbnails still behave as before.

## App review submission draft

Postinet is a social publishing workspace for independent creators, businesses, and social media managers. A creator connects one or more TikTok accounts, sees the exact destination identity, uploads and previews an original video, edits its caption, selects only currently available privacy and interaction controls, completes applicable disclosure and music confirmations, and explicitly consents before delivery. Direct Post is shown only when `video.publish` and approved access permit it. Send to TikTok uses `video.upload` and clearly requires the creator to finish editing and publishing in TikTok.

Scope explanations:

- `user.info.basic`: show the authorized creator's display name and avatar and validate account ownership.
- `video.upload`: deliver a creator-selected video to TikTok's inbox for creator-controlled editing and publication.
- `video.publish`: publish a creator-selected video directly after current creator settings and explicit consent are validated.

## Demonstration recording checklist

Record: sign-in; TikTok connection and consent; connected creator and capability badges; destination selection; video upload/progress/preview; caption editing; current creator identity; explicit privacy selection; available comment/Duet/Stitch controls; disclosures and music confirmation; explicit consent; unaudited Direct Post with `SELF_ONLY`; Send to TikTok; inbox instructions; status refresh; Calendar; History; disconnect and reconnect. Do not show secrets or real user data.

Reviewer access should use a dedicated, least-privilege Postinet reviewer account and TikTok Sandbox test account. Provide credentials through the review portal's secure field, never source control or chat.

## Deployment sequence after approvals

1. Use the verified schema in project `ewzslshgbjhecfruvsna`.
2. Confirm the server-only TikTok credentials and controlled Sandbox flags in the correct Vercel environment. Keep Sandbox enabled and the audit flag false.
3. Use Preview for build and UI checks and OAuth only with a matching registered callback. Use Vercel Production with the existing publishing guard for separately approved private Sandbox delivery.
4. Deploy the reviewed commit. Do not alter cron-job.org; the existing endpoint reconciles TikTok receipts even when no posts are due.
5. For an approved smoke test, use a short H.264 MP4 under 20 MiB with the existing controlled Sandbox configuration:
   - Assisted publishing: Send to TikTok, confirm the inbox notification and the awaiting-creator-action status in Postinet, then finish the post in TikTok and confirm the later `PUBLISH_COMPLETE` transition.
   - Private Direct Post: retain Sandbox mode and the unaudited setting. Select `SELF_ONLY` explicitly, complete the applicable disclosures and consent, and check that provider confirmation and TikTok visibility both show the private result.
