/**
 * UniversalActionExecutor
 * Unified @eN-keyed form action dispatcher with:
 * - Strict pre-fill format gate & page-scoped usedValues deduplication
 * - Default zero-banner content-script execution (fill_text, select_combobox, select_choice, ask_user, skip)
 * - Post-fill verification & optional opt-in CDP + Vision fallback ("Enhanced Compatibility Mode")
 */

(function (globalScope) {
    function getValidator() {
        if (typeof window !== 'undefined' && typeof window.validateFieldValue === 'function') {
            return window.validateFieldValue;
        }
        if (typeof require === 'function') {
            try { return require('./agent/UniversalFormScanner.js').validateFieldValue; } catch (e) { }
        }
        return null;
    }

    class UniversalActionExecutor {
        constructor(deps = {}) {
            this.orchestrator = deps.orchestrator || null;
            this.snapshotEngine = deps.snapshotEngine || null;
            this.brain = deps.brain || deps.orchestrator?.brain || null;
            this.cursor = deps.cursor || deps.orchestrator?.cursor || null;
            const GatePkg = (typeof window !== 'undefined' && window.ExecutionGateController)
                ? window.ExecutionGateController
                : (typeof require === 'function' ? (() => { try { return require('./agent/ExecutionGateController.js').ExecutionGateController; } catch (e) { return null; } })() : null);
            this.executionGate = deps.executionGate || deps.orchestrator?.executionGate || (GatePkg?.getShared ? GatePkg.getShared() : null);
            this._validateFieldValue = getValidator();
        }

        setDependencies(deps = {}) {
            if (deps.orchestrator) this.orchestrator = deps.orchestrator;
            if (deps.snapshotEngine) this.snapshotEngine = deps.snapshotEngine;
            if (deps.brain) this.brain = deps.brain;
            if (deps.cursor) this.cursor = deps.cursor;
            if (deps.executionGate) this.executionGate = deps.executionGate;
        }

        async isEnhancedCompatibilityEnabled(context = {}) {
            if (typeof context.enhancedCompatibilityMode === 'boolean') {
                return context.enhancedCompatibilityMode;
            }
            if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
                try {
                    const data = await new Promise((resolve) => {
                        chrome.storage.local.get(['enhancedCompatibilityMode'], (res) => resolve(res || {}));
                    });
                    return data.enhancedCompatibilityMode === true;
                } catch (e) { }
            }
            return false;
        }

        _validateValue(value, descriptor, usedValues, intentOverride = '') {
            if (value === null || value === undefined) return false;
            let valStr = String(value).trim();
            if (!valStr || /^unknown$/i.test(valStr)) return false;

            const label = descriptor?.accessibleName || descriptor?.label || '';
            const intent = intentOverride || descriptor?.intent || '';

            const isUrlField = this.brain && typeof this.brain._isUrlLikeField === 'function'
                ? this.brain._isUrlLikeField(label, intent, descriptor || {})
                : (descriptor?.type === 'url' || descriptor?.inputType === 'url' || descriptor?.autocomplete === 'url');
            if (isUrlField && this.brain && typeof this.brain.normalizeCandidateUrl === 'function') {
                const normUrl = this.brain.normalizeCandidateUrl(valStr);
                if (!normUrl) return false;
                valStr = normUrl;
            }

            const isChoiceWithOptions = Boolean(
                descriptor?.role === 'radiogroup' ||
                descriptor?.type === 'radio' ||
                descriptor?.fieldKind === 'yes_no' ||
                descriptor?.fieldKind === 'radio_group' ||
                (Array.isArray(descriptor?.options) && descriptor.options.some(o => {
                    const t = String(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).trim().toLowerCase();
                    return t === valStr.toLowerCase();
                }))
            );

            if (this.brain && typeof this.brain.isValidAnswerForField === 'function') {
                const qKind = typeof this.brain.classifyQuestionKind === 'function'
                    ? this.brain.classifyQuestionKind(label, descriptor || {})
                    : 'FACTUAL_PROFILE';
                if (!this.brain.isValidAnswerForField(valStr, label, { ...(descriptor || {}), intent, questionKind: qKind, usedValues })) {
                    return false;
                }
            }
            if (!isChoiceWithOptions && typeof this._validateFieldValue === 'function' && intent) {
                if (!this._validateFieldValue(intent, valStr, { usedValues })) {
                    return false;
                }
            }
            return true;
        }

        _writeTextNative(el, valStr) {
            if (!el) return false;
            if (this.orchestrator && typeof this.orchestrator._beginFillPass === 'function') {
                this.orchestrator._beginFillPass();
            }
            try {
                if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
                    el.textContent = valStr;
                } else {
                    try {
                        const proto = Object.getPrototypeOf(el);
                        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                            || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set)
                            || (typeof window !== 'undefined' && window.HTMLTextAreaElement && Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set);
                        if (setter) setter.call(el, valStr);
                        else el.value = valStr;
                    } catch (e) {
                        el.value = valStr;
                    }
                }
                el.dispatchEvent?.(new Event('input', { bubbles: true }));
                el.dispatchEvent?.(new Event('change', { bubbles: true }));
                el.dispatchEvent?.(new Event('blur', { bubbles: true }));
                return true;
            } finally {
                if (this.orchestrator && typeof this.orchestrator._endFillPass === 'function') {
                    this.orchestrator._endFillPass();
                }
            }
        }

        _verifyActionCommitted(descriptor, el, action, value) {
            if (!el && !descriptor) return false;
            if (action === 'skip') return true;
            if (action === 'select_choice' || descriptor?.role === 'radiogroup' || descriptor?.role === 'checkbox' || descriptor?.role === 'switch') {
                if (descriptor?.role === 'radiogroup' && Array.isArray(descriptor.options)) {
                    return descriptor.options.some(o => o.inputEl?.checked || o.inputEl?.getAttribute?.('aria-checked') === 'true' || o.clickTargetEl?.getAttribute?.('aria-checked') === 'true');
                }
                return Boolean(el?.checked || el?.getAttribute?.('aria-checked') === 'true');
            }
            if (descriptor?.tagName === 'SELECT') {
                const selectedTxt = el.options?.[el.selectedIndex]?.text || el.value || '';
                return Boolean(String(selectedTxt).trim() && !/^(?:select|choose|--)$/i.test(selectedTxt.trim()));
            }
            const cur = String(el?.value ?? el?.textContent ?? '').trim();
            return cur.length > 0;
        }

        async _buildAskChips(descriptor, intent) {
            const label = descriptor?.accessibleName || descriptor?.label || '';
            let opts = Array.isArray(descriptor?.options)
                ? descriptor.options.map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean)
                : [];
            if (opts.length === 0 && (intent === 'country' || (/\bcountry\b/i.test(label) && !/\b(code|dial|prefix|isd)\b/i.test(label)))) {
                opts = ['India', 'United States', 'United Kingdom', 'Canada', 'Germany', 'Australia'];
            } else if (opts.length === 0 && descriptor?.role === 'checkbox') {
                opts = ['I agree', 'Decline'];
            } else if (opts.length === 0 && (descriptor?.role === 'radiogroup' || /^(?:are|is|do|does|did|have|has|will|can|should|would)\b/i.test(label))) {
                opts = ['Yes', 'No'];
            }
            return opts.slice(0, 8);
        }

        _markSkippedRadioGroup(descriptor, el) {
            if (!this.skippedRadioGroups) this.skippedRadioGroups = new Set();
            if (descriptor?.uid) {
                this.skippedRadioGroups.add(descriptor.uid);
                this.orchestrator?.skippedRadioGroups?.add?.(descriptor.uid);
                this.orchestrator?.sessionSkippedUids?.add?.(descriptor.uid);
            }
            const targetOutlineEl = descriptor?.groupEl || el;
            if (targetOutlineEl && targetOutlineEl.style) {
                try { targetOutlineEl.style.outline = '1.5px dashed rgba(217, 119, 87, 0.55)'; } catch (e) { }
            }
        }

        /**
         * Phase 3: Multi-Layer Progressive Radio Click & Verification
         * Scrolls into view, checks selection state after each layer, and stops immediately once selected:
         * 1. Full pointer & mouse sequence (pointerover, mouseover, pointerdown, mousedown, focus, mouseup, click) with center (clientX, clientY)
         * 2. Direct input.click() + HTMLInputElement.prototype checked setter + bubbling input/change/ngModelChange events
         * 3. WAI-ARIA Space keydown/keyup activation on focused radio element
         * 4. Optional CDP trusted hardware click (CDP_TRUSTED_CLICK) when Enhanced Compatibility Mode is enabled
         */
        async forceSelectRadioOption(option, options = {}) {
            if (!option) return false;
            const rawTarget = option.clickTargetEl || option.ariaRadioEl || option.inputEl;
            const inputEl = option.inputEl || null;
            const ariaRadioEl = option.ariaRadioEl || (rawTarget?.getAttribute?.('role') === 'radio' ? rawTarget : null);

            // Avoid targets with pointer-events: none unless no fallback exists
            let clickTargetEl = rawTarget;
            const hasPointerNone = (node) => {
                if (!node) return false;
                try {
                    if (node.style?.pointerEvents === 'none') return true;
                    if (typeof getComputedStyle === 'function' && typeof window !== 'undefined' && node instanceof (window.Element || Object)) {
                        return getComputedStyle(node)?.pointerEvents === 'none';
                    }
                } catch (e) { }
                return false;
            };
            if (clickTargetEl && hasPointerNone(clickTargetEl)) {
                clickTargetEl = ariaRadioEl && !hasPointerNone(ariaRadioEl)
                    ? ariaRadioEl
                    : (inputEl && !hasPointerNone(inputEl) ? inputEl : (clickTargetEl.parentElement || clickTargetEl));
            }

            if (!clickTargetEl && !inputEl) return false;

            const isOptionSelected = () => Boolean(
                inputEl?.checked === true ||
                ariaRadioEl?.getAttribute?.('aria-checked') === 'true' ||
                clickTargetEl?.getAttribute?.('aria-checked') === 'true' ||
                clickTargetEl?.getAttribute?.('aria-pressed') === 'true' ||
                clickTargetEl?.classList?.contains?.('selected') ||
                ariaRadioEl?.classList?.contains?.('selected')
            );

            if (isOptionSelected()) return true;

            const sleepMs = (ms) => {
                if (this.executionGate && (this.orchestrator?.isRunning || this.executionGate.status === 'RUNNING' || this.executionGate.status === 'PAUSED') && typeof this.executionGate.interruptibleSleep === 'function') {
                    return this.executionGate.interruptibleSleep(ms);
                }
                return (this.cursor && typeof this.cursor.sleep === 'function')
                    ? this.cursor.sleep(ms)
                    : new Promise(r => setTimeout(r, ms));
            };

            // Scroll option container into view ONLY if outside comfortable viewport bounds
            const scrollEl = clickTargetEl || ariaRadioEl || inputEl;
            try {
                if (scrollEl && typeof scrollEl.getBoundingClientRect === 'function') {
                    const r = scrollEl.getBoundingClientRect();
                    const vh = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 800;
                    if (r.top < 80 || r.bottom > Math.max(120, vh - 100)) {
                        scrollEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
                    }
                } else {
                    scrollEl?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
                }
            } catch (e) { }

            // Compute center coordinates (clientX, clientY)
            const rectNode = (clickTargetEl && typeof clickTargetEl.getBoundingClientRect === 'function') ? clickTargetEl : inputEl;
            const rect = rectNode && typeof rectNode.getBoundingClientRect === 'function' ? rectNode.getBoundingClientRect() : null;
            const clientX = rect ? Math.round((rect.left || 0) + ((rect.width || 0) / 2)) : 0;
            const clientY = rect ? Math.round((rect.top || 0) + ((rect.height || 0) / 2)) : 0;

            // Step 1: Full pointer + mouse + focus + click sequence on visible label / wrapper
            const targetNode = clickTargetEl || inputEl;
            if (typeof targetNode.dispatchEvent === 'function') {
                for (const evType of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'focus', 'mouseup', 'click']) {
                    if (evType === 'focus') {
                        try { targetNode.focus?.(); } catch (e) { }
                    }
                    try {
                        const Ctor = (evType.startsWith('pointer') && typeof PointerEvent !== 'undefined')
                            ? PointerEvent
                            : (typeof MouseEvent !== 'undefined' ? MouseEvent : (typeof Event !== 'undefined' ? Event : null));
                        if (Ctor) {
                            const evObj = new Ctor(evType, {
                                bubbles: true,
                                cancelable: true,
                                clientX,
                                clientY,
                                view: typeof window !== 'undefined' ? window : undefined
                            });
                            if (typeof evObj.clientX !== 'number') {
                                try {
                                    Object.defineProperty(evObj, 'clientX', { value: clientX, configurable: true });
                                    Object.defineProperty(evObj, 'clientY', { value: clientY, configurable: true });
                                } catch (e) { }
                            }
                            targetNode.dispatchEvent(evObj);
                        }
                    } catch (e) { }
                }
            }
            if (!isOptionSelected() && Object.prototype.hasOwnProperty.call(targetNode, 'click') && typeof targetNode.click === 'function') {
                try { targetNode.click(); } catch (e) { }
            }

            if (isOptionSelected()) return true;
            await sleepMs(options.verifyDelayMs ?? 60);
            if (isOptionSelected()) return true;

            // Step 2: Direct click + native prototype checked setter + bubbling input/change/ngModelChange on <input type="radio">
            if (inputEl && inputEl.tagName === 'INPUT') {
                try {
                    if (typeof inputEl.click === 'function') inputEl.click();
                } catch (e) { }
                if (!isOptionSelected()) {
                    try {
                        const desc = (typeof HTMLInputElement !== 'undefined' && Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked'))
                            || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked'));
                        if (desc && desc.set) desc.set.call(inputEl, true);
                        else inputEl.checked = true;
                    } catch (e) {
                        inputEl.checked = true;
                    }
                    if (typeof Event !== 'undefined' && typeof inputEl.dispatchEvent === 'function') {
                        try { inputEl.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { }
                        try { inputEl.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) { }
                        try { inputEl.dispatchEvent(new Event('ngModelChange', { bubbles: true })); } catch (e) { }
                    }
                }
                if (isOptionSelected()) return true;
                await sleepMs(options.verifyDelayMs ?? 40);
                if (isOptionSelected()) return true;
            }

            // Step 3: WAI-ARIA Space keydown/keyup activation on focused radio / label
            const kbdTarget = ariaRadioEl || clickTargetEl || inputEl;
            if (kbdTarget) {
                try { kbdTarget.focus?.(); } catch (e) { }
                const KbdCtor = typeof KeyboardEvent !== 'undefined' ? KeyboardEvent : Event;
                try {
                    kbdTarget.dispatchEvent?.(new KbdCtor('keydown', { key: ' ', code: 'Space', keyCode: 32, which: 32, bubbles: true, cancelable: true }));
                    kbdTarget.dispatchEvent?.(new KbdCtor('keyup', { key: ' ', code: 'Space', keyCode: 32, which: 32, bubbles: true, cancelable: true }));
                } catch (e) { }
                if (isOptionSelected()) return true;
                await sleepMs(40);
                if (isOptionSelected()) return true;
            }

            // Step 4: Optional CDP hardware-trusted click escalation when Enhanced Compatibility Mode is enabled
            const cdpEnabled = await this.isEnhancedCompatibilityEnabled(options);
            if (cdpEnabled && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                const sendMsg = (msg) => {
                    if (typeof window !== 'undefined' && window.jobOrbitBridge) {
                        return window.jobOrbitBridge.sendMessageAsync(msg);
                    }
                    return new Promise((resolve) => {
                        try {
                            chrome.runtime.sendMessage(msg, (res) => {
                                void chrome.runtime?.lastError;
                                resolve(res || { success: false });
                            });
                        } catch (e) { resolve({ success: false }); }
                    });
                };
                const cdpRes = await sendMsg({ type: 'CDP_TRUSTED_CLICK', x: clientX, y: clientY, oneShot: true });
                if (cdpRes && cdpRes.success) {
                    await sleepMs(60);
                    if (isOptionSelected()) return true;
                }
            }

            return isOptionSelected();
        }

        async selectRadioOption(groupDescriptor, targetValue, options = {}) {
            const choiceItems = Array.isArray(groupDescriptor?.options) ? groupDescriptor.options : [];
            if (choiceItems.length === 0 || targetValue === null || targetValue === undefined || String(targetValue).trim() === '') {
                return { success: false, skipped: true, reason: 'no_profile_evidence' };
            }

            const want = String(targetValue).trim().toLowerCase();
            const labelOf = (o) => String(o.optionLabel || o.label || o.value || '').trim();
            const normStr = (s) => String(s || '').toLowerCase()
                .replace(/[\u2018\u2019]/g, "'")
                .replace(/\b(b\.?\s*tech|b\.?\s*e\.?|b\.?\s*sc?|bachelor(?:'?s)?(?:\s+degree)?|undergraduate)\b/g, 'bachelor degree')
                .replace(/\b(m\.?\s*tech|m\.?\s*sc?|master(?:'?s)?(?:\s+degree)?|postgraduate)\b/g, 'master degree')
                .replace(/\s+/g, ' ').trim();

            let matched = choiceItems.find(o => labelOf(o).toLowerCase() === want || String(o.value || '').trim().toLowerCase() === want);
            if (!matched) {
                const nWant = normStr(want);
                matched = choiceItems.find(o => normStr(labelOf(o)) === nWant);
            }
            if (!matched && Number.isFinite(Number(want)) && this.brain && typeof this.brain.matchNumericBracket === 'function') {
                const bracketLbl = this.brain.matchNumericBracket(choiceItems, Number(want));
                if (bracketLbl !== null) {
                    matched = choiceItems.find(o => labelOf(o) === bracketLbl || String(o.value) === String(bracketLbl));
                }
            }
            if (!matched && /^(yes|true|y|no|false|n)$/i.test(want)) {
                const isYes = /^(yes|true|y)$/i.test(want);
                matched = choiceItems.find(o => isYes ? /^(yes|true|y)$/i.test(labelOf(o)) : /^(no|false|n)$/i.test(labelOf(o)));
            }
            if (!matched && this.orchestrator && typeof this.orchestrator.pickBestDropdownOption === 'function') {
                const ranked = this.orchestrator.pickBestDropdownOption(
                    choiceItems.map(o => ({ ...o, label: labelOf(o) })),
                    String(targetValue),
                    groupDescriptor.questionLabel || groupDescriptor.label || ''
                );
                if (ranked?.element) {
                    matched = choiceItems.find(o => labelOf(o) === labelOf(ranked.element));
                }
            }
            if (!matched) {
                return { success: false, skipped: true, reason: 'option_not_matched' };
            }

            const finalChecked = await this.forceSelectRadioOption(matched, options);
            matched.isChecked = finalChecked;
            matched.checked = finalChecked;
            return {
                success: finalChecked,
                checked: finalChecked,
                optionLabel: labelOf(matched),
                optionIndex: matched.optionIndex
            };
        }

        /**
         * Execute an action specification keyed by @eN ref ID.
         * @param {string} rawRefId - e.g. 'e1' or '@e1'
         * @param {Object} actionSpec - { ref, action, intent, value, confidence }
         * @param {Object} context - { usedValues, pageContext, enhancedCompatibilityMode, ... }
         */
        async executeActionByRef(rawRefId, actionSpec = {}, context = {}) {
            const refId = String(rawRefId || actionSpec.ref || '').replace(/^@/, '').trim();
            const descriptor = this.snapshotEngine?.getDescriptor?.(refId) || actionSpec.descriptor || null;
            let el = this.snapshotEngine?.resolveRef?.(refId) || descriptor?.element || null;

            if (!descriptor && !el) {
                return { success: false, ref: refId, skipped: true, reason: 'missing_ref' };
            }

            const label = descriptor?.accessibleName || descriptor?.label || '';
            const cleanLabel = label.replace(/[\*:]+/g, '').trim();
            const intent = actionSpec.intent || descriptor?.intent || '';
            const usedValues = context.usedValues instanceof Set ? context.usedValues : new Set();
            const isRequired = Boolean(descriptor?.required || descriptor?.state?.required || actionSpec.required);
            let action = actionSpec.action || 'fill_text';
            let value = actionSpec.value;

            const isRadioGroupTarget = descriptor?.role === 'radiogroup' || descriptor?.type === 'radio' || descriptor?.fieldKind === 'radio_group' || descriptor?.fieldKind === 'yes_no';

            if (action === 'skip') {
                if (isRadioGroupTarget) {
                    this._markSkippedRadioGroup(descriptor, el);
                    return { success: true, ref: refId, skipped: true, action: 'skip', status: 'skipped_no_evidence', reason: actionSpec.reason || 'no_profile_evidence', uid: descriptor?.uid };
                }
                return { success: true, ref: refId, skipped: true, action: 'skip', reason: actionSpec.reason || 'skipped', uid: descriptor?.uid };
            }

            // Escalate unlabeled custom widgets directly if Enhanced Compatibility Mode is enabled
            if (descriptor && !descriptor.hasAccessibleIdentity && !el?.name && !el?.placeholder) {
                const cdpEnabled = await this.isEnhancedCompatibilityEnabled(context);
                if (cdpEnabled) {
                    const escRes = await this.escalateWithCDPAndVision(descriptor, actionSpec, context);
                    if (escRes.success) {
                        return { success: true, ref: refId, uid: descriptor.uid, value: escRes.value || value, escalated: true };
                    }
                }
            }

            // Non-blocking skip rule: if a radio group lacks profile evidence, never guess or block execution
            if (isRadioGroupTarget && (action === 'ask_user' || value === null || value === undefined || String(value).trim() === '')) {
                this._markSkippedRadioGroup(descriptor, el);
                return { success: true, ref: refId, skipped: true, action: 'skip', status: 'skipped_no_evidence', reason: 'no_profile_evidence', uid: descriptor?.uid };
            }

            // Enforce pre-fill validation gate before acting on fill/select actions
            if (action !== 'ask_user') {
                if (!this._validateValue(value, descriptor, usedValues, intent)) {
                    value = null;
                    if (isRadioGroupTarget) {
                        this._markSkippedRadioGroup(descriptor, el);
                        return { success: true, ref: refId, skipped: true, action: 'skip', reason: 'no_profile_evidence', uid: descriptor?.uid };
                    }
                    action = isRequired ? 'ask_user' : 'skip';
                }
            }

            if (action === 'skip') {
                return { success: true, ref: refId, skipped: true, action: 'skip', uid: descriptor?.uid };
            }

            if (this.executionGate && (this.orchestrator?.isRunning || this.executionGate.status === 'RUNNING' || this.executionGate.status === 'PAUSED') && typeof this.executionGate.checkpoint === 'function') {
                await this.executionGate.checkpoint();
            }
            if (this.orchestrator && typeof this.orchestrator.waitIfPaused === 'function') {
                await this.orchestrator.waitIfPaused();
            }
            if (descriptor?.uid && this.orchestrator?.sessionSkippedUids?.has(descriptor.uid)) {
                return { success: true, ref: refId, skipped: true, action: 'session_skipped', uid: descriptor.uid };
            }

            let usedAskUser = false;
            if (action === 'ask_user' || value === null || value === undefined || String(value).trim() === '') {
                if (!isRequired || !this.cursor || typeof this.cursor.askUser !== 'function') {
                    return { success: true, ref: refId, skipped: true, action: 'skip', uid: descriptor?.uid };
                }

                const chips = await this._buildAskChips(descriptor, intent);
                const promptText = cleanLabel ? `${cleanLabel} (*)` : 'Required Field (*)';
                const userAnswer = (this.orchestrator && typeof this.orchestrator.promptUserForField === 'function')
                    ? await this.orchestrator.promptUserForField(promptText, chips, { ...(descriptor || {}), element: el })
                    : await this.cursor.askUser(promptText, chips, { targetElement: el });
                usedAskUser = true;

                // Always re-query live element after askUser() in case framework re-rendered the DOM
                const refreshed = this.snapshotEngine?.resolveRef?.(refId);
                if (refreshed) {
                    el = refreshed;
                    if (descriptor) descriptor.element = refreshed;
                }

                if (!userAnswer || String(userAnswer).trim() === '') {
                    if (descriptor?.uid && this.orchestrator?.sessionSkippedUids) {
                        this.orchestrator.sessionSkippedUids.add(descriptor.uid);
                    }
                    return { success: false, ref: refId, skipped: true, action: 'ask_user_cancelled', uid: descriptor?.uid };
                }

                value = String(userAnswer).trim();
                if (!this._validateValue(value, descriptor, usedValues, intent)) {
                    return { success: false, ref: refId, skipped: true, action: 'invalid_user_input', uid: descriptor?.uid };
                }

                // Persist confirmed global facts vs company/role-specific questions
                if (this.brain && typeof this.brain.saveToMemory === 'function') {
                    const isCompanySpecific = this.orchestrator && typeof this.orchestrator.isCompanyOrRoleSpecificQuestion === 'function'
                        ? this.orchestrator.isCompanyOrRoleSpecificQuestion(cleanLabel, intent, context.pageContext || {})
                        : false;
                    this.brain.saveToMemory(
                        label || cleanLabel,
                        value,
                        { ...(descriptor || {}), intent, element: el },
                        isCompanySpecific ? { sessionOnly: true } : { userConfirmed: true }
                    );
                }

                // Choose concrete widget action for the confirmed answer
                if (descriptor?.role === 'radiogroup' || descriptor?.role === 'checkbox' || descriptor?.role === 'switch') {
                    action = 'select_choice';
                } else if (descriptor?.isCombobox || descriptor?.role === 'combobox' || (this.orchestrator?.isSearchableCombobox?.(el))) {
                    action = 'select_combobox';
                } else {
                    action = 'fill_text';
                }
            }

            const valStr = String(value).trim();
            let executedOk = false;

            if (this.orchestrator && typeof this.orchestrator._beginFillPass === 'function') {
                this.orchestrator._beginFillPass();
            }
            try {
                if (descriptor?.role === 'radiogroup' && Array.isArray(descriptor.options) && descriptor.options[0]?.clickTargetEl) {
                    const rRes = await this.selectRadioOption(descriptor, valStr, { isRequiredField: isRequired });
                    executedOk = Boolean(rRes.success);
                } else if (action === 'select_choice' || descriptor?.role === 'radiogroup' || descriptor?.role === 'checkbox' || descriptor?.role === 'switch') {
                    if (this.orchestrator && typeof this.orchestrator.selectChoiceOption === 'function') {
                        executedOk = await this.orchestrator.selectChoiceOption(
                            { ...(descriptor || {}), element: el },
                            valStr,
                            { isRequiredField: isRequired, askOnFail: false }
                        );
                    }
                    if (!executedOk && descriptor?.role === 'radiogroup' && this.orchestrator && typeof this.orchestrator.selectRadioButton === 'function') {
                        executedOk = await this.orchestrator.selectRadioButton({ ...(descriptor || {}), element: el }, valStr, isRequired);
                    }
                } else if (action === 'select_combobox' || descriptor?.isCombobox || descriptor?.role === 'combobox' || descriptor?.tagName === 'SELECT') {
                    if (descriptor?.tagName === 'SELECT') {
                        const opts = Array.from(el?.options || []);
                        const low = valStr.toLowerCase();
                        const match = opts.find(o => (o.text || o.textContent || '').trim().toLowerCase() === low || (o.value || '').trim().toLowerCase() === low) ||
                            opts.find(o => (o.text || o.textContent || '').toLowerCase().includes(low));
                        if (match) {
                            el.value = match.value;
                            el.dispatchEvent?.(new Event('input', { bubbles: true }));
                            el.dispatchEvent?.(new Event('change', { bubbles: true }));
                            el.dispatchEvent?.(new Event('blur', { bubbles: true }));
                            executedOk = true;
                        }
                    } else if (this.orchestrator && typeof this.orchestrator.fillSearchableCombobox === 'function') {
                        executedOk = await this.orchestrator.fillSearchableCombobox(
                            el,
                            valStr,
                            { ...(descriptor || {}), intent, element: el },
                            isRequired
                        );
                    } else if (this.orchestrator && typeof this.orchestrator.selectFromDropdown === 'function') {
                        executedOk = await this.orchestrator.selectFromDropdown({ ...(descriptor || {}), element: el }, valStr, isRequired);
                    }
                } else {
                    if (this.orchestrator && typeof this.orchestrator.applyInstantValue === 'function') {
                        executedOk = await this.orchestrator.applyInstantValue(el, { ...(descriptor || {}), intent, element: el }, valStr);
                    } else {
                        executedOk = this._writeTextNative(el, valStr);
                    }
                }
            } finally {
                if (this.orchestrator && typeof this.orchestrator._endFillPass === 'function') {
                    this.orchestrator._endFillPass();
                }
            }

            let verified = executedOk && this._verifyActionCommitted(descriptor, el, action, valStr);

            // Optional opt-in CDP + Vision escalation ONLY when verification fails and setting is explicitly enabled
            if (!verified) {
                const cdpEnabled = await this.isEnhancedCompatibilityEnabled(context);
                if (cdpEnabled) {
                    const escRes = await this.escalateWithCDPAndVision(descriptor, { ...actionSpec, action, value: valStr }, context);
                    if (escRes.success) {
                        executedOk = true;
                        verified = true;
                    }
                }
            }

            if (verified) {
                usedValues.add(valStr.toLowerCase());
                if (actionSpec.recordSession && !usedAskUser && this.brain && typeof this.brain.saveToMemory === 'function') {
                    this.brain.saveToMemory(label || cleanLabel, valStr, { ...(descriptor || {}), element: el }, { sessionOnly: true });
                }
            }

            return {
                success: Boolean(verified),
                ref: refId,
                uid: descriptor?.uid,
                label: label || cleanLabel,
                intent,
                action,
                value: valStr,
                usedAskUser
            };
        }

        /**
         * Optional CDP + Vision fallback via chrome.debugger in background service worker.
         * Service worker attaches transiently, executes AXTree/Screenshot/Input, and detaches in finally.
         */
        async escalateWithCDPAndVision(descriptor, actionSpec = {}, context = {}) {
            if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
                return { success: false, reason: 'no_chrome_runtime' };
            }

            const sendRuntime = (msg) => new Promise((resolve) => {
                try {
                    chrome.runtime.sendMessage(msg, (res) => resolve(res || { success: false }));
                } catch (e) {
                    resolve({ success: false, error: e.message });
                }
            });

            const el = descriptor?.elementRef || descriptor?.element || null;
            let coords = null;
            if (el && typeof el.getBoundingClientRect === 'function') {
                const rect = el.getBoundingClientRect();
                if (rect && rect.width > 0 && rect.height > 0) {
                    coords = { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
                }
            }

            // Step A: If lacking accessible name/coords, query browser Accessibility.getFullAXTree
            if (!coords || !descriptor?.hasAccessibleIdentity) {
                const axRes = await sendRuntime({
                    type: 'CDP_GET_AX_TREE',
                    queryName: descriptor?.accessibleName || descriptor?.label || actionSpec.intent || ''
                });
                if (axRes?.success && axRes.matchedCoords) {
                    coords = axRes.matchedCoords;
                }
            }

            // Step B: If still no coordinates or unlabeled canvas widget, capture Page.captureScreenshot + query Vision LLM
            if ((!coords || el?.tagName === 'CANVAS') && this.brain?.llmClient && typeof this.brain.llmClient.completeWithVision === 'function') {
                const shotRes = await sendRuntime({ type: 'CDP_CAPTURE_SCREENSHOT' });
                if (shotRes?.success && shotRes.dataUrl) {
                    const goalDesc = descriptor?.accessibleName || descriptor?.label || actionSpec.intent || 'target input control';
                    const visionOut = await this.brain.llmClient.completeWithVision(
                        'Return JSON {"x": <integer>, "y": <integer>} for the center of the UI target matching the goal, or {"x":0,"y":0} if not visible.',
                        `Target: ${goalDesc}. Desired value: ${actionSpec.value || ''}`,
                        shotRes.dataUrl
                    );
                    if (visionOut) {
                        const jsonMatch = String(visionOut).match(/\{[\s\S]*\}/);
                        if (jsonMatch) {
                            try {
                                const parsed = JSON.parse(jsonMatch[0]);
                                if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && parsed.x > 0 && parsed.y > 0) {
                                    coords = { x: Math.round(parsed.x), y: Math.round(parsed.y) };
                                }
                            } catch (e) { }
                        }
                    }
                }
            }

            if (!coords) {
                return { success: false, reason: 'cdp_coordinates_unavailable' };
            }

            // Step C: Execute hardware-trusted CDP mouse + insertText with oneShot detach guarantee
            const cdpRes = await sendRuntime({
                type: 'CDP_ESCALATE_ACTION',
                x: coords.x,
                y: coords.y,
                text: (actionSpec.action === 'fill_text' || actionSpec.action === 'select_combobox') ? String(actionSpec.value || '') : '',
                oneShot: true
            });

            return {
                success: Boolean(cdpRes && cdpRes.success),
                coords,
                value: actionSpec.value || null,
                detached: Boolean(cdpRes && cdpRes.detached)
            };
        }
    }

    if (typeof window !== 'undefined') {
        window.UniversalActionExecutor = UniversalActionExecutor;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { UniversalActionExecutor };
    }
})(typeof globalThis !== 'undefined' ? globalThis : window);
