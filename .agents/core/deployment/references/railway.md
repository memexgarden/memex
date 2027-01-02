# Railway installation

Use the Railway adapter packaged inside the selected Memex self-hosted bundle. The native plan in `railway/railway.ts` defines private services, persistent volumes, a Railway S3 bucket, sealed variables, migrations, and one public Caddy router on port 8080.

For a fork verify the application services use the selected repository and
pinned revision before applying. A provisioning plan alone does not prove
which source Railway will build. Stop if the source is ambiguous.
Follow the repository's [deployment restrictions](../../../../docs/for-agents-internal/deployments/AGENTS.md).
Where agents must use Railway MCP, the CLI operations below describe the
operator's packaged workflow only. An agent must never run them or obtain
a Railway credential. Report any step the approved provider cannot perform.

This procedure uses the native plan. Before creating any resources, confirm that `MEMEX_RAILWAY_PLAN_FILE` is unset in the deployment shell. If it is set, stop and review the custom plan with the operator before proceeding. Check the selected bundle for `release.env`, `railway/railway.ts`, `railway/preflight.mjs` and `railway/deploy.sh`. Inspect `buildNativeDeploymentPlan()` in `railway.ts` and confirm the public service is `memex-caddy` on port 8080. Stop if the bundle is incomplete or the plan differs.

## 1. Authenticate and scope the existing account

Open Railway in the in-app browser. If the session is signed out, open Railway's login or signup flow and ask the user to complete credentials, MFA, CAPTCHA, terms, and any billing setup. Continue in the same browser session after the user says it is ready.

Discovery is read-only. Inspect the visible workspaces, projects, environments, services, volumes, buckets, variables' names (never their secret values), and domains. Determine whether an existing project is empty and dedicated to this Memex instance. Do not click controls that create, deploy, attach, generate, delete, or modify anything during this phase.

The packaged adapter reconciles the entire linked environment. Never target a project containing unrelated services. Its preflight rejects unmanaged service names; do not bypass that protection by default.

If no suitable project exists, explain that Memex needs a new dedicated Railway project and summarize the native plan in `railway/railway.ts`. Explain that deployment of the planned resources needs separate consent after plan review. General interest in self-hosting is not consent for this remote write.

### Obtain the public hostname

For a new project, ask for explicit consent immediately before creating the dedicated project and environment. Before preparing the configuration, check whether the environment already has a `memex-caddy` service with an assigned domain. Reuse that hostname when available.

If it is missing, explain the proposed changes and ask for explicit consent before creating an empty service named `memex-caddy` or generating a domain. Use the existing service when present. In that service's public networking settings, generate a [Railway service domain](https://docs.railway.com/integrations/api/manage-domains) targeting port 8080. Record the assigned hostname without the scheme. If provider access is restricted, have the operator perform this step and supply the public hostname.

A new custom domain is optional. If the owner explicitly chose one, use its hostname instead and let the reviewed deployment plan attach it. Keep the final plan review and consent separate from this preliminary setup.

## 2. Prepare configuration without remote writes

Set `RAILWAY_PUBLIC_DOMAIN` to the hostname selected in step 1. Write `.env` without starting a local Memex stack.

```bash
node client/touchpoints/self-hosting/setup/configure.mjs \
    --env-path .env --home ./memex-home --install-root . \
    --url "https://${RAILWAY_PUBLIC_DOMAIN}"
```

A Railway deployment has no writable env file, so `/get-started` cannot save the admin there. Have the user set `MEMEX_ADMIN_EMAILS` and the optional provider keys in `.env` before deploying, and sign up with that address.

Railway provisions an S3-compatible bucket wired automatically into VersityGW (`object-storage`) rather than local POSIX storage. Use HTTPS and set `MEMEX_RAILWAY_USE_EXISTING_DOMAIN=true` in `.env` for a domain already attached to Caddy. For a new custom domain, use its hostname and omit the flag.

The runtime updater requires a project-scoped token in `.env` as `MEMEX_RAILWAY_PROJECT_TOKEN` or `RAILWAY_TOKEN`; an account-wide token is not accepted. Creating a token is a remote credential write: ask immediately before doing it, keep the value out of chat and logs, and enter it through a secure prompt or the intended local configuration file with restricted permissions.

Railway deployments do not run scheduled Memex archive backups, and **Settings -> Admin -> Backups** marks backups as managed by the deployment. To back up PostgreSQL on Railway, enable Railway's own volume or database backups, or turn on PostgreSQL point-in-time recovery by setting `MEMEX_PITR_MODE=archive` with an S3 repository on the database service.

## 3. Link and plan read-only

Link the local `railway/` directory to the selected dedicated project/environment. Local linking is acceptable after the user selects the target, but do not create the target implicitly.

Before applying, run the same preflight and plan stages used by `railway/deploy.sh`:

```bash
cd railway
pnpm install --frozen-lockfile --prod --ignore-workspace --ignore-scripts
pnpm dlx @railway/cli@latest service list --json | node preflight.mjs
pnpm dlx @railway/cli@latest config plan --file railway.ts
```

These commands may write local dependency files but must not mutate Railway. Review the output, summarize the exact resources to be created or changed, call out deletions or replacements explicitly, and ask for consent to apply that plan. If the linked environment has unmanaged services, stop and recommend an empty project.

## 4. Apply only after consent

After explicit approval of the reviewed plan, run the packaged deployment entrypoint from the linked target:

```bash
./deploy.sh
```

The script repeats preflight and planning, then applies with `config apply --yes`. Do not substitute hand-written Railway resources for the packaged plan. Watch deployment status until services settle or Railway requires user action. If the browser or CLI is blocked on authentication, billing, domain verification, or another user-owned step, open the relevant Railway page and return control to the user.

Verify the assigned domain. Attach a custom domain only if requested and included in the consented plan. Railway terminates TLS and forwards public traffic only to Caddy on port 8080.

## 5. Verify and onboard

Wait for the public origin to resolve, then verify:

```bash
curl -fsS "${PUBLIC_ORIGIN}/.well-known/mem"
curl -fsS "${PUBLIC_ORIGIN}/readyz"
```

Confirm discovery's `publicOrigin` equals the configured origin. Open the origin in the in-app browser, let the user sign in at `${PUBLIC_ORIGIN}/auth`, confirm the connection in the extension popup when prompted, and begin Memex client onboarding.
