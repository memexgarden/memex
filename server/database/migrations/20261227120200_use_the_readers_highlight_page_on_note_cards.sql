create or replace function public.memex_library_browse_references(p_user_id uuid, p_page_ids uuid[], p_include_notes jsonb) RETURNS TABLE(result_id uuid, reference_relationships jsonb, referenced_entity_payloads jsonb)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
    with roots as materialized (
        select ce.id, ce.type, ce.metadata from public.content_entities ce where ce.id = any(p_page_ids)
    ), links as materialized (
        select root.id as owner_id, ids.target_id
        from roots root cross join lateral public.memex_browse_reference_ids(root.id, root.type::text, root.metadata) ids
        where ids.target_id is not null
    ), selector_links as materialized (
        select s.id, r.target_id
        from public.content_entities s
        cross join lateral memex.selector_page(p_user_id, s.id, false, '{}'::uuid[]) r
        where s.type = 'selector' and s.id in (select target_id from links)
    ), targets as materialized (
        select ce.* from public.content_entities ce
        where ce.id in (select target_id from links union select target_id from selector_links)
          and not (ce.type = 'selector' and ce.metadata->>'selector_type' = 'text_chunk')
          and (ce.id = any(p_page_ids) or ce.user_id = p_user_id
               or ce.id in (select target_id from selector_links)
               or ((ce.user_id is null or ce.type in ('twitter','linkedin')) and ce.type <> 'selector'
                   and coalesce(ce.metadata->>'private','false') <> 'true'
                   and coalesce(ce.metadata->>'public_web_scope','') <> 'user-scoped-web')
               or exists (select 1 from public.user_content_entities saved where saved.user_id = p_user_id and saved.content_id = ce.id)
               or (ce.type = 'selector' and exists (
                   select 1 from public.content_entities_relationships r
                   join public.user_content_entities saved on saved.content_id = r.target_id and saved.user_id = p_user_id
                   where r.source_id = ce.id and (r.relationship_type = 'selector' or r.relationship_type is null)
               )))
    ), target_cards as materialized (
        select t.id, public.memex_compose_recent_content_entity_payload(
            t.id,t.id,t.type::text,coalesce(t.user_id,p_user_id),t.external_id,t.created_at,t.updated_at,
            case when t.type = 'selector' then t.metadata - 'target_id' - 'target_entity'
                 else t.metadata end,'{}'::uuid[]) as card from targets t
    ), direct as (
        select l.owner_id, jsonb_agg(jsonb_build_object('sourceId', l.owner_id, 'targetId', t.id,
                   'relationshipType', 'reference') order by rel.created_at, t.id) as relationships,
               jsonb_agg(t.card || case when parent.id is not null then
                   jsonb_build_object('target_id',parent.id,'target_entity',parent.card)
                   else '{}'::jsonb end order by rel.created_at, t.id) as entities
        from links l join target_cards t on t.id = l.target_id
        left join public.content_entities_relationships rel on rel.source_id = l.owner_id
            and rel.target_id = t.id and rel.relationship_type = 'reference'
        left join selector_links selector on selector.id = t.id
        left join target_cards parent on parent.id = selector.target_id
        group by l.owner_id
    )
    select root.id,
           coalesce(d.relationships,'[]') || coalesce(notes.reference_relationships,'[]'),
           coalesce(d.entities,'[]') || coalesce(notes.referenced_entity_payloads,'[]')
    from roots root left join direct d on d.owner_id = root.id
    left join lateral (
        -- "offset 0" makes this test run first, so that no note is read for a
        -- request without notes.
        select n.*
        from (
            select p_include_notes as include_notes
            where p_include_notes = 'true'::jsonb or p_include_notes @> '{"personal":true}'::jsonb
                  or p_include_notes @> '{"social":true}'::jsonb
            offset 0
        ) requested
        cross join lateral public.memex_search_result_note_references(
            p_user_id, root.id, requested.include_notes
        ) n
    ) notes on true;
$$;

-- A note author can see a different copy of the page from the person
-- reading the note. Resolve the highlight in the reader's library.
create or replace function public.get_annotation_relationship_context(p_annotation_ids uuid[]) RETURNS TABLE(source_annotation_id uuid, source_payload jsonb, referenced_content_id uuid, referenced_payload jsonb, relationship_type text, referenced_visibility text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
    v_requester_user_id uuid := memex.request_user_id();
begin
    if v_requester_user_id is null then
        raise exception 'Authentication required'
            using errcode = '42501';
    end if;

    return query
    with accessible_shared_resources as (
        select shared_resource.*
        from public.shared_resources shared_resource
        where shared_resource.owner_user_id = v_requester_user_id
           or exists (
                select 1
                from public.shared_resource_grants requester_grant
                where requester_grant.shared_resource_id = shared_resource.id
                  and requester_grant.grantee_user_id = v_requester_user_id
                  and requester_grant.revoked_at is null
           )
    ),
    visible_authors as (
        select v_requester_user_id as user_id
        union
        select shared_resource.owner_user_id
        from accessible_shared_resources shared_resource
        where shared_resource.resource_type::text in ('library_entry', 'view')
        union
        select writer_grant.grantee_user_id
        from accessible_shared_resources shared_resource
        join public.shared_resource_grants writer_grant
          on writer_grant.shared_resource_id = shared_resource.id
        where shared_resource.resource_type::text in ('library_entry', 'view')
          and writer_grant.role::text = 'writer'
          and writer_grant.revoked_at is null
    ),
    requested_annotations as (
        select distinct annotation.id, annotation.user_id
        from public.content_entities annotation
        where annotation.id = any(coalesce(p_annotation_ids, '{}'::uuid[]))
          and annotation.type = 'annotation'
          and annotation.user_id in (select user_id from visible_authors)
          and (
              coalesce(annotation.metadata->>'private', 'false') <> 'true'
              or annotation.user_id = v_requester_user_id
          )
    ),
    visible_requested_annotations as (
        select
            requested.id,
            requested.user_id,
            public.memex_build_content_entity_payload(
                requested.user_id,
                requested.id,
                requested.id
            ) as payload
        from requested_annotations requested
    ),
    reply_references as (
        select distinct
            parent.id as source_annotation_id,
            parent.payload as source_payload,
            reply.id as referenced_content_id,
            case
                when coalesce(reply.metadata->>'private', 'false') = 'true'
                 and reply.user_id <> v_requester_user_id
                    then null::jsonb
                else public.memex_build_content_entity_payload(
                    reply.user_id,
                    reply.id,
                    reply.id
                )
            end as referenced_payload,
            'reply'::text as relationship_type,
            case
                when coalesce(reply.metadata->>'private', 'false') = 'true'
                 and reply.user_id <> v_requester_user_id
                    then 'private'::text
                else null::text
            end as referenced_visibility
        from visible_requested_annotations parent
        join public.content_entities_relationships relationship
          on relationship.target_id = parent.id
         and relationship.relationship_type::text = 'reply'
        join public.content_entities reply
          on reply.id = relationship.source_id
         and reply.type = 'annotation'
    ),
    quote_references as (
        select distinct
            parent.id as source_annotation_id,
            parent.payload as source_payload,
            quote.id as referenced_content_id,
            case
                when coalesce(quote.metadata->>'private', 'false') = 'true'
                 and quote.user_id <> v_requester_user_id
                    then null::jsonb
                else public.memex_build_content_entity_payload(
                    quote.user_id,
                    quote.id,
                    quote.id
                )
            end as referenced_payload,
            'quote'::text as relationship_type,
            case
                when coalesce(quote.metadata->>'private', 'false') = 'true'
                 and quote.user_id <> v_requester_user_id
                    then 'private'::text
                else null::text
            end as referenced_visibility
        from visible_requested_annotations parent
        join public.content_entities_relationships relationship
          on relationship.target_id = parent.id
         and coalesce(relationship.relationship_type::text, 'reference') =
             'reference'
        join public.content_entities quote
          on quote.id = relationship.source_id
         and quote.type = 'annotation'
    ),
    visible_related_sources as (
        select
            related.referenced_content_id as id,
            related_entity.user_id,
            related.referenced_payload as payload
        from (
            select *
            from reply_references
            union all
            select *
            from quote_references
        ) related
        join public.content_entities related_entity
          on related_entity.id = related.referenced_content_id
        where related.referenced_visibility is distinct from 'private'
    ),
    visible_sources as (
        select id, user_id, payload
        from visible_requested_annotations
        union
        select id, user_id, payload
        from visible_related_sources
    ),
    outgoing_references as (
        select
            source.id as source_annotation_id,
            source.payload as source_payload,
            target.id as referenced_content_id,
            case
                when target.type = 'annotation'
                 and coalesce(target.metadata->>'private', 'false') = 'true'
                 and target.user_id <> v_requester_user_id
                    then null::jsonb
                else public.memex_build_content_entity_payload(
                    case when target.type = 'selector' then v_requester_user_id
                         else coalesce(target.user_id, source.user_id) end,
                    target.id,
                    case
                        when target.type = 'annotation' then target.id
                        else null
                    end
                )
            end as referenced_payload,
            relationship.relationship_type::text as relationship_type,
            case
                when target.type = 'annotation'
                 and coalesce(target.metadata->>'private', 'false') = 'true'
                 and target.user_id <> v_requester_user_id
                    then 'private'::text
                else null::text
            end as referenced_visibility
        from visible_sources source
        join public.content_entities_relationships relationship
          on relationship.source_id = source.id
        join public.content_entities target
          on target.id = relationship.target_id
        where coalesce(relationship.relationship_type::text, 'reference') =
            'reference'
    )
    select
        source.id as source_annotation_id,
        source.payload as source_payload,
        null::uuid as referenced_content_id,
        null::jsonb as referenced_payload,
        null::text as relationship_type,
        null::text as referenced_visibility
    from visible_requested_annotations source

    union all

    select
        reply.source_annotation_id,
        reply.source_payload,
        reply.referenced_content_id,
        reply.referenced_payload,
        reply.relationship_type,
        reply.referenced_visibility
    from reply_references reply

    union all

    select
        quote.source_annotation_id,
        quote.source_payload,
        quote.referenced_content_id,
        quote.referenced_payload,
        quote.relationship_type,
        quote.referenced_visibility
    from quote_references quote

    union all

    select
        outgoing.source_annotation_id,
        outgoing.source_payload,
        outgoing.referenced_content_id,
        outgoing.referenced_payload,
        outgoing.relationship_type,
        outgoing.referenced_visibility
    from outgoing_references outgoing
    order by source_annotation_id, relationship_type nulls first, referenced_content_id;
end;
$$;
