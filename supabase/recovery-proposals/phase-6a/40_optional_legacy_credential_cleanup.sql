-- Reserved for a later isolated-writer cutover. Legacy rows are authoritative
-- during Phase 6A.1 and clearing them would also clear the mirror.
do $$ begin
  raise exception 'Stage G requires separate explicit approval';
end $$;
