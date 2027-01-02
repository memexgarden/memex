-- Reset failed PDF entity status in the same transaction that publishes a
-- replacement job so an early worker cannot finish before the reset runs.
-- Coordinate Admin backfill with start_pdf_ingestion_job via one shared/exclusive
-- advisory lock so large libraries never exhaust PostgreSQL's lock table.

create or replace function public.start_pdf_ingestion_job(
    p_content_entity_id uuid,
    p_user_id uuid,
    p_model text,
    p_transcription_prompt text,
    p_source_storage_path text,
    p_include_extracted_images boolean default true,
    p_options jsonb default '{}'::jsonb
) returns uuid
    language plpgsql security invoker
    set search_path to 'public'
    as $$
declare
    v_job_id uuid;
begin
    if p_content_entity_id is null then
        raise exception 'content_entity_id is required';
    end if;

    perform pg_advisory_xact_lock_shared(
        hashtextextended('pdf_ingestion_backfill', 0)
    );
    perform pg_advisory_xact_lock(
        hashtextextended('pdf_ingestion_job:' || p_content_entity_id::text, 0)
    );

    update public.content_entities
    set metadata = (
            case
                when jsonb_typeof(metadata) = 'object' then metadata
                else '{}'::jsonb
            end
        ) - 'status' || '{"ingestion_error": null, "ingestion_error_code": null}'::jsonb,
        lifecycle_status = 'indexing-started',
        updated_at = now()
    where id = p_content_entity_id
      and lifecycle_status = 'failed';

    select j.id into v_job_id
    from public.pdf_ingestion_jobs j
    where j.content_entity_id = p_content_entity_id
      and j.status in ('pending', 'running')
    order by j.created_at desc, j.id desc
    limit 1;

    if v_job_id is not null then
        return v_job_id;
    end if;

    update public.pdf_ingestion_jobs
    set status = 'cancelled',
        finished_at = coalesce(finished_at, now()),
        updated_at = now()
    where content_entity_id = p_content_entity_id
      and status = 'failed';

    insert into public.pdf_ingestion_jobs (
        content_entity_id,
        user_id,
        status,
        model,
        transcription_prompt,
        source_storage_path,
        include_extracted_images,
        options
    ) values (
        p_content_entity_id,
        p_user_id,
        'pending',
        p_model,
        p_transcription_prompt,
        p_source_storage_path,
        coalesce(p_include_extracted_images, true),
        coalesce(p_options, '{}'::jsonb)
    )
    returning id into v_job_id;

    return v_job_id;
end;
$$;

create or replace function public.queue_unread_pdf_pages() returns integer
    language plpgsql security definer
    set search_path to 'public'
    as $$
declare
    v_queued integer := 0;
begin
    perform pg_advisory_xact_lock(
        hashtextextended('pdf_ingestion_backfill', 0)
    );

    with target_jobs as (
        select distinct on (job.content_entity_id)
            job.id,
            job.content_entity_id
        from public.pdf_ingestion_jobs job
        where job.id in (
            select unread.ingestion_job_id from public.unread_pdf_page_jobs() unread
        )
          and not exists (
              select 1
              from public.pdf_ingestion_jobs other
              where other.content_entity_id = job.content_entity_id
                and other.id <> job.id
                and other.status in ('pending', 'running', 'completed')
          )
        order by
            job.content_entity_id,
            case when job.status = 'running' then 0 else 1 end,
            job.created_at desc,
            job.id desc
    ), cancelled as (
        update public.pdf_ingestion_jobs older
        set status = 'cancelled',
            finished_at = coalesce(older.finished_at, now()),
            updated_at = now()
        from target_jobs target
        where older.content_entity_id = target.content_entity_id
          and older.id <> target.id
          and older.status = 'failed'
    ), resumed as (
        update public.pdf_ingestion_jobs job
        set status = 'running',
            error_message = null,
            finished_at = null,
            updated_at = now()
        where job.id in (select id from target_jobs)
          and job.status in ('failed', 'running')
        returning job.id
    ), queued as (
        update public.pdf_ingestion_page_jobs page
        set status = 'pending',
            attempts = 0,
            next_retry_at = null,
            last_error = null,
            finished_at = null,
            updated_at = now()
        where page.ingestion_job_id in (select id from resumed)
          and (
              page.status = 'failed'
              or (page.status = 'pending' and page.attempts > 0)
          )
        returning 1
    )
    select count(*)::integer into v_queued from queued;

    return v_queued;
end;
$$;
