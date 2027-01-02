-- Shared items only. A new source needs a key namespace, a parser for
-- incoming addresses and evidence from its provider for each key it writes.
create table public.content_identity_aliases (
    alias_key text primary key check (alias_key like '_%:_%'),
    content_id uuid not null references public.content_entities(id) on delete cascade,
    alias_source text not null,
    confidence text not null default 'high' check (confidence in ('high','medium','low')),
    metadata jsonb not null default '{}',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index content_identity_aliases_content_id_idx on public.content_identity_aliases(content_id);
alter table public.content_identity_aliases enable row level security;
revoke all on public.content_identity_aliases from public, anon, authenticated;
grant select on public.content_identity_aliases to authenticated;
grant all on public.content_identity_aliases to service_role;
grant select, insert, update on public.content_identity_aliases to memex_serverless, memex_workers;
create policy alias_server on public.content_identity_aliases
    to service_role, memex_serverless, memex_workers using (true) with check (true);
create policy alias_library on public.content_identity_aliases for select to authenticated using (
    exists (select 1 from public.user_content_entities l
        join public.content_entities e on e.id = l.content_id
        where l.content_id = content_identity_aliases.content_id
          and l.user_id = memex.request_user_id() and e.user_id is null)
);

-- A Kindle book can turn out to be a book that is stored by its ISBN. The server
-- then marks it as superseded, and only such a book gives its keys away.
create function memex.can_move_content_alias(source_id uuid, target_id uuid) returns boolean
language sql stable set search_path = '' as $$
    select source_id = target_id or exists (
        select 1 from public.content_entities
        where id = source_id and metadata->>'superseded_by_content_id' = target_id::text
    )
$$;
revoke all on function memex.can_move_content_alias(uuid, uuid) from public;
grant execute on function memex.can_move_content_alias(uuid, uuid)
    to service_role, memex_serverless, memex_workers;

-- Old servers still write here during the release and after a rollback.
-- Install the trigger before copying so no writer can miss the transition.
create function memex.copy_book_alias() returns trigger language plpgsql
set search_path = '' as $$
begin
    insert into public.content_identity_aliases
        (alias_key, content_id, alias_source, confidence, metadata, created_at, updated_at)
    select new.alias_key, new.book_content_id, new.alias_source, new.confidence,
           new.metadata, new.created_at, new.updated_at
    from public.content_entities where id = new.book_content_id and type = 'book' and user_id is null
    on conflict (alias_key) do update set content_id = excluded.content_id,
        alias_source = excluded.alias_source, confidence = excluded.confidence,
        metadata = excluded.metadata, updated_at = now()
        where memex.can_move_content_alias(public.content_identity_aliases.content_id, excluded.content_id);
    return new;
end;
$$;
create trigger mirror_book_alias after insert or update on public.book_identity_aliases
for each row execute function memex.copy_book_alias();

-- Keep this in sync with linkedInPostKey. The installed extension sends
-- the full external ID to page status, including the address.
create function memex.linkedin_post_key(address text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
    with input as (
        select replace(lower(regexp_replace(trim(address), '^linkedin:', '', 'i')), '%3a', ':') as value
    ), absolute as (
        select case when value like '/%' then 'https://www.linkedin.com' || value else value end as value
        from input
    ), parts as (
        select regexp_match(value, '^(?:https?://(?:[a-z0-9-]+[.])*linkedin[.]com/(?:embed/)?feed/update/)?urn:li:(activity|share|ugcpost):([0-9]+)/?(?:[?#].*)?$') as urn,
               regexp_match(value, '^https?://(?:[a-z0-9-]+[.])*linkedin[.]com/posts/[^/?#]+-(activity|share|ugcpost)-([0-9]+)(?:-[a-z0-9_-]+)?/?(?:[?#].*)?$') as slug
        from absolute
    )
    select 'linkedin:' || coalesce(urn[1],slug[1]) || ':' || coalesce(urn[2],slug[2]) from parts
$$;

-- Copy existing aliases. Both inserts can run again without moving a key.
insert into public.content_identity_aliases
    (alias_key, content_id, alias_source, confidence, metadata, created_at, updated_at)
select a.alias_key, a.book_content_id, a.alias_source, a.confidence, a.metadata, a.created_at, a.updated_at
from public.book_identity_aliases a join public.content_entities e on e.id = a.book_content_id
where e.user_id is null and e.type = 'book'
on conflict (alias_key) do nothing;

-- Prefer the oldest item, then the smallest UUID for equal timestamps.
with candidates as materialized (
    select e.id, e.created_at, memex.linkedin_post_key(address) as alias_key
    from public.content_entities e
    cross join lateral (values (e.external_id), (e.metadata->>'url'),
        (e.metadata->>'canonical_url'), (e.metadata->>'post_url'), (e.metadata->>'original_url')) addresses(address)
    where e.type = 'linkedin' and e.user_id is null and address is not null
)
insert into public.content_identity_aliases (alias_key, content_id, alias_source)
select distinct on (alias_key) alias_key, id, 'stored-address'
from candidates where alias_key is not null
order by alias_key, created_at, id
on conflict (alias_key) do nothing;

create function memex.check_content_alias() returns trigger language plpgsql
set search_path = '' as $$
begin
    if tg_op = 'UPDATE' then
        if old.alias_key <> new.alias_key
            or not memex.can_move_content_alias(old.content_id, new.content_id) then
            raise exception 'Cannot reassign a content alias';
        end if;
        new.updated_at = now();
    end if;
    if not exists (select 1 from public.content_entities where id = new.content_id and user_id is null) then
        raise exception 'A content alias requires a shared item';
    end if;
    return new;
end;
$$;
create trigger check_content_alias before insert or update on public.content_identity_aliases
for each row execute function memex.check_content_alias();

CREATE OR REPLACE FUNCTION public.get_personal_page_status(p_external_id text, p_normalized_url text, p_content_types text[] DEFAULT NULL::text[], p_web_id uuid DEFAULT NULL::uuid, p_legacy_web_id uuid DEFAULT NULL::uuid) RETURNS TABLE(page jsonb, note_count integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
    requester uuid := memex.request_user_id();
begin
    if requester is null then
        raise exception 'Authentication required' using errcode = '42501';
    end if;

    return query
    with matches as (
        select entity.id, entity.external_id, library.created_at, true as direct, entity.type, entity.user_id
        from public.content_entities entity
        join public.user_content_entities library
          on library.content_id = entity.id and library.user_id = requester
        where entity.external_id = any(array[p_external_id, p_normalized_url])
          and entity.type <> 'selector'
          and (
              (entity.external_id = p_external_id
               and (p_content_types is null or entity.type::text = any(p_content_types)))
              or (entity.external_id = p_normalized_url and entity.type = 'web')
          )
          and (entity.type <> 'web' or entity.user_id is null or entity.user_id = requester)
        union all
        select entity.id, entity.external_id, library.created_at, false, entity.type, entity.user_id
        from public.content_identity_aliases a
        join public.content_entities entity on entity.id = a.content_id
        join public.user_content_entities library on library.content_id = a.content_id and library.user_id = requester
        -- New providers can store namespaced external IDs verbatim. Only
        -- LinkedIn needs to parse addresses sent by installed clients.
        where a.alias_key = case
                when p_external_id ilike 'linkedin:%' or p_external_id ilike 'urn:li:%'
                    then memex.linkedin_post_key(p_external_id)
                else p_external_id
              end
          and entity.user_id is null and entity.type <> 'selector'
          and (p_content_types is null or entity.type::text = any(p_content_types))
    ), saved as materialized (
        select entity.id, entity.external_id, entity.created_at from matches entity
        order by direct desc, (entity.external_id = p_external_id) desc,
                 case
                     when entity.type <> 'web' then 1
                     when entity.id = p_web_id then 0
                     when entity.id = p_legacy_web_id then 2
                     when entity.user_id = requester then 1
                     else 3
                 end,
                 entity.created_at desc
        limit 1
    )
    select
        (entity.metadata - array['html', 'full_text', 'content_id', 'userLibraryId'])
        || jsonb_build_object(
            'id', saved.id, 'type', entity.type, 'user_id', requester,
            'external_id', saved.external_id, 'status', entity.lifecycle_status,
            'created_at', (extract(epoch from saved.created_at) * 1000)::bigint,
            'updated_at', (extract(epoch from entity.updated_at) * 1000)::bigint,
            'tag_ids', coalesce(tags.ids, '{}'::uuid[]),
            'tag_ratings', coalesce(tags.ratings, '{}'::jsonb)
        ),
        -- Match the root aliases and ownership in get_current_user_page_annotations_without_reference_metadata.
        (
            select count(distinct note.id)::integer
            from public.content_entities root
            join public.content_entities_relationships link on link.target_id = root.id
            join public.content_entities note on note.id = link.source_id
            where root.external_id = saved.external_id and root.type <> 'selector'
              and (link.relationship_type = 'reference' or link.relationship_type is null)
              and note.type = 'annotation' and note.user_id = requester
        )
    from saved
    join public.content_entities entity on entity.id = saved.id
    left join lateral (
        select array_agg(tag_id order by tag_id)
                   filter (where confidence is null or confidence >= 3) as ids,
               jsonb_object_agg(tag_id::text, confidence) as ratings
        from public.user_content_entity_tags
        where user_id = requester and content_entity_id = saved.id
    ) tags on true;
end;
$$;
