# Postinet security backlog

## Critical public-launch blocker: legacy credential grants

The reviewed verification export for Supabase project `ewzslshgbjhecfruvsna` shows effective `authenticated` read access to legacy credential columns in `public.connected_accounts` and `public.platform_accounts`, subject to the row policies. The dedicated `platform_account_credentials` table passed the browser isolation check.

Address this in MVP security stabilization. Inventory legacy token consumers, move any browser consumers to token-free metadata, then remove effective browser access to the legacy credential columns and verify service-side publishing and reconnect on Facebook, Instagram, and YouTube. Phase 5C leaves the grants in place.
