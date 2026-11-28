-- HISTORICAL WRONG-PROJECT EVIDENCE. INVALID FOR POSTINET. DO NOT RUN.
-- Pending: verify function owner, search_path, qualified names and all caller roles.
-- Confirm signup still provisions profiles before promoting this proposal.
begin;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
-- A fixed search_path requires review of the body and is intentionally unspecified.
commit;
