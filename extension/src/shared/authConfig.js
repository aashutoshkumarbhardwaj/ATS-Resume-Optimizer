/**
 * Public Authentication & Neon Data API Configuration for Chrome Extension.
 *
 * SECURITY RULE:
 * - Never place Clerk Secret Keys (`sk_test_...` / `sk_live_...`) or Postgres owner
 *   connection strings in this file or anywhere inside `extension/`.
 * - Keep only public client identifiers and endpoints here.
 */
(function (globalScope) {
    const DEFAULT_AUTH_CONFIG = {
        WEB_APP_ORIGIN: 'http://localhost:3000',
        ALLOWED_WEB_APP_ORIGINS: [
            'http://localhost:3000',
            'https://job-orbit-flax.vercel.app',
            'https://YOUR_WEB_APP_DOMAIN'
        ],
        AUTH_REDIRECT_PATH: '/auth/extension',
        DASHBOARD_PATH: '/',
        CLERK_FRONTEND_API: 'https://YOUR_CLERK_FRONTEND_API',
        CLERK_JWT_TEMPLATE: 'neon',
        NEON_DATA_API_URL: 'https://YOUR_NEON_DATA_API_HOST/neondb/rest/v1',
        EXTENSION_ID: (typeof chrome !== 'undefined' && chrome.runtime?.id) ? chrome.runtime.id : 'YOUR_EXTENSION_ID',
        TOKEN_REFRESH_THRESHOLD_MS: 30000
    };

    function getOrigin(urlOrOrigin = '') {
        const raw = String(urlOrOrigin || '').trim();
        if (!raw) return '';
        try {
            return new URL(raw).origin.toLowerCase();
        } catch (e) {
            return '';
        }
    }

    function isPlaceholderValue(val = '') {
        return !val || /YOUR_(?:WEB_APP_DOMAIN|CLERK_FRONTEND_API|NEON_DATA_API_HOST|EXTENSION_ID)/i.test(String(val));
    }

    function isAllowedWebOrigin(senderOriginOrUrl = '', config = DEFAULT_AUTH_CONFIG) {
        const parsedOrigin = getOrigin(senderOriginOrUrl);
        if (!parsedOrigin) return false;
        const cfg = config || DEFAULT_AUTH_CONFIG;
        const candidates = [cfg.WEB_APP_ORIGIN, ...(Array.isArray(cfg.ALLOWED_WEB_APP_ORIGINS) ? cfg.ALLOWED_WEB_APP_ORIGINS : [])];
        for (const c of candidates) {
            if (isPlaceholderValue(c)) continue;
            const allowedOrigin = getOrigin(c);
            if (allowedOrigin && allowedOrigin === parsedOrigin) {
                return true;
            }
        }
        return false;
    }

    const exported = {
        ...DEFAULT_AUTH_CONFIG,
        getOrigin,
        isPlaceholderValue,
        isAllowedWebOrigin
    };

    if (typeof globalScope !== 'undefined') {
        globalScope.JobOrbitAuthConfig = exported;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
