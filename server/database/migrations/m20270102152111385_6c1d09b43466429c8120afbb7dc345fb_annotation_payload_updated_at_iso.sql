-- Include exact UTC microsecond updated_at_iso in annotation payloads from the
-- same database snapshot as the annotation content.

create or replace function public.memex_build_content_entity_payload(
    p_user_id uuid,
    p_content_entity_id uuid,
    p_library_id uuid default null::uuid
) returns jsonb
    language plpgsql stable
    as $$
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
            'updated_at', floor(extract(epoch from ce.updated_at) * 1000)::bigint,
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
            when ce.type = 'annotation' then
                jsonb_build_object(
                    'updated_at_iso',
                    to_char(
                        ce.updated_at at time zone 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                    )
                )
            else '{}'::jsonb
        end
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

create or replace function public.memex_build_lightweight_content_entity_payload(
    p_user_id uuid,
    p_content_entity_id uuid,
    p_library_id uuid default null::uuid
) returns jsonb
    language plpgsql stable
    set search_path to 'public'
    as $$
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
            'updated_at', floor(extract(epoch from ce.updated_at) * 1000)::bigint,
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
            when ce.type = 'annotation' then
                jsonb_build_object(
                    'updated_at_iso',
                    to_char(
                        ce.updated_at at time zone 'UTC',
                        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
                    )
                )
            else '{}'::jsonb
        end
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
