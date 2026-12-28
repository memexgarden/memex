-- An import of a Memex V1 library is an ordinary bulk import. Its request names
-- the V1 account, and user_data_migration_runs gets no new rows. A V1 account
-- belongs to one Memex account, and a Memex account has one V1 import.
-- The link ends with the Memex account, so user_id is part of the condition.
-- It is in result_payload, because a user can write the original_payload of an
-- ordinary bulk import.
create unique index content_processing_requests_v1_account_idx
    on public.content_processing_requests ((result_payload ->> 'legacyFirebaseUid'))
    where source = 'save-content-bulk-import'
        and user_id is not null
        and result_payload ->> 'legacyFirebaseUid' is not null;

create unique index content_processing_requests_v1_import_user_idx
    on public.content_processing_requests (user_id)
    where source = 'save-content-bulk-import'
        and result_payload ->> 'legacyFirebaseUid' is not null;

-- The finished migrations keep their links and IDs. The user of an unfinished
-- one starts an import, which finds the saved items again.
insert into public.content_processing_requests (
    id, source, user_id, original_payload, result_payload,
    current_stage, overall_status, fetch_status, enrichment_status,
    indexing_status, auto_tagging_status,
    fetch_started_at, fetch_finished_at, enrichment_finished_at,
    created_at, updated_at
)
select
    id,
    'save-content-bulk-import',
    destination_user_id,
    '{"import": "memex-v1"}',
    jsonb_strip_nulls(jsonb_build_object(
        'legacyFirebaseUid', legacy_firebase_uid,
        'supportReference', support_reference,
        'dismissedAt', dismissed_at
    )),
    'completed', 'completed', 'completed', 'completed',
    'completed', 'completed',
    coalesce(started_at, queued_at), completed_at, completed_at,
    queued_at, updated_at
from public.user_data_migration_runs
where status = 'completed';
