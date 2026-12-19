# Database migrations

The application uses Supabase PostgreSQL. Authentication and sessions are managed by WaCRM.

## Production deployment

The production build runs `scripts/prepare-production-database.mjs` before Next.js. It verifies the migration manifest, obtains a PostgreSQL advisory lock over a session connection, applies pending migrations through the guarded deployment runner, and verifies the schema. A failed migration or verification stops the build. Preview and local builds skip production database changes.

Set `DATABASE_URL` to the Supabase transaction-pooler URL for the application. Optionally set `DEPLOY_DATABASE_URL` to a direct or session-pooler connection using a migration role. When it is absent on Vercel Production, the runner can derive the session URL from a Supabase shared-pooler URL on port 6543 by switching to 5432. Other hosts require an explicit migration URL. Store both values as encrypted server-side secrets. The checked-in certificate is the public CA for this project.

## Migration changes

Add a new numbered SQL file under `supabase/migrations`, then run `npm run db:manifest:update` and commit the new manifest. Existing migration files are immutable. CI replays migrations on a clean local Supabase database and verifies the resulting schema.

## Manual recovery

Run `npm run db:plan` with `DEPLOY_DATABASE_URL` set securely to review pending changes. After reviewing the failure and the plan, run `npm run db:deploy` to apply and verify under the same lock. Check the deployment logs and redeploy the application after recovery. Never reset production. Use migration repair only after comparing actual schema and migration history, and record the repair in the incident log.
