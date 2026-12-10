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
            try { return require('./agent/UniversalFormScanner.js').validateFieldValue; } catch (e) {}
        }
        return null;
    }

    class UniversalActionExecutor {
        constructor(deps = {}) {
            this.orchestrator = deps.orchestrator || null;
            this.snapshotEngine = deps.snapshotEngine || null;
            this.brain = deps.brain || deps.orchestrator?.brain || null;
            this.cursor = deps.cursor || deps.orchestrator?.cursor || null;
            this._validateFieldValue = getValidator();
        }

        setDependencies(deps = {}) {
            if (deps.orchestrator) this.orchestrator = deps.orchestrator;
            if (deps.snapshotEngine) this.snapshotEngine = deps.snapshotEngine;
            if (deps.brain) this.brain = deps.brain;
            if (deps.cursor) this.cursor = deps.cursor;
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
                } catch (e) {}
            }
            return false;
        }

        _validateValue(value, descriptor, usedValues, intentOverride = '') {
            if (value === null || value === undefined) return false;
            const valStr = String(value).trim();
            if (!valStr || /^unknown$/i.test(valStr)) return false;

            const label = descriptor?.accessibleName || descriptor?.label || '';
            const intent = intentOverride || descriptor?.intent || '';

            if (this.brain && typeof this.brain.isValidAnswerForField === 'function') {
                const qKind = typeof this.brain.classifyQuestionKind === 'function'
                    ? this.brain.classifyQuestionKind(label, descriptor || {})
                    : 'FACTUAL_PROFILE';
                if (!this.brain.isValidAnswerForField(valStr, label, { ...(descriptor || {}), intent, questionKind: qKind, usedValues })) {
                    return false;
                }
            }
            if (typeof this._validateFieldValue === 'function' && intent) {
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

            if (action === 'skip') {
                return { success: true, ref: refId, skipped: true, action: 'skip', uid: descriptor?.uid };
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

            // Enforce pre-fill validation gate before acting on fill/select actions
            if (action !== 'ask_user') {
                if (!this._validateValue(value, descriptor, usedValues, intent)) {
                    value = null;
                    action = isRequired ? 'ask_user' : 'skip';
                }
            }

            if (action === 'skip') {
                return { success: true, ref: refId, skipped: true, action: 'skip', uid: descriptor?.uid };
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
                if (action === 'select_choice' || descriptor?.role === 'radiogroup' || descriptor?.role === 'checkbox' || descriptor?.role === 'switch') {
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
                            } catch (e) {}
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
