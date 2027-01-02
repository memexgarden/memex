CREATE OR REPLACE FUNCTION public.memex_consume_user_usage_balance(p_user_id uuid, p_usage_micros double precision, p_updated_at_ms bigint) RETURNS TABLE(success boolean, reason text, usage_balance_payg_micros double precision, usage_balance_subscription_micros double precision)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
    AS $$
declare
    v_profile public.user_profiles%rowtype;
    v_entitlements jsonb;
    v_current_payg double precision := 0;
    v_current_subscription double precision := 0;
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

            if (v_current_payg + v_current_subscription + 1) < p_usage_micros then
                return query
                select false, 'insufficient_usage_balance', v_current_payg, v_current_subscription;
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
