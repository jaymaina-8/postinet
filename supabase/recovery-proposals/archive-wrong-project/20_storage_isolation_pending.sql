-- HISTORICAL WRONG-PROJECT EVIDENCE. INVALID FOR POSTINET. DO NOT RUN.
-- Pending: verify legacy object ownership and asset access before cutover.
-- Replace these policies only after checking for other permissive policies.
begin;
drop policy "sql o4evbf_0" on storage.objects;
drop policy "sql o4evbf_1" on storage.objects;
drop policy "sql o4evbf_2" on storage.objects;
drop policy "sql o4evbf_3" on storage.objects;
drop policy storage_read_own on storage.objects;
drop policy storage_write on storage.objects;
create policy postinet_media_owner_read on storage.objects
  for select to authenticated
  using (bucket_id = 'postinet-media' and owner_id = (select auth.uid())::text);
create policy postinet_media_owner_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'postinet-media'
              and owner_id = (select auth.uid())::text
              and (storage.foldername(name))[1] = (select auth.uid())::text);
-- Update and delete are reserved for a narrowly authorized backend.
commit;
