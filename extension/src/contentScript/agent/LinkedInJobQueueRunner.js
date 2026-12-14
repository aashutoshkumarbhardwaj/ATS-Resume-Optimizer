/**
 * LinkedInJobQueueRunner
 * Filter-aware sequential LinkedIn Easy Apply Auto-Queue runner.
 * Discovers eligible job cards, simulates human reading/clicking via HumanBehaviorSimulator,
 * hands off modals cleanly to LinkedInEasyApplyAgent with askUser pause/resume,
 * persists appliedJobIds for cross-session deduplication, handles pagination, and halts on safety triggers.
 */
(function (globalScope) {
    'use strict';

    const DEFAULT_QUEUE_SETTINGS = {
        filterSource: 'page', // 'page' | 'custom'
        keywords: '',
        location: '',
        datePosted: '',       // f_TPR e.g. 'r86400', 'r604800', 'r2592000'
        experienceLevel: '',  // f_E e.g. '1,2'
        workplaceType: '',    // f_WT e.g. '2' (Remote), '3' (Hybrid), '1' (On-site)
        easyApplyOnly: true,  // f_AL=true
        excludedTitles: 'Senior, Staff, Manager, PHP',
        excludedCompanies: '',
        maxApplicationsPerSession: 15,
        autoSubmit: true,
        skipAlreadyApplied: true,
        unfollowCompany: true
    };

    class LinkedInJobQueueRunner {
        constructor(options = {}) {
            const SimClass = options.HumanBehaviorSimulator ||
                (typeof window !== 'undefined' && window.HumanBehaviorSimulator) ||
                (typeof HumanBehaviorSimulator !== 'undefined' ? HumanBehaviorSimulator : null) ||
                (typeof require === 'function' ? require('./HumanBehaviorSimulator.js') : null);
            const GatePkg = options.ExecutionGateController
                ? { ExecutionGateController: options.ExecutionGateController }
                : ((typeof window !== 'undefined' && window.ExecutionGateController)
                    ? { ExecutionGateController: window.ExecutionGateController }
                    : (typeof require === 'function' ? (() => { try { return require('./ExecutionGateController.js'); } catch (e) { return {}; } })() : {}));

            this.executionGate = options.executionGate || (GatePkg.ExecutionGateController?.getShared ? GatePkg.ExecutionGateController.getShared() : null);
            this.simulator = options.simulator || (SimClass ? new SimClass({ speedScale: options.speedScale ?? 1, executionGate: this.executionGate }) : null);
            if (this.simulator && typeof this.simulator.setExecutionGate === 'function' && this.executionGate) {
                this.simulator.setExecutionGate(this.executionGate);
            }
            this.orchestrator = options.orchestrator || null;
            this.easyApplyAgent = options.easyApplyAgent || null;
            this.onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null;

            this.settings = { ...DEFAULT_QUEUE_SETTINGS };
            this.appliedJobIds = new Set();
            this.sessionSeenJobIds = new Set();

            this.appliedCount = 0;
            this.skippedCount = 0;
            this.failedCount = 0;
            this.state = 'idle'; // 'idle' | 'running' | 'paused' | 'paused_input' | 'stopped' | 'completed' | 'security_halt'
            this.statusText = 'Idle';
            this.isPaused = false;
            this.isStopped = false;
            this.abortController = null;
            this._pauseWaiters = [];
            this.detailsWaitTimeoutMs = typeof options.detailsWaitTimeoutMs === 'number' ? options.detailsWaitTimeoutMs : 3500;
            this.pageLoadWaitMs = typeof options.pageLoadWaitMs === 'number' ? options.pageLoadWaitMs : 2500;
        }

        static get DEFAULT_SETTINGS() {
            return { ...DEFAULT_QUEUE_SETTINGS };
        }

        /**
         * Load persisted queue settings and appliedJobIds deduplication set from chrome.storage.local.
         */
        async loadState() {
            if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                return { settings: this.settings, appliedJobIds: Array.from(this.appliedJobIds) };
            }
            const data = await new Promise((resolve) => {
                try {
                    chrome.storage.local.get(['linkedinQueueSettings', 'appliedJobIds'], (res) => resolve(res || {}));
                } catch (e) {
                    resolve({});
                }
            });

            if (data.linkedinQueueSettings && typeof data.linkedinQueueSettings === 'object') {
                this.settings = { ...DEFAULT_QUEUE_SETTINGS, ...data.linkedinQueueSettings };
            }
            if (Array.isArray(data.appliedJobIds)) {
                data.appliedJobIds.forEach(id => {
                    if (id !== null && id !== undefined && String(id).trim() !== '') {
                        this.appliedJobIds.add(String(id).trim());
                    }
                });
            }
            return { settings: this.settings, appliedJobIds: Array.from(this.appliedJobIds) };
        }

        async saveSettings(nextSettings = {}) {
            this.settings = { ...DEFAULT_QUEUE_SETTINGS, ...this.settings, ...nextSettings };
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                try {
                    await new Promise((resolve) => {
                        chrome.storage.local.set({ linkedinQueueSettings: this.settings }, resolve);
                    });
                } catch (e) { }
            }
            return this.settings;
        }

        async recordAppliedJobId(jobId) {
            if (!jobId) return;
            const normId = String(jobId).trim();
            if (!normId) return;
            this.appliedJobIds.add(normId);
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                try {
                    const list = Array.from(this.appliedJobIds).slice(-2000);
                    await new Promise((resolve) => {
                        chrome.storage.local.set({ appliedJobIds: list }, resolve);
                    });
                } catch (e) { }
            }
        }

        /**
         * Build LinkedIn Jobs Search URL with f_AL, f_TPR, f_E, f_WT, keywords, and location parameters.
         */
        static buildSearchUrl(baseUrl = 'https://www.linkedin.com/jobs/search/', settings = {}) {
            const url = new URL(baseUrl || 'https://www.linkedin.com/jobs/search/');
            const params = url.searchParams;

            if (settings.easyApplyOnly !== false) {
                params.set('f_AL', 'true');
            } else {
                params.delete('f_AL');
            }
            if (settings.datePosted) params.set('f_TPR', String(settings.datePosted).trim());
            if (settings.experienceLevel) params.set('f_E', String(settings.experienceLevel).trim());
            if (settings.workplaceType) params.set('f_WT', String(settings.workplaceType).trim());
            if (settings.keywords) params.set('keywords', String(settings.keywords).trim());
            if (settings.location) params.set('location', String(settings.location).trim());

            return url.toString();
        }

        emitStatus(state, statusText) {
            this.state = state;
            this.statusText = statusText;
            const max = Number(this.settings.maxApplicationsPerSession) || 15;
            const payload = {
                type: 'LINKEDIN_QUEUE_PROGRESS',
                state,
                statusText,
                applied: this.appliedCount,
                skipped: this.skippedCount,
                failed: this.failedCount,
                maxApplications: max
            };

            if (typeof this.onStatusChange === 'function') {
                try { this.onStatusChange(payload); } catch (e) { }
            }
            if (typeof window !== 'undefined' && window.__unifiedAutofillButtonInstance?.updateQueueProgress) {
                try { window.__unifiedAutofillButtonInstance.updateQueueProgress(payload); } catch (e) { }
            }
            try {
                if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                    const p = chrome.runtime.sendMessage(payload);
                    if (p && typeof p.catch === 'function') p.catch(() => { });
                }
            } catch (e) { }
        }

        parseExclusionList(raw) {
            if (Array.isArray(raw)) {
                return raw.map(s => String(s).trim().toLowerCase()).filter(Boolean);
            }
            return String(raw || '')
                .split(',')
                .map(s => s.trim().toLowerCase())
                .filter(Boolean);
        }

        /**
         * Extract structured job card metadata from a LinkedIn job search result card element.
         */
        extractCardMeta(card) {
            if (!card) return null;
            const rawText = String(card.textContent || card.innerText || '').replace(/\s+/g, ' ').trim();
            if (!rawText || rawText.length < 4) return null;
            if (/questions\?|visit our help center|manage your account|privacy & terms|cookie policy/i.test(rawText)) {
                return null;
            }

            const linkEl = card.querySelector?.('a.job-card-container__link, a.job-card-list__title--link, a[href*="/jobs/view/"], a[href*="currentJobId="]') || null;
            const href = linkEl?.getAttribute?.('href') || card.getAttribute?.('href') || '';
            const hrefId = href.match(/\/jobs\/view\/(\d+)/)?.[1] || href.match(/currentJobId=(\d+)/)?.[1] || '';
            const rawJobId =
                card.getAttribute?.('data-job-id') ||
                card.getAttribute?.('data-occludable-job-id') ||
                card.querySelector?.('[data-job-id]')?.getAttribute?.('data-job-id') ||
                hrefId;

            if (!rawJobId) return null;
            const jobId = String(rawJobId).trim();
            if (!jobId || jobId.length > 80) return null;

            const titleEl = card.querySelector?.('.job-card-list__title, .job-card-container__link strong, .artdeco-entity-lockup__title, h3, strong') || linkEl;
            const companyEl = card.querySelector?.('.job-card-container__primary-description, .job-card-container__company-name, .artdeco-entity-lockup__subtitle') || null;
            const applyMethodEl = card.querySelector?.('.job-card-container__apply-method, .job-card-list__footer-wrapper, [data-easy-apply]') || null;

            const title = String(titleEl?.textContent || titleEl?.innerText || '').replace(/\s+/g, ' ').trim();
            const company = String(companyEl?.textContent || companyEl?.innerText || '').replace(/\s+/g, ' ').trim();
            const applyText = String(applyMethodEl?.textContent || applyMethodEl?.innerText || rawText).toLowerCase();

            const isApplied = /\bapplied\b/i.test(rawText.toLowerCase()) || rawText.toLowerCase().includes('no longer accepting');
            const hasEasyApply = /\beasy\s*apply\b/i.test(applyText) || card.getAttribute?.('data-easy-apply') === 'true';

            return {
                element: card,
                clickTarget: linkEl || card,
                jobId,
                title,
                company,
                isApplied,
                hasEasyApply,
                rawText
            };
        }

        /**
         * Evaluate whether a job card is eligible for queuing against applied history, badges, and exclusions.
         */
        isCardEligible(meta, settings = this.settings) {
            if (!meta || !meta.jobId) return { eligible: false, reason: 'missing_id' };
            if (this.sessionSeenJobIds.has(meta.jobId)) return { eligible: false, reason: 'already_seen_session' };
            if (settings.skipAlreadyApplied !== false && this.appliedJobIds.has(meta.jobId)) {
                return { eligible: false, reason: 'already_applied_id' };
            }
            if (settings.skipAlreadyApplied !== false && meta.isApplied) {
                return { eligible: false, reason: 'applied_badge' };
            }
            if (settings.easyApplyOnly !== false && !meta.hasEasyApply) {
                return { eligible: false, reason: 'no_easy_apply' };
            }

            const titleLow = (meta.title || '').toLowerCase();
            const companyLow = (meta.company || '').toLowerCase();
            const exclTitles = this.parseExclusionList(settings.excludedTitles);
            const exclCompanies = this.parseExclusionList(settings.excludedCompanies);

            if (titleLow && exclTitles.some(kw => titleLow.includes(kw))) {
                return { eligible: false, reason: 'excluded_title' };
            }
            if (companyLow && exclCompanies.some(kw => companyLow.includes(kw))) {
                return { eligible: false, reason: 'excluded_company' };
            }

            return { eligible: true, reason: null };
        }

        /**
         * Discover visible job cards in the left search results pane.
         */
        scanVisibleJobCards(doc = (typeof document !== 'undefined' ? document : null)) {
            if (!doc) return [];
            const cards = Array.from(doc.querySelectorAll?.(
                '.jobs-search-results-list .job-card-container, .jobs-search-results-list li.scaffold-layout__list-item, .jobs-search-results__list-item, [data-occludable-job-id], .job-card-container, [data-view-name="job-card"], [data-view-name="job-search-card"]'
            ) || []);

            const unique = [];
            const seenEls = new Set();
            for (const card of cards) {
                if (!card || seenEls.has(card)) continue;
                seenEls.add(card);
                if (card.closest?.('footer, .global-footer, nav, header')) continue;

                const meta = this.extractCardMeta(card);
                if (!meta) continue;
                unique.push(meta);
            }
            return unique;
        }

        async waitForJobDetailsMatch(jobId, doc = (typeof document !== 'undefined' ? document : null), signal = null) {
            if (!doc) return null;
            const deadline = Date.now() + this.detailsWaitTimeoutMs;
            while (Date.now() < deadline && !this.isStopped && !signal?.aborted) {
                const pane = doc.querySelector?.('.jobs-search__job-details, .jobs-details, .jobs-unified-top-card, .job-details-jobs-unified-top-card__container--two-pane');
                if (pane) {
                    const href = String(pane.querySelector?.('a[href*="/jobs/view/"], a[href*="currentJobId="]')?.getAttribute?.('href') || '');
                    const locHref = typeof window !== 'undefined' ? String(window.location?.href || '') : '';
                    const dataId = pane.getAttribute?.('data-job-id') || '';
                    if (!jobId || href.includes(jobId) || locHref.includes(jobId) || dataId === jobId || pane.textContent?.trim()?.length > 20) {
                        return pane;
                    }
                }
                if (this.simulator) {
                    await this.simulator.abortableSleep(150, signal);
                } else {
                    break;
                }
            }
            return doc.querySelector?.('.jobs-search__job-details, .jobs-details') || null;
        }

        async waitIfPaused(signal = null) {
            if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
                await this.executionGate.checkpoint();
            }
            while (this.isPaused && !this.isStopped && !signal?.aborted) {
                await new Promise((resolve) => {
                    this._pauseWaiters.push(resolve);
                });
            }
            if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
                await this.executionGate.checkpoint();
            }
            if (this.isStopped || signal?.aborted) {
                throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            }
        }

        pause(reason = 'Paused by user') {
            if (this.state === 'stopped' || this.state === 'completed') return;
            this.isPaused = true;
            if (this.executionGate && typeof this.executionGate.pause === 'function') {
                this.executionGate.pause(reason);
            }
            this.emitStatus('paused', reason);
        }

        resume() {
            if (!this.isPaused && !(this.executionGate && this.executionGate.status === 'PAUSED')) return;
            this.isPaused = false;
            if (this.executionGate && typeof this.executionGate.resume === 'function') {
                this.executionGate.resume('queue_resume');
            }
            const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
            waiters.forEach(fn => { try { fn(); } catch (e) { } });
            const max = Number(this.settings.maxApplicationsPerSession) || 15;
            this.emitStatus('running', `Queue: ${this.appliedCount}/${max} applied • Resuming...`);
        }

        stop() {
            this.isStopped = true;
            this.isPaused = false;
            if (this.abortController && !this.abortController.signal.aborted) {
                try { this.abortController.abort(); } catch (e) { }
            }
            if (this.executionGate && typeof this.executionGate.stop === 'function') {
                this.executionGate.stop('queue_stopped');
            }
            const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
            waiters.forEach(fn => { try { fn(); } catch (e) { } });
            if (this.orchestrator && typeof this.orchestrator.stop === 'function') {
                try { this.orchestrator.stop(false); } catch (e) { }
            }
            this.emitStatus('stopped', `Stopped (${this.appliedCount} applied)`);
        }

        /**
         * Ensure orchestrator & EasyApplyAgent are initialized with strict evidence-only brain and askUser pause wrapper.
         */
        async prepareAgentContext() {
            if (!this.orchestrator) {
                const OrchClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) ||
                    (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
                if (OrchClass) this.orchestrator = new OrchClass();
            }
            if (!this.orchestrator) {
                throw new Error('AutonomousAgentOrchestrator is unavailable');
            }
            this.orchestrator.isRunning = true;
            this.orchestrator.behaviorSimulator = this.simulator;
            if (this.executionGate) {
                this.orchestrator.executionGate = this.executionGate;
                if (this.orchestrator.cursor && typeof this.orchestrator.cursor.bindExecutionGate === 'function') {
                    this.orchestrator.cursor.bindExecutionGate(this.executionGate);
                }
            }

            if (this.orchestrator.brain) {
                if (!this.orchestrator.brain.isInitialized && typeof this.orchestrator.brain.init === 'function') {
                    await this.orchestrator.brain.init();
                }
                if (this.settings.profile && typeof this.settings.profile === 'object') {
                    this.orchestrator.brain.profile = Object.assign({}, this.orchestrator.brain.profile, this.settings.profile);
                }
            }

            // Wrap cursor.askUser so queue pauses timer cleanly while waiting for user input
            if (this.orchestrator.cursor && typeof this.orchestrator.cursor.askUser === 'function' && !this.orchestrator.cursor.__queueAskWrapped) {
                const origAskUser = this.orchestrator.cursor.askUser.bind(this.orchestrator.cursor);
                const runner = this;
                this.orchestrator.cursor.askUser = async function (questionText, options = []) {
                    const prevState = runner.state;
                    const max = Number(runner.settings.maxApplicationsPerSession) || 15;
                    runner.isPaused = true;
                    runner.emitStatus('paused_input', 'Paused: Waiting for your input');
                    try {
                        const answer = await origAskUser(questionText, options);
                        return answer;
                    } finally {
                        runner.isPaused = false;
                        const waiters = runner._pauseWaiters.splice(0, runner._pauseWaiters.length);
                        waiters.forEach(fn => { try { fn(); } catch (e) { } });
                        if (!runner.isStopped && prevState !== 'stopped') {
                            runner.emitStatus('running', `Queue: ${runner.appliedCount}/${max} applied • Resuming modal...`);
                        }
                    }
                };
                this.orchestrator.cursor.__queueAskWrapped = true;
            }

            if (!this.easyApplyAgent) {
                const LiClass = (typeof window !== 'undefined' && window.LinkedInEasyApplyAgent) ||
                    (typeof LinkedInEasyApplyAgent !== 'undefined' ? LinkedInEasyApplyAgent : null);
                if (LiClass) this.easyApplyAgent = new LiClass(this.orchestrator);
            }
            if (!this.easyApplyAgent) {
                throw new Error('LinkedInEasyApplyAgent is unavailable');
            }

            this.easyApplyAgent.autoSubmit = this.settings.autoSubmit !== false;
            this.easyApplyAgent.unfollowCompany = this.settings.unfollowCompany !== false;
            this.easyApplyAgent.maxApplications = Number(this.settings.maxApplicationsPerSession) || 15;
            this.easyApplyAgent.behaviorSimulator = this.simulator;
            this.easyApplyAgent.abortSignal = this.abortController?.signal || null;
        }

        async run(overrideSettings = {}) {
            await this.loadState();
            if (overrideSettings && Object.keys(overrideSettings).length > 0) {
                this.settings = { ...this.settings, ...overrideSettings };
            }

            // Apply custom filters cleanly if filterSource === 'custom' and URL needs update (non-test browser mode)
            if (this.settings.filterSource === 'custom' && overrideSettings.navigateToFilteredUrl && typeof window !== 'undefined' && window.location) {
                const targetUrl = LinkedInJobQueueRunner.buildSearchUrl(window.location.href || 'https://www.linkedin.com/jobs/search/', this.settings);
                if (window.location.href !== targetUrl) {
                    window.location.href = targetUrl;
                    return { status: 'navigating_filters', url: targetUrl, applied: 0, skipped: 0, failed: 0 };
                }
            }

            this.abortController = new AbortController();
            const signal = this.abortController.signal;
            this.isPaused = false;
            this.isStopped = false;
            this.appliedCount = 0;
            this.skippedCount = 0;
            this.failedCount = 0;
            this.sessionSeenJobIds.clear();

            const maxApps = Math.max(1, Number(this.settings.maxApplicationsPerSession) || 15);
            if (this.executionGate && typeof this.executionGate.start === 'function') {
                this.executionGate.start('LinkedIn Auto-Apply Queue started');
            }
            await this.prepareAgentContext();

            this.emitStatus('running', `Queue: 0/${maxApps} applied • Scanning jobs...`);

            try {
                let pageNumber = 1;
                const MAX_PAGES = 10;

                while (!this.isStopped && !signal.aborted && this.appliedCount < maxApps && pageNumber <= MAX_PAGES) {
                    await this.waitIfPaused(signal);

                    // Circuit breaker check before scanning/opening any card
                    const safety = this.simulator?.checkSafetyCircuitBreaker?.();
                    if (safety && !safety.safe) {
                        this.emitStatus('security_halt', safety.reason);
                        return { status: 'security_halt', reason: safety.reason, applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount };
                    }

                    const cards = this.scanVisibleJobCards();
                    let processedAnyOnScan = false;

                    for (const meta of cards) {
                        if (this.isStopped || signal.aborted || this.appliedCount >= maxApps) break;
                        await this.waitIfPaused(signal);

                        const preCardSafety = this.simulator?.checkSafetyCircuitBreaker?.();
                        if (preCardSafety && !preCardSafety.safe) {
                            this.emitStatus('security_halt', preCardSafety.reason);
                            return { status: 'security_halt', reason: preCardSafety.reason, applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount };
                        }

                        if (this.sessionSeenJobIds.has(meta.jobId)) continue;
                        const eligibility = this.isCardEligible(meta, this.settings);
                        this.sessionSeenJobIds.add(meta.jobId);
                        if (!eligibility.eligible) {
                            if (eligibility.reason !== 'already_seen_session') {
                                this.skippedCount++;
                                if (eligibility.reason === 'applied_badge') {
                                    await this.recordAppliedJobId(meta.jobId);
                                }
                            }
                            continue;
                        }

                        processedAnyOnScan = true;
                        this.emitStatus('running', `Queue: ${this.appliedCount}/${maxApps} applied • Opening ${meta.title || meta.jobId}...`);

                        await this.simulator.simulateHumanClick(meta.clickTarget, { cursor: this.orchestrator.cursor, signal });
                        const detailsPane = await this.waitForJobDetailsMatch(meta.jobId, typeof document !== 'undefined' ? document : null, signal);

                        this.emitStatus('running', `Queue: ${this.appliedCount}/${maxApps} applied • Reading job...`);
                        await this.simulator.dwellOnJobDescription({ signal, scrollContainer: detailsPane });
                        await this.waitIfPaused(signal);

                        const preApplySafety = this.simulator?.checkSafetyCircuitBreaker?.();
                        if (preApplySafety && !preApplySafety.safe) {
                            this.emitStatus('security_halt', preApplySafety.reason);
                            return { status: 'security_halt', reason: preApplySafety.reason, applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount };
                        }

                        const easyApplyBtn = this.easyApplyAgent.findEasyApplyButton();
                        if (!easyApplyBtn) {
                            this.skippedCount++;
                            continue;
                        }

                        this.emitStatus('running', `Queue: ${this.appliedCount}/${maxApps} applied • Applying to ${meta.company || 'job'}...`);
                        await this.simulator.simulateHumanClick(easyApplyBtn, { cursor: this.orchestrator.cursor, signal });
                        await this.simulator.abortableSleep(this.simulator.sampleGaussianJitter(700, 1300), signal);

                        const modalRes = await this.easyApplyAgent.processEasyApplyModal({
                            platform: 'LinkedIn Easy Apply',
                            jobId: meta.jobId,
                            company: meta.company,
                            jobTitle: meta.title
                        });

                        if (modalRes.status === 'submitted') {
                            this.appliedCount++;
                            this.orchestrator.stats.filled++;
                            await this.recordAppliedJobId(meta.jobId);
                            this.emitStatus('running', `Queue: ${this.appliedCount}/${maxApps} applied • Completed ${meta.company || meta.jobId}`);

                            if (this.appliedCount >= maxApps) break;

                            await this.simulator.periodicMicroBreak({
                                appliedCount: this.appliedCount,
                                signal,
                                onStatus: (msg) => this.emitStatus('running', msg)
                            });
                            await this.simulator.interApplicationCooldown(signal);
                        } else if (modalRes.status === 'ready_for_review') {
                            this.emitStatus('paused', `Queue: ${this.appliedCount}/${maxApps} applied • Ready for manual review`);
                            return { status: 'ready_for_review', applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount };
                        } else if (modalRes.status === 'security_challenge') {
                            this.emitStatus('security_halt', 'Paused: Security/Rate Limit Detected');
                            return { status: 'security_halt', reason: 'Paused: Security/Rate Limit Detected', applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount };
                        } else {
                            this.failedCount++;
                        }
                    }

                    if (this.isStopped || signal.aborted || this.appliedCount >= maxApps) break;

                    // Scroll search results list to reveal lazy-loaded cards first
                    const listContainer = typeof document !== 'undefined'
                        ? document.querySelector?.('.jobs-search-results-list, .scaffold-layout__list, .jobs-search__results-list')
                        : null;
                    if (listContainer && (!this.executionGate || this.executionGate.canProgrammaticScroll?.()) && typeof listContainer.scrollBy === 'function' && processedAnyOnScan) {
                        listContainer.scrollBy({ top: 550, behavior: 'smooth' });
                        await this.simulator.abortableSleep(800, signal);
                        const afterScrollCards = this.scanVisibleJobCards();
                        const hasNewEligible = afterScrollCards.some(c => !this.sessionSeenJobIds.has(c.jobId));
                        if (hasNewEligible) continue;
                    }

                    // Pagination: advance to next page if eligible count exhausted on current page
                    const nextPageBtn = typeof document !== 'undefined'
                        ? document.querySelector?.('button[aria-label="View next page"], button.artdeco-pagination__button--next')
                        : null;
                    if (nextPageBtn && !nextPageBtn.disabled && nextPageBtn.getAttribute?.('aria-disabled') !== 'true') {
                        this.emitStatus('running', `Queue: ${this.appliedCount}/${maxApps} applied • Loading page ${pageNumber + 1}...`);
                        await this.simulator.simulateHumanClick(nextPageBtn, { cursor: this.orchestrator.cursor, signal });
                        await this.simulator.abortableSleep(this.pageLoadWaitMs, signal);
                        pageNumber++;
                    } else {
                        break;
                    }
                }

                this.emitStatus('completed', `Done: ${this.appliedCount} applied, ${this.skippedCount} skipped`);
                return {
                    status: 'completed',
                    applied: this.appliedCount,
                    skipped: this.skippedCount,
                    failed: this.failedCount
                };
            } catch (err) {
                if (err?.name === 'AbortError' || err?.name === 'AgentStoppedError' || err?.isAgentStopped || this.isStopped) {
                    return {
                        status: 'stopped',
                        applied: this.appliedCount,
                        skipped: this.skippedCount,
                        failed: this.failedCount
                    };
                }
                console.error('[LinkedInJobQueueRunner] Queue error:', err);
                this.emitStatus('error', `Error: ${err.message}`);
                return {
                    status: 'error',
                    error: err.message,
                    applied: this.appliedCount,
                    skipped: this.skippedCount,
                    failed: this.failedCount
                };
            } finally {
                if (this.orchestrator) {
                    this.orchestrator.isRunning = false;
                }
            }
        }
    }

    if (typeof window !== 'undefined') {
        window.LinkedInJobQueueRunner = LinkedInJobQueueRunner;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = LinkedInJobQueueRunner;
    }
    globalScope.LinkedInJobQueueRunner = LinkedInJobQueueRunner;
})(typeof globalThis !== 'undefined' ? globalThis : this);
