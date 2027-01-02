-- Content that changes while the search queue works on it goes back to the
-- queue. It keeps its due time, so the next claim does not wait as after a
-- failure. After a write that claim must index all of the content again: the
-- write can be incomplete, and it can bring back a passage that a newer index
-- run removed.

create function public.release_qdrant_search_sync(p_claim_id uuid) returns void
    language sql security definer
    set search_path to 'public'
    as $$
    update public.qdrant_search_sync_queue
    set indexed_revision = case
            when write_started then
                least(indexed_revision, coalesce(content_revision, revision) - 1)
            else indexed_revision
        end,
        claim_id = null,
        claim_revision = null,
        claimed_at = null,
        write_started = false
    where claim_id = p_claim_id;
$$;

revoke all on function public.release_qdrant_search_sync(uuid)
    from public, anon, authenticated;
grant execute on function public.release_qdrant_search_sync(uuid)
    to service_role, memex_workers;

-- Another writer can mark the revision as indexed between two reads of a long
-- page. Only a full sync reads on after a passage, so such a read stays full.
-- Otherwise it gives no passages, and the queue removes the points of the rest.
-- The function is otherwise the same as before.

create or replace function public.get_qdrant_search_sync_source_v2(p_claim_id uuid, p_after uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 64) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    with claimed as (
        select
            q.content_id,
            q.claim_revision,
            (
                p_after is not null
                or q.indexed_revision = 0
                or q.content_revision is null
                or q.content_revision > q.indexed_revision
                or not public.qdrant_search_content_in_scope(q.content_id)
            ) as needs_full_sync,
            public.qdrant_search_content_user_ids(q.content_id) as user_ids
        from public.qdrant_search_sync_queue q
        where q.claim_id = p_claim_id
          and q.claim_revision = q.revision
    )
    select jsonb_build_object(
        'content_id', c.content_id,
        'revision', c.claim_revision,
        'sync_mode', case when c.needs_full_sync then 'full' else 'payload_only' end,
        'user_ids', to_jsonb(c.user_ids),
        'chunks', case
            when not c.needs_full_sync then '[]'::jsonb
            else coalesce((
                select jsonb_agg(jsonb_build_object(
                    'id', chunk.id,
                    'text', chunk.text,
                    'dense', null,
                    'payload', jsonb_build_object(
                        'content_id', chunk.content_entity_id,
                        'chunk_type', chunk.chunk_type,
                        'revision', c.claim_revision,
                        'user_ids', to_jsonb(c.user_ids)
                    )
                ) order by chunk.id)
                from (
                    select ch.id, ch.content_entity_id, ch.chunk_type, ch_text.text
                    from public.content_search_chunks ch
                    cross join lateral (select public.chunk_text(ch) as text) ch_text
                    where ch.content_entity_id = c.content_id
                      and ch.strategy_key = 'canonical-chunks'
                      and ch.strategy_version = 1
                      and ch_text.text ~ '[^[:space:]]'
                      and (p_after is null or ch.id > p_after)
                    order by ch.id
                    limit greatest(1, least(p_limit, 256)) + 1
                ) chunk
                where public.qdrant_search_content_in_scope(c.content_id)
            ), '[]'::jsonb)
        end
    )
    from claimed c;
$$;
