# WaCRM

A private WhatsApp CRM workspace built with Next.js and PostgreSQL. The application manages its own sessions, authorization and authentication email. Supabase is used for PostgreSQL hosting.

Based on [ArnasDon/wacrm](https://github.com/ArnasDon/wacrm), distributed under the MIT license. See [LICENSE](LICENSE).

## Run locally

1. Install Node.js 22.12 or newer and run `npm ci`.
2. Copy `.env.example` to `.env.local` and configure PostgreSQL, stable application keys and the application origin. Configure SMTP for email confirmation and password reset, and Meta credentials for WhatsApp.
3. Review and apply migrations using `npm run db:plan` and `npm run db:deploy` with `DEPLOY_DATABASE_URL` set to a direct or session-pooler connection.
4. Run `npm run dev`.

New members register using workspace invitations. The first owner can be created with `npm run account:create-owner` using `WACRM_OWNER_EMAIL` and `WACRM_OWNER_NAME`. Store the generated password securely.

## Deployment

Vercel production builds run the guarded migration runner before building Next.js. Configure the environment variables as server-side secrets and use the production HTTPS origin for `APP_AUTH_ISSUER`. Preview and local builds skip production migrations.

See [database migrations](docs/deployment-migrations.md) for migration checks and recovery. CI checks the migration manifest, tests, types and build. The migration workflow replays SQL against a clean local Supabase database.
