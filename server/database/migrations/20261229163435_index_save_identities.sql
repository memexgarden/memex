-- Match findUnfinishedSave's JSON expressions. Hash equality handles long
-- URLs without imposing a B-tree key length limit. PostgreSQL rechecks
-- each match, including user, source and type, before returning a request.
create index content_processing_open_url_idx
    on public.content_processing_requests using hash ((original_payload -> 'data' ->> 'url'))
    where overall_status in ('queued', 'running')
      and fetch_status in ('pending', 'running');

create index content_processing_open_id_idx
    on public.content_processing_requests using hash ((original_payload -> 'data' ->> 'id'))
    where overall_status in ('queued', 'running')
      and fetch_status in ('pending', 'running');

create index content_processing_open_external_id_idx
    on public.content_processing_requests using hash ((original_payload -> 'data' ->> 'external_id'))
    where overall_status in ('queued', 'running')
      and fetch_status in ('pending', 'running');
