# TRACE Company HQ provisioning

The named `CompanyHQ` Worker entrypoint provisions actual TRACE D1 companies and users. TRACE's public Worker never routes /companies to this entrypoint. HQ must authenticate the owner, enforce the same-origin mutation policy and pass the authenticated actor only through its server-side binding. Do not add a public route or rely on the actor header as public HTTP authentication.

In the HQ Worker's config, bind `TRACE_ADMIN` to Worker `trace`, named entrypoint `CompanyHQ`:

```toml
[[services]]
binding = "TRACE_ADMIN"
service = "trace"
entrypoint = "CompanyHQ"
```

Use `https://trace.hq.internal` as the service request origin with `X-Reylex-Actor`. Routes:
- GET /companies and POST /companies ({id,name,plan,seat_limit,administrator:{name,email,username,password}})
- PATCH /companies/:id ({name?,plan?,seat_limit?})
- GET /companies/:id/users and POST /companies/:id/users ({name,email,username,password,role})
- PATCH /companies/:id/users/:id ({role?,active?,password?})

Passwords are never returned or audited. New or replacement passwords require 12–128 characters. Out-of-scope IDs return 404. Seat limits use D1 triggers and count active user accounts; deactivation or password replacement revokes TRACE sessions and reset links. The last active administrator cannot be removed or demoted. READ results omit password and link fields; writes record the HQ actor, company and affected user in TRACE's audit table.

Company IDs are case-insensitive on input and normalized to uppercase as TRACE login expects. Existing self-service trials retain their trial end dates; HQ-created companies are company-managed and do not inherit a time-limited trial. The plan and role fields describe account metadata, not payments, live OT access, or dashboard feature permissions. The dashboard and connector data remain illustrative. Do not use this as a commercial launch security sign-off.

## Rollout
1. Confirm the target Worker is `trace` and its `DB` is production `trace-db`; take a Time Travel bookmark or backup.
2. Apply `migrations/0002_company_hq.sql` using tracked D1 migrations before deploying this code. It is additive but must run only once; do not rerun individual ALTERs. Legacy auth works with the new schema. The updated code requires it.
3. Deploy TRACE and only then add the named binding to HQ. Verify existing trial login/expiry in a disposable QA account; verify a disposable HQ-created company and user can sign in to TRACE before rolling out.
4. For a code rollback, revert the Worker, not the database. Stop HQ provisioning first. Older TRACE Workers do not honor the company-managed mode after rollback.

Run `node tests/company-hq.mjs` in Node.js 24+ for in-memory SQLite/D1-style business-logic tests. This does not simulate Cloudflare binding routing; verify that separately in an approved test deployment.
