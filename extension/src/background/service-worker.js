console.log("========== SERVICE WORKER LOADED ==========");
console.log(new Date().toISOString());

/**
 * Background Service Worker - Fixed Version
 * Handles background tasks, message passing, and API communication
 * 
 * Fixes:
 * - Offloads long-running tasks from popup
 * - Handles file processing
 * - Manages API calls
 * - Single response pattern
 * - Auto token refresh scheduler
 * - 401 retry logic
 * - Graceful module loading with fallbacks
 */

// Import required modules (dynamically loaded via importScripts in Manifest V3)
// These are loaded synchronously before the rest of the script runs
const ModuleAvailability = {
    sessionManager: false,
    tokenRefreshScheduler: false,
    apiClient: false,
    storageCleanup: false,
    storageConsolidation: false,
    storageUtil: false,
    tokenVerifier: false,
    dataSyncManager: false
};

try {
    importScripts('../utils/StorageUtil.js');
    ModuleAvailability.storageUtil = typeof StorageUtil !== 'undefined';
    console.log('[ServiceWorker] ✅ storageUtil loaded:', ModuleAvailability.storageUtil);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load storageUtil:', error.message);
}

try {
    importScripts('../utils/TokenVerifier.js');
    ModuleAvailability.tokenVerifier = typeof TokenVerifier !== 'undefined';
    console.log('[ServiceWorker] ✅ tokenVerifier loaded:', ModuleAvailability.tokenVerifier);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load tokenVerifier:', error.message);
}

try {
    importScripts('../utils/DataSyncManager.js');
    ModuleAvailability.dataSyncManager = typeof DataSyncManager !== 'undefined';
    console.log('[ServiceWorker] ✅ dataSyncManager loaded:', ModuleAvailability.dataSyncManager);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load dataSyncManager:', error.message);
}

try {
    importScripts('../utils/SessionManager.js');
    ModuleAvailability.sessionManager = typeof SessionManager !== 'undefined';
    console.log('[ServiceWorker] ✅ sessionManager loaded:', ModuleAvailability.sessionManager);
    console.log(typeof SessionManager);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load sessionManager:', error.message);
}

try {
    importScripts('../utils/StorageConsolidation.js');
    ModuleAvailability.storageConsolidation = typeof StorageConsolidation !== 'undefined';
    console.log('[ServiceWorker] ✅ storageConsolidation loaded:', ModuleAvailability.storageConsolidation);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load storageConsolidation:', error.message);
}

try {
    importScripts('tokenRefreshScheduler.js');
    ModuleAvailability.tokenRefreshScheduler = typeof TokenRefreshScheduler !== 'undefined';
    console.log('[ServiceWorker] ✅ tokenRefreshScheduler loaded:', ModuleAvailability.tokenRefreshScheduler);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load tokenRefreshScheduler:', error.message);
}

try {
    importScripts('../utils/apiClient.js');
    ModuleAvailability.apiClient = typeof APIClient !== 'undefined';
    console.log('[ServiceWorker] ✅ apiClient loaded:', ModuleAvailability.apiClient);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load apiClient:', error.message);
}

try {
    importScripts('../migrations/storageCleanup.js');
    ModuleAvailability.storageCleanup = typeof StorageCleanup !== 'undefined';
    console.log('[ServiceWorker] ✅ storageCleanup loaded:', ModuleAvailability.storageCleanup);
} catch (error) {
    console.error('[ServiceWorker] ⚠️ Failed to load storageCleanup:', error.message);
}

try {
    importScripts('../shared/authConfig.js', '../shared/clerkNeonSync.js');
} catch (error) {
    console.warn('[ServiceWorker] ⚠️ Clerk/Neon shared scripts notice:', error.message);
}

console.log('[ServiceWorker] Module availability:', ModuleAvailability);

// Import config - CONFIG object will be available globally if config.js is loaded
// For service worker, we define CONFIG locally since it doesn't load HTML with scripts
const CONFIG = {
    API_BASE_URL: 'https://ats-resume-optimizer-359j.onrender.com/api',
    EXTENSION_ID: chrome.runtime.id
};

// Track active tabs to detect switches & fast job-portal context for auto-closing Side Panel
let lastActiveTab = null;
let cachedFocusAutofillSettings = { globalMode: 'auto', siteOverrides: {} };
let sidePanelPinned = false;
const tabJobPortalCache = new Map();
const manualOpenedTabs = new Set();
let lastActiveJobContext = { tabId: null, hostname: '', isJobPortal: false, url: '' };
let _tabSwitchDebounceTimer = null;

// Clerk Redirect Auth + Neon Sync Controller State
let _pendingAuthFallback = null;
let _inFlightTokenRefresh = null;
const _refreshWaiters = [];
const _swClerkNeonSync = (typeof ClerkNeonSyncClient !== 'undefined')
    ? new ClerkNeonSyncClient()
    : null;

function _getSwAuthConfig() {
    if (typeof JobOrbitAuthConfig !== 'undefined') return JobOrbitAuthConfig;
    if (typeof globalThis !== 'undefined' && globalThis.JobOrbitAuthConfig) return globalThis.JobOrbitAuthConfig;
    return {
        WEB_APP_ORIGIN: 'http://localhost:3000',
        ALLOWED_WEB_APP_ORIGINS: ['http://localhost:3000', 'https://job-orbit-flax.vercel.app'],
        AUTH_REDIRECT_PATH: '/auth/extension',
        TOKEN_REFRESH_THRESHOLD_MS: 30000,
        isAllowedWebOrigin: (origin) => Boolean(origin && ['http://localhost:3000', 'https://job-orbit-flax.vercel.app'].includes(String(origin).toLowerCase()))
    };
}

function generateAuthNonce() {
    try {
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
            const bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
            return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        }
    } catch (e) {}
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

async function storePendingAuthState(stateObj) {
    _pendingAuthFallback = stateObj;
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.set) {
        try {
            await chrome.storage.session.set({ pendingAuthState: stateObj });
        } catch (e) {}
    }
}

async function readPendingAuthState() {
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
        try {
            const res = await chrome.storage.session.get(['pendingAuthState']);
            if (res?.pendingAuthState) return res.pendingAuthState;
        } catch (e) {}
    }
    return _pendingAuthFallback;
}

async function clearPendingAuthState() {
    _pendingAuthFallback = null;
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.remove) {
        try {
            await chrome.storage.session.remove(['pendingAuthState']);
        } catch (e) {}
    }
}

async function startRedirectLogin({ mode = 'interactive', tabId = null, webAppOriginOverride = '' } = {}) {
    const cfg = _getSwAuthConfig();
    const state = generateAuthNonce();
    const extId = (typeof chrome !== 'undefined' && chrome.runtime?.id) ? chrome.runtime.id : (cfg.EXTENSION_ID || '');
    const origin = (webAppOriginOverride || cfg.WEB_APP_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
    const path = cfg.AUTH_REDIRECT_PATH || '/auth/extension';
    const qs = new URLSearchParams({ extId, state });
    if (mode === 'silent') qs.set('mode', 'silent');
    const authUrl = `${origin}${path}?${qs.toString()}`;

    let returnTabId = tabId;
    if (!returnTabId && typeof chrome !== 'undefined' && chrome.tabs?.query) {
        try {
            const tabs = await new Promise((r) => chrome.tabs.query({ active: true, currentWindow: true }, (t) => r(Array.isArray(t) ? t : [])));
            if (tabs[0]?.id) returnTabId = tabs[0].id;
        } catch (e) {}
    }

    const pendingRecord = {
        pendingAuthState: state,
        startedAt: Date.now(),
        mode,
        returnTabId: returnTabId || null,
        authTabId: null
    };
    await storePendingAuthState(pendingRecord);

    if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
        try {
            const created = await new Promise((resolve) => {
                chrome.tabs.create({ url: authUrl, active: mode !== 'silent' }, (t) => resolve(t || null));
            });
            if (created?.id) {
                pendingRecord.authTabId = created.id;
                await storePendingAuthState(pendingRecord);
            }
        } catch (e) {}
    }
    return { success: true, state, url: authUrl, mode };
}

async function handleExternalClerkAuthComplete(request = {}, sender = {}) {
    const cfg = _getSwAuthConfig();
    const senderOrigin = sender?.origin || sender?.url || '';
    if (!cfg.isAllowedWebOrigin(senderOrigin, cfg)) {
        return { success: false, error: 'Unauthorized sender origin' };
    }

    const pending = await readPendingAuthState();
    const expectedState = pending?.pendingAuthState || '';
    const isFresh = Boolean(pending?.startedAt && (Date.now() - Number(pending.startedAt)) <= 10 * 60 * 1000);
    if (!expectedState || !request.state || request.state !== expectedState || !isFresh) {
        return { success: false, error: 'Invalid or expired auth state nonce' };
    }
    if (!request.token || !request.user?.id) {
        return { success: false, error: 'Missing Clerk user or Neon JWT token' };
    }

    await clearPendingAuthState();

    const authSession = {
        user: {
            id: String(request.user.id),
            email: String(request.user.email || ''),
            fullName: String(request.user.fullName || '')
        },
        token: String(request.token),
        expiresAt: Number(request.expiresAt) || (Date.now() + 55000),
        updatedAt: new Date().toISOString()
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
        await new Promise((resolve) => {
            chrome.storage.local.set({
                authSession,
                jobOrbitSession: { token: authSession.token, user: authSession.user, expiresAt: authSession.expiresAt }
            }, resolve);
        });
    }

    const closeTabId = sender?.tab?.id || pending?.authTabId;
    if (closeTabId && typeof chrome !== 'undefined' && chrome.tabs?.remove) {
        try {
            const p = chrome.tabs.remove(closeTabId);
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) {}
    }
    if (pending?.mode !== 'silent' && pending?.returnTabId && typeof chrome !== 'undefined' && chrome.tabs?.update) {
        try {
            const p = chrome.tabs.update(pending.returnTabId, { active: true });
            if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (e) {}
    }

    while (_refreshWaiters.length > 0) {
        const resolveWaiter = _refreshWaiters.shift();
        try { resolveWaiter({ success: true, session: authSession }); } catch (e) {}
    }

    try {
        chrome.runtime?.sendMessage?.({ type: 'AUTH_SESSION_UPDATED', session: authSession })?.catch?.(() => {});
    } catch (e) {}

    if (_swClerkNeonSync) {
        void _swClerkNeonSync.pullLatestFromNeon({ session: authSession }).catch(() => {});
    }
    return { success: true, session: authSession };
}

async function requestTokenRefresh() {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        try {
            const res = await new Promise((r) => chrome.storage.local.get(['authSession'], (d) => r(d || {})));
            const sess = res?.authSession;
            const cfg = _getSwAuthConfig();
            if (sess?.token && Number(sess.expiresAt || 0) - Date.now() > (cfg.TOKEN_REFRESH_THRESHOLD_MS || 30000)) {
                return { success: true, session: sess, cached: true };
            }
        } catch (e) {}
    }

    if (_inFlightTokenRefresh) return _inFlightTokenRefresh;

    _inFlightTokenRefresh = (async () => {
        try {
            const waiter = new Promise((resolve) => {
                const timer = setTimeout(async () => {
                    const pending = await readPendingAuthState();
                    if (pending?.mode === 'silent' && pending?.authTabId && typeof chrome !== 'undefined' && chrome.tabs?.remove) {
                        try { chrome.tabs.remove(pending.authTabId)?.catch?.(() => {}); } catch (e) {}
                    }
                    await clearPendingAuthState();
                    resolve({ success: false, offline: true, reason: 'refresh_timeout' });
                }, 6000);
                _refreshWaiters.push((result) => {
                    clearTimeout(timer);
                    resolve(result);
                });
            });
            await startRedirectLogin({ mode: 'silent' });
            return await waiter;
        } finally {
            _inFlightTokenRefresh = null;
        }
    })();

    return _inFlightTokenRefresh;
}

async function handleSignOut() {
    await clearPendingAuthState();
    if (_swClerkNeonSync) {
        await _swClerkNeonSync.clearUserScopedCache();
    } else if (typeof chrome !== 'undefined' && chrome.storage?.local?.remove) {
        await new Promise((resolve) => chrome.storage.local.remove(['authSession', 'jobOrbitSession', 'activePersona', 'autofillProfile', 'userProfile', 'qa_cache', 'ai_memory', 'appliedJobIds'], resolve));
    }
    try {
        chrome.runtime?.sendMessage?.({ type: 'AUTH_SESSION_UPDATED', session: null })?.catch?.(() => {});
    } catch (e) {}
    return { success: true };
}

function normalizeSwHostname(urlOrHost = '') {
    let raw = String(urlOrHost || '').trim().toLowerCase();
    if (!raw) return '';
    if (raw.includes('://')) {
        try { raw = new URL(raw).hostname.toLowerCase(); } catch (e) { }
    } else {
        raw = raw.split('/')[0].split(':')[0];
    }
    return raw.replace(/^www\./, '');
}

function classifyTabJobPortalFast(rawUrl = '', tabId = null, overrideFocusSettings = null) {
    const urlStr = String(rawUrl || '').trim();
    if (!urlStr || !/^https?:\/\//i.test(urlStr)) {
        return { isJobPortal: false, hostname: normalizeSwHostname(urlStr), portalName: '', reason: 'non_http' };
    }
    const href = urlStr.toLowerCase();
    let hostname = '';
    let pathname = '';
    try {
        const parsed = new URL(urlStr);
        hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
        pathname = parsed.pathname.toLowerCase();
    } catch (e) {
        hostname = normalizeSwHostname(urlStr);
    }

    const focusCfg = overrideFocusSettings || cachedFocusAutofillSettings || {};
    const siteOvr = focusCfg?.siteOverrides?.[hostname];
    if (siteOvr === 'on') {
        return { isJobPortal: true, hostname, portalName: hostname, reason: 'site_override_on' };
    }
    if (siteOvr === 'off') {
        return { isJobPortal: false, hostname, portalName: hostname, reason: 'site_override_off' };
    }

    const atsHosts = [
        ['greenhouse.io', 'Greenhouse'],
        ['lever.co', 'Lever'],
        ['myworkdayjobs.com', 'Workday'],
        ['workday.com', 'Workday'],
        ['ashbyhq.com', 'AshbyHQ'],
        ['smartrecruiters.com', 'SmartRecruiters'],
        ['workable.com', 'Workable'],
        ['icims.com', 'iCIMS'],
        ['jobvite.com', 'Jobvite'],
        ['breezy.hr', 'Breezy HR'],
        ['bamboohr.com', 'BambooHR'],
        ['recruitee.com', 'Recruitee'],
        ['applytojob.com', 'JazzHR'],
        ['rippling.com', 'Rippling'],
        ['taleo.net', 'Taleo'],
        ['successfactors', 'SuccessFactors'],
        ['csod.com', 'Cornerstone'],
        ['dayforcehcm.com', 'Dayforce'],
        ['ultipro.com', 'UKG Pro'],
        ['paylocity.com', 'Paylocity'],
        ['wellfound.com', 'Wellfound'],
        ['naukri.com', 'Naukri'],
        ['foundit.', 'Foundit'],
        ['dice.com', 'Dice'],
        ['ziprecruiter.com', 'ZipRecruiter'],
        ['glassdoor.', 'Glassdoor'],
        ['monster.com', 'Monster']
    ];
    for (const [pattern, name] of atsHosts) {
        if (hostname.includes(pattern)) {
            return { isJobPortal: true, hostname, portalName: name, reason: 'ats_host' };
        }
    }

    if (hostname.includes('indeed.') && (hostname.includes('smartapply') || /\/apply|viewjob|beta-apply/i.test(href))) {
        return { isJobPortal: true, hostname, portalName: 'Indeed', reason: 'indeed_apply' };
    }

    if (hostname.includes('linkedin.com')) {
        if (pathname.startsWith('/jobs')) {
            return { isJobPortal: true, hostname, portalName: 'LinkedIn', reason: 'linkedin_jobs' };
        }
        const cachedLi = tabId ? tabJobPortalCache.get(tabId) : null;
        if (cachedLi && cachedLi.hostname === hostname && cachedLi.isJobPortal) {
            return { isJobPortal: true, hostname, portalName: cachedLi.portalName || 'LinkedIn', reason: 'cached_job_portal' };
        }
        return { isJobPortal: false, hostname, portalName: 'LinkedIn', reason: 'linkedin_non_jobs' };
    }

    const cachedTab = tabId ? tabJobPortalCache.get(tabId) : null;
    if (cachedTab && cachedTab.isJobPortal && (cachedTab.url === urlStr || (cachedTab.hostname === hostname && (Date.now() - cachedTab.at) < 300000))) {
        return { isJobPortal: true, hostname, portalName: cachedTab.portalName || hostname, reason: 'cached_job_portal' };
    }

    return { isJobPortal: false, hostname, portalName: hostname, reason: 'non_job_page' };
}

function setSidePanelEnabledForTab(tabId, enabled) {
    if (!tabId || typeof chrome === 'undefined' || !chrome.sidePanel?.setOptions) return;
    try {
        const opts = enabled
            ? { tabId, path: 'src/sidepanel/sidepanel.html', enabled: true }
            : { tabId, enabled: false };
        const p = chrome.sidePanel.setOptions(opts);
        if (p && typeof p.catch === 'function') p.catch(() => { });
    } catch (e) { }
}

function evaluateTabSidePanelContext(tabId, url = '') {
    if (!tabId) return null;
    const ctx = classifyTabJobPortalFast(url, tabId);
    if (ctx.isJobPortal) {
        lastActiveJobContext = { tabId, hostname: ctx.hostname, isJobPortal: true, url };
        setSidePanelEnabledForTab(tabId, true);
        return { action: 'enabled_job_site', ctx };
    }

    const keepOpen = sidePanelPinned === true || cachedFocusAutofillSettings?.siteOverrides?.[ctx.hostname] === 'on';
    const switchedAwayFromJob = Boolean(lastActiveJobContext.isJobPortal && (!ctx.hostname || ctx.hostname !== lastActiveJobContext.hostname));

    if (switchedAwayFromJob && !keepOpen) {
        manualOpenedTabs.delete(tabId);
        lastActiveJobContext = { tabId, hostname: ctx.hostname, isJobPortal: false, url };
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                const msgPromise = chrome.runtime.sendMessage({
                    type: 'SIDE_PANEL_AUTO_CLOSE',
                    reason: 'left_job_site',
                    hostname: ctx.hostname,
                    tabId
                });
                if (msgPromise && typeof msgPromise.catch === 'function') msgPromise.catch(() => { });
            }
        } catch (e) { }
        setSidePanelEnabledForTab(tabId, false);
        return { action: 'auto_closed_left_job_site', ctx };
    }

    if (!keepOpen && !manualOpenedTabs.has(tabId)) {
        setSidePanelEnabledForTab(tabId, false);
        return { action: 'disabled_non_job_tab', ctx };
    }
    return { action: 'kept_open', ctx };
}

function scheduleTabSidePanelEvaluation(tabId, url = '') {
    clearTimeout(_tabSwitchDebounceTimer);
    _tabSwitchDebounceTimer = setTimeout(() => {
        evaluateTabSidePanelContext(tabId, url);
    }, 80);
}

// Hydrate cached settings non-blockingly for zero-I/O tab switch checks
try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
        chrome.storage.local.get(['focusAutofillSettings'], (res) => {
            if (res?.focusAutofillSettings) cachedFocusAutofillSettings = res.focusAutofillSettings;
        });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.get) {
        chrome.storage.session.get(['sidePanelPinned']).then((res) => {
            if (typeof res?.sidePanelPinned === 'boolean') sidePanelPinned = res.sidePanelPinned;
        }).catch(() => { });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes?.focusAutofillSettings?.newValue) {
                cachedFocusAutofillSettings = changes.focusAutofillSettings.newValue;
            }
            if (area === 'session' && typeof changes?.sidePanelPinned?.newValue === 'boolean') {
                sidePanelPinned = changes.sidePanelPinned.newValue;
            }
            if (
                area === 'local' &&
                _swClerkNeonSync &&
                !_swClerkNeonSync._isApplyingPull &&
                (changes?.activePersona || changes?.autofillProfile || changes?.ai_memory || changes?.qa_cache)
            ) {
                _swClerkNeonSync.schedulePush(async () => {
                    const data = await chrome.storage.local.get(['activePersona', 'autofillProfile', 'ai_memory']);
                    const profile = Object.assign({}, data?.autofillProfile || {}, data?.activePersona || {});
                    const answers = Array.isArray(data?.ai_memory)
                        ? data.ai_memory.filter((m) => m && m.question && m.answer && m.user_confirmed !== false)
                        : [];
                    return { profile, answers };
                }, 800);
            }
        });
    }
} catch (e) { }

// Enable opening the native Chrome side panel on action click (Claude in Chrome behavior)
function configureSidePanelBehavior() {
    if (typeof chrome !== 'undefined' && chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
        chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
            .then(() => console.log('[ServiceWorker] ✅ SidePanel behavior set: openPanelOnActionClick=true'))
            .catch(err => console.warn('[ServiceWorker] Note on sidePanel setPanelBehavior:', err));
    }
}
configureSidePanelBehavior();

const SW_CONTENT_SCRIPT_FILES = [
    'src/utils/cryptoSecurity.js',
    'src/contentScript/ExtensionBridge.js',
    'src/contentScript/contentScriptGatekeeper.js',
    'src/contentScript/authReceiver.js',
    'src/contentScript/QuestionExtractionEngine.js',
    'src/contentScript/BrowserAutomationModule.js',
    'src/contentScript/agent/UniversalFormScanner.js',
    'src/contentScript/AccessibilitySnapshotEngine.js',
    'src/contentScript/ApplicationUnderstandingEngine.js',
    'src/contentScript/IntelligentFormFiller.js',
    'src/contentScript/floatingButtonManager.js',
    'src/contentScript/autofillOrchestrator.js',
    'src/contentScript/agent/ExecutionGateController.js',
    'src/contentScript/virtualCursor/VirtualCursorStyles.js',
    'src/contentScript/virtualCursor/VirtualCursorEngine.js',
    'src/contentScript/agent/FreeLLMClient.js',
    'src/contentScript/agent/UserContextGraphEngine.js',
    'src/contentScript/agent/JobIntelligenceEngine.js',
    'src/contentScript/agent/ResumeIntelligenceEngine.js',
    'src/contentScript/agent/PersonaManager.js',
    'src/contentScript/agent/BatchQueueManager.js',
    'src/utils/smartAnswerEngine.js',
    'src/contentScript/agent/PersonalAgentBrain.js',
    'src/contentScript/agent/workflow/PageObserver.js',
    'src/contentScript/agent/workflow/DropdownInteractionEngine.js',
    'src/contentScript/agent/workflow/PageStateClassifier.js',
    'src/contentScript/agent/workflow/SelfHealingResolver.js',
    'src/contentScript/agent/workflow/ActionExecutor.js',
    'src/contentScript/agent/workflow/ATSWorkflowAdapters.js',
    'src/contentScript/agent/workflow/WorkflowStateMachine.js',
    'src/contentScript/agent/workflow/WorkflowRecorder.js',
    'src/contentScript/agent/HumanBehaviorSimulator.js',
    'src/contentScript/agent/LinkedInEasyApplyAgent.js',
    'src/contentScript/agent/LinkedInJobQueueRunner.js',
    'src/contentScript/UniversalActionExecutor.js',
    'src/contentScript/agent/AutonomousAgentOrchestrator.js',
    'src/contentScript/content-script.js'
];

function _swDebugTiming(label, startMs, extra = null) {
    if (!globalThis.__JOB_ORBIT_DEBUG_TIMING || typeof performance === 'undefined') return;
    const elapsed = Math.round((performance.now() - startMs) * 100) / 100;
    console.log(`[ServiceWorker][Perf] ${label}: ${elapsed}ms`, extra || '');
}

function isInjectableWebUrl(url = '') {
    const u = String(url || '').trim();
    if (!u || /^(chrome|brave|edge|about|devtools|view-source|chrome-extension):/i.test(u)) return false;
    return /^https?:\/\//i.test(u);
}

async function isTabReadyFast(tabId) {
    if (!tabId || !chrome.scripting?.executeScript) return false;
    try {
        const res = await chrome.scripting.executeScript({
            target: { tabId, allFrames: false },
            func: () => Boolean(window.__atsContentScriptReady)
        });
        return Boolean(Array.isArray(res) && res[0]?.result === true);
    } catch (e) {
        return false;
    }
}

async function injectContentScriptsIntoTab(tabId) {
    if (!tabId || typeof chrome === 'undefined' || !chrome.scripting?.executeScript) return false;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    try {
        if (await isTabReadyFast(tabId)) {
            _swDebugTiming(`skipAlreadyReady(tab=${tabId})`, t0);
            return true;
        }
        await chrome.scripting.executeScript({
            target: { tabId, allFrames: true },
            files: SW_CONTENT_SCRIPT_FILES
        });
        _swDebugTiming(`executeScript(tab=${tabId})`, t0);
        return true;
    } catch (err) {
        return false;
    }
}

async function reinjectAllOpenTabs() {
    if (typeof chrome === 'undefined' || !chrome.tabs?.query) return 0;
    try {
        const tabs = await new Promise((resolve) => {
            try {
                chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }, (res) => resolve(Array.isArray(res) ? res : []));
            } catch (e) { resolve([]); }
        });
        // Prioritize active tab first; stagger background tabs >= 250ms apart to avoid freezing Brave/Chrome
        const sorted = [...tabs].sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
        let injectedCount = 0;
        for (let idx = 0; idx < sorted.length; idx++) {
            const tab = sorted[idx];
            if (!tab?.id || tab.discarded || !isInjectableWebUrl(tab.url)) continue;
            if (idx > 0) {
                await new Promise((r) => setTimeout(r, 260));
            }
            const ok = await injectContentScriptsIntoTab(tab.id);
            if (ok) injectedCount++;
        }
        return injectedCount;
    } catch (e) {
        return 0;
    }
}

async function pingTabWithTimeout(tabId, timeoutMs = 250) {
    if (!tabId || typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) return false;
    return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) { settled = true; resolve(false); }
        }, timeoutMs);
        try {
            chrome.tabs.sendMessage(tabId, { type: 'PING' }, (res) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (chrome.runtime?.lastError) return resolve(false);
                resolve(Boolean(res && (res.pong || res.success)));
            });
        } catch (e) {
            if (!settled) { settled = true; clearTimeout(timer); resolve(false); }
        }
    });
}

async function ensureTabContentScriptReady(tabId) {
    const alive = await pingTabWithTimeout(tabId, 250);
    if (alive) return { alive: true, injected: false };
    const injected = await injectContentScriptsIntoTab(tabId);
    if (injected) {
        await new Promise(r => setTimeout(r, 150));
    }
    return { alive: injected, injected };
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener((details) => {
        if (details?.reason === 'install') {
            console.log('Extension installed!');
            chrome.tabs.create({ url: 'src/popup/popup.html' });
        } else if (details?.reason === 'update') {
            console.log('Extension updated!');
        }
        configureSidePanelBehavior();
        setTimeout(() => { reinjectAllOpenTabs(); }, 300);
    });
}
if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(() => {
        configureSidePanelBehavior();
        if (typeof syncPendingApplications === 'function') {
            try { syncPendingApplications(); } catch (e) { }
        }
        setTimeout(() => { reinjectAllOpenTabs(); }, 500);
    });
}

// Resilient fallback click handler to ensure Side Panel re-enables and opens synchronously in all Chrome versions
if (typeof chrome !== 'undefined' && chrome.action && chrome.action.onClicked) {
    chrome.action.onClicked.addListener((tab) => {
        const tabId = tab?.id;
        const windowId = tab?.windowId;
        if (tabId) {
            manualOpenedTabs.add(tabId);
            setSidePanelEnabledForTab(tabId, true);
        }
        if (chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
            try {
                if (tabId) {
                    chrome.sidePanel.open({ tabId }).catch((err) => {
                        if (windowId) chrome.sidePanel.open({ windowId }).catch(() => { });
                        else console.warn('[ServiceWorker] Fallback sidePanel.open note:', err);
                    });
                } else if (windowId) {
                    chrome.sidePanel.open({ windowId }).catch((err) => {
                        console.warn('[ServiceWorker] Fallback sidePanel.open note:', err);
                    });
                }
            } catch (err) {
                console.warn('[ServiceWorker] Fallback sidePanel.open note:', err);
            }
        }
    });
}

// ============================================================================
// AUTH MESSAGE LISTENER - Handle messages from Job Orbit auth page
// ============================================================================

// Listen for external messages from Job Orbit auth page
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
    console.log('[ServiceWorker] ⏬ Received external message:', request.type);
    console.log('[ServiceWorker] From URL:', sender.url);
    console.log('[ServiceWorker] Request data:', request);

    if (request.type === 'PING') {
        console.log('[ServiceWorker] 🏓 External PING received');
        sendResponse({ success: true, pong: true, extensionId: chrome.runtime.id });
        return true;
    }

    if (request.type === 'CLERK_EXT_AUTH_COMPLETE') {
        handleExternalClerkAuthComplete(request, sender)
            .then((res) => sendResponse(res))
            .catch((err) => sendResponse({ success: false, error: err?.message || 'Auth handoff failed' }));
        return true;
    }

    if (request.type === 'JOBORBIT_AUTH_RESPONSE') {
        console.log("[AUTH] Received callback payload:", request);
        console.log('[ServiceWorker] ✅ Processing Job Orbit auth response');

        // Validate and extract token with robust fallbacks
        const token = (request.payload && request.payload.extensionToken) ||
            (request.payload && request.payload.token) ||
            (request.data && request.data.extensionToken) ||
            (request.data && request.data.token) ||
            request.token ||
            request.extensionToken;

        if (!token) {
            console.error('[ServiceWorker] ❌ Missing token in response payload. Received:', JSON.stringify(request));
            sendResponse({ success: false, error: 'Missing token in payload' });
            return;
        }

        const expiresIn = (request.payload && request.payload.expiresIn) || (request.data && request.data.expiresIn) || request.expiresIn || 86400;
        const user = (request.payload && request.payload.user) || (request.data && request.data.user) || request.user || null;

        const authData = {
            extensionToken: token,
            expiresIn: expiresIn,
            expiresAt: (request.payload && request.payload.expiresAt) || (request.data && request.data.expiresAt) || request.expiresAt || (Date.now() + (expiresIn * 1000)),
            user: user,
            receivedAt: new Date().toISOString(),
            state: request.state || null
        };

        console.log('[ServiceWorker] 💾 Storing auth data:', {
            token: authData.extensionToken.substring(0, 20) + '...',
            expiresAt: new Date(authData.expiresAt).toISOString(),
            user: authData.user?.email,
            receivedAt: authData.receivedAt
        });

        (async () => {
            try {
                console.log('[ServiceWorker] Calling SessionManager.createSession...');
                const result = await SessionManager.createSession({
                    extensionToken: authData.extensionToken,
                    expiresIn: authData.expiresIn,
                    user: authData.user
                });
                console.log('[ServiceWorker] createSession returned:', result);

                if (result.success) {
                    console.log('[ServiceWorker] ✅ Session successfully created by SessionManager');

                    // Trigger sync of offline applications now that we have a token
                    syncOfflineApplications(authData.extensionToken);

                    // Trigger sync of profile from DB to local extension storage
                    syncProfileOnLogin(authData.extensionToken);

                    // Notify all windows/tabs that auth was successful
                    chrome.runtime.sendMessage({
                        type: 'EXTENSION_TOKEN_RECEIVED',
                        data: authData
                    }, (response) => {
                        if (chrome.runtime.lastError) {
                            console.log('[ServiceWorker] ℹ️ Popup not open (will update on next open):', chrome.runtime.lastError.message);
                        } else {
                            console.log('[ServiceWorker] ✅ Popup notified of successful auth');
                        }
                    });

                    sendResponse({ success: true, user: authData.user });
                } else {
                    console.error('[ServiceWorker] ❌ SessionManager failed:', result.error);
                    sendResponse({ success: false, error: result.error });
                }
            } catch (error) {
                console.error('[ServiceWorker] ❌ Uncaught error creating session:', error);
                sendResponse({ success: false, error: error.message });
            }
        })();

        return true; // Keep channel open for async response
    }

    // Handle other message types
    console.log('[ServiceWorker] Unknown message type:', request.type);
    sendResponse({ success: false, error: 'Unknown message type' });
});

// Also listen for synchronous UI triggers (OPEN_SIDE_PANEL) & internal auth callbacks
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request && request.type === 'OPEN_SIDE_PANEL') {
        // Call chrome.sidePanel.open immediately as the first statement with zero preceding await/IO
        const openStart = typeof performance !== 'undefined' ? performance.now() : 0;
        const tabId = sender?.tab?.id || request.tabId;
        const windowId = sender?.tab?.windowId || request.windowId;
        try {
            if (tabId) {
                manualOpenedTabs.add(tabId);
                setSidePanelEnabledForTab(tabId, true);
            }
            if (typeof chrome !== 'undefined' && chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
                if (tabId) {
                    chrome.sidePanel.open({ tabId }).then(() => {
                        _swDebugTiming('sidePanel.open(tabId)', openStart);
                    }).catch((err) => {
                        if (windowId) chrome.sidePanel.open({ windowId }).catch(() => { });
                        else console.warn('[ServiceWorker] sidePanel.open note:', err?.message);
                    });
                } else if (windowId) {
                    chrome.sidePanel.open({ windowId }).then(() => {
                        _swDebugTiming('sidePanel.open(windowId)', openStart);
                    }).catch(() => { });
                }
            }
        } catch (err) {
            console.warn('[ServiceWorker] sidePanel.open error:', err?.message);
        }
        sendResponse({ success: true });
        return false;
    }
    if (request && request.type === 'START_REDIRECT_LOGIN') {
        startRedirectLogin({
            mode: request.mode || 'interactive',
            tabId: request.tabId || sender?.tab?.id || null,
            webAppOriginOverride: request.webAppOrigin || ''
        }).then((res) => sendResponse(res)).catch((err) => sendResponse({ success: false, error: err?.message }));
        return true;
    }
    if (request && request.type === 'REQUEST_TOKEN_REFRESH') {
        requestTokenRefresh()
            .then((res) => sendResponse(res))
            .catch((err) => sendResponse({ success: false, error: err?.message }));
        return true;
    }
    if (request && request.type === 'SIGN_OUT') {
        handleSignOut()
            .then((res) => sendResponse(res))
            .catch((err) => sendResponse({ success: false, error: err?.message }));
        return true;
    }
    if (request && request.type === 'GET_AUTH_SESSION') {
        chrome.storage?.local?.get?.(['authSession'], (res) => {
            sendResponse({ success: true, session: res?.authSession || null });
        });
        return true;
    }
    if (request && request.type === 'SYNC_NEON_NOW') {
        (async () => {
            if (!_swClerkNeonSync) return sendResponse({ success: false, reason: 'sync_unavailable' });
            const pullRes = await _swClerkNeonSync.pullLatestFromNeon();
            sendResponse(pullRes);
        })().catch((err) => sendResponse({ success: false, error: err?.message }));
        return true;
    }
    if (request && request.type === 'SET_SIDE_PANEL_PINNED') {
        sidePanelPinned = Boolean(request.pinned);
        try {
            chrome.storage?.session?.set?.({ sidePanelPinned })?.catch?.(() => { });
        } catch (e) { }
        if (sidePanelPinned && (request.tabId || lastActiveTab)) {
            setSidePanelEnabledForTab(request.tabId || lastActiveTab, true);
        }
        sendResponse({ success: true, sidePanelPinned });
        return false;
    }
    if (request && request.type === 'GET_SIDE_PANEL_PINNED') {
        sendResponse({ success: true, sidePanelPinned });
        return false;
    }
    if (request && request.type === 'TAB_PORTAL_STATUS' && sender?.tab?.id) {
        const tUrl = sender.tab.url || request.url || '';
        tabJobPortalCache.set(sender.tab.id, {
            url: tUrl,
            hostname: normalizeSwHostname(tUrl),
            isJobPortal: Boolean(request.isJobPortal),
            portalName: request.portalName || '',
            at: Date.now()
        });
        if (request.isJobPortal) {
            setSidePanelEnabledForTab(sender.tab.id, true);
            if (sender.tab.active) {
                lastActiveJobContext = { tabId: sender.tab.id, hostname: normalizeSwHostname(tUrl), isJobPortal: true, url: tUrl };
            }
        }
        sendResponse({ success: true });
        return false;
    }
    if (request.type === 'JOBORBIT_AUTH_RESPONSE') {
        console.log("JOBORBIT_AUTH_RESPONSE RECEIVED (Internal)");
        console.log('[ServiceWorker] ⏬ Received internal message from:', sender.tab?.url);

        const token = (request.data && request.data.extensionToken) ||
            (request.data && request.data.token) ||
            request.token ||
            request.extensionToken;

        if (token) {
            const expiresIn = (request.data && request.data.expiresIn) || request.expiresIn || 86400;
            const user = (request.data && request.data.user) || request.user || null;

            const authData = {
                extensionToken: token,
                expiresIn: expiresIn,
                expiresAt: (request.data && request.data.expiresAt) || request.expiresAt || (Date.now() + (expiresIn * 1000)),
                user: user,
                receivedAt: new Date().toISOString(),
                state: request.state || null
            };

            (async () => {
                try {
                    console.log('[ServiceWorker] Calling SessionManager.createSession (Internal)...');
                    const result = await SessionManager.createSession({
                        extensionToken: authData.extensionToken,
                        expiresIn: authData.expiresIn,
                        user: authData.user
                    });

                    if (result.success) {
                        console.log('[ServiceWorker] ✅ Internal: Session successfully created by SessionManager');

                        // Immediately sync any pending applications to database
                        syncPendingApplications();

                        // Notify all windows/tabs that auth was successful
                        chrome.runtime.sendMessage({
                            type: 'EXTENSION_TOKEN_RECEIVED',
                            data: authData
                        }, (response) => {
                            if (chrome.runtime.lastError) {
                                console.log('[ServiceWorker] ℹ️ Popup not open (will update on next open):', chrome.runtime.lastError.message);
                            } else {
                                console.log('[ServiceWorker] ✅ Popup notified of successful auth');
                            }
                        });

                        sendResponse({ success: true, stored: true });
                    } else {
                        console.error('[ServiceWorker] ❌ Internal: SessionManager failed:', result.error);
                        sendResponse({ success: false, error: result.error });
                    }
                } catch (error) {
                    console.error('[ServiceWorker] ❌ Internal: Failed to create session:', error);
                    sendResponse({ success: false, error: error.message });
                }
            })();
        } else {
            console.error('[ServiceWorker] ❌ Internal: Missing token in response payload');
            sendResponse({ success: false, error: 'Missing token in payload' });
        }

        return true;
    }
});

// Listen for tab switches and update job-context / auto-close side panel cleanly
chrome.tabs.onActivated.addListener((activeInfo) => {
    if (lastActiveTab !== activeInfo.tabId) {
        lastActiveTab = activeInfo.tabId;

        // Notify popup that tab switched
        chrome.runtime.sendMessage({
            type: 'TAB_SWITCHED'
        }).catch(() => {
            // Popup likely closed, ignore
        });
    }
    try {
        chrome.tabs.get(activeInfo.tabId, (tab) => {
            void chrome.runtime?.lastError;
            if (tab?.id) scheduleTabSidePanelEvaluation(tab.id, tab.url || '');
        });
    } catch (e) { }
});

if (typeof chrome !== 'undefined' && chrome.tabs?.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
        tabJobPortalCache.delete(tabId);
        manualOpenedTabs.delete(tabId);
    });
}

// Main message listener
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Use try-catch to ensure sendResponse is called once
    try {
        switch (request.type) {
            case 'PING':
                sendResponse({ success: true, pong: true });
                return true;

            case 'PROCESS_FILE':
                processFile(request.payload, sendResponse);
                return true;

            case 'PARSE_RESUME':
                parseResume(request.payload, sendResponse);
                return true;

            case 'ANALYZE_RESUME':
                analyzeResume(request.payload, sendResponse);
                return true;

            case 'OPTIMIZE_RESUME':
                optimizeResume(request.payload, sendResponse);
                return true;

            case 'GENERATE_DOCUMENT':
                generateDocument(request.payload, sendResponse);
                return true;

            case 'JOB_DETECTED':
                if (sender?.tab?.id) {
                    const jUrl = sender.tab.url || request.payload?.url || '';
                    tabJobPortalCache.set(sender.tab.id, {
                        url: jUrl,
                        hostname: normalizeSwHostname(jUrl),
                        isJobPortal: true,
                        portalName: request.payload?.platform || request.payload?.company || '',
                        at: Date.now()
                    });
                    setSidePanelEnabledForTab(sender.tab.id, true);
                }
                handleJobDetected(request.payload, sendResponse);
                return false;

            case 'GET_AUTOFILL_PROFILE':
                getAutofillProfile(sendResponse);
                return true;

            case 'SAVE_AUTOFILL_PROFILE':
                saveAutofillProfile(request.payload, sendResponse);
                return true;

            case 'SAVE_APPLICATION_RECORD':
                saveApplicationRecord(request.payload, sendResponse);
                return true;

            case 'TRACK_MANUAL_APPLICATION':
                const source = request.payload.source || 'Direct Website';
                saveApplicationRecord({
                    company: request.payload.company || 'Unknown Company',
                    job_title: request.payload.jobTitle || 'Unknown Position',
                    job_url: request.payload.url || '',
                    job_description: request.payload.description || '',
                    status: 'applied',
                    notes: `Source: ${source} | Manually tracked via extension`
                }, sendResponse);
                return true;

            case 'AGENT_SESSION_START':
            case 'AGENT_SESSION_UPDATE':
                chrome.storage.local.set({ autonomousAgentSession: request.session || request.data || { isActive: true, timestamp: Date.now() } });
                sendResponse({ success: true });
                return true;

            case 'AGENT_SESSION_STOP':
                chrome.storage.local.remove(['autonomousAgentSession']);
                chrome.tabs.query({}, (tabs) => {
                    if (tabs) {
                        tabs.forEach(t => {
                            chrome.tabs.sendMessage(t.id, { type: 'AGENT_SESSION_STOP' }).catch(() => { });
                        });
                    }
                });
                sendResponse({ success: true });
                return true;

            case 'GET_APPLICATION_HISTORY':
                getApplicationHistory(sendResponse);
                return true;

            case 'CLEAR_APPLICATION_HISTORY':
                clearApplicationHistory(sendResponse);
                return true;

            case 'GET_AUTH_STATUS':
                getAuthStatus(sendResponse);
                return true;

            case 'OPEN_SIDE_PANEL':
            case 'START_REDIRECT_LOGIN':
            case 'REQUEST_TOKEN_REFRESH':
            case 'SIGN_OUT':
            case 'GET_AUTH_SESSION':
            case 'SYNC_NEON_NOW':
            case 'SET_SIDE_PANEL_PINNED':
            case 'GET_SIDE_PANEL_PINNED':
            case 'TAB_PORTAL_STATUS':
            case 'SIDE_PANEL_AUTO_CLOSE':
            case 'JOBORBIT_AUTH_RESPONSE':
            case 'CAPTURE_VISIBLE_TAB':
            case 'CDP_CLICK':
            case 'CDP_TRUSTED_CLICK':
            case 'CDP_DETACH':
            case 'CDP_GET_AX_TREE':
            case 'CDP_CAPTURE_SCREENSHOT':
            case 'CDP_ESCALATE_ACTION':
            case 'BROADCAST_FILL_FRAMES':
            case 'ENSURE_AND_DISPATCH_TO_TAB':
            case 'AGENT_PROGRESS':
            case 'AGENT_STATE_CHANGE':
            case 'LINKEDIN_QUEUE_PROGRESS':
                return false;

            default:
                sendResponse({ success: false, error: 'Unknown request type' });
                return false;
        }
    } catch (error) {
        console.error('[Background] Error:', error);
        sendResponse({ success: false, error: error.message });
        return false;
    }
});

// ============================================================================
// HANDLERS
// ============================================================================

/**
 * Process uploaded file - with improved error handling
 */
async function processFile(payload, sendResponse) {
    try {
        console.log('[Background] Processing file...');

        if (!payload || !payload.buffer) {
            throw new Error('Invalid payload: missing buffer');
        }

        const { buffer, fileName, fileSize } = payload;
        const uint8Array = new Uint8Array(buffer);
        const blob = new Blob([uint8Array]);

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        const formData = new FormData();
        formData.append('file', blob, fileName);

        const response = await fetch(`${CONFIG.API_BASE_URL}/documents/upload`, {
            method: 'POST',
            body: formData,
            signal: controller.signal
        });

        clearTimeout(timeout);

        if (!response.ok) {
            // Safe JSON parsing - try text first
            let errorData;
            try {
                const text = await response.text();
                errorData = text ? JSON.parse(text) : { error: `HTTP ${response.status}` };
            } catch (parseError) {
                errorData = { error: `HTTP ${response.status}` };
            }
            throw new Error(errorData.error || 'Upload failed');
        }

        // Safe JSON parsing for success response
        const data = await response.json().catch((error) => {
            console.error('[Background] Failed to parse response JSON:', error);
            throw new Error('Invalid server response format');
        });

        sendResponse({ success: true, data });
    } catch (error) {
        console.error('[Background] File processing error:', error);

        let errorMessage = error.message;
        if (error.name === 'AbortError') {
            errorMessage = 'Upload timed out';
        } else if (error.message.includes('Failed to fetch')) {
            errorMessage = 'Cannot connect to server at ' + CONFIG.API_BASE_URL;
        }

        sendResponse({ success: false, error: errorMessage });
    }
}

/**
 * Parse resume - with improved error handling
 */
async function parseResume(payload, sendResponse) {
    try {
        console.log('[Background] Parsing resume...');

        if (!payload || !payload.resumeText) {
            throw new Error('Missing required field: resumeText');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        const response = await fetch(`${CONFIG.API_BASE_URL}/resume/parse`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        clearTimeout(timeout);

        if (!response.ok) {
            // Safe JSON parsing - try text first
            let errorData;
            try {
                const text = await response.text();
                errorData = text ? JSON.parse(text) : { error: `HTTP ${response.status}` };
            } catch (parseError) {
                errorData = { error: `HTTP ${response.status}` };
            }
            throw new Error(errorData.error || 'Parse failed');
        }

        // Safe JSON parsing for success response
        const data = await response.json().catch((error) => {
            console.error('[Background] Failed to parse response JSON:', error);
            throw new Error('Invalid server response format');
        });

        sendResponse({ success: true, data: data.parsedData });
    } catch (error) {
        console.error('[Background] Parse error:', error);

        let errorMessage = error.message;
        if (error.name === 'AbortError') {
            errorMessage = 'Parse request timed out';
        }

        sendResponse({ success: false, error: errorMessage });
    }
}

/**
 * Optimize resume - with improved error handling
 */
async function optimizeResume(payload, sendResponse) {
    try {
        console.log('[Background] Optimizing resume...');

        if (!payload || !payload.resumeText || !payload.jobDescription) {
            throw new Error('Missing required fields');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000); // 60 second timeout for optimization

        const response = await fetch(`${CONFIG.API_BASE_URL}/analysis/optimize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        clearTimeout(timeout);

        if (!response.ok) {
            // Safe JSON parsing - try text first
            let errorData;
            try {
                const text = await response.text();
                errorData = text ? JSON.parse(text) : { error: `HTTP ${response.status}` };
            } catch (parseError) {
                errorData = { error: `HTTP ${response.status}` };
            }
            throw new Error(errorData.error || 'Optimization failed');
        }

        // Safe JSON parsing for success response
        const data = await response.json().catch((error) => {
            console.error('[Background] Failed to parse response JSON:', error);
            throw new Error('Invalid server response format');
        });

        sendResponse({ success: true, data });
    } catch (error) {
        console.error('[Background] Optimization error:', error);

        let errorMessage = error.message;
        if (error.name === 'AbortError') {
            errorMessage = 'Optimization request timed out';
        }

        sendResponse({ success: false, error: errorMessage });
    }
}

/**
 * Generate document - with improved error handling
 */
async function generateDocument(payload, sendResponse) {
    try {
        console.log('[Background] Generating document...');

        if (!payload) {
            throw new Error('Invalid payload');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        const response = await fetch(`${CONFIG.API_BASE_URL}/documents/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        clearTimeout(timeout);

        if (!response.ok) {
            // Safe JSON parsing - try text first
            let errorData;
            try {
                const text = await response.text();
                errorData = text ? JSON.parse(text) : { error: `HTTP ${response.status}` };
            } catch (parseError) {
                errorData = { error: `HTTP ${response.status}` };
            }
            throw new Error(errorData.error || 'Generation failed');
        }

        const blob = await response.blob();
        sendResponse({ success: true, blob: await blob.arrayBuffer() });
    } catch (error) {
        console.error('[Background] Generation error:', error);

        let errorMessage = error.message;
        if (error.name === 'AbortError') {
            errorMessage = 'Document generation timed out';
        }

        sendResponse({ success: false, error: errorMessage });
    }
}

/**
 * Handle job detected
 */
function handleJobDetected(payload, sendResponse) {
    console.log('[Background] Job detected:', payload);

    chrome.storage.local.set({
        currentJob: payload,
        jobDetectedAt: Date.now()
    });

    chrome.action.setBadgeText({ text: '1' });
    chrome.action.setBadgeBackgroundColor({ color: '#667eea' });

    sendResponse({ success: true });
}

/**
 * Get autofill profile from storage
 */
function getAutofillProfile(sendResponse) {
    chrome.storage.sync.get(['autofillProfile'], (result) => {
        const profile = result.autofillProfile || {
            fullName: '',
            email: '',
            phone: '',
            firstName: '',
            lastName: '',
            city: '',
            country: '',
            linkedin: '',
            github: '',
            portfolio: '',
            currentJobTitle: '',
            yearsOfExperience: '',
            customFields: {}
        };
        sendResponse({ success: true, profile });
    });
}

/**
 * Save autofill profile to storage
 */
function saveAutofillProfile(payload, sendResponse) {
    chrome.storage.sync.set({ autofillProfile: payload }, async () => {
        sendResponse({ success: true });

        // Push updates to cloud if logged in
        if (ModuleAvailability.tokenVerifier && ModuleAvailability.dataSyncManager) {
            try {
                const token = await TokenVerifier.getStoredToken();
                if (token) {
                    await DataSyncManager.syncUpdateProfile(token, payload);
                    console.log('[ServiceWorker] 📤 Successfully pushed profile update to DB');
                }
            } catch (error) {
                console.error('[ServiceWorker] ⚠️ Failed to push profile update:', error.message);
            }
        }
    });
}

/**
 * Save application record for tracking
 */
function saveApplicationRecord(payload, sendResponse) {
    chrome.storage.local.get(['applicationHistory'], async (result) => {
        const history = result.applicationHistory || [];

        const record = {
            id: Date.now(),
            timestamp: new Date().toISOString(),
            date: new Date().toISOString(),
            synced: false,
            ...payload
        };

        history.push(record);

        // Keep only last 100 applications
        if (history.length > 100) {
            history.shift();
        }

        chrome.storage.local.set({ applicationHistory: history }, async () => {
            sendResponse({ success: true, record });

            // Try to sync with Job Orbit if modules are available
            if (ModuleAvailability.tokenVerifier && ModuleAvailability.dataSyncManager) {
                try {
                    const token = await TokenVerifier.getStoredToken();
                    if (token) {
                        const syncResult = await DataSyncManager.syncNewApplication(token, record);
                        if (syncResult && syncResult.success) {
                            console.log('[ServiceWorker] 📤 Successfully synced application to Job Orbit');

                            // Update local history to mark as synced
                            chrome.storage.local.get(['applicationHistory'], (updateResult) => {
                                const currentHistory = updateResult.applicationHistory || [];
                                const updatedHistory = currentHistory.map(app =>
                                    app.id === record.id ? { ...app, synced: true } : app
                                );
                                chrome.storage.local.set({ applicationHistory: updatedHistory });
                            });
                        }
                    }
                } catch (error) {
                    console.error('[ServiceWorker] ⚠️ Failed to sync application to Job Orbit:', error.message);
                }
            }
        });
    });
}

/**
 * Periodically sync pending applications
 */
async function syncPendingApplications() {
    chrome.storage.local.get(['applicationHistory', 'jobOrbitSession', 'jobOrbitAuth'], async (result) => {
        const history = result.applicationHistory || [];
        const session = result.jobOrbitSession;
        const auth = result.jobOrbitAuth;

        const token = session?.extensionToken || auth?.extensionToken;
        if (!token) return;

        // Try to get userId from session, or decode from token
        let userId = session?.user?.id || auth?.user?.id;
        if (!userId) {
            try {
                const payloadB64 = token.split('.')[1];
                const fixed = payloadB64.replace(/-/g, '+').replace(/_/g, '/');
                const decoded = JSON.parse(decodeURIComponent(atob(fixed).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')));
                userId = decoded.sub;
            } catch (e) {
                console.error('[ServiceWorker] Failed to decode userId from token:', e.message);
            }
        }

        if (!userId) {
            console.warn('[ServiceWorker] Cannot sync: no userId found');
            return;
        }

        let updated = false;

        for (let i = 0; i < history.length; i++) {
            if (!history[i].synced) {
                try {
                    // Supabase REST API config (Public Publishable key for browser extensions)
                    const supabaseUrl = 'https://dsbkjkwefszqqzukgdtk.supabase.co/rest/v1/jobs';
                    const publishableKey = 'sb_publishable_KbTCR-8BEKmM3AZYDGauhg_A3i41bVt';

                    let isSupabaseJwt = false;
                    if (token && typeof token === 'string' && token.split('.').length === 3) {
                        try {
                            const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
                            if (p.iss && p.iss.includes('supabase')) isSupabaseJwt = true;
                        } catch (e) { }
                    }

                    const reqHeaders = {
                        'apikey': publishableKey,
                        'Content-Type': 'application/json',
                        'Prefer': 'return=representation'
                    };
                    if (isSupabaseJwt) {
                        reqHeaders['Authorization'] = `Bearer ${token}`;
                    }

                    const jd = history[i].jobDescription || history[i].job_description || '';
                    const existingNotes = history[i].notes || '';
                    const combinedNotes = existingNotes ? (jd ? `${existingNotes} | JD: ${jd}` : existingNotes) : (jd ? `JD: ${jd}` : '');

                    const appData = {
                        user_id: userId,
                        role: history[i].jobTitle || history[i].job_title || history[i].role || 'Unknown Position',
                        jobTitle: history[i].jobTitle || history[i].job_title || history[i].role || 'Unknown Position',
                        company: history[i].company || 'Unknown Company',
                        url: history[i].jobUrl || history[i].job_url || history[i].url || '',
                        jobUrl: history[i].jobUrl || history[i].job_url || history[i].url || '',
                        location: history[i].location || '',
                        salary: history[i].salary || '',
                        status: history[i].status || 'applied',
                        applied_date: history[i].applied_date || (history[i].timestamp ? new Date(history[i].timestamp).toISOString().split('T')[0] : new Date().toISOString().split('T')[0]),
                        notes: combinedNotes
                    };

                    let response;
                    if (isSupabaseJwt) {
                        response = await fetch(supabaseUrl, {
                            method: 'POST',
                            headers: reqHeaders,
                            body: JSON.stringify({
                                user_id: appData.user_id,
                                role: appData.role,
                                company: appData.company,
                                url: appData.url,
                                location: appData.location,
                                salary: appData.salary,
                                status: appData.status,
                                applied_date: appData.applied_date,
                                notes: appData.notes
                            })
                        });
                    } else {
                        // Route directly to Render backend for extension session tokens
                        const backendUrl = 'https://ats-resume-optimizer-359j.onrender.com/api/applications';
                        response = await fetch(backendUrl, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`
                            },
                            body: JSON.stringify(appData)
                        });
                    }

                    if (response.ok) {
                        history[i].synced = true;
                        updated = true;
                        console.log(`[ServiceWorker] 📤 Direct sync successful for ${history[i].company}`);
                    } else {
                        const errText = await response.text();
                        console.error('[ServiceWorker] Direct sync failed:', errText);
                    }
                } catch (err) {
                    console.error('[ServiceWorker] Failed to sync pending application:', err.message);
                }
            }
        }
        if (updated) {
            chrome.storage.local.set({ applicationHistory: history });
        }
    });
}

// Set up periodic sync
chrome.alarms.create('syncPending', { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'syncPending') {
        syncPendingApplications();
    }
});

/**
 * Sync offline applications
 */
async function syncOfflineApplications(token) {
    if (!ModuleAvailability.dataSyncManager || !token) return;

    chrome.storage.local.get(['applicationHistory'], async (result) => {
        const history = result.applicationHistory || [];
        const unsyncedApps = history.filter(app => !app.synced);

        if (unsyncedApps.length === 0) {
            console.log('[ServiceWorker] ✨ No offline applications to sync');
            return;
        }

        console.log(`[ServiceWorker] 🔄 Attempting to sync ${unsyncedApps.length} offline applications...`);
        let updatedHistory = [...history];

        for (const app of unsyncedApps) {
            try {
                const syncResult = await DataSyncManager.syncNewApplication(token, app);
                if (syncResult && syncResult.success) {
                    console.log(`[ServiceWorker] ✅ Synced offline app: ${app.job_title}`);
                    // Mark as synced
                    updatedHistory = updatedHistory.map(item =>
                        item.id === app.id ? { ...item, synced: true } : item
                    );
                }
            } catch (err) {
                console.error(`[ServiceWorker] ❌ Failed to sync app ${app.id}:`, err.message);
            }
        }

        chrome.storage.local.set({ applicationHistory: updatedHistory });
    });
}

/**
 * Fetch remote profile on login and merge into local autofill profile
 */
async function syncProfileOnLogin(token) {
    if (!ModuleAvailability.dataSyncManager || !token) return;

    try {
        console.log('[ServiceWorker] 📥 Fetching remote profile to sync with local...');
        const profileResult = await DataSyncManager.syncProfile(token);

        if (profileResult && profileResult.success && profileResult.data) {
            const remoteProfileExtFormat = DataSyncManager.mapBackendToExtensionProfile(profileResult.data);

            // Get local profile
            chrome.storage.sync.get(['autofillProfile'], (result) => {
                const localProfile = result.autofillProfile || {};

                // Merge logic: Prioritize local non-empty fields over remote fields
                // This ensures if the user filled out the extension offline, it's not lost
                const mergedProfile = { ...remoteProfileExtFormat };

                Object.keys(localProfile).forEach(key => {
                    if (key === 'customFields') {
                        mergedProfile.customFields = { ...mergedProfile.customFields, ...localProfile.customFields };
                    } else if (localProfile[key] !== undefined && localProfile[key] !== null && localProfile[key] !== '') {
                        mergedProfile[key] = localProfile[key];
                    }
                });

                chrome.storage.sync.set({ autofillProfile: mergedProfile }, () => {
                    console.log('[ServiceWorker] ✅ Local profile synchronized with database');

                    // Also push the merged profile back up to ensure DB matches local additions
                    DataSyncManager.syncUpdateProfile(token, mergedProfile);
                });
            });
        }
    } catch (error) {
        console.error('[ServiceWorker] ⚠️ Failed to sync profile on login:', error.message);
    }
}

/**
 * Get application history
 */
function getApplicationHistory(sendResponse) {
    chrome.storage.local.get(['applicationHistory'], (result) => {
        const history = result.applicationHistory || [];
        sendResponse({ success: true, history });
    });
}

/**
 * Clear application history
 */
function clearApplicationHistory(sendResponse) {
    chrome.storage.local.set({ applicationHistory: [] }, () => {
        sendResponse({ success: true });
    });
}

/**
 * Get authentication status
 */
function getAuthStatus(sendResponse) {
    // Get current user from storage
    chrome.storage.local.get(['jobOrbitSession'], (localResult) => {
        const session = localResult.jobOrbitSession;

        if (session && session.user) {
            // User is logged in
            sendResponse({ success: true, user: session.user, isLoggedIn: true });
        } else {
            // Check for guest user
            chrome.storage.local.get(['guestUser'], (guestResult) => {
                if (guestResult.guestUser) {
                    sendResponse({ success: true, user: guestResult.guestUser, isLoggedIn: false, isGuest: true });
                } else {
                    sendResponse({ success: true, user: null, isLoggedIn: false, isGuest: false });
                }
            });
        }
    });
}

// Legacy install/startup injection consolidated into top-level listeners above for staggered idle injection

// ============================================================================
// INITIALIZE TOKEN REFRESH SCHEDULER AND STORAGE CLEANUP
// ============================================================================

// Run storage consolidation on first load (before other operations)
if (ModuleAvailability.storageConsolidation) {
    console.log('[ServiceWorker] ✅ Running storage consolidation...');
    try {
        StorageConsolidation.verifyAndConsolidate().then((report) => {
            console.log('[ServiceWorker] Storage consolidation report:', report);
            if (report.hasLegacy) {
                console.log('[ServiceWorker] ✅ Legacy keys consolidated');
            }
        }).catch(error => {
            console.error('[ServiceWorker] Storage consolidation error:', error);
        });
    } catch (error) {
        console.error('[ServiceWorker] ❌ Failed to run storage consolidation:', error.message);
    }
} else {
    console.warn('[ServiceWorker] ⚠️ StorageConsolidation not available');
}

// Start token refresh scheduler when service worker loads
if (ModuleAvailability.tokenRefreshScheduler) {
    console.log('[ServiceWorker] ✅ Starting token refresh scheduler...');
    try {
        TokenRefreshScheduler.initialize();
    } catch (error) {
        console.error('[ServiceWorker] ❌ Failed to initialize scheduler:', error.message);
    }
} else {
    console.warn('[ServiceWorker] ⚠️ TokenRefreshScheduler not available - token refresh disabled');
}

// Run storage cleanup migration on first load
if (ModuleAvailability.storageCleanup) {
    console.log('[ServiceWorker] ✅ Running storage cleanup migration...');
    try {
        StorageCleanup.run().then(() => {
            console.log('[ServiceWorker] ✅ Storage cleanup complete');
            // Verify storage after cleanup
            return StorageCleanup.verifyStorage();
        }).then(result => {
            console.log('[ServiceWorker] Storage verification:', result);
        }).catch(error => {
            console.error('[ServiceWorker] Storage cleanup error:', error);
        });
    } catch (error) {
        console.error('[ServiceWorker] ❌ Failed to run storage cleanup:', error.message);
    }
} else {
    console.warn('[ServiceWorker] ⚠️ StorageCleanup not available - storage migration skipped');
}

console.log('[ServiceWorker] ✅ Initialization complete');

// Note: Auto-resume on reload/tab update is disabled so refreshing never restarts the agent unexpectedly.

// Active tab URL navigation listener (debounced 80ms) + auth redirect listener
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url && tab?.active) {
        scheduleTabSidePanelEvaluation(tabId, changeInfo.url);
    }
    if (changeInfo.url && changeInfo.url.includes('ext_status=connected') && changeInfo.url.includes('ext_token=')) {
        console.log('[ServiceWorker] 🔍 Detected auth redirect URL:', changeInfo.url);
        try {
            const url = new URL(changeInfo.url);
            const token = url.searchParams.get('ext_token');
            const expiresIn = parseInt(url.searchParams.get('ext_expires') || '86400');

            if (token) {
                console.log('[ServiceWorker] ✅ Token found in URL, creating session...');
                SessionManager.createSession({
                    extensionToken: token,
                    expiresIn: expiresIn,
                    user: null
                }).then(result => {
                    if (result.success) {
                        console.log('[ServiceWorker] ✅ Session successfully saved from URL!');

                        // Notify all windows/tabs that auth was successful
                        chrome.runtime.sendMessage({
                            type: 'EXTENSION_TOKEN_RECEIVED',
                            data: {
                                extensionToken: token,
                                expiresIn: expiresIn
                            }
                        }, (response) => {
                            if (chrome.runtime.lastError) {
                                console.log('[ServiceWorker] ℹ️ Popup not open:', chrome.runtime.lastError.message);
                            }
                        });

                        // Try to close the auth tab
                        chrome.tabs.remove(tabId).catch(() => { });
                    } else {
                        console.error('[ServiceWorker] ❌ Failed to save session:', result.error);
                    }
                }).catch(err => console.error('[ServiceWorker] ❌ SessionManager error:', err));
            }
        } catch (e) {
            console.error('[ServiceWorker] ❌ Failed to parse redirect URL:', e);
        }
    }
});

/**
 * Analyze resume - with improved error handling
 */
async function analyzeResume(payload, sendResponse) {
    try {
        console.log('[Background] Analyzing resume...');

        if (!payload || !payload.resumeText || !payload.jobDescription) {
            throw new Error('Missing required fields: resumeText and jobDescription');
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 60000); // 60s for LLM

        const response = await fetch(`${CONFIG.API_BASE_URL}/analysis/analyze`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
        });

        clearTimeout(timeout);

        if (!response.ok) {
            let errorData;
            try {
                const text = await response.text();
                errorData = text ? JSON.parse(text) : { error: `HTTP ${response.status}` };
            } catch (parseError) {
                errorData = { error: `HTTP ${response.status}` };
            }
            throw new Error(errorData.error || 'Analyze failed');
        }

        const data = await response.json().catch((error) => {
            console.error('[Background] Failed to parse response JSON:', error);
            throw new Error('Invalid server response format');
        });

        sendResponse({ success: true, data });
    } catch (error) {
        console.error('[Background] Analyze error:', error);

        let errorMessage = error.message;
        if (error.name === 'AbortError') {
            errorMessage = 'Analyze request timed out';
        }

        sendResponse({ success: false, error: errorMessage });
    }
}

// ──────────────────────────────────────────────────────────────────────────────
// VISION CAPTURE & TRUSTED CDP INPUT DRIVER (Phases 3 & 4)
// ──────────────────────────────────────────────────────────────────────────────
const cdpAttachedTabs = new Set();

async function ensureDebuggerAttached(tabId) {
    if (!chrome.debugger || !tabId) return false;
    if (cdpAttachedTabs.has(tabId)) return true;
    return new Promise((resolve) => {
        chrome.debugger.attach({ tabId }, '1.3', () => {
            if (chrome.runtime.lastError) {
                console.warn('[ServiceWorker] CDP attach skipped:', chrome.runtime.lastError.message);
                resolve(false);
            } else {
                cdpAttachedTabs.add(tabId);
                resolve(true);
            }
        });
    });
}

async function detachDebuggerSafely(tabId) {
    if (!chrome.debugger || !tabId) return true;
    return new Promise((resolve) => {
        try {
            chrome.debugger.detach({ tabId }, () => {
                cdpAttachedTabs.delete(tabId);
                resolve(true);
            });
        } catch (e) {
            cdpAttachedTabs.delete(tabId);
            resolve(true);
        }
    });
}

async function sendDebuggerCommand(tabId, method, params = {}) {
    return new Promise((resolve, reject) => {
        try {
            chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                } else {
                    resolve(result);
                }
            });
        } catch (e) {
            reject(e);
        }
    });
}

async function isEnhancedCompatibilityEnabled() {
    if (!chrome.storage?.local?.get) return false;
    return new Promise((resolve) => {
        chrome.storage.local.get(['enhancedCompatibilityMode'], (res) => {
            resolve(res?.enhancedCompatibilityMode === true);
        });
    });
}

if (chrome.debugger && chrome.debugger.onDetach) {
    chrome.debugger.onDetach.addListener((source) => {
        if (source && source.tabId) cdpAttachedTabs.delete(source.tabId);
    });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || !request.type) return false;

    if (request.type === 'CAPTURE_VISIBLE_TAB') {
        const winId = sender?.tab?.windowId || chrome.windows.WINDOW_ID_CURRENT;
        chrome.tabs.captureVisibleTab(winId, { format: 'jpeg', quality: 75 }, (dataUrl) => {
            if (chrome.runtime.lastError || !dataUrl) {
                sendResponse({ success: false, error: chrome.runtime.lastError?.message || 'Capture failed' });
            } else {
                sendResponse({ success: true, dataUrl });
            }
        });
        return true;
    }

    if (request.type === 'CDP_GET_AX_TREE') {
        const tabId = sender?.tab?.id || request.tabId;
        if (!tabId) {
            sendResponse({ success: false, error: 'Missing tabId' });
            return false;
        }
        (async () => {
            const optedIn = await isEnhancedCompatibilityEnabled();
            if (!optedIn) return sendResponse({ success: false, disabled: true });
            const attached = await ensureDebuggerAttached(tabId);
            if (!attached) return sendResponse({ success: false, fallback: true });
            try {
                const tree = await sendDebuggerCommand(tabId, 'Accessibility.getFullAXTree', {});
                let matchedCoords = null;
                const q = String(request.queryName || '').trim().toLowerCase();
                if (q && Array.isArray(tree?.nodes)) {
                    const hit = tree.nodes.find((n) => {
                        const nm = String(n?.name?.value || '').trim().toLowerCase();
                        return nm && (nm === q || nm.includes(q) || q.includes(nm)) && n.backendDOMNodeId;
                    });
                    if (hit && hit.backendDOMNodeId) {
                        try {
                            const box = await sendDebuggerCommand(tabId, 'DOM.getBoxModel', { backendDOMNodeId: hit.backendDOMNodeId });
                            const content = box?.model?.content;
                            if (Array.isArray(content) && content.length >= 6) {
                                matchedCoords = {
                                    x: Math.round((content[0] + content[4]) / 2),
                                    y: Math.round((content[1] + content[5]) / 2)
                                };
                            }
                        } catch (boxErr) { }
                    }
                }
                sendResponse({ success: true, nodesCount: tree?.nodes?.length || 0, matchedCoords });
            } catch (err) {
                sendResponse({ success: false, error: err.message });
            } finally {
                await detachDebuggerSafely(tabId);
            }
        })();
        return true;
    }

    if (request.type === 'CDP_CAPTURE_SCREENSHOT') {
        const tabId = sender?.tab?.id || request.tabId;
        (async () => {
            const optedIn = await isEnhancedCompatibilityEnabled();
            if (!optedIn) return sendResponse({ success: false, disabled: true });
            const attached = tabId ? await ensureDebuggerAttached(tabId) : false;
            if (attached) {
                try {
                    const shot = await sendDebuggerCommand(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 75 });
                    if (shot?.data) {
                        return sendResponse({ success: true, dataUrl: `data:image/jpeg;base64,${shot.data}` });
                    }
                } catch (err) {
                    // Fallback to captureVisibleTab below
                } finally {
                    await detachDebuggerSafely(tabId);
                }
            }
            const winId = sender?.tab?.windowId || chrome.windows.WINDOW_ID_CURRENT;
            chrome.tabs.captureVisibleTab(winId, { format: 'jpeg', quality: 75 }, (dataUrl) => {
                if (chrome.runtime.lastError || !dataUrl) {
                    sendResponse({ success: false, error: chrome.runtime.lastError?.message || 'Capture failed' });
                } else {
                    sendResponse({ success: true, dataUrl });
                }
            });
        })();
        return true;
    }

    if (request.type === 'CDP_ESCALATE_ACTION') {
        const tabId = sender?.tab?.id || request.tabId;
        if (!tabId || typeof request.x !== 'number' || typeof request.y !== 'number') {
            sendResponse({ success: false, error: 'Missing tabId or coordinates' });
            return false;
        }
        (async () => {
            const optedIn = await isEnhancedCompatibilityEnabled();
            if (!optedIn) return sendResponse({ success: false, disabled: true });
            const attached = await ensureDebuggerAttached(tabId);
            if (!attached) return sendResponse({ success: false, fallback: true });
            const x = Math.round(request.x);
            const y = Math.round(request.y);
            let detached = false;
            try {
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
                if (request.text && String(request.text).length > 0) {
                    await sendDebuggerCommand(tabId, 'Input.insertText', { text: String(request.text) });
                }
                sendResponse({ success: true, trusted: true, detached: true });
            } catch (err) {
                sendResponse({ success: false, error: err.message });
            } finally {
                await detachDebuggerSafely(tabId);
                detached = true;
            }
        })();
        return true;
    }

    if (
        request.type === 'PAUSE_AGENT' ||
        request.type === 'RESUME_AGENT' ||
        request.type === 'CONTINUE_SKIP_AGENT' ||
        request.type === 'CONTINUE_AGENT' ||
        request.type === 'STOP_AGENT' ||
        request.type === 'AGENT_SESSION_STOP'
    ) {
        const canonicalStatus = (request.type === 'PAUSE_AGENT')
            ? 'PAUSED'
            : ((request.type === 'STOP_AGENT' || request.type === 'AGENT_SESSION_STOP') ? 'STOPPED' : 'RUNNING');
        const nextStateName = canonicalStatus === 'PAUSED'
            ? 'PAUSED_MANUAL'
            : (canonicalStatus === 'STOPPED' ? 'STOPPED' : 'RUNNING');
        const sessionSnapshot = {
            status: canonicalStatus,
            state: nextStateName,
            isRunning: canonicalStatus === 'RUNNING' || canonicalStatus === 'PAUSED',
            isPaused: canonicalStatus === 'PAUSED',
            updatedAt: Date.now()
        };
        try {
            if (chrome.storage?.session?.set) {
                chrome.storage.session.set({ jobOrbitAgentState: sessionSnapshot }).catch?.(() => { });
            }
        } catch (e) { }

        const explicitTabId = request.tabId || sender?.tab?.id;
        const dispatchToTab = (tabId) => {
            if (!tabId) return sendResponse({ success: false, error: 'Missing active tabId' });
            chrome.tabs.sendMessage(tabId, { type: request.type, value: request.value }, (resp) => {
                void chrome.runtime?.lastError;
                sendResponse({ success: true, tabId, state: sessionSnapshot, response: resp || null });
            });
        };

        if (explicitTabId) {
            dispatchToTab(explicitTabId);
        } else if (chrome.tabs?.query) {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                dispatchToTab(tabs?.[0]?.id);
            });
        } else {
            sendResponse({ success: true, state: sessionSnapshot });
        }
        return true;
    }

    if (request.type === 'GET_FOCUS_AUTOFILL_SETTINGS') {
        if (!chrome.storage?.local?.get) {
            sendResponse({ success: true, settings: { globalMode: 'auto', siteOverrides: {} } });
            return false;
        }
        chrome.storage.local.get(['focusAutofillSettings'], (res) => {
            const raw = res?.focusAutofillSettings || {};
            const valid = new Set(['auto', 'on', 'off']);
            const globalMode = valid.has(raw.globalMode) ? raw.globalMode : 'auto';
            const siteOverrides = (raw.siteOverrides && typeof raw.siteOverrides === 'object') ? raw.siteOverrides : {};
            sendResponse({ success: true, settings: { globalMode, siteOverrides } });
        });
        return true;
    }

    if (request.type === 'SET_FOCUS_AUTOFILL_SETTINGS') {
        const raw = request.settings || {};
        const valid = new Set(['auto', 'on', 'off']);
        const globalMode = valid.has(raw.globalMode) ? raw.globalMode : 'auto';
        const siteOverrides = {};
        if (raw.siteOverrides && typeof raw.siteOverrides === 'object') {
            for (const [k, v] of Object.entries(raw.siteOverrides)) {
                const nh = String(k || '').trim().toLowerCase().replace(/^www\./, '');
                if (nh && valid.has(v)) siteOverrides[nh] = v;
            }
        }
        const normalized = { globalMode, siteOverrides };
        const dispatchToActive = (tabId) => {
            if (tabId) {
                chrome.tabs.sendMessage(tabId, { type: 'SET_FOCUS_AUTOFILL_SETTINGS', settings: normalized }, () => {
                    void chrome.runtime?.lastError;
                    sendResponse({ success: true, settings: normalized });
                });
            } else {
                sendResponse({ success: true, settings: normalized });
            }
        };
        if (chrome.storage?.local?.set) {
            chrome.storage.local.set({ focusAutofillSettings: normalized }, () => {
                if (request.tabId) dispatchToActive(request.tabId);
                else if (chrome.tabs?.query) chrome.tabs.query({ active: true, currentWindow: true }, (t) => dispatchToActive(t?.[0]?.id));
                else sendResponse({ success: true, settings: normalized });
            });
            return true;
        }
        sendResponse({ success: true, settings: normalized });
        return false;
    }

    if (request.type === 'BROADCAST_FILL_FRAMES' || request.type === 'ENSURE_AND_DISPATCH_TO_TAB') {
        const targetTabId = request.tabId || sender?.tab?.id;
        if (!targetTabId) {
            sendResponse({ success: false, error: 'Missing tabId' });
            return false;
        }
        (async () => {
            try {
                const prep = await ensureTabContentScriptReady(targetTabId);
                const innerMsg = request.payload || {
                    type: request.mode === 'autonomous' ? 'RUN_AUTONOMOUS_AGENT' : 'PERFORM_AUTOFILL',
                    mode: request.mode || 'autonomous',
                    profile: request.profile || {},
                    excludeTopFrame: Boolean(request.excludeTopFrame)
                };
                if (!innerMsg.type) {
                    innerMsg.type = request.mode === 'autonomous' ? 'RUN_AUTONOMOUS_AGENT' : 'PERFORM_AUTOFILL';
                }
                chrome.tabs.sendMessage(targetTabId, innerMsg, (resp) => {
                    void chrome.runtime?.lastError;
                    sendResponse({ success: true, injected: prep.injected, response: resp || null });
                });
            } catch (err) {
                sendResponse({ success: false, error: err?.message || 'Broadcast failed' });
            }
        })();
        return true;
    }

    if (request.type === 'CDP_CLICK' || request.type === 'CDP_TRUSTED_CLICK') {
        const tabId = sender?.tab?.id || request.tabId;
        if (!tabId || typeof request.x !== 'number' || typeof request.y !== 'number') {
            sendResponse({ success: false, error: 'Missing tabId or coordinates' });
            return false;
        }
        (async () => {
            const ok = await ensureDebuggerAttached(tabId);
            if (!ok) return sendResponse({ success: false, fallback: true });
            const x = Math.round(request.x);
            const y = Math.round(request.y);
            try {
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
                await sendDebuggerCommand(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
                sendResponse({ success: true, trusted: true });
            } catch (err) {
                sendResponse({ success: false, error: err.message });
            } finally {
                if (request.oneShot || request.type === 'CDP_TRUSTED_CLICK') {
                    await detachDebuggerSafely(tabId);
                }
            }
        })();
        return true;
    }

    if (request.type === 'CDP_DETACH') {
        const tabId = sender?.tab?.id || request.tabId;
        if (tabId && cdpAttachedTabs.has(tabId) && chrome.debugger) {
            chrome.debugger.detach({ tabId }, () => {
                cdpAttachedTabs.delete(tabId);
                sendResponse({ success: true });
            });
            return true;
        }
        sendResponse({ success: true });
        return false;
    }

    return false;
});

if (typeof globalThis !== 'undefined') {
    globalThis.__serviceWorkerAuthController = {
        generateAuthNonce,
        startRedirectLogin,
        handleExternalClerkAuthComplete,
        requestTokenRefresh,
        handleSignOut,
        storePendingAuthState,
        readPendingAuthState,
        clearPendingAuthState
    };
    globalThis.__serviceWorkerSidePanelController = {
        normalizeSwHostname,
        classifyTabJobPortalFast,
        evaluateTabSidePanelContext,
        setSidePanelEnabledForTab,
        setSidePanelPinned: (val) => { sidePanelPinned = Boolean(val); },
        setCachedFocusSettings: (s) => { cachedFocusAutofillSettings = s || { globalMode: 'auto', siteOverrides: {} }; },
        getState: () => ({ sidePanelPinned, lastActiveJobContext, manualOpenedTabs: Array.from(manualOpenedTabs), cachedFocusAutofillSettings }),
        resetTestState: () => {
            sidePanelPinned = false;
            tabJobPortalCache.clear();
            manualOpenedTabs.clear();
            lastActiveJobContext = { tabId: null, hostname: '', isJobPortal: false, url: '' };
            cachedFocusAutofillSettings = { globalMode: 'auto', siteOverrides: {} };
        }
    };
}
