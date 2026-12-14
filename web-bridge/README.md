# Clerk Auth + Neon Postgres Data API Setup Guide

This drop-in kit lets your **separate website repository** and this **Chrome extension** share identical Clerk user accounts (`sub`) and Postgres rows via **Neon Data API + Row-Level Security (RLS)**—with **zero Clerk Secret Keys (`sk_...`) or database owner connection strings** inside the extension bundle.

---

## 1. Run the Neon Postgres Migration

Apply [`neon/migrations/001_candidate_sync.sql`](../neon/migrations/001_candidate_sync.sql) against your Neon database (via Neon SQL Editor or `psql "$DATABASE_URL" -f neon/migrations/001_candidate_sync.sql`):

- Creates `candidate_profiles`, `saved_answers`, and `applied_jobs` keyed by Clerk's string `user_id TEXT`.
- Enables RLS on every table and grants `SELECT, INSERT, UPDATE, DELETE` to `authenticated`.
- Creates strict `(SELECT auth.user_id()) = user_id` policies on all three tables without `SECURITY DEFINER` helpers.

---

## 2. Configure Neon Data API + Clerk JWKS

1. In the **Neon Console -> Data API** (or via Neon CLI / API):
   - Enable the **Data API** for your database/branch and copy your **Data API URL** (e.g. `https://ep-xxxxx.apirest.us-east-2.aws.neon.tech/neondb/rest/v1`).
   - Set **Auth Provider**: `authProvider: "external"`.
   - Set **JWKS URL** to your Clerk Frontend API JWKS endpoint:
     ```text
     https://{YOUR_CLERK_DOMAIN}/.well-known/jwks.json
     ```
2. In **Clerk Dashboard -> Configure -> JWT Templates**:
   - Create a new template named **`neon`**.
   - Include the Postgres `authenticated` role claim inside the Claims JSON:
     ```json
     {
       "role": "authenticated",
       "email": "{{user.primary_email_address}}"
     }
     ```
   - Save the template (`CLERK_JWT_TEMPLATE: 'neon'`).

---

## 3. Configure Allowed Origins & Native API in Clerk

Chrome extension requests originate from `chrome-extension://<EXTENSION_ID>`.

1. **Pin your Extension ID during development (recommended)**:
   - Pack or generate a public key in Chrome (`chrome://extensions`) and set `"key": "<YOUR_BASE64_PUBLIC_KEY>"` in `extension/manifest.json` so `<EXTENSION_ID>` never changes across reloads.
2. **Allow the Chrome Extension origin in Clerk Backend API**:

   **Development (`sk_test_...`)**:
   ```bash
   curl -X PATCH https://api.clerk.com/v1/instance \
     -H "Authorization: Bearer sk_test_YOUR_SECRET_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "allowed_origins": [
         "http://localhost:3000",
         "chrome-extension://YOUR_EXTENSION_ID"
       ]
     }'
   ```

   **Production (`sk_live_...`)**:
   ```bash
   curl -X PATCH https://api.clerk.com/v1/instance \
     -H "Authorization: Bearer sk_live_YOUR_SECRET_KEY" \
     -H "Content-Type: application/json" \
     -d '{
       "allowed_origins": [
         "https://YOUR_WEB_APP_DOMAIN",
         "chrome-extension://YOUR_EXTENSION_ID"
       ]
     }'
   ```

3. **Enable Native API (Production Clerk Instance)**:
   - Under **Clerk Dashboard -> Configure -> Native applications (or Settings -> API / Client)**, ensure **Native API** is enabled for your production instance (`sk_live_...`) so Chrome extension session / token flows succeed.

---

## 4. Add `/auth/extension` Route in the Separate Website Repo

1. Copy [`web-bridge/extension-auth-bridge.js`](./extension-auth-bridge.js) into your website repo (for example `src/lib/extension-auth-bridge.js`).
2. Mount a page at `/auth/extension` (Next.js `app/auth/extension/page.tsx` or React Router `<Route path="/auth/extension" />`):
   ```tsx
   'use client';
   import { useEffect, useState } from 'react';
   import { useClerk, useSession, useUser } from '@clerk/clerk-react'; // or '@clerk/nextjs'
   import { handleExtensionAuthBridge } from '@/lib/extension-auth-bridge';

   export default function ExtensionAuthPage() {
     const { openSignIn } = useClerk();
     const { isLoaded, session } = useSession();
     const { user } = useUser();
     const [status, setStatus] = useState('Connecting to extension...');

     useEffect(() => {
       if (!isLoaded) return;
       handleExtensionAuthBridge({
         session,
         user,
         openSignIn,
         jwtTemplate: 'neon',
         onStatus: setStatus
       });
     }, [isLoaded, session, user, openSignIn]);

     return <div style={{ padding: 32, fontFamily: 'sans-serif' }}>{status}</div>;
   }
   ```
3. Ensure your website's origin matches `externally_connectable.matches` in `extension/manifest.json` and `WEB_APP_ORIGIN` in `extension/src/shared/authConfig.js`.

---

## 5. Update Public Extension Config

Edit **`extension/src/shared/authConfig.js`** (the single public config file; never put `sk_test_...`, `sk_live_...`, or Postgres owner passwords in `extension/`):

- `WEB_APP_ORIGIN`: your website origin (e.g. `https://app.yourdomain.com` or `http://localhost:3000`)
- `CLERK_FRONTEND_API`: `https://clerk.yourdomain.com` (or `https://xxx.clerk.accounts.dev`)
- `NEON_DATA_API_URL`: `https://ep-xxx.apirest.<region>.aws.neon.tech/<db>/rest/v1`
- Update matching origins in `extension/manifest.json` -> `externally_connectable.matches` and `host_permissions`.
