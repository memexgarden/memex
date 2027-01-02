-- Published documents and the activation history are append-only. A later
-- activation can restore any prior version without rewriting purchases.
create table private.price_catalog (
  version text primary key check (version ~ '^[A-Za-z0-9_-]{1,64}$'),
  rates jsonb not null,
  published_at timestamptz not null default clock_timestamp()
);
insert into private.price_catalog(version,rates) values ('v1', $json$
{
  "saveMicros": {
    "web": 20000,
    "substack": 20000,
    "chatgpt": 20000,
    "claude": 20000,
    "pinterest": 20000,
    "image": 20000,
    "transcribedMedia": 20000,
    "youtube": 20000,
    "youtubeShorts": 20000,
    "instagramProfile": 20000,
    "linkedin": 20000,
    "linkedinProfile": 20000,
    "linkedinCompany": 20000,
    "facebook": 20000,
    "reddit": 20000,
    "twitter": 40000,
    "twitterProfile": 40000
  },
  "contentFetchMicros": {
    "youtube": 10000,
    "youtubeShorts": 10000,
    "rumble": 10000,
    "tiktok": 10000,
    "instagram": 10000,
    "instagramProfile": 10000,
    "linkedin": 10000,
    "linkedinProfile": 10000,
    "linkedinCompany": 10000,
    "facebook": 10000,
    "reddit": 10000,
    "twitter": 20000,
    "twitterProfile": 20000
  },
  "ownKeyMicros": 20000,
  "pdfBlockMicros": 20000,
  "pdfPages": 5,
  "videoMinimumMicros": 20000,
  "transcriptionSeconds": 300,
  "transcriptionCentsPerHour": {
    "hosted": 60,
    "selfHosted": 20
  },
  "premiumCentsPerHour": 70,
  "apiRequestMicros": 0,
  "trialCredits": 100,
  "ai": {
    "serviceMultiplier": 10,
    "minimumMicros": 2,
    "perThousandTokensMicros": 5000
  },
  "plans": {
    "unlimited-subscription-monthly": {
      "amountCents": 1500,
      "credits": 2000
    },
    "unlimited-subscription-quarterly": {
      "amountCents": 3000,
      "credits": 6000
    },
    "unlimited-subscription-yearly": {
      "amountCents": 12000,
      "credits": 24000
    },
    "reader-lifetime-one_time": {
      "amountCents": 45000,
      "credits": 100000
    },
    "lifetime": {
      "amountCents": 45000,
      "credits": 100000
    },
    "self-host-preorder": {
      "amountCents": 15000,
      "credits": 0
    },
    "credit-pack-1000": {
      "amountCents": 1000,
      "credits": 1000,
      "appStoreCents": 1200
    },
    "credit-pack-2625": {
      "amountCents": 2500,
      "credits": 2625,
      "appStoreCents": 3000
    },
    "credit-pack-5500": {
      "amountCents": 5000,
      "credits": 5500,
      "appStoreCents": 6000
    },
    "credit-pack-12500": {
      "amountCents": 10000,
      "credits": 12500,
      "appStoreCents": 12000
    }
  }
}
$json$);

create table private.price_activation (
  id bigint generated always as identity primary key,
  user_id uuid references memex_auth."user"(id) on delete cascade,
  version text references private.price_catalog(version),
  effective_at timestamptz not null default clock_timestamp(),
  check (user_id is not null or version is not null)
);
create index on private.price_activation (user_id,effective_at desc,id desc);
insert into private.price_activation(version,effective_at) values ('v1','-infinity');

create table private.usage_debits (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  version text not null references private.price_catalog(version),
  amount_micros bigint not null check (amount_micros > 0),
  charged_at timestamptz not null default clock_timestamp()
);
create index on private.usage_debits(user_id,charged_at);
revoke all on private.price_catalog, private.price_activation, private.usage_debits
  from public, anon, authenticated, service_role;

-- v1 defines the required keys and which charges may be zero.
create function private.validate_price_fields(template jsonb, candidate jsonb)
returns void language plpgsql set search_path = pg_catalog as $$
declare field record;
begin
  if jsonb_typeof(candidate) is distinct from jsonb_typeof(template) then
    raise exception 'Missing or invalid pricing field';
  elsif jsonb_typeof(template) = 'object' then
    if (select count(*) from jsonb_object_keys(candidate)) <>
       (select count(*) from jsonb_object_keys(template)) then
      raise exception 'Unexpected or missing pricing fields';
    end if;
    for field in select * from jsonb_each(template) loop
      perform private.validate_price_fields(field.value,candidate->field.key);
    end loop;
  elsif candidate::numeric <> trunc(candidate::numeric)
      or candidate::numeric not between (case when template::numeric = 0 then 0 else 1 end) and 100000000 then
    raise exception 'Invalid pricing amount';
  end if;
end $$;

create function private.check_price_catalog() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op <> 'INSERT' then raise exception 'Published prices are immutable'; end if;
  perform private.validate_price_fields((select rates from private.price_catalog where version='v1'),new.rates);
  if 3600 % (new.rates->>'transcriptionSeconds')::int <> 0 or
     (new.rates#>>'{ai,minimumMicros}')::int < 2 or
     (new.rates#>>'{transcriptionCentsPerHour,hosted}')::int > 1000000 or
     (new.rates#>>'{transcriptionCentsPerHour,selfHosted}')::int > 1000000 then
    raise exception 'Invalid billing interval or rate';
  end if;
  return new;
end $$;
create trigger validate_price_catalog before insert or update or delete on private.price_catalog
for each row execute function private.check_price_catalog();

create function public.memex_price_catalog(p_user_id uuid default null, p_version text default null)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('version', version, 'rates', rates)
  from private.price_catalog where version = coalesce(p_version,
    (select version from private.price_activation
     where user_id=p_user_id and effective_at <= statement_timestamp()
     order by effective_at desc,id desc limit 1),
    (select version from private.price_activation
     where user_id is null and effective_at <= statement_timestamp()
     order by effective_at desc,id desc limit 1))
$$;
revoke all on function public.memex_price_catalog(uuid,text) from public,anon,authenticated;
grant execute on function public.memex_price_catalog(uuid,text) to service_role,memex_always_on,memex_serverless,memex_workers;

create function private.library_price(entity_id uuid, account_id uuid)
returns double precision language sql stable security definer set search_path = pg_catalog as $$
  with catalog as (select public.memex_price_catalog(account_id)->'rates' as rates)
  select case
    when e.type::text in ('instagram','tiktok','rumble') then
      greatest((rates->>'videoMinimumMicros')::numeric,
        ceil(ceil((select sum(case
          when jsonb_typeof(item->'duration_ms')='number' and (item->>'duration_ms')::numeric>0
            then (item->>'duration_ms')::numeric/1000
          when jsonb_typeof(item->'duration')='number' then greatest(0,(item->>'duration')::numeric)
          else 0 end)
          from jsonb_array_elements(case when jsonb_typeof(e.metadata->'media')='array'
            then e.metadata->'media' else '[]'::jsonb end) media(item)
          where item->>'type'='video') / (rates->>'transcriptionSeconds')::numeric)
          * (rates#>>'{transcriptionCentsPerHour,hosted}')::numeric * 10000
          * (rates->>'transcriptionSeconds')::numeric / 3600))
    when e.type::text='pdf' then
      ceil(greatest(1,case when e.metadata->>'page_count' ~ '^[0-9]+$'
        then (e.metadata->>'page_count')::numeric else 1 end) / (rates->>'pdfPages')::numeric)
        * (rates->>'pdfBlockMicros')::numeric
    else coalesce((rates->'saveMicros'->>e.type::text)::numeric,0)
    end
  from public.content_entities e cross join catalog where e.id=entity_id
$$;

create or replace function public.memex_direct_library_save_charge_micros(p_content_entity_id uuid)
returns double precision language sql stable security definer set search_path = pg_catalog as $$
  select private.library_price(p_content_entity_id,memex.request_user_id())
$$;
drop function memex.hosted_transcription_hour_micros();

CREATE OR REPLACE FUNCTION public.memex_save_user_library_entry(p_user_id uuid, p_content_entity_id uuid, p_user_library_id uuid, p_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_skip_daily_save_quota boolean DEFAULT false, p_charge_micros double precision DEFAULT NULL::double precision) RETURNS TABLE(library_id uuid, is_new boolean, insufficient_usage_balance boolean)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth'
    AS $$
declare
    v_is_service_role boolean := coalesce(memex.request_role(), '') = 'service_role';
    v_charge_micros double precision := 0;
    v_entitlements jsonb;
    v_balance_micros double precision := 0;
    v_library_id uuid;
    v_inserted_id uuid;
    v_charge_succeeded boolean;
begin
    if p_user_id is null
        or p_content_entity_id is null
        or p_user_library_id is null then
        raise exception 'User, content entity, and library IDs are required';
    end if;

    if memex.request_user_id() is not null and memex.request_user_id() <> p_user_id then
        raise exception 'Cannot save a library entry for another user';
    end if;
    if memex.request_user_id() is null and not v_is_service_role then
        raise exception 'Authentication required';
    end if;

    -- A caller-controlled save payload must never set its own price.
    if p_charge_micros is not null and not v_is_service_role then
        raise exception 'Only internal services can set the library save charge';
    end if;

    select entries.id
    into v_library_id
    from public.user_content_entities as entries
    where entries.user_id = p_user_id
        and entries.content_id = p_content_entity_id;

    if v_library_id is not null then
        return query select v_library_id, false, false;
        return;
    end if;

    -- Demo content every account can add for free.
    if p_content_entity_id = any (
        array[
            '0f31ca5d-9734-5273-ac4a-090d208e45dd'::uuid,
            '2e662ff2-5b94-5e7c-b3c7-9e7823d2cd49'::uuid,
            '8c1c50bc-9c32-5105-9782-fbde8d0db227'::uuid,
            '76ee3b20-4d94-450c-8690-219ddb3439a5'::uuid,
            'a3a1b837-400e-4398-80ee-f0ade9681438'::uuid,
            'c9b5c3e1-848b-5f98-9b6d-745d6e33ac79'::uuid,
            '74b0e7df-d2a7-51c4-8ed3-cb66f2b47f0f'::uuid,
            'aa8974e1-936a-5f44-a8f3-c4b5c9df5dc8'::uuid,
            '33d14705-454c-4fa6-8884-1b6bd70cd77b'::uuid,
            '386c93c2-f1f3-4acd-87b9-c3ef8d836606'::uuid,
            '18b02941-4403-4fae-bba1-3c1784fd491d'::uuid
        ]
    ) then
        v_charge_micros := 0;
    elsif v_is_service_role then
        v_charge_micros := greatest(coalesce(p_charge_micros, 0), 0);
        if v_charge_micros > 0 and exists (
            select 1 from public.content_entities
            where id = p_content_entity_id and type::text in ('instagram', 'tiktok', 'rumble')
        ) then
            v_charge_micros := private.library_price(p_content_entity_id,p_user_id);
        end if;

    else
        v_charge_micros := private.library_price(p_content_entity_id,p_user_id);
    end if;

    if v_charge_micros > 0 then
        -- Holding the profile lock until commit keeps the balance check, the
        -- insert, and the debit below consistent across concurrent saves.
        select
            case
                when profiles.entitlements is not null
                    and jsonb_typeof(profiles.entitlements) = 'object'
                    then profiles.entitlements
                else '{}'::jsonb
            end
        into v_entitlements
        from public.user_profiles as profiles
        where profiles.id = p_user_id
        for update;

        if not found then
            raise exception 'User profile is unavailable';
        end if;

        v_balance_micros :=
            greatest(
                coalesce(
                    nullif(v_entitlements->>'usageBalancePaygMicros', '')::double precision,
                    0
                ),
                0
            )
            + greatest(
                coalesce(
                    nullif(v_entitlements->>'usageBalanceSubscriptionMicros', '')::double precision,
                    0
                ),
                0
            );

        if (v_balance_micros + 1) < v_charge_micros then
            return query select null::uuid, false, true;
            return;
        end if;
    end if;

    perform pg_advisory_xact_lock(hashtextextended('memex:library-rollups:' || p_user_id::text, 0));
    insert into public.user_content_entities (
        id,
        user_id,
        content_id,
        created_at
    )
    values (
        p_user_library_id,
        p_user_id,
        p_content_entity_id,
        coalesce(p_created_at, now())
    )
    on conflict do nothing
    returning id into v_inserted_id;

    if v_inserted_id is null then
        select entries.id
        into v_library_id
        from public.user_content_entities as entries
        where entries.user_id = p_user_id
            and entries.content_id = p_content_entity_id;

        if v_library_id is null then
            raise exception 'User library ID conflicts with another entry';
        end if;

        return query select v_library_id, false, false;
        return;
    end if;

    if v_charge_micros > 0 then
        select consumed.success
        into v_charge_succeeded
        from public.memex_consume_user_usage_balance(
            p_user_id,
            v_charge_micros,
            null
        ) as consumed;

        if v_charge_succeeded is not true then
            raise exception 'Could not charge usage balance for library save';
        end if;
    end if;

    perform public.sync_user_named_entities_for_content(p_user_id, p_content_entity_id);
    return query select v_inserted_id, true, false;
end;
$$;

-- Keep the quoted version for jobs that finish after a price change.
create function public.memex_consume_priced_usage(p_user_id uuid, p_usage_micros double precision,
  p_updated_at_ms bigint, p_version text)
returns table(success boolean, reason text, usage_balance_payg_micros double precision,
  usage_balance_subscription_micros double precision)
language plpgsql security definer set search_path=pg_catalog as $$
begin
  perform set_config('memex.price_version',p_version,true);
  return query select * from public.memex_consume_user_usage_balance(p_user_id,p_usage_micros,p_updated_at_ms);
  perform set_config('memex.price_version','',true);
end $$;
revoke all on function public.memex_consume_priced_usage(uuid,double precision,bigint,text) from public,anon,authenticated;
grant execute on function public.memex_consume_priced_usage(uuid,double precision,bigint,text)
  to service_role,memex_always_on,memex_serverless,memex_workers;
