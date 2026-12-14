/**
 * LinkedIn Easy Apply Autonomous Agent
 * High-precision, observation-driven LinkedIn application engine.
 * Handles single job views, multi-card search feeds, dual-UI/Shadow-DOM modals,
 * Yes/No & screening questions, resume selection, multi-step navigation,
 * native React value dispatch, validation recovery, and automatic Kanban tracking.
 */
var LinkedInEasyApplyAgent = (typeof window !== 'undefined' && window.LinkedInEasyApplyAgent) || class LinkedInEasyApplyAgent {
    constructor(orchestrator) {
        this.orchestrator = orchestrator;
        this.processedJobIds = new Set();
        this.appliedCount = 0;
        this.skippedCount = 0;
        this.failedCount = 0;
        this.maxApplications = 15;
        this.unfollowCompany = true;
        this.autoSubmit = true;
        this.behaviorSimulator = orchestrator?.behaviorSimulator || null;
        this.executionGate = orchestrator?.executionGate || (typeof window !== 'undefined' ? window.ExecutionGateController?.getShared?.() : null) || null;
        this.abortSignal = null;
    }

    static isLinkedInJobsPage() {
        if (typeof window === 'undefined' || !window.location) return false;
        const host = (window.location.hostname || '').toLowerCase();
        const path = (window.location.pathname || '').toLowerCase();
        return host.includes('linkedin.com') && (path.startsWith('/jobs') || path.includes('/jobs/view'));
    }

    async humanDelay(minMs = 350, maxMs = 700) {
        if (this.abortSignal?.aborted) {
            throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        }
        if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
            await this.executionGate.checkpoint();
        }
        const ms = Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
        if (this.executionGate && typeof this.executionGate.interruptibleSleep === 'function') {
            return this.executionGate.interruptibleSleep(ms, { signal: this.abortSignal });
        }
        if (this.behaviorSimulator && typeof this.behaviorSimulator.abortableSleep === 'function') {
            return this.behaviorSimulator.abortableSleep(ms, this.abortSignal);
        }
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    emitProgress(statusText) {
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                chrome.runtime.sendMessage({
                    type: 'LINKEDIN_APPLY_PROGRESS',
                    applied: this.appliedCount,
                    skipped: this.skippedCount,
                    failed: this.failedCount,
                    statusText
                });
            }
        } catch (e) { }
    }

    async recordJobToKanban(company, jobTitle, url, status = 'applied') {
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                const data = await chrome.storage.local.get(['applications']);
                const list = Array.isArray(data.applications) ? data.applications : [];
                const safeUrl = url || window.location.href;
                const safeCompany = company || 'LinkedIn Company';
                const safeTitle = jobTitle || 'Software Professional';

                const existingIdx = list.findIndex(a =>
                    (a.url && safeUrl && a.url.split('?')[0] === safeUrl.split('?')[0]) ||
                    (a.company?.toLowerCase() === safeCompany.toLowerCase() && a.jobTitle?.toLowerCase() === safeTitle.toLowerCase())
                );

                const newRecord = {
                    id: `li_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    company: safeCompany,
                    jobTitle: safeTitle,
                    url: safeUrl,
                    platform: 'LinkedIn Easy Apply',
                    status: status,
                    date: new Date().toISOString()
                };

                if (existingIdx >= 0) {
                    list[existingIdx] = Object.assign({}, list[existingIdx], newRecord);
                } else {
                    list.unshift(newRecord);
                }
                await chrome.storage.local.set({ applications: list.slice(0, 100) });
                console.log(`[LinkedInEasyApply] 📋 Synced "${safeTitle}" at ${safeCompany} to Kanban (${status}).`);
            }
        } catch (e) {
            console.warn('[LinkedInEasyApply] Kanban sync error:', e);
        }
    }

    /**
     * Recursively query main document and ALL nested Shadow DOMs
     */
    queryAllDeep(selector, root = document) {
        const results = [];
        const visited = new Set();
        const walk = (node) => {
            if (!node || visited.has(node)) return;
            visited.add(node);
            try {
                if (typeof node.querySelectorAll === 'function') {
                    results.push(...Array.from(node.querySelectorAll(selector)));
                    const all = node.querySelectorAll('*');
                    for (let i = 0; i < all.length; i++) {
                        if (all[i].shadowRoot) walk(all[i].shadowRoot);
                    }
                }
            } catch (e) { }
        };
        walk(root);
        return results;
    }

    detectSecurityChallenge() {
        const bodyText = (document.body?.innerText || '').toLowerCase();
        return Boolean(
            document.querySelector('#captcha-internal, iframe[src*="checkpoint"], iframe[src*="captcha"]') ||
            bodyText.includes("let's do a quick security check") ||
            bodyText.includes("you've reached the easy apply limit") ||
            bodyText.includes('unusual activity detected')
        );
    }

    findEasyApplyModal() {
        const candidates = this.queryAllDeep(
            '[role="dialog"], [aria-modal="true"], .artdeco-modal, .jobs-easy-apply-modal, [data-test-modal-id="easy-apply-modal"], dialog[open]'
        );
        for (const m of candidates) {
            if (!m) continue;
            const r = typeof m.getBoundingClientRect === 'function' ? m.getBoundingClientRect() : null;
            if (r && r.width > 200 && r.height > 150) {
                const txt = (m.textContent || m.innerText || '').toLowerCase();
                const hasHeader = /apply\s+to|contact\s+info|resume|review|screening|additional/i.test(txt);
                const hasButtons = Boolean(m.querySelector('button[aria-label*="Next" i], button[aria-label*="Review" i], button[aria-label*="Submit" i], button[aria-label="Dismiss" i], .artdeco-button--primary'));
                if (hasHeader || hasButtons) {
                    return m;
                }
            }
        }
        return candidates.find(m => {
            const r = m?.getBoundingClientRect?.();
            return r && r.width > 250 && r.height > 200;
        }) || null;
    }

    async waitForEasyApplyModal(timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const modal = this.findEasyApplyModal();
            if (modal) return modal;
            await this.humanDelay(100, 200);
        }
        return null;
    }

    hasJobSearchFeed() {
        return Boolean(
            document.querySelector('.jobs-search-results-list, .scaffold-layout__list, .jobs-search__results-list')
        );
    }

    findEasyApplyButton() {
        const candidates = this.queryAllDeep(
            '.jobs-apply-button, button[aria-label*="Easy Apply" i], button.jobs-apply-button--top-card, [data-view-name*="apply"] button, [data-view-name*="apply"] a, a[aria-label*="Easy Apply" i], button[data-control-name="jobdetails_topcard_easy_apply"], .jobs-s-apply button, a[href*="easy-apply"]'
        );
        for (const btn of candidates) {
            if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
            // Exclude anything in footer, navigation, or headers
            if (btn.closest?.('footer, .global-footer, .global-footer-compact, #compactfooter-current-year, [role="contentinfo"], nav, header')) {
                continue;
            }
            if (typeof btn.getBoundingClientRect === 'function') {
                const r = btn.getBoundingClientRect();
                if (r.width === 0 && r.height === 0) continue;
            }
            const label = ((btn.getAttribute?.('aria-label') || '') + ' ' + (btn.textContent || btn.innerText || '')).replace(/\s+/g, ' ').trim();
            if (/\beasy\s*apply\b/i.test(label) && !/\bapplied\b/i.test(label)) {
                return btn;
            }
        }
        return null;
    }

    scanJobCards() {
        // Strictly target genuine job search result cards
        // Never query generic div[role="listitem"] at document root to avoid footer links
        let cards = this.queryAllDeep(
            '.jobs-search-results-list .job-card-container, .jobs-search-results-list li.scaffold-layout__list-item, .jobs-search-results__list-item, [data-occludable-job-id], [data-view-name="job-card"], [data-view-name="job-search-card"]'
        );
        if (cards.length === 0) {
            const feedContainer = document.querySelector('.jobs-search-results-list, .scaffold-layout__list, .jobs-search__results-list');
            if (feedContainer) {
                cards = Array.from(feedContainer.querySelectorAll('li, div[class*="card"]')).filter(el => {
                    return el.querySelector('a[href*="/jobs/view/"], a[href*="currentJobId="]');
                });
            }
        }
        const seen = new Set();
        const unique = [];
        for (const card of cards) {
            if (seen.has(card)) continue;
            seen.add(card);

            // Strictly exclude any element inside footer, nav, header, or contentinfo
            if (card.closest?.('footer, .global-footer, .global-footer-compact, #compactfooter-current-year, [role="contentinfo"], nav, header, aside')) {
                continue;
            }

            const text = (card.textContent || card.innerText || '').toLowerCase().trim();
            if (!text || text.length < 5) continue;

            // Reject footer/help links
            if (/questions\?|visit our help center|manage your account|recommendation transparency|select language|privacy & terms|cookie policy|help center/i.test(text)) {
                continue;
            }

            const linkEl = card.querySelector?.('a[href*="/jobs/view/"], a[href*="currentJobId="]');
            const linkHref = linkEl?.getAttribute?.('href') || card.getAttribute?.('href') || '';
            const hrefId = linkHref.match(/\/jobs\/view\/(\d+)/)?.[1] || linkHref.match(/currentJobId=(\d+)/)?.[1] || '';
            const rawJobId =
                card.getAttribute?.('data-job-id') ||
                card.getAttribute?.('data-occludable-job-id') ||
                card.querySelector?.('[data-job-id]')?.getAttribute?.('data-job-id') ||
                hrefId;

            // Must have a valid job identifier attribute or href - never fall back to card prose/text!
            if (!rawJobId) continue;
            const jobId = String(rawJobId).trim();
            if (!jobId || jobId.length > 80 || /\s{2,}|help|question|privacy|cookie|terms/i.test(jobId)) continue;
            if (this.processedJobIds.has(jobId)) continue;

            if (/\bapplied\b/.test(text) || text.includes('no longer accepting')) {
                this.processedJobIds.add(jobId);
                this.skippedCount++;
                continue;
            }
            unique.push({ element: card, jobId });
        }
        console.log(`[LinkedInEasyApply] 📋 Scanned ${unique.length} unapplied job card(s).`);
        return unique;
    }

    extractJobMeta(modal) {
        let company = '';
        let jobTitle = '';

        if (modal) {
            const header = modal.querySelector('h2, [data-test-modal-header], .jobs-easy-apply-modal__header');
            const hText = header?.textContent || header?.innerText || '';
            const m = hText.match(/apply\s+to\s+([^\n\r\t]+)/i);
            if (m) company = m[1].trim();
        }

        if (!company) {
            const compEl = document.querySelector('.job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name, a[href*="/company/"]');
            if (compEl) company = (compEl.textContent || compEl.innerText || '').trim();
        }

        const titleEl = document.querySelector('.job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, h1');
        if (titleEl) {
            jobTitle = (titleEl.textContent || titleEl.innerText || '').trim();
        } else {
            jobTitle = (document.title || '').split(/[-|]/)[0].trim();
        }

        return { company: company || 'Company', jobTitle: jobTitle || 'Target Role' };
    }

    setNativeValue(el, val) {
        if (!el) return;
        const proto = el.__proto__ || (typeof window !== 'undefined' && window.HTMLInputElement?.prototype) || {};
        const valueSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set ||
            (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set) ||
            (typeof window !== 'undefined' && window.HTMLTextAreaElement && Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set) ||
            (typeof window !== 'undefined' && window.HTMLSelectElement && Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set);
        if (valueSetter) {
            valueSetter.call(el, val);
        } else {
            el.value = val;
        }
        if (typeof el.dispatchEvent === 'function') {
            try {
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            } catch (e) { }
        }
    }

    /**
     * Evidence-backed resolution for Yes/No, Radio, and Binary screening questions.
     * Returns null (never blindly 'Yes' or options[0]) when evidence is absent.
     */
    resolveYesNoOrRadio(questionText, options = [], brain = null) {
        const q = (questionText || '').toLowerCase().trim();
        const p = brain?.profile || {};
        const normBool = (val) => {
            if (val === true) return 'Yes';
            if (val === false) return 'No';
            const s = String(val ?? '').trim().toLowerCase();
            if (/^(yes|true|y|1)$/i.test(s)) return 'Yes';
            if (/^(no|false|n|0)$/i.test(s)) return 'No';
            return null;
        };

        // 1. Sponsorship / Visa requirements
        if (/require.*sponsor|sponsorship|visa.*support|work.*visa/i.test(q)) {
            return normBool(p.require_sponsorship);
        }

        // 2. Work authorization / legal eligibility (verified by work_authorization OR explicit matching profile country)
        if (/authorized|legally\s*authorized|eligible\s*to\s*work|right\s*to\s*work/i.test(q)) {
            const explicitAuth = normBool(p.work_authorization);
            if (explicitAuth) return explicitAuth;
            if (p.country && q.includes(String(p.country).toLowerCase())) {
                return 'Yes';
            }
            return null;
        }

        // 3. Standard legal / compliance declarations (age 18+, background check consent, non-compete)
        if (/18\s*years|at\s*least\s*18|legal\s*age/i.test(q)) {
            return 'Yes';
        }
        if (/background\s*(?:check|verification|screening)|drug\s*screen|reference\s*check|consent.*background|verify.*background/i.test(q)) {
            return 'Yes';
        }
        if (/non-?compete|restrictive\s*covenant|confidentiality\s*agreement/i.test(q)) {
            return 'No';
        }

        // 4. Commute / Relocation
        if (/comfort.*(?:commute|travel|on-site|onsite|hybrid|in-person)|willing.*(?:commute|relocate|travel)|able\s*to\s*commute|relocat/i.test(q)) {
            return normBool(p.willing_to_relocate);
        }

        // 5. Driver's license / external certifications (strictly profile/resume-backed, never guessed)
        if (/driver(?:'s)?\s*license|driving\s*license/i.test(q)) {
            return normBool(p.drivers_license || p.customFields?.["Driver's License"]);
        }

        // 6. Degrees / Education backed by profile or resumeData
        if (/bachelor|degree|high\s*school|diploma|graduat|completed.*education/i.test(q)) {
            if (p.degree || p.university || p.graduation_year || (Array.isArray(brain?.resumeData?.education) && brain.resumeData.education.length > 0)) {
                return 'Yes';
            }
            return null;
        }

        // 7. Tool / skill / technology binary questions -> verify strictly against profile.skills + resumeData.skills + resumeText
        const skillMatch = q.match(/(?:have\s+you\s+(?:ever\s+)?used|experience\s*(?:with|in|using)|comfortable\s*(?:using|with)|proficient\s*(?:in|with)|familiar(?:ity)?\s*with|do\s+you\s+know)\s+([a-z0-9+#.\-/\s,]{2,55}?)(?:\?|$)/i);
        if (skillMatch && skillMatch[1]) {
            const rawTarget = skillMatch[1].trim().toLowerCase();
            const skillTokens = rawTarget.split(/\s*(?:,|\/|\band\b|\bor\b)\s*/).map(t => t.trim()).filter(t => t.length >= 2);
            if (skillTokens.length > 0) {
                const corpus = [
                    p.skills || '',
                    Array.isArray(brain?.resumeData?.skills) ? brain.resumeData.skills.join(' ') : '',
                    brain?.resumeText || '',
                    ...(Array.isArray(brain?.resumeData?.experience)
                        ? brain.resumeData.experience.map(e => `${e?.title || ''} ${(e?.bullets || []).join(' ')}`)
                        : [])
                ].join(' ').toLowerCase();

                const matchedAll = skillTokens.every(targetTool => {
                    const escaped = targetTool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const boundaryRe = new RegExp(`(?:^|[\\s/:(),\\-])${escaped}(?=$|[\\s/:(),\\-.?*])`, 'i');
                    return boundaryRe.test(corpus);
                });
                if (matchedAll) {
                    return 'Yes';
                }
            }
            return null;
        }

        // 6. Prior employment at company -> verified against knownCompanies when available
        if (/previously\s*employed|worked\s*for|former\s*employee|ever\s*worked\s*(?:at|for)/i.test(q)) {
            if (brain && typeof brain.isCandidateFormerEmployee === 'function') {
                const compMatch = q.match(/(?:at|of|for|with)\s+([a-z0-9\s&.,-]+?)(?:\?|$)/i);
                const comp = compMatch ? compMatch[1].trim() : '';
                if (comp) {
                    return brain.isCandidateFormerEmployee(comp) ? 'Yes' : 'No';
                }
            }
            return null;
        }

        // Do NOT guess 'Yes' or options[0] on unknown/unverified questions
        return null;
    }

    /**
     * Ensure a resume is selected on LinkedIn's Resume step
     */
    async ensureResumeSelected(modal) {
        const orch = this.orchestrator;
        const cards = Array.from(modal.querySelectorAll('.jobs-document-upload-redesign-card, [data-test-document-upload-card]'));
        if (cards.length === 0) return;

        const alreadySelected = cards.some((c) =>
            c.classList?.contains('jobs-document-upload-redesign-card--selected') ||
            c.getAttribute?.('aria-checked') === 'true' ||
            c.querySelector?.('input[type="radio"]:checked, button[aria-label*="Selected" i]')
        );
        if (alreadySelected) return;

        const firstCard = cards[0];
        const selectBtn = firstCard.querySelector?.('button[aria-label*="Choose" i], button[aria-label*="Select" i], label, input[type="radio"]') || firstCard;
        if (orch.cursor) await orch.cursor.moveTo(selectBtn);
        await orch.trustedClick(selectBtn);
        if (typeof selectBtn.click === 'function') selectBtn.click();
        await this.humanDelay(150, 250);
    }

    extractModalFieldLabel(el, modal) {
        const aria = el.getAttribute('aria-label');
        if (aria && aria.trim()) return aria.trim();
        const id = el.id;
        if (id && modal) {
            const escaped = (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(id) : id;
            const lbl = modal.querySelector(`label[for="${escaped}"]`);
            if (lbl && (lbl.textContent || lbl.innerText)) return (lbl.textContent || lbl.innerText).trim();
        }
        const parentLabel = el.closest('label');
        if (parentLabel && (parentLabel.textContent || parentLabel.innerText)) {
            return (parentLabel.textContent || parentLabel.innerText).trim();
        }
        const group = el.closest('.fb-dash-form-element, .artdeco-text-input--container, fieldset');
        if (group) {
            const title = group.querySelector('label, legend, .fb-dash-form-element__label, span[data-test-form-element-label]');
            if (title && (title.textContent || title.innerText)) {
                return (title.textContent || title.innerText).trim();
            }
        }
        return el.placeholder || el.name || '';
    }

    /**
     * Inspect HTML attributes and LinkedIn live character counters / helper hints for an input
     */
    extractFieldConstraints(el, modal) {
        if (!el) return { maxLength: 0, isNumeric: false, inputMode: '', pattern: '' };
        const label = this.extractModalFieldLabel(el, modal);
        const htmlMax = (typeof el.maxLength === 'number' && el.maxLength > 0 && el.maxLength < 100000) ? el.maxLength : 0;
        const inputMode = (typeof el.getAttribute === 'function' ? el.getAttribute('inputmode') : el.inputMode) || '';
        const pattern = (typeof el.getAttribute === 'function' ? el.getAttribute('pattern') : el.pattern) || '';

        let counterMax = 0;
        let helperText = '';
        const group = typeof el.closest === 'function'
            ? el.closest('.fb-dash-form-element, .artdeco-text-input--container, .artdeco-text-input, fieldset, .form-group')
            : null;

        if (group) {
            const counterCandidates = typeof group.querySelectorAll === 'function'
                ? Array.from(group.querySelectorAll('.fb-dash-form-element__character-count, .artdeco-text-input--hint, span, p, div'))
                : [];
            const searchTexts = counterCandidates.length > 0
                ? counterCandidates.map(n => (n.textContent || n.innerText || '').trim())
                : [(group.textContent || group.innerText || '').trim()];

            for (const txt of searchTexts) {
                const countMatch = txt.match(/\b(\d+)\s*\/\s*(\d+)\b/);
                if (countMatch) {
                    const parsedMax = parseInt(countMatch[2], 10);
                    if (parsedMax > 0 && (counterMax === 0 || parsedMax < counterMax)) {
                        counterMax = parsedMax;
                    }
                }
            }
            const errNode = typeof group.querySelector === 'function'
                ? group.querySelector('.artdeco-inline-feedback--error, [data-test-form-element-error], [role="alert"], .artdeco-text-input--hint')
                : null;
            if (errNode) {
                helperText = (errNode.textContent || errNode.innerText || '').trim();
            }
        }

        const effectiveMax = (htmlMax > 0 && counterMax > 0)
            ? Math.min(htmlMax, counterMax)
            : (counterMax || htmlMax);

        const isNumeric = Boolean(
            el.type === 'number' ||
            inputMode === 'numeric' ||
            inputMode === 'decimal' ||
            /[0-9]|\\d/.test(pattern) ||
            /whole\s*number|decimal\s*number|numeric|digits?\s*only|enter\s*a\s*number/i.test(`${helperText} ${el.placeholder || ''}`) ||
            /\b(?:how\s*many\s*(?:years|months)|how\s*long\s*(?:have\s*you\s*been|did\s*you)|years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*years|cgpa|gpa|percentage)\b/i.test(label)
        );

        return { maxLength: effectiveMax, isNumeric, inputMode, pattern, helperText };
    }

    /**
     * Check whether a specific field currently shows inline validation error or character counter overflow
     */
    getFieldValidationState(el, modal) {
        if (!el) return { hasError: false, errorText: '', counterOverflow: false, maxLength: 0 };
        const constraints = this.extractFieldConstraints(el, modal);
        const ariaInvalid = typeof el.getAttribute === 'function' && el.getAttribute('aria-invalid') === 'true';
        const validityInvalid = Boolean(el.validity && el.validity.valid === false);

        let hasErrorNode = false;
        let errorText = '';
        let counterOverflow = false;

        const group = typeof el.closest === 'function'
            ? el.closest('.fb-dash-form-element, .artdeco-text-input--container, .artdeco-text-input, fieldset, .form-group')
            : null;

        if (group) {
            if (group.classList?.contains('fb-dash-form-element--error') || group.classList?.contains('artdeco-text-input--error')) {
                hasErrorNode = true;
            }
            const errNode = typeof group.querySelector === 'function'
                ? group.querySelector('.artdeco-inline-feedback--error, [data-test-form-element-error], .fb-dash-form-element__error-message, [role="alert"], .error-message')
                : null;
            if (errNode) {
                errorText = (errNode.textContent || errNode.innerText || '').trim();
                if (errorText.length > 0) hasErrorNode = true;
            }
            const nodes = typeof group.querySelectorAll === 'function'
                ? Array.from(group.querySelectorAll('.fb-dash-form-element__character-count, span, p, div'))
                : [];
            for (const n of nodes) {
                const m = (n.textContent || n.innerText || '').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
                if (m) {
                    const cur = parseInt(m[1], 10);
                    const max = parseInt(m[2], 10);
                    if (max > 0 && cur > max) {
                        counterOverflow = true;
                        errorText = errorText || `Exceeded limit ${cur}/${max}`;
                    }
                }
            }
        }

        const currentVal = String(el.value ?? '').trim();
        if (constraints.maxLength > 0 && currentVal.length > constraints.maxLength) {
            counterOverflow = true;
            errorText = errorText || `Exceeded limit ${currentVal.length}/${constraints.maxLength}`;
        }

        return {
            hasError: ariaInvalid || validityInvalid || hasErrorNode || counterOverflow,
            errorText: errorText || constraints.helperText || '',
            counterOverflow,
            maxLength: constraints.maxLength,
            isNumeric: constraints.isNumeric,
            inputMode: constraints.inputMode,
            pattern: constraints.pattern
        };
    }

    /**
     * Immediately repair an invalid field using Cloudflare AI Worker + bidirectional fallback:
     * - Text rejected -> replaces with integer/number (int)
     * - Integer rejected -> replaces with concise text (vice versa)
     */
    async repairFieldWithNumericOrShortFallback(el, modal, label, attemptedVal, brain, validationState) {
        const currentVal = String(attemptedVal ?? el.value ?? '').trim();
        let corrected = null;
        let repairSource = 'fallback';

        if (brain && typeof brain.resolveValidationRepair === 'function') {
            const repairRes = await brain.resolveValidationRepair(label, currentVal, {
                errorText: validationState?.errorText || '',
                maxLength: validationState?.maxLength || 0,
                type: el?.type || 'text',
                inputMode: validationState?.inputMode || '',
                pattern: validationState?.pattern || '',
                element: el
            });
            corrected = repairRes?.value ?? null;
            repairSource = repairRes?.source || 'brain_validation_repair';
        } else if (brain && typeof brain.deriveNumericOrShortFallback === 'function') {
            const wasNumeric = /^\s*-?\d+(?:\.\d+)?\s*$/.test(currentVal);
            corrected = wasNumeric && typeof brain.deriveTextFallback === 'function'
                ? brain.deriveTextFallback(label, currentVal, validationState || {})
                : brain.deriveNumericOrShortFallback(label, currentVal, { ...validationState, forceNumeric: true, element: el });
        } else {
            const wasNumeric = /^\s*-?\d+(?:\.\d+)?\s*$/.test(currentVal);
            if (wasNumeric) {
                corrected = /how\s*long|years|experience/i.test(label) ? `${currentVal} years` : null;
            } else {
                const numMatch = currentVal.match(/(\d+(?:\.\d+)?)/);
                corrected = numMatch ? numMatch[1] : null;
            }
        }

        if (corrected !== null && corrected !== undefined && String(corrected).trim() !== '' && String(corrected).trim() !== currentVal) {
            const cleanCorrected = String(corrected).trim();
            console.log(`[LinkedInEasyApply] 🔧 Self-correcting invalid field "${label}" (${validationState?.errorText || 'invalid'}) via ${repairSource}: "${currentVal}" -> "${cleanCorrected}"`);
            await this.orchestrator.trustedClick(el);
            this.setNativeValue(el, cleanCorrected);
            if (typeof el.dispatchEvent === 'function') {
                try { el.dispatchEvent(new Event('blur', { bubbles: true })); } catch (e) { }
            }
            if (brain && brain.answerCache) {
                const key = (brain.cleanQuestionLabel ? brain.cleanQuestionLabel(label) : label).toLowerCase().trim();
                if (key) brain.answerCache.delete(key);
            }
            if (brain && typeof brain.saveToMemory === 'function') {
                brain.saveToMemory(label, cleanCorrected, { element: el });
            }
            await this.humanDelay(100, 180);
            return cleanCorrected;
        }
        return null;
    }

    async fillModalStep(modal, jobContext = {}, isRepair = false) {
        const orch = this.orchestrator;
        const brain = orch.brain;
        const cursor = orch.cursor;

        // Wire @eN semantic snapshot layer onto modal controls while preserving LinkedIn step logic
        if (orch?.snapshotEngine && typeof orch.snapshotEngine.captureSnapshot === 'function') {
            try { orch.snapshotEngine.captureSnapshot(modal); } catch (e) { }
        }

        // 1. Radio Groups & Custom ARIA / LinkedIn SDUI Radiogroups (Yes/No, Screening, Demographic Questions)
        const radioGroups = Array.from(modal.querySelectorAll('fieldset[data-test-form-builder-radio-button-form-component], fieldset, [role="radiogroup"], .yes-no-group, .fb-dash-form-element[data-test-form-builder-radios]'));
        for (const group of radioGroups) {
            if (this.executionGate && typeof this.executionGate.checkpoint === 'function') await this.executionGate.checkpoint();
            if (typeof orch.waitIfPaused === 'function') await orch.waitIfPaused();
            if (!orch.isRunning) return;
            const radios = Array.from(group.querySelectorAll('input[type="radio"], [role="radio"], [data-test-text-selectable-option], .artdeco-pill, .radio-card, .yes-no-group button'));
            if (radios.length === 0) continue;
            const isRadioChecked = (r) => Boolean(r.checked || r.getAttribute?.('aria-checked') === 'true' || r.getAttribute?.('aria-pressed') === 'true' || r.classList?.contains?.('selected'));
            if (!isRepair && radios.some(isRadioChecked)) continue;
            if (isRepair && radios.some(isRadioChecked) && !group.querySelector('.artdeco-inline-feedback--error, [data-test-form-element-error]')) continue;

            const legend = group.querySelector('legend, span[data-test-form-element-label], .fb-dash-form-element__label, label');
            const question = (legend?.textContent || legend?.innerText || group.getAttribute('aria-label') || '').trim();
            const options = radios.map((r) => {
                const aria = r.getAttribute?.('aria-label') || r.getAttribute?.('label');
                if (aria) return aria.trim();
                const escaped = r.id && (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(r.id) : r.id;
                const lbl = escaped ? group.querySelector(`label[for="${escaped}"]`) : null;
                const fallbackLbl = lbl || r.closest?.('label') || (r.tagName === 'INPUT' ? r.parentElement : r);
                return (fallbackLbl?.textContent || fallbackLbl?.innerText || r.value || '').trim();
            }).filter(Boolean);

            if (options.length === 0) continue;

            let chosenValue = this.resolveYesNoOrRadio(question, options, brain);

            // Level 2 fallback: Consult brain if options aren't resolved deterministically
            if (!chosenValue && brain) {
                const res = await brain.resolveAnswer(
                    { label: question, type: 'radio', options, element: radios[0] },
                    { ...jobContext, virtualCursor: cursor }
                );
                if (res && res.value) chosenValue = String(res.value).trim();
            }

            // Level 3: Non-blocking skip when verified profile/resume evidence is missing
            const isRequiredGroup = Boolean(
                radios.some(r => r.required || r.getAttribute?.('aria-required') === 'true') ||
                question.includes('*') ||
                /\brequired\b/i.test(question)
            );
            if (!chosenValue) {
                const skipUid = radios[0]?.getAttribute?.('data-agent-uid') || radios[0]?.getAttribute?.('data-agent-id') || radios[0]?.name || question;
                if (orch) {
                    if (!orch.skippedRadioGroups) orch.skippedRadioGroups = new Set();
                    if (skipUid) orch.skippedRadioGroups.add(skipUid);
                    if (orch.stats) orch.stats.skipped++;
                }
                const outlineEl = radios[0]?.closest?.('[role="radiogroup"], fieldset, .fb-dash-form-element') || radios[0];
                if (outlineEl && outlineEl.style) {
                    try { outlineEl.style.outline = '1.5px dashed rgba(217, 119, 87, 0.55)'; } catch (e) {}
                }
                continue;
            }

            if (chosenValue) {
                const builtOptions = radios.map((r, idx) => {
                    const isNative = r.tagName === 'INPUT';
                    const escId = r.id && (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(r.id) : r.id;
                    const explicitLbl = escId ? group.querySelector(`label[for="${escId}"]`) : null;
                    const wrapLbl = r.closest?.('label');
                    const clickTargetEl = isNative
                        ? ((typeof orch.getChoiceClickTarget === 'function' ? orch.getChoiceClickTarget(r) : null) || explicitLbl || wrapLbl || r)
                        : r;
                    return {
                        optionIndex: idx,
                        value: r.value || options[idx] || '',
                        label: options[idx] || r.value || '',
                        optionLabel: options[idx] || r.value || '',
                        inputEl: isNative ? r : null,
                        ariaRadioEl: !isNative && r.getAttribute?.('role') === 'radio' ? r : null,
                        clickTargetEl
                    };
                });

                if (orch?.actionExecutor && typeof orch.actionExecutor.selectRadioOption === 'function') {
                    await orch.actionExecutor.selectRadioOption(
                        { label: question, questionLabel: question, role: 'radiogroup', options: builtOptions },
                        chosenValue,
                        { isRequiredField: isRequiredGroup }
                    );
                } else if (typeof orch.selectChoiceOption === 'function') {
                    await orch.selectChoiceOption(
                        {
                            label: question,
                            questionLabel: question,
                            type: 'radio',
                            required: isRequiredGroup,
                            element: radios[0],
                            options: builtOptions
                        },
                        chosenValue,
                        { isRequiredField: isRequiredGroup }
                    );
                } else {
                    const targetVal = chosenValue.toLowerCase();
                    const matchIdx = builtOptions.findIndex(o => {
                        const optTxt = (o.label || '').toLowerCase();
                        return optTxt === targetVal || optTxt.startsWith(targetVal) || targetVal.startsWith(optTxt);
                    });
                    if (matchIdx < 0) continue;
                    const optItem = builtOptions[matchIdx];
                    const clickTarget = optItem.clickTargetEl || optItem.inputEl;

                    if (cursor) await cursor.moveTo(clickTarget);
                    await orch.trustedClick(clickTarget);
                    if (optItem.inputEl) {
                        optItem.inputEl.checked = true;
                        optItem.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                        optItem.inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                        if (typeof optItem.inputEl.click === 'function') optItem.inputEl.click();
                    }
                }
                await this.humanDelay(100, 200);
            }
        }

        // 2. Text, Numeric, Textarea, Select Inputs (keep 0x0 checkboxes whose <label> is visible, exclude other hidden/aria-hidden inputs)
        const rawInputs = Array.from(modal.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="file"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"])'));
        const inputs = rawInputs.filter((el) => {
            if (!el) return false;
            if (el.type === 'hidden' || (typeof el.getAttribute === 'function' && (String(el.getAttribute('type') || '').toLowerCase() === 'hidden' || el.getAttribute('aria-hidden') === 'true'))) {
                return false;
            }
            const hiddenParent = typeof el.closest === 'function' ? el.closest('[aria-hidden="true"]') : null;
            if (hiddenParent && hiddenParent.getAttribute?.('aria-hidden') === 'true') return false;
            if (typeof el.getBoundingClientRect === 'function') {
                const r = el.getBoundingClientRect();
                if (r && (r.width === 0 || r.height === 0)) {
                    if (el.type === 'checkbox') {
                        const lbl = (typeof orch.getChoiceClickTarget === 'function' ? orch.getChoiceClickTarget(el) : null);
                        if (lbl && lbl !== el && typeof lbl.getBoundingClientRect === 'function') {
                            const lr = lbl.getBoundingClientRect();
                            if (lr && lr.width > 0 && lr.height > 0) return true;
                        }
                    }
                    return false;
                }
            }
            return true;
        });
        for (const el of inputs) {
            if (typeof orch.waitIfPaused === 'function') await orch.waitIfPaused();
            if (!orch.isRunning) return;
            const elUid = el.getAttribute?.('data-agent-uid') || el.getAttribute?.('data-agent-id') || '';
            if (elUid && orch.sessionSkippedUids?.has?.(elUid)) continue;
            const label = this.extractModalFieldLabel(el, modal);

            // Checkbox handling (Unfollow company / Terms)
            if (el.type === 'checkbox') {
                if (this.unfollowCompany && /follow/i.test(label) && el.checked) {
                    if (cursor) await cursor.moveTo(el);
                    await orch.trustedClick(el);
                } else if (!el.checked && (el.required || /agree|acknowledge|confirm|certify|terms|privacy/i.test(label))) {
                    if (cursor) await cursor.moveTo(el);
                    await orch.trustedClick(el);
                    if (!el.checked && typeof el.click === 'function') el.click();
                }
                continue;
            }

            const existingState = this.getFieldValidationState(el, modal);

            // Skip fields that already have valid user data
            if (!isRepair && el.value && String(el.value).trim() !== '' && el.tagName !== 'SELECT' && !existingState.hasError) continue;
            if (!isRepair && el.tagName === 'SELECT' && el.value && !/select an option/i.test(el.options?.[el.selectedIndex]?.text || '') && !existingState.hasError) {
                continue;
            }

            // In repair mode: leave already-valid fields untouched, ONLY fix empty or erroring fields!
            if (isRepair && el.value && String(el.value).trim() !== '' && el.tagName !== 'SELECT') {
                if (!existingState.hasError) continue;
                await this.repairFieldWithNumericOrShortFallback(el, modal, label, el.value, brain, existingState);
                continue;
            }

            const constraints = this.extractFieldConstraints(el, modal);

            const isCountryField = /\bcountry\b/i.test(label) && !/\b(code|dial|prefix|isd|phone|mobile|tel)\b/i.test(label);

            // Numeric Experience & Salary Screening Questions (evidence-only: never fabricate '2'; never run on Country fields)
            if (
                !isCountryField && (
                    /\b(?:how\s*many\s*(?:years|months)|years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*years|how\s*long\s*(?:have\s*you\s*been|did\s*you)|years?\s*(?:coding|programming|developing)|(?:current|expected|desired|present|annual|base|monthly)?\s*(?:salary|ctc|compensation|remuneration|package|pay))\b/i.test(label) ||
                    constraints.pattern === '[0-9]*' ||
                    el.type === 'number' ||
                    constraints.isNumeric)
            ) {
                const numericVal = brain && typeof brain.deriveNumericOrShortFallback === 'function'
                    ? brain.deriveNumericOrShortFallback(label, '', { ...constraints, forceNumeric: true, element: el })
                    : (brain?.profile?.years_of_experience ? String(parseInt(brain.profile.years_of_experience, 10) || '') : null);
                if (numericVal && /^\d+(?:\.\d+)?$/.test(numericVal)) {
                    if (cursor) await cursor.moveTo(el);
                    await orch.trustedClick(el);
                    this.setNativeValue(el, numericVal);
                    if (typeof el.dispatchEvent === 'function') {
                        try { el.dispatchEvent(new Event('blur', { bubbles: true })); } catch (e) { }
                    }
                    await this.humanDelay(60, 120);
                    // Bidirectional check: if integer was rejected by this field -> immediately replace with concise text!
                    const postNumState = this.getFieldValidationState(el, modal);
                    if (postNumState.hasError) {
                        await this.repairFieldWithNumericOrShortFallback(el, modal, label, numericVal, brain, postNumState);
                    } else if (brain && typeof brain.saveToMemory === 'function') {
                        brain.saveToMemory(label, numericVal, { element: el });
                    }
                    continue;
                }
            }

            // Standard resolution via PersonalAgentBrain (passing extracted constraints!)
            const options = el.tagName === 'SELECT'
                ? Array.from(el.options).map((o) => (o.text || o.innerText || '').trim()).filter((t) => t && !/select an option/i.test(t))
                : [];

            let res = null;
            if (brain) {
                res = await brain.resolveAnswer(
                    {
                        label,
                        type: el.tagName === 'SELECT' ? 'select' : (el.type || 'text'),
                        name: el.name || el.id || '',
                        options,
                        element: el,
                        maxLength: constraints.maxLength,
                        isNumeric: constraints.isNumeric,
                        inputMode: constraints.inputMode,
                        pattern: constraints.pattern
                    },
                    { ...jobContext, virtualCursor: cursor }
                );
            }

            let val = res?.value;
            const isReqField = Boolean(
                el.required ||
                el.getAttribute?.('aria-required') === 'true' ||
                /\*/.test(label) ||
                /\brequired\b/i.test(label)
            );

            // In repair or missing-evidence state: NEVER fabricate '600000', '0', or 'N/A'.
            // Prompt user interactively ONLY when required (*), otherwise skip cleanly.
            if (val === null || val === undefined || String(val).trim() === '') {
                if (isRepair && brain && typeof brain.deriveNumericOrShortFallback === 'function' && /salary|ctc|compensation|notice|experience|years|how\s*long|gpa|cgpa/i.test(label)) {
                    val = brain.deriveNumericOrShortFallback(label, '', { ...constraints, forceNumeric: true, element: el });
                }
                if ((val === null || val === undefined || String(val).trim() === '') && isReqField && cursor && typeof cursor.askUser === 'function') {
                    const askChips = options.length > 0
                        ? options.slice(0, 8)
                        : (isCountryField ? ['India', 'United States', 'United Kingdom', 'Canada', 'Germany', 'Australia'] : []);
                    const userChoice = (typeof orch.promptUserForField === 'function')
                        ? await orch.promptUserForField(
                            label ? `${label.replace(/[\*:]+/g, '').trim()} (*)` : 'Required Field (*)',
                            askChips,
                            { label, element: el, uid: elUid }
                        )
                        : await cursor.askUser(
                            label ? `${label.replace(/[\*:]+/g, '').trim()} (*)` : 'Required Field (*)',
                            askChips
                        );
                    if (userChoice && String(userChoice).trim() !== '') {
                        val = String(userChoice).trim();
                        if (brain && typeof brain.saveToMemory === 'function') {
                            brain.saveToMemory(label, val, { element: el, type: el.tagName === 'SELECT' ? 'select' : (el.type || 'text'), options }, { userConfirmed: true });
                        }
                    }
                }
            }

            if (val === null || val === undefined || String(val).trim() === '') continue;
            val = String(val).trim();
            if (brain && typeof brain.isValidAnswerForField === 'function' && !brain.isValidAnswerForField(val, label, { element: el, type: el.type || 'text', options })) {
                continue;
            }

            if (cursor) await cursor.moveTo(el);

            if (el.tagName === 'SELECT') {
                const matchOpt = Array.from(el.options).find((o) => (o.text || '').trim().toLowerCase() === val.toLowerCase()) ||
                    Array.from(el.options).find((o) => (o.text || '').trim().toLowerCase().includes(val.toLowerCase()));
                if (matchOpt) {
                    el.value = matchOpt.value;
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                }
            } else if (typeof orch.isSearchableCombobox === 'function' && orch.isSearchableCombobox(el) && typeof orch.fillSearchableCombobox === 'function') {
                const comboOk = await orch.fillSearchableCombobox(el, val, { label, options, required: isReqField, type: 'custom-select' }, isReqField);
                if (comboOk && brain && typeof brain.saveToMemory === 'function') {
                    brain.saveToMemory(label, el.value || val, { element: el });
                }
            } else {
                await orch.trustedClick(el);
                if (cursor && typeof cursor.type === 'function') {
                    await cursor.type(el, val);
                } else {
                    this.setNativeValue(el, val);
                }
                if (typeof el.dispatchEvent === 'function') {
                    try { el.dispatchEvent(new Event('blur', { bubbles: true })); } catch (e) { }
                }
                if (typeof orch.ensureDropdownSelectionAndDismiss === 'function') {
                    await orch.ensureDropdownSelectionAndDismiss(el, val, label);
                }

                // Real-time post-fill validation check: if LinkedIn immediately flags Invalid input / counter overflow, auto-repair to numeric!
                await this.humanDelay(60, 110);
                const postState = this.getFieldValidationState(el, modal);
                if (postState.hasError) {
                    await this.repairFieldWithNumericOrShortFallback(el, modal, label, val, brain, postState);
                } else if (brain && typeof brain.saveToMemory === 'function') {
                    brain.saveToMemory(label, val, { element: el });
                }
            }
            await this.humanDelay(50, 100);
        }
    }

    findModalButton(modal, regex) {
        let buttons = [];
        try {
            if (typeof modal.querySelectorAll === 'function') {
                buttons = Array.from(modal.querySelectorAll('button'));
            }
        } catch (e) { }
        if (buttons.length === 0) {
            buttons = this.queryAllDeep('button, a[role="button"]', modal);
        }
        for (const b of buttons) {
            if (b.disabled || b.getAttribute?.('aria-disabled') === 'true') continue;
            if (typeof b.getBoundingClientRect === 'function') {
                const r = b.getBoundingClientRect();
                if (r.width === 0 && r.height === 0) continue;
            }
            const txt = ((b.getAttribute?.('aria-label') || '') + ' ' + (b.innerText || b.textContent || '')).replace(/\s+/g, ' ').trim();
            if (regex.test(txt)) return b;
        }
        return null;
    }

    async dismissModal(modal) {
        const dismissBtn = modal?.querySelector('button[aria-label="Dismiss"], button.artdeco-modal__dismiss') ||
            this.queryAllDeep('button[aria-label="Dismiss"]')[0];
        if (dismissBtn) {
            await this.orchestrator.trustedClick(dismissBtn);
            await this.humanDelay(300, 500);
            const discardBtn = this.queryAllDeep('button[data-control-name="discard_application_confirm_btn"], button[data-test-dialog-primary-btn]')
                .find((b) => /discard/i.test(b.innerText || b.textContent || ''));
            if (discardBtn) {
                await this.orchestrator.trustedClick(discardBtn);
                await this.humanDelay(300, 500);
            }
        }
    }

    async processEasyApplyModal(jobContext = {}) {
        const orch = this.orchestrator;
        const modal = await this.waitForEasyApplyModal(5000);
        if (!modal) return { status: 'no_modal' };

        const { company, jobTitle } = this.extractJobMeta(modal);
        console.log(`[LinkedInEasyApply] 🚀 Processing modal for "${jobTitle}" at ${company}...`);

        const MAX_STEPS = 12;
        for (let step = 1; step <= MAX_STEPS; step++) {
            if (!orch.isRunning) return { status: 'stopped' };
            if (this.detectSecurityChallenge()) return { status: 'security_challenge' };

            const activeModal = this.findEasyApplyModal() || modal;
            await this.ensureResumeSelected(activeModal);
            await this.fillModalStep(activeModal, { ...jobContext, company, jobTitle });

            // Scroll modal content down ONLY if ExecutionGateController allows programmatic scrolling
            const modalContent = activeModal.querySelector('.jobs-easy-apply-content, .artdeco-modal__content');
            const gateScroll = this.executionGate || (typeof window !== 'undefined' ? window.ExecutionGateController?.getShared?.() : null);
            if (modalContent && (!gateScroll || gateScroll.canProgrammaticScroll?.()) && typeof modalContent.scrollTo === 'function') {
                modalContent.scrollTo({ top: modalContent.scrollHeight, behavior: 'smooth' });
            }
            await this.humanDelay(200, 350);

            // 1. Check for Submit Application Button
            const submitBtn = this.findModalButton(activeModal, /submit\s*application/i);
            if (submitBtn) {
                if (!this.autoSubmit) {
                    await this.recordJobToKanban(company, jobTitle, window.location.href, 'ready_for_review');
                    return { status: 'ready_for_review', company, jobTitle };
                }
                if (gateScroll?.safeScrollIntoView) gateScroll.safeScrollIntoView(submitBtn);
                else if (typeof submitBtn.scrollIntoView === 'function') submitBtn.scrollIntoView({ block: 'nearest' });
                if (orch.cursor) await orch.cursor.moveTo(submitBtn);
                await orch.trustedClick(submitBtn);
                if (typeof submitBtn.click === 'function') submitBtn.click();
                await this.humanDelay(800, 1400);

                const doneDismiss = this.queryAllDeep('button[aria-label="Dismiss"], button.artdeco-modal__dismiss')[0];
                if (doneDismiss) {
                    await orch.trustedClick(doneDismiss);
                }
                await this.recordJobToKanban(company, jobTitle, window.location.href, 'applied');
                return { status: 'submitted', company, jobTitle };
            }

            // 2. Check for Next or Review Button (with primary button fallback)
            let nextOrReviewBtn = this.findModalButton(activeModal, /review\s*your\s*application|continue\s*to\s*next\s*step|\bnext\b|\breview\b/i);
            if (!nextOrReviewBtn) {
                // Fail-safe: In LinkedIn modals, the primary action button is styled with artdeco-button--primary in the footer
                const footer = activeModal.querySelector('footer, .artdeco-modal__actionbar');
                if (footer) {
                    nextOrReviewBtn = footer.querySelector('button.artdeco-button--primary:not([disabled])');
                }
            }

            if (!nextOrReviewBtn) {
                console.warn('[LinkedInEasyApply] No Next or Submit button found, dismissing modal.');
                await this.dismissModal(activeModal);
                return { status: 'stuck_no_next_btn', company, jobTitle };
            }

            if (gateScroll?.safeScrollIntoView) gateScroll.safeScrollIntoView(nextOrReviewBtn);
            else if (typeof nextOrReviewBtn.scrollIntoView === 'function') nextOrReviewBtn.scrollIntoView({ block: 'nearest' });
            if (orch.cursor) await orch.cursor.moveTo(nextOrReviewBtn);
            await orch.trustedClick(nextOrReviewBtn);
            if (typeof nextOrReviewBtn.click === 'function') nextOrReviewBtn.click();
            if (this.behaviorSimulator && typeof this.behaviorSimulator.interStepDelay === 'function') {
                await this.behaviorSimulator.interStepDelay(this.abortSignal);
            } else {
                await this.humanDelay(400, 700);
            }

            // Validation Error Recovery Check (up to 2 automatic numeric/constraint repair passes)
            let hasError = activeModal.querySelector('.artdeco-inline-feedback--error, [data-test-form-element-error], .fb-dash-form-element--error');
            if (hasError && step >= 1) {
                for (let repairAttempt = 1; repairAttempt <= 2 && hasError; repairAttempt++) {
                    console.log(`[LinkedInEasyApply] ⚠️ Form validation feedback encountered (attempt ${repairAttempt}/2), applying numeric/constraint repair...`);
                    await this.fillModalStep(activeModal, { ...jobContext, company, jobTitle }, true);
                    await this.humanDelay(250, 450);
                    await orch.trustedClick(nextOrReviewBtn);
                    if (typeof nextOrReviewBtn.click === 'function') nextOrReviewBtn.click();
                    await this.humanDelay(500, 900);
                    hasError = activeModal.querySelector('.artdeco-inline-feedback--error, [data-test-form-element-error], .fb-dash-form-element--error');
                }
                if (hasError) {
                    await this.dismissModal(activeModal);
                    return { status: 'validation_error', company, jobTitle };
                }
            }
        }

        await this.dismissModal(this.findEasyApplyModal());
        return { status: 'max_steps_exceeded' };
    }

    async run(options = {}) {
        const orch = this.orchestrator;
        this.maxApplications = options.maxApplications || 15;
        if (typeof options.unfollowCompany === 'boolean') this.unfollowCompany = options.unfollowCompany;
        if (typeof options.autoSubmit === 'boolean') this.autoSubmit = options.autoSubmit;

        this.emitProgress('Starting LinkedIn Easy Apply...');

        // 1. Direct Execution: Check if Easy Apply Modal is ALREADY open
        if (this.findEasyApplyModal()) {
            this.emitProgress('Found active Easy Apply modal, filling fields...');
            const res = await this.processEasyApplyModal({ platform: 'LinkedIn Easy Apply' });
            if (res.status === 'submitted') {
                this.appliedCount++;
                orch.stats.filled++;
            } else if (res.status === 'ready_for_review') {
                this.emitProgress('Paused at Submit for your review.');
                return { applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount, status: 'ready_for_review' };
            } else {
                this.failedCount++;
            }
            this.emitProgress(`Finished active modal (${res.status}).`);
            return { applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount, status: res.status };
        }

        // 2. Priority Action: Check if an Easy Apply Button is ALREADY visible on the current job view!
        // When viewing a job (e.g. /jobs/view/... or selected in main pane), apply to it FIRST before anything else!
        const isSingleJobView = (typeof window !== 'undefined' && window.location?.href?.includes('/jobs/view/')) || !this.hasJobSearchFeed();
        const currentEasyApplyBtn = this.findEasyApplyButton();

        if (currentEasyApplyBtn) {
            this.emitProgress('Applying to current LinkedIn job...');
            if (orch.cursor) await orch.cursor.moveTo(currentEasyApplyBtn);
            await orch.trustedClick(currentEasyApplyBtn);
            if (typeof currentEasyApplyBtn.click === 'function') currentEasyApplyBtn.click();
            await this.humanDelay(800, 1400);

            const res = await this.processEasyApplyModal({ platform: 'LinkedIn Easy Apply' });
            if (res.status === 'submitted') {
                this.appliedCount++;
                orch.stats.filled++;
                this.emitProgress(`Applied to job! (${this.appliedCount} applied)`);
            } else if (res.status === 'ready_for_review') {
                this.emitProgress('Paused at Submit for your review.');
                return { applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount, status: 'ready_for_review' };
            } else {
                this.failedCount++;
                this.emitProgress(`Modal finished with status: ${res.status}`);
            }

            // On a single job view, terminate immediately without scanning or scrolling to footer
            if (isSingleJobView || this.appliedCount >= this.maxApplications) {
                this.emitProgress(`Done: ${this.appliedCount} applied, ${this.skippedCount} skipped, ${this.failedCount} failed.`);
                return {
                    applied: this.appliedCount,
                    skipped: this.skippedCount,
                    failed: this.failedCount
                };
            }
        } else if (isSingleJobView) {
            this.emitProgress('No Easy Apply button found on this job view (or already applied).');
            return {
                applied: this.appliedCount,
                skipped: this.skippedCount,
                failed: this.failedCount
            };
        }

        // 3. Multi-Card Feed Loop (Only when a job feed exists)
        while (orch.isRunning && this.appliedCount < this.maxApplications) {
            if (this.detectSecurityChallenge()) {
                this.emitProgress('Paused: Security challenge or Easy Apply limit detected.');
                break;
            }

            let cards = this.scanJobCards();
            if (cards.length === 0) {
                await this.humanDelay(500, 800);
                cards = this.scanJobCards();
            }

            if (cards.length === 0) {
                // Check pagination
                const nextPageBtn = this.queryAllDeep('button[aria-label="View next page"], button.artdeco-pagination__button--next')[0];
                if (nextPageBtn && !nextPageBtn.disabled) {
                    this.emitProgress('Advancing to next LinkedIn jobs page...');
                    if (orch.cursor) await orch.cursor.moveTo(nextPageBtn);
                    await orch.trustedClick(nextPageBtn);
                    await this.humanDelay(2000, 3000);
                    continue;
                }

                this.emitProgress('No Easy Apply job cards found on this view. Ensure the "Easy Apply" filter is enabled.');
                break;
            }

            // Multi-Card Job Feed processing
            for (const { element: card, jobId } of cards) {
                if (!orch.isRunning || this.appliedCount >= this.maxApplications) break;
                if (this.detectSecurityChallenge()) break;

                this.processedJobIds.add(jobId);
                const clickTarget =
                    card.querySelector?.('a.job-card-container__link, a.job-card-list__title--link, a[href*="/jobs/view/"], a[href*="currentJobId="]') ||
                    card;

                // Keep scrolling strictly nearest via safeScrollIntoView
                const gateCard = this.executionGate || (typeof window !== 'undefined' ? window.ExecutionGateController?.getShared?.() : null);
                if (gateCard?.safeScrollIntoView) {
                    gateCard.safeScrollIntoView(card);
                } else if (typeof card.scrollIntoView === 'function') {
                    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
                if (orch.cursor) await orch.cursor.moveTo(clickTarget);
                await orch.trustedClick(clickTarget);
                if (typeof clickTarget.click === 'function') clickTarget.click();
                await this.humanDelay(900, 1500);

                const easyApplyBtn = this.findEasyApplyButton();
                if (!easyApplyBtn) {
                    this.skippedCount++;
                    this.emitProgress(`Skipped non-Easy Apply job (${this.appliedCount} applied)`);
                    continue;
                }

                this.emitProgress(`Applying to job ${this.appliedCount + 1}/${this.maxApplications}...`);
                if (orch.cursor) await orch.cursor.moveTo(easyApplyBtn);
                await orch.trustedClick(easyApplyBtn);
                if (typeof easyApplyBtn.click === 'function') easyApplyBtn.click();
                await this.humanDelay(800, 1300);

                const result = await this.processEasyApplyModal({ platform: 'LinkedIn Easy Apply', jobId });
                if (result.status === 'submitted') {
                    this.appliedCount++;
                    orch.stats.filled++;
                    this.emitProgress(`Applied to ${this.appliedCount} job(s)!`);
                } else if (result.status === 'security_challenge') {
                    this.emitProgress('Paused: LinkedIn security check detected.');
                    break;
                } else if (result.status === 'ready_for_review') {
                    this.emitProgress('Paused at Submit for your review.');
                    return { applied: this.appliedCount, skipped: this.skippedCount, failed: this.failedCount, status: 'ready_for_review' };
                } else {
                    this.failedCount++;
                    this.emitProgress(`Skipped incomplete modal (${result.status}).`);
                }

                await this.humanDelay(1200, 2000);
            }

            // Trigger LinkedIn lazy-loading by scrolling ONLY the search list container (respecting user scroll cooldown)
            const listContainer = this.queryAllDeep('.jobs-search-results-list, .scaffold-layout__list')[0];
            const gateList = this.executionGate || (typeof window !== 'undefined' ? window.ExecutionGateController?.getShared?.() : null);
            if (listContainer && (!gateList || gateList.canProgrammaticScroll?.()) && typeof listContainer.scrollBy === 'function') {
                listContainer.scrollBy({ top: 500, behavior: 'smooth' });
                await this.humanDelay(700, 1200);
            }
        }

        this.emitProgress(`Done: ${this.appliedCount} applied, ${this.skippedCount} skipped, ${this.failedCount} failed.`);
        return {
            applied: this.appliedCount,
            skipped: this.skippedCount,
            failed: this.failedCount
        };
    }
};

if (typeof window !== 'undefined') {
    window.LinkedInEasyApplyAgent = LinkedInEasyApplyAgent;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = LinkedInEasyApplyAgent;
}
