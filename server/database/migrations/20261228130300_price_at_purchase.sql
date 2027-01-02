-- The catalog migration supersedes the temporary launcher setting introduced
-- by 20261227220000. PostgreSQL owns all rates, including transcription.
-- A delayed App Store receipt belongs to the offer in force at purchase.
create function public.memex_purchase_catalog(p_user_id uuid, p_purchased_at_ms bigint)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  with purchase as (select to_timestamp(p_purchased_at_ms / 1000.0) as purchased_at)
  select public.memex_price_catalog(p_user_id, coalesce(
    (select version from private.price_activation, purchase
      where user_id=p_user_id and effective_at <= purchased_at
      order by effective_at desc, id desc limit 1),
    (select version from private.price_activation, purchase
      where user_id is null and effective_at <= purchased_at
      order by effective_at desc, id desc limit 1)))
$$;
revoke all on function public.memex_purchase_catalog(uuid,bigint) from public,anon,authenticated;
grant execute on function public.memex_purchase_catalog(uuid,bigint)
  to service_role,memex_always_on,memex_serverless,memex_workers;

-- Service quotes can precede the insert by a network request or an upload.
-- Preserve the quote on the debit and retain the original RPC for clients.
create function public.memex_save_priced_library_entry(
  p_user_id uuid, p_content_entity_id uuid, p_user_library_id uuid,
  p_created_at timestamptz, p_charge_micros double precision, p_price_version text
) returns table(library_id uuid, is_new boolean, insufficient_usage_balance boolean)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  previous_version text := current_setting('memex.price_version',true);
begin
  if p_price_version is null or not exists (
    select 1 from private.price_catalog where version=p_price_version
  ) then raise exception 'Missing quoted price version'; end if;
  perform set_config('memex.price_version',p_price_version,true);
  return query select * from public.memex_save_user_library_entry(
    p_user_id,p_content_entity_id,p_user_library_id,p_created_at,false,p_charge_micros);
  perform set_config('memex.price_version',coalesce(previous_version,''),true);
end
$$;
revoke all on function public.memex_save_priced_library_entry(uuid,uuid,uuid,timestamptz,double precision,text)
  from public,anon,authenticated;
grant execute on function public.memex_save_priced_library_entry(uuid,uuid,uuid,timestamptz,double precision,text)
  to service_role,memex_always_on,memex_serverless,memex_workers;
