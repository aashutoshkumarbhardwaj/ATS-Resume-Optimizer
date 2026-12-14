/**
 * Drop-in Chrome Extension Auth Bridge for Separate Website Repo (/auth/extension)
 *
 * Compatible with React, Next.js (App Router / Pages Router), and Vite apps using Clerk:
 * - @clerk/clerk-react (`useAuth`, `useUser`, `useSession`)
 * - @clerk/nextjs (`useAuth`, `useUser`, `useSession`)
 * - Vanilla window.Clerk
 *
 * Usage (Next.js / React page at route `/auth/extension`):
 *
 *   import { useEffect, useState } from 'react';
 *   import { useClerk, useSession, useUser } from '@clerk/clerk-react';
 *   import { handleExtensionAuthBridge } from './extension-auth-bridge';
 *
 *   export default function ExtensionAuthPage() {
 *     const { openSignIn } = useClerk();
 *     const { isLoaded, session } = useSession();
 *     const { user } = useUser();
 *     const [status, setStatus] = useState('Checking session...');
 *
 *     useEffect(() => {
 *       if (!isLoaded) return;
 *       handleExtensionAuthBridge({ session, user, openSignIn, onStatus: setStatus });
 *     }, [isLoaded, session, user]);
 *
 *     return <main><p>{status}</p></main>;
 *   }
 */

export async function handleExtensionAuthBridge({
    session = null,
    user = null,
    openSignIn = null,
    jwtTemplate = 'neon',
    expectedExtId = null,
    onStatus = () => {}
} = {}) {
    if (typeof window === 'undefined') return { ok: false, reason: 'no_window' };

    const params = new URLSearchParams(window.location.search);
    const extId = params.get('extId') || expectedExtId || '';
    const state = params.get('state') || '';
    const mode = params.get('mode') || 'interactive';

    if (!extId || !state) {
        onStatus('Missing extension handoff parameters (extId / state). Open this page from the Chrome extension.');
        return { ok: false, reason: 'missing_params' };
    }

    // Resolve live Clerk instances if React hooks were not passed directly
    const clerkGlobal = window.Clerk || null;
    const activeSession = session || clerkGlobal?.session || null;
    const activeUser = user || clerkGlobal?.user || null;

    if (!activeSession || !activeUser) {
        if (mode === 'silent') {
            onStatus('Silent token refresh skipped (signed out on web).');
            return { ok: false, reason: 'signed_out_silent' };
        }
        onStatus('Redirecting to Clerk sign-in...');
        const returnUrl = window.location.href;
        if (typeof openSignIn === 'function') {
            openSignIn({ forceRedirectUrl: returnUrl, fallbackRedirectUrl: returnUrl });
        } else if (clerkGlobal && typeof clerkGlobal.redirectToSignIn === 'function') {
            clerkGlobal.redirectToSignIn({ redirectUrl: returnUrl });
        }
        return { ok: false, reason: 'sign_in_prompted' };
    }

    onStatus('Minting secure Neon sync token...');
    let token = null;
    try {
        token = await activeSession.getToken({ template: jwtTemplate });
    } catch (err) {
        onStatus(`Failed to retrieve Clerk "${jwtTemplate}" JWT template: ${err?.message || err}`);
        return { ok: false, reason: 'token_error', error: err };
    }

    if (!token) {
        onStatus(`Clerk session did not return a "${jwtTemplate}" JWT. Check JWT Templates in Clerk Dashboard.`);
        return { ok: false, reason: 'empty_token' };
    }

    let expiresAt = Date.now() + 55 * 1000;
    try {
        const parts = token.split('.');
        if (parts.length === 3) {
            const payloadJson = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
            if (typeof payloadJson.exp === 'number') {
                expiresAt = payloadJson.exp * 1000;
            }
        }
    } catch (e) {}

    const primaryEmail =
        activeUser.primaryEmailAddress?.emailAddress ||
        activeUser.emailAddresses?.[0]?.emailAddress ||
        '';

    const payload = {
        type: 'CLERK_EXT_AUTH_COMPLETE',
        state,
        mode,
        user: {
            id: activeUser.id,
            email: primaryEmail,
            fullName: activeUser.fullName || [activeUser.firstName, activeUser.lastName].filter(Boolean).join(' ').trim() || primaryEmail
        },
        token,
        expiresAt
    };

    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        onStatus('Chrome extension messaging API unavailable on this browser/origin. Check manifest externally_connectable.');
        return { ok: false, reason: 'no_chrome_runtime' };
    }

    return new Promise((resolve) => {
        try {
            chrome.runtime.sendMessage(extId, payload, (response) => {
                const err = chrome.runtime?.lastError;
                if (err || !response?.success) {
                    const msg = err?.message || response?.error || 'Extension rejected handoff';
                    onStatus(`Extension handoff failed: ${msg}`);
                    resolve({ ok: false, reason: 'extension_rejected', error: msg });
                    return;
                }
                onStatus('Signed in! Returning to Job Orbit extension...');
                resolve({ ok: true, response });
            });
        } catch (err) {
            onStatus(`Extension handoff error: ${err?.message || err}`);
            resolve({ ok: false, reason: 'send_error', error: err });
        }
    });
}
