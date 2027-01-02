-- The same passage can link to several accounts' copies of a page.
-- The saved target in selector metadata can belong to the first account
-- even when none of the links is visible to the reader.
create function memex.selector_page(library_user_id uuid, selector_id uuid,
                                    include_chunks boolean, thread_references uuid[])
returns table(target_id uuid, library_id uuid, reader_id uuid)
language sql stable security invoker
as $$
    -- Social notes pass the author as the library user. Only server reads
    -- without an authenticated viewer use the supplied library identity.
    with viewer as materialized (
        select coalesce(memex.request_user_id(), library_user_id) as id
    )
    select page.id, saved.id, viewer.id
    from viewer
    cross join public.content_entities_relationships link
    join public.content_entities page on page.id = link.target_id
    left join public.user_content_entities saved
      on saved.content_id = page.id and saved.user_id = viewer.id
    where link.source_id = selector_id
      and (link.relationship_type is null or link.relationship_type = 'selector'
           or (include_chunks and link.relationship_type = 'chunks'))
      and (saved.id is not null or page.user_id = viewer.id
           or page.id = any(thread_references)
           or exists (
               select 1
               from public.shared_resources resource
               where resource.resource_type = 'library_entry'
                 and resource.resource_id = page.id
                 and (resource.access_mode = 'public' or exists (
                     select 1 from public.shared_resource_grants g
                     where g.shared_resource_id = resource.id
                       and g.grantee_user_id = viewer.id
                       and g.revoked_at is null
                 ))
           )
           or ((page.user_id is null or page.type in ('twitter','linkedin'))
               and page.type <> 'selector'
               and coalesce(page.metadata->>'private','false') <> 'true'
               and coalesce(page.metadata->>'public_web_scope','') <> 'user-scoped-web'))
    order by (saved.id is not null) desc, (page.id = any(thread_references)) desc,
             link.created_at, page.id
    limit 1
$$;

grant execute on function memex.selector_page(uuid, uuid, boolean, uuid[]) to public;

create or replace function public.memex_build_content_entity_payload(p_user_id uuid, p_content_entity_id uuid, p_library_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    AS $$
declare
    v_payload jsonb;
    v_library_id uuid;
begin
    if p_library_id is null then
        select ul.id
        into v_library_id
        from user_content_entities ul
        where ul.user_id = p_user_id
          and ul.content_id = p_content_entity_id
        order by ul.created_at asc
        limit 1;
    else
        v_library_id := p_library_id;
    end if;

    select
        (coalesce(ce.metadata, '{}'::jsonb)
            - case when ce.type = 'selector' then array['target_id','target_entity'] else '{}'::text[] end
            - 'content_id' - 'userLibraryId' - 'reference_content_ids' - 'messages')
        || jsonb_build_object(
            'id', ce.id,
            'type', ce.type,
            'user_id', case
                when ce.type = 'annotation' then ce.user_id
                else coalesce(ul.user_id, ce.user_id)
            end,
            'external_id', ce.external_id,
            'created_at', (
                extract(epoch from coalesce(ul.created_at, ce.created_at)) * 1000
            )::bigint,
            'updated_at', (extract(epoch from ce.updated_at) * 1000)::bigint,
            'status', ce.lifecycle_status,
            'tag_ratings', coalesce((
                select jsonb_object_agg(ratings.tag_id::text, ratings.rating)
                from (
                    select rel.tag_id,
                           case when bool_or(rel.confidence is null) then null
                                else max(rel.confidence) end as rating
                    from public.user_content_entity_tags rel
                    where rel.user_id = p_user_id
                      and rel.content_entity_id = ce.id
                    group by rel.tag_id
                ) ratings
            ), '{}'::jsonb),
            'tag_ids', coalesce((
                select array_agg(rel.tag_id order by rel.tag_id) filter (where rel.confidence is null or rel.confidence >= 3)
                from public.user_content_entity_tags rel
                where rel.user_id = p_user_id
                  and rel.content_entity_id = ce.id
            ), '{}'::uuid[])
        )
        || case
            when ce.type = 'chatThread' then
                jsonb_build_object(
                    'agent_state',
                    coalesce(ce.metadata -> 'agent_state', '{}'::jsonb)
                    || case
                        when exists (
                            select 1
                            from public.chat_thread_executions execution
                            where execution.thread_id = ce.id
                        ) then jsonb_build_object(
                            'current_execution',
                            (
                                select execution.state
                                from public.chat_thread_executions execution
                                where execution.thread_id = ce.id
                            )
                        )
                        else '{}'::jsonb
                    end,
                    'messages', coalesce((
                        select jsonb_agg(
                            public.chat_thread_message_payload(message)
                            order by message.created_at, message.sequence
                        )
                        from public.chat_thread_messages message
                        where message.thread_id = ce.id
                    ), '[]'::jsonb),
                    'reference_content_ids',
                    coalesce((
                        select array_agg(rel.target_id order by rel.created_at)
                        from content_entities_relationships rel
                        join content_entities target_ce on target_ce.id = rel.target_id
                        where rel.source_id = ce.id
                          and (
                              target_ce.type != 'selector'
                              or target_ce.user_id is not null
                          )
                    ), '{}'::uuid[])
                )
            when ce.type = 'selector' then
                coalesce((
                    select jsonb_build_object(
                        'target_id', rel.target_id,
                        'target_entity',
                        public.memex_build_lightweight_content_entity_payload(
                            rel.reader_id,
                            rel.target_id,
                            rel.library_id
                        )
                    )
                    from memex.selector_page(p_user_id, ce.id, true, '{}'::uuid[]) rel
                ), '{}'::jsonb)
            else '{}'::jsonb
        end
        || case
            when ce.type = 'selector' then
                coalesce((
                    select jsonb_build_object('color', ul_color.highlight_color)
                    from user_content_entities ul_color
                    where ul_color.user_id = p_user_id
                      and ul_color.content_id = ce.id
                      and ul_color.highlight_color is not null
                    order by ul_color.created_at asc
                    limit 1
                ), '{}'::jsonb)
            else '{}'::jsonb
        end
    into v_payload
    from content_entities ce
    left join user_content_entities ul on ul.id = v_library_id
    where ce.id = p_content_entity_id;

    return v_payload;
end;
$$;

create or replace function public.memex_build_lightweight_content_entity_payload(p_user_id uuid, p_content_entity_id uuid, p_library_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
declare
    v_payload jsonb;
    v_library_id uuid;
begin
    if p_library_id is null then
        select ul.id
        into v_library_id
        from user_content_entities ul
        where ul.user_id = p_user_id
          and ul.content_id = p_content_entity_id
        order by ul.created_at asc
        limit 1;
    else
        v_library_id := p_library_id;
    end if;

    select
        (
            case
                when ce.type = 'annotation' then
                    coalesce(ce.metadata, '{}'::jsonb)
                    - 'content_id'
                    - 'userLibraryId'
                    - 'reference_content_ids'
                    - 'html'
                    - 'full_html'
                    - 'media'
                    - 'transcript'
                    - 'transcripts'
                else
                    coalesce(ce.metadata, '{}'::jsonb)
                    - case when ce.type = 'selector' then array['target_id','target_entity'] else '{}'::text[] end
                    - 'content_id'
                    - 'userLibraryId'
                    - 'reference_content_ids'
                    - 'html'
                    - 'full_html'
                    - 'content'
                    - 'media'
                    - 'transcript'
                    - 'transcripts'
            end
        )
        || jsonb_build_object(
            'id', ce.id,
            'type', ce.type,
            'user_id', case
                when ce.type = 'annotation' then ce.user_id
                else coalesce(ul.user_id, ce.user_id)
            end,
            'external_id', ce.external_id,
            'created_at', (
                extract(epoch from coalesce(ul.created_at, ce.created_at)) * 1000
            )::bigint,
            'updated_at', (extract(epoch from ce.updated_at) * 1000)::bigint,
            'status', ce.lifecycle_status,
            'tag_ratings', coalesce((
                select jsonb_object_agg(ratings.tag_id::text, ratings.rating)
                from (
                    select rel.tag_id,
                           case when bool_or(rel.confidence is null) then null
                                else max(rel.confidence) end as rating
                    from public.user_content_entity_tags rel
                    where rel.user_id = p_user_id
                      and rel.content_entity_id = ce.id
                    group by rel.tag_id
                ) ratings
            ), '{}'::jsonb),
            'tag_ids', coalesce((
                select array_agg(rel.tag_id order by rel.tag_id) filter (where rel.confidence is null or rel.confidence >= 3)
                from public.user_content_entity_tags rel
                where rel.user_id = p_user_id
                  and rel.content_entity_id = ce.id
            ), '{}'::uuid[])
        )
        || case
            when ce.type = 'selector' then
                coalesce((
                    select jsonb_build_object(
                        'target_id', rel.target_id,
                        'target_entity',
                        public.memex_build_lightweight_content_entity_payload(
                            rel.reader_id,
                            rel.target_id,
                            rel.library_id
                        )
                    )
                    from memex.selector_page(p_user_id, ce.id, true, '{}'::uuid[]) rel
                ), '{}'::jsonb)
            else '{}'::jsonb
        end
        || case
            when ce.type = 'selector' then
                coalesce((
                    select jsonb_build_object('color', ul_color.highlight_color)
                    from user_content_entities ul_color
                    where ul_color.user_id = p_user_id
                      and ul_color.content_id = ce.id
                      and ul_color.highlight_color is not null
                    order by ul_color.created_at asc
                    limit 1
                ), '{}'::jsonb)
            else '{}'::jsonb
        end
    into v_payload
    from content_entities ce
    left join user_content_entities ul
        on ul.id = v_library_id
    where ce.id = p_content_entity_id;

    return v_payload;
end;
$$;
