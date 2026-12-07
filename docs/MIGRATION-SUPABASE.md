# Moving RetailsPro to another Supabase project

Use this when the destination is another Supabase project — for example a region
change — rather than a different Postgres provider. The database copy itself is
the same `db:migrate` flow as [BACKUP.md](./BACKUP.md#move-everything-to-another-postgres-provider);
this page covers what `db:migrate` does **not** move.

RetailPro talks to Supabase only as PostgreSQL (`DATABASE_URL`), so its own data is
all in `public.app_*` tables. Supabase Auth, Storage, Edge Functions and RLS are
**separate product surfaces** and are never touched by `db:migrate`.

## What moves and what doesn't

| Item | Moved by `db:migrate` | Action |
| --- | --- | --- |
| `public.app_*` tables (17, incl. users, sessions, audit, webhooks, push) | Yes | Run the copy below |
| Active RetailsPro logins (`app_sessions`) | Yes | Staff stay signed in after cutover |
| `auth.users` / `auth.identities` (Supabase Auth) | No | Export/import only if something still uses them |
| Edge Functions + their secrets | No | Only if the function is hosted on the old project — check `app_webhooks.url` first |
| RLS policies, custom roles, grants | No | Dump and recreate — read the warning below |
| Auth settings (providers, SMTP, templates, redirect URLs) | No | Reconfigure in the new dashboard |
| Storage buckets / objects | No | Copy separately **if** you use Storage |
| Vercel environment variables | No | Update `DATABASE_URL` and redeploy |

## Before you start

- Create the new project in the target region and leave it **empty**. Do not point
  Vercel at it yet: the app shows "Database not set up yet" until the copy runs.
- On a free plan you can only have two active projects; pause or remove another one
  if the dashboard refuses to create the new project.
- Keep the old project running (do not pause/delete) until you have verified the new one.
- `.env.local` must not be committed. It is git-ignored; keep it that way.

## 1. Back up the old project

```powershell
# DATABASE_URL still points at the old project here
npm run db:backup -- --out "C:\backups\retailpro-pre-migration.json"
```

This covers every `app_*` table. It does **not** cover Supabase Auth, Functions or
Storage; if you rely on those, make a separate copy as described in step 7.

## 2. Put the connection strings in `.env.local`

Supabase → **Connect** gives three strings. Use:

- **Session pooler** (`...pooler.supabase.com:5432`) for the one-time copy on both sides.
  The direct `db.<ref>.supabase.co` host is IPv6-only unless you bought the IPv4 add-on.
- **Transaction pooler** (`...pooler.supabase.com:6543`) for the app at runtime.

```dotenv
# old project — session pooler (5432)
SOURCE_DATABASE_URL=postgresql://postgres.OLDREF:PASSWORD@aws-0-OLDREGION.pooler.supabase.com:5432/postgres?sslmode=require

# new project — session pooler (5432); only used by db:migrate
MIGRATION_DATABASE_URL=postgresql://postgres.NEWREF:PASSWORD@aws-0-NEWREGION.pooler.supabase.com:5432/postgres?sslmode=require

# keep DATABASE_URL on the OLD project until cutover (the app still uses it)
DATABASE_URL=postgresql://postgres.OLDREF:PASSWORD@aws-0-OLDREGION.pooler.supabase.com:6543/postgres?sslmode=require
```

- The username is `postgres.<project-ref>` on both poolers; the ref and the region
  hostname change with the project.
- URL-encode special characters in the password (`@` → `%40`, `#` → `%23`, …).
- `db:migrate` prefers `MIGRATION_DATABASE_URL` over `DATABASE_URL` for the target,
  so the app keeps reading the old database while you rehearse the copy.
- If you set `DATABASE_CA_CERT`, add `SOURCE_DATABASE_CA_CERT` /
  `TARGET_DATABASE_CA_CERT` as needed. Supabase hosts are accepted without a CA by default.

## 3. Rehearse with a dry run

```powershell
npm run db:migrate -- --dry-run
```

Check the output:

- every `app_*` table is listed (no `not in the migration list, skipped` lines);
- the source row counts look right (compare with `npm run db:backup` if unsure);
- the target reports `missing` — expected, it is still empty.

Nothing is written. You can run this as often as you like.

## 4. Stop writes, then copy

Ask staff to close every RetailsPro tab. Anything written to the old database after
the snapshot is not copied.

```powershell
npm run db:migrate -- --yes
```

The script:

1. creates/upgrades the schema on the new project from `db/schema.sql`;
2. truncates the target's `app_*` tables (it is empty, so nothing is lost);
3. copies every table in dependency order inside one transaction;
4. resets identity sequences (ORD-/PO- numbering continues);
5. compares source and target row counts and fails if they differ.

If it fails, the target transaction rolls back and the source is untouched.

## 5. Verify before switching

```powershell
# count against the NEW database without changing .env.local
$env:DATABASE_URL="postgresql://postgres.NEWREF:PASSWORD@aws-0-NEWREGION.pooler.supabase.com:6543/postgres?sslmode=require"
npm run db:backup -- --out "C:\backups\retailpro-new-project.json"
Remove-Item Env:\DATABASE_URL
```

Row counts must match step 1. The copy already checked this, but a second look from
a different connection is cheap.

## 6. Cut over

1. `.env.local`: point `DATABASE_URL` at the new project's **transaction pooler** (6543).
   Keep `MIGRATION_DATABASE_URL` if you want future copies to target the new project.
2. `npm run dev`, sign in, and spot-check: dashboard money cards, Orders, POS, stock,
   suppliers, reports, Settings. A sign-in proves `app_users`/`app_sessions` moved.
3. Vercel → **Settings → Environment Variables**: update `DATABASE_URL` for
   **Production** (and Preview if used), then **redeploy**.
   Environment changes only take effect on a new deployment.
   - Check the edit actually saved: a `Sensitive` variable shows no value, so confirm
     its **last updated** timestamp changed and that a **new deployment** was created
     after it. A "Redeploy" that reuses the old build does not pick up env changes.
   - Prove the running app uses the new database: sign in, then confirm the session
     heartbeat (`max(last_seen_at)` in `app_sessions`) advances on the new database
     and not on the old one.
4. During the rollout old and new server instances briefly point at different databases.
   That is why writes are stopped first; finish the redeploy before staff reopen the app.
   Reconcile the gap as described in step 8.

## 7. Move the other Supabase pieces (only if you use them)

### Supabase Auth users

RetailsPro has its own sign-in (`app_users` / `app_sessions`) and does not use
Supabase Auth. Only do this if another app on the same project signs users in
with Supabase Auth. Check first, on the **old** project's SQL editor:

```sql
select count(*) from auth.users;
```

If it is 0, skip this section. If not, copy the users and their identities — the
bcrypt `encrypted_password` values are portable across projects, so passwords keep
working. On the **old** project, generate INSERT statements:

```sql
select format(
  'insert into auth.users (id, email, encrypted_password, email_confirmed_at, created_at, updated_at, raw_app_meta_data, raw_user_meta_data, aud, role) values (%L,%L,%L,%L,%L,%L,%L,%L,%L,%L) on conflict (id) do nothing;',
  id, email, encrypted_password, email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data, aud, role)
from auth.users order by created_at;

select format(
  'insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at) values (%L,%L,%L,%L,%L,%L,%L,%L) on conflict do nothing;',
  id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
from auth.identities;
```

Copy each result and run it in the **new** project's SQL editor. Sessions and refresh
tokens are not copied (the JWT secret differs), so users sign in again — with the same
password.

Reconfigure in the new dashboard: **Authentication → Providers**, email templates,
SMTP, and **URL Configuration** (site URL + redirect allow-list).

### Edge Functions

**First find out whether the function even lives on this database project.** The URL
stored in `app_webhooks` names the project that hosts it, and that is not necessarily
the one holding the data:

```sql
select id, regexp_replace(url, '\?.*$', '') as url, active from app_webhooks;
-- https://<FUNCTION_REF>.supabase.co/functions/v1/<name>
```

If `<FUNCTION_REF>` is the **old database ref**, move the function:

1. open it under **Edge Functions** in the old project and copy the source (or
   redeploy the same code from its repo);
2. create it in the new project with the same name and verify it;
3. copy custom secrets from **Project Settings → Edge Functions → Secrets**
   (`SUPABASE_URL`, `ANON_KEY` and `SERVICE_ROLE_KEY` are injected automatically and
   change with the project, so code must not hardcode the old ref).
4. then update `app_webhooks.url` to the new ref — **after** the final copy, or the
   copy overwrites it.

If `<FUNCTION_REF>` is a **different, stable project** (a shared functions project),
leave it alone: it keeps working, and `db:migrate` copies the URL unchanged. Do not
repoint it to the new database ref just because the data moved — that URL would 404
until a function with that name exists there. A `GET` returning `405` means the
function is reachable; `404` means it is missing.

### RLS policies and grants

Dump them from the old project:

```sql
select schemaname, tablename, policyname, permissive, roles, cmd, qual, withcheck
from pg_policies
where schemaname = 'public'
order by tablename, policyname;
```

Recreate only what you still need, plus any custom functions/roles the policies depend on.

> **Security warning:** `db/schema.sql` deliberately revokes `anon` and `authenticated`
> on every `app_*` table so the Supabase anon key cannot read users, password hashes,
> sessions or business data. Do **not** re-create old policies that grant those roles
> access to `app_*` tables on the new project — if such policies exist on the old
> project, that is a leak to close, not a setting to migrate.

### Anything pointing at the old project

`db:migrate` copies `app_webhooks.url` as-is, so a function hosted elsewhere keeps
working and needs no change. Only repoint URLs that actually name the **old database
ref** and whose function you moved. Update the storefront / external tools that use
the old project URL or anon key separately.

## 8. Reconcile writes that landed during the switch

Environment changes only apply to a **new deployment**, so there is always a short
window where the old build still writes to the old database after the final copy. If
someone uses the app in that window, that write exists only on the old side.

Check before declaring victory — compare the two databases, ignoring sessions:

```sql
-- run on both, compare versions/updated_at per record
select collection, id, version, updated_at from app_records order by updated_at desc limit 20;
select name, rev from app_revs order by name;
select id, status, created_at from app_webhook_deliveries order by created_at desc limit 20;
```

If a row is newer on the old side, copy just that row (plus its `app_revs` counter and
any outbound delivery) into the new database rather than re-running the whole copy
over a live database. Re-running `db:migrate` truncates the target, so anything
written to the new database since cutover would be lost.

A session heartbeat that is **newer on the new database** is the positive signal that
the redeployed app is really talking to it.

## 9. Keep the old project for a while

- Leave it untouched (paused is fine) for a week or two as a rollback point.
- Monitor the new project: `app_sync_failures`, Vercel logs, and a few real orders.
- Only then delete the old project and delete any local files containing its password.

### Rollback

Revert `DATABASE_URL` (local and Vercel) to the old project and redeploy. This is safe
only while nothing new has been written to the new project; if staff have already used
it, re-run the migration in reverse or accept losing those changes.
