-- Stores a transcript and debits its price in one transaction. A worker that
-- is killed between two separate requests would make the next run pay again.
-- The reason of the debit is returned: the provider has already been paid, so
-- the transcript is kept also when the user cannot pay all of it.
create function public.memex_store_charged_transcript(
  p_content_entity_id uuid, p_media_index integer, p_media_patch jsonb,
  p_user_id uuid, p_usage_micros double precision, p_price_version text,
  p_updated_at_ms bigint
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_entry jsonb;
  v_debit record;
begin
  -- The debit sets a short lock timeout, so the entry is locked and stored first.
  select metadata -> 'media' -> p_media_index into v_entry
    from public.content_entities where id = p_content_entity_id for update;

  -- A request whose answer was lost is sent again. The same rule as
  -- mediaEntryHasStoredTranscript.
  if jsonb_path_exists(
       v_entry,
       'strict $.transcript_ref ? (@.path.type() == "string"
         && @.sha256.type() == "string" && @.bytes.type() == "number"
         && @.languages.type() == "array" && @.languages.size() > 0)',
       '{}', true
     ) or jsonb_path_exists(
       v_entry,
       'strict $.transcript.* ? (@.type() == "array" && @.size() > 0)',
       '{}', true
     ) then
    return 'already_stored';
  end if;

  perform public.patch_content_entity_media_entry(
    p_content_entity_id, p_media_index, p_media_patch);

  select * into v_debit from public.memex_consume_priced_usage(
    p_user_id, p_usage_micros, p_updated_at_ms, p_price_version);
  if v_debit.reason = 'insufficient_usage_balance'
     and v_debit.usage_balance_payg_micros
       + v_debit.usage_balance_subscription_micros > 0 then
    select * into v_debit from public.memex_consume_priced_usage(
      p_user_id,
      v_debit.usage_balance_payg_micros
        + v_debit.usage_balance_subscription_micros,
      p_updated_at_ms, p_price_version);
  end if;
  return v_debit.reason;
end
$$;
revoke all on function public.memex_store_charged_transcript(uuid,integer,jsonb,uuid,double precision,text,bigint)
  from public,anon,authenticated;
grant execute on function public.memex_store_charged_transcript(uuid,integer,jsonb,uuid,double precision,text,bigint)
  to service_role,memex_always_on,memex_serverless,memex_workers;
