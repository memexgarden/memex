-- The launcher supplies the same cents/hour JSON to PostgREST and the API.
-- Never use the caller's proposed charge to price a direct library save.
create or replace function memex.hosted_transcription_hour_micros()
returns numeric language plpgsql stable set search_path = pg_catalog as $$
declare
    pricing jsonb := nullif(current_setting('app.settings.transcription_pricing', true), '')::jsonb;
    rate numeric;
    mode text;
begin
    foreach mode in array array['hosted', 'selfHosted'] loop
        rate := (pricing->>mode)::numeric;
        if jsonb_typeof(pricing->mode) is distinct from 'number'
           or rate <> trunc(rate) or rate not between 1 and 1000000 then
            raise exception 'Invalid or missing MEMEX_TRANSCRIPTION_PRICING';
        end if;
    end loop;
    return (pricing->>'hosted')::numeric * 10000;
end;
$$;

CREATE OR REPLACE FUNCTION public.memex_direct_library_save_charge_micros(p_content_entity_id uuid) RETURNS double precision
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
    select coalesce(
        (
            select case
                when entities.type::text in (
                    'annotation',
                    'selector',
                    'chatThread',
                    'youtubeChannel',
                    'substackPublication',
                    'subreddit'
                ) then 0

                when entities.type::text in ('instagram', 'tiktok', 'rumble') then (
                    select greatest(20000, ceil(ceil(sum(
                        case
                            when jsonb_typeof(item->'duration_ms') = 'number' and (item->>'duration_ms')::numeric > 0
                                then (item->>'duration_ms')::numeric / 1000
                            when jsonb_typeof(item->'duration') = 'number'
                                then greatest(0, (item->>'duration')::numeric)
                            else 0
                        end
                    ) / 300) * memex.hosted_transcription_hour_micros() / 12))
                    from jsonb_array_elements(
                        case when jsonb_typeof(entities.metadata->'media') = 'array'
                            then entities.metadata->'media' else '[]'::jsonb end
                    ) as media(item)
                    where item->>'type' = 'video'
                )
                when entities.type::text = 'pdf' then
                    ceil(
                        greatest(
                            case
                                when entities.metadata->>'page_count' ~ '^[0-9]+$'
                                    then (entities.metadata->>'page_count')::numeric
                                else 1
                            end,
                            1
                        ) / 5
                    ) * 10000
                else 10000
            end
            from public.content_entities as entities
            where entities.id = p_content_entity_id
        ),
        10000
    )::double precision;
$_$;
