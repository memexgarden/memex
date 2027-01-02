create index concurrently if not exists content_entities_quote_tweet_idx
  on public.content_entities ((metadata ->> 'quote_tweet'))
  where type = 'twitter'::public.content_entity_type
    and (metadata ->> 'quote_tweet') is not null;

-- memex:separate-query
create index concurrently if not exists content_entities_quote_post_idx
  on public.content_entities ((metadata ->> 'quote_post'))
  where type = 'linkedin'::public.content_entity_type
    and (metadata ->> 'quote_post') is not null;

-- memex:separate-query
-- A failed concurrent build can leave an invalid index that IF NOT EXISTS skips.
do $$
begin
  if exists (
    select 1 from pg_index
    where indexrelid in (
      'public.content_entities_quote_tweet_idx'::regclass,
      'public.content_entities_quote_post_idx'::regclass
    ) and not indisvalid
  ) then
    raise exception 'Invalid quote index. Rebuild the invalid index concurrently before resuming the migration.';
  end if;
end;
$$;
