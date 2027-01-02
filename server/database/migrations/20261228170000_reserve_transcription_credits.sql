-- Holds the price of a transcription while the provider works. The balance
-- keeps its value and other debits cannot spend the held part. The server
-- holds the key `usage-reservation:<id>` with its work ownership lock for as
-- long. Postgres frees the lock when the server stops, and the credits with it.
create table private.usage_reservations (
  id uuid primary key,
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  amount_micros double precision not null check (amount_micros > 0),
  created_at timestamptz not null default now(),
  -- A balance check found no lock, so other requests could spend the credits.
  ended boolean not null default false
);
create index on private.usage_reservations(user_id);
revoke all on private.usage_reservations
  from public, anon, authenticated, service_role;

-- Reads the lock list and takes no lock: a check that took the lock could get
-- in the way of the server that takes its own lock back.
create function private.usage_reservation_is_held(p_reservation_id uuid)
returns boolean language sql volatile set search_path = pg_catalog as $$
  select exists (
    select 1
      from pg_locks,
           hashtextextended('usage-reservation:' || p_reservation_id::text, 0) as key
     where locktype = 'advisory' and granted and objsubid = 1
       and database = (select oid from pg_database where datname = current_database())
       and classid = ((key >> 32) & 4294967295)::oid
       and objid = (key & 4294967295)::oid
  )
$$;

-- The caller locks the profile first. When this finds a hold without its lock,
-- the hold ends for good, because the caller can spend its credits now. A lock
-- that is back before anything looked changes nothing. The transcription of an
-- ended hold is still stored, and debits what is left.
create function private.held_usage_micros(p_user_id uuid)
returns double precision language sql volatile set search_path = pg_catalog as $$
  update private.usage_reservations set ended = true
   where user_id = p_user_id and not ended
     and not private.usage_reservation_is_held(id);
  select coalesce(sum(amount_micros), 0)::double precision
    from private.usage_reservations
   where user_id = p_user_id and not ended
$$;

-- A balance can be a fraction of a micro short, so a debit may round one micro
-- up. It may not do that at the cost of held credits.
create function private.can_spend_usage(
  p_balance_micros double precision, p_held_micros double precision,
  p_usage_micros double precision
) returns boolean language sql immutable set search_path = pg_catalog as $$
  select p_usage_micros <= p_balance_micros - p_held_micros
    + case when p_held_micros > 0 then 0 else 1 end
$$;
revoke all on function
  private.usage_reservation_is_held(uuid),
  private.held_usage_micros(uuid),
  private.can_spend_usage(double precision,double precision,double precision)
  from public, anon, authenticated, service_role;

-- Every debit goes through this function, so the holds are enforced here.
CREATE OR REPLACE FUNCTION public.memex_consume_user_usage_balance(p_user_id uuid, p_usage_micros double precision, p_updated_at_ms bigint) RETURNS TABLE(success boolean, reason text, usage_balance_payg_micros double precision, usage_balance_subscription_micros double precision)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
    AS $$
declare
    v_profile public.user_profiles%rowtype;
    v_entitlements jsonb;
    v_current_payg double precision := 0;
    v_current_subscription double precision := 0;
    v_held double precision := 0;
    v_remaining_payg double precision := 0;
    v_remaining_subscription double precision := 0;
    v_updated_at_ms bigint := coalesce(
        p_updated_at_ms,
        floor(extract(epoch from now()) * 1000)::bigint
    );
    v_attempt integer := 0;
    v_max_attempts constant integer := 4;
    v_lock_timeout_ms constant integer := 150;
begin
    loop
        v_attempt := v_attempt + 1;

        begin
            perform set_config(
                'lock_timeout',
                format('%sms', v_lock_timeout_ms),
                true
            );

            select *
            into v_profile
            from public.user_profiles
            where id = p_user_id
            for update;

            if not found then
                return query
                select false, 'missing_profile', 0::double precision, 0::double precision;
                return;
            end if;

            if v_profile.entitlements is null
                or jsonb_typeof(v_profile.entitlements) <> 'object'
                or v_profile.entitlements = '{}'::jsonb then
                return query
                select false, 'missing_entitlements', 0::double precision, 0::double precision;
                return;
            end if;

            v_entitlements := v_profile.entitlements;
            v_current_payg := greatest(
                coalesce(
                    nullif(v_entitlements->>'usageBalancePaygMicros', '')::double precision,
                    0
                ),
                0
            );
            v_current_subscription := greatest(
                coalesce(
                    nullif(v_entitlements->>'usageBalanceSubscriptionMicros', '')::double precision,
                    0
                ),
                0
            );

            if p_usage_micros is null or p_usage_micros <= 0 then
                return query
                select true, 'ok', v_current_payg, v_current_subscription;
                return;
            end if;

            v_held := private.held_usage_micros(p_user_id);
            if not private.can_spend_usage(v_current_payg + v_current_subscription, v_held, p_usage_micros) then
                -- A caller that takes the rest of the balance uses these
                -- amounts, so they leave out what other requests hold. Whole
                -- micros keep a rounding error out of the held part.
                return query
                select false, 'insufficient_usage_balance',
                    case when v_held > 0 then greatest(floor(v_current_payg - greatest(v_held - v_current_subscription, 0)), 0) else v_current_payg end,
                    case when v_held > 0 then greatest(floor(v_current_subscription - v_held), 0) else v_current_subscription end;
                return;
            end if;

            if (v_current_subscription + 1) >= p_usage_micros then
                v_remaining_subscription := greatest(v_current_subscription - p_usage_micros, 0);
                v_remaining_payg := v_current_payg;
            else
                v_remaining_subscription := 0;
                v_remaining_payg := greatest(
                    v_current_payg - greatest(p_usage_micros - v_current_subscription, 0),
                    0
                );
            end if;

            update public.user_profiles
            set entitlements = (v_entitlements - 'creditsPAYG' - 'creditsSubscription') || jsonb_build_object(
                'usageBalancePaygMicros',
                v_remaining_payg,
                'usageBalanceSubscriptionMicros',
                v_remaining_subscription,
                'usageBalanceAccountingVersion',
                2,
                'updatedAt',
                v_updated_at_ms
            )
            where id = p_user_id;

            if round(v_current_payg + v_current_subscription - v_remaining_payg - v_remaining_subscription) > 0 then
              insert into private.usage_debits(user_id,version,amount_micros)
            values(p_user_id,coalesce(nullif(current_setting('memex.price_version',true),''),
                   public.memex_price_catalog(p_user_id)->>'version'),
                   round(v_current_payg + v_current_subscription - v_remaining_payg - v_remaining_subscription));
            end if;

            return query
            select true, 'ok', v_remaining_payg, v_remaining_subscription;
            return;
        exception
            when SQLSTATE '55P03' or SQLSTATE '40P01' then
                if v_attempt >= v_max_attempts then
                    raise;
                end if;

                perform pg_sleep(0.02 * v_attempt);
        end;
    end loop;
end;
$$;

-- The check before the save leaves out held credits, as its debit does.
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

        if not private.can_spend_usage(v_balance_micros, private.held_usage_micros(p_user_id), v_charge_micros) then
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

create function public.memex_reserve_usage(
  p_reservation_id uuid, p_user_id uuid, p_usage_micros double precision
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_entitlements jsonb;
  v_balance double precision;
begin
  -- The profile lock puts holds and debits of one user in sequence.
  select entitlements into v_entitlements
    from public.user_profiles where id = p_user_id for update;
  if not found then return 'missing_profile'; end if;
  if v_entitlements is null or jsonb_typeof(v_entitlements) <> 'object'
     or v_entitlements = '{}'::jsonb then
    return 'missing_entitlements';
  end if;

  -- What a stopped server left behind. A server that only lost its lock for a
  -- moment still needs its reservation, so recent ones stay.
  delete from private.usage_reservations
   where user_id = p_user_id and created_at < now() - interval '30 days'
     and not private.usage_reservation_is_held(id);
  -- Without the lock the credits would not count as held, so paid work must
  -- not start. This also refuses a request that arrives after its work ended.
  if not private.usage_reservation_is_held(p_reservation_id) then
    return 'not_held';
  end if;
  -- A request whose answer was lost is sent again.
  if exists (select 1 from private.usage_reservations
              where id = p_reservation_id and user_id = p_user_id) then
    return 'ok';
  end if;

  v_balance :=
    greatest(coalesce(nullif(v_entitlements->>'usageBalancePaygMicros', '')::double precision, 0), 0)
    + greatest(coalesce(nullif(v_entitlements->>'usageBalanceSubscriptionMicros', '')::double precision, 0), 0);
  if not private.can_spend_usage(v_balance, private.held_usage_micros(p_user_id), p_usage_micros) then
    return 'insufficient_usage_balance';
  end if;
  insert into private.usage_reservations(id, user_id, amount_micros)
    values (p_reservation_id, p_user_id, p_usage_micros);
  return 'ok';
end
$$;

create function public.memex_release_usage_reservation(p_reservation_id uuid)
returns void language sql security definer set search_path = pg_catalog as $$
  delete from private.usage_reservations where id = p_reservation_id
$$;

-- Ends the hold, stores the transcription and debits its price in one
-- transaction. The transcription has the id of the hold, so a request that is
-- sent again does not debit again. A request that arrives after the release of
-- the hold stores and debits nothing: the user was told that the work failed. The provider is already paid, so the
-- transcription is kept also when a refund left too little to pay all of it.
create function public.memex_store_reserved_transcription(
  p_reservation_id uuid, p_identifiers text[], p_data jsonb,
  p_user_id uuid, p_usage_micros double precision, p_price_version text,
  p_updated_at_ms bigint
) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_debit record;
begin
  -- The same lock order as a reservation and a debit, which avoids a deadlock.
  perform 1 from public.user_profiles where id = p_user_id for update;
  delete from private.usage_reservations
   where id = p_reservation_id and user_id = p_user_id;
  if not found then
    return case when exists (
      select 1 from public.media_transcriptions where id = p_reservation_id
    ) then 'already_stored' else 'released' end;
  end if;

  insert into public.media_transcriptions(id, identifiers, data)
    values (p_reservation_id, p_identifiers, p_data)
    on conflict (id) do nothing;
  -- A late duplicate of the reservation can make the hold again after the debit.
  if not found then return 'already_stored'; end if;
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

revoke all on function
  public.memex_reserve_usage(uuid,uuid,double precision),
  public.memex_release_usage_reservation(uuid),
  public.memex_store_reserved_transcription(uuid,text[],jsonb,uuid,double precision,text,bigint)
  from public, anon, authenticated;
grant execute on function
  public.memex_reserve_usage(uuid,uuid,double precision),
  public.memex_release_usage_reservation(uuid),
  public.memex_store_reserved_transcription(uuid,text[],jsonb,uuid,double precision,text,bigint)
  to service_role, memex_always_on, memex_serverless, memex_workers;
