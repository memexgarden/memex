-- Atomic revision checks for annotation saves, strictly monotonic updated_at
-- bumps, and server revision return values for annotation privacy updates.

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
            coalesce(old.updated_at + interval '1 microsecond', now())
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
) returns boolean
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
begin
    if p_require_absent then
        insert into content_entities (id, type, metadata, user_id)
        values (p_annotation_id, 'annotation', p_annotation_metadata, p_user_id)
        on conflict (id) do nothing;

        if not found then
            return false;
        end if;
    elsif p_expected_updated_at is not null then
        update content_entities
        set metadata = p_annotation_metadata,
            updated_at = now()
        where id = p_annotation_id
          and type = 'annotation'
          and user_id = p_user_id
          and updated_at = p_expected_updated_at;

        if not found then
            return false;
        end if;
    elsif p_expected_updated_at_ms is not null then
        update content_entities
        set metadata = p_annotation_metadata,
            updated_at = now()
        where id = p_annotation_id
          and type = 'annotation'
          and user_id = p_user_id
          and (
              (extract(epoch from updated_at) * 1000)::bigint = p_expected_updated_at_ms
              or (
                  updated_at >= to_timestamp(p_expected_updated_at_ms::double precision / 1000.0)
                  and updated_at < to_timestamp((p_expected_updated_at_ms + 1)::double precision / 1000.0)
              )
          );

        if not found then
            return false;
        end if;
    else
        insert into content_entities (id, type, metadata, user_id)
        values (p_annotation_id, 'annotation', p_annotation_metadata, p_user_id)
        on conflict (id) do update set
            metadata = excluded.metadata,
            updated_at = now();
    end if;

    insert into user_content_entities (id, user_id, content_id)
    values (p_annotation_id, p_user_id, p_annotation_id)
    on conflict do nothing;

    select ul.id
    into v_library_id
    from user_content_entities ul
    where ul.user_id = p_user_id
      and ul.content_id = p_annotation_id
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

    return true;
end;
$$;

grant all on function public.save_annotation_with_relationships(
    uuid, uuid, jsonb, jsonb, jsonb, uuid[], boolean, boolean, timestamp with time zone, bigint
) to anon, authenticated, service_role, memex_serverless, memex_workers;

drop function if exists public.set_annotation_private(uuid, boolean);

create function public.set_annotation_private(
    p_annotation_id uuid,
    p_is_private boolean
) returns text
    language plpgsql
    set search_path to 'public'
    as $$
declare
    v_updated_at timestamp with time zone;
begin
    update public.content_entities
    set
        metadata = case
            when p_is_private then
                coalesce(metadata, '{}'::jsonb) || jsonb_build_object('private', true)
            else
                coalesce(metadata, '{}'::jsonb) - 'private'
        end,
        updated_at = now()
    where id = p_annotation_id
      and type = 'annotation'
    returning updated_at into v_updated_at;

    if not found then
        raise exception 'Annotation not found or not writable: %', p_annotation_id
            using errcode = 'P0002';
    end if;

    return to_char(
        v_updated_at at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
    );
end;
$$;

revoke all on function public.set_annotation_private(uuid, boolean) from public;
grant all on function public.set_annotation_private(uuid, boolean)
    to anon, authenticated, service_role, memex_serverless;
