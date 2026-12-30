# Plan — Authentication & Security

> Decision: **Better Auth + Google OAuth only**, break-glass = **2 allowlisted Google accounts** (2026-12-16)

## 1. Why this design

- Auth.js/NextAuth is in **maintenance mode** (Better Auth took over the project, 2025) → for new apps in 2026, **Better Auth** is the recommended library.
- Google sign-in means **no custom credential code**: no password storage/hashing, no reset flows, no email verification, no MFA implementation, no lockout logic, no session tables.
- Self-hosted and $0: sessions live in **our** Postgres (no auth vendor).

Rejected alternatives:

- **Clerk / Auth0** — vendor dependency + free-tier constraints at this scale.
- **Supabase Auth** — pairs badly with Neon.
- **Credentials provider** — exactly the custom code we're avoiding.

## 2. Sign-in flow

```
Staff → /admin/login → "Continue with Google"
  → Better Auth redirects to Google (auth code + state + PKCE — handled by lib)
  → Google consent → callback /api/auth/callback/google
  → lib validates state, PKCE, ID token (iss/aud/exp/signature)
  → OUR ONLY CODE: email_verified && normalized email ∈ active staff_users.approved_email ?
  → Better Auth writes user + session rows to Postgres,
    sets HttpOnly Secure cookie (__Secure-better-auth.session_token)
  → every admin page/action calls auth.api.getSession() server-side
```

Sign-out deletes the DB session row → **instantly revocable** (fire someone, out immediately).

## 3. Security checklist

- **Deny by default** — only normalized emails in active `staff_users.approved_email` get in; require Google's `email_verified: true`. Zero open registration.
- **Defense in depth** — route guard on `/admin/*` (proxy/middleware) **and** `getSession()` inside every admin server action. Never trust the client, never rely on hidden UI.
- **DB sessions, not JWT** — revocable per device; "sign out everywhere" = one delete.
- **Rate limiting** — Better Auth built-in limiter on auth routes (+ Upstash for global).
- **Secrets** — `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `BETTER_AUTH_SECRET` in Vercel env only, never the repo; rotate on leak.
- **Google Cloud OAuth app** — exact redirect-URI allowlist (prod + localhost only); staff emails added as test users; basic `openid email profile` scopes need **no Google verification**.
- **Preview deploys** — block `/admin` on non-production hostnames (preview URLs are accessible to anyone with the link).
- **Audit log** — `who / when / what` on every admin mutation (own table).
- **Roles** — `owner` (staff, hours, config) vs `staff` (reservations only), checked server-side in each action.
- **Break-glass** — allowlist **2 Google accounts** (owner + backup). Lost/locked owner account still has a way in; no custom emergency login.
- **Cookie defaults** — HttpOnly, Secure, SameSite=Lax (library default).

## 4. Google Cloud setup (one-time, ~10 min)

1. console.cloud.google.com → new project → OAuth consent screen (External, scopes `openid email profile`).
2. Credentials → OAuth client ID → Web application → redirect URIs:
   - `https://<prod-domain>/api/auth/callback/google`
   - `http://localhost:3000/api/auth/callback/google`
3. Copy ID + secret into Vercel project env vars.
4. Add owner + backup Google emails as test users.

## 5. Implementation notes

- Better Auth + Drizzle adapter → `user`, `session`, `account`, `verification` and required library tables generated via their schema helper into our migrations.
- `signIn` hook = the allowlist check (one small function).
- Effort: ~1 file of config + allowlist hook + route guard ≈ **half a day**.
- Slots into **M0/M1** (admin needs it from the start).


## 6. Application authorization model

This section clarifies the allowlist and role checks described above. Better Auth authenticates a person and manages identity/session records; it is not the application's complete staff authorization database.

- Maintain `staff_users.id` as a domain UUID PK, `approved_email` as a normalized unique text allowlist entry, and `user_id` as a nullable unique text FK to Better Auth `user.id`. After first verified sign-in, bind the approved record atomically without overwriting an existing different user ID; require an active bound staff record for privileged access. Store `role`, `is_active` and timestamps there. Verify the generated Better Auth ID type at M1 before applying the application FK.
- After Google OAuth identity verification, allow sign-in only when the verified identity maps to an active staff record. Do not rely solely on an email string in a loosely defined `staff` table.
- Resolve the current Better Auth session on the server, then load the corresponding active `staff_users` record before authorizing protected operations.
- Enforce role permissions in every server action, route handler, and other server-side mutation. Middleware/route guards improve navigation UX but are not a security boundary by themselves.
- `owner` may manage staff, operating hours, closures, tables, and restaurant configuration. `staff` may manage reservations within the permitted workflow. Keep the permission matrix explicit and test denied actions.
- Disabling a staff record must block subsequent privileged requests even if a session cookie still exists. Revoke active sessions as part of offboarding where supported.
- Record staff actor, action, target, and timestamp in `audit_log` for sensitive mutations. Never log OAuth tokens, session tokens, or secrets.

The exact schema and reservation transaction rules are in [plan-database.md](plan-database.md).

