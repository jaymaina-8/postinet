# POSTINET AI — Production Architecture & Master Guide

> **Tagline**: *Upload once. Schedule everywhere. Post with peace of mind.*  
> **Production Domain**: [https://postinet.pro](https://postinet.pro)  
> **Tech Stack**: Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, Framer Motion, Supabase (Auth, Postgres DB, Storage), Meta Graph API, YouTube Data API v3.

---

## 1. Executive Summary

**Postinet AI** is an all-in-one social media publishing and content automation platform designed for creators, agencies, and social media managers. It enables creators to upload high-fidelity media (up to 10GB images and videos) a single time, customize destination metadata (e.g., YouTube Shorts/videos, Facebook Page posts), and either publish immediately or schedule posts across multiple connected platforms.

---

## 2. Tech Stack & Infrastructure

| Layer | Technology | Details |
| :--- | :--- | :--- |
| **Framework** | **Next.js 16** (App Router) | React 19, TypeScript, Server Components & Route Handlers |
| **Styling & Motion** | **Tailwind CSS v4** + Framer Motion | Sleek dark UI, responsive desktop sidebar / mobile drawer / bottom nav |
| **Database & Auth** | **Supabase** | PostgreSQL with Row-Level Security (RLS), Supabase Auth (Email & Google OAuth) |
| **Media Storage** | **Supabase Storage** (`content` bucket) | Signed direct-to-storage upload URLs supporting up to 10GB uploads |
| **Platform APIs** | **Facebook Graph API** + **YouTube Data API v3** | Page token exchanges, token auto-refresh, resumable video uploading |
| **Hosting & Deploy** | **Vercel** | Configured with extended function timeouts (`vercel.json`, up to 300s) |
| **Architectural Guard**| `scripts/auth-lock-check.js` | Prebuild script that validates auth integrity and client-only OAuth patterns |

---

## 3. Project Directory Map

```
postinet/
├── db/                                  # Database migrations, RLS policies, seed SQL
│   ├── supabase_migrations.sql          # Primary database schema
│   ├── add_youtube_mvp.sql              # YouTube accounts and processing schema
│   ├── apply_scheduler_constraints.sql  # Atomic publishing constraints
│   ├── seed_templates.sql               # Starter content templates
│   └── storage_setup.md                 # Supabase Storage bucket instructions
├── scripts/
│   └── auth-lock-check.js               # Enforces auth integrity rules during prebuild
├── src/
│   ├── app/
│   │   ├── (public)/                    # Public legal routes (/privacy, /terms, /delete-data)
│   │   ├── admin/                       # Feature request moderation panel
│   │   ├── api/                         # Backend API route handlers
│   │   │   ├── cron/publish-scheduled/  # Atomic cron worker for scheduled publishing
│   │   │   ├── facebook/                # FB OAuth, token exchange, and posting
│   │   │   ├── youtube/                 # YouTube OAuth, token exchange, and video upload
│   │   │   ├── posts/                   # Post query APIs
│   │   │   ├── schedule/                # Schedule post handler
│   │   │   ├── upload/                  # Server-side upload handler (fallback)
│   │   │   └── templates/               # Content template CRUD
│   │   ├── auth/                        # Auth pages (login, signup, callback, reset)
│   │   ├── dashboard/                   # Creator dashboard
│   │   │   ├── accounts/                # Social account connection manager
│   │   │   ├── analytics/               # Engagement and volume analytics
│   │   │   ├── create/                  # Multi-destination post creator & uploader
│   │   │   ├── generate/                # AI content generation studio
│   │   │   ├── history/                 # Filterable post archive with retry actions
│   │   │   ├── profile/                 # User settings and password updates
│   │   │   ├── schedule/                # Visual scheduler and calendar list
│   │   │   ├── templates/               # Creator prompt templates library
│   │   │   └── page.tsx                 # Dashboard home (Creator Home)
│   │   ├── onboarding/                  # 6-question creator preference survey
│   │   ├── pricing/                     # Pricing page with Monthly/Yearly toggle
│   │   └── page.tsx                     # Landing page with interactive hero & testimonials
│   ├── components/
│   │   ├── auth/                        # AuthPageShell, PasswordInput, GoogleButton
│   │   ├── dashboard/                   # Sidebar, Topbar, BottomNav, ActionCards
│   │   ├── landing/                     # Hero, SocialProof, Testimonials, FAQ, Footer
│   │   └── PageScope.tsx                # Context provider for multi-account scoping
│   └── lib/
│       ├── auth/                        # Google OAuth provider helper
│       ├── facebook/                    # FB OAuth, Graph API client, feed posting
│       ├── youtube/                     # YouTube client, token refresh, video uploader
│       ├── supabase/                    # Browser, server, and admin Supabase clients
│       ├── auth-utils.ts                # Redirect validator (prevents open redirects)
│       └── platforms.ts                 # Centralized platform constants & labels
├── .env.example                         # Tracked template for environment variables
├── next.config.js                       # Next.js config (10GB upload limit, images, TS options)
├── package.json                         # Dependencies and build scripts
└── vercel.json                          # Serverless function execution timeouts
```

---

## 4. Current Status: What Works vs. Next Steps

### ✅ Fully Implemented & Working

1. **Authentication & Security**:
   - Supabase Email/Password authentication.
   - Google OAuth with strict redirect URL sanitization (`getSafeNext`).
   - Password reset flow (`/auth/forgot-password` and `/auth/reset-password`).
   - Architectural guard (`scripts/auth-lock-check.js`) running in `prebuild` to prevent regressions.

2. **Creator Onboarding**:
   - 6-question onboarding questionnaire at `/onboarding` (goals, frequency, content style, target platforms).
   - Responses saved to `user_profile`.
   - Automatic dashboard gating: users must complete onboarding before entering the dashboard.

3. **Multi-Account Creator Dashboard**:
   - Account switcher with `PageScopeProvider` allowing multi-page/channel management.
   - Creator Home (`/dashboard`) with dynamic greetings, action cards, and attention alerts.
   - Mobile-responsive navigation (desktop sidebar, mobile drawer, bottom nav).

4. **Media Uploading (up to 10GB)**:
   - Direct signed URL uploads to Supabase Storage `content` bucket.
   - Real-time client upload progress indicator.
   - Server-side upload handler fallback at `/api/upload`.

5. **Multi-Platform Publishing & Scheduling**:
   - **Facebook**: OAuth connection, Page selection, Page Access Token management, direct feed posting of text, images, and videos.
   - **YouTube**: Google OAuth, refresh token storage, metadata input (Title, Description, Shorts toggle, Visibility: Public/Unlisted/Private), and background video uploading.
   - **Dual Modes**: "Post Now" (immediate) or "Schedule" (future date/time).

6. **Stateless, Atomic Cron Scheduler**:
   - Background worker at `/api/cron/publish-scheduled` protected by `CRON_SECRET`.
   - Due posts are selected by UTC timestamp. Up to eight are considered per run in oldest-first order. Overdue posts stay eligible and can still publish late after an outage. Use Calendar to reschedule or cancel time-sensitive posts before a worker claims them.
   - The endpoint acknowledges an authenticated trigger with HTTP 202 and a run ID. Check the matching `scheduler.completed` event in Vercel for the outcome. The GitHub backup and cron-job.org can overlap safely on the same post because each claim compares the current scheduled time and row version.
   - After ten minutes, a scheduled attempt interrupted in preparation can become manually retryable. If submission may have happened, the worker holds the attempt for provider verification and never submits another copy automatically. Reconciliation also runs on an empty queue.
   - Automatic YouTube OAuth token refresh during scheduled execution.

7. **Content Management & Templates**:
   - History page (`/dashboard/history`) with status filtering (`all`, `draft`, `scheduled`, `published`, `failed`) and one-click retry for failed posts.
   - Draft deletion removes the selected draft record. Removing an attachment clears the draft reference. The files remain in the public Storage bucket until separately removed.
   - Account and media deletion requests go through `/delete-data`. For a verified request, identify the exact user, stop their pending deliveries, disconnect their destinations, review owned records and Storage objects, then complete and confirm cleanup through the project’s administrative tools. Provider-side revocation and deletion of already published content are handled in the provider’s settings. Keep account and Storage cleanup limited to the verified user.
   - Templates library (`/dashboard/templates`) with pre-seeded prompt structures and user custom template CRUD.

8. **Public Marketing Pages**:
   - High-converting landing page (`/`) with animated hero orbit, testimonials, social proof, FAQs, and reliability badges.
   - Pricing page (`/pricing`) with monthly and annual billing toggles.
   - Supporting pages: `/about`, `/features`, `/how-it-works`, `/blog`, `/news`, `/contact`, `/help-center`, `/accessibility`, `/privacy`, `/terms`, `/delete-data`, and `/feature-request`.

---

### ⏳ Remaining Next Steps to Reach 100% Completion

| Priority | Task | Description |
| :---: | :--- | :--- |
| **P1** | **Connect OpenAI in Content Generator** | The OpenAI SDK (`openai`) is installed and `/dashboard/generate` has the UI scaffolded. Connect the backend endpoint to call GPT-4o-mini to generate captions, hashtags, title variants, and tone adjustments. |
| **P2** | **Live Metrics Sync (Analytics)** | Extend the cron or add a background sync to query Meta Graph API and YouTube Data API for actual post performance (views, likes, comments) and save them to `posts.metrics`. |
| **P3** | **Stripe / Payment Gateway** | The `/pricing` page currently has UI tiers ($0 Free / $29 Creator / $79 Pro). Connect Stripe Checkout or Customer Portal for paid plans. |
| **P4** | **Instagram & TikTok Expansion** | `lib/platforms.ts` and the DB schema already define `instagram` and `tiktok`. Add the OAuth handshakes and content publishing flows for these two networks once Meta Business App review and TikTok Developer approvals are completed. |

---

## 5. Environment Variables & Setup

Create a `.env` or `.env.local` file in the root directory. Copy values from your Vercel Project Settings (`Settings -> Environment Variables`):

```env
# ------------------------------------------------------------------------------
# 1. SUPABASE (Database, Auth, Storage)
# ------------------------------------------------------------------------------
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-supabase-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-supabase-service-role-key

# ------------------------------------------------------------------------------
# 2. APPLICATION CONFIGURATION
# ------------------------------------------------------------------------------
# Local dev: http://localhost:3000 | Production: https://postinet.pro
NEXT_PUBLIC_APP_URL=http://localhost:3000

# ------------------------------------------------------------------------------
# 3. CRON JOB SECRET
# ------------------------------------------------------------------------------
# Sent in header: Authorization: Bearer <CRON_SECRET>
CRON_SECRET=your-secure-random-cron-secret

# ------------------------------------------------------------------------------
# 4. FACEBOOK / META GRAPH API
# ------------------------------------------------------------------------------
FACEBOOK_APP_ID=your-facebook-app-id
FACEBOOK_APP_SECRET=your-facebook-app-secret
FACEBOOK_REDIRECT_URI=http://localhost:3000/api/facebook/exchange
FACEBOOK_GRAPH_API_VERSION=v19.0

# ------------------------------------------------------------------------------
# 5. YOUTUBE / GOOGLE CLOUD OAUTH
# ------------------------------------------------------------------------------
GOOGLE_CLIENT_ID=your-google-client-id.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=your-google-client-secret
YOUTUBE_REDIRECT_URI=http://localhost:3000/api/youtube/exchange

# ------------------------------------------------------------------------------
# 6. OPENAI (Content Generation)
# ------------------------------------------------------------------------------
OPENAI_API_KEY=your-openai-api-key
```

> **Important OAuth Note for Local Testing**:
> If you transfer your production keys from Vercel to test locally, make sure to change `NEXT_PUBLIC_APP_URL`, `FACEBOOK_REDIRECT_URI`, and `YOUTUBE_REDIRECT_URI` to `http://localhost:3000/...` in your `.env`. Also verify that `http://localhost:3000/api/...` is listed in your Meta for Developers App and Google Cloud Console authorized redirect URIs.

---

## 6. Supabase Database & Storage Setup

1. **Run Database Migrations** (in Supabase SQL Editor):
   - `db/supabase_migrations.sql` (Creates `user_profile`, `connected_accounts`, `posts`, `templates` with RLS).
   - `db/add_youtube_mvp.sql` (Creates `platform_accounts` and YouTube upload state columns).
   - `db/apply_scheduler_constraints.sql` (Applies atomic locks and publishing constraints).
   - `db/seed_templates.sql` (Inserts 6 starter creator templates).

2. **Configure Storage Bucket**:
   - Bucket name: `content`
   - Public: Yes (or use signed URLs)
   - Allowed file types: Images (`image/*`) and Videos (`video/*`)
   - Max file size: 10GB (or match your Supabase plan limit)

---

## 7. Developer CLI & Workflows

### Prebuild & Integrity Check
Before running builds, execute the auth lock integrity checker:
```bash
node scripts/auth-lock-check.js
```

### Local Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) to view the application.

### Production Build
```bash
npm run build
```

---

## 8. Instructions for ChatGPT / AI Assistant

> **Copy and paste the prompt below into ChatGPT when asking for code assistance on Postinet AI:**

```text
You are an expert full-stack TypeScript engineer working on Postinet AI, a Next.js 16 (App Router), React 19, Tailwind CSS v4, and Supabase social media scheduling SaaS.

Key rules and architectural constraints:
1. Always maintain the Next.js 16 App Router structure (src/app).
2. Auth is managed via Supabase SSR (@supabase/ssr) with custom redirect sanitization using `getSafeNext` from src/lib/auth-utils.ts. Never introduce unvalidated external redirects.
3. Prebuild checks are governed by `scripts/auth-lock-check.js`. Facebook OAuth and YouTube OAuth must use client-initiated or explicit exchange routes; never embed forbidden credentials or mutate auth signatures.
4. The publishing engine is stateless: posts are claimed atomically in `/api/cron/publish-scheduled` by checking `published_once = false` and updating status to `publishing` or `uploading` before executing third-party API calls.
5. All media uploads use direct-to-storage signed URLs against Supabase Storage (`content` bucket) with fallback to `/api/upload`.
6. Dashboard views must respect `PageScopeProvider` from `src/components/PageScope.tsx` to ensure queries are filtered by the active user and selected account.
7. Style rules: Dark-mode first (#0a0a0a), modern typography, Tailwind CSS v4 utility classes, and accessible interactive states.

When implementing new features or fixes, write clean, production-ready TypeScript code with proper error handling and database safety.
```
