// Copies every RetailPro table from an old Postgres (Aiven / Neon / other) to a new one
// (Supabase / Neon / other). The source is only read; the target is wiped and replaced.
//
//   npm run db:migrate -- --yes
//
// Reads from .env.local (or .env):
//   SOURCE_DATABASE_URL   the old database (e.g. the Aiven Service URI)
//   DATABASE_URL          the new database (the app's normal connection string)
//   MIGRATION_DATABASE_URL  optional: use a different endpoint for the one-time copy
//                           (e.g. Supabase's session pooler/direct connection, while
//                           DATABASE_URL is the transaction pooler used by the app)
//
// Flags:
//   --dry-run   connect, report sizes/counts and exit without writing anything
//   --yes       confirm that the target's app_* tables will be replaced
//
// What it does:
//   1. creates/upgrades the schema on the target from db/schema.sql (safe to re-run)
//   2. truncates every app_* table on the target
//   3. copies every app_* table in dependency order inside one transaction
//   4. resets identity sequences so new records continue after the copied maximum
//   5. compares source and target row counts
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

const { Pool } = pg;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DRY_RUN = process.argv.includes("--dry-run");
const CONFIRMED = process.argv.includes("--yes");

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  for (const rawLine of readFileSync(filePath, "utf8").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnvFile(path.join(root, ".env.local"));
loadEnvFile(path.join(root, ".env"));

// Same TLS rules as src/server/db.ts. A CA can be supplied per side or once for both.
function sslFor(host, caKey) {
  const mode = (process.env.DATABASE_SSL ?? "").toLowerCase();
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (mode === "disable" || (!mode && local)) return false;
  const ca = (process.env[caKey] ?? process.env.DATABASE_CA_CERT)?.replace(/\\n/g, "\n").trim();
  if (ca) return { ca, rejectUnauthorized: true };
  const explicit = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED;
  if (explicit === "false") return { rejectUnauthorized: false };
  if (explicit === "true") return { rejectUnauthorized: true };
  if (/\.(aivencloud\.com|aiven\.io)$/i.test(host)) return { rejectUnauthorized: false };
  if (/\.(supabase\.co|supabase\.com)$/i.test(host)) return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

function parseUrl(label, value) {
  if (
    !value ||
    value.includes("REPLACE-WITH-YOUR-HOST") ||
    value.includes("REPLACE_WITH_YOUR_PASSWORD") ||
    value.includes("YOUR-PASSWORD") ||
    value.includes("PROJECT_REF")
  ) {
    console.error(`\n❌ ${label} isn't set (or is still the placeholder).`);
    process.exit(1);
  }
  try {
    return new URL(value);
  } catch (err) {
    console.error(`\n❌ Could not parse ${label}:`, err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

function endpoint(u) {
  return `${u.hostname}:${u.port || 5432}/${u.pathname.replace(/^\//, "") || "postgres"}`;
}

function makePool(label, url, caKey) {
  const ssl = sslFor(url.hostname, caKey);
  console.log(
    `→ ${label}: ${decodeURIComponent(url.username)}@${url.hostname}:${url.port || 5432}/${url.pathname.replace(/^\//, "")}  (tls: ${ssl === false ? "off" : ssl.rejectUnauthorized ? "verified" : "encrypted, not verified"})`
  );
  return new Pool({
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    host: url.hostname,
    port: url.port ? Number(url.port) : 5432,
    database: url.pathname.replace(/^\//, "") || undefined,
    ssl,
    max: 1,
    connectionTimeoutMillis: 30_000,
    application_name: "retailspro-migrate",
  });
}

// Dependency order: roles before users, users before sessions, webhooks before deliveries.
const TABLES = [
  "app_roles",
  "app_users",
  "app_sessions",
  "app_push_subscriptions",
  "app_push_stock_state",
  "app_records",
  "app_documents",
  "app_revs",
  "app_counters",
  "app_audit_log",
  "app_api_keys",
  "app_webhooks",
  "app_webhook_deliveries",
  "app_sent_notification_emails",
  "app_ad_spend",
  "app_report_daily_summary",
  "app_sync_failures",
];
const BATCH_ROWS = 200;

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const count = (n) => Number(n).toLocaleString("en-US");

async function appTables(pool) {
  const { rows } = await pool.query(
    `select table_name
       from information_schema.tables
      where table_schema = 'public' and left(table_name, 4) = 'app_'
      order by table_name`
  );
  return rows.map((r) => r.table_name);
}

async function rowCount(pool, table) {
  const { rows } = await pool.query(`select count(*)::bigint as n from ${quoteIdent(table)}`);
  return rows[0].n;
}

async function databaseSize(pool) {
  const { rows } = await pool.query("select pg_size_pretty(pg_database_size(current_database())) as size");
  return rows[0].size;
}

async function columnsFor(pool, table) {
  const { rows } = await pool.query(
    `select a.attname as name, format_type(a.atttypid, a.atttypmod) as type
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = $1
        and a.attnum > 0 and not a.attisdropped
      order by a.attnum`,
    [table]
  );
  return rows;
}

async function copyTable(source, target, table, columns, override) {
  if (!columns.length) {
    console.log(`  · ${table}: no columns, skipped`);
    return 0;
  }
  const colNames = columns.map((c) => quoteIdent(c.name));
  const insertCols = colNames.join(", ");
  const recordDefs = columns.map((c) => `${quoteIdent(c.name)} ${c.type}`).join(", ");
  // GENERATED ALWAYS identity columns reject explicit values unless overridden.
  // The clause is only emitted when such a column exists, so older Postgres (13/14)
  // doesn't reject it on tables that have no identity column.
  const overrideClause = override ? " overriding system value" : "";
  let copied = 0;
  for (let offset = 0; ; offset += BATCH_ROWS) {
    // A repeatable-read snapshot makes this stable even while the old app is still live.
    const { rows } = await source.query(
      `select row_to_json(t) as row from ${quoteIdent(table)} t order by t.ctid offset $1 limit $2`,
      [offset, BATCH_ROWS]
    );
    if (!rows.length) break;
    const payload = JSON.stringify(rows.map((r) => r.row));
    await target.query(
      `insert into ${quoteIdent(table)} (${insertCols})${overrideClause}
       select ${insertCols} from jsonb_to_recordset($1::jsonb) as x(${recordDefs})`,
      [payload]
    );
    copied += rows.length;
    if (rows.length < BATCH_ROWS) break;
  }
  console.log(`  · ${table}: ${count(copied)} rows copied`);
  return copied;
}

async function hasAlwaysIdentity(client, table) {
  const { rows } = await client.query(
    `select 1
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = $1
        and a.attidentity = 'a' and a.attnum > 0
      limit 1`,
    [table]
  );
  return rows.length > 0;
}

async function identityColumns(client, table) {
  const { rows } = await client.query(
    `select column_name as name
       from information_schema.columns
      where table_schema = 'public' and table_name = $1
        and (is_identity = 'YES' or column_default like 'nextval(%')
      order by ordinal_position`,
    [table]
  );
  return rows.map((r) => r.name);
}

async function resetSequences(client, table) {
  for (const column of await identityColumns(client, table)) {
    await client.query(
      `select setval(
         pg_get_serial_sequence($1, $2),
         greatest(coalesce(max(${quoteIdent(column)}), 0), 1),
         coalesce(max(${quoteIdent(column)}), 0) > 0
       ) from ${quoteIdent(table)}`,
      [`public.${table}`, column]
    );
  }
}

async function main() {
  const sourceUrl = parseUrl("SOURCE_DATABASE_URL", process.env.SOURCE_DATABASE_URL);
  const targetValue = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
  const targetUrl = parseUrl(process.env.MIGRATION_DATABASE_URL ? "MIGRATION_DATABASE_URL" : "DATABASE_URL", targetValue);

  if (endpoint(sourceUrl) === endpoint(targetUrl)) {
    console.error("\n❌ Source and target point at the same database endpoint. Nothing was changed.");
    process.exit(1);
  }

  if (!DRY_RUN && !CONFIRMED) {
    console.error("\n⚠️  This replaces every app_* table on the target database.");
    console.error("   Re-run with --yes to confirm, or use --dry-run to inspect first:");
    console.error("     npm run db:migrate -- --dry-run");
    console.error("     npm run db:migrate -- --yes\n");
    process.exit(1);
  }

  const source = makePool("Source (old)", sourceUrl, "SOURCE_DATABASE_CA_CERT");
  const target = makePool("Target (new)", targetUrl, "TARGET_DATABASE_CA_CERT");

  try {
    console.log("→ Connecting…");
    await source.query("select 1");
    await target.query("select 1");

    const [sourceSize, targetSize] = await Promise.all([databaseSize(source), databaseSize(target)]);
    const sourceTables = await appTables(source);
    const targetTables = new Set(await appTables(target));
    const tables = TABLES.filter((t) => sourceTables.includes(t));

    console.log(`\nSource database size: ${sourceSize}`);
    console.log(`Target database size: ${targetSize}`);
    console.log(`Tables found: ${tables.length}\n`);

    if (!tables.length) {
      console.error("❌ No app_* tables found on the source database. Check SOURCE_DATABASE_URL.");
      process.exitCode = 1;
      return;
    }

    for (const table of TABLES) {
      if (!sourceTables.includes(table)) console.log(`  · ${table}: not present on the source, skipped`);
    }
    for (const table of sourceTables) {
      if (!TABLES.includes(table)) console.log(`  ! ${table}: not in the migration list, skipped`);
    }

    if (DRY_RUN) {
      console.log("\nDry run — row counts:");
      for (const table of tables) {
        const src = await rowCount(source, table);
        const dst = targetTables.has(table) ? await rowCount(target, table) : "missing";
        console.log(`  · ${table}: source ${count(src)} → target ${dst === "missing" ? "missing" : count(dst)}`);
      }
      console.log("\nNothing was changed. Re-run with --yes to copy.\n");
      return;
    }

    const schemaPath = path.join(root, "db", "schema.sql");
    console.log(`→ Creating/upgrading the target schema (${path.relative(root, schemaPath)})…`);
    await target.query(readFileSync(schemaPath, "utf8"));
    console.log("✓ Schema ready.");

    // The target must have every source table by now.
    const targetAfterSchema = new Set(await appTables(target));
    const missing = tables.filter((t) => !targetAfterSchema.has(t));
    if (missing.length) {
      console.error(`\n❌ Target is missing tables after db/schema.sql: ${missing.join(", ")}`);
      process.exitCode = 1;
      return;
    }

    const sourceClient = await source.connect();
    const targetClient = await target.connect();
    const snapshotCounts = {};
    try {
      console.log("\n→ Reading a consistent snapshot from the source…");
      await sourceClient.query("begin isolation level repeatable read read only");

      console.log("→ Replacing the target's app tables…");
      await targetClient.query("begin");
      const truncateList = [...targetAfterSchema].map(quoteIdent).join(", ");
      await targetClient.query(`truncate table ${truncateList} restart identity cascade`);

      for (const table of tables) {
        const columns = await columnsFor(targetClient, table);
        const override = await hasAlwaysIdentity(targetClient, table);
        snapshotCounts[table] = await copyTable(sourceClient, targetClient, table, columns, override);
        await resetSequences(targetClient, table);
      }

      await sourceClient.query("commit");
      await targetClient.query("commit");
      console.log("✓ Copy committed.");
    } catch (err) {
      try {
        await sourceClient.query("rollback");
      } catch {}
      try {
        await targetClient.query("rollback");
      } catch {}
      throw err;
    } finally {
      sourceClient.release();
      targetClient.release();
    }

    console.log("\n→ Verifying row counts…");
    let ok = true;
    for (const table of tables) {
      const src = snapshotCounts[table] ?? 0;
      const dst = await rowCount(target, table);
      const same = String(src) === String(dst);
      if (!same) ok = false;
      console.log(`  ${same ? "✓" : "✗"} ${table}: source snapshot ${count(src)}, target ${count(dst)}`);
    }
    for (const table of targetAfterSchema) {
      if (!tables.includes(table)) {
        const dst = await rowCount(target, table);
        console.log(`  · ${table}: target-only, ${count(dst)} rows (left empty)`);
      }
    }

    if (!ok) {
      console.error("\n❌ Row counts differ — the copy is incomplete.");
      process.exitCode = 1;
      return;
    }

    console.log("\n🎉 Migration complete. The target is an exact copy of the source app tables.");
    console.log("   Make sure every old app tab is closed, then point the deployment's DATABASE_URL at");
    console.log("   the target (Supabase transaction pooler), redeploy, sign in and spot-check a few screens.\n");
  } finally {
    await source.end().catch(() => {});
    await target.end().catch(() => {});
  }
}

main().catch((err) => {
  console.error("\n❌ Migration failed:", err instanceof Error ? err.message : err);
  console.error("   The target transaction was rolled back; the source was never modified.\n");
  process.exitCode = 1;
});
