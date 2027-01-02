-- Items without an owner follow the caller's library and share rules.
-- An unowned selector is accessible only when its target is accessible by the
-- same rule. Access through quotes extends one level from a directly
-- accessible unowned post to another unowned post of the same type.

create or replace function private.memex_direct_accessible_content_ids(
  p_user_id uuid,
  p_content_ids uuid[],
  p_include_library boolean default true
) returns uuid[]
  language plpgsql stable security definer
  set search_path to 'public'
  as $_$
declare
  v_requested uuid[] := array(
    select distinct requested.id
    from unnest(coalesce(p_content_ids, '{}'::uuid[])) requested(id)
    where requested.id is not null
  );
  v_accessible uuid[];
  v_remaining uuid[];
  v_view record;
  v_view_user_ids uuid[];
  v_view_candidates uuid[];
  v_view_matched uuid[];
begin
  if p_user_id is null or cardinality(v_requested) = 0 then
    return '{}'::uuid[];
  end if;

  select coalesce(array_agg(candidate.id), '{}'::uuid[])
  into v_accessible
  from unnest(v_requested) candidate(id)
  where exists (
    select 1
    from public.content_entities entity
    where entity.id = candidate.id
      and (
        entity.user_id = p_user_id
        -- An unowned selector is accessible only when its target is accessible.
        or (
          entity.user_id is null
          and entity.type = 'selector'
          and exists (
            select 1
            from public.content_entities_relationships rel
            join public.content_entities target
              on target.id = rel.target_id
            where rel.source_id = entity.id
              and (
                rel.relationship_type is null
                or rel.relationship_type in (
                  'selector'::public.content_entity_relationship_type,
                  'chunks'::public.content_entity_relationship_type
                )
              )
              and (
                target.user_id = p_user_id
                or exists (
                  select 1
                  from public.user_content_entities target_library
                  where target_library.user_id = p_user_id
                    and target_library.content_id = target.id
                )
                or exists (
                  select 1
                  from private.read_only_auth_users read_only_owner
                  where read_only_owner.user_id = target.user_id
                )
                or (
                  target.user_id is null
                  and exists (
                    select 1
                    from public.user_content_entities demo_library
                    join private.read_only_auth_users read_only_owner
                      on read_only_owner.user_id = demo_library.user_id
                    where demo_library.content_id = target.id
                  )
                )
                or exists (
                  select 1
                  from public.shared_resources resource
                  where resource.resource_type = 'library_entry'
                    and resource.resource_id = target.id
                    and (
                      resource.access_mode = 'public'
                      or exists (
                        select 1
                        from public.shared_resource_grants grant_row
                        where grant_row.shared_resource_id = resource.id
                          and grant_row.grantee_user_id = p_user_id
                          and grant_row.revoked_at is null
                      )
                    )
                )
              )
          )
        )
        -- Read-only demo data is already public through the landing demo session.
        or exists (
          select 1
          from private.read_only_auth_users read_only_owner
          where read_only_owner.user_id = entity.user_id
        )
        or (
          entity.user_id is null
          and entity.type <> 'selector'
          and exists (
            select 1
            from public.user_content_entities demo_library
            join private.read_only_auth_users read_only_owner
              on read_only_owner.user_id = demo_library.user_id
            where demo_library.content_id = entity.id
          )
        )
      )
  )
  or (
    p_include_library
    and exists (
      select 1
      from public.user_content_entities library
      where library.user_id = p_user_id
        and (library.content_id = candidate.id or library.id = candidate.id)
    )
  )
  or exists (
    select 1
    from public.shared_resources resource
    where resource.resource_type = 'library_entry'
      and resource.resource_id = candidate.id
      and (
        resource.access_mode = 'public'
        or exists (
          select 1
          from public.shared_resource_grants grant_row
          where grant_row.shared_resource_id = resource.id
            and grant_row.grantee_user_id = p_user_id
            and grant_row.revoked_at is null
        )
      )
  );

  v_remaining := array(
    select requested.id
    from unnest(v_requested) requested(id)
    where not requested.id = any(v_accessible)
  );

  if cardinality(v_remaining) = 0 then
    return v_accessible;
  end if;

  -- Shared views: what is left must really match a view the user can open,
  -- drawn only from the libraries of that view's owner and writers. A view
  -- with a text query needs its matches from Qdrant, which the database
  -- cannot reach, so it grants nothing here.
  for v_view in
    select view_row.id, view_row.user_id, view_row.scope->'expression' as expression
    from public.views view_row
    where view_row.scope ? 'expression'
      and not jsonb_path_exists(
        view_row.scope->'expression',
        '$.** ? (@.type == "query")'
      )
      and view_row.id in (
        select resource.view_id
        from public.shared_resources resource
        join public.shared_resource_grants grant_row
          on grant_row.shared_resource_id = resource.id
         and grant_row.revoked_at is null
        where resource.resource_type = 'view'
          and (
            resource.owner_user_id = p_user_id
            or grant_row.grantee_user_id = p_user_id
          )
      )
  loop
    v_view_user_ids := array(
      select v_view.user_id
      union
      select grant_row.grantee_user_id
      from public.shared_resources resource
      join public.shared_resource_grants grant_row
        on grant_row.shared_resource_id = resource.id
       and grant_row.revoked_at is null
       and grant_row.role = 'writer'
      where resource.resource_type = 'view'
        and resource.view_id = v_view.id
    );

    v_view_candidates := array(
      select distinct candidate_id
      from (
        select library.content_id as candidate_id
        from public.user_content_entities library
        where library.user_id = any(v_view_user_ids)
          and library.content_id = any(v_remaining)
        union
        select library.content_id as candidate_id
        from public.content_entities selector_entity
        join public.content_entities_relationships rel
          on rel.source_id = selector_entity.id
         and (
           rel.relationship_type is null
           or rel.relationship_type in (
             'selector'::public.content_entity_relationship_type,
             'chunks'::public.content_entity_relationship_type
           )
         )
        join public.user_content_entities library
          on library.content_id = rel.target_id
         and library.user_id = any(v_view_user_ids)
        where selector_entity.id = any(v_remaining)
          and selector_entity.user_id is null
          and selector_entity.type = 'selector'
      ) view_candidates
    );

    if cardinality(v_view_candidates) = 0 then
      continue;
    end if;

    v_view_matched := array(
      select matched.content_id
      from public.memex_search_view_expression_content_ids(
        v_view.expression,
        v_view.user_id,
        v_view_user_ids,
        v_view_candidates
      ) matched
    );

    if cardinality(v_view_matched) = 0 then
      continue;
    end if;

    v_accessible := v_accessible || array(
      select remaining.id
      from unnest(v_remaining) remaining(id)
      where remaining.id = any(v_view_matched)
         or exists (
           select 1
           from public.content_entities selector_entity
           join public.content_entities_relationships rel
             on rel.source_id = selector_entity.id
            and (
              rel.relationship_type is null
              or rel.relationship_type in (
                'selector'::public.content_entity_relationship_type,
                'chunks'::public.content_entity_relationship_type
              )
            )
           where selector_entity.id = remaining.id
             and selector_entity.user_id is null
             and selector_entity.type = 'selector'
             and rel.target_id = any(v_view_matched)
         )
    );

    v_remaining := array(
      select remaining.id
      from unnest(v_remaining) remaining(id)
      where not remaining.id = any(v_accessible)
    );

    exit when cardinality(v_remaining) = 0;
  end loop;

  return v_accessible;
end;
$_$;

alter function private.memex_direct_accessible_content_ids(uuid, uuid[], boolean)
  owner to postgres;

revoke all on function private.memex_direct_accessible_content_ids(uuid, uuid[], boolean)
  from public;

-- Reads the caller from the session claim so a caller cannot ask about another
-- user. Checks one level of quoting posts without following quotes further.
create or replace function memex.can_read_quoted_post(
  p_content_id uuid,
  p_content_type public.content_entity_type
) returns boolean
  language plpgsql stable security definer
  set search_path to 'public'
  cost 10000
  as $_$
declare
  v_user_id uuid := memex.request_user_id();
  v_quoting_ids uuid[];
begin
  if v_user_id is null or p_content_id is null then
    return false;
  end if;

  if p_content_type not in (
    'twitter'::public.content_entity_type,
    'linkedin'::public.content_entity_type
  ) then
    return false;
  end if;

  if not exists (
    select 1
    from public.content_entities target
    where target.id = p_content_id
      and target.user_id is null
      and target.type = p_content_type
  ) then
    return false;
  end if;

  if p_content_type = 'twitter'::public.content_entity_type then
    select coalesce(array_agg(quoting.id), '{}'::uuid[])
    into v_quoting_ids
    from public.content_entities quoting
    where quoting.user_id is null
      and quoting.type = 'twitter'::public.content_entity_type
      and quoting.metadata ->> 'quote_tweet' = p_content_id::text
      and quoting.id <> p_content_id;
  else
    select coalesce(array_agg(quoting.id), '{}'::uuid[])
    into v_quoting_ids
    from public.content_entities quoting
    where quoting.user_id is null
      and quoting.type = 'linkedin'::public.content_entity_type
      and quoting.metadata ->> 'quote_post' = p_content_id::text
      and quoting.id <> p_content_id;
  end if;

  if cardinality(v_quoting_ids) = 0 then
    return false;
  end if;

  if exists (
    select 1
    from public.user_content_entities ul
    where ul.user_id = v_user_id
      and ul.content_id = any(v_quoting_ids)
  ) then
    return true;
  end if;

  return cardinality(
    private.memex_direct_accessible_content_ids(
      v_user_id,
      v_quoting_ids,
      false
    )
  ) > 0;
end;
$_$;

alter function memex.can_read_quoted_post(uuid, public.content_entity_type)
  owner to postgres;

revoke all on function memex.can_read_quoted_post(uuid, public.content_entity_type)
  from public;

grant execute on function memex.can_read_quoted_post(uuid, public.content_entity_type)
  to anon, authenticated, service_role,
     memex_always_on, memex_always_on_pg,
     memex_serverless, memex_serverless_pg,
     memex_workers, memex_provider;

drop policy if exists content_entities_select on public.content_entities;

create policy content_entities_select on public.content_entities
for select
using (
  case
    when user_id = (select memex.request_user_id()) then true
    when exists (
      select 1
      from public.user_content_entities ul
      where ul.content_id = content_entities.id
        and ul.user_id = (select memex.request_user_id())
    ) then true
    when type = 'selector'::public.content_entity_type
      and user_id is null
      and exists (
        select 1
        from public.content_entities_relationships rel
        join public.user_content_entities ul
          on ul.content_id = rel.target_id
        where rel.source_id = content_entities.id
          and (
            rel.relationship_type is null
            or rel.relationship_type in (
              'selector'::public.content_entity_relationship_type,
              'chunks'::public.content_entity_relationship_type
            )
          )
          and ul.user_id = (select memex.request_user_id())
      ) then true
    when user_id is null
      and type in (
        'twitter'::public.content_entity_type,
        'linkedin'::public.content_entity_type
      )
      and (select memex.request_user_id()) is not null
      then memex.can_read_quoted_post(content_entities.id, content_entities.type)
    else false
  end
);

create or replace function public.memex_accessible_content_ids(
  p_user_id uuid,
  p_content_ids uuid[],
  p_include_library boolean default true
) returns uuid[]
  language plpgsql stable security definer
  set search_path to 'public'
  as $_$
declare
  v_requested uuid[] := array(
    select distinct requested.id
    from unnest(coalesce(p_content_ids, '{}'::uuid[])) requested(id)
    where requested.id is not null
  );
  v_accessible uuid[];
  v_remaining uuid[];
  v_quoting_ids uuid[];
  v_accessible_quoting_ids uuid[];
begin
  if p_user_id is null or cardinality(v_requested) = 0 then
    return '{}'::uuid[];
  end if;

  v_accessible := private.memex_direct_accessible_content_ids(
    p_user_id,
    v_requested,
    p_include_library
  );

  v_remaining := array(
    select requested.id
    from unnest(v_requested) requested(id)
    where not requested.id = any(v_accessible)
  );

  if cardinality(v_remaining) = 0 then
    return v_accessible;
  end if;

  -- One-level quote access: an unowned quoted post is accessible when an
  -- unowned quoting post is directly accessible without following quotes further.
  select coalesce(array_agg(distinct quote_link.quoting_id), '{}'::uuid[])
  into v_quoting_ids
  from (
    select quoting.id as quoting_id
    from public.content_entities target
    join public.content_entities quoting
      on quoting.user_id is null
     and quoting.type = 'twitter'::public.content_entity_type
     and quoting.metadata ->> 'quote_tweet' = target.id::text
     and quoting.id <> target.id
    where target.id = any(v_remaining)
      and target.user_id is null
      and target.type = 'twitter'::public.content_entity_type
    union all
    select quoting.id as quoting_id
    from public.content_entities target
    join public.content_entities quoting
      on quoting.user_id is null
     and quoting.type = 'linkedin'::public.content_entity_type
     and quoting.metadata ->> 'quote_post' = target.id::text
     and quoting.id <> target.id
    where target.id = any(v_remaining)
      and target.user_id is null
      and target.type = 'linkedin'::public.content_entity_type
  ) quote_link;

  if cardinality(v_quoting_ids) = 0 then
    return v_accessible;
  end if;

  v_accessible_quoting_ids := private.memex_direct_accessible_content_ids(
    p_user_id,
    v_quoting_ids,
    p_include_library
  );

  if cardinality(v_accessible_quoting_ids) = 0 then
    return v_accessible;
  end if;

  v_accessible := v_accessible || array(
    select distinct target.id
    from public.content_entities target
    where target.id = any(v_remaining)
      and target.user_id is null
      and (
        (
          target.type = 'twitter'::public.content_entity_type
          and exists (
            select 1
            from public.content_entities quoting
            where quoting.id = any(v_accessible_quoting_ids)
              and quoting.user_id is null
              and quoting.type = 'twitter'::public.content_entity_type
              and quoting.metadata ->> 'quote_tweet' = target.id::text
              and quoting.id <> target.id
          )
        )
        or (
          target.type = 'linkedin'::public.content_entity_type
          and exists (
            select 1
            from public.content_entities quoting
            where quoting.id = any(v_accessible_quoting_ids)
              and quoting.user_id is null
              and quoting.type = 'linkedin'::public.content_entity_type
              and quoting.metadata ->> 'quote_post' = target.id::text
              and quoting.id <> target.id
          )
        )
      )
  );

  return v_accessible;
end;
$_$;
