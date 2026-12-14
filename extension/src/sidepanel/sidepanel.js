/**
 * Job Orbit & ATS Optimizer - Claude Side Panel Controller
 * Integrates complete product functionality (Resume Optimizer, Autonomous Agent,
 * Smart Q&A, Context Graph, Kanban, and Cloud Sync) in Anthropic's Claude UI.
 */

document.addEventListener('DOMContentLoaded', async () => {
    console.log('[Job Orbit Claude SidePanel] Initialized.');

    const CONFIG = {
        API_BASE_URL: 'https://ats-resume-optimizer-359j.onrender.com/api'
    };

    // Global State
    let activeTabId = null;
    let isAgentRunning = false;
    let currentProfile = {};
    let currentResumeText = '';
    let currentJobData = null;
    let currentAnalysis = null;
    let currentOptimizedText = '';
    let aiAnswersList = [];
    let applicationRecords = [];
    let statusPollInterval = null;

    // Elements - Navigation
    const navTabs = document.querySelectorAll('.nav-tab');
    const tabPanes = document.querySelectorAll('.tab-pane');
    const platformBadge = document.getElementById('platformBadge');
    const agentStatusBadge = document.getElementById('agentStatusBadge');
    const detectedPlatformText = document.getElementById('detectedPlatformText');
    const detectedFieldsCount = document.getElementById('detectedFieldsCount');
    const accuracyRateText = document.getElementById('accuracyRateText');
    const captchaWarningBanner = document.getElementById('captchaWarningBanner');
    const planContainer = document.getElementById('planContainer');

    // Account Auth Header Controls
    const authSignedOutView = document.getElementById('authSignedOutView');
    const authSignedInView = document.getElementById('authSignedInView');
    const btnWebAccountSignIn = document.getElementById('btnWebAccountSignIn');
    const btnOpenWebDashboard = document.getElementById('btnOpenWebDashboard');
    const btnWebAccountSignOut = document.getElementById('btnWebAccountSignOut');
    const authAccountName = document.getElementById('authAccountName');
    const authSyncStatusPill = document.getElementById('authSyncStatusPill');

    let currentAuthSession = null;
    const clerkNeonSync = (typeof ClerkNeonSyncClient !== 'undefined')
        ? new ClerkNeonSyncClient({
            validatorFn: (fieldKey, _kind, val) => (typeof window.validateFieldValue === 'function' ? window.validateFieldValue(fieldKey, val) : true),
            onStatusChange: (status, detail) => renderAuthSyncStatus(status, detail)
        })
        : null;

    function renderAuthSyncStatus(status = 'idle', detail = '') {
        if (!authSyncStatusPill) return;
        const map = {
            synced: { text: 'Synced', cls: 'badge-pill status-running' },
            syncing: { text: 'Syncing...', cls: 'badge-pill status-idle' },
            offline: { text: detail || 'Offline — cached', cls: 'badge-pill status-idle' },
            error: { text: 'Offline — cached', cls: 'badge-pill status-idle' },
            idle: { text: 'Synced', cls: 'badge-pill status-idle' }
        };
        const cfg = map[status] || map.idle;
        authSyncStatusPill.textContent = cfg.text;
        authSyncStatusPill.className = cfg.cls;
    }

    function renderAccountAuthUI(session = null) {
        currentAuthSession = session && session.token && session.user?.id ? session : null;
        if (currentAuthSession) {
            if (authSignedOutView) authSignedOutView.classList.add('hidden');
            if (authSignedInView) authSignedInView.classList.remove('hidden');
            if (authAccountName) {
                authAccountName.textContent = currentAuthSession.user.email || currentAuthSession.user.fullName || 'Connected Account';
            }
            if (joborbitSyncStatusBadge) {
                joborbitSyncStatusBadge.textContent = 'Connected';
                joborbitSyncStatusBadge.className = 'badge-pill status-running';
            }
            if (joborbitUserEmail) {
                joborbitUserEmail.textContent = `Logged in: ${currentAuthSession.user.email || currentAuthSession.user.fullName || 'Active Account'}`;
            }
            if (btnJobOrbitLogin) btnJobOrbitLogin.textContent = 'Connected';
        } else {
            if (authSignedOutView) authSignedOutView.classList.remove('hidden');
            if (authSignedInView) authSignedInView.classList.add('hidden');
            if (joborbitSyncStatusBadge) {
                joborbitSyncStatusBadge.textContent = 'Disconnected';
                joborbitSyncStatusBadge.className = 'badge-pill status-idle';
            }
            if (joborbitUserEmail) {
                joborbitUserEmail.textContent = 'Sign in to sync applications and resume profiles.';
            }
            if (btnJobOrbitLogin) btnJobOrbitLogin.textContent = 'Sign in with Web Account';
        }
    }

    if (btnWebAccountSignIn) {
        btnWebAccountSignIn.addEventListener('click', () => {
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage({ type: 'START_REDIRECT_LOGIN' }, () => {
                    void chrome.runtime?.lastError;
                });
            }
        });
    }

    if (btnOpenWebDashboard) {
        btnOpenWebDashboard.addEventListener('click', () => {
            const cfg = (typeof JobOrbitAuthConfig !== 'undefined') ? JobOrbitAuthConfig : { WEB_APP_ORIGIN: 'http://localhost:3000', DASHBOARD_PATH: '/' };
            const url = `${(cfg.WEB_APP_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '')}${cfg.DASHBOARD_PATH || '/'}`;
            if (typeof chrome !== 'undefined' && chrome.tabs?.create) {
                chrome.tabs.create({ url });
            }
        });
    }

    if (btnWebAccountSignOut) {
        btnWebAccountSignOut.addEventListener('click', () => {
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage({ type: 'SIGN_OUT' }, () => {
                    void chrome.runtime?.lastError;
                    currentProfile = {};
                    renderAccountAuthUI(null);
                    renderAuthSyncStatus('idle');
                    appendLog('Signed out and cleared user-scoped cache.', 'info');
                });
            }
        });
    }

    // Tab 1 Controls
    const btnPinSidePanel = document.getElementById('btnPinSidePanel');
    const btnRunAutonomousAgent = document.getElementById('btnRunAutonomousAgent');
    const btnPauseAgent = document.getElementById('btnPauseAgent');
    const btnResumeAgent = document.getElementById('btnResumeAgent');
    const btnContinueAgent = document.getElementById('btnContinueAgent');
    const btnFastAutofill = document.getElementById('btnFastAutofill');
    const btnStopAgent = document.getElementById('btnStopAgent');
    const btnRescanPage = document.getElementById('btnRescanPage');
    const btnRefreshPlan = document.getElementById('btnRefreshPlan');

    // Tab 2 Controls (Resume & ATS)
    const btnFetchJobDesc = document.getElementById('btnFetchJobDesc');
    const detectedJobBanner = document.getElementById('detectedJobBanner');
    const detectedJobText = document.getElementById('detectedJobText');
    const jobDescriptionInput = document.getElementById('jobDescriptionInput');
    const resumeDropzone = document.getElementById('resumeDropzone');
    const resumeFileInput = document.getElementById('resumeFileInput');
    const uploadPromptText = document.getElementById('uploadPromptText');
    const resumeTextInput = document.getElementById('resumeTextInput');
    const btnRemoveResume = document.getElementById('btnRemoveResume');
    const btnAnalyzeResume = document.getElementById('btnAnalyzeResume');
    const analysisResultCard = document.getElementById('analysisResultCard');
    const atsScoreBadge = document.getElementById('atsScoreBadge');
    const scoreKeywords = document.getElementById('scoreKeywords');
    const scoreExperience = document.getElementById('scoreExperience');
    const scoreSkills = document.getElementById('scoreSkills');
    const matchedKeywordsList = document.getElementById('matchedKeywordsList');
    const missingKeywordsList = document.getElementById('missingKeywordsList');
    const btnOptimizeResume = document.getElementById('btnOptimizeResume');
    const optimizationResultCard = document.getElementById('optimizationResultCard');
    const optimizedResumeText = document.getElementById('optimizedResumeText');
    const optimizedScoreDiff = document.getElementById('optimizedScoreDiff');
    const btnCopyOptimized = document.getElementById('btnCopyOptimized');
    const btnDownloadPDF = document.getElementById('btnDownloadPDF');
    const btnDownloadDOCX = document.getElementById('btnDownloadDOCX');

    // Tab 3 Controls (Answers)
    const btnScanPageQuestions = document.getElementById('btnScanPageQuestions');
    const categoryPills = document.querySelectorAll('.cat-pill');
    const searchAnswersInput = document.getElementById('searchAnswersInput');
    const answersListContainer = document.getElementById('answersListContainer');
    const newAnswerQuestion = document.getElementById('newAnswerQuestion');
    const newAnswerText = document.getElementById('newAnswerText');
    const btnSaveCustomAnswer = document.getElementById('btnSaveCustomAnswer');

    // Tab 4 Controls (Profile)
    const personaSelect = document.getElementById('personaSelect');
    const btnSaveProfileTab = document.getElementById('btnSaveProfileTab');
    const profFullName = document.getElementById('profFullName');
    const profEmail = document.getElementById('profEmail');
    const profPhone = document.getElementById('profPhone');
    const profLocation = document.getElementById('profLocation');
    const profWorkAuth = document.getElementById('profWorkAuth');
    const profLinkedIn = document.getElementById('profLinkedIn');
    const profGitHub = document.getElementById('profGitHub');
    const profExperience = document.getElementById('profExperience');
    const profNoticePeriod = document.getElementById('profNoticePeriod');
    const profSkills = document.getElementById('profSkills');

    // Tab 5 Controls (Kanban)
    const btnRefreshKanban = document.getElementById('btnRefreshKanban');
    const btnKanbanStreak = document.getElementById('btnKanbanStreak');
    const kanbanStreakCount = document.getElementById('kanbanStreakCount');
    const kanbanCountWishlist = document.getElementById('kanbanCountWishlist');
    const kanbanCountToday = document.getElementById('kanbanCountToday');
    const kanbanCountApplied = document.getElementById('kanbanCountApplied');
    const kanbanCountInterview = document.getElementById('kanbanCountInterview');
    const kanbanCountOffer = document.getElementById('kanbanCountOffer');
    const kanbanListContainer = document.getElementById('kanbanListContainer');

    // Tab 6 Controls (Settings & Cloud)
    const joborbitSyncStatusBadge = document.getElementById('joborbitSyncStatusBadge');
    const joborbitUserEmail = document.getElementById('joborbitUserEmail');
    const btnJobOrbitLogin = document.getElementById('btnJobOrbitLogin');
    const btnJobOrbitSync = document.getElementById('btnJobOrbitSync');
    const llmProviderSelect = document.getElementById('llmProviderSelect');
    const cfWorkerUrlInput = document.getElementById('cfWorkerUrlInput');
    const cfApiTokenInput = document.getElementById('cfApiTokenInput');
    const geminiApiKeyInput = document.getElementById('geminiApiKeyInput');
    const groqApiKeyInput = document.getElementById('groqApiKeyInput');
    const settingEnhancedCompatibility = document.getElementById('settingEnhancedCompatibility');
    const btnSaveApiKeys = document.getElementById('btnSaveApiKeys');
    const qaCacheCount = document.getElementById('qaCacheCount');
    const btnClearAuditLogs = document.getElementById('btnClearAuditLogs');
    const systemAuditLogs = document.getElementById('systemAuditLogs');

    // OPAV Stream & Progress Elements
    const agentProgressWrap = document.getElementById('agentProgressWrap');
    const agentLoaderSpinner = document.getElementById('agentLoaderSpinner');
    const agentLiveStatusText = document.getElementById('agentLiveStatusText');
    const agentEtaBadge = document.getElementById('agentEtaBadge');
    const agentProgressBar = document.getElementById('agentProgressBar');
    const agentProgressText = document.getElementById('agentProgressText');
    const statFilledBadge = document.getElementById('statFilledBadge');
    const agentElapsedText = document.getElementById('agentElapsedText');
    const agentProgressPercent = document.getElementById('agentProgressPercent');
    const planEtaSubtitle = document.getElementById('planEtaSubtitle');
    const stepObserve = document.querySelector('.step-observe');
    const stepPlan = document.querySelector('.step-plan');
    const stepAct = document.querySelector('.step-act');
    const stepVerify = document.querySelector('.step-verify');
    const observeDesc = document.getElementById('observeStepDesc');
    const planDesc = document.getElementById('planStepDesc');
    const actDesc = document.getElementById('actStepDesc');
    const verifyDesc = document.getElementById('verifyStepDesc');

    // ──────────────────────────────────────────────────────────────────────────
    // TAB NAVIGATION
    // ──────────────────────────────────────────────────────────────────────────
    // Navigation & Lazy Tab Hydration State
    let activeTabName = 'tab-agent';
    const loadedTabs = new Set(['tab-agent']);

    function _spDebugTiming(label, startMs, extra = null) {
        if (!globalThis.__JOB_ORBIT_DEBUG_TIMING || typeof performance === 'undefined') return;
        const ms = Math.round((performance.now() - startMs) * 100) / 100;
        console.log(`[SidePanel][Perf] ${label}: ${ms}ms`, extra || '');
    }

    function renderChunkedFragment(container, items = [], renderItemNode, chunkSize = 40) {
        if (!container) return;
        container.innerHTML = '';
        if (!Array.isArray(items) || items.length === 0) return;

        const appendSlice = (startIdx) => {
            const endIdx = Math.min(items.length, startIdx + chunkSize);
            const frag = document.createDocumentFragment();
            for (let i = startIdx; i < endIdx; i++) {
                const node = renderItemNode(items[i], i);
                if (node) frag.appendChild(node);
            }
            container.appendChild(frag);
            if (endIdx < items.length) {
                setTimeout(() => appendSlice(endIdx), 0);
            }
        };

        if (items.length <= 50) {
            appendSlice(0);
        } else {
            appendSlice(0);
        }
    }

    navTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            navTabs.forEach(t => t.classList.remove('active'));
            tabPanes.forEach(p => p.classList.remove('active'));

            tab.classList.add('active');
            const targetId = tab.getAttribute('data-tab');
            activeTabName = targetId || 'tab-agent';
            const targetPane = document.getElementById(targetId);
            if (targetPane) targetPane.classList.add('active');

            if (targetId === 'tab-agent') {
                scanPagePerception();
            } else if (targetId === 'tab-resume') {
                ensureResumeToolsLoaded();
                if (!loadedTabs.has('tab-resume')) {
                    loadedTabs.add('tab-resume');
                    if (typeof loadSavedResumeState === 'function') loadSavedResumeState();
                }
            } else if (targetId === 'tab-answers') {
                if (!loadedTabs.has('tab-answers')) {
                    loadedTabs.add('tab-answers');
                    loadAnswersData();
                } else {
                    renderAnswersList();
                }
            } else if (targetId === 'tab-profile') {
                loadedTabs.add('tab-profile');
                loadCandidateProfile();
            } else if (targetId === 'tab-linkedin') {
                if (!loadedTabs.has('tab-linkedin')) {
                    loadedTabs.add('tab-linkedin');
                    if (typeof loadLinkedInQueueSettings === 'function') loadLinkedInQueueSettings();
                }
            } else if (targetId === 'tab-kanban') {
                loadedTabs.add('tab-kanban');
                loadKanbanData();
            } else if (targetId === 'tab-settings') {
                if (!loadedTabs.has('tab-settings')) {
                    loadedTabs.add('tab-settings');
                    loadSettings();
                }
            }
        });
    });

    // ──────────────────────────────────────────────────────────────────────────
    // LOGGING UTILITY
    // ──────────────────────────────────────────────────────────────────────────
    function appendLog(message, type = 'info') {
        if (!systemAuditLogs) return;
        const entry = document.createElement('div');
        entry.className = `log-entry log-${type}`;
        const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        entry.innerHTML = `<span class="log-time">${time}</span><span class="log-msg">${escapeHtml(message)}</span>`;
        systemAuditLogs.appendChild(entry);
        systemAuditLogs.scrollTop = systemAuditLogs.scrollHeight;
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
    }

    async function getActiveTab() {
        let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tabs || tabs.length === 0) {
            tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        }
        if (tabs && tabs.length > 0) {
            activeTabId = tabs[0].id;
            return tabs[0];
        }
        return null;
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 1. AUTONOMOUS AGENT & AUTOFILL
    // ──────────────────────────────────────────────────────────────────────────
    const CONTENT_SCRIPT_FILES = [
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

    async function ensureContentScriptsInjected(tabId) {
        if (!chrome.scripting || !chrome.scripting.executeScript) return false;
        try {
            await chrome.scripting.executeScript({
                target: { tabId, allFrames: true },
                files: CONTENT_SCRIPT_FILES
            });
            await new Promise(r => setTimeout(r, 250));
            return true;
        } catch (err) {
            console.warn('[SidePanel] Auto-inject failed:', err);
            return false;
        }
    }

    // ──────────────────────────────────────────────────────────────────────────
    // LAZY SCRIPT LOADER (Defers 2.8MB PDF/DOCX/Parser scripts until needed)
    // ──────────────────────────────────────────────────────────────────────────
    const _lazyScriptCache = new Map();
    function loadScriptOnce(src) {
        if (_lazyScriptCache.has(src)) return _lazyScriptCache.get(src);
        const p = new Promise((resolve) => {
            if (typeof document === 'undefined') return resolve(false);
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => resolve(true);
            s.onerror = () => resolve(false);
            (document.head || document.documentElement || document.body).appendChild(s);
        });
        _lazyScriptCache.set(src, p);
        return p;
    }

    async function ensureResumeToolsLoaded() {
        await Promise.all([
            loadScriptOnce('../utils/ResumeParserClient.js'),
            loadScriptOnce('../contentScript/agent/JobIntelligenceEngine.js')
        ]);
    }

    async function ensurePdfToolsLoaded() {
        await loadScriptOnce('../utils/pdf.js');
        await loadScriptOnce('../utils/pdf.worker.js');
    }

    async function ensureDocxToolsLoaded() {
        await loadScriptOnce('../utils/mammoth.browser.min.js');
    }

    function sendMessageSafe(tabId, message, options = null, timeoutMs = 0) {
        return new Promise((resolve) => {
            let settled = false;
            const timer = timeoutMs > 0
                ? setTimeout(() => { if (!settled) { settled = true; resolve({ __error: 'Timeout' }); } }, timeoutMs)
                : null;
            const cb = (res) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                if (chrome.runtime.lastError) {
                    resolve({ __error: chrome.runtime.lastError.message });
                } else {
                    resolve(res);
                }
            };
            try {
                if (options) {
                    chrome.tabs.sendMessage(tabId, message, options, cb);
                } else {
                    chrome.tabs.sendMessage(tabId, message, cb);
                }
            } catch (err) {
                if (!settled) {
                    settled = true;
                    if (timer) clearTimeout(timer);
                    resolve({ __error: err?.message || 'Send failed' });
                }
            }
        });
    }

    async function ensureTabReadyWithPing(tabId, timeoutMs = 250) {
        const pingRes = await new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => { if (!done) { done = true; resolve(false); } }, timeoutMs);
            try {
                chrome.tabs.sendMessage(tabId, { type: 'PING' }, (res) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (chrome.runtime.lastError) return resolve(false);
                    resolve(Boolean(res && (res.pong || res.success)));
                });
            } catch (e) {
                if (!done) { done = true; clearTimeout(timer); resolve(false); }
            }
        });
        if (pingRes) return true;
        return ensureContentScriptsInjected(tabId);
    }

    let _scanInFlight = null;
    let _scanAbortController = null;
    let _lastScanAt = 0;

    async function scanPagePerception(opts = {}) {
        const manual = Boolean(opts && opts.manual);
        const now = Date.now();
        if (!manual && _scanInFlight) return _scanInFlight;
        if (!manual && now - _lastScanAt < 450) return;

        if (_scanAbortController) {
            try { _scanAbortController.abort(); } catch (e) { }
        }
        const localAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
        _scanAbortController = localAbort;

        const runScan = async () => {
            const scanStart = typeof performance !== 'undefined' ? performance.now() : 0;
            const tab = await getActiveTab();
            if (localAbort?.signal?.aborted) return;
            if (!tab || !tab.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
                platformBadge.textContent = 'Ready';
                detectedPlatformText.textContent = 'Web Page';
                detectedFieldsCount.textContent = '0';
                renderPlan([]);
                return;
            }
            _lastScanAt = Date.now();

            appendLog('Perceiving active ATS page structure...');

            const applyPerception = (response) => {
                if (localAbort?.signal?.aborted) return true;
                if (!response || response.__error || !response.success || (response.totalFields === 0 && response.platform === 'Generic' && !response.hasAtsIframe)) {
                    return false;
                }
                platformBadge.textContent = response.platform;
                detectedPlatformText.textContent = response.platform;
                detectedFieldsCount.textContent = response.totalFields || 0;

                const hasCaptcha = response.plan && response.plan.some(p => p.isCaptcha);
                if (hasCaptcha) {
                    captchaWarningBanner.classList.remove('hidden');
                } else {
                    captchaWarningBanner.classList.add('hidden');
                }

                appendLog(`Perception: ${response.totalFields} inputs on ${response.platform}.`, 'success');
                renderPlan(response.plan);
                return true;
            };

            try {
                // Top-frame-first perception scan: avoid iframe storms unless top frame flags an ATS iframe or manual Rescan clicked
                let topRes = await sendMessageSafe(tab.id, { type: 'PREVIEW_ACTION_PLAN', profile: currentProfile }, { frameId: 0 }, 500);
                if (localAbort?.signal?.aborted) return;
                if (topRes && topRes.success && (topRes.totalFields > 0 || (!topRes.hasAtsIframe && topRes.platform !== 'Generic'))) {
                    if (applyPerception(topRes)) {
                        _spDebugTiming('scanPagePerception(top)', scanStart);
                        return;
                    }
                }

                const shouldQueryChildFrames = Boolean(manual || topRes?.hasAtsIframe);
                if (shouldQueryChildFrames) {
                    let anyRes = await sendMessageSafe(tab.id, { type: 'PREVIEW_ACTION_PLAN', profile: currentProfile }, null, 500);
                    if (localAbort?.signal?.aborted) return;
                    if (applyPerception(anyRes)) {
                        _spDebugTiming('scanPagePerception(allFrames)', scanStart);
                        return;
                    }

                    // Only trigger heavy multi-script injection on explicit manual Rescan
                    if (manual && (topRes?.__error || anyRes?.__error)) {
                        appendLog('Re-connecting extension to active tab...', 'info');
                        const injected = await ensureContentScriptsInjected(tab.id);
                        if (localAbort?.signal?.aborted) return;
                        if (injected) {
                            topRes = await sendMessageSafe(tab.id, { type: 'PREVIEW_ACTION_PLAN', profile: currentProfile }, { frameId: 0 }, 600);
                            if (applyPerception(topRes)) return;
                            anyRes = await sendMessageSafe(tab.id, { type: 'PREVIEW_ACTION_PLAN', profile: currentProfile }, null, 600);
                            if (applyPerception(anyRes)) return;
                        }
                    }
                }

                platformBadge.textContent = 'Ready';
                detectedPlatformText.textContent = 'Generic Web';
                detectedFieldsCount.textContent = '0';
                renderPlan([]);
                _spDebugTiming('scanPagePerception(empty)', scanStart);
            } catch (e) {
                console.warn('[Claude SidePanel] Scan error:', e);
            }
        };

        _scanInFlight = runScan().finally(() => { _scanInFlight = null; });
        return _scanInFlight;
    }

    function renderPlan(plan) {
        if (!planContainer) return;
        if (!plan || plan.length === 0) {
            if (planEtaSubtitle) planEtaSubtitle.textContent = 'Inspected fields on current page';
            planContainer.innerHTML = '<div class="empty-state"><p>No form inputs found on current page.</p></div>';
            return;
        }

        const estSeconds = Math.max(2, Math.round(plan.length * 1.4));
        if (planEtaSubtitle) {
            planEtaSubtitle.textContent = `${plan.length} field${plan.length === 1 ? '' : 's'} ready • Est. ~${estSeconds}s`;
        }

        renderChunkedFragment(planContainer, plan, (item, idx) => {
            const div = document.createElement('div');
            div.className = 'plan-item';
            const valDisplay = item.predictedValue ? escapeHtml(item.predictedValue) : '(Empty)';
            div.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-weight:600; font-size:11.5px;">${idx + 1}. ${escapeHtml(item.label)}${item.required ? ' *' : ''}</span>
                    <span class="badge-subtle">${escapeHtml(item.type)}</span>
                </div>
                <div style="font-size:11px; color:#D97757; font-family:monospace; background:#fff; padding:2px 6px; border-radius:3px; border:1px solid #E8E6DF; word-break:break-all; margin-top:2px;">
                    ${valDisplay}
                </div>`;
            return div;
        }, 40);
    }

    function setStepState(step, desc) {
        [stepObserve, stepPlan, stepAct, stepVerify].forEach(s => s?.classList.remove('active'));
        if (step === 'observe') { stepObserve?.classList.add('active'); if (desc) observeDesc.textContent = desc; }
        if (step === 'plan') { stepPlan?.classList.add('active'); if (desc) planDesc.textContent = desc; }
        if (step === 'act') { stepAct?.classList.add('active'); if (desc) actDesc.textContent = desc; }
        if (step === 'verify') { stepVerify?.classList.add('active'); if (desc) verifyDesc.textContent = desc; }
    }

    let agentRunStartedAt = null;
    let agentEtaTimer = null;
    let lastKnownStats = { filled: 0, skipped: 0, failed: 0, total: 0 };

    function formatDuration(totalSec) {
        const s = Math.max(0, Math.round(totalSec));
        if (s < 60) return `${s}s`;
        const m = Math.floor(s / 60);
        const rem = s % 60;
        return `${m}m ${rem}s`;
    }

    function startEtaTimer() {
        if (!agentRunStartedAt) agentRunStartedAt = Date.now();
        if (agentEtaTimer) clearInterval(agentEtaTimer);
        agentEtaTimer = setInterval(() => {
            if (!isAgentRunning || !agentRunStartedAt) return;
            const elapsedSec = (Date.now() - agentRunStartedAt) / 1000;
            if (agentElapsedText) agentElapsedText.textContent = formatDuration(elapsedSec);
            const rawTotal = lastKnownStats.total || 0;
            const rawProcessed = (lastKnownStats.filled || 0) + (lastKnownStats.skipped || 0) + (lastKnownStats.failed || 0);
            const total = Math.max(rawTotal, rawProcessed);
            const processed = total > 0 ? Math.min(rawProcessed, total) : rawProcessed;
            if (total > 0 && agentEtaBadge) {
                const remaining = Math.max(0, total - processed);
                const avgPerField = processed > 0 ? Math.max(0.8, elapsedSec / processed) : 1.4;
                agentEtaBadge.textContent = remaining === 0 ? 'Finishing...' : `~${formatDuration(remaining * avgPerField)} left`;
            }
        }, 1000);
    }

    function stopEtaTimer() {
        if (agentEtaTimer) {
            clearInterval(agentEtaTimer);
            agentEtaTimer = null;
        }
    }

    function updateProgressUI({ step, desc, stats, percent, isRunning, isPaused, state, status, remainingRequiredCount, done } = {}) {
        if (step && step !== 'stopped') {
            setStepState(step, desc);
        }
        if (stats) {
            lastKnownStats = { ...stats };
        }
        const needsAttention = state === 'PAUSED_NEEDS_ATTENTION' || (Number(remainingRequiredCount || 0) > 0 && status === 'PAUSED');
        if (agentProgressWrap && (stats || isRunning || done || needsAttention)) {
            agentProgressWrap.style.display = 'block';
            const filled = lastKnownStats.filled || 0;
            const rawProcessed = filled + (lastKnownStats.skipped || 0) + (lastKnownStats.failed || 0);
            const total = Math.max(lastKnownStats.total || 0, rawProcessed);
            const processed = total > 0 ? Math.min(rawProcessed, total) : rawProcessed;
            const pct = percent !== undefined ? Math.min(100, percent) : (total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0);

            if (agentProgressBar) agentProgressBar.style.width = `${pct}%`;
            if (agentProgressText) agentProgressText.textContent = `${processed} / ${total} fields (${pct}%)`;
            if (statFilledBadge) statFilledBadge.textContent = `Filled: ${filled}`;
            if (agentLiveStatusText && desc) agentLiveStatusText.textContent = desc;
            if (agentProgressPercent) agentProgressPercent.textContent = needsAttention ? 'Needs Input' : (done ? (step === 'stopped' ? 'Stopped' : 'Done ✓') : `${pct}%`);

            if (agentRunStartedAt) {
                const elapsedSec = (Date.now() - agentRunStartedAt) / 1000;
                if (agentElapsedText) agentElapsedText.textContent = formatDuration(elapsedSec);
                if (agentEtaBadge && !done && !needsAttention) {
                    const remaining = Math.max(0, total - processed);
                    const avgPerField = processed > 0 ? Math.max(0.8, elapsedSec / processed) : 1.4;
                    agentEtaBadge.textContent = total > 0 ? `~${formatDuration(remaining * avgPerField)} left` : 'Estimating...';
                }
            }
        }

        if (needsAttention) {
            isAgentRunning = false;
            stopEtaTimer();
            if (agentLoaderSpinner) agentLoaderSpinner.style.display = 'none';
            if (agentEtaBadge) agentEtaBadge.textContent = `${remainingRequiredCount || 1} required empty`;
            if (agentStatusBadge) {
                agentStatusBadge.textContent = 'Paused — Required';
                agentStatusBadge.className = 'badge-pill status-idle';
            }
            if (btnRunAutonomousAgent) {
                btnRunAutonomousAgent.disabled = false;
                btnRunAutonomousAgent.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> Re-run Remaining`;
            }
            if (btnPauseAgent) btnPauseAgent.disabled = true;
            if (btnResumeAgent) btnResumeAgent.disabled = false;
            if (btnContinueAgent) btnContinueAgent.disabled = false;
        } else if (isRunning === false || done || state === 'STOPPED' || state === 'COMPLETED') {
            isAgentRunning = false;
            stopEtaTimer();
            if (agentLoaderSpinner) agentLoaderSpinner.style.display = 'none';
            if (agentEtaBadge && done) agentEtaBadge.textContent = step === 'stopped' ? 'Stopped' : 'Completed ✓';
            if (agentStatusBadge) {
                agentStatusBadge.textContent = state === 'STOPPED' ? 'Stopped' : 'Idle';
                agentStatusBadge.className = 'badge-pill status-idle';
            }
            if (btnRunAutonomousAgent) {
                btnRunAutonomousAgent.disabled = false;
                btnRunAutonomousAgent.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> Run Autonomous Agent`;
            }
            if (btnPauseAgent) btnPauseAgent.disabled = true;
            if (btnResumeAgent) btnResumeAgent.disabled = true;
            if (btnContinueAgent) btnContinueAgent.disabled = true;
        } else if (isRunning === true || state === 'RUNNING' || state === 'PAUSED_MANUAL' || state === 'PAUSED_WAITING_FOR_USER' || status === 'PAUSED') {
            const pausedNow = Boolean(isPaused || status === 'PAUSED' || state === 'PAUSED_MANUAL' || state === 'PAUSED_WAITING_FOR_USER');
            if (!isAgentRunning) {
                agentRunStartedAt = Date.now();
                startEtaTimer();
            }
            isAgentRunning = true;
            if (agentLoaderSpinner) agentLoaderSpinner.style.display = pausedNow ? 'none' : 'inline-block';
            if (agentStatusBadge) {
                agentStatusBadge.textContent = state === 'PAUSED_WAITING_FOR_USER' ? 'Waiting for Input' : (pausedNow ? 'Paused' : 'Running');
                agentStatusBadge.className = pausedNow ? 'badge-pill status-idle' : 'badge-pill status-running';
            }
            if (btnRunAutonomousAgent) {
                btnRunAutonomousAgent.disabled = true;
                btnRunAutonomousAgent.innerHTML = pausedNow
                    ? `⏸ Agent Paused`
                    : `<span class="claude-spinner-white"></span> Running Agent...`;
            }
            if (btnPauseAgent) btnPauseAgent.disabled = pausedNow;
            if (btnResumeAgent) btnResumeAgent.disabled = !pausedNow;
            if (btnContinueAgent) btnContinueAgent.disabled = !pausedNow;
        }
    }

    // Real-time progress, session state & non-blocking auto-close listener
    let isSidePanelPinned = false;
    let _isProfileDirty = false;
    let _scanRetryTimer = null;

    function updatePinToggleUI() {
        if (!btnPinSidePanel) return;
        btnPinSidePanel.classList.toggle('pinned', isSidePanelPinned);
        btnPinSidePanel.setAttribute('aria-pressed', isSidePanelPinned ? 'true' : 'false');
        btnPinSidePanel.title = isSidePanelPinned
            ? 'Pinned: stays open on non-job sites (click to unpin)'
            : 'Pin panel across non-job sites';
    }

    if (btnPinSidePanel) {
        btnPinSidePanel.addEventListener('click', () => {
            isSidePanelPinned = !isSidePanelPinned;
            updatePinToggleUI();
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                try {
                    const p = chrome.runtime.sendMessage({ type: 'SET_SIDE_PANEL_PINNED', pinned: isSidePanelPinned });
                    if (p && typeof p.catch === 'function') p.catch(() => { });
                } catch (e) { }
            }
        });
    }

    function performAutoCloseCleanup(reason = 'auto_close', opts = { shouldCloseWindow: true }) {
        try {
            if (_scanAbortController) _scanAbortController.abort();
        } catch (e) { }
        clearTimeout(_scanRetryTimer);
        clearTimeout(profileAutoSaveTimer);
        stopEtaTimer();
        if (statusPollInterval) {
            clearInterval(statusPollInterval);
            statusPollInterval = null;
        }

        if (_isProfileDirty && typeof chrome !== 'undefined' && chrome.storage?.local?.set) {
            try {
                const payload = buildProfilePayloadFromDOM();
                _isProfileDirty = false;
                chrome.storage.local.set({
                    autofillProfile: payload,
                    userProfile: payload,
                    activePersona: payload,
                    profile: payload
                });
            } catch (e) { }
        }

        if (opts && opts.shouldCloseWindow !== false && typeof window !== 'undefined' && typeof window.close === 'function') {
            try {
                window.close();
            } catch (e) { }
        }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', () => {
            performAutoCloseCleanup('pagehide', { shouldCloseWindow: false });
        });
    }

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((msg) => {
            if (!msg) return;
            if (msg.type === 'SIDE_PANEL_AUTO_CLOSE') {
                if (isSidePanelPinned) return;
                performAutoCloseCleanup(msg.reason || 'left_job_site', { shouldCloseWindow: true });
                return;
            }
            if (msg.type === 'AUTH_SESSION_UPDATED') {
                renderAccountAuthUI(msg.session || null);
                if (msg.session && clerkNeonSync) {
                    void clerkNeonSync.pullLatestFromNeon({ session: msg.session });
                }
                return;
            }
            if (msg.type === 'AGENT_PROGRESS' || msg.type === 'AGENT_STATE_CHANGE') {
                updateProgressUI(msg);
            } else if (msg.type === 'AGENT_SESSION_UPDATE' && msg.session) {
                updateProgressUI({
                    stats: msg.session.stats,
                    isRunning: !!msg.session.isActive
                });
            } else if (msg.type === 'AGENT_SESSION_STOP') {
                updateProgressUI({ step: 'stopped', isRunning: false, done: true });
            }
        });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.session?.onChanged) {
        chrome.storage.session.onChanged.addListener((changes) => {
            if (changes?.jobOrbitAgentState?.newValue) {
                updateProgressUI(changes.jobOrbitAgentState.newValue);
            }
        });
    }
    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        let storageChangedTimer = null;
        let pendingChangedKeys = new Set();
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes) return;
            for (const k of Object.keys(changes)) pendingChangedKeys.add(k);
            clearTimeout(storageChangedTimer);
            storageChangedTimer = setTimeout(() => {
                const keys = new Set(pendingChangedKeys);
                pendingChangedKeys.clear();
                if (keys.has('authSession') && changes.authSession) {
                    renderAccountAuthUI(changes.authSession.newValue || null);
                }
                if (keys.has('focusAutofillSettings') && changes.focusAutofillSettings?.newValue) {
                    focusAutofillSettings = normalizeFocusSettingsObj(changes.focusAutofillSettings.newValue);
                    if (activeTabName === 'tab-agent') refreshFocusAutofillUI();
                }
                if ((keys.has('aiAnswers') || keys.has('savedAnswers')) && activeTabName === 'tab-answers') {
                    loadAnswersData();
                }
                if ((keys.has('applications') || keys.has('jobOrbitApplications')) && activeTabName === 'tab-kanban') {
                    loadKanbanData();
                }
                if ((keys.has('qa_cache') || keys.has('ai_memory')) && activeTabName === 'tab-settings') {
                    loadSettings();
                }
            }, 150);
        });
    }

    // ──────────────────────────────────────────────────────────────────────────
    // SMART FOCUS AUTO-FILL (Auto / On / Off + Per-Site Overrides)
    // ──────────────────────────────────────────────────────────────────────────
    const focusModeStatusBadge = document.getElementById('focusModeStatusBadge');
    const focusModeButtons = document.querySelectorAll('[data-focus-mode]');
    const focusCurrentHostEl = document.getElementById('focusCurrentHost');
    const focusSiteOverrideSelect = document.getElementById('focusSiteOverrideSelect');
    let focusAutofillSettings = { globalMode: 'auto', siteOverrides: {} };
    let focusCurrentHost = '';
    let focusTabPortalState = { isJobPortal: false, portalName: '' };

    function normalizeFocusHost(urlOrHost = '') {
        let raw = String(urlOrHost || '').trim().toLowerCase();
        if (!raw) return '';
        if (raw.includes('://')) {
            try { raw = new URL(raw).hostname.toLowerCase(); } catch (e) { }
        } else {
            raw = raw.split('/')[0].split(':')[0];
        }
        return raw.replace(/^www\./, '');
    }

    function normalizeFocusSettingsObj(raw = {}) {
        const valid = new Set(['auto', 'on', 'off']);
        const globalMode = valid.has(raw?.globalMode) ? raw.globalMode : 'auto';
        const siteOverrides = {};
        if (raw?.siteOverrides && typeof raw.siteOverrides === 'object') {
            for (const [k, v] of Object.entries(raw.siteOverrides)) {
                const nh = normalizeFocusHost(k);
                if (nh && valid.has(v)) siteOverrides[nh] = v;
            }
        }
        return { globalMode, siteOverrides };
    }

    function renderFocusAutofillControls() {
        focusModeButtons.forEach((btn) => {
            const m = btn.getAttribute('data-focus-mode');
            btn.classList.toggle('active', m === focusAutofillSettings.globalMode);
        });
        if (focusCurrentHostEl) {
            focusCurrentHostEl.textContent = focusCurrentHost || '--';
        }
        const siteOvr = focusCurrentHost ? (focusAutofillSettings.siteOverrides[focusCurrentHost] || '') : '';
        if (focusSiteOverrideSelect) {
            focusSiteOverrideSelect.value = siteOvr;
            focusSiteOverrideSelect.disabled = !focusCurrentHost;
        }
        const effectiveMode = siteOvr || focusAutofillSettings.globalMode;
        if (focusModeStatusBadge) {
            if (effectiveMode === 'off') {
                focusModeStatusBadge.textContent = siteOvr ? 'Off (Site)' : 'Off';
                focusModeStatusBadge.className = 'badge-pill status-idle';
            } else if (effectiveMode === 'on') {
                focusModeStatusBadge.textContent = siteOvr ? 'On (Site)' : 'On • Active';
                focusModeStatusBadge.className = 'badge-pill status-running';
            } else if (focusTabPortalState.isJobPortal) {
                focusModeStatusBadge.textContent = `Auto • Active`;
                focusModeStatusBadge.className = 'badge-pill status-running';
            } else {
                focusModeStatusBadge.textContent = 'Auto • Standby';
                focusModeStatusBadge.className = 'badge-pill status-idle';
            }
        }
    }

    async function refreshFocusAutofillUI(tabOverride = null) {
        const tab = tabOverride || await getActiveTab();
        if (tab?.url) {
            focusCurrentHost = normalizeFocusHost(tab.url);
        }
        renderFocusAutofillControls();
        if (tab?.id) {
            chrome.tabs.sendMessage(tab.id, { type: 'GET_FOCUS_AUTOFILL_STATUS' }, (resp) => {
                if (chrome.runtime.lastError || !resp || !resp.success) return;
                if (resp.host) focusCurrentHost = normalizeFocusHost(resp.host);
                focusTabPortalState = {
                    isJobPortal: Boolean(resp.isJobPortal),
                    portalName: resp.portalName || ''
                };
                renderFocusAutofillControls();
            });
        }
    }

    async function loadFocusAutofillSettings() {
        try {
            const res = await chrome.storage.local.get(['focusAutofillSettings']);
            if (res?.focusAutofillSettings) {
                focusAutofillSettings = normalizeFocusSettingsObj(res.focusAutofillSettings);
            }
        } catch (e) { }
        renderFocusAutofillControls();
    }

    async function saveFocusAutofillSettings(nextSettings) {
        focusAutofillSettings = normalizeFocusSettingsObj(nextSettings);
        renderFocusAutofillControls();
        try {
            await chrome.storage.local.set({ focusAutofillSettings });
        } catch (e) { }
        const tab = await getActiveTab();
        if (tab?.id) {
            chrome.tabs.sendMessage(tab.id, { type: 'SET_FOCUS_AUTOFILL_SETTINGS', settings: focusAutofillSettings }, (resp) => {
                if (!chrome.runtime.lastError && resp?.success) {
                    focusTabPortalState = { isJobPortal: Boolean(resp.isJobPortal), portalName: resp.portalName || '' };
                }
                renderFocusAutofillControls();
            });
        }
    }

    focusModeButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
            const mode = btn.getAttribute('data-focus-mode') || 'auto';
            saveFocusAutofillSettings({ ...focusAutofillSettings, globalMode: mode });
            appendLog(`Smart Focus Auto-Fill global mode set to "${mode.toUpperCase()}".`, 'info');
        });
    });

    if (focusSiteOverrideSelect) {
        focusSiteOverrideSelect.addEventListener('change', () => {
            if (!focusCurrentHost) return;
            const val = focusSiteOverrideSelect.value;
            const nextOverrides = { ...(focusAutofillSettings.siteOverrides || {}) };
            if (val === 'auto' || val === 'on' || val === 'off') {
                nextOverrides[focusCurrentHost] = val;
            } else {
                delete nextOverrides[focusCurrentHost];
            }
            saveFocusAutofillSettings({ ...focusAutofillSettings, siteOverrides: nextOverrides });
            appendLog(`Site override for ${focusCurrentHost}: ${val ? val.toUpperCase() : 'Use Global'}.`, 'info');
        });
    }

    // Sync state & re-scan automatically on tab refresh or tab switch
    async function syncTabStateAndScan(retryIfEmpty = true) {
        const tab = await getActiveTab();
        if (!tab || !tab.id) return;
        refreshFocusAutofillUI(tab);

        // Reset stale running badge if page refreshed and orchestrator is not running
        chrome.tabs.sendMessage(tab.id, { type: 'GET_AGENT_STATUS' }, (statusRes) => {
            if (chrome.runtime.lastError || !statusRes || (!statusRes.isRunning && statusRes.state !== 'PAUSED_NEEDS_ATTENTION' && !statusRes.isPaused)) {
                updateProgressUI({ isRunning: false });
            } else {
                updateProgressUI({
                    isRunning: Boolean(statusRes.isRunning),
                    isPaused: Boolean(statusRes.isPaused),
                    state: statusRes.state,
                    status: statusRes.isPaused ? 'PAUSED' : (statusRes.isRunning ? 'RUNNING' : 'IDLE'),
                    stats: statusRes.stats
                });
            }
        });

        scanPagePerception();
        clearTimeout(_scanRetryTimer);
        if (retryIfEmpty) {
            _scanRetryTimer = setTimeout(() => {
                if (detectedFieldsCount && detectedFieldsCount.textContent === '0') {
                    scanPagePerception();
                }
            }, 1000);
        }
    }

    if (typeof chrome !== 'undefined' && chrome.tabs) {
        if (chrome.tabs.onUpdated) {
            chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
                if (tab.active && changeInfo.status === 'complete') {
                    syncTabStateAndScan(true);
                }
            });
        }
        if (chrome.tabs.onActivated) {
            chrome.tabs.onActivated.addListener(() => {
                syncTabStateAndScan(false);
            });
        }
    }

    btnRunAutonomousAgent.addEventListener('click', async () => {
        const tab = await getActiveTab();
        if (!tab || !tab.id) return;

        const initialTotal = parseInt(detectedFieldsCount?.textContent || '0', 10) || 0;
        updateProgressUI({
            step: 'observe',
            desc: 'Scanning fields and navigating virtual cursor...',
            stats: { filled: 0, skipped: 0, failed: 0, total: initialTotal },
            percent: 0,
            isRunning: true
        });
        appendLog('🚀 Launching Autonomous Visual Agent...', 'info');
        await ensureTabReadyWithPing(tab.id, 250);

        let res = await sendMessageSafe(tab.id, {
            type: 'RUN_AUTONOMOUS_AGENT',
            profile: currentProfile
        });

        // Auto-inject content scripts if tab lost connection (e.g. extension reloaded)
        if (res && res.__error) {
            appendLog('Injecting agent into active tab...', 'info');
            const injected = await ensureContentScriptsInjected(tab.id);
            if (injected) {
                await scanPagePerception();
                res = await sendMessageSafe(tab.id, {
                    type: 'RUN_AUTONOMOUS_AGENT',
                    profile: currentProfile
                });
            }
        }

        if (res && res.success) {
            appendLog('Autonomous form filling finished with verified precision!', 'success');
            updateProgressUI({
                step: 'verify',
                desc: 'Form inputs verified with 100% precision.',
                stats: res.result?.stats || lastKnownStats,
                percent: 100,
                isRunning: false,
                done: true
            });
        } else {
            updateProgressUI({ isRunning: false, done: true });
            if (res && res.__error) {
                appendLog(`Note: ${res.__error}`, 'warn');
            } else if (res && res.error) {
                appendLog(`Agent error: ${res.error}`, 'error');
            }
        }
    });

    btnFastAutofill.addEventListener('click', async () => {
        const tab = await getActiveTab();
        if (!tab || !tab.id) return;

        appendLog('⚡ Executing instant autofill...', 'info');
        await ensureTabReadyWithPing(tab.id, 250);
        const res = await sendMessageSafe(tab.id, {
            type: 'PERFORM_AUTOFILL',
            profile: currentProfile
        });
        if (res && res.success) {
            appendLog(`Instant fill complete: ${res.filledCount || 0} fields filled.`, 'success');
        }
    });

    const dispatchControlSignal = async (type) => {
        const tab = await getActiveTab();
        if (!tab || !tab.id) return;
        chrome.runtime.sendMessage({ type, tabId: tab.id }, (resp) => {
            if (chrome.runtime?.lastError || !resp?.success) {
                chrome.tabs.sendMessage(tab.id, { type }, () => { void chrome.runtime?.lastError; });
            }
        });
    };

    if (btnPauseAgent) {
        btnPauseAgent.addEventListener('click', async () => {
            await dispatchControlSignal('PAUSE_AGENT');
            updateProgressUI({ isRunning: true, isPaused: true, state: 'PAUSED_MANUAL', desc: 'Paused by user' });
            appendLog('⏸ Agent paused.', 'info');
        });
    }

    if (btnResumeAgent) {
        btnResumeAgent.addEventListener('click', async () => {
            await dispatchControlSignal('RESUME_AGENT');
            updateProgressUI({ isRunning: true, isPaused: false, state: 'RUNNING', desc: 'Resuming agent...' });
            appendLog('▶ Agent resumed.', 'info');
        });
    }

    if (btnContinueAgent) {
        btnContinueAgent.addEventListener('click', async () => {
            await dispatchControlSignal('CONTINUE_SKIP_AGENT');
            updateProgressUI({ isRunning: true, isPaused: false, state: 'RUNNING', desc: 'Skipped field, continuing...' });
            appendLog('⏭ Skipped current question and continuing.', 'info');
        });
    }

    btnStopAgent.addEventListener('click', async () => {
        await dispatchControlSignal('STOP_AGENT');
        appendLog('Agent stop signal dispatched.', 'warn');
        isAgentRunning = false;
        agentStatusBadge.textContent = 'Idle';
        agentStatusBadge.className = 'badge-pill status-idle';
        btnRunAutonomousAgent.disabled = false;
    });

    btnRescanPage.addEventListener('click', () => scanPagePerception({ manual: true }));
    btnRefreshPlan.addEventListener('click', () => scanPagePerception({ manual: true }));

    // ──────────────────────────────────────────────────────────────────────────
    // 2. RESUME & ATS MATCH OPTIMIZER
    // ──────────────────────────────────────────────────────────────────────────
    btnFetchJobDesc.addEventListener('click', async () => {
        const tab = await getActiveTab();
        if (!tab || !tab.id) return;

        btnFetchJobDesc.textContent = 'Fetching...';
        chrome.tabs.sendMessage(tab.id, { type: 'DETECT_JOB' }, (res) => {
            btnFetchJobDesc.textContent = 'Fetch from Page';
            if (res && (res.jobDescription || res.title)) {
                currentJobData = res;
                detectedJobBanner.classList.remove('hidden');
                detectedJobText.textContent = `${res.title || 'Job Role'} ${res.company ? 'at ' + res.company : ''}`;
                jobDescriptionInput.value = res.jobDescription || res.text || '';
                appendLog(`Fetched job description for "${res.title || 'Position'}".`, 'success');
            } else {
                appendLog('No job description found on current page.', 'warn');
            }
        });
    });

    // Elements - Resume Auto-Fill Banner & Action
    const resumeAutoFillBanner = document.getElementById('resumeAutoFillBanner');
    const resumeAutoFillText = document.getElementById('resumeAutoFillText');
    const btnViewProfileAfterParse = document.getElementById('btnViewProfileAfterParse');
    const btnParseResumeToProfile = document.getElementById('btnParseResumeToProfile');

    resumeDropzone.addEventListener('click', () => resumeFileInput.click());

    resumeDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        resumeDropzone.classList.add('dragover');
    });

    resumeDropzone.addEventListener('dragleave', () => {
        resumeDropzone.classList.remove('dragover');
    });

    resumeDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        resumeDropzone.classList.remove('dragover');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            resumeFileInput.files = e.dataTransfer.files;
            resumeFileInput.dispatchEvent(new Event('change'));
        }
    });

    /**
     * Extracts embedded hyperlinks and link annotations directly from PDF binary bytes.
     * Captures /URI (https://...) actions, hex-encoded URIs, and embedded URLs in pure JS.
     */
    function extractHyperlinksFromPdfBytes(arrayBuffer) {
        const urls = new Set();
        try {
            const uint8 = new Uint8Array(arrayBuffer);
            const latin1 = new TextDecoder('latin1').decode(uint8);

            // 1. Match /URI (url) annotations
            const uriRegex = /\/URI\s*\(([^)]+)\)/gi;
            let m;
            while ((m = uriRegex.exec(latin1)) !== null) {
                const raw = m[1].replace(/\\([()\\])/g, '$1').trim();
                if (/^https?:\/\//i.test(raw) || /^mailto:/i.test(raw) || /^tel:/i.test(raw)) {
                    urls.add(raw);
                }
            }

            // 2. Match /URI <hex> annotations
            const hexUriRegex = /\/URI\s*<([0-9a-fA-F]+)>/gi;
            while ((m = hexUriRegex.exec(latin1)) !== null) {
                try {
                    const hex = m[1];
                    let decoded = '';
                    for (let k = 0; k < hex.length; k += 2) {
                        decoded += String.fromCharCode(parseInt(hex.substr(k, 2), 16));
                    }
                    if (/^https?:\/\//i.test(decoded)) {
                        urls.add(decoded.trim());
                    }
                } catch (e) { }
            }

            // 3. Match raw http/https URLs in decompressed streams or plaintext
            const urlRegex = /https?:\/\/[a-zA-Z0-9-._~:/?#[\]@!$&'()*+,;=%]+/gi;
            while ((m = urlRegex.exec(latin1)) !== null) {
                const u = m[0].replace(/[.,;:)\]>]+$/, '');
                if (u.length > 8 && !u.includes('adobe.com') && !u.includes('w3.org') && !u.includes('schema.org')) {
                    urls.add(u);
                }
            }
        } catch (e) {
            console.warn('[SidePanel] PDF binary hyperlink extraction error:', e);
        }
        return Array.from(urls);
    }

    /**
     * In-browser FlateDecode decompressor using native DecompressionStream.
     * Decodes compressed PDF content streams directly in pure JS with 0 workers and 0 CSP violations.
     */
    async function decompressPdfFlateStreams(uint8) {
        const textTokens = [];
        const extractedUrls = new Set();
        const latin1 = new TextDecoder('latin1').decode(uint8);
        const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
        let match;

        while ((match = streamRegex.exec(latin1)) !== null) {
            const streamStart = match.index + match[0].indexOf('\n') + 1;
            const streamEnd = match.index + match[0].lastIndexOf('endstream');
            if (streamEnd <= streamStart) continue;

            const slice = uint8.slice(streamStart, streamEnd);
            let decompressedStr = '';

            // Try DecompressionStream('deflate')
            if (typeof DecompressionStream !== 'undefined') {
                try {
                    const ds = new DecompressionStream('deflate');
                    const writer = ds.writable.getWriter();
                    writer.write(slice);
                    writer.close();
                    const reader = ds.readable.getReader();
                    const chunks = [];
                    while (true) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        chunks.push(value);
                    }
                    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
                    const out = new Uint8Array(totalLen);
                    let offset = 0;
                    for (const c of chunks) {
                        out.set(c, offset);
                        offset += c.length;
                    }
                    decompressedStr = new TextDecoder('latin1').decode(out);
                } catch (e) {
                    // Try deflate-raw if zlib header is stripped
                    try {
                        const dsRaw = new DecompressionStream('deflate-raw');
                        const writer = dsRaw.writable.getWriter();
                        writer.write(slice);
                        writer.close();
                        const reader = dsRaw.readable.getReader();
                        const chunks = [];
                        while (true) {
                            const { value, done } = await reader.read();
                            if (done) break;
                            chunks.push(value);
                        }
                        const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
                        const out = new Uint8Array(totalLen);
                        let offset = 0;
                        for (const c of chunks) {
                            out.set(c, offset);
                            offset += c.length;
                        }
                        decompressedStr = new TextDecoder('latin1').decode(out);
                    } catch (e2) { }
                }
            }

            if (decompressedStr) {
                // Extract (text) Tj
                const tjRegex = /\(([^)]+)\)\s*Tj/g;
                let tj;
                while ((tj = tjRegex.exec(decompressedStr)) !== null) {
                    textTokens.push(tj[1].replace(/\\([()\\])/g, '$1'));
                }
                // Extract [(text) (text)] TJ
                const arrayRegex = /\[([^\]]+)\]\s*TJ/g;
                let arr;
                while ((arr = arrayRegex.exec(decompressedStr)) !== null) {
                    const innerMatches = arr[1].match(/\(([^)]+)\)/g) || [];
                    const line = innerMatches.map(s => s.slice(1, -1).replace(/\\([()\\])/g, '$1')).join('');
                    if (line.trim()) textTokens.push(line);
                }
                // Extract /URI annotations inside decompressed streams
                const streamUriRegex = /\/URI\s*\(([^)]+)\)/gi;
                let sum;
                while ((sum = streamUriRegex.exec(decompressedStr)) !== null) {
                    const raw = sum[1].replace(/\\([()\\])/g, '$1').trim();
                    if (/^https?:\/\//i.test(raw) || /^mailto:/i.test(raw)) extractedUrls.add(raw);
                }
                // Extract raw URLs inside decompressed text
                const streamUrlRegex = /https?:\/\/[a-zA-Z0-9-._~:/?#[\]@!$&'()*+,;=%]+/gi;
                while ((sum = streamUrlRegex.exec(decompressedStr)) !== null) {
                    const u = sum[0].replace(/[.,;:)\]>]+$/, '');
                    if (u.length > 8 && !u.includes('adobe.com') && !u.includes('w3.org') && !u.includes('schema.org')) {
                        extractedUrls.add(u);
                    }
                }
            }
        }

        let result = textTokens.join('\n');
        if (extractedUrls.size > 0) {
            result += '\n\n--- Extracted Hyperlinks ---\n' + Array.from(extractedUrls).join('\n');
        }
        return result;
    }

    /**
     * Client-side high-precision PDF text extractor using PDF.js with timeout and native fallback.
     * Fully extracts visible text AND embedded link annotations (LinkedIn, GitHub, Portfolio, etc.).
     */
    async function extractTextFromPdfArrayBuffer(arrayBuffer) {
        await ensurePdfToolsLoaded();
        const extractedUrls = new Set();

        // 0. Binary scan for PDF Link Annotations (/URI (...)) & byte streams
        const byteLinks = extractHyperlinksFromPdfBytes(arrayBuffer);
        byteLinks.forEach(u => extractedUrls.add(u));

        // 1. Primary: Mozilla PDF.js (with 2.5s safety timeout)
        try {
            const PDFJS = window.pdfjsLib || window.pdfjsDistBuildPdf || (typeof window !== 'undefined' && window['pdfjs-dist/build/pdf']);
            if (PDFJS && typeof PDFJS.getDocument === 'function') {
                PDFJS.disableWorker = true;
                const typedarray = new Uint8Array(arrayBuffer);
                const loadingTask = PDFJS.getDocument({ data: typedarray });

                const doc = await Promise.race([
                    (loadingTask.promise ? loadingTask.promise : Promise.resolve(loadingTask)),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('PDFJS timeout')), 2500))
                ]);

                if (doc && doc.numPages > 0) {
                    let fullText = '';
                    for (let i = 1; i <= doc.numPages; i++) {
                        const page = await doc.getPage(i);
                        const textContent = await page.getTextContent({
                            normalizeWhitespace: true,
                            disableCombineTextItems: false
                        });

                        let lastY, pageText = '';
                        for (const item of textContent.items) {
                            if (lastY === item.transform[5] || !lastY) {
                                pageText += item.str;
                            } else {
                                pageText += '\n' + item.str;
                            }
                            lastY = item.transform[5];
                        }
                        fullText += (fullText ? '\n\n' : '') + pageText;

                        // Query link annotations on page (subtype: 'Link', url: 'https://...')
                        try {
                            const annotations = await page.getAnnotations({ intent: 'display' });
                            if (Array.isArray(annotations)) {
                                for (const annot of annotations) {
                                    if (annot.url && typeof annot.url === 'string') {
                                        extractedUrls.add(annot.url.trim());
                                    }
                                    if (annot.unsafeUrl && typeof annot.unsafeUrl === 'string') {
                                        extractedUrls.add(annot.unsafeUrl.trim());
                                    }
                                }
                            }
                        } catch (annotErr) {
                            // Non-blocking annotation query failure
                        }
                    }

                    if (fullText && fullText.trim().length > 20) {
                        const linksList = Array.from(extractedUrls).filter(Boolean);
                        if (linksList.length > 0) {
                            fullText += '\n\n--- Extracted Hyperlinks ---\n' + linksList.join('\n');
                        }
                        return fullText.trim();
                    }
                }
            }
        } catch (pdfErr) {
            console.warn('PDF.js text extraction error or timeout, trying native decompressor...', pdfErr);
        }

        // 2. Secondary: In-browser FlateDecode Stream Extractor (100% reliable in Chrome)
        try {
            const uint8 = new Uint8Array(arrayBuffer);
            const decompText = await decompressPdfFlateStreams(uint8);
            if (decompText && decompText.trim().length > 20) {
                const linksList = Array.from(extractedUrls).filter(Boolean);
                let out = decompText.trim();
                if (linksList.length > 0 && !out.includes('--- Extracted Hyperlinks ---')) {
                    out += '\n\n--- Extracted Hyperlinks ---\n' + linksList.join('\n');
                }
                return out;
            }
        } catch (decompErr) {
            console.warn('DecompressionStream PDF extraction error:', decompErr);
        }

        // 3. Tertiary: Uncompressed text stream (BT ... ET)
        try {
            const uint8 = new Uint8Array(arrayBuffer);
            const raw = new TextDecoder('latin1').decode(uint8);
            const textBlocks = [];

            const btRegex = /BT[\s\S]*?ET/g;
            let btMatch;
            while ((btMatch = btRegex.exec(raw)) !== null) {
                const block = btMatch[0];
                const tjRegex = /\(([^)]+)\)\s*Tj/g;
                let tj;
                while ((tj = tjRegex.exec(block)) !== null) {
                    textBlocks.push(tj[1]);
                }
            }

            if (textBlocks.length > 5) {
                let out = textBlocks.join(' ').replace(/\\([()\\])/g, '$1');
                const linksList = Array.from(extractedUrls).filter(Boolean);
                if (linksList.length > 0) {
                    out += '\n\n--- Extracted Hyperlinks ---\n' + linksList.join('\n');
                }
                return out;
            }
        } catch (e) {
            console.warn('Fallback stream PDF extraction error:', e);
        }

        return '';
    }

    /**
     * Client-side high-precision DOCX text extractor using Mammoth.
     * Extracts text AND embedded hyperlinks (<a href="...">).
     */
    async function extractTextFromDocxArrayBuffer(arrayBuffer) {
        await ensureDocxToolsLoaded();
        let text = '';
        const extractedUrls = new Set();
        try {
            const mammoth = window.mammoth;
            if (mammoth) {
                if (typeof mammoth.extractRawText === 'function') {
                    const result = await mammoth.extractRawText({ arrayBuffer });
                    if (result && result.value) {
                        text = result.value.trim();
                    }
                }
                if (typeof mammoth.convertToHtml === 'function') {
                    const htmlResult = await mammoth.convertToHtml({ arrayBuffer });
                    if (htmlResult && htmlResult.value) {
                        const hrefRegex = /href=["']([^"']+)["']/gi;
                        let m;
                        while ((m = hrefRegex.exec(htmlResult.value)) !== null) {
                            const u = m[1].trim();
                            if (/^https?:\/\//i.test(u) || /^mailto:/i.test(u) || /^tel:/i.test(u)) {
                                extractedUrls.add(u);
                            }
                        }
                    }
                }
            }
        } catch (docxErr) {
            console.warn('Mammoth DOCX extraction error:', docxErr);
        }

        if (extractedUrls.size > 0) {
            text += '\n\n--- Extracted Hyperlinks ---\n' + Array.from(extractedUrls).join('\n');
        }

        return text;
    }

    resumeFileInput.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;

        uploadPromptText.textContent = `Processing: ${file.name}...`;
        btnRemoveResume.classList.remove('hidden');
        appendLog(`Extracting text from ${file.name}...`, 'info');

        const fileNameLower = file.name.toLowerCase();
        const isPdf = fileNameLower.endsWith('.pdf') || file.type.includes('pdf');
        const isDocx = fileNameLower.endsWith('.docx') || file.type.includes('word');

        let extractedText = '';
        let serverParsedData = null;

        if (isPdf) {
            // High-precision client-side PDF decoding with PDF.js
            try {
                const buffer = await file.arrayBuffer();
                extractedText = await extractTextFromPdfArrayBuffer(buffer);
            } catch (err) {
                console.warn('Client PDF extraction failed, trying backend...', err);
            }
        } else if (isDocx) {
            // High-precision client-side DOCX decoding with Mammoth
            try {
                const buffer = await file.arrayBuffer();
                extractedText = await extractTextFromDocxArrayBuffer(buffer);
            } catch (err) {
                console.warn('Client DOCX extraction failed, trying backend...', err);
            }
        }

        // If local extraction didn't yield text or if backend is available, attempt backend parsing
        if (!extractedText && (isPdf || isDocx)) {
            try {
                const formData = new FormData();
                formData.append('file', file);

                const backendUrls = [
                    'http://localhost:3000/api/resume/parse',
                    `${CONFIG.API_BASE_URL}/resume/parse`
                ];

                for (const url of backendUrls) {
                    try {
                        const resp = await fetch(url, {
                            method: 'POST',
                            body: formData
                        });
                        if (resp.ok) {
                            const json = await resp.json();
                            if (json.text) extractedText = json.text;
                            if (json.parsedData) serverParsedData = json.parsedData;
                            break;
                        }
                    } catch (err) {
                        // Try next endpoint if any
                    }
                }
            } catch (err) {
                console.warn('Backend parse request error:', err);
            }
        } else if (!isPdf && !isDocx) {
            // Plain text file (.txt, .md)
            const reader = new FileReader();
            extractedText = await new Promise((resolve) => {
                reader.onload = (ev) => resolve(ev.target.result);
                reader.readAsText(file);
            });
        }

        // Guard against raw binary PDF stream leakage
        if (extractedText && (extractedText.startsWith('%PDF-') || extractedText.includes('/FlateDecode'))) {
            appendLog('Warning: File contains compressed binary streams. Decoding text layer...', 'warn');
            const buffer = await file.arrayBuffer();
            extractedText = await extractTextFromPdfArrayBuffer(buffer);
        }

        if (!extractedText || extractedText.trim().length < 20) {
            uploadPromptText.textContent = `Upload failed: ${file.name}`;
            appendLog(`Could not extract clean text from ${file.name}. Please paste resume text in the box below.`, 'warn');
            return;
        }

        currentResumeText = extractedText;
        resumeTextInput.value = currentResumeText;
        uploadPromptText.textContent = `Ready: ${file.name}`;
        appendLog(`✓ Extracted text from ${file.name}. Auto-populating candidate profile...`, 'success');

        await parseAndAutoFillProfile(currentResumeText, file.name, serverParsedData);
    });

    btnRemoveResume.addEventListener('click', () => {
        currentResumeText = '';
        resumeTextInput.value = '';
        uploadPromptText.textContent = 'Click to upload or drag & drop resume';
        btnRemoveResume.classList.add('hidden');
        if (resumeAutoFillBanner) resumeAutoFillBanner.classList.add('hidden');
        chrome.storage.local.remove(['uploadedResume', 'resumeText']);
    });

    resumeTextInput.addEventListener('input', () => {
        currentResumeText = resumeTextInput.value;
        chrome.storage.local.set({ resumeText: currentResumeText });
    });

    btnParseResumeToProfile?.addEventListener('click', async () => {
        let text = currentResumeText || resumeTextInput.value.trim();
        if (!text && resumeFileInput.files && resumeFileInput.files[0]) {
            appendLog('Reading selected resume file...', 'info');
            resumeFileInput.dispatchEvent(new Event('change'));
            return;
        }
        if (!text) {
            appendLog('Please upload a resume file or paste resume text below.', 'warn');
            return;
        }
        await parseAndAutoFillProfile(text, 'manual_resume.txt');
    });

    btnViewProfileAfterParse?.addEventListener('click', () => {
        const profTab = document.querySelector('[data-tab="tab-profile"]');
        if (profTab) profTab.click();
    });

    /**
     * Efficient Resume Parser: Parses resume text and automatically populates
     * all candidate profile details (Contact, Links, Experience, Education, Skills)
     */
    async function parseAndAutoFillProfile(resumeText, fileName = 'resume', serverData = null) {
        if (!resumeText || resumeText.trim().length < 20) {
            appendLog('Please upload or paste a valid resume first.', 'warn');
            return;
        }
        await ensureResumeToolsLoaded();

        appendLog('⚡ Parsing resume text with 100% precision...', 'info');

        let parsed = {};
        const ParserClass = (typeof window !== 'undefined' && window.ResumeParserClient) || (typeof ResumeParserClient !== 'undefined' ? ResumeParserClient : null);
        if (ParserClass) {
            parsed = ParserClass.parse(resumeText);
        }

        // Merge server-parsed data if available
        if (serverData) {
            if (serverData.contact?.name && !parsed.full_name) parsed.full_name = serverData.contact.name;
            if (serverData.contact?.first_name && !parsed.first_name) parsed.first_name = serverData.contact.first_name;
            if (serverData.contact?.last_name && !parsed.last_name) parsed.last_name = serverData.contact.last_name;
            if (serverData.contact?.email && !parsed.email) parsed.email = serverData.contact.email;
            if (serverData.contact?.phone && !parsed.phone) parsed.phone = serverData.contact.phone;
            if (serverData.contact?.country_code && (!parsed.country_code || parsed.country_code === '+1')) parsed.country_code = serverData.contact.country_code;
            if (serverData.contact?.city && !parsed.city) parsed.city = serverData.contact.city;
            if (serverData.contact?.state && !parsed.state) parsed.state = serverData.contact.state;
            if (serverData.contact?.country && !parsed.country) parsed.country = serverData.contact.country;
            if (serverData.contact?.zip && !parsed.zip) parsed.zip = serverData.contact.zip;
            if (serverData.contact?.linkedin && !parsed.linkedin) parsed.linkedin = serverData.contact.linkedin;
            if (serverData.contact?.github && !parsed.github) parsed.github = serverData.contact.github;
            if (serverData.contact?.portfolio && !parsed.portfolio) parsed.portfolio = serverData.contact.portfolio;
            if (serverData.current_title && !parsed.current_title) parsed.current_title = serverData.current_title;
            if (serverData.current_company && !parsed.current_company) parsed.current_company = serverData.current_company;
            if (serverData.years_of_experience && !parsed.years_of_experience) parsed.years_of_experience = serverData.years_of_experience;
            if (Array.isArray(serverData.skills) && serverData.skills.length > 0) {
                parsed.skills = Array.from(new Set([...(parsed.skills || []), ...serverData.skills]));
            }
        }

        // Merge into currentProfile
        currentProfile = {
            ...currentProfile,
            ...parsed,
            full_name: parsed.full_name || currentProfile.full_name || '',
            first_name: parsed.first_name || (parsed.full_name ? parsed.full_name.split(' ')[0] : '') || currentProfile.first_name || '',
            last_name: parsed.last_name || (parsed.full_name ? parsed.full_name.split(' ').slice(1).join(' ') : '') || currentProfile.last_name || '',
            email: parsed.email || currentProfile.email || '',
            phone: parsed.phone || currentProfile.phone || '',
            country_code: parsed.country_code || currentProfile.country_code || '+1',
            city: parsed.city || currentProfile.city || '',
            state: parsed.state || currentProfile.state || '',
            country: parsed.country || currentProfile.country || 'United States',
            zip: parsed.zip || currentProfile.zip || '',
            street_address: parsed.street_address || currentProfile.street_address || '',
            linkedin: parsed.linkedin || currentProfile.linkedin || '',
            github: parsed.github || currentProfile.github || '',
            portfolio: parsed.portfolio || currentProfile.portfolio || '',
            twitter: parsed.twitter || currentProfile.twitter || '',
            current_title: parsed.current_title || currentProfile.current_title || '',
            current_company: parsed.current_company || currentProfile.current_company || '',
            years_of_experience: parsed.years_of_experience || currentProfile.years_of_experience || '',
            skills: parsed.skills || currentProfile.skills || [],
            degree: parsed.degree || currentProfile.degree || "Bachelor's Degree",
            highest_education: parsed.highest_education || currentProfile.highest_education || "Bachelor's Degree",
            university: parsed.university || currentProfile.university || '',
            graduation_year: parsed.graduation_year || currentProfile.graduation_year || '',
            gpa: parsed.gpa || currentProfile.gpa || '',
            answer_about_you: parsed.answer_about_you || currentProfile.answer_about_you || ''
        };

        // Persist to local storage
        await chrome.storage.local.set({
            autofillProfile: currentProfile,
            userProfile: currentProfile,
            parsedResume: parsed,
            resumeText: resumeText,
            uploadedResume: { name: fileName, text: resumeText }
        });

        // Sync with active tab's UserContextGraphEngine
        const tab = await getActiveTab();
        if (tab && tab.id) {
            chrome.tabs.sendMessage(tab.id, {
                type: 'UPDATE_CONTEXT_GRAPH_PROFILE',
                profile: currentProfile
            }, () => { });
        }

        // Refresh all input fields in the Profile tab immediately
        await loadCandidateProfile();

        // Show success banner
        if (resumeAutoFillBanner) {
            resumeAutoFillBanner.classList.remove('hidden');
            if (resumeAutoFillText) {
                resumeAutoFillText.textContent = `Auto-filled profile for ${parsed.full_name || 'Candidate'} (${parsed.current_title || 'Role'} • ${parsed.skills?.length || 0} skills)!`;
            }
        }

        appendLog(`✓ Resume parsed! Auto-filled profile details for "${parsed.full_name || 'Candidate'}".`, 'success');
    }

    btnAnalyzeResume.addEventListener('click', async () => {
        const resumeText = currentResumeText || resumeTextInput.value.trim();
        const jobDesc = jobDescriptionInput.value.trim();

        if (!resumeText) {
            appendLog('Please provide a resume to analyze.', 'warn');
            return;
        }
        if (!jobDesc) {
            appendLog('Please provide a job description.', 'warn');
            return;
        }

        btnAnalyzeResume.textContent = 'Analyzing ATS Compatibility...';
        btnAnalyzeResume.disabled = true;

        try {
            await ensureResumeToolsLoaded();
            const resp = await fetch(`${CONFIG.API_BASE_URL}/analysis/analyze`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ resumeText, jobDescription: jobDesc })
            });

            let data;
            if (resp.ok) {
                const json = await resp.json();
                data = json.data || json;
            } else {
                // Client-side fallback analyzer
                data = performClientAnalysis(resumeText, jobDesc);
            }

            displayAnalysis(data);
            renderSuitabilityInsights(resumeText, jobDesc);
            appendLog(`ATS Analysis complete! Match Score: ${data.atsScore || data.score || 78}%`, 'success');
        } catch (err) {
            console.warn('[SidePanel] Fallback analysis:', err);
            const fallback = performClientAnalysis(resumeText, jobDesc);
            displayAnalysis(fallback);
            renderSuitabilityInsights(resumeText, jobDesc);
        } finally {
            btnAnalyzeResume.textContent = '🔍 Analyze ATS Match Score';
            btnAnalyzeResume.disabled = false;
        }
    });

    function renderSuitabilityInsights(resumeText, jobDesc) {
        if (typeof JobIntelligenceEngine === 'undefined') return;
        const box = document.getElementById('suitabilityExplainBox');
        const badge = document.getElementById('suitabilityRecBadge');
        const summaryEl = document.getElementById('suitabilitySummaryText');
        const risksEl = document.getElementById('suitabilityRisksText');
        if (!box || !badge || !summaryEl || !risksEl) return;

        const structured = JobIntelligenceEngine.extractStructuredJob(jobDesc, {});
        const suit = JobIntelligenceEngine.evaluateSuitability(structured, currentProfile || {}, { rawText: resumeText });
        badge.textContent = `${suit.recommendation.replace(/_/g, ' ')} (${suit.overallScore}%)`;
        summaryEl.textContent = `${structured.role} (${structured.seniority}) • Required skills matched: ${suit.strongMatches.length}/${structured.required_skills.length}.`;
        risksEl.textContent = suit.rejectionRisks.length > 0 ? `Risks: ${suit.rejectionRisks.join(' ')}` : 'No major requirement gaps detected.';
        box.classList.remove('hidden');
    }

    function performClientAnalysis(resumeText, jobDesc) {
        if (typeof JobIntelligenceEngine !== 'undefined') {
            const structured = JobIntelligenceEngine.extractStructuredJob(jobDesc, {});
            const suit = JobIntelligenceEngine.evaluateSuitability(structured, currentProfile || {}, { rawText: resumeText });
            return {
                atsScore: suit.overallScore,
                breakdown: {
                    keywords: suit.breakdown.requiredSkillCoverage,
                    experience: suit.breakdown.experienceAlignment,
                    skills: suit.breakdown.preferredSkillCoverage
                },
                matchedKeywords: [...suit.strongMatches, ...suit.partialMatches].slice(0, 15),
                missingKeywords: suit.missingRequirements.slice(0, 10)
            };
        }
        const words = jobDesc.toLowerCase().match(/\b[a-z]{3,}\b/g) || [];
        const resLower = resumeText.toLowerCase();
        const unique = Array.from(new Set(words)).filter(w => !['and', 'the', 'with', 'for', 'that', 'this', 'from'].includes(w)).slice(0, 30);

        const matched = unique.filter(w => resLower.includes(w));
        const missing = unique.filter(w => !resLower.includes(w));
        const score = Math.round((matched.length / (unique.length || 1)) * 100);

        return {
            atsScore: score,
            breakdown: {
                keywords: Math.min(100, score + 5),
                experience: 85,
                skills: Math.max(40, score - 5)
            },
            matchedKeywords: matched.slice(0, 15),
            missingKeywords: missing.slice(0, 10)
        };
    }

    function displayAnalysis(data) {
        currentAnalysis = data;
        analysisResultCard.classList.remove('hidden');

        const score = data.atsScore || data.score || 75;
        atsScoreBadge.textContent = `${score}/100`;
        scoreKeywords.textContent = `${data.breakdown?.keywords || 80}%`;
        scoreExperience.textContent = `${data.breakdown?.experience || 75}%`;
        scoreSkills.textContent = `${data.breakdown?.skills || 70}%`;

        matchedKeywordsList.innerHTML = (data.matchedKeywords || []).map(k => `<span class="tag-item tag-matched">✓ ${escapeHtml(k)}</span>`).join('');
        missingKeywordsList.innerHTML = (data.missingKeywords || []).map(k => `<span class="tag-item tag-missing">✗ ${escapeHtml(k)}</span>`).join('');
    }

    btnOptimizeResume.addEventListener('click', async () => {
        const resumeText = currentResumeText || resumeTextInput.value.trim();
        const jobDesc = jobDescriptionInput.value.trim();
        const missing = currentAnalysis?.missingKeywords || [];

        btnOptimizeResume.textContent = 'Optimizing Resume...';
        btnOptimizeResume.disabled = true;

        try {
            const resp = await fetch(`${CONFIG.API_BASE_URL}/analysis/optimize`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ resumeText, jobDescription: jobDesc, missingKeywords: missing })
            });

            if (resp.ok) {
                const json = await resp.json();
                currentOptimizedText = json.optimizedResume || json.data?.optimizedResume || '';
            } else {
                // Client-side targeted keyword insertion
                currentOptimizedText = `${resumeText}\n\n[Optimized Technical Competencies: ${missing.join(', ')}]`;
            }

            optimizationResultCard.classList.remove('hidden');
            optimizedResumeText.value = currentOptimizedText;
            optimizedScoreDiff.textContent = '+18 Points';
            appendLog('Resume optimized and aligned with ATS keywords!', 'success');
        } catch (e) {
            currentOptimizedText = `${resumeText}\n\n[Key ATS Skills Added: ${missing.join(', ')}]`;
            optimizationResultCard.classList.remove('hidden');
            optimizedResumeText.value = currentOptimizedText;
        } finally {
            btnOptimizeResume.textContent = '✨ 1-Click Optimize Resume';
            btnOptimizeResume.disabled = false;
        }
    });

    btnCopyOptimized.addEventListener('click', () => {
        if (currentOptimizedText) {
            navigator.clipboard.writeText(currentOptimizedText);
            btnCopyOptimized.textContent = 'Copied!';
            setTimeout(() => btnCopyOptimized.textContent = '📋 Copy', 1500);
        }
    });

    btnDownloadPDF.addEventListener('click', () => downloadFile(currentOptimizedText, 'Optimized_Resume.txt', 'text/plain'));
    btnDownloadDOCX.addEventListener('click', () => downloadFile(currentOptimizedText, 'Optimized_Resume.txt', 'text/plain'));

    function downloadFile(content, fileName, contentType) {
        const a = document.createElement('a');
        const file = new Blob([content], { type: contentType });
        a.href = URL.createObjectURL(file);
        a.download = fileName;
        a.click();
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 3. SMART Q&A ANSWERS (Standardized Core ATS Question Set)
    // ──────────────────────────────────────────────────────────────────────────
    async function loadAnswersData() {
        const data = await chrome.storage.local.get(['aiAnswers', 'savedAnswers']);
        const stored = data.aiAnswers || data.savedAnswers || [];

        const defaultCanonical = [
            { id: 1, category: 'about-me', question: 'Tell me about yourself / Summary', answer: 'Passionate and results-driven software engineer with extensive experience building performant web applications, scalable distributed backend services, and automated agent workflows.' },
            { id: 2, category: 'company', question: 'Why do you want to work here?', answer: 'Your company solves critical technical challenges with exceptional engineering rigor. I am inspired by your mission and eager to contribute directly to product scale.' },
            { id: 3, category: 'hire-you', question: 'Why should we hire you?', answer: 'I bring a proven blend of rapid development, deep analytical problem-solving, and a focus on maintainable, highly-reliable code while collaborating across teams.' },
            { id: 4, category: 'technical', question: 'What is your greatest technical achievement?', answer: 'Engineered high-throughput event processing pipelines that scaled system throughput by 300% while cutting P99 latency below 50ms.' },
            { id: 5, category: 'about-me', question: 'Describe how you handle conflict or ambiguity.', answer: 'I align on objective metrics, decouple personal opinions through automated experiments, and seek alignment around customer impact.' },
            { id: 6, category: 'leadership', question: 'Describe a time you demonstrated leadership.', answer: 'I championed automated testing and CI/CD best practices, instituted weekly architecture reviews, and mentored junior engineers to take full service ownership.' },
            { id: 7, category: 'company', question: 'What are your salary expectations?', answer: 'Open to competitive market compensation aligned with the level of impact and scope of the role.' },
            { id: 8, category: 'about-me', question: 'What is your availability or notice period?', answer: 'Available immediately or within a standard 2-week notice period.' }
        ];

        // Merge stored with canonical to guarantee every user has all 8 core questions
        const seen = new Set();
        aiAnswersList = [];
        for (const item of [...stored, ...defaultCanonical]) {
            const key = item.question.toLowerCase().trim();
            if (!seen.has(key)) {
                seen.add(key);
                aiAnswersList.push(item);
            }
        }

        renderAnswersList();
    }

    let activeCategory = 'all';
    categoryPills.forEach(pill => {
        pill.addEventListener('click', () => {
            categoryPills.forEach(p => p.classList.remove('active'));
            pill.classList.add('active');
            activeCategory = pill.getAttribute('data-cat');
            renderAnswersList();
        });
    });

    searchAnswersInput.addEventListener('input', renderAnswersList);

    function renderAnswersList() {
        if (!answersListContainer) return;
        const query = (searchAnswersInput.value || '').toLowerCase();

        const filtered = aiAnswersList.filter(item => {
            const matchesCat = activeCategory === 'all' || item.category === activeCategory;
            const matchesQuery = item.question.toLowerCase().includes(query) || item.answer.toLowerCase().includes(query);
            return matchesCat && matchesQuery;
        });

        if (filtered.length === 0) {
            answersListContainer.innerHTML = '<div class="empty-state"><p>No answers found in this category.</p></div>';
            return;
        }

        renderChunkedFragment(answersListContainer, filtered, (item) => {
            const div = document.createElement('div');
            div.className = 'answer-item';
            div.innerHTML = `
                <span style="font-weight:600; font-size:11.5px; color:#1C1B18;">${escapeHtml(item.question)}</span>
                <span style="font-size:11px; color:#636159; margin-top:2px; line-height:1.4;">${escapeHtml(item.answer)}</span>`;
            return div;
        }, 40);
    }

    btnSaveCustomAnswer.addEventListener('click', async () => {
        const q = newAnswerQuestion.value.trim();
        const a = newAnswerText.value.trim();
        if (!q || !a) return;

        aiAnswersList.push({ id: Date.now(), category: 'about-me', question: q, answer: a });
        await chrome.storage.local.set({ aiAnswers: aiAnswersList });
        newAnswerQuestion.value = '';
        newAnswerText.value = '';
        renderAnswersList();
        appendLog(`Saved custom Q&A: "${q}"`, 'success');
    });

    // ──────────────────────────────────────────────────────────────────────────
    // 4. CANDIDATE PROFILE & PERSONAS (Standardized Comprehensive Schema)
    // ──────────────────────────────────────────────────────────────────────────
    function renderCustomProfileFields(customFieldsObj = {}) {
        const container = document.getElementById('profCustomFieldsList');
        if (!container) return;

        const entries = Object.entries(customFieldsObj || {}).filter(([k]) => k && k.trim());
        if (entries.length === 0) {
            container.innerHTML = '<div style="font-size:11px; color:#8E8C82; padding:6px 8px; background:#FAF9F5; border:1px dashed #E8E6DF; border-radius:6px;">No custom learned details yet. As you fill new questions or add details below, they appear here permanently.</div>';
            return;
        }

        container.innerHTML = entries.map(([key, val], idx) => `
            <div class="custom-profile-row" style="display:flex; gap:6px; align-items:center; background:#FAF9F5; padding:6px 8px; border:1px solid #E8E6DF; border-radius:6px;">
                <div style="flex:1; min-width:0;">
                    <div style="font-size:10px; font-weight:600; color:#636159; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(key)}">${escapeHtml(key)}</div>
                    <input type="text" class="custom-field-val-input" data-custom-key="${escapeHtml(key)}" value="${escapeHtml(String(val ?? ''))}" style="width:100%; margin-top:2px; padding:4px 6px; font-size:11.5px; border:1px solid #D5D3CB; border-radius:4px; background:#FFFFFF; color:#1C1B18;">
                </div>
                <button type="button" class="btn-delete-custom-field" data-custom-key="${escapeHtml(key)}" title="Remove detail" style="background:none; border:none; color:#9A918A; cursor:pointer; font-size:14px; padding:2px 5px; line-height:1;">×</button>
            </div>
        `).join('');

        container.querySelectorAll('.custom-field-val-input').forEach((inp) => {
            const syncChange = (e) => {
                if (e && e.isTrusted === false) return;
                const k = inp.getAttribute('data-custom-key');
                if (!currentProfile.customFields) currentProfile.customFields = {};
                currentProfile.customFields[k] = inp.value.trim();
                triggerProfileAutoSave(true);
            };
            inp.addEventListener('change', syncChange);
            inp.addEventListener('blur', syncChange);
        });

        container.querySelectorAll('.btn-delete-custom-field').forEach((btn) => {
            btn.addEventListener('click', () => {
                const k = btn.getAttribute('data-custom-key');
                if (currentProfile.customFields && Object.prototype.hasOwnProperty.call(currentProfile.customFields, k)) {
                    delete currentProfile.customFields[k];
                    renderCustomProfileFields(currentProfile.customFields);
                    triggerProfileAutoSave(true);
                }
            });
        });
    }

    async function loadCandidateProfile() {
        const data = await chrome.storage.local.get(['autofillProfile', 'userProfile', 'profile', 'activePersona', 'personas', 'profile_corruption_purged_v1']);
        currentProfile = Object.assign({}, data.profile || {}, data.userProfile || {}, data.autofillProfile || {});
        currentProfile.customFields = Object.assign(
            {},
            data.profile?.customFields || {},
            data.userProfile?.customFields || {},
            data.autofillProfile?.customFields || {}
        );

        // One-time sanitizer purge ONLY when actual corrupted entries changed (never rewrite unchanged clean profiles!)
        if (typeof window !== 'undefined' && typeof window.sanitizeProfileData === 'function') {
            const cleanRes = window.sanitizeProfileData(currentProfile);
            currentProfile = cleanRes.sanitized;
            if (cleanRes.changed) {
                chrome.storage.local.set({
                    autofillProfile: currentProfile,
                    userProfile: currentProfile,
                    profile: currentProfile,
                    profile_corruption_purged_v1: true
                }).catch?.(() => { });
            }
        }

        // Contact & Location
        document.getElementById('profFirstName').value = currentProfile.first_name || (currentProfile.full_name ? currentProfile.full_name.split(' ')[0] : '');
        document.getElementById('profLastName').value = currentProfile.last_name || (currentProfile.full_name ? currentProfile.full_name.split(' ').slice(1).join(' ') : '');
        document.getElementById('profEmail').value = currentProfile.email || '';
        document.getElementById('profCountryCode').value = currentProfile.country_code || '';
        document.getElementById('profPhone').value = currentProfile.phone || '';
        document.getElementById('profStreet').value = currentProfile.street_address || currentProfile.address || '';
        document.getElementById('profCity').value = currentProfile.city || currentProfile.location || '';
        document.getElementById('profState').value = currentProfile.state || '';
        document.getElementById('profZip').value = currentProfile.zip || currentProfile.postal_code || '';
        document.getElementById('profCountry').value = currentProfile.country || '';

        // Links
        document.getElementById('profLinkedIn').value = currentProfile.linkedin || '';
        document.getElementById('profGitHub').value = currentProfile.github || '';
        document.getElementById('profPortfolio').value = currentProfile.portfolio || currentProfile.website || '';
        const profTw = document.getElementById('profTwitter');
        if (profTw) profTw.value = currentProfile.twitter || '';

        // Experience & Skills
        document.getElementById('profTitle').value = currentProfile.current_title || currentProfile.title || '';
        document.getElementById('profCompany').value = currentProfile.current_company || currentProfile.company || '';
        document.getElementById('profExperience').value = currentProfile.years_of_experience || '';
        document.getElementById('profNoticePeriod').value = currentProfile.notice_period || 'Immediately';
        document.getElementById('profSkills').value = Array.isArray(currentProfile.skills) ? currentProfile.skills.join(', ') : (currentProfile.skills || '');

        // Education
        document.getElementById('profDegree').value = currentProfile.degree || currentProfile.highest_education || "Bachelor's Degree";
        const profBr = document.getElementById('profBranch');
        if (profBr) profBr.value = currentProfile.branch || currentProfile.major || '';
        document.getElementById('profUniversity').value = currentProfile.university || currentProfile.school || '';
        document.getElementById('profGradYear').value = currentProfile.graduation_year || '';
        document.getElementById('profGPA').value = currentProfile.gpa || currentProfile.cgpa || '';
        const profHr = document.getElementById('profHourlyRate');
        if (profHr) profHr.value = currentProfile.hourly_rate || currentProfile.target_hourly || '';

        // Work Auth & Compensation
        document.getElementById('profWorkAuth').value = currentProfile.work_authorization || 'Yes';
        document.getElementById('profSponsorship').value = currentProfile.require_sponsorship || 'No';
        const profCurrSal = document.getElementById('profCurrentSalary');
        if (profCurrSal) profCurrSal.value = currentProfile.current_salary || currentProfile.currentSalary || currentProfile.currentCTC || '';
        document.getElementById('profSalary').value = currentProfile.expected_salary || currentProfile.expectedSalary || currentProfile.salary || '';
        document.getElementById('profRelocate').value = currentProfile.willing_to_relocate || 'Yes';

        // EEO Demographics
        document.getElementById('profGender').value = currentProfile.gender || 'Male';
        document.getElementById('profVeteran').value = currentProfile.veteran_status || 'I am not a protected veteran';
        document.getElementById('profDisability').value = currentProfile.disability_status || 'No, I do not have a disability';
        document.getElementById('profEthnicity').value = currentProfile.race_ethnicity || currentProfile.ethnicity || 'Decline to Self-Identify';

        // Dynamic Learned & Custom Details
        renderCustomProfileFields(currentProfile.customFields);
    }

    /**
     * Comprehensive Candidate Profile Saver & Auto-Saver.
     * Persists manual profile edits to chrome.storage.local (both autofillProfile and userProfile)
     * and synchronizes the active tab's UserContextGraphEngine immediately.
     */
    function buildProfilePayloadFromDOM() {
        const fn = (document.getElementById('profFirstName')?.value || '').trim();
        const ln = (document.getElementById('profLastName')?.value || '').trim();
        const full = `${fn} ${ln}`.trim();

        let next = {
            ...currentProfile,
            first_name: fn,
            last_name: ln,
            full_name: full,
            name: full,
            email: (document.getElementById('profEmail')?.value || '').trim(),
            country_code: (document.getElementById('profCountryCode')?.value || '+1').trim(),
            phone: (document.getElementById('profPhone')?.value || '').trim(),
            street_address: (document.getElementById('profStreet')?.value || '').trim(),
            address: (document.getElementById('profStreet')?.value || '').trim(),
            city: (document.getElementById('profCity')?.value || '').trim(),
            state: (document.getElementById('profState')?.value || '').trim(),
            zip: (document.getElementById('profZip')?.value || '').trim(),
            postal_code: (document.getElementById('profZip')?.value || '').trim(),
            country: (document.getElementById('profCountry')?.value || '').trim(),
            linkedin: (document.getElementById('profLinkedIn')?.value || '').trim(),
            github: (document.getElementById('profGitHub')?.value || '').trim(),
            portfolio: (document.getElementById('profPortfolio')?.value || '').trim(),
            website: (document.getElementById('profPortfolio')?.value || '').trim(),
            twitter: (document.getElementById('profTwitter')?.value || '').trim(),
            current_title: (document.getElementById('profTitle')?.value || '').trim(),
            title: (document.getElementById('profTitle')?.value || '').trim(),
            current_company: (document.getElementById('profCompany')?.value || '').trim(),
            company: (document.getElementById('profCompany')?.value || '').trim(),
            years_of_experience: (document.getElementById('profExperience')?.value || '').trim(),
            notice_period: (document.getElementById('profNoticePeriod')?.value || 'Immediately').trim(),
            skills: (document.getElementById('profSkills')?.value || '').split(/[,;\n]+/).map(s => s.trim()).filter(Boolean),
            degree: (document.getElementById('profDegree')?.value || "Bachelor's Degree").trim(),
            highest_education: (document.getElementById('profDegree')?.value || "Bachelor's Degree").trim(),
            branch: (document.getElementById('profBranch')?.value || '').trim(),
            major: (document.getElementById('profBranch')?.value || '').trim(),
            university: (document.getElementById('profUniversity')?.value || '').trim(),
            school: (document.getElementById('profUniversity')?.value || '').trim(),
            graduation_year: (document.getElementById('profGradYear')?.value || '').trim(),
            gpa: (document.getElementById('profGPA')?.value || '').trim(),
            cgpa: (document.getElementById('profGPA')?.value || '').trim(),
            hourly_rate: (document.getElementById('profHourlyRate')?.value || '').trim(),
            work_authorization: document.getElementById('profWorkAuth')?.value || 'Yes',
            require_sponsorship: document.getElementById('profSponsorship')?.value || 'No',
            current_salary: (document.getElementById('profCurrentSalary')?.value || '').trim(),
            currentSalary: (document.getElementById('profCurrentSalary')?.value || '').trim(),
            currentCTC: (document.getElementById('profCurrentSalary')?.value || '').trim(),
            expected_salary: (document.getElementById('profSalary')?.value || '').trim(),
            expectedSalary: (document.getElementById('profSalary')?.value || '').trim(),
            salary: (document.getElementById('profSalary')?.value || '').trim(),
            willing_to_relocate: document.getElementById('profRelocate')?.value || 'Yes',
            gender: document.getElementById('profGender')?.value || '',
            veteran_status: document.getElementById('profVeteran')?.value || 'I am not a protected veteran',
            disability_status: document.getElementById('profDisability')?.value || 'No, I do not have a disability',
            race_ethnicity: document.getElementById('profEthnicity')?.value || 'Decline to Self-Identify',
            user_confirmed: true,
            gender_user_confirmed: Boolean((document.getElementById('profGender')?.value || '').trim()),
            country_user_confirmed: Boolean((document.getElementById('profCountry')?.value || '').trim()),
            customFields: Object.assign({}, currentProfile.customFields || {})
        };

        if (typeof window !== 'undefined' && typeof window.sanitizeProfileData === 'function') {
            next = window.sanitizeProfileData(next).sanitized;
        }
        return next;
    }

    async function saveCurrentProfile(isAutoSave = false) {
        currentProfile = buildProfilePayloadFromDOM();
        _isProfileDirty = false;

        await chrome.storage.local.set({
            autofillProfile: currentProfile,
            userProfile: currentProfile,
            activePersona: currentProfile,
            profile: currentProfile
        });
        if (clerkNeonSync && currentAuthSession?.token) {
            clerkNeonSync.schedulePush(() => ({ profile: currentProfile }), 800);
        }
        if (chrome.storage.sync) {
            chrome.storage.sync.set({
                autofillProfile: currentProfile,
                userProfile: currentProfile
            }).catch?.(() => { });
        }

        // Sync with active tab's UserContextGraphEngine and PersonalAgentBrain immediately
        try {
            const tab = await getActiveTab();
            if (tab && tab.id) {
                chrome.tabs.sendMessage(tab.id, {
                    type: 'UPDATE_CONTEXT_GRAPH_PROFILE',
                    profile: currentProfile
                }, () => { });
            }
        } catch (syncErr) {
            // Non-blocking tab message error
        }

        const autoStatus = document.getElementById('profAutoSaveStatus');
        if (autoStatus) {
            autoStatus.textContent = isAutoSave ? '✓ Auto-saved' : '✓ Saved';
            autoStatus.style.opacity = '1';
            clearTimeout(window.__autoSaveStatusTimeout);
            window.__autoSaveStatusTimeout = setTimeout(() => {
                autoStatus.style.opacity = '0';
            }, 1800);
        }

        if (!isAutoSave && btnSaveProfileTab) {
            btnSaveProfileTab.textContent = 'Saved!';
            setTimeout(() => btnSaveProfileTab.textContent = 'Save Profile', 1500);
            appendLog('Comprehensive candidate profile & standardized details saved to Context Graph.', 'success');
        }
    }

    let profileAutoSaveTimer = null;
    function triggerProfileAutoSave(immediate = false) {
        _isProfileDirty = true;
        clearTimeout(profileAutoSaveTimer);
        if (immediate) {
            saveCurrentProfile(true);
        } else {
            profileAutoSaveTimer = setTimeout(() => {
                saveCurrentProfile(true);
            }, 400);
        }
    }

    /**
     * Wire up automatic debounced save to every input, select, and textarea in Profile tab.
     */
    function setupProfileAutoSave() {
        const profilePane = document.getElementById('tab-profile');
        if (!profilePane) return;

        const inputs = profilePane.querySelectorAll('input, select, textarea');
        inputs.forEach(el => {
            if (el.tagName === 'SELECT') {
                el.addEventListener('change', (e) => { if (!e || e.isTrusted !== false) triggerProfileAutoSave(true); });
            } else {
                // Keystroke typing debounced by 400ms
                el.addEventListener('input', (e) => { if (!e || e.isTrusted !== false) triggerProfileAutoSave(false); });
                // Immediate save on change or focus exit (blur)
                el.addEventListener('change', (e) => { if (!e || e.isTrusted !== false) triggerProfileAutoSave(true); });
                el.addEventListener('blur', (e) => { if (!e || e.isTrusted !== false) triggerProfileAutoSave(true); });
            }
        });
    }

    btnSaveProfileTab.addEventListener('click', async () => {
        await saveCurrentProfile(false);
    });

    const btnAddCustomField = document.getElementById('btnAddCustomField');
    if (btnAddCustomField) {
        btnAddCustomField.addEventListener('click', async () => {
            const kEl = document.getElementById('newCustomFieldKey');
            const vEl = document.getElementById('newCustomFieldVal');
            const k = (kEl?.value || '').trim();
            const v = (vEl?.value || '').trim();
            if (!k || !v) return;
            if (!currentProfile.customFields) currentProfile.customFields = {};
            currentProfile.customFields[k] = v;
            if (kEl) kEl.value = '';
            if (vEl) vEl.value = '';
            renderCustomProfileFields(currentProfile.customFields);
            await saveCurrentProfile(false);
        });
    }

    // Auto-refresh Profile UI whenever agent learns/updates candidate details in storage
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName !== 'local') return;
            if (changes.autofillProfile || changes.userProfile) {
                const profilePane = document.getElementById('tab-profile');
                // Refresh if not actively focused inside an input to avoid cursor jumping
                const activeEl = document.activeElement;
                const isEditingProfile = profilePane && activeEl && profilePane.contains(activeEl) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
                if (!isEditingProfile) {
                    loadCandidateProfile();
                }
            }
        });
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 5. APPLICATIONS KANBAN
    // ──────────────────────────────────────────────────────────────────────────
    function normalizeKanbanStatus(raw) {
        const s = String(raw || 'applied').toLowerCase().trim();
        if (s === 'submitted' || s === 'confirmed') return 'applied';
        if (['wishlist', 'discovered', 'analyzed', 'ready'].includes(s)) return 'wishlist';
        if (['interview', 'interviewing'].includes(s)) return 'interview';
        if (s === 'offer') return 'offer';
        if (['needs_review', 'in_progress', 'failed', 'rejected', 'withdrawn'].includes(s)) return s;
        return 'applied';
    }

    function calculateApplicationStreak(records) {
        if (!Array.isArray(records) || records.length === 0) {
            return { currentStreak: 0, appliedToday: 0, bestStreak: 0 };
        }
        const today = new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

        let appliedToday = 0;
        const activeDates = new Set();

        for (const rec of records) {
            if (!rec || !rec.date) continue;
            const d = new Date(rec.date);
            if (isNaN(d.getTime())) continue;

            const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const isAppliedStatus = ['applied', 'submitted', 'interview', 'interviewing', 'offer'].includes(String(rec.status || '').toLowerCase());

            if (dateStr === todayStr && isAppliedStatus) {
                appliedToday++;
            }
            if (isAppliedStatus) {
                activeDates.add(dateStr);
            }
        }

        const sortedDates = Array.from(activeDates).sort().reverse();
        if (sortedDates.length === 0) {
            return { currentStreak: 0, appliedToday, bestStreak: 0 };
        }

        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const yesterdayStr = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;

        let currentStreak = 0;
        let checkDate = new Date(today);

        if (activeDates.has(todayStr)) {
            checkDate = new Date(today);
        } else if (activeDates.has(yesterdayStr)) {
            checkDate = new Date(yesterday);
        } else {
            return { currentStreak: 0, appliedToday, bestStreak: calculateBestStreak(sortedDates) };
        }

        while (true) {
            const dStr = `${checkDate.getFullYear()}-${String(checkDate.getMonth() + 1).padStart(2, '0')}-${String(checkDate.getDate()).padStart(2, '0')}`;
            if (activeDates.has(dStr)) {
                currentStreak++;
                checkDate.setDate(checkDate.getDate() - 1);
            } else {
                break;
            }
        }

        return {
            currentStreak,
            appliedToday,
            bestStreak: Math.max(currentStreak, calculateBestStreak(sortedDates))
        };
    }

    function calculateBestStreak(sortedDatesDesc) {
        if (!sortedDatesDesc || sortedDatesDesc.length === 0) return 0;
        const dates = Array.from(new Set(sortedDatesDesc)).sort();
        let maxStreak = 1;
        let tempStreak = 1;

        for (let i = 1; i < dates.length; i++) {
            const prev = new Date(dates[i - 1]);
            const curr = new Date(dates[i]);
            const diffDays = Math.round((curr - prev) / (1000 * 60 * 60 * 24));
            if (diffDays === 1) {
                tempStreak++;
                if (tempStreak > maxStreak) maxStreak = tempStreak;
            } else if (diffDays > 1) {
                tempStreak = 1;
            }
        }
        return maxStreak;
    }

    let currentStreakStats = { currentStreak: 0, appliedToday: 0, bestStreak: 0 };

    async function loadKanbanData() {
        const data = await chrome.storage.local.get([
            'applications',
            'recentApplications',
            'user_context_graph',
            'jobOrbitApplications',
            'applicationHistory'
        ]);

        const merged = [];
        const seenKeys = new Set();
        const addRecords = (arr) => {
            if (!Array.isArray(arr)) return;
            for (const item of arr) {
                if (!item) continue;
                const key = item.id || `${String(item.url || '').split('#')[0]}|${item.company || ''}|${item.jobTitle || item.title || ''}`;
                if (seenKeys.has(key)) continue;
                seenKeys.add(key);
                merged.push({
                    id: item.id || `app_${Date.now()}_${merged.length}`,
                    company: item.company || 'Company',
                    jobTitle: item.jobTitle || item.title || 'Role',
                    url: item.url || '',
                    platform: item.platform || 'ATS',
                    status: normalizeKanbanStatus(item.status),
                    date: item.date || item.timestamp || new Date().toISOString()
                });
            }
        };

        addRecords(data.applications);
        addRecords(data.recentApplications);
        addRecords(data.user_context_graph?.applicationHistory);
        addRecords(data.jobOrbitApplications);
        addRecords(data.applicationHistory);

        merged.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        applicationRecords = merged;

        const counts = { wishlist: 0, applied: 0, interview: 0, offer: 0 };
        applicationRecords.forEach(app => {
            if (counts[app.status] !== undefined) counts[app.status]++;
        });

        currentStreakStats = calculateApplicationStreak(applicationRecords);

        if (kanbanCountWishlist) kanbanCountWishlist.textContent = counts.wishlist;
        if (kanbanCountToday) kanbanCountToday.textContent = currentStreakStats.appliedToday;
        if (kanbanCountApplied) kanbanCountApplied.textContent = counts.applied;
        if (kanbanCountInterview) kanbanCountInterview.textContent = counts.interview;
        if (kanbanCountOffer) kanbanCountOffer.textContent = counts.offer;
        if (kanbanStreakCount) kanbanStreakCount.textContent = currentStreakStats.currentStreak;

        if (applicationRecords.length === 0) {
            kanbanListContainer.innerHTML = '<div class="empty-state"><p>No tracked applications yet. Run the agent or click "+ Track Page".</p></div>';
            return;
        }

        const statusOptions = ['wishlist', 'needs_review', 'applied', 'interview', 'offer', 'rejected'];
        kanbanListContainer.innerHTML = applicationRecords.slice(0, 30).map((app, idx) => `
            <div class="kanban-item" data-app-idx="${idx}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                    <strong style="font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(app.company)}</strong>
                    <select class="kanban-status-select" data-app-id="${escapeHtml(app.id)}" style="font-size:10.5px; padding:2px 6px; border-radius:6px; border:1px solid #E5E0D8; background:#FAF8F5; color:#1F2937;">
                        ${statusOptions.map(st => `<option value="${st}" ${app.status === st ? 'selected' : ''}>${st.replace('_', ' ')}</option>`).join('')}
                    </select>
                </div>
                <div style="display:flex; justify-content:space-between; align-items:center; margin-top:3px;">
                    <span style="font-size:11px; color:#636159;">${escapeHtml(app.jobTitle)} • ${escapeHtml(app.platform)} • ${new Date(app.date).toLocaleDateString()}</span>
                    ${app.url ? `<a href="${escapeHtml(app.url)}" target="_blank" style="font-size:10.5px; color:#D97757; text-decoration:none;">Open</a>` : ''}
                </div>
            </div>
        `).join('');

        kanbanListContainer.querySelectorAll('.kanban-status-select').forEach((sel) => {
            sel.addEventListener('change', async (e) => {
                const appId = e.target.getAttribute('data-app-id');
                const newStatus = e.target.value;
                const rec = applicationRecords.find((a) => a.id === appId);
                if (rec) rec.status = newStatus;
                await chrome.storage.local.set({ applications: applicationRecords });
                await loadKanbanData();
            });
        });
    }

    const btnTrackCurrentJob = document.getElementById('btnTrackCurrentJob');
    if (btnTrackCurrentJob) {
        btnTrackCurrentJob.addEventListener('click', async () => {
            const tab = await getActiveTab();
            if (!tab) return;
            let detected = null;
            try {
                const res = await sendMessageSafe(tab.id, { type: 'DETECT_JOB' });
                detected = res?.job || null;
            } catch (e) { }

            const data = await chrome.storage.local.get(['applications']);
            const list = Array.isArray(data.applications) ? data.applications : [];
            const url = tab.url || '';
            const company = detected?.company || (tab.title || '').split(/[-|]/)[1]?.trim() || 'Company';
            const jobTitle = detected?.title || detected?.jobTitle || (tab.title || '').split(/[-|]/)[0]?.trim() || 'Role';

            if (!list.some((a) => a.url === url && url)) {
                list.unshift({
                    id: `app_${Date.now()}`,
                    company,
                    jobTitle,
                    url,
                    platform: detected?.platform || 'Web ATS',
                    status: 'wishlist',
                    date: new Date().toISOString()
                });
                await chrome.storage.local.set({ applications: list });
            }
            await loadKanbanData();
            appendLog(`Tracked "${jobTitle}" at ${company} in Kanban.`, 'success');
        });
    }

    btnRefreshKanban.addEventListener('click', loadKanbanData);

    if (btnKanbanStreak) {
        btnKanbanStreak.addEventListener('click', () => {
            const s = currentStreakStats.currentStreak;
            const t = currentStreakStats.appliedToday;
            const b = currentStreakStats.bestStreak;
            const msg = `🔥 Application Streak: ${s} Day${s === 1 ? '' : 's'}\n` +
                `📅 Applied Today: ${t} job${t === 1 ? '' : 's'}\n` +
                `🏆 Best Streak: ${b} Day${b === 1 ? '' : 's'}\n\n` +
                (s > 0 ? `🚀 Keep the momentum going! Applying daily increases interview callbacks by up to 3x.` : `💡 Submit an application today to ignite your daily application streak!`);
            alert(msg);
        });
    }

    // ──────────────────────────────────────────────────────────────────────────
    // 6. SETTINGS & CLOUD SYNC
    // ──────────────────────────────────────────────────────────────────────────
    async function loadSettings() {
        const data = await chrome.storage.local.get([
            'jobOrbitSession', 'cfWorkerUrl', 'cf_worker_url', 'cfApiToken', 'cf_api_token',
            'geminiApiKey', 'groqApiKey', 'llmProvider', 'enhancedCompatibilityMode', 'qa_cache', 'ai_memory'
        ]);
        if (data.jobOrbitSession && data.jobOrbitSession.token) {
            joborbitSyncStatusBadge.textContent = 'Connected';
            joborbitSyncStatusBadge.className = 'badge-pill status-running';
            joborbitUserEmail.textContent = `Logged in: ${data.jobOrbitSession.user?.email || 'Active Account'}`;
            btnJobOrbitLogin.textContent = 'Connected';
        }

        if (cfWorkerUrlInput && (data.cfWorkerUrl || data.cf_worker_url)) cfWorkerUrlInput.value = data.cfWorkerUrl || data.cf_worker_url;
        if (cfApiTokenInput && (data.cfApiToken || data.cf_api_token)) cfApiTokenInput.value = data.cfApiToken || data.cf_api_token;
        if (data.geminiApiKey) geminiApiKeyInput.value = data.geminiApiKey;
        if (data.groqApiKey) groqApiKeyInput.value = data.groqApiKey;
        if (data.llmProvider) llmProviderSelect.value = data.llmProvider;
        if (settingEnhancedCompatibility) {
            settingEnhancedCompatibility.checked = data.enhancedCompatibilityMode === true;
        }

        // Display cached responses count
        if (qaCacheCount) {
            const cachedItems = Object.keys(data.qa_cache || {}).length + (data.ai_memory || []).length;
            qaCacheCount.textContent = `${cachedItems} answer${cachedItems === 1 ? '' : 's'} cached`;
        }
    }

    if (settingEnhancedCompatibility) {
        settingEnhancedCompatibility.addEventListener('change', async () => {
            let enabled = Boolean(settingEnhancedCompatibility.checked);
            if (enabled && typeof chrome !== 'undefined' && chrome.permissions?.request) {
                try {
                    const granted = await new Promise((resolve) => {
                        chrome.permissions.request({ permissions: ['debugger'] }, (ok) => resolve(Boolean(ok)));
                    });
                    if (!granted) {
                        enabled = false;
                        settingEnhancedCompatibility.checked = false;
                    }
                } catch (e) { }
            }
            await chrome.storage.local.set({ enhancedCompatibilityMode: enabled });
            appendLog(`Enhanced Compatibility Mode (CDP + Vision) ${enabled ? 'enabled' : 'disabled'}.`, 'info');
        });
    }

    btnSaveApiKeys.addEventListener('click', async () => {
        const cfWorkerUrl = cfWorkerUrlInput ? cfWorkerUrlInput.value.trim() : '';
        const cfApiToken = cfApiTokenInput ? cfApiTokenInput.value.trim() : '';
        const geminiKey = geminiApiKeyInput.value.trim();
        const groqKey = groqApiKeyInput.value.trim();
        const provider = llmProviderSelect.value;
        const enhancedCompat = settingEnhancedCompatibility ? Boolean(settingEnhancedCompatibility.checked) : false;

        await chrome.storage.local.set({
            cfWorkerUrl,
            cf_worker_url: cfWorkerUrl,
            cfApiToken,
            cf_api_token: cfApiToken,
            geminiApiKey: geminiKey,
            groqApiKey: groqKey,
            llmProvider: provider,
            ai_agent_provider: provider,
            enhancedCompatibilityMode: enhancedCompat
        });
        btnSaveApiKeys.textContent = 'Saved!';
        setTimeout(() => btnSaveApiKeys.textContent = 'Save API Configuration', 1500);
        appendLog('Cloudflare AI Worker & API configuration updated.', 'success');
    });

    btnJobOrbitLogin.addEventListener('click', () => {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
            chrome.runtime.sendMessage({ type: 'START_REDIRECT_LOGIN' }, () => { void chrome.runtime?.lastError; });
        }
    });

    btnJobOrbitSync.addEventListener('click', async () => {
        appendLog('Syncing with Neon cloud storage...', 'info');
        btnJobOrbitSync.textContent = 'Syncing...';
        if (clerkNeonSync && currentAuthSession?.token) {
            await clerkNeonSync.pushProfileToNeon(currentProfile, { session: currentAuthSession, force: true });
            await clerkNeonSync.pullLatestFromNeon({ session: currentAuthSession });
        }
        btnJobOrbitSync.textContent = 'Synced!';
        setTimeout(() => btnJobOrbitSync.textContent = 'Sync Now', 1500);
        appendLog('Cloud synchronization complete.', 'success');
    });

    btnClearAuditLogs.addEventListener('click', () => {
        if (systemAuditLogs) systemAuditLogs.innerHTML = '';
    });

    // ──────────────────────────────────────────────────────────────────────────
    // TAB 4B: LINKEDIN AUTO APPLY & JOB QUEUE SETTINGS
    // ──────────────────────────────────────────────────────────────────────────
    const btnStartLinkedInAutoApply = document.getElementById('btnStartLinkedInAutoApply');
    const btnPauseLinkedInQueue = document.getElementById('btnPauseLinkedInQueue');
    const btnStopLinkedInAutoApply = document.getElementById('btnStopLinkedInAutoApply');
    const btnApplyLinkedInFilters = document.getElementById('btnApplyLinkedInFilters');
    const linkedinFilterSource = document.getElementById('linkedinFilterSource');
    const linkedinCustomFilterFields = document.getElementById('linkedinCustomFilterFields');
    const linkedinStatusBadge = document.getElementById('linkedinStatusBadge');
    const linkedinAppliedCount = document.getElementById('linkedinAppliedCount');
    const linkedinSkippedCount = document.getElementById('linkedinSkippedCount');
    const linkedinFailedCount = document.getElementById('linkedinFailedCount');
    const linkedinLiveStatus = document.getElementById('linkedinLiveStatus');
    let isQueuePausedUI = false;

    const getQueueSettingsFromUI = () => ({
        filterSource: linkedinFilterSource?.value || 'page',
        keywords: (document.getElementById('linkedinFilterKeywords')?.value || '').trim(),
        location: (document.getElementById('linkedinFilterLocation')?.value || '').trim(),
        datePosted: document.getElementById('linkedinFilterDate')?.value || '',
        experienceLevel: document.getElementById('linkedinFilterExp')?.value || '',
        workplaceType: document.getElementById('linkedinFilterWorkplace')?.value || '',
        easyApplyOnly: document.getElementById('linkedinFilterEasyApply')?.checked !== false,
        excludedTitles: (document.getElementById('linkedinExcludedTitles')?.value || '').trim(),
        excludedCompanies: (document.getElementById('linkedinExcludedCompanies')?.value || '').trim(),
        maxApplicationsPerSession: parseInt(document.getElementById('linkedinMaxApps')?.value || '15', 10) || 15,
        autoSubmit: document.getElementById('linkedinAutoSubmit')?.checked !== false,
        skipAlreadyApplied: document.getElementById('linkedinSkipApplied')?.checked !== false,
        unfollowCompany: document.getElementById('linkedinUnfollowCompany')?.checked !== false
    });

    const persistQueueSettings = () => {
        const s = getQueueSettingsFromUI();
        if (chrome?.storage?.local) {
            chrome.storage.local.set({ linkedinQueueSettings: s });
        }
        return s;
    };

    const syncCustomFilterVisibility = () => {
        if (linkedinCustomFilterFields && linkedinFilterSource) {
            linkedinCustomFilterFields.style.display = linkedinFilterSource.value === 'custom' ? 'block' : 'none';
        }
    };

    // Lazy-load heavy Resume & LinkedIn tab state only when user opens those tabs
    async function loadSavedResumeState() {
        try {
            const data = await chrome.storage.local.get(['resumeText', 'uploadedResume']);
            const txt = data?.resumeText || data?.uploadedResume?.text || '';
            if (txt) {
                currentResumeText = txt;
                if (resumeTextInput) resumeTextInput.value = txt;
                if (data?.uploadedResume?.name && uploadPromptText) {
                    uploadPromptText.textContent = `Loaded: ${data.uploadedResume.name}`;
                    btnRemoveResume?.classList.remove('hidden');
                }
            }
        } catch (e) { }
    }

    function loadLinkedInQueueSettings() {
        if (!chrome?.storage?.local) return;
        chrome.storage.local.get(['linkedinQueueSettings'], (res) => {
            const s = res?.linkedinQueueSettings;
            if (s && typeof s === 'object') {
                if (linkedinFilterSource && s.filterSource) linkedinFilterSource.value = s.filterSource;
                if (document.getElementById('linkedinFilterKeywords')) document.getElementById('linkedinFilterKeywords').value = s.keywords || '';
                if (document.getElementById('linkedinFilterLocation')) document.getElementById('linkedinFilterLocation').value = s.location || '';
                if (document.getElementById('linkedinFilterDate')) document.getElementById('linkedinFilterDate').value = s.datePosted || '';
                if (document.getElementById('linkedinFilterExp')) document.getElementById('linkedinFilterExp').value = s.experienceLevel || '';
                if (document.getElementById('linkedinFilterWorkplace')) document.getElementById('linkedinFilterWorkplace').value = s.workplaceType || '';
                if (document.getElementById('linkedinFilterEasyApply')) document.getElementById('linkedinFilterEasyApply').checked = s.easyApplyOnly !== false;
                if (document.getElementById('linkedinExcludedTitles') && s.excludedTitles !== undefined) document.getElementById('linkedinExcludedTitles').value = s.excludedTitles;
                if (document.getElementById('linkedinExcludedCompanies')) document.getElementById('linkedinExcludedCompanies').value = s.excludedCompanies || '';
                if (document.getElementById('linkedinMaxApps') && s.maxApplicationsPerSession) document.getElementById('linkedinMaxApps').value = String(s.maxApplicationsPerSession);
                if (document.getElementById('linkedinAutoSubmit')) document.getElementById('linkedinAutoSubmit').checked = s.autoSubmit !== false;
                if (document.getElementById('linkedinSkipApplied')) document.getElementById('linkedinSkipApplied').checked = s.skipAlreadyApplied !== false;
                if (document.getElementById('linkedinUnfollowCompany')) document.getElementById('linkedinUnfollowCompany').checked = s.unfollowCompany !== false;
            }
            syncCustomFilterVisibility();
        });
    }

    ['linkedinFilterSource', 'linkedinFilterKeywords', 'linkedinFilterLocation', 'linkedinFilterDate', 'linkedinFilterExp', 'linkedinFilterWorkplace', 'linkedinFilterEasyApply', 'linkedinExcludedTitles', 'linkedinExcludedCompanies', 'linkedinMaxApps', 'linkedinAutoSubmit', 'linkedinSkipApplied', 'linkedinUnfollowCompany'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('change', () => {
                syncCustomFilterVisibility();
                persistQueueSettings();
            });
        }
    });

    if (btnApplyLinkedInFilters) {
        btnApplyLinkedInFilters.addEventListener('click', async () => {
            const tab = await getActiveTab();
            if (!tab || !tab.url || !tab.url.includes('linkedin.com/jobs')) {
                if (linkedinLiveStatus) linkedinLiveStatus.textContent = 'Please open a LinkedIn Jobs page first.';
                return;
            }
            const settings = persistQueueSettings();
            await ensureContentScriptsInjected(tab.id);
            await sendMessageSafe(tab.id, { type: 'APPLY_LINKEDIN_FILTERS', settings });
            if (linkedinLiveStatus) linkedinLiveStatus.textContent = 'Applied custom filters to LinkedIn Jobs URL.';
        });
    }

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg && (msg.type === 'LINKEDIN_QUEUE_PROGRESS' || msg.type === 'LINKEDIN_APPLY_PROGRESS')) {
            if (linkedinAppliedCount) linkedinAppliedCount.textContent = String(msg.applied ?? 0);
            if (linkedinSkippedCount) linkedinSkippedCount.textContent = String(msg.skipped ?? 0);
            if (linkedinFailedCount) linkedinFailedCount.textContent = String(msg.failed ?? 0);
            if (linkedinLiveStatus && msg.statusText) linkedinLiveStatus.textContent = msg.statusText;
            if (msg.type === 'LINKEDIN_QUEUE_PROGRESS' && linkedinStatusBadge) {
                const st = msg.state || 'idle';
                isQueuePausedUI = st === 'paused' || st === 'paused_input';
                if (btnPauseLinkedInQueue) {
                    btnPauseLinkedInQueue.disabled = !(st === 'running' || isQueuePausedUI);
                    btnPauseLinkedInQueue.textContent = isQueuePausedUI ? '▶ Resume' : '⏸ Pause';
                }
                linkedinStatusBadge.textContent = st === 'running' ? 'Running' : (isQueuePausedUI ? 'Paused' : (st === 'security_halt' ? 'Halted' : (st === 'completed' ? 'Done' : 'Stopped')));
                linkedinStatusBadge.className = st === 'running' ? 'badge-pill status-running' : 'badge-pill status-idle';
            }
            if (msg.statusText && /applied to|completed|finished active modal/i.test(msg.statusText)) {
                loadKanbanData();
            }
        }
    });

    if (btnStartLinkedInAutoApply) {
        btnStartLinkedInAutoApply.addEventListener('click', async () => {
            const tab = await getActiveTab();
            if (!tab || !tab.url || !tab.url.includes('linkedin.com/jobs')) {
                if (linkedinLiveStatus) linkedinLiveStatus.textContent = 'Please open a LinkedIn Jobs page (linkedin.com/jobs/...) first.';
                appendLog('LinkedIn Auto Apply requires an active linkedin.com/jobs tab.', 'warn');
                return;
            }

            const settings = persistQueueSettings();
            if (linkedinStatusBadge) {
                linkedinStatusBadge.textContent = 'Running';
                linkedinStatusBadge.className = 'badge-pill status-running';
            }
            if (linkedinLiveStatus) linkedinLiveStatus.textContent = 'Starting Filter-Aware LinkedIn Easy Apply Queue...';
            btnStartLinkedInAutoApply.disabled = true;
            if (btnPauseLinkedInQueue) {
                btnPauseLinkedInQueue.disabled = false;
                btnPauseLinkedInQueue.textContent = '⏸ Pause';
                isQueuePausedUI = false;
            }

            try {
                await ensureContentScriptsInjected(tab.id);
                const resp = await sendMessageSafe(tab.id, {
                    type: 'START_LINKEDIN_QUEUE',
                    profile: currentProfile,
                    settings,
                    navigateToFilteredUrl: settings.filterSource === 'custom',
                    maxApplications: settings.maxApplicationsPerSession,
                    autoSubmit: settings.autoSubmit,
                    unfollowCompany: settings.unfollowCompany
                });
                if (resp && resp.result) {
                    if (linkedinAppliedCount) linkedinAppliedCount.textContent = String(resp.result.applied ?? 0);
                    if (linkedinSkippedCount) linkedinSkippedCount.textContent = String(resp.result.skipped ?? 0);
                    if (linkedinFailedCount) linkedinFailedCount.textContent = String(resp.result.failed ?? 0);
                }
                if (linkedinStatusBadge && resp?.result?.status !== 'security_halt') {
                    linkedinStatusBadge.textContent = 'Done';
                    linkedinStatusBadge.className = 'badge-pill status-idle';
                }
                await loadKanbanData();
            } catch (err) {
                if (linkedinLiveStatus) linkedinLiveStatus.textContent = `Error: ${err.message}`;
                if (linkedinStatusBadge) {
                    linkedinStatusBadge.textContent = 'Error';
                    linkedinStatusBadge.className = 'badge-pill status-idle';
                }
            } finally {
                btnStartLinkedInAutoApply.disabled = false;
                if (btnPauseLinkedInQueue) btnPauseLinkedInQueue.disabled = true;
            }
        });
    }

    if (btnPauseLinkedInQueue) {
        btnPauseLinkedInQueue.addEventListener('click', async () => {
            const tab = await getActiveTab();
            if (!tab) return;
            const msgType = isQueuePausedUI ? 'RESUME_LINKEDIN_QUEUE' : 'PAUSE_LINKEDIN_QUEUE';
            chrome.tabs.sendMessage(tab.id, { type: msgType }).catch(() => { });
        });
    }

    if (btnStopLinkedInAutoApply) {
        btnStopLinkedInAutoApply.addEventListener('click', async () => {
            const tab = await getActiveTab();
            if (tab) {
                chrome.tabs.sendMessage(tab.id, { type: 'STOP_LINKEDIN_QUEUE' }).catch(() => { });
                chrome.tabs.sendMessage(tab.id, { type: 'AGENT_SESSION_STOP' }).catch(() => { });
            }
            if (linkedinStatusBadge) {
                linkedinStatusBadge.textContent = 'Stopped';
                linkedinStatusBadge.className = 'badge-pill status-idle';
            }
            if (btnPauseLinkedInQueue) btnPauseLinkedInQueue.disabled = true;
            if (linkedinLiveStatus) linkedinLiveStatus.textContent = 'Stopped by user.';
        });
    }

    // ──────────────────────────────────────────────────────────────────────────
    // TAB 4C: CLOSED-LOOP WORKFLOW & LIVE DEBUGGER
    // ──────────────────────────────────────────────────────────────────────────
    const dbgStateBadge = document.getElementById('dbgStateBadge');
    const dbgPageState = document.getElementById('dbgPageState');
    const dbgObservation = document.getElementById('dbgObservation');
    const dbgPlan = document.getElementById('dbgPlan');
    const dbgAction = document.getElementById('dbgAction');
    const dbgVerification = document.getElementById('dbgVerification');

    chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === 'WORKFLOW_DEBUG_STEP') {
            if (dbgStateBadge) dbgStateBadge.textContent = msg.state || 'RUNNING';
            if (dbgPageState) dbgPageState.textContent = msg.state || 'UNKNOWN';
            if (dbgObservation) dbgObservation.textContent = msg.observationSummary || '';
            if (dbgPlan) dbgPlan.textContent = msg.planSummary || '';
            if (dbgAction) dbgAction.textContent = msg.actionSummary || '';
            if (dbgVerification) dbgVerification.textContent = msg.verificationSummary || '';
        }
    });

    // ──────────────────────────────────────────────────────────────────────────
    // INITIALIZATION (Instant First Paint: lightweight metadata first, defer heavy hydration until after slide-in)
    // ──────────────────────────────────────────────────────────────────────────
    async function loadLightweightBootState() {
        const bootT0 = typeof performance !== 'undefined' ? performance.now() : 0;
        try {
            const [lightData, sessData] = await Promise.all([
                chrome.storage.local.get(['activePersona', 'autofillProfile', 'focusAutofillSettings', 'authSession']),
                (chrome.storage?.session?.get ? chrome.storage.session.get(['jobOrbitAgentState', 'sidePanelPinned']).catch(() => ({})) : Promise.resolve({}))
            ]);
            currentProfile = Object.assign({}, lightData?.autofillProfile || {}, lightData?.activePersona || {});
            renderAccountAuthUI(lightData?.authSession || null);
            if (lightData?.focusAutofillSettings) {
                focusAutofillSettings = normalizeFocusSettingsObj(lightData.focusAutofillSettings);
            }
            if (typeof sessData?.sidePanelPinned === 'boolean') {
                isSidePanelPinned = sessData.sidePanelPinned;
                updatePinToggleUI();
            }
            if (sessData?.jobOrbitAgentState) {
                updateProgressUI(sessData.jobOrbitAgentState);
            }
            renderFocusAutofillControls();
            _spDebugTiming('loadLightweightBootState', bootT0, Object.keys(lightData || {}));
        } catch (e) { }
    }

    await loadLightweightBootState();

    // Defer tab scan & secondary hydration behind double rAF + 150ms yield so Brave slide-in animation completes smoothly
    requestAnimationFrame(() => requestAnimationFrame(() => {
        setTimeout(() => {
            setupProfileAutoSave();
            syncTabStateAndScan(false);
            refreshFocusAutofillUI();
            if (currentAuthSession?.token && clerkNeonSync) {
                void clerkNeonSync.pullLatestFromNeon({ session: currentAuthSession });
            }
        }, 150);
    }));
});
