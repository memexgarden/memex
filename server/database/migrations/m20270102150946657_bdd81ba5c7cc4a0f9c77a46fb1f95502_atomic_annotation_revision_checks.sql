-- Atomic revision checks for annotation saves, strictly monotonic 1ms updated_at
-- bumps, and atomic revision + content return values for privacy updates.

create or replace function public.handle_content_entity_updated_at() returns trigger
    language plpgsql
    set search_path to 'public'
    as $$
begin
    if current_setting('memex.content_body_offload', true) = 'on' then
        new.updated_at := old.updated_at;
        return new;
    end if;

    -- Keep this comparison aligned with content_entities when adding columns.
    if new.lifecycle_status is distinct from old.lifecycle_status
        and new.id is not distinct from old.id
        and new.type is not distinct from old.type
        and new.user_id is not distinct from old.user_id
        and new.external_id is not distinct from old.external_id
        and new.created_at is not distinct from old.created_at
        and new.metadata is not distinct from old.metadata
        and new.domain is not distinct from old.domain
    then
        new.updated_at := old.updated_at;
    else
        new.updated_at := greatest(
            now(),
            coalesce(old.updated_at + interval '1 millisecond', now())
        );
    end if;

    return new;
end;
$$;

drop function if exists public.save_annotation_with_relationships(
    uuid, uuid, jsonb, jsonb, jsonb, uuid[], boolean
);

create function public.save_annotation_with_relationships(
    p_user_id uuid,
    p_annotation_id uuid,
    p_annotation_metadata jsonb,
    p_new_selectors jsonb default '[]'::jsonb,
    p_relationships jsonb default '[]'::jsonb,
    p_tag_ids uuid[] default '{}'::uuid[],
    p_is_update boolean default false,
    p_require_absent boolean default false,
    p_expected_updated_at timestamp with time zone default null::timestamp with time zone,
    p_expected_updated_at_ms bigint default null::bigint
) returns text
    language plpgsql
    as $$
declare
    v_selector jsonb;
    v_selector_id uuid;
    v_target_content_id uuid;
    v_selector_type text;
    v_selector_relationship_type public.content_entity_relationship_type;
    v_relationship jsonb;
    v_relationship_target_content_id uuid;
    v_relationship_type public.content_entity_relationship_type;
    v_tag_id uuid;
    v_library_id uuid;
    v_existing_content_id uuid;
    v_resolved_content_id uuid;
    v_updated_at timestamp with time zone;
begin
    select ul.content_id
    into v_existing_content_id
    from user_content_entities ul
    where ul.id = p_annotation_id
      and ul.user_id = p_user_id
    limit 1;
    v_resolved_content_id := coalesce(v_existing_content_id, p_annotation_id);

    if p_require_absent then
        if v_existing_content_id is not null then
            return null;
        end if;

        insert into content_entities (id, type, metadata, user_id)
        values (p_annotation_id, 'annotation', p_annotation_metadata, p_user_id)
        on conflict (id) do nothing
        returning updated_at into v_updated_at;

        if v_updated_at is null then
            return null;
        end if;
    elsif p_expected_updated_at is not null then
        update content_entities
        set metadata = p_annotation_metadata,
            updated_at = now()
        where id = v_resolved_content_id
          and type = 'annotation'
          and user_id = p_user_id
          and updated_at = p_expected_updated_at
        returning updated_at into v_updated_at;

        if v_updated_at is null then
            return null;
        end if;
    elsif p_expected_updated_at_ms is not null then
        update content_entities
        set metadata = p_annotation_metadata,
            updated_at = now()
        where id = v_resolved_content_id
          and type = 'annotation'
          and user_id = p_user_id
          and updated_at >= to_timestamp(p_expected_updated_at_ms::double precision / 1000.0)
          and updated_at < to_timestamp((p_expected_updated_at_ms + 1)::double precision / 1000.0)
        returning updated_at into v_updated_at;

        if v_updated_at is null then
            return null;
        end if;
    else
        insert into content_entities (id, type, metadata, user_id)
        values (p_annotation_id, 'annotation', p_annotation_metadata, p_user_id)
        on conflict (id) do update set
            metadata = excluded.metadata,
            updated_at = now()
        returning updated_at into v_updated_at;
    end if;

    if v_existing_content_id is not null and v_existing_content_id <> p_annotation_id then
        if p_expected_updated_at is null and p_expected_updated_at_ms is null then
            update content_entities
            set metadata = p_annotation_metadata,
                updated_at = now()
            where id = v_existing_content_id
            returning updated_at into v_updated_at;
        else
            insert into content_entities (id, type, metadata, user_id)
            values (p_annotation_id, 'annotation', p_annotation_metadata, p_user_id)
            on conflict (id) do update set
                metadata = excluded.metadata,
                updated_at = now();
        end if;
    end if;

    insert into user_content_entities (id, user_id, content_id)
    values (p_annotation_id, p_user_id, v_resolved_content_id)
    on conflict do nothing;

    select ul.id
    into v_library_id
    from user_content_entities ul
    where ul.user_id = p_user_id
      and ul.content_id = v_resolved_content_id
    order by ul.created_at asc
    limit 1;
    v_library_id := coalesce(v_library_id, p_annotation_id);

    if p_is_update then
        delete from content_entities_relationships
        where source_id = p_annotation_id;

        delete from user_content_entity_tags
        where user_library_id = v_library_id;
    end if;

    if p_new_selectors is not null
        and jsonb_typeof(p_new_selectors) = 'array'
        and jsonb_array_length(p_new_selectors) > 0 then
        for v_selector in select value from jsonb_array_elements(p_new_selectors)
        loop
            v_selector_id := (v_selector->>'id')::uuid;
            v_target_content_id := (v_selector->>'target_content_id')::uuid;
            v_selector_type := v_selector->'metadata'->>'selector_type';
            v_selector_relationship_type := case
                when v_selector_type in (
                    'transcript_chunk',
                    'text_chunk',
                    'title',
                    'summary',
                    'image_description'
                ) then 'chunks'::public.content_entity_relationship_type
                else 'selector'::public.content_entity_relationship_type
            end;

            insert into content_entities (id, type, metadata, user_id)
            values (
                v_selector_id,
                'selector',
                coalesce(v_selector->'metadata', '{}'::jsonb),
                p_user_id
            )
            on conflict (id) do update set
                metadata = excluded.metadata,
                updated_at = now();

            insert into user_content_entities (id, user_id, content_id)
            values (v_selector_id, p_user_id, v_selector_id)
            on conflict do nothing;

            if v_target_content_id is not null then
                insert into content_entities_relationships (
                    source_id,
                    target_id,
                    relationship_type
                )
                values (
                    v_selector_id,
                    v_target_content_id,
                    v_selector_relationship_type
                )
                on conflict (source_id, target_id, relationship_type) do nothing;
            end if;

            insert into content_entities_relationships (
                source_id,
                target_id,
                relationship_type
            )
            values (p_annotation_id, v_selector_id, 'reference')
            on conflict (source_id, target_id, relationship_type) do nothing;
        end loop;
    end if;

    if p_relationships is not null
        and jsonb_typeof(p_relationships) = 'array'
        and jsonb_array_length(p_relationships) > 0 then
        for v_relationship in select value from jsonb_array_elements(p_relationships)
        loop
            v_relationship_target_content_id :=
                (v_relationship->>'target_content_id')::uuid;
            v_relationship_type :=
                nullif(
                    v_relationship->>'relationship_type',
                    ''
                )::public.content_entity_relationship_type;

            insert into content_entities_relationships (
                source_id,
                target_id,
                relationship_type
            )
            values (
                p_annotation_id,
                v_relationship_target_content_id,
                v_relationship_type
            )
            on conflict (source_id, target_id, relationship_type) do nothing;
        end loop;
    end if;

    foreach v_tag_id in array p_tag_ids
    loop
        insert into user_content_entity_tags (user_library_id, tag_id)
        values (v_library_id, v_tag_id)
        on conflict (user_library_id, tag_id) do nothing;
    end loop;

    return to_char(
        v_updated_at at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
    );
end;
$$;

grant all on function public.save_annotation_with_relationships(
    uuid, uuid, jsonb, jsonb, jsonb, uuid[], boolean, boolean, timestamp with time zone, bigint
) to anon, authenticated, service_role, memex_serverless, memex_workers;

drop function if exists public.set_annotation_private(uuid, boolean);

create function public.set_annotation_private(
    p_annotation_id uuid,
    p_is_private boolean
) returns jsonb
    language plpgsql
    set search_path to 'public'
    as $$
declare
    v_previous_updated_at timestamp with time zone;
    v_updated_at timestamp with time zone;
    v_user_id uuid;
    v_content jsonb;
    v_tag_ids uuid[];
    v_related_content_ids uuid[];
begin
    update public.content_entities ce
    set
        metadata = case
            when p_is_private then
                coalesce(ce.metadata, '{}'::jsonb) || jsonb_build_object('private', true)
            else
                coalesce(ce.metadata, '{}'::jsonb) - 'private'
        end,
        updated_at = now()
    from (
        select id, updated_at
        from public.content_entities
        where id = p_annotation_id
          and type = 'annotation'
        for update
    ) prev
    where ce.id = prev.id
    returning prev.updated_at, ce.updated_at, ce.user_id, ce.metadata -> 'content'
    into v_previous_updated_at, v_updated_at, v_user_id, v_content;

    if not found then
        raise exception 'Annotation not found or not writable: %', p_annotation_id
            using errcode = 'P0002';
    end if;

    select coalesce(
        array_agg(rel.tag_id order by rel.tag_id)
            filter (where rel.confidence is null or rel.confidence >= 3),
        '{}'::uuid[]
    )
    into v_tag_ids
    from public.user_content_entity_tags rel
    where rel.user_id = v_user_id
      and rel.content_entity_id = p_annotation_id;

    select coalesce(
        array_agg(distinct rel.target_id order by rel.target_id),
        '{}'::uuid[]
    )
    into v_related_content_ids
    from public.content_entities_relationships rel
    join public.content_entities target_ce on target_ce.id = rel.target_id
    where rel.source_id = p_annotation_id
      and coalesce(rel.relationship_type::text, 'reference') not in ('reply', 'quote')
      and (
          target_ce.type <> 'selector'
          or coalesce(target_ce.metadata ->> 'selector_type', '') not in (
              'transcript_chunk',
              'text_chunk',
              'title',
              'summary',
              'image_description'
          )
      );

    return jsonb_build_object(
        'previous_updated_at_iso',
        to_char(
            v_previous_updated_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
        ),
        'updated_at_iso',
        to_char(
            v_updated_at at time zone 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
        ),
        'content',
        v_content,
        'tag_ids',
        to_jsonb(v_tag_ids),
        'related_content_ids',
        to_jsonb(v_related_content_ids)
    );
end;
$$;

revoke all on function public.set_annotation_private(uuid, boolean) from public;
grant all on function public.set_annotation_private(uuid, boolean)
    to anon, authenticated, service_role, memex_serverless;
