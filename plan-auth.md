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
  → OUR ONLY CODE: email_verified && email ∈ staff allowlist ?
  → Better Auth writes user + session rows to Postgres,
    sets HttpOnly Secure cookie (__Secure-better-auth.session_token)
  → every admin page/action calls auth.api.getSession() server-side
```

Sign-out deletes the DB session row → **instantly revocable** (fire someone, out immediately).

## 3. Security checklist

- **Deny by default** — only emails in the `staff` table get in; require Google's `email_verified: true`. Zero open registration.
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

- Better Auth + Drizzle adapter → `user`, `session`, `account` tables generated via their schema helper into our migrations.
- `signIn` hook = the allowlist check (one small function).
- Effort: ~1 file of config + allowlist hook + route guard ≈ **half a day**.
- Slots into **M0/M1** (admin needs it from the start).
