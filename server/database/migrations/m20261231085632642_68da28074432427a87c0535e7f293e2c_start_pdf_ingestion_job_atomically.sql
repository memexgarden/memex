-- Start a PDF ingestion job and cancel earlier failed jobs in one transaction.
-- Workers keep no direct write access to pdf_ingestion_page_jobs, and Admin
-- backfill shares the per-PDF lock so concurrent resaves and backfill never
-- race on the single active job slot.

create function public.start_pdf_ingestion_job(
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

    perform pg_advisory_xact_lock(
        hashtextextended('pdf_ingestion_job:' || p_content_entity_id::text, 0)
    );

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

revoke all on function public.start_pdf_ingestion_job(uuid, uuid, text, text, text, boolean, jsonb)
    from public, anon, authenticated;
grant execute on function public.start_pdf_ingestion_job(uuid, uuid, text, text, text, boolean, jsonb)
    to service_role, memex_workers;

create or replace function public.queue_unread_pdf_pages() returns integer
    language plpgsql security definer
    set search_path to 'public'
    as $$
declare
    v_content_entity_id uuid;
    v_job_id uuid;
    v_queued integer := 0;
    v_step integer := 0;
begin
    for v_content_entity_id in
        select distinct unread.content_entity_id
        from public.unread_pdf_page_jobs() unread
        order by unread.content_entity_id
    loop
        perform pg_advisory_xact_lock(
            hashtextextended('pdf_ingestion_job:' || v_content_entity_id::text, 0)
        );

        select job.id into v_job_id
        from public.pdf_ingestion_jobs job
        where job.content_entity_id = v_content_entity_id
          and job.status in ('failed', 'running')
          and exists (
              select 1
              from public.pdf_ingestion_page_jobs page
              where page.ingestion_job_id = job.id
                and (
                    page.status = 'failed'
                    or (page.status = 'pending' and page.attempts > 0)
                )
          )
          and not exists (
              select 1
              from public.pdf_ingestion_jobs other
              where other.content_entity_id = v_content_entity_id
                and other.id <> job.id
                and other.status in ('pending', 'running', 'completed')
          )
        order by
            case when job.status = 'running' then 0 else 1 end,
            job.created_at desc,
            job.id desc
        limit 1;

        if v_job_id is null then
            continue;
        end if;

        update public.pdf_ingestion_jobs
        set status = 'cancelled',
            finished_at = coalesce(finished_at, now()),
            updated_at = now()
        where content_entity_id = v_content_entity_id
          and id <> v_job_id
          and status = 'failed';

        update public.pdf_ingestion_jobs
        set status = 'running',
            error_message = null,
            finished_at = null,
            updated_at = now()
        where id = v_job_id
          and status in ('failed', 'running');

        update public.pdf_ingestion_page_jobs
        set status = 'pending',
            attempts = 0,
            next_retry_at = null,
            last_error = null,
            finished_at = null,
            updated_at = now()
        where ingestion_job_id = v_job_id
          and (status = 'failed' or (status = 'pending' and attempts > 0));

        get diagnostics v_step = row_count;
        v_queued := v_queued + v_step;
    end loop;

    return v_queued;
end;
$$;
