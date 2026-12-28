-- Let direct-PG search roles read accessible content tags, social backlinks,
-- and search chunk texts (including context-only chunks resolved via their
-- primary anchor selector) without routing through PostgREST.
--
-- Chunk text reads go through a service_role-gated SECURITY DEFINER function
-- instead of a table-wide SELECT grant on content_search_chunks so memex_core_pg
-- keeps only its existing three-column idle-check privilege and permissive policy.

GRANT EXECUTE ON FUNCTION public.get_accessible_content_entity_tags(uuid, uuid[], uuid[])
    TO memex_always_on_pg, memex_serverless_pg, memex_core_pg;

GRANT EXECUTE ON FUNCTION public.memex_search_social_backlinks(uuid, uuid[])
    TO memex_always_on_pg, memex_serverless_pg, memex_core_pg;

CREATE FUNCTION public.memex_search_chunk_texts(p_chunk_ids uuid[])
RETURNS TABLE (id uuid, text text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
    IF memex.request_role() IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
    END IF;

    RETURN QUERY
    SELECT csc.id, public.chunk_text(csc) AS text
    FROM public.content_search_chunks csc
    WHERE csc.id = ANY(p_chunk_ids);
END;
$$;

ALTER FUNCTION public.memex_search_chunk_texts(uuid[]) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.memex_search_chunk_texts(uuid[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.memex_search_chunk_texts(uuid[])
    TO service_role, memex_always_on_pg, memex_serverless_pg, memex_core_pg;
