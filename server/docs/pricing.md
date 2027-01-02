# Changing Memex prices

Use a database administrator connection on the instance that bills the work. Each version of `private.price_catalog` contains a complete JSON document. The database checks the fields against the original version and prevents edits to published documents. Only activations change which version is used.

Read the current default with `select public.memex_price_catalog()`. For one account pass its UUID as the first argument. To inspect upcoming changes, query `private.price_activation` in order of `effective_at, id`.

## Publish and verify

This example changes the hosted transcription price to 65 US cents per hour. Use a fresh version name. Start from the current document so that unrelated prices stay intact. The example rolls back for a dry run. Replace the final rollback with a commit to publish.

```sql
begin;
insert into private.price_catalog(version, rates)
select 'example_v2', jsonb_set(public.memex_price_catalog()->'rates',
                              '{transcriptionCentsPerHour,hosted}', '65');

insert into private.price_activation(version, effective_at)
values ('example_v2', statement_timestamp());
select public.memex_price_catalog();
rollback;
```

For a scheduled change, supply an explicit UTC `effective_at` on the activation. To try the version on one account, include its `user_id` on the activation instead of changing the default. Its latest effective activation overrides the default until an activation for that user with a null version restores default pricing.

To roll back, insert a new activation for the previous version with the same scope. Check for later scheduled activations. A rollback leaves past charges alone. Keep all versions so payment retries and refunds can resolve the original terms.

After committing, check `/api/prices` for the default and the signed-in available plans for account pricing. Reload open pages to see new prices. Signed-in Billing on a connected self-hosted instance asks the service for the paying account’s fetch rates and AI estimates. If the request fails, Billing marks the last quote for that connection as stale and offers a retry. Without a matching quote, the connected prices stay unavailable. The public page can reuse public estimates for 30 seconds.

## Units and payment providers

One credit equals 10,000 USD micros. For paid actions, use at least 2 micros per charge. The balance calculation treats differences of 1 micro as rounding noise. Fixed price labels retain up to four decimal places in credits. Balance summaries can round down to whole credits. Hourly rates and plan amounts are US cents. The transcription interval is in seconds and must divide 3,600 evenly. A standard one-hour transcription uses the full hourly rate. Shorter jobs round up to a whole interval.

Coordinate changes to externally configured Stripe prices and App Store products with those providers. Publishing a catalog does not update their listings.

## Applying the migrations

Apply all four pricing migrations before serving requests. They run in order from `20261228130000_transcription_pricing.sql` through `20261228130300_price_at_purchase.sql`. The catalog migration removes the temporary launcher setting used by the first migration. The running application needs no pricing environment variable.

The filenames changed before release to follow the latest migration on `main`. The reference to `20261227220000` in the last migration is the original timestamp of the first file. If you tested the earlier branch locally, use a fresh test database. The migration runner uses filenames to identify applied migrations and would try to run the renamed files again.
