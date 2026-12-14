/**
 * Content Script
 * Runs on web pages and can interact with the DOM
 */

(function () {
    const __csBridge = (typeof window !== 'undefined' && window.jobOrbitBridge) ? window.jobOrbitBridge : null;
    const __currentGenId = (__csBridge && __csBridge.generationId) || `cs_${Date.now().toString(36)}`;
    const __isSameLiveInjection = Boolean(
        window.resumeFixerScriptInjected &&
        window.__resumeFixerGenerationId === __currentGenId &&
        (function () { try { return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id); } catch (e) { return false; } })()
    );
    if (__isSameLiveInjection) return;

    // Notify any orphaned/previous content script instance to clean up listeners, observers, and overlays
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
            window.dispatchEvent(new CustomEvent('ats-agent-orphan-teardown', {
                detail: { generationId: __currentGenId, reason: 'content_script_reinject' }
            }));
        } catch (e) { }
    }

    window.resumeFixerScriptInjected = true;
    window.__resumeFixerGenerationId = __currentGenId;
    window.__atsContentScriptReady = true;
    if (__csBridge && typeof __csBridge.registerCleanup === 'function') {
        __csBridge.registerCleanup(() => {
            window.__atsContentScriptReady = false;
        });
    }

    console.log('Resume Fixer content script loaded');

    // Adaptive job description extraction using semantic analysis
    const JD_EXTRACTION_CONFIG = {
        // Common job description section patterns
        sectionPatterns: [
            /(?:job\s+)?(?:description|summary|overview)/i,
            /(?:about\s+)?(?:the\s+)?(?:role|position|job)/i,
            /responsibilities/i,
            /requirements?/i,
            /qualifications?/i,
            /skills?/i,
            /experience/i,
            /what\s+(?:you'll|you\s+will)\s+do/i,
            /what\s+we're\s+looking\s+for/i,
            /key\s+responsibilities/i,
            /essential\s+(?:skills|requirements)/i,
            /preferred\s+(?:skills|qualifications)/i
        ],

        // Text density thresholds for content identification
        minDescriptionLength: 100,
        maxDescriptionLength: 10000,
        minTextDensity: 0.3, // ratio of text to HTML

        // Semantic indicators for different content types
        titleIndicators: ['title', 'position', 'role', 'job'],
        companyIndicators: ['company', 'employer', 'organization', 'corp', 'inc', 'ltd'],
        locationIndicators: ['location', 'city', 'state', 'country', 'remote', 'hybrid'],

        // Common job-related keywords for validation
        jobKeywords: [
            'experience', 'skills', 'requirements', 'qualifications', 'responsibilities',
            'bachelor', 'master', 'degree', 'years', 'team', 'work', 'develop',
            'manage', 'lead', 'collaborate', 'implement', 'design', 'analyze'
        ],

        // Minimum job keyword matches required to consider it a valid job description
        minJobKeywordMatches: 3,

        // URL patterns that indicate job posting pages
        jobPagePatterns: [
            /linkedin\.com.*\/jobs?/i,
            /indeed\.com/i,
            /glassdoor\.com/i,
            /monster\.com/i,
            /dice\.com/i,
            /ziprecruiter\.com/i,
            /workable\.com/i,
            /greenhouse\.io/i,
            /lever\.co/i,
            /(?:career|job|position|vacancy)s?\/\d+/i,
            /apply|recruit|hiring|vacancy/i
        ]
    };

    // Current detected job data
    let detectedJob = null;

    /**
     * Extension Context Validation & Safe Messaging with Reconnection
     * Handles extension reload/invalidation gracefully with automatic reconnection
     */

    // Track connection state
    let isContextValid = true;
    let messageQueue = [];
    let isReconnecting = false;

    function isExtensionContextValid() {
        if (__csBridge && __csBridge.isTornDown) return false;
        try {
            if (typeof chrome === 'undefined' || !chrome.runtime) return false;
            return Boolean(chrome.runtime.id);
        } catch (error) {
            return false;
        }
    }

    // Connection keep-alive - prevents service worker from being terminated
    function startKeepAliveInterval() {
        // DON'T start pinging if context is already invalid
        if (!isExtensionContextValid()) {
            return;
        }

        const intervalId = setInterval(() => {
            if (!isExtensionContextValid()) {
                try { clearInterval(intervalId); } catch (e) { }
                if (__csBridge && !__csBridge.isTornDown) {
                    __csBridge.showReconnectToast('Extension updated — reconnecting...');
                    __csBridge.teardown('context_invalidated');
                }
                return;
            }
            if (__csBridge) {
                __csBridge.safeSendMessage({ type: 'PING', silent: true });
                return;
            }
            try {
                chrome.runtime.sendMessage({ type: 'PING', silent: true }, () => {
                    void chrome.runtime?.lastError;
                });
            } catch (e) { }
        }, 30000);
        if (__csBridge) __csBridge.registerInterval(intervalId);
    }

    // Attempt to reconnect when context becomes invalid
    async function reconnectToExtension() {
        if (isReconnecting) return; // Prevent concurrent reconnection attempts
        isReconnecting = true;

        const maxRetries = 5;
        let retryCount = 0;

        while (retryCount < maxRetries) {
            try {
                // Try to send a test message
                await new Promise((resolve, reject) => {
                    chrome.runtime.sendMessage({ type: 'PING', silent: true }, (response) => {
                        if (chrome.runtime.lastError) {
                            reject(new Error(chrome.runtime.lastError.message));
                        } else {
                            resolve(response);
                        }
                    });
                });

                // Connection restored
                isContextValid = true;
                isReconnecting = false;
                console.log('[Content] ✅ Context reconnected successfully');

                // Flush queued messages
                while (messageQueue.length > 0) {
                    const { message, callback } = messageQueue.shift();
                    safeSendMessage(message, callback);
                }

                return true;
            } catch (error) {
                retryCount++;
                if (retryCount < maxRetries) {
                    await new Promise(resolve => setTimeout(resolve, 1000 * retryCount)); // Exponential backoff
                }
            }
        }

        isReconnecting = false;
        console.error('[Content] ❌ Failed to reconnect after 5 attempts');
        return false;
    }

    function safeSendMessage(message, callback) {
        if (__csBridge) {
            return __csBridge.safeSendMessage(message, callback);
        }
        if (!isExtensionContextValid()) {
            isContextValid = false;
            if (callback) callback({ success: false, contextInvalidated: true, error: 'Extension context invalidated' });
            return false;
        }
        try {
            chrome.runtime.sendMessage(message, (response) => {
                if (!isExtensionContextValid()) {
                    if (callback) callback({ success: false, contextInvalidated: true, error: 'Extension context invalidated' });
                    return;
                }
                if (chrome.runtime.lastError) {
                    if (callback) callback({ success: false, error: chrome.runtime.lastError.message });
                    return;
                }
                if (callback) callback(response);
            });
        } catch (error) {
            if (callback) callback({ success: false, error: error.message });
        }
    }

    // Start keep-alive when script loads
    startKeepAliveInterval();

    // Setup message listener
    console.log('[Content] 📡 Setting up message listener...');

    // Listen for messages from the background script or popup
    const __csRuntimeMessageHandler = (request, sender, sendResponse) => {
        if ((__csBridge && __csBridge.isTornDown) || window.__resumeFixerGenerationId !== __currentGenId) {
            return false;
        }
        if (!request || typeof request !== 'object') return false;

        // Validate context at start of listener
        if (!isExtensionContextValid()) {
            try { sendResponse({ success: false, contextInvalidated: true, error: 'Extension context invalidated' }); } catch (e) { }
            return false;
        }

        if (request.type === 'PING') {
            const hasForms = Boolean(
                typeof document !== 'undefined' &&
                document.querySelector?.('input:not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"], [role="radiogroup"], [role="radio"], [role="checkbox"], fieldset')
            );
            sendResponse({
                success: true,
                pong: true,
                frame: (typeof window !== 'undefined' && window.self === window.top) ? 'top' : 'iframe',
                hasForms
            });
            return false;
        }

        console.log('[Content] 📬 Message received. Type:', request.type, 'Sender:', sender.id ? 'Extension' : 'Content');

        if (request.type === 'EXTRACT_RESUME') {
            try {
                const resumeText = extractResumeContent();
                sendResponse({ success: true, resumeText });
            } catch (err) {
                console.error('[Content] Error extracting resume:', err);
                sendResponse({ success: false, message: err.message });
            }
        } else if (request.type === 'HIGHLIGHT_KEYWORDS') {
            try {
                highlightKeywords(request.keywords);
                sendResponse({ success: true });
            } catch (err) {
                console.error('[Content] Error highlighting keywords:', err);
                sendResponse({ success: false, message: err.message });
            }
        } else if (request.type === 'DETECT_JOB') {
            // Subframes without job content should never squelch top-level job detection
            if (window !== window.top) {
                return false;
            }
            try {
                const jobData = detectJobDescription();
                sendResponse(jobData);
            } catch (err) {
                console.error('[Content] Error detecting job:', err);
                sendResponse({ success: false, message: err.message });
            }
        } else if (request.type === 'GET_DETECTED_JOB') {
            if (window !== window.top && !detectedJob) {
                return false;
            }
            sendResponse({ success: true, job: detectedJob });
        } else if (request.type === 'START_LINKEDIN_QUEUE' || request.type === 'START_LINKEDIN_AUTO_APPLY') {
            if (window !== window.top) return false;
            console.log('[Content] 💼 Launching LinkedIn Easy Apply Auto-Queue...');
            try {
                const RunnerClass = (typeof window !== 'undefined' && window.LinkedInJobQueueRunner) || (typeof LinkedInJobQueueRunner !== 'undefined' ? LinkedInJobQueueRunner : null);
                if (RunnerClass) {
                    if (window.__linkedInJobQueueRunnerInstance) {
                        try { window.__linkedInJobQueueRunnerInstance.stop(); } catch (e) { }
                    }
                    const runner = new RunnerClass();
                    window.__linkedInJobQueueRunnerInstance = runner;
                    const queueOpts = Object.assign(
                        {},
                        request.settings || {},
                        {
                            profile: request.profile,
                            maxApplicationsPerSession: request.settings?.maxApplicationsPerSession ?? request.maxApplications ?? 15,
                            autoSubmit: request.settings?.autoSubmit ?? (request.autoSubmit !== false),
                            unfollowCompany: request.settings?.unfollowCompany ?? (request.unfollowCompany !== false),
                            navigateToFilteredUrl: Boolean(request.navigateToFilteredUrl)
                        }
                    );
                    runner.run(queueOpts).then(result => {
                        sendResponse({ success: true, result });
                    }).catch(err => {
                        sendResponse({ success: false, error: err.message });
                    });
                    return true;
                }
                const OrchestratorClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) || (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
                if (!OrchestratorClass) {
                    throw new Error('AutonomousAgentOrchestrator not loaded. Please refresh the LinkedIn page.');
                }
                const orchestrator = new OrchestratorClass();
                orchestrator.start({
                    mode: 'linkedin_auto_apply',
                    visualAgent: true,
                    profile: request.profile,
                    maxApplications: request.maxApplications || 15,
                    unfollowCompany: request.unfollowCompany !== false,
                    autoSubmit: request.autoSubmit !== false
                }).then(result => {
                    sendResponse({ success: true, result });
                }).catch(err => {
                    sendResponse({ success: false, error: err.message });
                });
                return true;
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
        } else if (request.type === 'PAUSE_LINKEDIN_QUEUE') {
            if (window.__linkedInJobQueueRunnerInstance) {
                window.__linkedInJobQueueRunnerInstance.pause();
            }
            sendResponse({ success: true });
            return true;
        } else if (request.type === 'RESUME_LINKEDIN_QUEUE') {
            if (window.__linkedInJobQueueRunnerInstance) {
                window.__linkedInJobQueueRunnerInstance.resume();
            }
            sendResponse({ success: true });
            return true;
        } else if (request.type === 'STOP_LINKEDIN_QUEUE') {
            if (window.__linkedInJobQueueRunnerInstance) {
                window.__linkedInJobQueueRunnerInstance.stop();
            }
            sendResponse({ success: true });
            return true;
        } else if (request.type === 'APPLY_LINKEDIN_FILTERS') {
            const RunnerClass = (typeof window !== 'undefined' && window.LinkedInJobQueueRunner) || (typeof LinkedInJobQueueRunner !== 'undefined' ? LinkedInJobQueueRunner : null);
            if (RunnerClass && typeof window !== 'undefined' && window.location) {
                const targetUrl = RunnerClass.buildSearchUrl(window.location.href, request.settings || {});
                sendResponse({ success: true, url: targetUrl });
                if (window.location.href !== targetUrl) {
                    window.location.href = targetUrl;
                }
            } else {
                sendResponse({ success: false, error: 'LinkedInJobQueueRunner unavailable' });
            }
            return true;
        } else if (request.type === 'RUN_AUTONOMOUS_AGENT' || request.action === 'RUN_AUTONOMOUS_AGENT') {
            if (request.excludeTopFrame && window.self === window.top) return false;
            // If in an iframe, do not run or respond unless this frame contains interactive form fields
            if (window.self !== window.top) {
                const hasInputs = document.querySelector('input:not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"], [role="radiogroup"], [role="radio"], [role="checkbox"], fieldset');
                if (!hasInputs) return false;
            }
            console.log('[Content] 🤖 Launching Autonomous Agent via message trigger...');
            try {
                const OrchestratorClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) || (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
                if (!OrchestratorClass) {
                    throw new Error('AutonomousAgentOrchestrator class not found. Please reload the webpage (Ctrl+R / Cmd+R).');
                }
                const orchestrator = new OrchestratorClass();
                window.__autonomousAgentOrchestratorInstance = orchestrator;
                if (window.__unifiedAutofillButtonInstance) {
                    window.__unifiedAutofillButtonInstance.activeOrchestrator = orchestrator;
                    window.__unifiedAutofillButtonInstance.setRunningState(true);
                }
                orchestrator.start({ mode: 'autonomous', visualAgent: true, profile: request.profile }).then(result => {
                    if (window.__unifiedAutofillButtonInstance) {
                        window.__unifiedAutofillButtonInstance.setRunningState(false);
                    }
                    sendResponse({ success: true, result });
                }).catch(err => {
                    console.error('[Content] ❌ Agent run error:', err);
                    if (window.__unifiedAutofillButtonInstance) {
                        window.__unifiedAutofillButtonInstance.setRunningState(false);
                    }
                    sendResponse({ success: false, error: err.message });
                });
                return true; // Keep channel open for async response
            } catch (e) {
                console.error('[Content] Error running autonomous agent:', e);
                sendResponse({ success: false, error: e.message });
            }
        } else if (request.type === 'RESUME_AUTONOMOUS_AGENT') {
            if (window !== window.top) {
                const hasInputs = document.querySelector('input:not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"]');
                if (!hasInputs) return false;
            }
            console.log('[Content] 🔄 Received RESUME_AUTONOMOUS_AGENT signal from background...');
            if (window.__unifiedAutofillButtonInstance && typeof window.__unifiedAutofillButtonInstance.resumeSession === 'function') {
                window.__unifiedAutofillButtonInstance.resumeSession(request.session);
                sendResponse({ success: true, handledBy: 'UnifiedAutofillButton' });
            } else {
                const OrchestratorClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) || (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
                if (OrchestratorClass) {
                    const orchestrator = new OrchestratorClass();
                    orchestrator.start({ mode: 'autonomous', resumeSession: true, session: request.session }).then(result => {
                        sendResponse({ success: true, result });
                    }).catch(err => {
                        sendResponse({ success: false, error: err.message });
                    });
                    return true;
                } else {
                    sendResponse({ success: false, error: 'Orchestrator not available' });
                }
            }
            return true;
        } else if (request.type === 'PAUSE_AGENT') {
            const instance = window.__autonomousAgentOrchestratorInstance;
            if (instance && typeof instance.pause === 'function') instance.pause();
            sendResponse({ success: true, state: instance?.state || 'IDLE' });
            return true;
        } else if (request.type === 'RESUME_AGENT') {
            const instance = window.__autonomousAgentOrchestratorInstance;
            if (instance && typeof instance.resume === 'function') instance.resume(request.value);
            sendResponse({ success: true, state: instance?.state || 'IDLE' });
            return true;
        } else if (request.type === 'CONTINUE_AGENT' || request.type === 'CONTINUE_SKIP_AGENT' || request.type === 'SKIP_AGENT_FIELD') {
            const instance = window.__autonomousAgentOrchestratorInstance;
            if (instance && typeof instance.continueOrSkip === 'function') instance.continueOrSkip();
            sendResponse({ success: true, state: instance?.state || 'IDLE' });
            return true;
        } else if (request.type === 'AGENT_SESSION_STOP' || request.type === 'STOP_AGENT') {
            console.log('[Content] ⏹ Received AGENT_SESSION_STOP signal...');
            if (window.__linkedInJobQueueRunnerInstance) {
                try { window.__linkedInJobQueueRunnerInstance.stop(); } catch (e) { }
            }
            if (window.__unifiedAutofillButtonInstance) {
                window.__unifiedAutofillButtonInstance.setRunningState(false);
            }
            if (window.__autonomousAgentOrchestratorInstance) {
                window.__autonomousAgentOrchestratorInstance.stop(false);
            }
            sendResponse({ success: true });
            return true;
        } else if (request.type === 'PREVIEW_ACTION_PLAN') {
            // Prevent empty tracking / ad iframes from hijacking or squelching the main application form
            if (window !== window.top) {
                const hasInputs = document.querySelector('input:not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"]');
                if (!hasInputs) return false;
            }
            (async () => {
                try {
                    const QEEClass = (typeof window !== 'undefined' && window.QuestionExtractionEngine) || (typeof QuestionExtractionEngine !== 'undefined' ? QuestionExtractionEngine : null);
                    const qee = QEEClass ? new QEEClass() : null;
                    const platform = qee ? qee.platform : 'Generic';
                    const snapshot = qee ? qee.extractAccessibilitySnapshot() : [];

                    // If subframe extracted 0 inputs, silently decline so top window can respond
                    if (window !== window.top && snapshot.length === 0) {
                        return;
                    }

                    const cachedOrchBrain = window.__autonomousAgentOrchestratorInstance?.brain || window.__previewBrainCache || null;
                    let brain = cachedOrchBrain;
                    if (!brain) {
                        const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
                        brain = BrainClass ? new BrainClass() : null;
                        if (brain) {
                            await brain.init();
                            window.__previewBrainCache = brain;
                        }
                    }
                    if (brain && request.profile) {
                        brain.profile = Object.assign({}, brain.profile, request.profile);
                    }

                    // Detect current page Job Title and Company for targeted candidate answers
                    const pageJobData = window.__lastDetectedJobData || {};
                    let pageCompany = pageJobData.company || '';
                    let pageTitle = pageJobData.title || '';
                    if (!pageTitle && typeof document !== 'undefined') {
                        const h1 = document.querySelector('h1, [role="heading"][aria-level="1"], .F9yp7e, .job-title, [data-qa*="title" i], [class*="job-title" i]');
                        if (h1) pageTitle = h1.textContent.trim();
                    }
                    if (pageTitle && !pageCompany) {
                        const sepMatch = pageTitle.match(/^(.+?)\s+(?:application\s*[-–—|@]\s*|[-–—|@]\s*|at\s+)(.+)$/i);
                        if (sepMatch) {
                            pageTitle = sepMatch[1].replace(/\bapplication\b/i, '').trim();
                            pageCompany = sepMatch[2].trim();
                        }
                    }
                    if (!pageCompany && typeof document !== 'undefined') {
                        const metaComp = document.querySelector('meta[property="og:site_name"], [class*="company" i], .company-name');
                        if (metaComp) {
                            const candComp = (metaComp.getAttribute('content') || metaComp.textContent || '').trim();
                            if (!/^(?:google\s*docs|google\s*forms|typeform|tally|jotform|greenhouse|lever|workday|smartrecruiters|ashby)$/i.test(candComp)) {
                                pageCompany = candComp;
                            }
                        }
                    }
                    const planContext = {
                        company: pageCompany,
                        jobTitle: pageTitle
                    };

                    // Keep PREVIEW_ACTION_PLAN strictly local & fast, yielding cleanly on large forms
                    const plan = [];
                    const CHUNK_SIZE = 40;
                    let chunkStart = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                    for (let idx = 0; idx < snapshot.length; idx++) {
                        const node = snapshot[idx];
                        let predictedValue = null;
                        if (brain) {
                            try {
                                const res = await brain.resolveAnswer({
                                    label: node.label,
                                    type: node.type,
                                    id: node.id,
                                    element: node.element,
                                    options: node.options
                                }, { ...planContext, strictInstantOnly: true });
                                predictedValue = res ? res.value : null;
                            } catch (e) { }
                        }
                        plan.push({
                            id: node.id,
                            label: node.label || 'Unlabeled Field',
                            type: node.type,
                            role: node.role,
                            required: node.required,
                            sensitive: node.sensitive,
                            isCaptcha: node.isCaptcha,
                            currentValue: node.value,
                            predictedValue: predictedValue || node.value || '',
                            status: (node.value && node.value !== '***MASKED***' && String(node.value).trim().length > 0) ? 'prefilled' : (predictedValue ? 'ready' : 'empty')
                        });
                        if ((idx + 1) % CHUNK_SIZE === 0 && idx + 1 < snapshot.length) {
                            const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                            if (now - chunkStart > 12) {
                                await new Promise(r => setTimeout(r, 0));
                                chunkStart = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                            }
                        }
                    }

                    const hasAtsIframe = Boolean(
                        window.self === window.top &&
                        typeof document !== 'undefined' &&
                        document.querySelector?.('iframe[src*="greenhouse"], iframe[src*="myworkdayjobs"], iframe[src*="lever.co"], iframe[src*="ashbyhq"], iframe[src*="smartrecruiters"], iframe[src*="icims"]')
                    );

                    sendResponse({
                        success: true,
                        platform,
                        hasAtsIframe,
                        totalFields: plan.length,
                        plan
                    });
                } catch (err) {
                    console.error('[Content] Error generating action plan:', err);
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;
        } else if (request.type === 'GET_FOCUS_AUTOFILL_STATUS') {
            if (window.self !== window.top) return false;
            const ctrl = window.__jobOrbitFocusAutofill;
            const status = ctrl && typeof ctrl.getStatus === 'function'
                ? ctrl.getStatus()
                : { effectiveMode: 'auto', globalMode: 'auto', siteOverride: null, source: 'global', host: window.location?.hostname || '', isJobPortal: false, portalName: '', active: false };
            sendResponse({ success: true, ...status });
            return true;
        } else if (request.type === 'SET_FOCUS_AUTOFILL_SETTINGS') {
            const ctrl = window.__jobOrbitFocusAutofill;
            if (ctrl && typeof ctrl.applySettings === 'function') {
                ctrl.applySettings(request.settings || {});
            }
            const status = ctrl && typeof ctrl.getStatus === 'function' ? ctrl.getStatus() : {};
            sendResponse({ success: true, ...status });
            return true;
        } else if (request.type === 'GET_AGENT_STATUS') {
            const instance = window.__autonomousAgentOrchestratorInstance;
            sendResponse({
                success: true,
                isRunning: instance ? !!instance.isRunning : false,
                isPaused: instance ? !!instance.isPaused : false,
                state: instance ? instance.state : 'IDLE',
                waitingField: instance?.currentWaitingField ? { label: instance.currentWaitingField.label || '', uid: instance.currentWaitingField.uid || '' } : null,
                stats: instance ? instance.stats : { filled: 0, skipped: 0, failed: 0, total: 0 }
            });
            return true;
        } else if (request.type === 'UPDATE_CONTEXT_GRAPH_PROFILE') {
            try {
                if (window.__autonomousAgentOrchestratorInstance && window.__autonomousAgentOrchestratorInstance.brain) {
                    window.__autonomousAgentOrchestratorInstance.brain.profile = Object.assign(
                        {},
                        window.__autonomousAgentOrchestratorInstance.brain.profile,
                        request.profile
                    );
                    if (window.__autonomousAgentOrchestratorInstance.brain.contextGraphEngine) {
                        window.__autonomousAgentOrchestratorInstance.brain.contextGraphEngine.updateFromProfile(request.profile);
                    }
                }
                sendResponse({ success: true });
            } catch (e) {
                sendResponse({ success: false, error: e.message });
            }
            return true;
        } else if (request.type === 'PERFORM_AUTOFILL') {
            if (request.excludeTopFrame && window.self === window.top) return false;
            if (window.self !== window.top) {
                const hasInputs = document.querySelector('input:not([type="hidden"]), textarea, select, [role="textbox"], [role="combobox"], [role="radiogroup"], [role="radio"], [role="checkbox"], fieldset');
                if (!hasInputs) return false;
            }
            try {
                const runFastOrFallback = async () => {
                    const OrchClass = (typeof window !== 'undefined' && window.AutofillOrchestrator) || (typeof AutofillOrchestrator !== 'undefined' ? AutofillOrchestrator : null);
                    const AgentClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) || (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
                    if (OrchClass && AgentClass) {
                        const orch = new OrchClass();
                        const btnInst = (typeof window !== 'undefined' && window.__unifiedAutofillButtonInstance) || null;
                        const targetEl = (btnInst && btnInst.isUsableFocusedField?.(btnInst.lastFocusedField))
                            ? btnInst.lastFocusedField
                            : ((typeof window !== 'undefined' && window.__jobOrbitLastFocusedField) || null);
                        const res = await orch.start({ profile: request.profile || {}, mode: request.mode || 'simple', targetElement: targetEl });
                        return {
                            success: true,
                            filledCount: res?.data?.filled ?? res?.stats?.filled ?? 0,
                            missedFields: []
                        };
                    }
                    return performAutofill(request.profile);
                };
                const result = runFastOrFallback();

                // Handle async response (from Google Forms)
                if (result instanceof Promise) {
                    result.then((response) => {
                        if (!isExtensionContextValid()) {
                            console.warn('[Content] Context invalidated in async response');
                            return;
                        }
                        console.log('[Content] Async autofill completed:', response);
                        sendResponse({
                            success: true,
                            filledCount: response.filledCount,
                            missedFields: response.missedFields
                        });
                    }).catch((error) => {
                        console.error('[Content] Async autofill error:', error);
                        sendResponse({ success: false, message: error.message });
                    });
                    return true; // Keep channel open for async
                } else {
                    // Sync response
                    sendResponse({
                        success: true,
                        filledCount: result.filledCount,
                        missedFields: result.missedFields
                    });
                }
            } catch (err) {
                console.error('[Content] Autofill error:', err);
                sendResponse({ success: false, message: err.message });
            }
            return true; // Keep channel open for async
        } else if (request.type === 'SETTINGS_UPDATED') {
            try {
                if (request.settings && request.settings.showAutofillBadge === false) {
                    removeAutofillBadge();
                } else {
                    // Show the button if it exists
                    const btn = document.getElementById('ats-unified-autofill-button');
                    if (btn) {
                        btn.classList.remove('hidden');
                        console.log('[Content] ✅ Autofill button shown');
                    }
                }
                sendResponse({ success: true });
            } catch (err) {
                console.error('[Content] Error updating settings:', err);
                sendResponse({ success: false, message: err.message });
            }
        } else if (request.type === 'SHOW_AUTOFILL_BUTTON') {
            // User clicked "Show Autofill Button" in popup
            if (isExtensionContextValid()) {
                chrome.storage.local.set({ autofillButtonHidden: false }, () => {
                    if (!isExtensionContextValid()) {
                        console.warn('[Content] Context invalidated in storage callback');
                        return;
                    }
                    // Show the button if it exists
                    const btn = document.getElementById('ats-unified-autofill-button');
                    if (btn) {
                        btn.classList.remove('hidden');
                        console.log('[Content] ✅ Autofill button re-enabled by user');
                    }
                    sendResponse({ success: true });
                });
            }
            return true;
        } else if (request.type === 'FETCH_JOB_DESCRIPTION') {
            // User clicked "Fetch Job Description" button in popup
            try {
                const jobData = detectJobDescription();
                if (jobData && jobData.success) {
                    // Save to storage so popup can access it
                    if (isExtensionContextValid()) {
                        chrome.storage.local.set({
                            currentJob: jobData,
                            manuallyFetched: true
                        }, () => {
                            if (!isExtensionContextValid()) {
                                console.warn('[Content] Context invalidated in storage callback');
                                return;
                            }
                            console.log('[Content] Job description fetched and saved');
                            sendResponse({
                                success: true,
                                job: jobData,
                                message: 'Job description fetched successfully!'
                            });
                        });
                    } else {
                        sendResponse({
                            success: false,
                            message: 'Could not find job description on this page'
                        });
                    }
                } else {
                    sendResponse({
                        success: false,
                        message: 'Could not find job description on this page'
                    });
                }
            } catch (error) {
                console.error('[Content] Error fetching job description:', error);
                sendResponse({
                    success: false,
                    message: 'Error: ' + error.message
                });
            }
            return true;
        } else if (request.type === 'TRIGGER_AUTOFILL_FROM_POPUP' || request.type === 'TRIGGER_AUTOFILL_FROM_BUTTON') {
            // Handle autofill trigger from popup or button
            console.log('[Content] 📬 Received autofill trigger:', request.type);

            try {
                if (typeof AutofillOrchestrator === 'undefined') {
                    console.error('[Content] ❌ AutofillOrchestrator not available');
                    sendResponse({ success: false, error: 'AutofillOrchestrator not loaded', filledCount: 0 });
                    return true;
                }

                // Get profile from request or storage
                let profile = request.profile;

                if (!profile) {
                    console.log('[Content] 🔍 No profile in message, loading from storage...');
                    // Load profile from storage if not in request
                    chrome.storage.local.get(['autofillProfile'], (storageResult) => {
                        if (!isExtensionContextValid()) {
                            console.warn('[Content] Context invalidated during storage read');
                            sendResponse({ success: false, error: 'Extension context invalidated', filledCount: 0 });
                            return;
                        }

                        profile = storageResult.autofillProfile;
                        console.log('[Content] 📦 Loaded profile from storage. Keys:', profile ? Object.keys(profile).length : 0);
                        executeAutofill(profile);
                    });
                } else {
                    console.log('[Content] 📦 Profile from message. Keys:', Object.keys(profile).length);
                    executeAutofill(profile);
                }

                function executeAutofill(userProfile) {
                    console.log('[Content] 🚀 Executing autofill with profile:', userProfile ? 'present' : 'MISSING');

                    if (!userProfile || Object.keys(userProfile).length === 0) {
                        console.warn('[Content] ⚠️ No profile data available for autofill');
                        sendResponse({
                            success: false,
                            error: 'No profile saved. Please save your profile first in the popup.',
                            filledCount: 0,
                            missedFields: []
                        });
                        return;
                    }

                    try {
                        const orchestrator = new AutofillOrchestrator();

                        console.log('[Content] 🎯 Starting orchestrator with profile...');
                        orchestrator.start({ profile: userProfile }).then(result => {
                            console.log('[Content] ✅ Autofill complete:', result);

                            // Extract count from result
                            let filledCount = 0;
                            let missedFields = [];

                            if (result && result.data) {
                                filledCount = result.data.filled || 0;
                                missedFields = result.data.missedFields || [];
                            }

                            sendResponse({
                                success: true,
                                result,
                                filledCount,
                                missedFields
                            });
                        }).catch(error => {
                            console.error('[Content] ❌ Autofill orchestrator error:', error);
                            sendResponse({
                                success: false,
                                error: error.message,
                                filledCount: 0,
                                missedFields: []
                            });
                        });
                    } catch (error) {
                        console.error('[Content] ❌ Error creating orchestrator:', error);
                        sendResponse({
                            success: false,
                            error: error.message,
                            filledCount: 0,
                            missedFields: []
                        });
                    }
                }

                return true; // Keep channel open for async
            } catch (error) {
                console.error('[Content] ❌ Error triggering autofill:', error);
                sendResponse({
                    success: false,
                    error: error.message,
                    filledCount: 0,
                    missedFields: []
                });
                return true;
            }
        } else if (request.type === 'DETECT_QUESTIONS') {
            // Scan page for open-ended application questions
            try {
                const questions = detectApplicationQuestions();
                sendResponse({ success: true, questions });
            } catch (err) {
                sendResponse({ success: false, questions: [], message: err.message });
            }
            return false;

        } else if (request.type === 'FILL_ANSWERS') {
            // Fill approved answers into their fields robustly
            (async () => {
                try {
                    const answers = request.answers || [];
                    const mapping = [];

                    answers.forEach(({ fieldIndex, answer, id }) => {
                        const el = window.__qaDetectedFields?.[fieldIndex];
                        if (el && answer) {
                            mapping.push({ element: el, answer, id });
                        }
                    });

                    if (mapping.length > 0) {
                        const automator = new BrowserAutomationModule();
                        const results = await automator.fillBatch(mapping, (curr, total, status) => {
                            console.log(`[Content] Q&A Fill Progress: ${curr}/${total} - ${status}`);
                            // We could send a progress message back here if needed
                        });
                        sendResponse({ success: true, filled: results.filled, details: results });
                    } else {
                        sendResponse({ success: true, filled: 0 });
                    }
                } catch (err) {
                    console.error('[Content] Error in FILL_ANSWERS:', err);
                    sendResponse({ success: false, filled: 0, message: err.message });
                }
            })();
            return true; // Keep message channel open for async response

        } else {
            // Unknown message type - log it but don't error
            console.log('[Content] ℹ️ Received unknown message type:', request.type);
            sendResponse({ error: 'Unknown message type: ' + request.type });
            return false;
        }
    };
    try { chrome.runtime?.onMessage?.addListener?.(__csRuntimeMessageHandler); } catch (e) { }
    if (__csBridge) {
        __csBridge.registerCleanup(() => {
            try { chrome.runtime?.onMessage?.removeListener?.(__csRuntimeMessageHandler); } catch (e) { }
        });
    }

    // ─────────────────────────────────────────────────────────────────────────────
    // Smart Q&A: Question Detection + Field Filling
    // ─────────────────────────────────────────────────────────────────────────────

    /**
     * Question-like label patterns
     */
    const QUESTION_LABEL_PATTERNS = [
        /\?$/,
        /\bwhy\b/i, /\bhow\b/i, /\bdescribe\b/i, /\btell us\b/i, /\bexplain\b/i,
        /\bwhat.{0,20}(experience|skills|background|motivat|bring)/i,
        /\bplease (share|provide|describe|tell)/i,
        /\bcover letter\b/i, /\badditional.{0,15}(information|comment)/i,
        /\bsalary\b/i, /\bnotice period\b/i, /\bavailability\b/i,
        /\bachievement\b/i, /\bstrength\b/i, /\bweakness\b/i,
        /\bgoal\b/i, /\bself.?introduc/i
    ];

    /**
     * Returns the label text for a form field element.
     * Checks: <label for=id>, aria-label, placeholder, preceding sibling/parent text.
     */
    function getLabelForField(el) {
        // 1. <label for="id">
        if (el.id) {
            const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (label) return label.textContent.trim();
        }
        // 2. aria-label / aria-labelledby
        if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
        if (el.getAttribute('aria-labelledby')) {
            const ref = document.getElementById(el.getAttribute('aria-labelledby'));
            if (ref) return ref.textContent.trim();
        }
        // 3. placeholder
        if (el.placeholder && el.placeholder.length > 5) return el.placeholder.trim();
        // 4. Closest wrapping label
        const wrappingLabel = el.closest('label');
        if (wrappingLabel) return wrappingLabel.textContent.replace(el.value || '', '').trim();
        // 5. Preceding sibling or parent text (up to 3 levels)
        let parent = el.parentElement;
        for (let i = 0; i < 4 && parent; i++) {
            // Prefer a <label>, <p>, <span>, <h*> sibling that comes before
            const siblings = Array.from(parent.children);
            const myIdx = siblings.indexOf(el);
            for (let j = myIdx - 1; j >= Math.max(0, myIdx - 3); j--) {
                const sib = siblings[j];
                if (sib && /^(LABEL|P|SPAN|H[1-6]|DIV|LI)$/.test(sib.tagName)) {
                    const txt = sib.textContent.trim();
                    if (txt.length > 4 && txt.length < 250) return txt;
                }
            }
            parent = parent.parentElement;
        }
        return '';
    }

    /**
     * Universal check to see if a form element is already filled with valid user data.
     * Adheres strictly to the rule: NEVER touch or overwrite already-filled fields.
     */
    function isElementAlreadyFilled(el) {
        if (!el) return false;

        // 1. Text inputs, textareas, search, etc.
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
            const type = (el.type || 'text').toLowerCase();
            if (type === 'checkbox' || type === 'radio') {
                return !!el.checked;
            }
            if (type === 'file') {
                return !!(el.files && el.files.length > 0);
            }
            const val = (el.value || '').trim();
            return val.length > 0;
        }

        // 2. Select dropdowns
        if (el.tagName === 'SELECT') {
            if (el.selectedIndex > 0) {
                const selectedOpt = el.options[el.selectedIndex];
                if (selectedOpt) {
                    const optText = (selectedOpt.text || '').trim().toLowerCase();
                    const optVal = (selectedOpt.value || '').trim().toLowerCase();
                    const isPlaceholder = !optVal || /^(select|choose|pick|please select|none|\-\-)/i.test(optText);
                    return !isPlaceholder;
                }
            }
            return false;
        }

        // 3. Custom comboboxes, listboxes, select2
        if (el.getAttribute('role') === 'combobox' || el.getAttribute('role') === 'listbox' || el.classList?.contains('select2-selection')) {
            const text = (el.textContent || '').trim();
            if (text && !/^(select|choose|pick|please select|none|\-\-)/i.test(text.toLowerCase())) {
                return true;
            }
        }

        // 4. Contenteditable
        if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
            return (el.innerText || el.textContent || '').trim().length > 0;
        }

        return false;
    }

    if (typeof window !== 'undefined') {
        window.isElementAlreadyFilled = isElementAlreadyFilled;
    }

    /**
     * Detect all open-ended question fields on the current page.
     * Returns array of { question, fieldIndex, tagName, placeholder, ... }
     * and stores field elements in window.__qaDetectedFields for later filling.
     */
    function detectApplicationQuestions() {
        window.__qaDetectedFields = window.__qaDetectedFields || [];
        window.__qaDetectedFields = []; // Reset

        let questions = [];

        try {
            const engine = new QuestionExtractionEngine();
            questions = engine.extractAll();
        } catch (e) {
            console.error('[Content] Error running QuestionExtractionEngine:', e);
            return [];
        }

        const results = [];

        questions.forEach((q, idx) => {
            // Skip fields that are already filled with any valid user data (never overwrite)
            if (isElementAlreadyFilled(q.element)) return;

            const fieldIndex = window.__qaDetectedFields.length;
            window.__qaDetectedFields.push(q.element);

            results.push({
                id: q.id,
                question: q.questionText,
                fieldIndex,
                tagName: q.fieldType,
                placeholder: q.placeholder,
                helpText: q.helpText,
                required: q.required,
                maxLength: q.maxLength,
                sectionHeading: q.sectionHeading,
                nearbyLabels: q.nearbyLabels,
                validationHints: q.validationHints
            });
        });

        console.log(`[Content] Q&A: Detected ${results.length} question field(s) using Extraction Engine`);
        return results;
    }

    // fillAnswerIntoField replaced by BrowserAutomationModule

    /**
     * Detect and extract job description from the current page using adaptive heuristics
     */
    function detectJobDescription() {
        const url = window.location.href;

        try {
            // Use adaptive extraction instead of site-specific selectors
            const jobData = extractJobDataAdaptively();

            // Calculate confidence score
            const confidence = calculateConfidence(jobData);

            const hasMinDescription = jobData.description && jobData.description.trim().length > 50;

            if (confidence >= 35 || hasMinDescription) { // Lowered threshold for adaptive approach
                // Extract requirements and skills from description
                const extracted = extractRequirementsAndSkills(jobData.description);
                jobData.requirements = extracted.requirements;
                jobData.skills = extracted.skills;
                jobData.url = url;

                // Extract the job board source (e.g. Wellfound, LinkedIn, Foundit)
                const hostname = new URL(url).hostname;
                let source = 'Direct Website';
                const knownJobSitesMap = {
                    'wellfound.com': 'Wellfound',
                    'linkedin.com': 'LinkedIn',
                    'indeed.com': 'Indeed',
                    'glassdoor.com': 'Glassdoor',
                    'monster.com': 'Monster',
                    'ziprecruiter.com': 'ZipRecruiter',
                    'careerbuilder.com': 'CareerBuilder',
                    'foundit': 'Foundit', // foundit.in, foundit.com, etc.
                    'naukri.com': 'Naukri'
                };

                for (const [key, value] of Object.entries(knownJobSitesMap)) {
                    if (hostname.includes(key)) {
                        source = value;
                        break;
                    }
                }
                jobData.source = source;

                detectedJob = jobData;

                return {
                    success: true,
                    confidence: confidence,
                    payload: jobData
                };
            } else {
                return {
                    success: false,
                    confidence: confidence,
                    message: 'Job description detection confidence too low. Please use manual input.',
                    requiresManual: true,
                    partialData: jobData
                };
            }
        } catch (error) {
            console.error('Resume Fixer: Error in job detection:', error);
            return {
                success: false,
                confidence: 0,
                message: 'Error occurred during job detection. Please use manual input.',
                requiresManual: true
            };
        }
    }

    /**
     * Extract job data using adaptive heuristics and semantic analysis
     */
    function extractJobDataAdaptively() {
        const jobData = {
            jobTitle: '',
            company: '',
            description: '',
            location: '',
            requirements: [],
            skills: []
        };

        try {
            // Extract job title using semantic analysis
            jobData.jobTitle = extractJobTitle();

            // Extract company name
            jobData.company = extractCompanyName();

            // Extract job description using multiple strategies
            jobData.description = extractJobDescription();

            // Extract location
            jobData.location = extractLocation();

            // Fallback: if description is empty, try to get any substantial text content
            if (!jobData.description || jobData.description.length < JD_EXTRACTION_CONFIG.minDescriptionLength) {
                jobData.description = extractFallbackDescription();
            }

            // Clean up extracted data
            jobData.jobTitle = cleanText(jobData.jobTitle);
            jobData.company = cleanText(jobData.company);
            jobData.location = cleanText(jobData.location);

        } catch (error) {
            console.error('Resume Fixer: Error in adaptive extraction:', error);
        }

        return jobData;
    }

    /**
     * Fallback description extraction - avoids form pages and raw body dump
     */
    function extractFallbackDescription() {
        // Try to find the main content area (skip forms)
        const mainSelectors = [
            'main', 'article', '[role="main"]', '.main-content',
            '#main-content', '.content', '#content'
        ];

        for (const selector of mainSelectors) {
            try {
                const element = document.querySelector(selector);
                if (element && !isFormElement(element)) {
                    const text = getCleanText(element);
                    if (text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                        return text;
                    }
                }
            } catch (e) {
                // Continue to next selector
            }
        }

        // Last resort: get largest non-form text block
        const allBlocks = Array.from(document.querySelectorAll('div, section, article'))
            .filter(el => !isFormElement(el))
            .map(el => ({ el, text: getCleanText(el) }))
            .filter(({ text }) => text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength)
            .sort((a, b) => b.text.length - a.text.length);

        if (allBlocks.length > 0) {
            return allBlocks[0].text.substring(0, JD_EXTRACTION_CONFIG.maxDescriptionLength);
        }

        return '';
    }

    /**
     * Clean and normalize extracted text
     */
    function cleanText(text) {
        if (!text) return '';

        return text
            .replace(/\b\d+\s*[a-zA-Z]+\s*ago\b/gi, '') // Strip relative time like "3w ago", "2 days ago"
            .replace(/\s+/g, ' ') // Normalize whitespace
            .replace(/^\s+|\s+$/g, '') // Trim
            .replace(/[^\w\s\-\.\,\(\)]/g, '') // Remove special characters except common punctuation
            .substring(0, 500); // Limit length for titles/companies
    }

    /**
     * Known invalid title strings that should NEVER be extracted as job title
     */
    const INVALID_JOB_TITLES = [
        'about the job', 'job description', 'job details', 'job summary', 'overview',
        'responsibilities', 'qualifications', 'requirements', 'about us', 'apply now',
        'apply for this job', 'job search', 'job filters', 'careers', 'career opportunities',
        'all jobs', 'search jobs', 'find jobs', 'job application', 'application form',
        'personal information', 'contact us', 'sign in', 'login', 'register', 'dashboard',
        'home', 'welcome', 'menu', 'navigation', 'footer', 'header', 'cookie policy',
        'job posting', 'vacancy', 'open position', 'openings', 'current openings', 'description'
    ];

    /**
     * Known invalid company strings that should NEVER be extracted as company name
     */
    const INVALID_COMPANY_NAMES = [
        'wellfound', 'linkedin', 'indeed', 'glassdoor', 'monster', 'ziprecruiter',
        'careerbuilder', 'foundit', 'naukri', 'dice', 'simplyhired', 'google', 'facebook',
        'twitter', 'instagram', 'youtube', 'github', 'apply', 'apply now', 'save', 'share',
        'view', 'company', 'company name', 'employer', 'organization', 'about company',
        'about us', 'company info', 'company details', 'careers', 'jobs', 'all jobs',
        'view company', 'view all jobs', 'hiring', 'hiring team', 'recruiter', 'hr',
        'job orbit', 'resume optimizer', 'home', 'back', 'close', 'submit', 'privacy'
    ];

    function isValidJobTitle(text) {
        if (!text || typeof text !== 'string') return false;
        const clean = text.trim().toLowerCase();
        if (clean.length < 3 || clean.length > 80) return false;
        if (INVALID_JOB_TITLES.includes(clean)) return false;
        if (INVALID_JOB_TITLES.some(bad => clean.startsWith(bad + ':') || clean === bad)) return false;
        return true;
    }

    function isValidCompanyName(text) {
        if (!text || typeof text !== 'string') return false;
        const clean = text.trim().toLowerCase();
        if (clean.length < 2 || clean.length > 60) return false;
        if (INVALID_COMPANY_NAMES.includes(clean)) return false;
        if (INVALID_COMPANY_NAMES.some(bad => clean === bad)) return false;
        return true;
    }

    function cleanTitleString(title) {
        if (!title) return '';
        return title.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').replace(/^job title\s*:\s*/i, '').trim();
    }

    function cleanCompanyString(company) {
        if (!company) return '';
        return company.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').replace(/^company\s*:\s*/i, '').trim();
    }

    function parseTitleFromMetaString(str) {
        if (!str) return { jobTitle: '', company: '' };

        // Remove site suffixes like "| LinkedIn", "- Indeed.com", "- Naukri.com", "- Wellfound"
        let clean = str.replace(/\s*[-|–—|•:]\s*(?:LinkedIn|Indeed|Naukri|Foundit|Wellfound|AngelList|Glassdoor|Monster|ZipRecruiter|Careers|Jobs|Job Orbit|Y Combinator|Workday|Greenhouse|Lever).*$/i, '').trim();

        // Match "Job Title at Company" or "Job Title - Company" or "Job Title @ Company"
        const match = clean.match(/^(.*?)\s+(?:at|@|for)\s+(.*)$/i) || clean.match(/^(.*?)\s+[-|–—|•]\s+(.*)$/);
        if (match) {
            let potentialTitle = match[1].trim();
            let potentialCompany = match[2].trim();

            // Strip trailing experience / location in parentheses if present e.g. "Research Engineer (1.5-3 yrs exp)"
            const baseTitle = potentialTitle.replace(/\s*[\(\[\{].*?[\)\]\}]\s*/g, ' ').trim();

            if (isValidJobTitle(baseTitle)) {
                return {
                    jobTitle: cleanTitleString(baseTitle),
                    company: isValidCompanyName(potentialCompany) ? cleanCompanyString(potentialCompany) : ''
                };
            } else if (isValidJobTitle(potentialTitle)) {
                return {
                    jobTitle: cleanTitleString(potentialTitle),
                    company: isValidCompanyName(potentialCompany) ? cleanCompanyString(potentialCompany) : ''
                };
            }
        }

        // Strip parenthetical text for title evaluation
        const baseClean = clean.replace(/\s*[\(\[\{].*?[\)\]\}]\s*/g, ' ').trim();
        if (isValidJobTitle(baseClean)) {
            return { jobTitle: cleanTitleString(baseClean), company: '' };
        }

        if (isValidJobTitle(clean)) {
            return { jobTitle: cleanTitleString(clean), company: '' };
        }

        return { jobTitle: '', company: '' };
    }

    /**
     * Extract job title using platform-specific selectors + JSON-LD + Meta tags + High-Precision Heuristics
     */
    function extractJobTitle() {
        const url = window.location.href.toLowerCase();

        // 1. JSON-LD Structured Data
        try {
            const scripts = document.querySelectorAll('script[type="application/ld+json"]');
            for (const script of scripts) {
                const data = JSON.parse(script.textContent);
                const item = Array.isArray(data) ? data.find(i => i && i['@type'] === 'JobPosting') : (data && data['@type'] === 'JobPosting' ? data : null);
                if (item && item.title && isValidJobTitle(item.title)) {
                    return cleanTitleString(item.title);
                }
            }
        } catch (e) { }

        // 2. Site-Specific High-Precision Selectors
        let title = '';
        if (url.includes('linkedin.com')) {
            const el = document.querySelector('h1.job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, .top-card-layout__title, h1.t-24, .job-title');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('wellfound.com') || url.includes('angel.co')) {
            const el = document.querySelector('[data-test="JobTitle"], h1[class*="title"], h2[class*="title"], .styles_title__');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('indeed.com')) {
            const el = document.querySelector('h1.jobsearch-JobInfoHeader-title, [data-testid="simulated-h1"], h1');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('naukri.com')) {
            const el = document.querySelector('h1.styles_jd-header-title__, .jd-header-title, h1.jd-header-title-text');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('foundit')) {
            const el = document.querySelector('h1.job-title, .card-title, h1');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('greenhouse.io') || document.querySelector('#grnhse_app')) {
            const el = document.querySelector('h1.app-title, #header h1, .job-title');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('lever.co')) {
            const el = document.querySelector('.posting-header h2, h2, h1');
            if (el && el.textContent) title = el.textContent;
        } else if (url.includes('myworkdayjobs.com')) {
            const el = document.querySelector('[data-automation-id="jobPostingHeader"], h2[data-automation-id="jobPostingTitle"]');
            if (el && el.textContent) title = el.textContent;
        }

        if (isValidJobTitle(title)) {
            return cleanTitleString(title);
        }

        // 3. OpenGraph / Twitter Meta Tags
        const ogTitle = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
        if (ogTitle && ogTitle.content) {
            const parsed = parseTitleFromMetaString(ogTitle.content);
            if (parsed.jobTitle) return parsed.jobTitle;
        }

        // 4. Page Title Parsing (e.g. "Senior Fullstack Developer at Stripe | LinkedIn")
        const docTitle = document.title;
        if (docTitle) {
            const parsed = parseTitleFromMetaString(docTitle);
            if (parsed.jobTitle) return parsed.jobTitle;
        }

        // 5. General Headings Search (h1, h2, h3)
        const headings = document.querySelectorAll('h1, h2, h3');
        for (const h of headings) {
            const txt = h.textContent.trim();
            const baseTxt = txt.replace(/\s*[\(\[\{].*?[\)\]\}]\s*/g, ' ').trim();
            if (isValidJobTitle(baseTxt)) return cleanTitleString(baseTxt);
            if (isValidJobTitle(txt)) return cleanTitleString(txt);
        }

        // 6. Common Job Title Class Selectors
        const classSelectors = document.querySelectorAll('[class*="job-title"], [class*="jobTitle"], [class*="position-title"], [class*="role-title"]');
        for (const el of classSelectors) {
            const txt = el.textContent.trim();
            const baseTxt = txt.replace(/\s*[\(\[\{].*?[\)\]\}]\s*/g, ' ').trim();
            if (isValidJobTitle(baseTxt)) return cleanTitleString(baseTxt);
            if (isValidJobTitle(txt)) return cleanTitleString(txt);
        }

        // 7. URL Slug Parsing Fallback (e.g. "/jobs/research-engineer" -> "Research Engineer")
        try {
            const pathSegments = window.location.pathname.split('/').filter(Boolean);
            for (const seg of pathSegments) {
                if (seg.includes('-') || seg.includes('_')) {
                    const slugTitle = seg.replace(/[\d]+/, '').replace(/[-_]+/g, ' ').trim();
                    const capitalized = slugTitle.replace(/\b\w/g, c => c.toUpperCase());
                    if (isValidJobTitle(capitalized)) {
                        return cleanTitleString(capitalized);
                    }
                }
            }
        } catch (e) { }

        return '';
    }

    /**
     * Extract company name using platform-specific selectors + JSON-LD + Meta tags + High-Precision Heuristics
     */
    function extractCompanyName() {
        const url = window.location.href.toLowerCase();

        // 1. JSON-LD Structured Data
        try {
            const scripts = document.querySelectorAll('script[type="application/ld+json"]');
            for (const script of scripts) {
                const data = JSON.parse(script.textContent);
                const item = Array.isArray(data) ? data.find(i => i && i['@type'] === 'JobPosting') : (data && data['@type'] === 'JobPosting' ? data : null);
                if (item && item.hiringOrganization && item.hiringOrganization.name && isValidCompanyName(item.hiringOrganization.name)) {
                    return cleanCompanyString(item.hiringOrganization.name);
                }
            }
        } catch (e) { }

        // 2. Site-Specific High-Precision Selectors
        let company = '';
        if (url.includes('linkedin.com')) {
            const el = document.querySelector('.job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name, .topcard__org-name-link, .top-card-layout__first-sub-text a');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('wellfound.com') || url.includes('angel.co')) {
            const el = document.querySelector('[data-test="CompanyName"], h2[class*="company"], .styles_companyName__');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('indeed.com')) {
            const el = document.querySelector('[data-testid="inlineHeader-companyName"], .jobsearch-InlineCompanyRating-companyHeader, [data-company-name="true"]');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('naukri.com')) {
            const el = document.querySelector('.styles_jd-header-comp-name__, .jd-header-comp-name, a.comp-name');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('foundit')) {
            const el = document.querySelector('.company-name, a.company-name, .comp-name');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('greenhouse.io') || document.querySelector('#grnhse_app')) {
            const el = document.querySelector('.company-name, #header .company, span.company-name');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('lever.co')) {
            const el = document.querySelector('.main-header a.logo, .posting-header .company-name');
            if (el && el.textContent) company = el.textContent;
        } else if (url.includes('myworkdayjobs.com')) {
            const el = document.querySelector('[data-automation-id="company"], .css-1vw0l0');
            if (el && el.textContent) company = el.textContent;
        }

        if (isValidCompanyName(company)) {
            return cleanCompanyString(company);
        }

        // 3. OpenGraph / Meta Tags / Document Title Parsing
        const ogTitle = document.querySelector('meta[property="og:title"], meta[name="twitter:title"]');
        if (ogTitle && ogTitle.content) {
            const parsed = parseTitleFromMetaString(ogTitle.content);
            if (parsed.company) return parsed.company;
        }

        const docTitle = document.title;
        if (docTitle) {
            const parsed = parseTitleFromMetaString(docTitle);
            if (parsed.company) return parsed.company;
        }

        return '';
    }

    /**
     * Calculate score for potential company name
     */
    function calculateCompanyScore(text, element) {
        let score = 0;
        const lowerText = text.toLowerCase();

        // Bonus for company suffixes
        const companySuffixes = ['inc', 'corp', 'ltd', 'llc', 'co', 'company', 'corporation', 'limited'];
        companySuffixes.forEach(suffix => {
            if (lowerText.includes(suffix)) {
                score += 10;
            }
        });

        // Penalty for common non-company words
        const nonCompanyWords = ['apply', 'save', 'share', 'view', 'more', 'jobs', 'career', 'login', 'sign'];
        nonCompanyWords.forEach(word => {
            if (lowerText.includes(word)) {
                score -= 15;
            }
        });

        // Massive penalty for known job boards to prevent them from being extracted as the company
        const jobBoards = ['wellfound', 'linkedin', 'indeed', 'glassdoor', 'monster', 'ziprecruiter', 'careerbuilder', 'foundit', 'naukri', 'dice', 'simplyhired'];
        jobBoards.forEach(board => {
            if (lowerText.includes(board)) {
                score -= 100;
            }
        });

        // Bonus for capitalized words (company names are usually capitalized)
        const words = text.split(/\s+/);
        const capitalizedWords = words.filter(word => word.length > 0 && word[0] === word[0].toUpperCase());
        score += capitalizedWords.length * 3;

        return score;
    }

    /**
     * Check if an element is a form/registration area (to skip it)
     */
    function isFormElement(el) {
        // Skip if it IS a form
        if (el.tagName === 'FORM') return true;
        // Skip if it contains several inputs (registration form, not JD)
        const inputs = el.querySelectorAll('input, select, textarea');
        if (inputs.length >= 3) return true;
        // Skip if it's inside a form
        if (el.closest('form')) return true;
        return false;
    }

    /**
     * Get clean text from element, stripping out style/script tags content
     */
    function getCleanText(el) {
        // Clone to avoid mutating DOM
        const clone = el.cloneNode(true);
        // Remove style, script, noscript, input, select, textarea, label, button elements
        clone.querySelectorAll('style, script, noscript, input, select, textarea, button, label, .helpPopup').forEach(e => e.remove());
        return clone.textContent.replace(/\s+/g, ' ').trim();
    }

    /**
     * Extract job description using multiple strategies and text density analysis
     */
    function extractJobDescription() {
        const candidates = [];

        // First, check if this looks like a job page
        const isLikelyJobPage = isJobPostingPage();

        // Strategy 1: Look for elements with description-related attributes or classes
        const descriptionSelectors = [
            '[class*="description"]', '[class*="job-detail"]', '[class*="jobDetail"]',
            '[class*="posting"]', '[class*="vacancy"]', '[class*="job-content"]',
            '[id*="description"]', '[id*="job-detail"]', '[id*="jobDescription"]'
        ];

        descriptionSelectors.forEach(selector => {
            try {
                const elements = document.querySelectorAll(selector);
                elements.forEach(el => {
                    if (isFormElement(el)) return;
                    const text = getCleanText(el);
                    if (text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                        candidates.push({
                            text: text,
                            score: calculateDescriptionScore(text, el, true),
                            element: el,
                            source: 'semantic'
                        });
                    }
                });
            } catch (e) {
                // Ignore invalid selectors
            }
        });

        // Strategy 2: Look for sections with job-related headings
        const headings = document.querySelectorAll('h1, h2, h3, h4, h5, h6');
        headings.forEach(heading => {
            if (isFormElement(heading)) return;
            const headingText = heading.textContent.trim().toLowerCase();

            // Check if heading matches job description patterns
            const isJobSection = JD_EXTRACTION_CONFIG.sectionPatterns.some(pattern =>
                pattern.test(headingText)
            );

            if (isJobSection) {
                // Find content after this heading
                const content = getContentAfterHeading(heading);
                if (content && content.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                    // Clean CSS from heading content
                    const cleanContent = content.replace(/\.helpPopup\s*\{[^}]*\}/g, '').replace(/\s+/g, ' ').trim();
                    candidates.push({
                        text: cleanContent,
                        score: calculateDescriptionScore(cleanContent, heading, isLikelyJobPage) + 30, // Bonus for semantic heading
                        element: heading,
                        source: 'heading'
                    });
                }
            }
        });

        // Strategy 3: Text density analysis - find the largest block of meaningful text
        // Only use this if we're on a job page or if we found semantic markers
        if (isLikelyJobPage || candidates.length > 0) {
            const textBlocks = findLargeTextBlocks();
            textBlocks.forEach(block => {
                if (isFormElement(block.element)) return;
                if (block.text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                    candidates.push({
                        text: block.text,
                        score: calculateDescriptionScore(block.text, block.element, isLikelyJobPage) + 15,
                        element: block.element,
                        source: 'density'
                    });
                }
            });
        }

        // Filter candidates by minimum score threshold
        const validCandidates = candidates.filter(c => c.score >= 30);

        if (validCandidates.length > 0) {
            validCandidates.sort((a, b) => b.score - a.score);
            console.log(`[Content] Selected job description from: ${validCandidates[0].source} (score: ${validCandidates[0].score})`);
            return validCandidates[0].text;
        }

        return '';
    }

    /**
     * Get content after a heading element
     */
    function getContentAfterHeading(heading) {
        let content = '';
        let currentElement = heading.nextElementSibling;

        while (currentElement) {
            // Stop if we hit another heading of the same or higher level
            const currentLevel = parseInt(heading.tagName.charAt(1));
            const nextLevel = parseInt(currentElement.tagName.charAt(1));

            if (currentElement.tagName.match(/^H[1-6]$/) && nextLevel <= currentLevel) {
                break;
            }

            content += currentElement.textContent + '\n';
            currentElement = currentElement.nextElementSibling;

            // Prevent infinite loops and overly long content
            if (content.length > JD_EXTRACTION_CONFIG.maxDescriptionLength) {
                break;
            }
        }

        return content.trim();
    }

    /**
     * Find large blocks of text using density analysis
     */
    function findLargeTextBlocks() {
        const blocks = [];
        const elements = document.querySelectorAll('div, section, article, main, p');

        elements.forEach(el => {
            const text = el.textContent.trim();
            const html = el.innerHTML;

            if (text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                // Calculate text density (ratio of text to HTML)
                const textDensity = text.length / html.length;

                if (textDensity >= JD_EXTRACTION_CONFIG.minTextDensity) {
                    blocks.push({
                        text: text,
                        element: el,
                        density: textDensity
                    });
                }
            }
        });

        // Sort by text length and density
        blocks.sort((a, b) => (b.text.length * b.density) - (a.text.length * a.density));

        return blocks.slice(0, 5); // Return top 5 candidates
    }

    /**
     * Check if current page is likely a job posting page
     */
    function isJobPostingPage() {
        const url = window.location.href.toLowerCase();
        const htmlContent = document.documentElement.innerHTML.toLowerCase();

        // Check URL patterns
        const urlMatches = JD_EXTRACTION_CONFIG.jobPagePatterns.some(pattern => pattern.test(url));

        // Check for job-related meta tags or structured data
        const hasJobMetaTags =
            document.querySelector('meta[property="og:title"][content*="job"]') ||
            document.querySelector('meta[name="description"][content*="job posting"]') ||
            document.querySelector('script[type="application/ld+json"]');

        // Check for common job site indicators in page
        const hasJobSiteIndicators =
            /linkedin|indeed|glassdoor|monster|dice|ziprecruiter/i.test(htmlContent);

        return urlMatches || !!hasJobMetaTags || hasJobSiteIndicators;
    }

    /**
     * Calculate score for potential job description
     * Higher score = more likely to be actual job description
     */
    function calculateDescriptionScore(text, element, isJobPage = false) {
        let score = 0;
        const lowerText = text.toLowerCase();

        // ❌ Heavily penalize CSS/style content (from .helpPopup etc.)
        if (/\.helpPopup\s*\{/.test(text) || /background-color\s*:/.test(text) || /z-index\s*:/.test(text)) {
            return -100;
        }

        // ✅ Bonus if on known job page
        if (isJobPage) {
            score += 20;
        }

        // ✅ Count job-related keywords for validation
        let jobKeywordMatches = 0;
        JD_EXTRACTION_CONFIG.jobKeywords.forEach(keyword => {
            const regex = new RegExp('\\b' + keyword + '\\b', 'gi');
            const matches = text.match(regex);
            if (matches) {
                jobKeywordMatches += matches.length;
            }
        });

        // Require minimum keyword matches unless on known job page
        if (!isJobPage && jobKeywordMatches < JD_EXTRACTION_CONFIG.minJobKeywordMatches) {
            return -50; // Not enough job keywords - likely not a job description
        }

        // ✅ Award points based on keyword density
        score += Math.min(jobKeywordMatches * 5, 30);

        // ✅ Check for job description section patterns
        let hasDescriptionHeading = false;
        const parent = element.parentElement;
        if (parent) {
            const prevHeading = parent.querySelector('h1, h2, h3, h4, h5, h6');
            if (prevHeading) {
                hasDescriptionHeading = JD_EXTRACTION_CONFIG.sectionPatterns.some(pattern =>
                    pattern.test(prevHeading.textContent)
                );
            }
        }

        if (hasDescriptionHeading) {
            score += 25;
        }

        // ✅ Check for job-specific vocabulary patterns
        const jobPatterns = [
            /\b(experience|expertise|background|track record)\b/gi,
            /\b(responsibilities|duties|accountable for)\b/gi,
            /\b(qualifications|requirements|must have|should have)\b/gi,
            /\b(skills|technical|proficiency|competencies)\b/gi,
            /\b(education|degree|bachelor|master|certification)\b/gi,
            /\b(apply|apply now|submit|join our team|become|join)\b/gi
        ];

        let patternMatches = 0;
        jobPatterns.forEach(pattern => {
            if (pattern.test(text)) {
                patternMatches++;
            }
        });

        score += Math.min(patternMatches * 5, 20);

        // ✅ Penalize if text looks like navigation or metadata
        const badPatterns = [
            /cookie|privacy|terms|disclaimer|copyright/gi,
            /menu|navigation|sidebar|footer/gi,
            /advertisement|ad|sponsored/gi
        ];

        badPatterns.forEach(pattern => {
            if (pattern.test(text)) {
                score -= 30;
            }
        });

        // ✅ Text length bonus (longer = more likely to be full description)
        if (text.length > 500) score += 15;
        if (text.length > 1000) score += 10;
        if (text.length > 2000) score += 10;

        return Math.max(score, 0); // Never go below 0
    }

    /**
     * Extract location using semantic heuristics
     */
    function extractLocation() {
        const candidates = [];

        // Strategy 1: Look for elements with location-related attributes or classes
        const locationSelectors = [
            '[class*="location"]', '[class*="city"]', '[class*="address"]',
            '[id*="location"]', '[data-*="location"]'
        ];

        locationSelectors.forEach(selector => {
            try {
                const elements = document.querySelectorAll(selector);
                elements.forEach(el => {
                    const text = el.textContent.trim();
                    if (text.length > 2 && text.length < 100) {
                        candidates.push({
                            text: text,
                            score: calculateLocationScore(text, el)
                        });
                    }
                });
            } catch (e) {
                // Ignore invalid selectors
            }
        });

        // Strategy 2: Look for common location patterns in text
        const allText = document.body.textContent;
        const locationPatterns = [
            /\b([A-Z][a-z]+,\s*[A-Z]{2})\b/g, // City, State
            /\b([A-Z][a-z]+,\s*[A-Z][a-z]+)\b/g, // City, Country
            /\b(Remote|Hybrid|On-site)\b/gi
        ];

        locationPatterns.forEach(pattern => {
            const matches = allText.match(pattern);
            if (matches) {
                matches.forEach(match => {
                    candidates.push({
                        text: match.trim(),
                        score: calculateLocationScore(match.trim(), null) + 5
                    });
                });
            }
        });

        // Return the highest scoring candidate
        if (candidates.length > 0) {
            candidates.sort((a, b) => b.score - a.score);
            return candidates[0].text;
        }

        return '';
    }

    /**
     * Calculate score for potential location
     */
    function calculateLocationScore(text, element) {
        let score = 0;
        const lowerText = text.toLowerCase();

        // Bonus for location keywords
        const locationKeywords = ['remote', 'hybrid', 'on-site', 'onsite', 'city', 'state', 'country'];
        locationKeywords.forEach(keyword => {
            if (lowerText.includes(keyword)) {
                score += 10;
            }
        });

        // Bonus for common location patterns
        if (/\b[A-Z][a-z]+,\s*[A-Z]{2}\b/.test(text)) { // City, State
            score += 15;
        }
        if (/\b[A-Z][a-z]+,\s*[A-Z][a-z]+\b/.test(text)) { // City, Country
            score += 15;
        }

        // Penalty for non-location words
        const nonLocationWords = ['apply', 'save', 'share', 'view', 'more', 'salary', 'benefits'];
        nonLocationWords.forEach(word => {
            if (lowerText.includes(word)) {
                score -= 10;
            }
        });

        return score;
    }

    /**
     * Calculate confidence score for detected job data using adaptive scoring
     */
    function calculateConfidence(jobData) {
        let score = 0;

        // Job title scoring (35 points max)
        if (jobData.jobTitle && jobData.jobTitle.length > 3) {
            score += 25;

            // Bonus for job-related keywords in title
            const jobTitleKeywords = [
                'engineer', 'developer', 'manager', 'analyst', 'specialist',
                'director', 'lead', 'senior', 'junior', 'associate'
            ];
            const titleLower = jobData.jobTitle.toLowerCase();
            const hasJobKeyword = jobTitleKeywords.some(keyword => titleLower.includes(keyword));
            if (hasJobKeyword) {
                score += 10;
            }
        }

        // Company name scoring (20 points max)
        if (jobData.company && jobData.company.length > 2) {
            score += 15;

            // Bonus for company indicators
            const companyLower = jobData.company.toLowerCase();
            const companySuffixes = ['inc', 'corp', 'ltd', 'llc', 'company', 'corporation'];
            const hasCompanySuffix = companySuffixes.some(suffix => companyLower.includes(suffix));
            if (hasCompanySuffix) {
                score += 5;
            }
        }

        // Description scoring (35 points max)
        if (jobData.description && jobData.description.length > 100) {
            score += 20;

            // Bonus for job-related content
            const descLower = jobData.description.toLowerCase();
            let keywordCount = 0;
            JD_EXTRACTION_CONFIG.jobKeywords.forEach(keyword => {
                if (descLower.includes(keyword)) {
                    keywordCount++;
                }
            });

            // Award points based on keyword density
            const keywordDensity = keywordCount / JD_EXTRACTION_CONFIG.jobKeywords.length;
            score += Math.min(keywordDensity * 15, 15);

        } else if (jobData.description && jobData.description.length > 50) {
            score += 10;
        }

        // Location scoring (10 points max)
        if (jobData.location && jobData.location.length > 2) {
            score += 8;

            // Bonus for location patterns
            const locationLower = jobData.location.toLowerCase();
            if (locationLower.includes('remote') || locationLower.includes('hybrid') ||
                /\b[A-Z][a-z]+,\s*[A-Z]{2}\b/.test(jobData.location)) {
                score += 2;
            }
        }

        return Math.min(score, 100); // Cap at 100
    }

    /**
     * Extract requirements and skills from job description text using enhanced patterns
     */
    function extractRequirementsAndSkills(description) {
        const requirements = [];
        const skills = [];

        if (!description) {
            return { requirements, skills };
        }

        const lowerDesc = description.toLowerCase();

        // Enhanced technical skills detection with synonym handling
        const technicalSkillsMap = {
            'JavaScript': ['javascript', 'js(?!on)', 'ecmascript', 'es6', 'es2015', 'es2020'],
            'TypeScript': ['typescript', 'ts(?!v|x)'],
            'Python': ['python', 'py(?!thon)'],
            'Java': ['java(?!script)', 'jdk', 'jre'],
            'C++': ['c\\+\\+', 'cpp', 'cplusplus'],
            'C#': ['c#', 'csharp', 'c sharp'],
            'Ruby': ['ruby', 'rb'],
            'PHP': ['php', 'php\\d+'],
            'Swift': ['swift', 'swift\\d+'],
            'Kotlin': ['kotlin', 'kt'],
            'Go': ['go', 'golang'],
            'Rust': ['rust', 'rustlang'],
            'Scala': ['scala'],
            'R': ['r programming', '\\br\\b'],

            // Frontend Frameworks/Libraries
            'React': ['react', 'reactjs', 'react\\.js'],
            'Angular': ['angular', 'angularjs', 'angular\\d+'],
            'Vue.js': ['vue', 'vuejs', 'vue\\.js'],
            'Svelte': ['svelte', 'sveltekit'],
            'Next.js': ['next\\.?js', 'nextjs'],
            'Nuxt.js': ['nuxt', 'nuxtjs'],
            'Ember.js': ['ember', 'emberjs'],
            'Backbone.js': ['backbone', 'backbonejs'],
            'jQuery': ['jquery', 'jquery\\d+'],

            // CSS/Styling
            'HTML': ['html5?', 'html'],
            'CSS': ['css3?', 'css'],
            'Sass/SCSS': ['sass', 'scss'],
            'Less': ['less'],
            'Tailwind CSS': ['tailwind', 'tailwindcss'],
            'Bootstrap': ['bootstrap', 'bootstrap\\d+'],
            'Material-UI': ['material.?ui', 'mui'],

            // Build Tools
            'Webpack': ['webpack', 'webpack\\d+'],
            'Vite': ['vite', 'vitejs'],
            'Parcel': ['parcel', 'parceljs'],
            'Rollup': ['rollup', 'rollupjs'],
            'Babel': ['babel', 'babeljs'],
            'Gulp': ['gulp', 'gulpjs'],
            'Grunt': ['grunt', 'gruntjs'],

            // Backend Frameworks
            'Node.js': ['node\\.?js', 'nodejs'],
            'Express.js': ['express', 'expressjs'],
            'Fastify': ['fastify'],
            'Koa.js': ['koa', 'koajs'],
            'Django': ['django'],
            'Flask': ['flask'],
            'FastAPI': ['fastapi'],
            'Spring': ['spring', 'spring boot', 'springframework'],
            'ASP.NET': ['asp\\.?net', 'dotnet', '\\.net'],
            'Laravel': ['laravel'],
            'Symfony': ['symfony'],
            'Ruby on Rails': ['rails', 'ruby on rails'],
            'NestJS': ['nestjs'],

            // Databases
            'MongoDB': ['mongodb', 'mongo'],
            'PostgreSQL': ['postgresql', 'postgres'],
            'MySQL': ['mysql'],
            'SQLite': ['sqlite'],
            'Redis': ['redis'],
            'Elasticsearch': ['elasticsearch', 'elastic search'],
            'DynamoDB': ['dynamodb', 'dynamo db'],
            'Cassandra': ['cassandra'],
            'Oracle': ['oracle', 'oracle db'],
            'SQL Server': ['sql server', 'mssql'],
            'MariaDB': ['mariadb'],
            'CouchDB': ['couchdb'],
            'Neo4j': ['neo4j'],

            // Cloud Platforms
            'AWS': ['aws', 'amazon web services'],
            'Azure': ['azure', 'microsoft azure'],
            'Google Cloud': ['gcp', 'google cloud', 'google cloud platform'],
            'Heroku': ['heroku'],
            'Vercel': ['vercel'],
            'Netlify': ['netlify'],
            'DigitalOcean': ['digitalocean'],

            // DevOps & Infrastructure
            'Docker': ['docker'],
            'Kubernetes': ['kubernetes', 'k8s'],
            'Jenkins': ['jenkins'],
            'GitLab CI': ['gitlab ci', 'gitlab-ci'],
            'GitHub Actions': ['github actions'],
            'CircleCI': ['circleci'],
            'Travis CI': ['travis ci', 'travis-ci'],
            'Terraform': ['terraform'],
            'Ansible': ['ansible'],
            'Chef': ['chef'],
            'Puppet': ['puppet'],
            'Vagrant': ['vagrant'],
            'Helm': ['helm'],

            // APIs & Protocols
            'REST API': ['rest api', 'restful', 'rest', 'restful api', 'restful services'],
            'GraphQL': ['graphql', 'graph ql'],
            'SOAP': ['soap'],
            'gRPC': ['grpc'],
            'WebSocket': ['websocket', 'web socket'],
            'OAuth': ['oauth', 'oauth\\d+'],
            'JWT': ['jwt', 'json web token'],
            'SAML': ['saml'],

            // Data & ML
            'Machine Learning': ['machine learning', 'ml'],
            'Deep Learning': ['deep learning', 'dl'],
            'AI': ['artificial intelligence', 'ai'],
            'TensorFlow': ['tensorflow', 'tf'],
            'PyTorch': ['pytorch'],
            'Keras': ['keras'],
            'Scikit-learn': ['scikit.?learn', 'sklearn'],
            'Pandas': ['pandas'],
            'NumPy': ['numpy'],
            'Matplotlib': ['matplotlib'],
            'Seaborn': ['seaborn'],
            'Jupyter': ['jupyter'],
            'Apache Spark': ['apache spark', 'spark'],
            'Hadoop': ['hadoop'],
            'Kafka': ['kafka'],
            'Airflow': ['airflow'],

            // Mobile Development
            'iOS': ['ios development', 'ios'],
            'Android': ['android development', 'android'],
            'React Native': ['react native'],
            'Flutter': ['flutter'],
            'Xamarin': ['xamarin'],
            'Cordova': ['cordova', 'phonegap'],

            // Testing
            'Jest': ['jest'],
            'Mocha': ['mocha'],
            'Chai': ['chai'],
            'Cypress': ['cypress'],
            'Selenium': ['selenium'],
            'Puppeteer': ['puppeteer'],
            'Playwright': ['playwright'],
            'JUnit': ['junit'],
            'PyTest': ['pytest'],
            'RSpec': ['rspec']
        };

        // Extract technical skills with enhanced matching
        const foundSkills = new Set();

        for (const [skillName, patterns] of Object.entries(technicalSkillsMap)) {
            for (const pattern of patterns) {
                const regex = new RegExp('\\b' + pattern + '\\b', 'gi');
                if (regex.test(description)) {
                    foundSkills.add(skillName);
                    break; // Found one pattern, no need to check others for this skill
                }
            }
        }

        skills.push(...Array.from(foundSkills));

        // Enhanced requirements extraction with better patterns
        const lines = description.split(/[\n\r]+/);
        const bulletPatterns = [
            /^[\s]*[•\-\*\+►▪▫‣⁃]\s*/,  // Various bullet points
            /^[\s]*\d+[\.\)]\s*/,        // Numbered lists
            /^[\s]*[a-zA-Z][\.\)]\s*/    // Lettered lists
        ];

        // Stop words to filter out generic requirements
        const stopWords = new Set([
            'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
            'by', 'from', 'up', 'about', 'into', 'through', 'during', 'before', 'after',
            'above', 'below', 'between', 'among', 'is', 'are', 'was', 'were', 'be', 'been',
            'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
            'should', 'may', 'might', 'must', 'can', 'work', 'working', 'worked',
            'experience', 'strong', 'good', 'excellent', 'great', 'best', 'responsible',
            'duties', 'tasks', 'job', 'role', 'position', 'candidate', 'ability'
        ]);

        lines.forEach(line => {
            const trimmed = line.trim();

            // Check if line is a bullet point or list item
            const isBulletPoint = bulletPatterns.some(pattern => pattern.test(trimmed));

            if (isBulletPoint && trimmed.length > 15 && trimmed.length < 300) {
                // Clean up the requirement text
                let cleanedReq = trimmed.replace(/^[\s]*[•\-\*\+►▪▫‣⁃\d+a-zA-Z\.\)]\s*/, '').trim();

                // Filter out requirements that are mostly stop words
                const words = cleanedReq.toLowerCase().split(/\s+/);
                const meaningfulWords = words.filter(word => !stopWords.has(word));

                // Only include if at least 40% of words are meaningful
                if (meaningfulWords.length >= words.length * 0.4 && cleanedReq.length > 10) {
                    requirements.push(cleanedReq);
                }
            }

            // Also look for requirements in sentences with key phrases
            const requirementPhrases = [
                /(?:must have|required|essential|mandatory)[:\s]+([^\.]+)/gi,
                /(?:minimum|at least)\s+(\d+\+?\s+years?[^\.]+)/gi,
                /(?:bachelor|master|phd|degree)[^\.]+/gi,
                /(?:experience (?:with|in))[^\.]+/gi,
                /(?:proficient|skilled|expertise)\s+(?:in|with)[^\.]+/gi
            ];

            requirementPhrases.forEach(phrase => {
                const matches = trimmed.match(phrase);
                if (matches) {
                    matches.forEach(match => {
                        if (match.length > 15 && match.length < 200) {
                            // Filter out generic matches
                            const words = match.toLowerCase().split(/\s+/);
                            const meaningfulWords = words.filter(word => !stopWords.has(word));

                            if (meaningfulWords.length >= words.length * 0.4) {
                                requirements.push(match.trim());
                            }
                        }
                    });
                }
            });
        });

        // Remove duplicates and prioritize
        const uniqueRequirements = [...new Set(requirements)];
        const uniqueSkills = [...new Set(skills)];

        // Sort skills by priority (technical skills first, then alphabetically)
        const technicalSkillNames = Object.keys(technicalSkillsMap);
        uniqueSkills.sort((a, b) => {
            const aIsTechnical = technicalSkillNames.includes(a);
            const bIsTechnical = technicalSkillNames.includes(b);

            if (aIsTechnical && !bIsTechnical) return -1;
            if (!aIsTechnical && bIsTechnical) return 1;
            return a.localeCompare(b);
        });

        return {
            requirements: uniqueRequirements.slice(0, 20), // Limit to top 20
            skills: uniqueSkills.slice(0, 30) // Limit to top 30
        };
    }

    /**
     * Normalize skill names for consistency
     */
    function normalizeSkillName(skill) {
        const skillLower = skill.toLowerCase();

        // Common normalizations
        const normalizations = {
            'node.js': 'Node.js',
            'nodejs': 'Node.js',
            'vue.js': 'Vue.js',
            'vuejs': 'Vue.js',
            'react.js': 'React',
            'reactjs': 'React',
            'angular.js': 'Angular',
            'angularjs': 'Angular',
            'c++': 'C++',
            'c#': 'C#',
            'asp.net': 'ASP.NET',
            '.net': '.NET',
            'postgresql': 'PostgreSQL',
            'mongodb': 'MongoDB',
            'mysql': 'MySQL',
            'javascript': 'JavaScript',
            'typescript': 'TypeScript',
            'html5': 'HTML5',
            'css3': 'CSS3',
            'rest api': 'REST API',
            'graphql': 'GraphQL',
            'machine learning': 'Machine Learning',
            'artificial intelligence': 'AI',
            'tensorflow': 'TensorFlow',
            'pytorch': 'PyTorch'
        };

        return normalizations[skillLower] || skill;
    }

    /**
     * Extract resume content from the page
     */
    function extractResumeContent() {
        // Try to extract text from common resume locations
        let text = '';

        // Try main content area
        const mainContent = document.querySelector('main') || document.querySelector('article') || document.body;
        text = mainContent ? mainContent.innerText : '';

        // If very short, try full body text
        if (text.length < 100) {
            text = document.body.innerText;
        }

        return text;
    }

    /**
     * Highlight keywords on the page
     */
    function highlightKeywords(keywords) {
        if (!keywords || keywords.length === 0) return;

        const bodyText = document.body.innerText;
        keywords.forEach(keyword => {
            highlightText(keyword);
        });
    }

    /**
     * Highlight specific text on the page
     */
    function highlightText(text) {
        const walker = document.createTreeWalker(
            document.body,
            NodeFilter.SHOW_TEXT,
            null,
            false
        );

        const nodesToReplace = [];
        let node;

        while (node = walker.nextNode()) {
            if (node.nodeValue.toLowerCase().includes(text.toLowerCase())) {
                nodesToReplace.push(node);
            }
        }

        nodesToReplace.forEach(node => {
            const span = document.createElement('span');
            span.innerHTML = node.nodeValue.replace(
                new RegExp(text, 'gi'),
                match => `<mark style="background-color: #ffeb3b; padding: 2px 4px; border-radius: 3px;">${match}</mark>`
            );
            node.parentNode.replaceChild(span, node);
        });
    }

    // Inject a button to extract resume from LinkedIn or similar sites
    function injectExtractButton() {
        const button = document.createElement('button');
        button.id = 'rf-extract-btn';
        button.textContent = '📄 Extract Resume';
        button.style.cssText = `
        position: fixed;
        bottom: 20px;
        right: 20px;
        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
        color: white;
        border: none;
        padding: 12px 20px;
        border-radius: 8px;
        cursor: pointer;
        z-index: 10000;
        font-weight: 600;
        box-shadow: 0 4px 12px rgba(102, 126, 234, 0.4);
        transition: all 0.3s ease;
    `;

        button.addEventListener('mouseenter', () => {
            button.style.transform = 'translateY(-2px)';
            button.style.boxShadow = '0 6px 16px rgba(102, 126, 234, 0.5)';
        });

        button.addEventListener('mouseleave', () => {
            button.style.transform = 'translateY(0)';
            button.style.boxShadow = '0 4px 12px rgba(102, 126, 234, 0.4)';
        });

        button.addEventListener('click', () => {
            if (!isExtensionContextValid()) {
                console.warn('[Content] Extension context invalid, skipping');
                return;
            }
            const text = extractResumeContent();
            safeSendMessage({
                type: 'SAVE_EXTRACTED_TEXT',
                payload: {
                    resumeText: text,
                    source: window.location.href
                }
            });
            alert('Resume content extracted! Check the extension popup.');
        });

        document.body.appendChild(button);
    }

    function cleanExperienceString(str) {
        if (!str) return 'Not specified';
        let clean = str.replace(/[\(\[\{\}\]\)]/g, '').replace(/\s+/g, ' ').trim();
        return clean.replace(/\byrs?\b/i, 'Yrs').replace(/\byears?\b/i, 'Years').replace(/\bexp\b/i, 'Exp');
    }

    /**
     * Extract required years of experience from job description with 100% precision
     * Handles bullet points, lines starting with "Experience:", decimals, ranges, and multi-word contexts
     */
    function extractExperienceFromText(text) {
        if (!text) return "Not specified";

        // Normalize text: replace unicode dashes with hyphens and preserve line/bullet breaks
        const cleanText = text
            .replace(/<[^>]*>/g, '\n')
            .replace(/[\u2013\u2014\u2015]/g, '-')
            .replace(/[rR]equired\s+[eE]xperience\s*&\s*[sS]kills/gi, '\n---REQUIREMENTS---\n');

        // Split text into individual lines/bullet points for high-precision line scanning
        const lines = cleanText.split(/[\r\n•▪\-*\u2022\u2023\u2043]+/);

        // Pass 1: Line-by-line scanning for explicit experience statements
        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line || line.length < 5) continue;

            // Pattern 1: "Experience: 12+ years...", "Experience: 5-7 years...", "Required Experience: 3+ yrs"
            const lineExpMatch = line.match(/(?:^|[\s:])(?:experience|required\s+experience|overall\s+experience)\s*:\s*(\d+(?:\.\d+)?\s*(?:-|to|and)?\s*\d*(?:\.\d+)?\+?\s*(?:years?|yrs?\.?))/i);
            if (lineExpMatch && lineExpMatch[1]) {
                return cleanExperienceString(lineExpMatch[1]);
            }

            // Pattern 2: "12+ years of software/systems engineering experience", "5+ years dedicated to..."
            const lineYearsMatch = line.match(/(\d+(?:\.\d+)?\s*(?:-|to|and)?\s*\d*(?:\.\d+)?\+?\s*(?:years?|yrs?\.?))\b(?:\s+\w+){0,10}\s+(?:experience|exp|yoe|dedicated|building|leading|managing|software|engineering|development|industry|field)\b/i);
            if (lineYearsMatch && lineYearsMatch[1]) {
                const num = parseFloat(lineYearsMatch[1]);
                if (!isNaN(num) && num >= 0 && num <= 35) {
                    return cleanExperienceString(lineYearsMatch[1]);
                }
            }
        }

        // Pass 2: Parenthetical / Explicit Enclosure Patterns (e.g. "(1.5-3 yrs exp)", "[2-4 yrs exp]")
        const singleLineClean = cleanText.replace(/\s+/g, ' ');
        const enclosureRegex = /[\(\[\{]\s*(\d+(?:\.\d+)?\s*(?:-|to|and)\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\+?)\s*(?:yrs?\.?|years?|yoe|y\.o\.e\.)(?:\s*(?:exp|experience))?\s*[\)\]\}]/i;
        const enclosureMatch = singleLineClean.match(enclosureRegex);
        if (enclosureMatch && enclosureMatch[1]) {
            const matchedStr = enclosureMatch[0].replace(/[\(\[\{]/, '').replace(/[\)\]\}]/, '').trim();
            return cleanExperienceString(matchedStr);
        }

        // Pass 3: Fresher / Entry Level / 0 Years Detection
        const fresherRegex = /\b(?:fresher[s]?|entry[\s-]level|no\s+prior\s+experience|no\s+experience\s+(?:required|needed)|0[\s-]1\s*years?)\b/i;
        if (fresherRegex.test(singleLineClean)) {
            return "Fresher / 0-1 Years";
        }

        // Pass 4: Global YOE Shorthands & Patterns
        const globalMatch = singleLineClean.match(/(?:experience|required|minimum|at least)?\s*:?\s*(\d+(?:\.\d+)?\s*(?:-|to|and)?\s*\d*(?:\.\d+)?\+?\s*(?:years?|yrs?\.?))\b(?:\s+(?:of|in|with|working|building|leading|managing|software|engineering|relevant|overall|total|experience|exp|yoe))?/i);
        if (globalMatch && globalMatch[1]) {
            const num = parseFloat(globalMatch[1]);
            if (!isNaN(num) && num >= 0 && num <= 35) {
                return cleanExperienceString(globalMatch[1]);
            }
        }

        return "Not specified";
    }

    /**
     * Inject visual indicator when job is detected.
     * Styled in Job Orbit Claude Warm Aesthetic (#FFFFFF, #D97757, #E5E2DC)
     * and fully movable/draggable anywhere on the screen without interfering with clicks.
     */
    function injectJobDetectionIndicator(experienceText = null) {
        // Remove existing indicator if present
        const existing = document.getElementById('rf-job-indicator');
        if (existing) {
            existing.remove();
        }

        const indicator = document.createElement('div');
        indicator.id = 'rf-job-indicator';

        const hasSpecificExp = experienceText && experienceText !== 'Not specified';
        const subTextBadge = hasSpecificExp
            ? `<div style="display: inline-flex; align-items: center; gap: 4px; background: #FAF4EE; border: 1px solid rgba(217, 119, 87, 0.25); color: #853E26; font-size: 11px; padding: 3px 8px; border-radius: 12px; font-weight: 500;">
             <span>Requires:</span><strong style="color: #D97757; font-weight: 600;">${experienceText}</strong>
           </div>`
            : `<div style="display: inline-flex; align-items: center; gap: 4px; background: #F4F3ED; border: 1px solid #E5E2DC; color: #636159; font-size: 11px; padding: 3px 8px; border-radius: 12px; font-weight: 500;">
             <span>Requires:</span><span>Not specified</span>
           </div>`;

        indicator.innerHTML = `
        <div id="rf-drag-header" style="display: flex; align-items: center; justify-content: space-between; cursor: grab; padding-bottom: 7px; border-bottom: 1px solid #F0EEE9; margin-bottom: 8px;">
            <div style="display: flex; align-items: center; gap: 6px;">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" style="flex-shrink: 0;">
                    <path d="M12 2L14.4 9.6L22 12L14.4 14.4L12 22L9.6 14.4L2 12L9.6 9.6L12 2Z" fill="#D97757"/>
                </svg>
                <span style="font-size: 12.5px; font-weight: 600; color: #1C1B18; letter-spacing: -0.2px;">Job Detected!</span>
            </div>
            <div style="display: flex; align-items: center; gap: 4px;">
                <span title="Drag to move" style="display: flex; align-items: center; opacity: 0.45; cursor: grab; padding: 2px;">
                    <svg width="10" height="12" viewBox="0 0 10 12" fill="#636159">
                        <circle cx="2.5" cy="2" r="1.5"/><circle cx="7.5" cy="2" r="1.5"/>
                        <circle cx="2.5" cy="6" r="1.5"/><circle cx="7.5" cy="6" r="1.5"/>
                        <circle cx="2.5" cy="10" r="1.5"/><circle cx="7.5" cy="10" r="1.5"/>
                    </svg>
                </span>
                <button id="rf-close-btn" title="Dismiss" style="background: transparent; border: none; color: #8C897E; cursor: pointer; font-size: 14px; line-height: 1; padding: 2px 4px; border-radius: 4px; display: flex; align-items: center; justify-content: center; transition: all 0.15s ease;">✕</button>
            </div>
        </div>
        <div style="margin-bottom: 9px; line-height: 1.3;">
            ${subTextBadge}
        </div>
        <button id="rf-mark-applied-btn" style="width: 100%; padding: 7px 12px; background: #D97757; color: #FFFFFF; border-radius: 7px; border: none; cursor: pointer; font-size: 11.5px; font-weight: 600; display: flex; align-items: center; justify-content: center; gap: 6px; box-shadow: 0 2px 6px rgba(217, 119, 87, 0.25); transition: all 0.15s ease; font-family: inherit;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"/>
            </svg>
            <span>Mark as Applied</span>
        </button>
    `;

        // Position: check if user previously moved the indicator
        const hasSavedPos = window.__rf_indicator_pos && typeof window.__rf_indicator_pos.left === 'number';
        const initLeftStyle = hasSavedPos ? `left: ${window.__rf_indicator_pos.left}px;` : '';
        const initTopStyle = hasSavedPos ? `top: ${window.__rf_indicator_pos.top}px;` : 'top: 20px;';
        const initRightStyle = hasSavedPos ? 'right: auto;' : 'right: 20px;';

        indicator.style.cssText = `
        position: fixed;
        ${initTopStyle}
        ${initRightStyle}
        ${initLeftStyle}
        background: rgba(255, 255, 255, 0.98);
        color: #1C1B18;
        border: 1px solid #E5E2DC;
        padding: 12px 14px;
        border-radius: 12px;
        cursor: pointer;
        z-index: 2147483646;
        box-shadow: 0 4px 14px rgba(28, 27, 24, 0.12);
        transition: box-shadow 0.2s ease, border-color 0.2s ease, opacity 0.15s ease, transform 0.15s ease;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Inter', sans-serif;
        min-width: 210px;
        max-width: 250px;
        box-sizing: border-box;
        user-select: none;
    `;

        // Card hover aesthetic
        indicator.addEventListener('mouseenter', () => {
            if (!isDragging) {
                indicator.style.boxShadow = '0 12px 28px rgba(28, 27, 24, 0.16), 0 3px 8px rgba(28, 27, 24, 0.06)';
                indicator.style.borderColor = '#D97757';
            }
        });

        indicator.addEventListener('mouseleave', () => {
            if (!isDragging) {
                indicator.style.boxShadow = '0 8px 24px rgba(28, 27, 24, 0.12), 0 2px 6px rgba(28, 27, 24, 0.04)';
                indicator.style.borderColor = '#E5E2DC';
            }
        });

        // Close button interactions
        const closeBtn = indicator.querySelector('#rf-close-btn');
        if (closeBtn) {
            closeBtn.addEventListener('mouseenter', () => {
                closeBtn.style.color = '#1C1B18';
                closeBtn.style.background = '#F0EEE9';
            });
            closeBtn.addEventListener('mouseleave', () => {
                closeBtn.style.color = '#8C897E';
                closeBtn.style.background = 'transparent';
            });
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                indicator.style.opacity = '0';
                indicator.style.transform = 'scale(0.95)';
                setTimeout(() => indicator.remove(), 150);
            });
        }

        // Mark as Applied button interactions
        const markBtn = indicator.querySelector('#rf-mark-applied-btn');
        if (markBtn) {
            markBtn.addEventListener('mouseenter', () => {
                if (!markBtn.dataset.saved) {
                    markBtn.style.background = '#CC6B49';
                    markBtn.style.boxShadow = '0 3px 8px rgba(217, 119, 87, 0.35)';
                }
            });
            markBtn.addEventListener('mouseleave', () => {
                if (!markBtn.dataset.saved) {
                    markBtn.style.background = '#D97757';
                    markBtn.style.boxShadow = '0 2px 6px rgba(217, 119, 87, 0.25)';
                }
            });
            markBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!isExtensionContextValid()) {
                    console.warn('[Content] Extension context invalid, skipping');
                    return;
                }

                markBtn.dataset.saved = 'true';
                markBtn.innerHTML = `
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" class="spin">
                    <circle cx="12" cy="12" r="10" stroke-opacity="0.25"/>
                    <path d="M12 2a10 10 0 0 1 10 10"/>
                </svg>
                <span>Saving...</span>
            `;
                markBtn.style.background = '#FAF4EE';
                markBtn.style.color = '#D97757';
                markBtn.style.border = '1px solid #D97757';
                markBtn.style.boxShadow = 'none';

                safeSendMessage({
                    type: 'TRACK_MANUAL_APPLICATION',
                    payload: detectedJob
                });

                setTimeout(() => {
                    markBtn.innerHTML = `
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <polyline points="20 6 9 17 4 12"/>
                    </svg>
                    <span>Saved to Tracker!</span>
                `;
                    markBtn.style.background = '#EBF8F2';
                    markBtn.style.color = '#1B7F53';
                    markBtn.style.border = '1px solid rgba(27, 127, 83, 0.3)';
                }, 500);
            });
        }

        // ──────────────────────────────────────────────────────────────────────────
        // MOVABLE / DRAGGABLE IMPLEMENTATION (Fluid Mouse & Touch with Boundary Clamping)
        // ──────────────────────────────────────────────────────────────────────────
        let isDragging = false;
        let hasDragged = false;
        let startX = 0, startY = 0;
        let initialLeft = 0, initialTop = 0;

        const onMouseDown = (e) => {
            if (e.target.closest('#rf-mark-applied-btn') || e.target.closest('#rf-close-btn')) return;
            isDragging = true;
            hasDragged = false;
            startX = e.clientX;
            startY = e.clientY;

            const rect = indicator.getBoundingClientRect();
            initialLeft = rect.left;
            initialTop = rect.top;

            indicator.style.transition = 'none';
            indicator.style.cursor = 'grabbing';
            indicator.style.userSelect = 'none';

            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);
        };

        const onMouseMove = (e) => {
            if (!isDragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;

            if (Math.hypot(dx, dy) > 4) {
                hasDragged = true;
            }

            const rect = indicator.getBoundingClientRect();
            const maxLeft = Math.max(10, window.innerWidth - rect.width - 10);
            const maxTop = Math.max(10, window.innerHeight - rect.height - 10);

            const newLeft = Math.min(Math.max(10, initialLeft + dx), maxLeft);
            const newTop = Math.min(Math.max(10, initialTop + dy), maxTop);

            indicator.style.left = `${newLeft}px`;
            indicator.style.top = `${newTop}px`;
            indicator.style.right = 'auto';
            indicator.style.bottom = 'auto';

            // Remember user's custom position across dynamic SPA updates
            window.__rf_indicator_pos = { left: newLeft, top: newTop };
        };

        const onMouseUp = () => {
            if (!isDragging) return;
            isDragging = false;
            indicator.style.cursor = 'pointer';
            indicator.style.transition = 'box-shadow 0.2s ease, border-color 0.2s ease, opacity 0.15s ease, transform 0.15s ease';
            indicator.style.userSelect = '';
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onMouseUp);

            // Keep hasDragged flag active briefly to prevent triggering the card click handler
            setTimeout(() => {
                hasDragged = false;
            }, 50);
        };

        const onTouchStart = (e) => {
            if (e.target.closest('#rf-mark-applied-btn') || e.target.closest('#rf-close-btn')) return;
            if (!e.touches || e.touches.length === 0) return;
            isDragging = true;
            hasDragged = false;
            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;

            const rect = indicator.getBoundingClientRect();
            initialLeft = rect.left;
            initialTop = rect.top;

            indicator.style.transition = 'none';
            indicator.style.touchAction = 'none';
            window.addEventListener('touchmove', onTouchMove, { passive: true });
            window.addEventListener('touchend', onTouchEnd, { passive: true });
        };

        const onTouchMove = (e) => {
            if (!isDragging || !e.touches || e.touches.length === 0) return;
            const dx = e.touches[0].clientX - startX;
            const dy = e.touches[0].clientY - startY;

            if (Math.hypot(dx, dy) > 4) {
                hasDragged = true;
            }

            const rect = indicator.getBoundingClientRect();
            const maxLeft = Math.max(10, window.innerWidth - rect.width - 10);
            const maxTop = Math.max(10, window.innerHeight - rect.height - 10);

            const newLeft = Math.min(Math.max(10, initialLeft + dx), maxLeft);
            const newTop = Math.min(Math.max(10, initialTop + dy), maxTop);

            indicator.style.left = `${newLeft}px`;
            indicator.style.top = `${newTop}px`;
            indicator.style.right = 'auto';
            indicator.style.bottom = 'auto';

            window.__rf_indicator_pos = { left: newLeft, top: newTop };
        };

        const onTouchEnd = () => {
            if (!isDragging) return;
            isDragging = false;
            indicator.style.transition = 'box-shadow 0.2s ease, border-color 0.2s ease, opacity 0.15s ease, transform 0.15s ease';
            window.removeEventListener('touchmove', onTouchMove);
            window.removeEventListener('touchend', onTouchEnd);
            setTimeout(() => {
                hasDragged = false;
            }, 50);
        };

        indicator.addEventListener('mousedown', onMouseDown);
        indicator.addEventListener('touchstart', onTouchStart, { passive: true });

        // Card click: opens popup if not dragging or clicking buttons
        indicator.addEventListener('click', (e) => {
            if (hasDragged) {
                return;
            }
            if (e.target.closest('#rf-mark-applied-btn') || e.target.closest('#rf-close-btn')) {
                return;
            }
            if (!isExtensionContextValid()) {
                console.warn('[Content] Extension context invalid, skipping');
                return;
            }

            safeSendMessage({
                type: 'OPEN_POPUP',
                payload: detectedJob
            });
        });

        document.body.appendChild(indicator);
    }

    /**
     * Auto-detect job on any website using adaptive heuristics
     */
    function autoDetectJob() {
        // Check if this looks like a job posting page
        if (isJobPostingPage()) {
            console.log('Resume Fixer: Potential job posting detected, attempting extraction...');

            // Wait for page to fully load
            setTimeout(() => {
                const result = detectJobDescription();

                // Show the tracking button even if we only have partial data
                if (result.success || result.partialData) {
                    console.log('Resume Fixer: Job detected with confidence', result.confidence);

                    const payload = result.payload || result.partialData || {};
                    // Ensure detectedJob is updated so TRACK_MANUAL_APPLICATION has data
                    detectedJob = payload;

                    let experienceText = "Not specified";
                    if (payload && payload.description) {
                        experienceText = extractExperienceFromText(payload.description);
                    }

                    // Fallback 1: Check dedicated job details / description container if payload was partial
                    if (!experienceText || experienceText === "Not specified") {
                        const jobContainer = document.querySelector('#job-details, .jobs-description__content, .jobs-box__html-content, article, [class*="job-description"], [class*="jobDescription"]');
                        if (jobContainer && jobContainer.textContent) {
                            experienceText = extractExperienceFromText(jobContainer.textContent);
                        }
                    }

                    // Fallback 2: Check full body innerText (captures SPA dynamic renders)
                    if (!experienceText || experienceText === "Not specified") {
                        experienceText = extractExperienceFromText(document.body.innerText);
                    }

                    injectJobDetectionIndicator(experienceText);

                    // If experience was Not specified initially, schedule a retry after SPA content finishes rendering
                    if (!experienceText || experienceText === "Not specified") {
                        setTimeout(() => {
                            let retryExp = extractExperienceFromText(document.body.innerText);
                            if (retryExp && retryExp !== "Not specified") {
                                injectJobDetectionIndicator(retryExp);
                            }
                        }, 1500);
                    }

                    // Notify service worker
                    if (isExtensionContextValid()) {
                        safeSendMessage({
                            type: 'JOB_DETECTED',
                            payload: payload
                        });
                    }
                } else {
                    console.log('Resume Fixer: Job detection completely failed', result.confidence);
                }
            }, 2000);
        }
    }

    /**
     * Determine if the current page is likely a job posting
     */
    function isJobPostingPage() {
        const url = window.location.href.toLowerCase();
        const title = document.title.toLowerCase();
        const bodyText = document.body.textContent.toLowerCase();

        // URL-based indicators
        const jobUrlPatterns = [
            /\/job[s]?\//,
            /\/career[s]?\//,
            /\/position[s]?\//,
            /\/opening[s]?\//,
            /\/vacancy/,
            /\/hiring/,
            /job[-_]?id/,
            /position[-_]?id/,
            /test[-_]?form/
        ];

        const hasJobUrl = jobUrlPatterns.some(pattern => pattern.test(url));

        // Title-based indicators
        const jobTitleKeywords = [
            'job', 'career', 'position', 'opening', 'vacancy', 'hiring',
            'engineer', 'developer', 'manager', 'analyst', 'specialist', 'portal', 'apply'
        ];

        const hasJobTitle = jobTitleKeywords.some(keyword => title.includes(keyword));

        // Content-based indicators
        const jobContentKeywords = [
            'job description', 'responsibilities', 'requirements', 'qualifications',
            'apply now', 'submit application', 'years of experience', 'bachelor',
            'skills required', 'we are looking for', 'join our team', 'personal information'
        ];

        let contentKeywordCount = 0;
        jobContentKeywords.forEach(keyword => {
            if (bodyText.includes(keyword)) {
                contentKeywordCount++;
            }
        });

        // Domain-based indicators (known job sites)
        const knownJobSites = [
            'linkedin.com', 'indeed.com', 'glassdoor.com', 'monster.com',
            'ziprecruiter.com', 'careerbuilder.com', 'dice.com', 'simplyhired.com',
            'jobvite.com', 'greenhouse.io', 'lever.co', 'workday.com',
            'bamboohr.com', 'smartrecruiters.com', 'icims.com'
        ];

        const currentDomain = window.location.hostname.toLowerCase();
        const isKnownJobSite = knownJobSites.some(site => currentDomain.includes(site));

        // Scoring system
        let score = 0;
        if (hasJobUrl) score += 30;
        if (hasJobTitle) score += 20;
        if (contentKeywordCount >= 3) score += 25;
        if (contentKeywordCount >= 5) score += 15; // Additional bonus
        if (isKnownJobSite) score += 20;

        // Additional checks for job posting structure
        const hasJobStructure = checkJobPostingStructure();
        if (hasJobStructure) score += 20;

        console.log('Resume Fixer: Job page detection score:', score);
        return score >= 25; // Threshold for considering it a job posting
    }

    /**
     * Check if the page has typical job posting structure
     */
    function checkJobPostingStructure() {
        // Look for common job posting elements
        const structureIndicators = [
            // Headings that suggest job sections
            'h1, h2, h3, h4, h5, h6',
            // Form elements for applications
            'form[action*="apply"], form[action*="submit"]',
            // Buttons for applying
            'button[class*="apply"], a[class*="apply"], input[value*="apply"]'
        ];

        let structureScore = 0;

        // Check for job-related headings
        const headings = document.querySelectorAll('h1, h2, h3, h4, h5, h6');
        headings.forEach(heading => {
            const headingText = heading.textContent.toLowerCase();
            const hasJobHeading = JD_EXTRACTION_CONFIG.sectionPatterns.some(pattern =>
                pattern.test(headingText)
            );
            if (hasJobHeading) {
                structureScore += 10;
            }
        });

        // Check for application forms or buttons
        const applyElements = document.querySelectorAll(
            'button, a, input[type="submit"], input[type="button"]'
        );

        applyElements.forEach(el => {
            const text = el.textContent.toLowerCase();
            const applyKeywords = ['apply', 'submit application', 'apply now', 'quick apply', 'submit'];
            if (applyKeywords.some(keyword => text.includes(keyword))) {
                structureScore += 15;
            }
        });

        return structureScore >= 10;
    }

    // Add debugging and validation functions
    window.resumeFixerDebug = {
        /**
         * Test the adaptive extraction on the current page
         */
        testExtraction: function () {
            console.log('=== Resume Fixer Debug: Testing Adaptive Extraction ===');

            // Test job page detection
            const isJobPage = isJobPostingPage();
            console.log('Is job posting page:', isJobPage);

            // Test extraction
            const result = detectJobDescription();
            console.log('Extraction result:', result);

            if (result.success) {
                console.log('✅ Extraction successful!');
                console.log('Job Title:', result.payload.jobTitle);
                console.log('Company:', result.payload.company);
                console.log('Location:', result.payload.location);
                console.log('Description length:', result.payload.description.length);
                console.log('Skills found:', result.payload.skills.length);
                console.log('Requirements found:', result.payload.requirements.length);
            } else {
                console.log('❌ Extraction failed');
                if (result.partialData) {
                    console.log('Partial data:', result.partialData);
                }
            }

            return result;
        },

        /**
         * Get extraction candidates for debugging
         */
        getCandidates: function () {
            console.log('=== Resume Fixer Debug: Extraction Candidates ===');

            // Test title extraction
            console.log('Title candidates:');
            const titleCandidates = this.getTitleCandidates();
            titleCandidates.forEach((candidate, index) => {
                console.log(`${index + 1}. "${candidate.text}" (score: ${candidate.score})`);
            });

            // Test description extraction
            console.log('\nDescription candidates:');
            const descCandidates = this.getDescriptionCandidates();
            descCandidates.slice(0, 3).forEach((candidate, index) => {
                console.log(`${index + 1}. Length: ${candidate.text.length}, Score: ${candidate.score}`);
                console.log(`   Preview: "${candidate.text.substring(0, 100)}..."`);
            });

            return { titleCandidates, descCandidates };
        },

        getTitleCandidates: function () {
            const candidates = [];

            // Get h1 elements
            const h1Elements = document.querySelectorAll('h1');
            h1Elements.forEach(el => {
                const text = el.textContent.trim();
                if (text.length > 5 && text.length < 100) {
                    candidates.push({
                        text: text,
                        score: calculateTitleScore(text, el),
                        element: el
                    });
                }
            });

            return candidates.sort((a, b) => b.score - a.score);
        },

        getDescriptionCandidates: function () {
            const candidates = [];

            // Find large text blocks
            const textBlocks = findLargeTextBlocks();
            textBlocks.forEach(block => {
                if (block.text.length >= JD_EXTRACTION_CONFIG.minDescriptionLength) {
                    candidates.push({
                        text: block.text,
                        score: calculateDescriptionScore(block.text, block.element),
                        element: block.element
                    });
                }
            });

            return candidates.sort((a, b) => b.score - a.score);
        }
    };

    // Add console command for easy testing
    console.log('Resume Fixer: Debug tools available at window.resumeFixerDebug');
    console.log('Try: resumeFixerDebug.testExtraction() or resumeFixerDebug.getCandidates()');

    // Run auto-detection on page load
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', autoDetectJob);
    } else {
        autoDetectJob();
    }

    // Re-run detection on URL changes (for SPAs)
    let lastUrl = location.href;
    new MutationObserver(() => {
        const currentUrl = location.href;
        if (currentUrl !== lastUrl) {
            lastUrl = currentUrl;
            autoDetectJob();
            // Note: Button is initialized once at startup and persists across URL changes
            // No need to re-inject on URL changes
        }
    }).observe(document, { subtree: true, childList: true });

    /**
     * ============================================================================
     * Autofill Content Script Implementation
     * ============================================================================
     */

    const FIELD_MAP = {
        full_name: ['\\bfull\\s*name\\b', '^name$', 'complete\\s*name', 'applicant\\s*name', 'your\\s*name', 'legal\\s*name'],
        first_name: ['\\bfirst\\s*name\\b', '^fname$', 'given\\s*name', 'forename'],
        last_name: ['\\blast\\s*name\\b', '^lname$', 'surname', 'family\\s*name'],
        confirm_email: ['confirm.*(?:your\\s*)?email', 'verify.*email', 're-?enter.*email'],
        email: ['email', 'e\\.?mail', 'email\\s*address'],
        country_code: ['country\\s*code', 'dial\\s*code', 'phone\\s*prefix', 'isd\\s*code', '\\bisd\\b', 'calling\\s*code'],
        phone: ['phone', 'mobile', 'telephone', 'cell', 'contact\\s*no', 'ph\\.?no', 'contact\\s*number', 'phone\\s*number'],
        gender: ['\\bgender\\b', '\\bsex\\b'],
        address_line2: ['address\\s*line\\s*2', 'apartment', 'suite', 'apt', 'unit', 'flat', 'building'],
        street_address: ['street\\s*address', 'address\\s*line\\s*1', 'address\\s*1', 'residential\\s*address', '\\baddress\\b'],
        city: ['city', 'town', 'location', 'residing\\s*city'],
        state: ['\\bstate\\b', 'province', 'region'],
        zip: ['zip', 'postal', 'pin\\s*code', 'pincode', 'zipcode'],
        country: ['country', 'nation'],
        linkedin: ['linkedin', 'linked\\.?in', 'profile\\s*url'],
        github: ['github', 'git-hub', 'git\\s*repo'],
        portfolio: ['portfolio', 'website', 'homepage', 'personal\\s*(?:site|page|web)'],
        years_of_experience: ['years?\\s*of?\\s*(?:work\\s*)?experience', 'yoe', 'experience\\s*years'],
        current_title: ['current\\s*(?:job\\s*)?title', 'current\\s*role', 'designation', 'job\\s*title'],
        current_company: ['current\\s*company', 'current\\s*employer', 'company\\s*name', 'organization'],
        notice_period: ['notice\\s*period', 'availability', 'how\\s*soon\\s*can\\s*you\\s*join'],
        earliest_date: ['earliest\\s*(?:start\\s*)?date', 'joining\\s*date', 'start\\s*date', 'when\\s*can\\s*you\\s*start'],
        ex_employee: ['ex[- ]employee', 'former\\s*employee', 'previously\\s*worked', 'ever\\s*worked'],
        work_authorization: ['authorized\\s*to\\s*work', 'legal.*work', 'eligib', 'eligible\\s*to\\s*work']
    };

    function detectFieldType(input) {
        const cleanLabel = getCleanLabel(input) || '';
        const signals = [
            cleanLabel,
            input.name,
            input.id,
            input.placeholder,
            input.getAttribute('aria-label'),
            input.getAttribute('autocomplete'),
            input.getAttribute('data-qa'),
            input.getAttribute('data-automation-id'),
            input.closest('label')?.textContent,
            document.querySelector(`label[for="${input.id}"]`)?.textContent,
        ].filter(Boolean).join(' ').toLowerCase();

        for (const [fieldType, patterns] of Object.entries(FIELD_MAP)) {
            if (patterns.some(p => new RegExp(p, 'i').test(signals))) {
                return fieldType;
            }
        }
        return null;
    }

    function fillField(input, value) {
        if (!value) return false;
        // CRITICAL: Under no circumstances should an already filled field be modified, cleared, or overwritten.
        if (isElementAlreadyFilled(input)) return false;

        input.focus();

        // For React/Vue/Angular-controlled inputs, use the prototype property descriptor
        let prototype = HTMLInputElement.prototype;
        if (input.tagName === 'TEXTAREA') {
            prototype = HTMLTextAreaElement.prototype;
        } else if (input.tagName === 'SELECT') {
            prototype = HTMLSelectElement.prototype;
            if (input.options && input.options.length > 0) {
                let matchedIndex = -1;
                const target = String(value).trim().toLowerCase();
                // 1. Exact match on value or text
                for (let i = 0; i < input.options.length; i++) {
                    const opt = input.options[i];
                    if (opt.value.trim().toLowerCase() === target || opt.text.trim().toLowerCase() === target) {
                        matchedIndex = i;
                        break;
                    }
                }
                // 2. Gender specific: prevent 'male' matching 'female'
                if (matchedIndex === -1 && (target === 'male' || target === 'm')) {
                    for (let i = 0; i < input.options.length; i++) {
                        const t = input.options[i].text.trim().toLowerCase();
                        if (t === 'male' || (t.startsWith('male') && !t.includes('female'))) {
                            matchedIndex = i;
                            break;
                        }
                    }
                } else if (matchedIndex === -1 && (target === 'female' || target === 'f')) {
                    for (let i = 0; i < input.options.length; i++) {
                        const t = input.options[i].text.trim().toLowerCase();
                        if (t === 'female' || t.startsWith('female')) {
                            matchedIndex = i;
                            break;
                        }
                    }
                }
                // 3. Country code matching (e.g. "+91" or "91")
                if (matchedIndex === -1 && /^\+?\d{1,4}$/.test(target)) {
                    const numOnly = target.replace(/\D/g, '');
                    for (let i = 0; i < input.options.length; i++) {
                        const opt = input.options[i];
                        if (opt.value.includes(numOnly) || opt.text.includes(numOnly) || opt.text.includes(`+${numOnly}`)) {
                            matchedIndex = i;
                            break;
                        }
                    }
                }
                // 4. Substring fallback (ignoring placeholder options)
                if (matchedIndex === -1) {
                    for (let i = 0; i < input.options.length; i++) {
                        const opt = input.options[i];
                        const t = opt.text.trim().toLowerCase();
                        const v = opt.value.trim().toLowerCase();
                        if (!v && /^(select|choose|pick|none|\-\-)/i.test(t)) continue;
                        if (t.includes(target) || v.includes(target)) {
                            matchedIndex = i;
                            break;
                        }
                    }
                }
                if (matchedIndex !== -1) {
                    input.selectedIndex = matchedIndex;
                    value = input.options[matchedIndex].value;
                }
            }
        } else if (input.type === 'radio') {
            input.checked = true;
            input.dispatchEvent(new Event('click', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
            animateFilledField(input);
            return true;
        } else if (input.type === 'checkbox') {
            const shouldCheck = typeof value === 'boolean' ? value : ['yes', 'true', '1', 'agree'].includes(String(value).trim().toLowerCase());
            input.checked = shouldCheck;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            input.dispatchEvent(new Event('click', { bubbles: true }));
            animateFilledField(input);
            return true;
        }

        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
        if (descriptor && descriptor.set) {
            descriptor.set.call(input, value);
        } else {
            input.value = value;
        }

        // Trigger all the events React/Angular/Vue listen to
        ['input', 'change', 'blur'].forEach(eventType => {
            input.dispatchEvent(new Event(eventType, { bubbles: true }));
        });

        animateFilledField(input);
        input.blur();
        return true;
    }

    function performAutofill(profile) {
        if (!profile || typeof profile !== 'object') {
            console.error('[Content] Invalid profile data:', profile);
            return { success: false, filledCount: 0, missedFields: [] };
        }

        console.log('[Content] 🔄 Starting autofill with profile:', {
            hasFullName: !!profile.full_name,
            hasEmail: !!profile.email,
            fieldCount: Object.keys(profile).length,
            hasCustomFields: Array.isArray(profile.custom_fields) && profile.custom_fields.length > 0
        });

        let filledCount = 0;
        const missedFields = [];

        // Strategy 1: Traditional HTML inputs & Web Component fields
        console.log('[Content] 📝 Filling form fields with deep accessibility traversal...');
        const QEEClass = (typeof window !== 'undefined' && window.QuestionExtractionEngine) || (typeof QuestionExtractionEngine !== 'undefined' ? QuestionExtractionEngine : null);
        const qee = QEEClass ? new QEEClass() : null;
        const rawInputs = qee && typeof qee.collectElementsDeep === 'function'
            ? qee.collectElementsDeep(document, 'input, textarea, select, [contenteditable="true"]')
            : Array.from(document.querySelectorAll('input, textarea, select'));

        // Filter out buttons, submits, image, hidden, search, disabled, and captcha fields
        const inputs = rawInputs.filter(input => {
            if (input.type === 'hidden' || input.type === 'submit' || input.type === 'button' ||
                input.type === 'image' || input.type === 'search' || input.disabled) {
                return false;
            }
            // Exclude captcha fields completely
            if (input.name && /captcha|recaptcha|turnstile/i.test(input.name)) return false;
            if (input.id && /captcha|recaptcha|turnstile/i.test(input.id)) return false;
            if (input.closest && input.closest('.h-captcha, .g-recaptcha, [data-sitekey], .cf-turnstile')) return false;
            return true;
        });

        // Sort sequentially in strict visual top-to-bottom, left-to-right reading order
        inputs.sort((a, b) => {
            const rectA = a.getBoundingClientRect ? a.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, left: 0 };
            if (Math.abs(rectA.top - rectB.top) > 5) {
                return rectA.top - rectB.top;
            }
            return rectA.left - rectB.left;
        });

        let traditionalCount = 0;

        inputs.forEach((input, index) => {
            // CRITICAL: If the field is already filled, NEVER touch, modify, or overwrite it!
            if (isElementAlreadyFilled(input)) {
                console.log(`[Content] ⏭️ Skipping already-filled field '${input.name || input.id || input.tagName}'`);
                return;
            }

            const fieldType = detectFieldType(input);
            let valueToFill = null;

            // 1. Check standard fields
            if (fieldType) {
                if (fieldType === 'confirm_email') {
                    valueToFill = profile.email || profile.confirm_email;
                } else if (profile[fieldType]) {
                    valueToFill = profile[fieldType];
                }
            }

            // 2. Check custom fields if not filled
            if (!valueToFill && profile.custom_fields && Array.isArray(profile.custom_fields)) {
                const contextText = getFieldContext(input);
                const matchedCustom = profile.custom_fields.find(field => {
                    const cleanKey = field.key.trim().toLowerCase();
                    return cleanKey && contextText.toLowerCase().includes(cleanKey);
                });
                if (matchedCustom) {
                    valueToFill = matchedCustom.value;
                }
            }

            // 3. Consult PersonalAgentBrain for intelligent reasoning (dates, ex-employee, country code, gender)
            const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
            if (BrainClass) {
                try {
                    if (!window.__personalAgentBrain) {
                        window.__personalAgentBrain = new BrainClass();
                        window.__personalAgentBrain.init();
                    }
                    if (profile) Object.assign(window.__personalAgentBrain.profile, profile);

                    const label = getCleanLabel(input) || input.name || input.id;
                    if (!valueToFill) {
                        valueToFill = window.__personalAgentBrain.getDeterministicValue(label, fieldType, {
                            type: input.type || input.tagName.toLowerCase(),
                            placeholder: input.placeholder || '',
                            name: input.name || '',
                            id: input.id || ''
                        });
                    }

                    // If select dropdown, use matchOption
                    if (input.tagName === 'SELECT' && input.options && input.options.length > 0) {
                        const optList = Array.from(input.options).map(o => ({ label: o.text.trim(), value: o.value }));
                        const matchedOpt = window.__personalAgentBrain.matchOption(
                            { label, options: optList, semanticIntent: { intent: fieldType } },
                            { company: (typeof detectedJob !== 'undefined' && detectedJob?.company) || '' }
                        );
                        if (matchedOpt) valueToFill = matchedOpt;
                    }
                } catch (e) {
                    console.warn('[Content] Brain resolution fallback in performAutofill:', e);
                }
            }

            // 4. Country Code Validation (NEVER fill 10-digit phone into country code field)
            if (fieldType === 'country_code' && valueToFill) {
                const strVal = String(valueToFill).trim();
                if (strVal.length > 4) {
                    valueToFill = strVal.startsWith('+91') || strVal.startsWith('91') ? '+91' : '+91';
                }
            }

            // 5. Clean phone number if separate country code field is present
            if (fieldType === 'phone' && valueToFill) {
                const hasSeparateCountryCode = Array.from(inputs).some(i => detectFieldType(i) === 'country_code');
                if (hasSeparateCountryCode) {
                    valueToFill = String(valueToFill).replace(/^\+91[\s-]?|^91[\s-]?|^\+1[\s-]?/, '').replace(/\D/g, '');
                }
            }

            // Fill field if match found and it is not already filled
            if (valueToFill && !isElementAlreadyFilled(input)) {
                const filled = fillField(input, valueToFill);
                if (filled) {
                    filledCount++;
                    traditionalCount++;
                }
            } else if (!valueToFill) {
                // Track unfilled/missed fields
                if (!isElementAlreadyFilled(input) && (input.tagName === 'TEXTAREA' || input.tagName === 'SELECT' ||
                    ['text', 'email', 'tel', 'url', 'number'].includes(input.type))) {
                    const label = getCleanLabel(input);
                    if (label && !missedFields.includes(label)) {
                        missedFields.push(label);
                    }
                }
            }
        });

        console.log(`[Content] ✅ Traditional forms: ${traditionalCount} fields filled out of ${inputs.length}`);

        // Strategy 2: Google Forms (iframe-based form fields) - now async with retry logic
        console.log('[Content] 📋 Starting Google Forms autofill (async)...');

        // Return a promise that handles both traditional and Google Forms
        return fillGoogleFormFieldsAsync(profile, missedFields).then((googleFormCount) => {
            filledCount += googleFormCount;
            console.log(`[Content] ✅ Google Forms: ${googleFormCount} fields filled`);
            console.log(`[Content] 🏁 Autofill complete: Total ${filledCount} fields filled, ${missedFields.length} fields missed`);

            return { success: true, filledCount, missedFields };
        }).catch((error) => {
            console.error('[Content] Error during Google Forms autofill:', error);
            console.log(`[Content] 🏁 Autofill complete (partial): Total ${filledCount} fields filled, ${missedFields.length} fields missed`);

            return { success: true, filledCount, missedFields };
        });
    }

    /**
     * Async wrapper for Google Forms autofill
     */
    function fillGoogleFormFieldsAsync(profile, missedFields) {
        return new Promise(async (resolve) => {
            try {
                const googleFormCount = await performGoogleFormAutofill(profile, missedFields);
                resolve(googleFormCount || 0);
            } catch (error) {
                console.error('[Content] Error in fillGoogleFormFieldsAsync:', error);
                resolve(0);
            }
        });
    }

    /**
     * Fill Google Forms fields - ENTERPRISE VERSION
     * Handles:
     * - Lazy-loaded form questions
     * - React-controlled inputs
     * - Dynamic field detection
     * - All field types (text, textarea, select, radio, checkbox, date, etc.)
     * - Visible label matching instead of dynamic IDs
     * - Retry mechanism when new fields appear
     */
    function fillGoogleFormFields(profile, missedFields) {
        let filledCount = 0;
        const startTime = Date.now();
        const maxRetries = 5;
        let retryCount = 0;

        try {
            console.log('[Content] ⭐ Starting Google Forms autofill (ENTERPRISE)...');

            // Wait for Google Form to be fully rendered
            return waitForGoogleFormReady().then(() => {
                return performGoogleFormAutofill(profile, missedFields);
            }).catch(error => {
                console.error('[Content] ❌ Google Forms autofill error:', error);
                return 0;
            });

        } catch (error) {
            console.error('[Content] ❌ Error initializing Google Forms autofill:', error);
            return filledCount;
        }
    }

    /**
     * Wait for Google Form to be fully loaded and ready
     */
    async function waitForGoogleFormReady() {
        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                console.log('[Content] ⚠️ Google Forms timeout - proceeding anyway');
                resolve();
            }, 5000);

            // Check if form is already ready
            const isFormReady = () => {
                const formContainer = document.querySelector('[role="form"]') ||
                    document.querySelector('form[method="POST"][action*="formResponse"]') ||
                    document.querySelector('[data-form-id]');
                return !!formContainer;
            };

            if (isFormReady()) {
                clearTimeout(timeout);
                console.log('[Content] ✅ Google Form detected and ready');
                resolve();
                return;
            }

            // Wait for form to appear
            const observer = new MutationObserver(() => {
                if (isFormReady()) {
                    observer.disconnect();
                    clearTimeout(timeout);
                    console.log('[Content] ✅ Google Form loaded (via MutationObserver)');
                    resolve();
                }
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: false
            });
        });
    }

    /**
     * Perform the actual autofill with retry logic for lazy-loaded fields
     */
    async function performGoogleFormAutofill(profile, missedFields, retryCount = 0) {
        let filledCount = 0;
        const maxRetries = 5;
        const retryDelay = 1000; // 1 second between retries

        console.log(`[Content] 🔄 Google Forms autofill attempt ${retryCount + 1}/${maxRetries + 1}`);

        // Detect if this is actually a Google Form
        const isGoogleForm = document.querySelector('form[method="POST"][action*="formResponse"]') ||
            document.querySelector('[role="form"]') ||
            window.location.href.includes('docs.google.com/forms') ||
            document.querySelector('[data-spreadsheet-id]');

        if (!isGoogleForm) {
            console.log('[Content] ℹ️ Not a Google Form, skipping');
            return 0;
        }

        // Get all visible form fields using multiple detection strategies
        const fieldsToFill = detectAllGoogleFormFields();
        console.log(`[Content] 🔍 Detected ${fieldsToFill.length} form fields`);

        const initialFieldCount = fieldsToFill.length;

        // Fill each detected field
        for (const field of fieldsToFill) {
            const result = fillGoogleFormField(field, profile, missedFields);
            if (result.filled) {
                filledCount++;
            }
        }

        console.log(`[Content] ✅ Filled ${filledCount} fields on this pass`);

        // Wait a moment and check if new fields appeared (lazy loading)
        if (retryCount < maxRetries) {
            await delay(retryDelay);

            const newFieldsCount = detectAllGoogleFormFields().length;
            if (newFieldsCount > initialFieldCount) {
                console.log(`[Content] 🔄 New fields detected (${initialFieldCount} → ${newFieldsCount}), retrying...`);
                const additionalFilled = await performGoogleFormAutofill(profile, missedFields, retryCount + 1);
                filledCount += additionalFilled;
            }
        }

        return filledCount;
    }

    /**
     * Detect all Google Form fields using multiple strategies
     */
    function detectAllGoogleFormFields() {
        const fields = [];
        const seen = new Set();

        // Strategy 1: Traditional input/textarea/select elements
        console.log('[Content] 🔍 Strategy 1: HTML form elements');
        const htmlElements = document.querySelectorAll('input:not([type="hidden"]):not([type="submit"]):not([type="button"]), textarea, select');
        htmlElements.forEach(element => {
            if (!seen.has(element) && isElementVisible(element) && !element.disabled) {
                fields.push({
                    type: 'html',
                    element: element,
                    label: extractVisibleLabel(element),
                    ariaLabel: element.getAttribute('aria-label'),
                    placeholder: element.getAttribute('placeholder')
                });
                seen.add(element);
            }
        });
        console.log(`[Content] Found ${htmlElements.length} HTML elements`);

        // Strategy 2: Google Forms specific divs with data attributes
        console.log('[Content] 🔍 Strategy 2: Google Forms data attributes');
        const dataElements = document.querySelectorAll('[data-value], [data-spreadsheet-id], [jsaction*="setValue"]');
        dataElements.forEach(element => {
            if (!seen.has(element) && isElementVisible(element)) {
                fields.push({
                    type: 'data-attr',
                    element: element,
                    label: extractVisibleLabel(element),
                    ariaLabel: element.getAttribute('aria-label')
                });
                seen.add(element);
            }
        });
        console.log(`[Content] Found ${dataElements.length} data-attribute elements`);

        // Strategy 3: Contenteditable divs (text inputs in Google Forms)
        console.log('[Content] 🔍 Strategy 3: Contenteditable divs');
        const editableDivs = document.querySelectorAll('[contenteditable="true"]');
        editableDivs.forEach(div => {
            if (!seen.has(div) && isElementVisible(div)) {
                fields.push({
                    type: 'contenteditable',
                    element: div,
                    label: extractVisibleLabel(div),
                    ariaLabel: div.getAttribute('aria-label')
                });
                seen.add(div);
            }
        });
        console.log(`[Content] Found ${editableDivs.length} contenteditable divs`);

        // Strategy 4: Role-based elements (radio buttons, checkboxes, etc.)
        console.log('[Content] 🔍 Strategy 4: Role-based elements');
        const roleElements = document.querySelectorAll('[role="radio"], [role="checkbox"], [role="option"]');
        roleElements.forEach(element => {
            if (!seen.has(element) && isElementVisible(element)) {
                fields.push({
                    type: 'role',
                    element: element,
                    label: extractVisibleLabel(element),
                    ariaLabel: element.getAttribute('aria-label')
                });
                seen.add(element);
            }
        });
        console.log(`[Content] Found ${roleElements.length} role-based elements`);

        // Strategy 5: Form question containers with embedded fields
        console.log('[Content] 🔍 Strategy 5: Form question containers');
        const questionContainers = document.querySelectorAll('[role="listitem"], [data-question-id], .freebirdFormviewerComponentsQuestionBaseRoot');
        questionContainers.forEach(container => {
            const input = container.querySelector('input, textarea, select, [contenteditable], [role="textbox"]');
            if (input && !seen.has(input) && isElementVisible(input) && !input.disabled) {
                fields.push({
                    type: 'container-input',
                    element: input,
                    label: extractVisibleLabel(container),
                    ariaLabel: input.getAttribute('aria-label') || container.getAttribute('aria-label')
                });
                seen.add(input);
            }
        });
        console.log(`[Content] Found ${questionContainers.length} question containers`);

        console.log(`[Content] Total unique fields detected: ${fields.length}`);

        // Sort in strict visual top-to-bottom, left-to-right reading sequence
        fields.sort((a, b) => {
            const rectA = a.element && a.element.getBoundingClientRect ? a.element.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = b.element && b.element.getBoundingClientRect ? b.element.getBoundingClientRect() : { top: 0, left: 0 };
            if (Math.abs(rectA.top - rectB.top) > 5) {
                return rectA.top - rectB.top;
            }
            return rectA.left - rectB.left;
        });

        return fields;
    }

    /**
     * Fill a single Google Form field
     */
    function fillGoogleFormField(fieldInfo, profile, missedFields) {
        try {
            const { element, type, label, ariaLabel } = fieldInfo;

            // CRITICAL: Skip already filled elements - NEVER overwrite user data
            if (isElementAlreadyFilled(element)) {
                console.log(`[Content] ⏭️ Skipping already filled field: "${label || ariaLabel || ''}"`);
                return { filled: false, skipped: true };
            }

            const visibleLabel = label || ariaLabel || element.innerText || element.textContent;

            console.log(`[Content] 📌 Processing field: "${visibleLabel}"`);

            // Detect field type from label
            const fieldType = detectGoogleFormFieldType(visibleLabel);

            // Get value to fill
            let valueToFill = null;
            let fieldMatchKey = null;

            if (fieldType && profile[fieldType]) {
                valueToFill = profile[fieldType];
                fieldMatchKey = fieldType;
                console.log(`[Content]   ✅ Matched standard field: ${fieldType}`);
            } else if (profile.custom_fields && Array.isArray(profile.custom_fields)) {
                // Check custom fields
                const matchedCustom = profile.custom_fields.find(field => {
                    const cleanKey = field.key.trim().toLowerCase();
                    const labelLower = visibleLabel.toLowerCase();
                    return cleanKey && (labelLower.includes(cleanKey) || cleanKey.includes(labelLower.split(' ')[0]));
                });
                if (matchedCustom) {
                    valueToFill = matchedCustom.value;
                    fieldMatchKey = matchedCustom.key;
                    console.log(`[Content]   ✅ Matched custom field: ${fieldMatchKey}`);
                }
            }

            // If no value found, track as missed field
            if (!valueToFill) {
                const cleanLabel = visibleLabel.trim().substring(0, 50);
                if (cleanLabel && !missedFields.includes(cleanLabel)) {
                    missedFields.push(cleanLabel);
                    console.log(`[Content]   ⚠️ No matching data, added to missed fields`);
                }
                return { filled: false };
            }

            // Fill the field based on its type
            return fillFieldByType(element, type, valueToFill);

        } catch (error) {
            console.error('[Content] Error filling field:', error);
            return { filled: false };
        }
    }

    /**
     * Fill field by its type
     */
    function fillFieldByType(element, fieldType, value) {
        try {
            if (fieldType === 'html') {
                return fillHtmlElement(element, value);
            } else if (fieldType === 'contenteditable') {
                return fillContenteditableDiv(element, value);
            } else if (fieldType === 'data-attr') {
                return fillDataAttributeElement(element, value);
            } else if (fieldType === 'role') {
                return fillRoleElement(element, value);
            } else if (fieldType === 'container-input') {
                return fillHtmlElement(element, value);
            }
            return { filled: false };
        } catch (error) {
            console.error('[Content] Error in fillFieldByType:', error);
            return { filled: false };
        }
    }

    /**
     * Fill standard HTML elements (input, textarea, select)
     */
    function fillHtmlElement(element, value) {
        try {
            if (!value) return { filled: false };

            const tagName = element.tagName.toLowerCase();

            if (tagName === 'select') {
                return fillSelect(element, value);
            } else if (tagName === 'textarea') {
                return fillTextarea(element, value);
            } else {
                const inputType = element.getAttribute('type') || 'text';

                if (inputType === 'checkbox' || inputType === 'radio') {
                    return fillCheckboxOrRadio(element, value);
                } else if (inputType === 'date') {
                    return fillDateInput(element, value);
                } else {
                    return fillInput(element, value);
                }
            }
        } catch (error) {
            console.error('[Content] Error filling HTML element:', error);
            return { filled: false };
        }
    }

    /**
     * Fill text input with React event support
     */
    function fillInput(element, value) {
        try {
            if (element.value === value) {
                return { filled: false };
            }

            element.focus();

            // Use property descriptor for React compatibility
            const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
            if (descriptor?.set) {
                descriptor.set.call(element, value);
            } else {
                element.value = value;
            }

            // Trigger all necessary events
            ['input', 'change', 'blur', 'keyup', 'keydown', 'keypress'].forEach(eventType => {
                element.dispatchEvent(new Event(eventType, { bubbles: true }));
            });

            animateFilledField(element);
            element.blur();

            console.log(`[Content]   ✅ Filled input`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling input:', error);
            return { filled: false };
        }
    }

    /**
     * Fill textarea with React event support
     */
    function fillTextarea(element, value) {
        try {
            if (element.value === value) {
                return { filled: false };
            }

            element.focus();

            const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
            if (descriptor?.set) {
                descriptor.set.call(element, value);
            } else {
                element.value = value;
            }

            ['input', 'change', 'blur'].forEach(eventType => {
                element.dispatchEvent(new Event(eventType, { bubbles: true }));
            });

            animateFilledField(element);
            element.blur();

            console.log(`[Content]   ✅ Filled textarea`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling textarea:', error);
            return { filled: false };
        }
    }

    /**
     * Fill select dropdown
     */
    function fillSelect(element, value) {
        try {
            if (!value) return { filled: false };
            if (isElementAlreadyFilled(element)) return { filled: false, skipped: true };

            const target = String(value).trim().toLowerCase();
            let matchedOption = null;

            // 1. Exact match on value or text
            matchedOption = Array.from(element.options).find(opt =>
                opt.value.trim().toLowerCase() === target || opt.text.trim().toLowerCase() === target
            );

            // 2. Gender specific: prevent 'male' matching 'female'
            if (!matchedOption && (target === 'male' || target === 'm')) {
                matchedOption = Array.from(element.options).find(opt => {
                    const t = opt.text.trim().toLowerCase();
                    return t === 'male' || (t.startsWith('male') && !t.includes('female'));
                });
            } else if (!matchedOption && (target === 'female' || target === 'f')) {
                matchedOption = Array.from(element.options).find(opt => {
                    const t = opt.text.trim().toLowerCase();
                    return t === 'female' || t.startsWith('female');
                });
            }

            // 3. Country code matching (e.g. "+91" or "91")
            if (!matchedOption && /^\+?\d{1,4}$/.test(target)) {
                const numOnly = target.replace(/\D/g, '');
                matchedOption = Array.from(element.options).find(opt =>
                    opt.value.includes(numOnly) || opt.text.includes(numOnly) || opt.text.includes(`+${numOnly}`)
                );
            }

            // 4. Substring fallback (ignoring placeholder options)
            if (!matchedOption) {
                matchedOption = Array.from(element.options).find(opt => {
                    const t = opt.text.trim().toLowerCase();
                    const v = opt.value.trim().toLowerCase();
                    if (!v && /^(select|choose|pick|none|\-\-)/i.test(t)) return false;
                    return t.includes(target) || v.includes(target);
                });
            }

            if (!matchedOption) {
                console.log(`[Content]   ⚠️ No matching option found for: ${value}`);
                return { filled: false };
            }

            element.value = matchedOption.value;
            const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
            if (descriptor?.set) {
                descriptor.set.call(element, matchedOption.value);
            }
            element.dispatchEvent(new Event('change', { bubbles: true }));
            element.dispatchEvent(new Event('input', { bubbles: true }));

            console.log(`[Content]   ✅ Filled select with: ${matchedOption.text}`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling select:', error);
            return { filled: false };
        }
    }

    /**
     * Fill checkbox or radio button
     */
    function fillCheckboxOrRadio(element, value) {
        try {
            if (isElementAlreadyFilled(element)) return { filled: false, skipped: true };

            const valStr = String(value).trim().toLowerCase();
            const label = (
                element.getAttribute('aria-label') ||
                element.closest('label')?.textContent ||
                element.nextElementSibling?.textContent ||
                element.previousElementSibling?.textContent ||
                element.value ||
                ''
            ).trim().toLowerCase();

            if (element.type === 'checkbox') {
                let shouldCheck = false;
                if (typeof value === 'boolean') {
                    shouldCheck = value;
                } else if (['true', 'yes', '1', 'agree'].includes(valStr)) {
                    shouldCheck = true;
                } else if (['false', 'no', '0', 'disagree'].includes(valStr)) {
                    shouldCheck = false;
                } else {
                    shouldCheck = label.includes(valStr) || valStr.includes(label);
                }
                element.checked = shouldCheck;
                element.dispatchEvent(new Event('change', { bubbles: true }));
                element.dispatchEvent(new Event('click', { bubbles: true }));
                return { filled: shouldCheck };
            } else if (element.type === 'radio') {
                // For radio button: ONLY check if this specific radio represents the desired answer!
                let matches = false;
                if (valStr === 'male' || valStr === 'm') {
                    matches = (label === 'male' || (label.startsWith('male') && !label.includes('female')));
                } else if (valStr === 'female' || valStr === 'f') {
                    matches = (label === 'female' || label.startsWith('female'));
                } else if (['yes', 'true', '1'].includes(valStr)) {
                    matches = (/^yes\b/i.test(label) || label === 'yes' || element.value.toLowerCase() === 'yes');
                } else if (['no', 'false', '0'].includes(valStr)) {
                    matches = (/^no\b/i.test(label) || label === 'no' || element.value.toLowerCase() === 'no');
                } else {
                    matches = (label === valStr || element.value.toLowerCase() === valStr || label.includes(valStr));
                }

                if (matches) {
                    element.checked = true;
                    element.dispatchEvent(new Event('click', { bubbles: true }));
                    element.dispatchEvent(new Event('change', { bubbles: true }));
                    console.log(`[Content]   ✅ Selected radio: ${label || element.value}`);
                    return { filled: true };
                }
                return { filled: false };
            }
            return { filled: false };
        } catch (error) {
            console.error('[Content] Error filling checkbox/radio:', error);
            return { filled: false };
        }
    }

    /**
     * Fill date input
     */
    function fillDateInput(element, value) {
        try {
            // Parse date - support multiple formats
            let dateValue = value;
            if (typeof value === 'string') {
                // Try to parse YYYY-MM-DD
                if (!value.match(/^\d{4}-\d{2}-\d{2}$/)) {
                    // Try to convert common formats
                    const date = new Date(value);
                    if (!isNaN(date.getTime())) {
                        dateValue = date.toISOString().split('T')[0];
                    }
                }
            }

            element.value = dateValue;
            element.dispatchEvent(new Event('change', { bubbles: true }));

            console.log(`[Content]   ✅ Filled date: ${dateValue}`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling date:', error);
            return { filled: false };
        }
    }

    /**
     * Fill contenteditable div
     */
    function fillContenteditableDiv(element, value) {
        try {
            if (element.textContent.trim()) {
                return { filled: false };
            }

            element.focus();
            element.textContent = value;

            ['input', 'change', 'blur'].forEach(eventType => {
                element.dispatchEvent(new Event(eventType, { bubbles: true }));
            });

            element.blur();

            console.log(`[Content]   ✅ Filled contenteditable div`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling contenteditable:', error);
            return { filled: false };
        }
    }

    /**
     * Fill data-attribute element
     */
    function fillDataAttributeElement(element, value) {
        try {
            // For Google Forms specific elements
            element.setAttribute('data-value', value);
            element.dispatchEvent(new Event('change', { bubbles: true }));

            console.log(`[Content]   ✅ Filled data-attribute element`);
            return { filled: true };
        } catch (error) {
            console.error('[Content] Error filling data-attribute element:', error);
            return { filled: false };
        }
    }

    /**
     * Fill role-based element (radio, checkbox, etc.)
     */
    function fillRoleElement(element, value) {
        try {
            const role = element.getAttribute('role');
            const label = element.getAttribute('aria-label') || element.innerText || '';

            if (role === 'radio' || role === 'checkbox') {
                const shouldSelect = label.toLowerCase().includes(value.toLowerCase());
                if (shouldSelect) {
                    element.click();
                    console.log(`[Content]   ✅ Clicked ${role}: ${label}`);
                    return { filled: true };
                }
            } else if (role === 'option') {
                if (label.toLowerCase().includes(value.toLowerCase())) {
                    element.click();
                    console.log(`[Content]   ✅ Clicked option: ${label}`);
                    return { filled: true };
                }
            }

            return { filled: false };
        } catch (error) {
            console.error('[Content] Error filling role element:', error);
            return { filled: false };
        }
    }

    /**
     * Extract visible label from element and its context
     */
    function extractVisibleLabel(element) {
        try {
            const labels = [];

            // Direct attributes
            if (element.getAttribute('aria-label')) {
                labels.push(element.getAttribute('aria-label'));
            }
            if (element.placeholder) {
                labels.push(element.placeholder);
            }
            if (element.title) {
                labels.push(element.title);
            }

            // Associated label
            if (element.id) {
                const label = document.querySelector(`label[for="${element.id}"]`);
                if (label) {
                    labels.push(label.textContent.trim());
                }
            }

            // Parent label
            const parentLabel = element.closest('label');
            if (parentLabel) {
                labels.push(parentLabel.textContent.trim());
            }

            // Nearby question text
            let parent = element.parentElement;
            for (let i = 0; i < 5 && parent; i++) {
                const text = parent.innerText || parent.textContent;
                if (text && text.length > 0 && text.length < 200) {
                    labels.push(text.trim());
                }
                parent = parent.parentElement;
            }

            return labels.filter(l => l && l.length > 0).join(' | ');
        } catch (error) {
            return '';
        }
    }

    /**
     * Check if element is visible
     */
    function isElementVisible(element) {
        try {
            if (element.offsetParent === null) return false;
            const style = window.getComputedStyle(element);
            return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
        } catch (error) {
            return true; // Assume visible if check fails
        }
    }

    /**
     * Utility delay function
     */
    function delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Detect field type from Google Forms aria-label
     */
    function detectGoogleFormFieldType(ariaLabel) {
        const lowerLabel = ariaLabel.toLowerCase();

        for (const [fieldType, patterns] of Object.entries(FIELD_MAP)) {
            if (patterns.some(p => new RegExp(p, 'i').test(lowerLabel))) {
                return fieldType;
            }
        }
        return null;
    }

    function getFieldContext(input) {
        let contextParts = [];

        if (input.id) {
            const label = document.querySelector(`label[for="${input.id}"]`);
            if (label) contextParts.push(label.textContent);
        }
        const parentLabel = input.closest('label');
        if (parentLabel) contextParts.push(parentLabel.textContent);

        if (input.placeholder) contextParts.push(input.placeholder);
        if (input.name) contextParts.push(input.name);
        if (input.id) contextParts.push(input.id);

        const ariaLabel = input.getAttribute('aria-label');
        if (ariaLabel) contextParts.push(ariaLabel);

        const ariaLabelledby = input.getAttribute('aria-labelledby');
        if (ariaLabelledby) {
            const labelledByEl = document.getElementById(ariaLabelledby);
            if (labelledByEl) contextParts.push(labelledByEl.textContent);
        }

        let sibling = input.previousSibling;
        while (sibling) {
            if (sibling.nodeType === Node.ELEMENT_NODE && (sibling.tagName === 'LABEL' || sibling.classList.contains('label'))) {
                contextParts.push(sibling.textContent);
                break;
            }
            if (sibling.nodeType === Node.TEXT_NODE && sibling.textContent.trim()) {
                contextParts.push(sibling.textContent);
                break;
            }
            sibling = sibling.previousSibling;
        }

        const parent = input.parentElement;
        if (parent) {
            const parentText = parent.innerText || parent.textContent;
            if (parentText) {
                const cleanText = parentText.split('\n')[0].trim();
                if (cleanText.length > 0 && cleanText.length < 100) {
                    contextParts.push(cleanText);
                }
            }
        }

        return contextParts.join(' ').toLowerCase();
    }

    function getCleanLabel(input) {
        if (!input) return null;

        // 1. Try QuestionExtractionEngine if available
        try {
            const QEEClass = (typeof window !== 'undefined' && window.QuestionExtractionEngine) || (typeof QuestionExtractionEngine !== 'undefined' ? QuestionExtractionEngine : null);
            if (QEEClass) {
                const qee = new QEEClass();
                const qText = qee.extractQuestionText(input);
                if (qText && qText.trim().length > 1) {
                    return cleanLabelText(qText);
                }
            }
        } catch (e) { }

        // 2. Standard label[for]
        if (input.id) {
            const label = document.querySelector(`label[for="${input.id}"]`);
            if (label && label.textContent.trim()) {
                return cleanLabelText(label.textContent);
            }
        }

        // 3. Wrapping label
        const parentLabel = input.closest('label');
        if (parentLabel && parentLabel.textContent.trim()) {
            return cleanLabelText(parentLabel.textContent);
        }

        // 4. Container label (SmartRecruiters, Ashby, Workday, etc.)
        const container = input.closest('.form-group, .field, [class*="field"], [class*="input"], [class*="form"], spl-input, custom-field') || input.parentElement;
        if (container) {
            const candLabel = container.querySelector('label, [class*="label"], [class*="title"], [data-qa*="label"]');
            if (candLabel && candLabel !== input && (typeof candLabel.contains === 'function' ? !candLabel.contains(input) : true) && candLabel.textContent.trim()) {
                return cleanLabelText(candLabel.textContent);
            }
        }

        // 5. Aria attributes
        if (input.getAttribute('aria-label')) {
            return cleanLabelText(input.getAttribute('aria-label'));
        }

        // 6. Placeholder
        if (input.placeholder) {
            return cleanLabelText(input.placeholder);
        }

        // 7. Input name or ID
        if (input.name) {
            return capitalizeName(input.name);
        }
        if (input.id) {
            return capitalizeName(input.id);
        }

        return null;
    }

    function cleanLabelText(text) {
        return text.replace(/[*:]/g, '').replace(/\s+/g, ' ').trim();
    }

    function capitalizeName(name) {
        return name
            .replace(/[-_]/g, ' ')
            .replace(/\b[a-z]/g, letter => letter.toUpperCase())
            .trim();
    }

    function animateFilledField(input) {
        input.classList.add('autofilled-field');

        if (!document.getElementById('autofill-animation-styles')) {
            const styles = document.createElement('style');
            styles.id = 'autofill-animation-styles';
            styles.innerHTML = `
            @keyframes autofill-flash {
                0% { background-color: rgba(76, 175, 80, 0.4); box-shadow: 0 0 8px rgba(76, 175, 80, 0.6); }
                100% { background-color: transparent; }
            }
            .autofilled-field {
                animation: autofill-flash 1.5s ease-out;
                border-color: #4caf50 !important;
            }
        `;
            document.head.appendChild(styles);
        }

        setTimeout(() => {
            input.classList.remove('autofilled-field');
        }, 1500);
    }

    /**
     * Unified Autofill Badge Management
     * These functions are kept for backward compatibility
     * All functionality is now handled by UnifiedAutofillButton
     */

    async function initAutofillBadge() {
        console.log('[Content] Badge initialization delegated to UnifiedAutofillButton');
        // Unified button will be initialized separately
        return;
    }

    function removeAutofillBadge() {
        // Remove old badge if it exists
        try {
            const oldBadge = document.getElementById('resume-fixer-autofill-widget');
            if (oldBadge) {
                oldBadge.remove();
            }
        } catch (e) {
            console.error('[Content] Error removing old badge:', e);
        }

        // Also hide unified button if it exists
        try {
            const unifiedBtn = document.getElementById('ats-unified-autofill-button');
            if (unifiedBtn) {
                unifiedBtn.classList.add('hidden');
            }
        } catch (e) {
            console.error('[Content] Error hiding unified button:', e);
        }
    }

    function injectAutofillBadge() {
        // Unified button is now injected by UnifiedAutofillButton
        // This function kept for backward compatibility
        console.log('[Content] Badge injection delegated to UnifiedAutofillButton');
    }

    // ============================================
    // UNIFIED BUTTON INITIALIZATION - SINGLE POINT
    // ============================================
    // Initialize UnifiedAutofillButton ONCE and ONLY ONCE
    // Uses synchronous initialization to ensure deterministic execution

    function initializeAutofillButton() {
        // Guard: Prevent multiple initialization attempts
        if (window.__autofillButtonInitialized) {
            console.log('[Content] ℹ️ Autofill button already initialized, skipping duplicate');
            return;
        }
        window.__autofillButtonInitialized = true;

        console.log('[Content] 🔍 Starting autofill button initialization...');

        // Wait for class to be available with retry logic
        let attempts = 0;
        const maxAttempts = 50; // 50 attempts * 100ms = 5 seconds

        function checkAndInitialize() {
            attempts++;

            // Verify UnifiedAutofillButton class is available
            if (typeof window.UnifiedAutofillButton === 'undefined') {
                if (attempts % 10 === 0) {
                    console.log(`[Content] ⏳ Still waiting for UnifiedAutofillButton (attempt ${attempts}/${maxAttempts})`);
                }

                if (attempts < maxAttempts) {
                    // Class not available yet, retry soon
                    setTimeout(checkAndInitialize, 100);
                    return;
                } else {
                    // Gave up after 5 seconds
                    console.error('[Content] ❌ FATAL: UnifiedAutofillButton class not found after 5 seconds');
                    console.error('[Content] ❌ Check: floatingButtonManager.js loads BEFORE content-script.js in manifest.json');
                    console.error('[Content] Available on window:', Object.keys(window).filter(k => k.includes('Button') || k.includes('Autofill')));
                    return;
                }
            }

            console.log('[Content] ✅ UnifiedAutofillButton class is available');
            createButton();
        }

        // Create button when DOM is ready
        function createButton() {
            try {
                if (window.__unifiedAutofillButtonInstance) {
                    console.log('[Content] ℹ️ Button instance already exists, skipping creation');
                    return;
                }

                console.log('[Content] 🔨 Creating new UnifiedAutofillButton instance...');

                // Create and initialize button
                const unifiedButton = new window.UnifiedAutofillButton();
                unifiedButton.init().catch((err) => {
                    console.error('[Content] ❌ Error initializing button:', err);
                });

                console.log('[Content] ✅ UnifiedAutofillButton initialized successfully');
            } catch (err) {
                console.error('[Content] ❌ Error creating UnifiedAutofillButton:', err);
                console.error('[Content] Stack:', err.stack);
            }
        }

        // Check class availability
        console.log('[Content] Checking if UnifiedAutofillButton is available...');
        console.log('[Content] typeof window.UnifiedAutofillButton:', typeof window.UnifiedAutofillButton);
        checkAndInitialize();
    }

    // Call at script load time - but ensure DOM is ready first
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initializeAutofillButton);
    } else {
        // DOM is already ready
        initializeAutofillButton();
    }

    // ============================================
    // SMART FOCUS AUTO-FILL (Zero-Bloat Lazy Local Pipeline)
    // ============================================
    function initSmartFocusAutofillController() {
        const OrchClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) ||
            (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
        if (!OrchClass) return null;

        let focusSettings = { globalMode: 'auto', siteOverrides: {} };
        let focusOrchestrator = null;
        let focusRunQueue = Promise.resolve();
        const elementCooldown = new WeakMap();
        const manualEditCooldown = new WeakMap();
        const inFlightElements = new WeakSet();
        let cachedPortal = { url: '', at: 0, info: null };

        const normalizeSettings = (raw) => OrchClass.normalizeFocusSettings(raw || {});

        const applySettings = (raw) => {
            focusSettings = normalizeSettings(raw);
            cachedPortal.at = 0;
        };

        const resolveFocusControl = (target) => {
            if (!target || typeof target !== 'object') return null;
            if (target.closest?.('#ats-unified-autofill-button, #ats-agent-ghost-overlay')) return null;
            const tag = String(target.tagName || '').toUpperCase();
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return target;
            const role = String(target.getAttribute?.('role') || '').toLowerCase();
            if (['combobox', 'textbox'].includes(role) || target.isContentEditable || target.getAttribute?.('contenteditable') === 'true') {
                return target;
            }
            const label = target.closest?.('label');
            if (label) {
                const forId = label.getAttribute?.('for');
                if (forId && document.getElementById) {
                    const bound = document.getElementById(forId);
                    if (bound) return bound;
                }
                const nested = label.querySelector?.('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), select, textarea');
                if (nested) return nested;
            }
            const comboWrap = target.closest?.('[role="combobox"], [role="textbox"]');
            if (comboWrap) return comboWrap;
            return null;
        };

        let _lastSyncedPortalUrl = '';
        const getPortalStatus = (targetEl = null) => {
            const href = (typeof window !== 'undefined' && window.location?.href) ? window.location.href : '';
            const now = Date.now();
            if (!targetEl && cachedPortal.url === href && cachedPortal.info && (now - cachedPortal.at < 800)) {
                return cachedPortal.info;
            }
            const info = OrchClass.detectJobApplicationPortal(document, window.location, targetEl);
            if (!targetEl || info.isJobPortal) {
                cachedPortal = { url: href, at: now, info };
            }
            if (info.isJobPortal && href && href !== _lastSyncedPortalUrl && (typeof window === 'undefined' || window.top === window)) {
                _lastSyncedPortalUrl = href;
                try {
                    if (__csBridge && typeof __csBridge.safeSendMessage === 'function') {
                        __csBridge.safeSendMessage({ type: 'TAB_PORTAL_STATUS', isJobPortal: true, portalName: info.portalName || '', url: href });
                    } else if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                        const p = chrome.runtime.sendMessage({ type: 'TAB_PORTAL_STATUS', isJobPortal: true, portalName: info.portalName || '', url: href });
                        if (p && typeof p.catch === 'function') p.catch(() => { });
                    }
                } catch (e) { }
            }
            return info;
        };

        const getStatus = (targetEl = null) => {
            const resolved = OrchClass.resolveEffectiveFocusMode(focusSettings, window.location?.hostname || window.location?.href || '');
            const portal = resolved.effectiveMode === 'off'
                ? { isJobPortal: false, portalName: resolved.host || 'Webpage', reason: 'mode_off' }
                : getPortalStatus(targetEl);
            const active = resolved.effectiveMode === 'on' || (resolved.effectiveMode === 'auto' && Boolean(portal.isJobPortal));
            return {
                ...resolved,
                settings: focusSettings,
                isJobPortal: Boolean(portal.isJobPortal),
                portalName: portal.portalName || resolved.host || '',
                portalReason: portal.reason || '',
                active
            };
        };

        const getOrCreateFocusOrchestrator = () => {
            if (!focusOrchestrator) {
                focusOrchestrator = new OrchClass();
                window.__focusAutofillOrchestrator = focusOrchestrator;
            }
            return focusOrchestrator;
        };

        const handleFocusOrClick = async (event) => {
            if ((__csBridge && __csBridge.isTornDown) || window.__resumeFixerGenerationId !== __currentGenId) return;
            if (!isExtensionContextValid()) return;
            if (window.__jobOrbitIsExecutingFill) return;
            if (event && event.isTrusted === false) return;

            // Do not interfere while Autonomous Agent or LinkedIn Queue is running/paused
            const activeOrch = window.__autonomousAgentOrchestratorInstance;
            if (activeOrch && (activeOrch.isRunning || activeOrch.isPaused)) return;
            if (window.__linkedInJobQueueRunnerInstance && window.__linkedInJobQueueRunnerInstance.state === 'running') return;
            const gate = window.ExecutionGateController?.getShared?.();
            if (gate && (gate.status === 'RUNNING' || gate.status === 'PAUSED')) return;

            const resolved = OrchClass.resolveEffectiveFocusMode(focusSettings, window.location?.hostname || window.location?.href || '');
            if (resolved.effectiveMode === 'off') return;

            const ctrl = resolveFocusControl(event?.target);
            if (!ctrl || inFlightElements.has(ctrl)) return;

            const now = Date.now();
            const lastAt = elementCooldown.get(ctrl) || 0;
            if (now - lastAt < 1500) return;
            const manualAt = manualEditCooldown.get(ctrl) || 0;
            if (now - manualAt < 4000) return;

            if (resolved.effectiveMode === 'auto') {
                const portal = getPortalStatus(ctrl);
                if (!portal.isJobPortal) return;
            }

            if (!OrchClass.isEligibleFocusFillTarget(ctrl, resolved.effectiveMode, focusOrchestrator)) return;
            if (isElementAlreadyFilled(ctrl)) {
                // Allow quick-switching saved links when clicking/focusing an already-filled URL field
                const orch = getOrCreateFocusOrchestrator();
                if (orch?.brain && orch?.showUrlQuickSwitchPill) {
                    try {
                        if (!orch.brain.isInitialized && typeof orch.brain.init === 'function') {
                            await orch.brain.init();
                        }
                        const desc = orch.buildInstantField(ctrl, 0);
                        if (orch.brain._isUrlLikeField?.(desc.label, desc.intent, desc)) {
                            const links = orch.brain.getQuickSwitchLinks?.() || [];
                            if (links.length > 0) {
                                orch.showUrlQuickSwitchPill(ctrl, desc, links, ctrl.value || '');
                            }
                        }
                    } catch (e) { }
                }
                return;
            }

            elementCooldown.set(ctrl, now);
            inFlightElements.add(ctrl);
            focusRunQueue = focusRunQueue.then(async () => {
                try {
                    const orch = getOrCreateFocusOrchestrator();
                    const res = await orch.runInstantFill({
                        targetElement: ctrl,
                        strictInstantOnly: true,
                        focusTriggered: true,
                        allowAskUser: false
                    });
                    if (res?.stats?.filled > 0) {
                        try { animateFilledField(ctrl); } catch (e) { }
                    }
                } catch (e) {
                    // Non-blocking: never interrupt normal page typing/browsing
                } finally {
                    inFlightElements.delete(ctrl);
                }
            });
            await focusRunQueue;
        };

        const onManualInput = (event) => {
            if (window.__jobOrbitIsExecutingFill) return;
            const ctrl = resolveFocusControl(event?.target);
            if (ctrl) {
                manualEditCooldown.set(ctrl, Date.now());
            }
        };

        // Load initial Focus Auto-Fill settings asynchronously (non-blocking)
        if (__csBridge && typeof __csBridge.safeStorageGet === 'function') {
            __csBridge.safeStorageGet(['focusAutofillSettings'], (res) => {
                if (res?.focusAutofillSettings) applySettings(res.focusAutofillSettings);
            });
        } else if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
            try {
                chrome.storage.local.get(['focusAutofillSettings'], (res) => {
                    if (res?.focusAutofillSettings) applySettings(res.focusAutofillSettings);
                });
            } catch (e) { }
        }

        // Sync live settings and profile edits from Side Panel without page reload
        if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
            const onStorageChanged = (changes, areaName) => {
                if (areaName && areaName !== 'local') return;
                if (changes?.focusAutofillSettings?.newValue) {
                    applySettings(changes.focusAutofillSettings.newValue);
                }
                if ((changes?.activePersona || changes?.autofillProfile || changes?.ai_memory) && focusOrchestrator?.brain) {
                    focusOrchestrator.brain.isInitialized = false;
                }
            };
            try {
                chrome.storage.onChanged.addListener(onStorageChanged);
                if (__csBridge) {
                    __csBridge.registerCleanup(() => {
                        try { focusOrchestrator?.dismissUrlQuickSwitchPill?.(); } catch (e) { }
                        try { chrome.storage?.onChanged?.removeListener?.(onStorageChanged); } catch (e) { }
                    });
                }
            } catch (e) { }
        }

        // Attach passive capture listeners (zero preventDefault / zero stopPropagation)
        if (__csBridge && typeof __csBridge.registerListener === 'function') {
            __csBridge.registerListener(document, 'focusin', handleFocusOrClick, { capture: true, passive: true });
            __csBridge.registerListener(document, 'click', handleFocusOrClick, { capture: true, passive: true });
            __csBridge.registerListener(document, 'input', onManualInput, { capture: true, passive: true });
        } else {
            document.addEventListener('focusin', handleFocusOrClick, { capture: true, passive: true });
            document.addEventListener('click', handleFocusOrClick, { capture: true, passive: true });
            document.addEventListener('input', onManualInput, { capture: true, passive: true });
        }

        window.ExecutionGateController?.initUserScrollTracker?.();
        const api = {
            applySettings,
            getStatus,
            getSettings: () => normalizeSettings(focusSettings),
            handleFocusOrClick
        };
        window.__jobOrbitFocusAutofill = api;
        return api;
    }

    initSmartFocusAutofillController();

})();
