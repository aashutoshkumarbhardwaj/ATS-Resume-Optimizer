/**
 * Autonomous Agent Orchestrator
 * Coordinates Application Understanding Engine (Perception),
 * Virtual Cursor Engine (Visual Action), and Personal Agent Brain (Reasoning).
 * Implements the autonomous CUA loop inspired by browser-use.
 */

class AutonomousAgentOrchestrator {
    constructor() {
        const CursorClass = (typeof window !== 'undefined' && window.VirtualCursorEngine) || (typeof VirtualCursorEngine !== 'undefined' ? VirtualCursorEngine : null);
        const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
        const AutomationClass = (typeof window !== 'undefined' && window.BrowserAutomationModule) || (typeof BrowserAutomationModule !== 'undefined' ? BrowserAutomationModule : null);
        const AUEClass = (typeof window !== 'undefined' && window.ApplicationUnderstandingEngine) || (typeof ApplicationUnderstandingEngine !== 'undefined' ? ApplicationUnderstandingEngine : null);
        const ScannerPkg = (typeof window !== 'undefined' && window.UniversalFormScanner)
            ? {
                UniversalFormScanner: window.UniversalFormScanner,
                validateFieldValue: window.validateFieldValue,
                sanitizeProfileData: window.sanitizeProfileData
            }
            : (typeof require === 'function' ? (() => { try { return require('./UniversalFormScanner.js'); } catch (e) { return {}; } })() : {});
        const SnapshotPkg = (typeof window !== 'undefined' && window.AccessibilitySnapshotEngine)
            ? { AccessibilitySnapshotEngine: window.AccessibilitySnapshotEngine }
            : (typeof require === 'function' ? (() => { try { return require('../AccessibilitySnapshotEngine.js'); } catch (e) { return {}; } })() : {});
        const ExecutorPkg = (typeof window !== 'undefined' && window.UniversalActionExecutor)
            ? { UniversalActionExecutor: window.UniversalActionExecutor }
            : (typeof require === 'function' ? (() => { try { return require('../UniversalActionExecutor.js'); } catch (e) { return {}; } })() : {});
        const GatePkg = (typeof window !== 'undefined' && window.ExecutionGateController)
            ? { ExecutionGateController: window.ExecutionGateController, AgentStoppedError: window.AgentStoppedError }
            : (typeof require === 'function' ? (() => { try { return require('./ExecutionGateController.js'); } catch (e) { return {}; } })() : {});

        this.executionGate = GatePkg?.ExecutionGateController ? GatePkg.ExecutionGateController.getShared() : null;
        if (this.executionGate && this.executionGate.status === 'STOPPED') {
            const curInst = typeof window !== 'undefined' ? window.__autonomousAgentOrchestratorInstance : null;
            if (!curInst || (!curInst.isRunning && !curInst.isPaused)) {
                this.executionGate.reset('new_orchestrator_init');
            }
        }
        this._AgentStoppedError = GatePkg?.AgentStoppedError || null;
        this._syncingGate = false;
        this.cursor = CursorClass ? (typeof CursorClass.getInstance === 'function' ? CursorClass.getInstance() : new CursorClass()) : null;
        if (this.cursor && this.executionGate && typeof this.cursor.bindExecutionGate === 'function') {
            this.cursor.bindExecutionGate(this.executionGate);
        }
        this.brain = BrainClass ? new BrainClass() : null;
        this.automation = AutomationClass ? new AutomationClass() : null;
        this.aue = AUEClass ? new AUEClass() : null;
        this.scanner = ScannerPkg?.UniversalFormScanner ? new ScannerPkg.UniversalFormScanner() : null;
        this.snapshotEngine = SnapshotPkg?.AccessibilitySnapshotEngine ? new SnapshotPkg.AccessibilitySnapshotEngine() : null;
        this.actionExecutor = ExecutorPkg?.UniversalActionExecutor
            ? new ExecutorPkg.UniversalActionExecutor({ orchestrator: this, snapshotEngine: this.snapshotEngine, brain: this.brain, cursor: this.cursor, executionGate: this.executionGate })
            : null;
        this._validateFieldValue = ScannerPkg?.validateFieldValue || null;
        this.isRunning = false;
        this.isPaused = false;
        this.isExecutingFill = false;
        this._fillDepth = 0;
        this.sessionSkippedUids = new Set();
        this.userSkippedUids = new Set();
        this.skippedRadioGroups = new Set();
        this.currentWaitingField = null;
        this.activeField = null;
        this.lastUserFocusedEl = null;
        this.lastUserClickedEl = null;
        this._userAnchorAt = 0;
        this._orderedFields = [];
        this._currentFieldIndex = -1;
        this._pendingResumeIndex = null;
        this._needsAttentionHalt = false;
        this._lastRemainingRequiredCount = 0;
        this._pauseWaiters = [];
        this._externalAskResolver = null;
        this.state = 'IDLE'; // 'IDLE' | 'RUNNING' | 'PAUSED_MANUAL' | 'PAUSED_WAITING_FOR_USER' | 'PAUSED_NEEDS_ATTENTION' | 'COMPLETED' | 'STOPPED'
        this.stats = { filled: 0, skipped: 0, failed: 0, total: 0 };

        if (this.executionGate && typeof this.executionGate.subscribe === 'function') {
            this._gateUnsubscribe = this.executionGate.subscribe((evt) => {
                if (this._syncingGate || !evt) return;
                if (evt.status === 'PAUSED' && !evt.waitingForUser && this.isRunning && this.state === 'RUNNING') {
                    this.isPaused = true;
                    this.state = 'PAUSED_MANUAL';
                } else if (evt.status === 'RUNNING' && this.isPaused) {
                    this.isPaused = false;
                    if (this.state === 'PAUSED_MANUAL') this.state = 'RUNNING';
                    const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
                    waiters.forEach(fn => { try { fn(); } catch (e) { } });
                } else if (evt.status === 'STOPPED' && (this.isRunning || this.isPaused)) {
                    this.isRunning = false;
                    this.isPaused = false;
                    this.state = 'STOPPED';
                    const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
                    waiters.forEach(fn => { try { fn(); } catch (e) { } });
                }
            });
        }
    }

    _beginFillPass() {
        this._fillDepth = (this._fillDepth || 0) + 1;
        this.isExecutingFill = true;
        if (typeof window !== 'undefined') window.__jobOrbitIsExecutingFill = true;
    }

    _endFillPass() {
        this._fillDepth = Math.max(0, (this._fillDepth || 1) - 1);
        this.isExecutingFill = this._fillDepth > 0;
        if (typeof window !== 'undefined') window.__jobOrbitIsExecutingFill = this.isExecutingFill;
    }

    /**
     * Strict two-way reverse sync listener: ONLY captures genuine manual user edits (event.isTrusted === true)
     * outside agent fill passes, and validates field format before persisting to Active Persona.
     */
    attachReverseSyncListener(doc = typeof document !== 'undefined' ? document : null) {
        if (!doc || typeof doc.addEventListener !== 'function') return;
        this.detachReverseSyncListener();
        this._reverseSyncDoc = doc;

        this._reverseSyncHandler = (event) => {
            if (!event || event.isTrusted !== true) return;
            if (this.executionGate && (this.executionGate.status === 'PAUSED' || this.executionGate.status === 'STOPPED')) return;
            if (this.isExecutingFill || (typeof window !== 'undefined' && window.__jobOrbitIsExecutingFill)) return;

            const el = event.target;
            if (!el || !['INPUT', 'TEXTAREA', 'SELECT'].includes(String(el.tagName || '').toUpperCase())) return;
            if (el.type === 'hidden' || el.type === 'password' || el.type === 'file') return;
            if (typeof el.closest === 'function') {
                const uiHost = el.closest('#ats-unified-autofill-button, #ats-agent-ghost-overlay');
                if (uiHost && (uiHost.id === 'ats-unified-autofill-button' || uiHost.id === 'ats-agent-ghost-overlay')) return;
            }

            const val = String(el.tagName === 'SELECT'
                ? (el.options?.[el.selectedIndex]?.text || el.value || '')
                : (el.value ?? '')).trim();
            if (!val) return;

            const desc = this.scanner?.getDescriptor?.(el) || null;
            const rawLabel = desc?.accessibleName || desc?.label ||
                (this.scanner?.computeAccessibleName ? this.scanner.computeAccessibleName(el) : '') ||
                (this.aue?.extractLabel ? this.aue.extractLabel(el) : '') ||
                el.getAttribute?.('aria-label') || el.name || el.id || '';
            const label = String(rawLabel || '').trim();
            if (!label) return;

            let intent = desc?.intent || desc?.semanticIntent?.intent || '';
            if (!intent && this.aue?.classifyFieldIntent) {
                intent = this.aue.classifyFieldIntent({
                    element: el,
                    label,
                    placeholder: el.placeholder || '',
                    ariaLabel: el.getAttribute?.('aria-label') || '',
                    autocomplete: el.getAttribute?.('autocomplete') || ''
                })?.intent || '';
            }

            const validator = this._validateFieldValue || (typeof window !== 'undefined' ? window.validateFieldValue : null);
            if (validator && intent && !validator(intent, val, { country: this.brain?.profile?.country })) {
                return;
            }
            if (this.brain && typeof this.brain.saveToMemory === 'function') {
                this.brain.saveToMemory(label, val, { element: el, type: desc?.type || el.type, intent }, {
                    userConfirmed: true,
                    fromDomEvent: true,
                    event
                });
            }
        };

        doc.addEventListener('change', this._reverseSyncHandler, true);
        doc.addEventListener('blur', this._reverseSyncHandler, true);
    }

    detachReverseSyncListener() {
        if (this._reverseSyncDoc && this._reverseSyncHandler && typeof this._reverseSyncDoc.removeEventListener === 'function') {
            try {
                this._reverseSyncDoc.removeEventListener('change', this._reverseSyncHandler, true);
                this._reverseSyncDoc.removeEventListener('blur', this._reverseSyncHandler, true);
            } catch (e) { }
        }
        this._reverseSyncHandler = null;
        this._reverseSyncDoc = null;
    }

    _isExtensionOwnUi(node) {
        if (!node) return false;
        if (node.id === 'ats-unified-autofill-button' || node.id === 'ats-agent-ghost-overlay') return true;
        if (typeof node.closest === 'function') {
            if (node.closest('#ats-unified-autofill-button, #ats-agent-ghost-overlay, .ats-ask-popup')) return true;
        }
        return false;
    }

    _resolveAnchorControl(target) {
        if (!target || this._isExtensionOwnUi(target)) return null;
        if (typeof target.closest === 'function') {
            const ctrl = target.closest('input:not([type="hidden"]), textarea, select, [role="combobox"], [role="radiogroup"], [role="radio"], [role="checkbox"], [contenteditable="true"]');
            if (ctrl && !this._isExtensionOwnUi(ctrl)) return ctrl;
        }
        const tag = String(target.tagName || '').toUpperCase();
        if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || target.getAttribute?.('role') === 'combobox' || target.getAttribute?.('role') === 'radio' || target.isContentEditable) {
            return target;
        }
        return null;
    }

    attachUserCursorAnchorTracker(doc = typeof document !== 'undefined' ? document : null) {
        if (!doc || typeof doc.addEventListener !== 'function' || this._cursorAnchorListenersAttached) return;
        this._cursorAnchorListenersAttached = true;
        this._anchorDoc = doc;

        this._onAnchorFocusIn = (e) => {
            if (this.executionGate && this.executionGate.status === 'STOPPED') return;
            if (this.isExecutingFill || (typeof window !== 'undefined' && window.__jobOrbitIsExecutingFill)) return;
            const ctrl = this._resolveAnchorControl(e?.target);
            if (ctrl) {
                this.lastUserFocusedEl = ctrl;
                this._userAnchorAt = Date.now();
            }
        };
        this._onAnchorPointerDown = (e) => {
            if (e && e.isTrusted === false) return;
            if (this.executionGate && this.executionGate.status === 'STOPPED') return;
            if (this.isExecutingFill || (typeof window !== 'undefined' && window.__jobOrbitIsExecutingFill)) return;
            const ctrl = this._resolveAnchorControl(e?.target);
            if (ctrl) {
                this.lastUserClickedEl = ctrl;
                this._userAnchorAt = Date.now();
            }
        };

        doc.addEventListener('focusin', this._onAnchorFocusIn, true);
        doc.addEventListener('pointerdown', this._onAnchorPointerDown, true);
    }

    detachUserCursorAnchorTracker() {
        if (!this._cursorAnchorListenersAttached || !this._anchorDoc || typeof this._anchorDoc.removeEventListener !== 'function') return;
        try {
            if (this._onAnchorFocusIn) this._anchorDoc.removeEventListener('focusin', this._onAnchorFocusIn, true);
            if (this._onAnchorPointerDown) this._anchorDoc.removeEventListener('pointerdown', this._onAnchorPointerDown, true);
        } catch (e) { }
        this._cursorAnchorListenersAttached = false;
        this._onAnchorFocusIn = null;
        this._onAnchorPointerDown = null;
        this._anchorDoc = null;
    }

    _toCanonicalStatus(state = this.state) {
        if (state === 'RUNNING') return 'RUNNING';
        if (state === 'PAUSED_MANUAL' || state === 'PAUSED_WAITING_FOR_USER' || state === 'PAUSED_NEEDS_ATTENTION') return 'PAUSED';
        if (state === 'COMPLETED') return 'COMPLETED';
        if (state === 'STOPPED') return 'STOPPED';
        return 'IDLE';
    }

    /**
     * Formal Finite State Machine (FSM) state transition (synced across toolbar, sidepanel & chrome.storage.session)
     */
    setState(newState, statusText = null, icon = '🤖') {
        this.state = newState;
        this.isPaused = (newState === 'PAUSED_MANUAL' || newState === 'PAUSED_WAITING_FOR_USER' || newState === 'PAUSED_NEEDS_ATTENTION');
        const canonicalStatus = this._toCanonicalStatus(newState);
        if (this.executionGate && typeof this.executionGate.setStatus === 'function') {
            const gateStatus = (canonicalStatus === 'COMPLETED' || canonicalStatus === 'IDLE' || newState === 'PAUSED_NEEDS_ATTENTION')
                ? 'IDLE'
                : canonicalStatus;
            this._syncingGate = true;
            try {
                this.executionGate.setStatus(gateStatus, {
                    waitingForUser: newState === 'PAUSED_WAITING_FOR_USER',
                    reason: statusText || ''
                });
            } finally {
                this._syncingGate = false;
            }
        }
        console.log(`[AgentOrchestrator] 🔄 State -> ${newState}${statusText ? ` (${statusText})` : ''}`);
        if (statusText && this.cursor && typeof this.cursor.setStatus === 'function') {
            const cursorState = (newState === 'PAUSED_WAITING_FOR_USER' || newState === 'AWAITING_INPUT' || newState === 'PAUSED_NEEDS_ATTENTION')
                ? 'asking'
                : ((newState === 'COMPLETED' || newState === 'STOPPED' || newState === 'IDLE') ? 'idle' : 'moving');
            this.cursor.setStatus(statusText, icon, cursorState);
        }

        const statePayload = {
            status: canonicalStatus,
            state: this.state,
            isRunning: this.isRunning,
            isPaused: this.isPaused,
            activeUid: this.activeField?.uid || this.currentWaitingField?.uid || null,
            activeLabel: this.activeField?.label || this.currentWaitingField?.label || '',
            filledCount: this.stats?.filled || 0,
            remainingRequiredCount: this._lastRemainingRequiredCount || 0,
            waitingField: this.currentWaitingField ? { label: this.currentWaitingField.label || '', uid: this.currentWaitingField.uid || '' } : null,
            stats: { ...this.stats }
        };

        try {
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
                window.dispatchEvent(new CustomEvent('joborbit-agent-state', { detail: statePayload }));
            }
        } catch (e) { }

        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.session?.set) {
                chrome.storage.session.set({ jobOrbitAgentState: statePayload }).catch?.(() => { });
            }
        } catch (e) { }

        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage({ type: 'AGENT_STATE_CHANGE', ...statePayload }).catch?.(() => { });
            }
        } catch (e) { }

        this.emitProgress(
            this.isPaused ? 'pause' : (newState === 'STOPPED' ? 'stopped' : (newState === 'COMPLETED' ? 'verify' : 'plan')),
            statusText || `Agent state: ${newState}`,
            {
                status: canonicalStatus,
                state: this.state,
                isPaused: this.isPaused,
                isRunning: this.isRunning,
                remainingRequiredCount: this._lastRemainingRequiredCount || 0,
                done: newState === 'STOPPED' || newState === 'COMPLETED' || newState === 'PAUSED_NEEDS_ATTENTION'
            }
        );
    }

    /**
     * Interruptible Pause Gate — halted immediately whenever user clicks Pause
     */
    async checkPauseGate() {
        if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
            await this.executionGate.checkpoint();
        }
        while (this.isRunning && (this.state === 'PAUSED_MANUAL' || (this.isPaused && this.state !== 'PAUSED_WAITING_FOR_USER'))) {
            await new Promise((resolve) => {
                this._pauseWaiters.push(resolve);
            });
            if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
                await this.executionGate.checkpoint();
            }
        }
    }

    async waitIfPaused() {
        return this.checkPauseGate();
    }

    pause() {
        if (!this.isRunning || this.state === 'STOPPED' || this.state === 'IDLE') return false;
        if (this.state === 'RUNNING') {
            this.setState('PAUSED_MANUAL', 'Agent paused by user', '⏸');
            this._dismissWorkdayPopupsOnce();
            return true;
        }
        return false;
    }

    _getScrollGate() {
        if (this.executionGate) return this.executionGate;
        if (typeof window !== 'undefined' && window.ExecutionGateController?.getShared) {
            return window.ExecutionGateController.getShared();
        }
        if (typeof require === 'function') {
            try { return require('./ExecutionGateController.js').ExecutionGateController.getShared(); } catch (e) {}
        }
        return null;
    }

    _dismissWorkdayPopupsOnce() {
        try {
            const GateCls = (typeof window !== 'undefined' && window.ExecutionGateController) ||
                (typeof require === 'function' ? (() => { try { return require('./ExecutionGateController.js').ExecutionGateController; } catch (e) { return null; } })() : null);
            if (GateCls && typeof GateCls.dismissExpandedWorkdayListboxes === 'function') {
                GateCls.dismissExpandedWorkdayListboxes();
            }
        } catch (e) { }
    }

    _findFieldIndexInOrdered(targetEl) {
        if (!targetEl || !Array.isArray(this._orderedFields) || this._orderedFields.length === 0) return -1;
        const tUid = targetEl.getAttribute?.('data-agent-uid') || targetEl.getAttribute?.('data-agent-id') || targetEl.dataset?.agentUid || '';
        return this._orderedFields.findIndex((f) => {
            if (!f) return false;
            if (f.element === targetEl) return true;
            if (tUid && (f.uid === tUid || f.agentId === tUid)) return true;
            if (f.element && typeof f.element.contains === 'function' && f.element.contains(targetEl)) return true;
            return false;
        });
    }

    /**
     * Cursor-Anchored Smart Skip & Resume:
     * - Case A: User focused/clicked a specific field (anchorEl) -> mark unfilled fields above anchorEl as
     *           sessionSkippedUids and resume sequentially starting at anchorEl (or anchorEl + 1 if filled).
     * - Case B: User clicked Continue/Skip without moving cursor -> skip current field and advance to currentIndex + 1.
     */
    resumeFromCursorOrNext({ skipCurrentIfNoAnchor = false, userValue = undefined } = {}) {
        const docActive = (typeof document !== 'undefined' && document.activeElement) ? this._resolveAnchorControl(document.activeElement) : null;
        const anchorEl = this.lastUserFocusedEl || this.lastUserClickedEl || docActive || null;
        const anchorIndex = this._findFieldIndexInOrdered(anchorEl);

        if (anchorIndex >= 0 && anchorIndex !== this._currentFieldIndex) {
            // Case A: Cursor placed on a specific field -> skip all unfilled fields above it so agent never jumps back up
            for (let idx = 0; idx < anchorIndex; idx++) {
                const f = this._orderedFields[idx];
                const el = f?.element;
                const uid = f?.uid || f?.agentId || el?.getAttribute?.('data-agent-uid') || '';
                if (!el || !this.isFieldAlreadyFilled(f, el)) {
                    if (uid) {
                        this.sessionSkippedUids.add(uid);
                        this.userSkippedUids.add(uid);
                    }
                }
            }
            const anchorField = this._orderedFields[anchorIndex];
            const anchorAlreadyFilled = Boolean(anchorField && anchorEl && this.isFieldAlreadyFilled(anchorField, anchorEl));
            this._pendingResumeIndex = anchorAlreadyFilled ? anchorIndex + 1 : anchorIndex;
            this.lastUserFocusedEl = null;
            this.lastUserClickedEl = null;
        } else if (skipCurrentIfNoAnchor) {
            // Case B: No new cursor anchor -> skip current field cleanly and continue to next field below
            const curUid = this.currentWaitingField?.uid ||
                this.currentWaitingField?.agentId ||
                this._orderedFields[this._currentFieldIndex]?.uid ||
                this._orderedFields[this._currentFieldIndex]?.agentId ||
                '';
            if (curUid) {
                this.sessionSkippedUids.add(curUid);
                this.userSkippedUids.add(curUid);
            }
            if (this._currentFieldIndex >= 0) {
                this._pendingResumeIndex = this._currentFieldIndex + 1;
            }
        }

        if (this.state === 'PAUSED_WAITING_FOR_USER') {
            const hasExplicit = userValue !== undefined && !skipCurrentIfNoAnchor;
            const trimmed = hasExplicit && userValue !== null ? String(userValue).trim() : null;
            if (skipCurrentIfNoAnchor) {
                if (this.cursor?.activeAskController && typeof this.cursor.activeAskController.skip === 'function') {
                    this.cursor.activeAskController.skip();
                } else if (typeof this._externalAskResolver === 'function') {
                    this._externalAskResolver(null);
                }
            } else {
                if (this.cursor?.activeAskController && typeof this.cursor.activeAskController.submitOrSkip === 'function') {
                    this.cursor.activeAskController.submitOrSkip(hasExplicit ? trimmed : undefined);
                } else if (typeof this._externalAskResolver === 'function') {
                    this._externalAskResolver(trimmed || null);
                }
            }
            if (this.isRunning) {
                this.setState('RUNNING', skipCurrentIfNoAnchor ? 'Skipped field, continuing...' : 'Continuing execution...', '▶');
            }
            return true;
        }

        if (this.state === 'PAUSED_MANUAL' || this.state === 'PAUSED_NEEDS_ATTENTION') {
            const wasNeedsAttentionEnded = this.state === 'PAUSED_NEEDS_ATTENTION' && !this.isRunning;
            this.isPaused = false;
            if (wasNeedsAttentionEnded && this._lastStartOptions) {
                const resumeIdx = this._pendingResumeIndex;
                this.start({ ...this._lastStartOptions, _resumedFromNeedsAttention: true, _resumeIndex: resumeIdx }).catch(() => { });
                return true;
            }
            this.setState('RUNNING', 'Agent resumed', '▶');
            const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
            waiters.forEach(fn => { try { fn(); } catch (e) { } });
            return true;
        }
        return false;
    }

    resume(userValue = undefined) {
        return this.resumeFromCursorOrNext({ skipCurrentIfNoAnchor: false, userValue });
    }

    continueOrSkip() {
        return this.resumeFromCursorOrNext({ skipCurrentIfNoAnchor: true });
    }

    /**
     * Unified askUser gate:
     * - Skips any field already in sessionSkippedUids
     * - Smoothly scrolls target into viewport center & enters PAUSED_WAITING_FOR_USER
     * - Supports Pause / Resume / Continue external controls and records empty replies into sessionSkippedUids
     */
    async promptUserForField(displayPrompt, optionsList = [], field = {}) {
        const uid = field?.uid || field?.agentId || '';
        if (uid && this.sessionSkippedUids.has(uid)) {
            return null;
        }
        if (!this.cursor || typeof this.cursor.askUser !== 'function') {
            return null;
        }

        const wasRunning = this.isRunning;
        if (!wasRunning) this.isRunning = true;
        this.currentWaitingField = { ...field, uid, label: field.label || displayPrompt };
        this.setState('PAUSED_WAITING_FOR_USER', `Waiting for input: ${(field.label || displayPrompt || 'Field').slice(0, 35)}`, '❓');

        let resolvedValue = null;
        try {
            resolvedValue = await new Promise((resolve) => {
                let done = false;
                const finish = (v) => {
                    if (done) return;
                    done = true;
                    if (this._externalAskResolver === finish) this._externalAskResolver = null;
                    resolve(v);
                };
                this._externalAskResolver = finish;
                Promise.resolve(
                    this.cursor.askUser(displayPrompt, optionsList, { targetElement: field?.element || null })
                ).then(finish).catch(() => finish(null));
            });
        } finally {
            this.currentWaitingField = null;
            this._externalAskResolver = null;
            if (wasRunning && this.isRunning && this.state !== 'STOPPED') {
                this.setState('RUNNING', 'Continuing execution...', '▶');
            } else if (!wasRunning) {
                this.isRunning = false;
            }
        }

        if (this.state === 'STOPPED') return null;

        const trimmed = resolvedValue !== null && resolvedValue !== undefined ? String(resolvedValue).trim() : '';
        if (!trimmed) {
            if (uid) this.sessionSkippedUids.add(uid);
            return null;
        }
        return trimmed;
    }

    /**
     * Extract clean human-readable label for a DOM control (used by Instant single-shot mode)
     */
    extractInstantFieldLabel(element) {
        if (!element) return '';
        let lbl = '';
        if (this.aue && typeof this.aue.extractLabel === 'function') {
            try { lbl = this.aue.extractLabel(element) || ''; } catch (e) { }
        }
        if (!lbl && element.id && typeof document !== 'undefined') {
            const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(element.id) : element.id;
            const forLabel = document.querySelector(`label[for="${escapedId}"]`);
            if (forLabel) lbl = (forLabel.textContent || '').trim();
        }
        if (!lbl && typeof element.closest === 'function') {
            const wrapLbl = element.closest('label');
            if (wrapLbl) lbl = (wrapLbl.textContent || '').trim();
        }
        if (!lbl && typeof element.getAttribute === 'function') {
            lbl = (element.getAttribute('aria-label') || element.getAttribute('placeholder') || '').trim();
        }
        if (!lbl && typeof element.closest === 'function') {
            const group = element.closest('fieldset, .form-group, .field, [role="radiogroup"], .c-field, .fb-dash-form-element, spl-input, spl-textarea, spl-select, spl-radio-group');
            const heading = group?.querySelector?.('legend, label, [class*="label" i], [class*="title" i], [class*="question" i], h1, h2, h3, h4');
            if (heading && heading !== element && !heading.contains?.(element)) {
                lbl = (heading.textContent || '').trim();
            }
        }
        if (!lbl) {
            lbl = (element.placeholder || element.name || element.id || '').trim();
        }
        return String(lbl || '').replace(/\s+/g, ' ').trim();
    }

    /**
     * Detect searchable combobox / custom autocomplete dropdowns (React-Select, Select2, Downshift, ATS comboboxes)
     */
    isSearchableCombobox(el) {
        if (!el || el.tagName !== 'INPUT') return false;
        const type = String(el.type || 'text').toLowerCase();
        if (['hidden', 'radio', 'checkbox', 'file', 'submit', 'button', 'reset', 'password'].includes(type)) {
            return false;
        }
        const getAttr = (k) => (typeof el.getAttribute === 'function' ? el.getAttribute(k) : null);
        const role = String(getAttr('role') || '').toLowerCase();
        const ariaAuto = getAttr('aria-autocomplete');
        const ariaPopup = String(getAttr('aria-haspopup') || '').toLowerCase();
        const ariaExpanded = getAttr('aria-expanded');

        if (role === 'combobox' || (ariaAuto && ariaAuto !== 'none') || ariaPopup === 'listbox' || ariaExpanded !== null) {
            return true;
        }
        if (typeof el.closest === 'function') {
            const wrapper = el.closest('.select__control, .select__input-container, .select2-container, [data-combobox], [role="combobox"]');
            if (wrapper) {
                const wCls = typeof wrapper.className === 'string' ? wrapper.className.toLowerCase() : '';
                const wRole = String(wrapper.getAttribute?.('role') || '').toLowerCase();
                const wCombo = wrapper.getAttribute?.('data-combobox');
                if (wRole === 'combobox' || (wCombo !== null && wCombo !== undefined) || /select__control|select__input-container|select2-container/.test(wCls)) {
                    return true;
                }
            }
        }
        const parent = el.parentElement;
        if (parent && typeof parent.querySelector === 'function') {
            const indicator = parent.querySelector('.select__dropdown-indicator, .select__clear-indicator, .select2-selection__arrow, [role="listbox"], button[aria-label*="clear" i], button[aria-label*="toggle" i], button[aria-label*="open" i]');
            if (indicator) {
                const iCls = typeof indicator.className === 'string' ? indicator.className.toLowerCase() : '';
                const iRole = String(indicator.getAttribute?.('role') || '').toLowerCase();
                const iAria = String(indicator.getAttribute?.('aria-label') || '').toLowerCase();
                if (iRole === 'listbox' || /select__dropdown-indicator|select__clear-indicator|select2-selection__arrow/.test(iCls) || /clear|toggle|open/.test(iAria)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Build a normalized field descriptor + assign stable data-agent-id for instant fill
     */
    buildInstantField(element, idx = 0) {
        const tag = String(element.tagName || '').toUpperCase();
        const role = (typeof element.getAttribute === 'function' ? element.getAttribute('role') : '') || '';
        const isCombobox = this.isSearchableCombobox(element);
        const type = tag === 'SELECT'
            ? 'select'
            : (tag === 'TEXTAREA'
                ? 'textarea'
                : (element.isContentEditable || element.getAttribute?.('contenteditable') === 'true'
                    ? 'contenteditable'
                    : (isCombobox || role === 'combobox' || role === 'listbox' ? 'custom-select' : (element.type || 'text'))));

        const uid = (typeof element.getAttribute === 'function' && (element.getAttribute('data-agent-uid') || element.getAttribute('data-agent-id'))) ||
            `agent-uid-instant-f${idx}-${Math.random().toString(36).slice(2, 7)}`;
        if (typeof element.setAttribute === 'function') {
            try {
                element.setAttribute('data-agent-uid', uid);
                if (!element.getAttribute('data-agent-id')) element.setAttribute('data-agent-id', uid);
            } catch (e) { }
        }

        const label = (this.scanner && typeof this.scanner.computeAccessibleName === 'function' ? this.scanner.computeAccessibleName(element) : '') ||
            this.extractInstantFieldLabel(element);
        let options = [];
        if (tag === 'SELECT' && element.options) {
            options = Array.from(element.options).map(o => (o.text || '').trim()).filter(t => t && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(t));
        } else if (type === 'radio' || role === 'radio') {
            const radioGroup = this.getRadioGroup(element);
            options = radioGroup.map(r => {
                const aria = r.getAttribute?.('aria-label') || r.getAttribute?.('label');
                if (aria) return aria.trim();
                if (r.id && typeof document !== 'undefined') {
                    const l = document.querySelector(`label[for="${r.id}"]`);
                    if (l) return l.textContent.trim();
                }
                if (r.parentElement) {
                    const l = r.parentElement.querySelector?.('label, .c-radio__text, .radio-label, [class*="label" i], [class*="text" i]');
                    if (l && l !== r) return l.textContent.trim();
                }
                return r.value;
            }).filter(Boolean);
        } else if (role === 'combobox' || role === 'listbox') {
            const optEls = element.querySelectorAll?.('[role="option"], li') || [];
            options = Array.from(optEls).map(o => (o.textContent || '').trim()).filter(Boolean);
        }

        const required = Boolean(
            element.required ||
            (typeof element.hasAttribute === 'function' && (element.hasAttribute('required') || element.getAttribute('aria-required') === 'true')) ||
            label.includes('*') ||
            /\brequired\b/i.test(label)
        );

        const acAttr = String(element.getAttribute?.('autocomplete') || '').trim().toLowerCase();
        let semanticIntent = null;
        if (this.aue && typeof this.aue.classifyFieldIntent === 'function') {
            try {
                semanticIntent = this.aue.classifyFieldIntent({ label, name: element.name || '', id: element.id || '', type, autocomplete: acAttr, placeholder: element.placeholder || '', ariaLabel: element.getAttribute?.('aria-label') || '' });
            } catch (e) { }
        } else if (this.aue && this.aue.fieldClassifier && typeof this.aue.fieldClassifier.classify === 'function') {
            try {
                semanticIntent = this.aue.fieldClassifier.classify({ label, name: element.name || '', id: element.id || '', type, autocomplete: acAttr, placeholder: element.placeholder || '', ariaLabel: element.getAttribute?.('aria-label') || '' });
            } catch (e) { }
        } else if (this.aue && this.aue.classifier && typeof this.aue.classifier.classify === 'function') {
            try {
                semanticIntent = this.aue.classifier.classify({ label, name: element.name || '', id: element.id || '', type, autocomplete: acAttr, placeholder: element.placeholder || '', ariaLabel: element.getAttribute?.('aria-label') || '' });
            } catch (e) { }
        }

        const descObj = {
            element,
            elementRef: element,
            uid,
            agentId: uid,
            id: element.id || '',
            name: element.name || element.id || '',
            type,
            label,
            accessibleName: label,
            autocomplete: String(element.getAttribute?.('autocomplete') || '').trim().toLowerCase(),
            placeholder: element.placeholder || '',
            maxLength: element.maxLength > 0 ? element.maxLength : 0,
            required,
            options,
            semanticIntent,
            intent: semanticIntent?.intent || 'unknown'
        };
        if (this.scanner?.registry) {
            this.scanner.registry.set(element, descObj);
            this.scanner.uidMap.set(uid, element);
        }
        return descObj;
    }

    /**
     * Check whether an adjacent Country / dial-code dropdown on the same form already handles the dial prefix
     */
    hasAdjacentCountryCodeSelector(element, orderedFields = this._orderedFields) {
        if (!element) return { hasSelector: false, dialCode: '' };
        const dialRe = /\+(\d{1,3})\b/;

        const checkNodeForCountryOrCode = (node) => {
            if (!node || node === element) return null;
            if (node.tagName === 'SELECT') {
                const opt = node.options?.[node.selectedIndex];
                const txt = String(opt?.text || opt?.textContent || node.value || '').trim();
                const dm = txt.match(dialRe);
                if (dm) return { hasSelector: true, dialCode: dm[1] };
                const lbl = `${node.name || ''} ${node.id || ''} ${node.getAttribute?.('aria-label') || ''}`;
                if (/\bcountry\b/i.test(lbl) && txt && !/^(?:select|choose|--)$/i.test(txt)) {
                    return { hasSelector: true, dialCode: '' };
                }
            }
            const curVal = String(node.value || node.textContent || node.innerText || '').trim();
            const dm = curVal.match(dialRe);
            if (dm) return { hasSelector: true, dialCode: dm[1] };
            const nodeLbl = String(node.getAttribute?.('aria-label') || node.name || node.id || node.className || '');
            if (/\b(country|country-select|selected-flag|dial-code)\b/i.test(nodeLbl) && curVal && !/^(?:select|choose|--)$/i.test(curVal)) {
                return { hasSelector: true, dialCode: '' };
            }
            return null;
        };

        // 1. Check orderedFields on the page for a filled Country / Country Code control before or adjacent to phone
        if (Array.isArray(orderedFields)) {
            for (const f of orderedFields) {
                if (!f || !f.element || f.element === element) continue;
                const fl = `${f.label || ''} ${f.name || ''} ${f.id || ''} ${f.intent || ''}`.toLowerCase();
                if ((f.intent === 'country' || f.intent === 'country_code' || /\b(country(?:\s*code)?|dial\s*code|isd)\b/i.test(fl)) &&
                    this.isFieldAlreadyFilled(f, f.element)) {
                    const hit = checkNodeForCountryOrCode(f.element);
                    if (hit) return hit;
                    const singleVal = f.element.closest?.('.select__control, .select2-container, [data-combobox]')?.querySelector?.('.select__single-value, .select2-selection__rendered, [aria-selected="true"]');
                    const singleHit = checkNodeForCountryOrCode(singleVal);
                    if (singleHit) return singleHit;
                    return { hasSelector: true, dialCode: String(this.brain?.profile?.country_code || '').replace(/\D/g, '') };
                }
            }
        }

        // 2. Check enclosing composite phone / form-group container (Greenhouse, SmartRecruiters, intl-tel-input)
        const container = element.closest?.('.c-phone-input, .phone-input, .phone-wrapper, .intl-tel-input, .iti, [class*="phone" i], .form-group, .field, form') || element.parentElement;
        if (container && typeof container.querySelectorAll === 'function') {
            const candidates = Array.from(container.querySelectorAll(
                'select, [role="combobox"], .select__single-value, .c-phone-input__country-select, .iti__selected-flag, [class*="country" i], [class*="dial" i]'
            ) || []);
            for (const c of candidates) {
                const hit = checkNodeForCountryOrCode(c);
                if (hit) return hit;
            }
        }

        return { hasSelector: false, dialCode: '' };
    }

    /**
     * Format phone number as local national digits when a separate country code selector is already filled,
     * otherwise preserve the full international format for combined single phone inputs.
     */
    formatPhoneForField(rawPhone, element, field = {}, orderedFields = this._orderedFields) {
        const str = String(rawPhone ?? '').trim();
        if (!str) return str;
        const placeholder = String(field.placeholder || element?.placeholder || '');
        const cleanLabel = String(field.label || '');
        const force10Digits = element?.maxLength === 10 || /10\s*digit/i.test(placeholder) || /10\s*digit/i.test(cleanLabel);

        const adj = this.hasAdjacentCountryCodeSelector(element, orderedFields);
        if (!adj.hasSelector && !force10Digits) {
            return str;
        }

        const profileCodeDigits = String(this.brain?.profile?.country_code || '').replace(/\D/g, '');
        const activeCode = adj.dialCode || profileCodeDigits;
        const digits = str.replace(/\D/g, '');

        if (activeCode && digits.length > 10 && digits.startsWith(activeCode)) {
            return digits.slice(activeCode.length);
        }
        if (/^\s*\+\d{1,3}[\s-]+/.test(str)) {
            return str.replace(/^\s*\+\d{1,3}[\s-]+/, '').replace(/\D/g, '');
        }
        if (digits.length > 10 && digits.startsWith('91')) {
            return digits.slice(-10);
        }
        if (digits.length === 11 && digits.startsWith('1')) {
            return digits.slice(1);
        }
        return str;
    }

    /**
     * Re-resolve a disconnected / React-re-rendered sibling DOM element (e.g., Phone * after Country * selection)
     */
    _requeryLiveFieldElement(field, processedElements = new Set()) {
        if (!field || typeof document === 'undefined') return field?.element || null;
        const el = field.element;
        if (el && el.isConnected !== false) return el;

        const lookupId = field.uid || field.agentId;
        if (lookupId) {
            const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                ? CSS.escape(lookupId)
                : String(lookupId).replace(/"/g, '\\"');
            const byUid = document.querySelector?.(`[data-agent-uid="${esc}"]`) || document.querySelector?.(`[data-agent-id="${esc}"]`);
            if (byUid && byUid.isConnected !== false) {
                field.element = byUid;
                return byUid;
            }
        }
        if (field.id && typeof document.getElementById === 'function') {
            const byId = document.getElementById(field.id);
            if (byId && byId.isConnected !== false && !processedElements.has(byId)) {
                field.element = byId;
                return byId;
            }
        }
        if (field.name && typeof document.querySelectorAll === 'function') {
            const escN = String(field.name).replace(/"/g, '\\"');
            const candidates = Array.from(document.querySelectorAll(`[name="${escN}"]`) || []);
            const liveByName = candidates.find(c => c && c.isConnected !== false && !processedElements.has(c));
            if (liveByName) {
                field.element = liveByName;
                return liveByName;
            }
        }
        if ((field.type === 'tel' || field.intent === 'phone' || /\b(phone|mobile)\b/i.test(field.label || '')) && typeof document.querySelectorAll === 'function') {
            const tels = Array.from(document.querySelectorAll('input[type="tel"], input[autocomplete*="tel"]') || []);
            const liveTel = tels.find(c => c && c.isConnected !== false && !processedElements.has(c) && this.isElementVisible(c));
            if (liveTel) {
                field.element = liveTel;
                return liveTel;
            }
        }
        return el || null;
    }

    /**
     * Direct, fast DOM injection for Instant mode (dispatches native input & change events)
     */
    async applyInstantValue(element, field, value) {
        const lookupId = field?.uid || field?.agentId;
        if (lookupId && typeof document !== 'undefined') {
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(lookupId) : String(lookupId).replace(/"/g, '\\"');
            const liveEl = document.querySelector?.(`[data-agent-uid="${escId}"]`) || document.querySelector?.(`[data-agent-id="${escId}"]`);
            if (liveEl) element = liveEl;
        }
        if (!element || value === null || value === undefined) return false;
        let valStr = String(value).trim();
        if (!valStr) return false;
        const fieldLabelLower = String(field?.label || '').toLowerCase();
        if (element.type === 'tel' || field?.type === 'tel' || field?.intent === 'phone' || (/\b(phone|mobile)\b/i.test(fieldLabelLower) && !/\bcountry\b/i.test(fieldLabelLower))) {
            valStr = this.formatPhoneForField(valStr, element, field, this._orderedFields);
        }

        // Normalize bare domain URLs before pre-fill format gate when targeting URL fields
        const gateIntent = field?.intent || field?.semanticIntent?.intent || field?.label || '';
        const isUrlTarget = this.brain && typeof this.brain._isUrlLikeField === 'function'
            ? this.brain._isUrlLikeField(field?.label || '', gateIntent, { ...(field || {}), element })
            : (element.type === 'url' || field?.type === 'url');
        if (isUrlTarget && this.brain && typeof this.brain.normalizeCandidateUrl === 'function') {
            const normUrl = this.brain.normalizeCandidateUrl(valStr);
            if (normUrl) valStr = normUrl;
        }

        // Pre-fill universal format gate
        if (this.brain && typeof this.brain.isValidAnswerForField === 'function') {
            const qKind = typeof this.brain.classifyQuestionKind === 'function'
                ? this.brain.classifyQuestionKind(field?.label || '', { ...field, element })
                : 'FACTUAL_PROFILE';
            if (!this.brain.isValidAnswerForField(gateIntent, qKind, valStr, new Set(), { ...field, element })) {
                console.warn(`[AgentOrchestrator] 🛡️ applyInstantValue blocked invalid value "${valStr.slice(0, 40)}" for "${field?.label || gateIntent}"`);
                return false;
            }
        } else if (typeof this._validateFieldValue === 'function' && gateIntent && !this._validateFieldValue(gateIntent, valStr)) {
            return false;
        }

        const tag = String(element.tagName || '').toUpperCase();
        const role = (typeof element.getAttribute === 'function' ? element.getAttribute('role') : '') || '';

        if (field.type === 'radio' || element.type === 'radio' || role === 'radio' || role === 'switch' ||
            (tag === 'BUTTON' && element.closest?.('[role="radiogroup"], .yes-no-group'))) {
            const ok = await this.selectChoiceOption({ ...field, element }, valStr, { isRequiredField: Boolean(field.required), askOnFail: false });
            if (ok) return true;
            const legacyOk = await this.selectRadioButton({ ...field, element }, valStr, false);
            return Boolean(legacyOk);
        }

        if (field.type === 'checkbox' || element.type === 'checkbox' || role === 'checkbox') {
            const ok = await this.selectChoiceOption({ ...field, element, fieldKind: field.fieldKind || 'checkbox_single' }, valStr, { isRequiredField: Boolean(field.required), askOnFail: false });
            return Boolean(ok);
        }

        if (tag === 'SELECT') {
            const opts = Array.from(element.options || []);
            const low = valStr.toLowerCase();
            let opt = opts.find(o => (o.text || '').trim().toLowerCase() === low || (o.value || '').trim().toLowerCase() === low);
            if (!opt && !/^(male|man|m|fe)$/i.test(low)) {
                opt = opts.find(o => (o.text || '').toLowerCase().includes(low) || (low.length > 4 && low.includes((o.text || '').toLowerCase().trim())));
            }
            if (!opt) return false;
            element.value = opt.value;
            element.dispatchEvent?.(new Event('input', { bubbles: true }));
            element.dispatchEvent?.(new Event('change', { bubbles: true }));
            return true;
        }

        if (this.isSearchableCombobox(element)) {
            const ok = await this.fillSearchableCombobox(element, valStr, { ...field, element }, Boolean(field.required));
            return Boolean(ok);
        }

        if (field.type === 'custom-select' || role === 'combobox' || role === 'listbox') {
            const ok = await this.selectFromDropdown({ ...field, element }, valStr, false);
            if (ok) return true;
        }

        if (element.isContentEditable || element.getAttribute?.('contenteditable') === 'true') {
            element.textContent = valStr;
            element.dispatchEvent?.(new Event('input', { bubbles: true }));
            element.dispatchEvent?.(new Event('change', { bubbles: true }));
            return true;
        }

        // Standard <input> or <textarea> via React/Vue native prototype descriptor setter
        this._beginFillPass();
        try {
            try {
                const proto = Object.getPrototypeOf(element);
                const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                    || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set)
                    || (typeof window !== 'undefined' && window.HTMLTextAreaElement && Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set);
                if (nativeSetter) {
                    nativeSetter.call(element, valStr);
                } else {
                    element.value = valStr;
                }
            } catch (e) {
                element.value = valStr;
            }

            element.dispatchEvent?.(new Event('input', { bubbles: true }));
            element.dispatchEvent?.(new Event('change', { bubbles: true }));
            element.dispatchEvent?.(new Event('blur', { bubbles: true }));
            return true;
        } finally {
            this._endFillPass();
        }
    }

    dismissUrlQuickSwitchPill() {
        if (this._urlQuickSwitchCleanup) {
            try { this._urlQuickSwitchCleanup(); } catch (e) { }
            this._urlQuickSwitchCleanup = null;
        }
        if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
            try {
                document.querySelectorAll('[data-job-orbit-url-pill]').forEach((n) => n.remove?.());
            } catch (e) { }
        }
    }

    /**
     * Render a compact, non-blocking inline switcher pill (Portfolio | LinkedIn | GitHub | X)
     * anchored near the corner of a focused URL input. pointer-events: auto ONLY on the pill,
     * zero page scroll, and auto-dismisses on blur.
     */
    showUrlQuickSwitchPill(element, field = {}, links = [], activeUrl = '') {
        if (!element || !Array.isArray(links) || links.length === 0) return null;
        if (typeof document === 'undefined' || typeof document.createElement !== 'function' || typeof element.getBoundingClientRect !== 'function') {
            return null;
        }

        this.dismissUrlQuickSwitchPill();

        const rect = element.getBoundingClientRect();
        if (!rect || (rect.width === 0 && rect.height === 0)) return null;

        const vw = (typeof window !== 'undefined' && typeof window.innerWidth === 'number') ? window.innerWidth : 1280;
        const vh = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 800;

        const pill = document.createElement('div');
        pill.setAttribute('data-job-orbit-url-pill', '1');
        pill.setAttribute('role', 'toolbar');
        pill.setAttribute('aria-label', 'Switch saved profile link');
        pill.style.cssText = [
            'position: fixed',
            'z-index: 2147483646',
            'display: inline-flex',
            'align-items: center',
            'gap: 4px',
            'padding: 3px 6px',
            'border-radius: 999px',
            'background: #FAF9F6',
            'border: 1px solid #E2DFD7',
            'box-shadow: 0 3px 10px rgba(28, 27, 24, 0.14)',
            'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            'font-size: 11px',
            'pointer-events: auto',
            'user-select: none'
        ].join(';');

        const estWidth = Math.min(340, links.length * 76 + 20);
        const topPos = Math.max(8, Math.min(vh - 36, (rect.bottom + 38 <= vh ? rect.bottom + 4 : Math.max(8, rect.top - 32))));
        const leftPos = Math.max(8, Math.min(vw - estWidth - 8, rect.right - estWidth));
        pill.style.top = `${Math.round(topPos)}px`;
        pill.style.left = `${Math.round(leftPos)}px`;

        const normActive = String(activeUrl || '').trim().toLowerCase().replace(/\/+$/, '');
        const btnRefs = [];

        links.forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.tabIndex = -1;
            btn.textContent = item.label;
            btn.title = item.url;
            btn.setAttribute('data-link-category', item.category || '');
            btn.setAttribute('data-link-url', item.url);
            const isSelected = String(item.url || '').trim().toLowerCase().replace(/\/+$/, '') === normActive;
            btn.style.cssText = [
                'border: none',
                'border-radius: 999px',
                'padding: 2px 8px',
                'font-size: 11px',
                'font-weight: 600',
                'cursor: pointer',
                'line-height: 1.4',
                'pointer-events: auto',
                isSelected ? 'background: #D97757; color: #FFFFFF;' : 'background: #EFECE6; color: #1C1B18;'
            ].join(';');

            btn.addEventListener?.('pointerdown', (e) => { e?.preventDefault?.(); });
            btn.addEventListener?.('mousedown', (e) => { e?.preventDefault?.(); });
            btn.addEventListener?.('click', async (e) => {
                e?.preventDefault?.();
                e?.stopPropagation?.();
                const ok = await this.applyInstantValue(element, field, item.url);
                if (ok) {
                    btnRefs.forEach((b) => {
                        const sel = b === btn;
                        b.style.background = sel ? '#D97757' : '#EFECE6';
                        b.style.color = sel ? '#FFFFFF' : '#1C1B18';
                    });
                }
            });
            btnRefs.push(btn);
            pill.appendChild(btn);
        });

        const hostParent = document.body || document.documentElement;
        if (!hostParent || typeof hostParent.appendChild !== 'function') return null;
        hostParent.appendChild(pill);

        let blurTimer = null;
        const onBlur = () => {
            clearTimeout(blurTimer);
            blurTimer = setTimeout(() => {
                const active = document.activeElement;
                if (active && pill.contains?.(active)) return;
                this.dismissUrlQuickSwitchPill();
            }, 140);
        };
        const onKeyDown = (e) => {
            if (e?.key === 'Escape') this.dismissUrlQuickSwitchPill();
        };

        element.addEventListener?.('blur', onBlur);
        document.addEventListener?.('keydown', onKeyDown);

        this._urlQuickSwitchCleanup = () => {
            clearTimeout(blurTimer);
            element.removeEventListener?.('blur', onBlur);
            document.removeEventListener?.('keydown', onKeyDown);
            try { pill.remove?.(); } catch (e) { }
        };
        return pill;
    }

    /**
     * Fast, isolated one-shot Instant autofill:
     * - If user focused/selected a field (lastFocusedField / options.targetElement): fills ONLY that field (or asks & saves permanently), then exits immediately.
     * - Otherwise runs a single pass over currently visible empty form/modal fields.
     * - NEVER clicks Apply, Next, Continue, Review, or Submit; NEVER runs multi-page loops or repair retries.
     */
    async runInstantFill(options = {}) {
        if (!this.brain) {
            const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
            if (BrainClass) this.brain = new BrainClass();
        }
        if (!this.aue) {
            const AUEClass = (typeof window !== 'undefined' && window.ApplicationUnderstandingEngine) || (typeof ApplicationUnderstandingEngine !== 'undefined' ? ApplicationUnderstandingEngine : null);
            if (AUEClass) this.aue = new AUEClass();
        }
        if (!this.cursor) {
            const CursorClass = (typeof window !== 'undefined' && window.VirtualCursorEngine) || (typeof VirtualCursorEngine !== 'undefined' ? VirtualCursorEngine : null);
            if (CursorClass) this.cursor = typeof CursorClass.getInstance === 'function' ? CursorClass.getInstance() : new CursorClass();
        }

        this.stats = { filled: 0, skipped: 0, failed: 0, total: 0 };
        this.filledFieldsRecord = [];
        let mountedPromptOverlay = false;

        try {
            if (this.brain) {
                if (!this.brain.isInitialized && typeof this.brain.init === 'function') {
                    await this.brain.init();
                }
                if (options.profile && typeof options.profile === 'object') {
                    this.brain.profile = Object.assign({}, this.brain.profile, options.profile);
                }
            }

            const pageContext = this.extractPageContext();
            const isUiNode = (el) => {
                if (!el) return false;
                if (el.id === 'ats-unified-autofill-button' || el.id === 'ats-agent-ghost-overlay') return true;
                if (typeof el.closest === 'function' && el.closest('#ats-unified-autofill-button, #ats-agent-ghost-overlay')) return true;
                return false;
            };

            const isUsableTarget = (el) => {
                if (!el || el.disabled || el.isConnected === false || isUiNode(el)) return false;
                return this.isElementVisible(el);
            };

            const rawTarget = options.targetElement ||
                (typeof window !== 'undefined' && (window.__unifiedAutofillButtonInstance?.lastFocusedField || window.__jobOrbitLastFocusedField)) ||
                null;
            const targetedEl = isUsableTarget(rawTarget) ? rawTarget : null;
            const isTargetedSingleField = Boolean(targetedEl);

            // Scan visible controls on active modal/page to populate usedValues (for social link deduplication) & empty targets
            const modalRoot = typeof document !== 'undefined'
                ? Array.from(document.querySelectorAll('.jobs-easy-apply-modal, [role="dialog"], dialog'))
                    .find(m => !isUiNode(m) && this.isElementVisible(m) && m.querySelector?.('input, select, textarea, [contenteditable="true"]'))
                : null;
            const scanScope = modalRoot || (typeof document !== 'undefined' ? document : null);
            if (this.snapshotEngine && scanScope) {
                try { this.snapshotEngine.captureSnapshot(scanScope); } catch (e) { }
            }
            const rawControls = scanScope
                ? Array.from(scanScope.querySelectorAll?.('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="image"]):not([type="reset"]), select, textarea, [contenteditable="true"], [role="combobox"], [role="textbox"], [role="radio"]') || [])
                : [];

            const usedValues = new Set();
            for (const ctrl of rawControls) {
                if (ctrl === targetedEl || isUiNode(ctrl)) continue;
                const val = String(ctrl.value || ctrl.textContent || '').trim();
                if (val && ctrl.tagName !== 'SELECT') {
                    usedValues.add(val.toLowerCase());
                } else if (val && ctrl.tagName === 'SELECT' && !/^(?:select|choose|--)/i.test(ctrl.options?.[ctrl.selectedIndex]?.text || val)) {
                    usedValues.add(val.toLowerCase());
                }
            }

            let targetFields = [];
            if (isTargetedSingleField) {
                const singleField = this.buildInstantField(targetedEl, 0);
                if (this.snapshotEngine) {
                    singleField.refId = this.snapshotEngine.getRefForElement(targetedEl) || singleField.refId;
                }
                if (options.focusTriggered && this.isFieldAlreadyFilled(singleField, targetedEl)) {
                    return {
                        status: 'skipped_already_filled',
                        mode: 'instant',
                        focusTriggered: true,
                        targeted: true,
                        data: { ...this.stats },
                        stats: this.stats
                    };
                }
                targetFields = [singleField];
            } else {
                const seenRadios = new Set();
                for (let idx = 0; idx < rawControls.length; idx++) {
                    const ctrl = rawControls[idx];
                    if (!ctrl || ctrl.disabled || ctrl.isConnected === false || isUiNode(ctrl)) continue;
                    if (!this.isElementVisible(ctrl) || !this.isJobApplicationField(ctrl)) continue;

                    const isRadio = ctrl.type === 'radio' || ctrl.getAttribute?.('role') === 'radio';
                    if (isRadio && ctrl.name) {
                        if (seenRadios.has(ctrl.name)) continue;
                        seenRadios.add(ctrl.name);
                        const group = this.getRadioGroup(ctrl);
                        if (group.some(r => r.checked || r.getAttribute?.('aria-checked') === 'true')) continue;
                    }

                    const built = this.buildInstantField(ctrl, idx);
                    if (this.isFieldAlreadyFilled(built, ctrl)) continue;
                    targetFields.push(built);
                }
                if (targetFields.length > 1) {
                    targetFields = this.sortFieldsSequentially(targetFields);
                }
            }

            this.stats.total = targetFields.length;
            if (targetFields.length === 0) {
                return { status: 'done', mode: 'instant', targeted: isTargetedSingleField, data: { ...this.stats }, stats: this.stats };
            }

            let urlQuickSwitchMeta = null;
            for (const field of targetFields) {
                let element = field.element;
                const cleanLabel = (field.label || field.name || '').replace(/[\*:]+/g, '').trim();
                const isRequiredField = Boolean(field.required);

                const resolution = this.brain && typeof this.brain.resolveAnswer === 'function'
                    ? await this.brain.resolveAnswer({ ...field, usedValues }, { ...pageContext, usedValues, strictInstantOnly: true })
                    : null;

                let answer = (resolution && resolution.value !== null && resolution.value !== undefined && String(resolution.value).trim() !== '')
                    ? String(resolution.value).trim()
                    : null;

                let answeredViaPrompt = false;
                const isRadioGroupField = Boolean(
                    field.type === 'radio' ||
                    field.role === 'radiogroup' ||
                    field.fieldKind === 'radio_group' ||
                    field.fieldKind === 'yes_no'
                );
                if (answer === null && isRadioGroupField && !isTargetedSingleField) {
                    const skipUid = field.uid || field.agentId || cleanLabel;
                    if (!this.skippedRadioGroups) this.skippedRadioGroups = new Set();
                    if (skipUid) this.skippedRadioGroups.add(skipUid);
                    if (element && element.style) {
                        try { element.style.outline = '1.5px dashed rgba(217, 119, 87, 0.55)'; } catch (e) { }
                    }
                    this.stats.skipped++;
                    continue;
                }
                const allowAskPrompt = options.allowAskUser !== undefined
                    ? Boolean(options.allowAskUser)
                    : !Boolean(options.focusTriggered);

                if (answer === null && allowAskPrompt && (isTargetedSingleField || isRequiredField) && this.cursor && typeof this.cursor.askUser === 'function') {
                    const wasMounted = Boolean(this.cursor.isMounted);
                    const opts = Array.isArray(field.options) && field.options.length > 0
                        ? field.options.slice(0, 8)
                        : ((field.intent === 'country' || (/\bcountry\b/i.test(cleanLabel) && !/\b(code|dial|prefix|isd)\b/i.test(cleanLabel)))
                            ? ['India', 'United States', 'United Kingdom', 'Canada', 'Germany', 'Australia']
                            : ((field.type === 'radio' || /^(?:are|is|do|does|did|have|has|will|can|should|would)\b/i.test(cleanLabel)) ? ['Yes', 'No'] : []));
                    const promptTitle = cleanLabel ? `${cleanLabel}${isRequiredField ? ' (*)' : ''}` : 'Enter Value:';
                    const userChoice = await this.cursor.askUser(promptTitle, opts);
                    if (!wasMounted && this.cursor.isMounted) mountedPromptOverlay = true;

                    // Re-query target via data-agent-uid / data-agent-id after askUser in case React/ATS re-rendered the DOM
                    if (typeof document !== 'undefined' && (field.uid || field.agentId)) {
                        const lookupId = field.uid || field.agentId;
                        const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                            ? CSS.escape(lookupId)
                            : String(lookupId).replace(/"/g, '\\"');
                        const liveEl = document.querySelector?.(`[data-agent-uid="${escapedId}"]`) || document.querySelector?.(`[data-agent-id="${escapedId}"]`);
                        if (liveEl) {
                            element = liveEl;
                            field.element = liveEl;
                        }
                    }

                    if (userChoice && String(userChoice).trim() !== '') {
                        answer = String(userChoice).trim();
                        answeredViaPrompt = true;
                    }
                }

                if (answer !== null && this.brain && typeof this.brain.isValidAnswerForField === 'function' &&
                    !this.brain.isValidAnswerForField(answer, cleanLabel, { ...field, usedValues })) {
                    answer = null;
                }

                if (answer === null) {
                    this.stats.skipped++;
                    if (isTargetedSingleField) break;
                    continue;
                }

                this._beginFillPass();
                let written = false;
                try {
                    written = await this.applyInstantValue(element, field, answer);
                } finally {
                    this._endFillPass();
                }
                if (written) {
                    this.stats.filled++;
                    usedValues.add(answer.toLowerCase());
                    this.filledFieldsRecord.push({
                        id: field.id || field.name || field.label,
                        label: field.label,
                        intent: field.intent,
                        type: field.type,
                        value: answer,
                        status: 'instant_filled'
                    });
                    if (isTargetedSingleField && resolution?.isUrlField && Array.isArray(resolution.quickSwitchLinks) && resolution.quickSwitchLinks.length > 0) {
                        urlQuickSwitchMeta = {
                            links: resolution.quickSwitchLinks,
                            activeUrl: answer,
                            fieldLabel: field.label || cleanLabel
                        };
                        try {
                            this.showUrlQuickSwitchPill(element, field, resolution.quickSwitchLinks, answer);
                        } catch (e) { }
                    }
                    if (answeredViaPrompt && this.brain && typeof this.brain.saveToMemory === 'function') {
                        this.brain.saveToMemory(field.label || cleanLabel, answer, field, { userConfirmed: true });
                    }
                } else {
                    this.stats.failed++;
                }

                if (isTargetedSingleField) {
                    break;
                }
            }

            return {
                status: 'done',
                mode: 'instant',
                targeted: isTargetedSingleField,
                urlQuickSwitch: urlQuickSwitchMeta,
                data: { ...this.stats },
                stats: this.stats
            };
        } finally {
            this.isRunning = false;
            if (mountedPromptOverlay && this.cursor && typeof this.cursor.unmount === 'function') {
                try { this.cursor.unmount(); } catch (e) { }
            }
        }
    }

    /**
     * Start the autonomous visual agent loop
     */
    async start(options = {}) {
        if (options.mode === 'simple' || options.mode === 'instant' || options.fastMode === true) {
            return await this.runInstantFill(options);
        }
        if (this.isRunning) {
            console.warn('[AgentOrchestrator] ⚠️ Agent is already running');
            return;
        }

        // Lazy initialize dependencies if not ready during constructor (strict singleton cursor)
        if (!this.cursor) {
            const CursorClass = (typeof window !== 'undefined' && window.VirtualCursorEngine) || (typeof VirtualCursorEngine !== 'undefined' ? VirtualCursorEngine : null);
            if (CursorClass) this.cursor = typeof CursorClass.getInstance === 'function' ? CursorClass.getInstance() : new CursorClass();
        }
        if (!this.brain) {
            const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
            if (BrainClass) this.brain = new BrainClass();
        }
        if (!this.automation) {
            const AutomationClass = (typeof window !== 'undefined' && window.BrowserAutomationModule) || (typeof BrowserAutomationModule !== 'undefined' ? BrowserAutomationModule : null);
            if (AutomationClass) this.automation = new AutomationClass();
        }
        if (!this.aue) {
            const AUEClass = (typeof window !== 'undefined' && window.ApplicationUnderstandingEngine) || (typeof ApplicationUnderstandingEngine !== 'undefined' ? ApplicationUnderstandingEngine : null);
            if (AUEClass) this.aue = new AUEClass();
        }

        if (!this.cursor) {
            throw new Error('VirtualCursorEngine is not available. Please reload the webpage.');
        }

        if (this.executionGate) {
            if (typeof this.cursor.bindExecutionGate === 'function') {
                this.cursor.bindExecutionGate(this.executionGate);
            }
            if (typeof this.executionGate.start === 'function') {
                this.executionGate.start(options.resumeSession ? 'Resuming agent...' : 'Initializing Agent...');
            }
        }

        this.isRunning = true;
        this.isPaused = false;
        this._lastStartOptions = { ...options };
        if (!options._resumedFromNeedsAttention) {
            this.sessionSkippedUids = new Set();
            this.userSkippedUids = new Set();
            this.skippedRadioGroups = new Set();
        }
        this.currentWaitingField = null;
        this.activeField = null;
        this._orderedFields = [];
        this._currentFieldIndex = -1;
        this._pendingResumeIndex = (typeof options._resumeIndex === 'number') ? options._resumeIndex : null;
        this._needsAttentionHalt = false;
        this._lastRemainingRequiredCount = 0;
        this._pauseWaiters = [];
        this.attachUserCursorAnchorTracker();
        this.setState('RUNNING', options.resumeSession ? 'Resuming agent...' : 'Initializing Agent...', '🤖');
        this.filledFieldsRecord = [];
        this.stats = (options.session && options.session.stats) ? Object.assign({ filled: 0, skipped: 0, failed: 0, total: 0 }, options.session.stats) : { filled: 0, skipped: 0, failed: 0, total: 0 };
        this.sessionId = options.session?.sessionId || `session_${Date.now()}`;
        this.sessionStartedAt = options.session?.startedAt || Date.now();

        if (typeof window !== 'undefined') {
            window.__autonomousAgentOrchestratorInstance = this;
        }

        // Wire HUD stop button callback
        this.cursor.onStop = () => {
            console.log('[AgentOrchestrator] ⏹ Stop requested via Virtual Cursor HUD');
            this.stop(true);
        };

        // Ensure page unload immediately stops the agent and wipes the session so reloads never auto-run
        this.beforeUnloadHandler = () => {
            this.isRunning = false;
            try {
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    chrome.storage.local.remove(['autonomousAgentSession']);
                }
            } catch (e) { }
        };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('beforeunload', this.beforeUnloadHandler);
        }

        console.log('[AgentOrchestrator] 🚀 Launching Autonomous Visual Agent...');
        await this.saveAgentSession({ profile: options.profile });

        try {
            // Step 1: Mount the virtual cursor overlay & thought HUD
            this.cursor.mount();
            if (options.resumeSession) {
                this.cursor.setStatus('Resumed on application page! Scanning fields...', '🔄', 'moving');
            } else {
                this.cursor.setStatus('Initializing Agent...', '🤖', 'moving');
            }

            // Step 2: Initialize Personal Agent Brain
            if (this.brain) {
                await this.brain.init();
                if (options.profile) {
                    this.brain.profile = Object.assign({}, this.brain.profile, options.profile);
                }
            }

            // LinkedIn Jobs Easy Apply Mode (auto-scans job cards & steps through Easy Apply modals)
            const LinkedInAgentClass = (typeof window !== 'undefined' && window.LinkedInEasyApplyAgent) || (typeof LinkedInEasyApplyAgent !== 'undefined' ? LinkedInEasyApplyAgent : null);
            if (LinkedInAgentClass && (options.mode === 'linkedin_auto_apply' || LinkedInAgentClass.isLinkedInJobsPage())) {
                console.log('[AgentOrchestrator] 💼 LinkedIn Jobs detected — starting LinkedInEasyApplyAgent...');
                const liAgent = new LinkedInAgentClass(this);
                const liResult = await liAgent.run(options);
                this.isRunning = false;
                this.setState('COMPLETED', `LinkedIn Easy Apply complete (${liResult.applied} applied)`, '✅');
                return liResult;
            }

            // Extract Job Title and Company Context
            const pageContext = this.extractPageContext();

            // Multi-Page Progression Loop (supports forms spanning up to 15 pages)
            let currentPage = 1;
            const MAX_PAGES = 15;

            while (this.isRunning && currentPage <= MAX_PAGES) {
                console.log(`[AgentOrchestrator] 📄 Processing Page ${currentPage}...`);
                this.cursor.setStatus(`Scanning Page ${currentPage}...`, '🔍', 'moving');

                // Step 2.5: Check for Captcha / Cloudflare security verification
                await this.checkAndHandleCaptcha();

                // Step 3: Run Perception Analysis on Current Page
                let formStructure = null;
                if (this.aue && typeof this.aue.analyzeApplication === 'function') {
                    try {
                        formStructure = await this.aue.analyzeApplication();
                    } catch (aueErr) {
                        console.warn('[AgentOrchestrator] ⚠️ AUE analysis error, falling back to direct input scanning:', aueErr);
                    }
                }
                if (!formStructure || !formStructure.fields) {
                    const rawInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [role="combobox"], [role="listbox"]'))
                        .filter(el => this.isElementVisible(el) && this.isJobApplicationField(el));
                    formStructure = {
                        fields: rawInputs.map(el => {
                            const tag = (el.tagName || '').toLowerCase();
                            const role = (typeof el.getAttribute === 'function' ? el.getAttribute('role') : '') || '';
                            const isCombo = this.isSearchableCombobox(el);
                            return {
                                element: el,
                                type: tag === 'select' ? 'select' : (isCombo || role === 'combobox' || role === 'listbox' ? 'custom-select' : (el.type || 'text')),
                                label: (this.aue && typeof this.aue.extractLabel === 'function') ? this.aue.extractLabel(el) : ((typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : '') || el.placeholder || el.name || el.id || ''),
                                name: el.name || el.id || ''
                            };
                        })
                    };
                }

                let pageFields = (formStructure && formStructure.fields) ? formStructure.fields.filter(f => this.isElementVisible(f.element) && this.isJobApplicationField(f.element)) : [];
                console.log(`[AgentOrchestrator] Page ${currentPage}: ${pageFields.length} application fields detected.`);
                this.emitProgress('observe', `Page ${currentPage}: ${pageFields.length} fields detected`, { page: currentPage });

                // If on Page 1 and no form fields are detected, scan for Apply button or Job card
                if (pageFields.length === 0 && currentPage === 1) {
                    console.log('[AgentOrchestrator] No application fields on screen yet. Scanning for Apply button or Job card...');
                    const openedApply = await this.handleInitialApplyButton();
                    if (openedApply) {
                        // Re-run perception analysis now that application form / modal has opened
                        formStructure = null;
                        if (this.aue && typeof this.aue.analyzeApplication === 'function') {
                            try {
                                formStructure = await this.aue.analyzeApplication();
                            } catch (aueErr) {
                                console.warn('[AgentOrchestrator] ⚠️ AUE analysis error after apply, falling back:', aueErr);
                            }
                        }
                        if (!formStructure || !formStructure.fields) {
                            const rawInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [role="combobox"], [role="listbox"]'))
                                .filter(el => this.isElementVisible(el) && this.isJobApplicationField(el));
                            formStructure = {
                                fields: rawInputs.map(el => {
                                    const tag = (el.tagName || '').toLowerCase();
                                    const role = (typeof el.getAttribute === 'function' ? el.getAttribute('role') : '') || '';
                                    const isCombo = this.isSearchableCombobox(el);
                                    return {
                                        element: el,
                                        type: tag === 'select' ? 'select' : (isCombo || role === 'combobox' || role === 'listbox' ? 'custom-select' : (el.type || 'text')),
                                        label: (this.aue && typeof this.aue.extractLabel === 'function') ? this.aue.extractLabel(el) : ((typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : '') || el.placeholder || el.name || el.id || ''),
                                        name: el.name || el.id || ''
                                    };
                                })
                            };
                        }
                        pageFields = (formStructure && formStructure.fields) ? formStructure.fields.filter(f => this.isElementVisible(f.element) && this.isJobApplicationField(f.element)) : [];
                        console.log(`[AgentOrchestrator] Re-scanned after Apply click: ${pageFields.length} application fields detected.`);
                    }
                }

                if (pageFields.length === 0) {
                    // Resilient polling retry (up to 5 seconds) for SPA dynamic rendering (Workday, Lever, Greenhouse)
                    const pollStart = Date.now();
                    while (Date.now() - pollStart < 5000 && pageFields.length === 0 && this.isRunning) {
                        await this.cursor.sleep(600);
                        const retryInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [role="combobox"], [role="listbox"]'))
                            .filter(el => this.isElementVisible(el) && this.isJobApplicationField(el));
                        if (retryInputs.length > 0) {
                            pageFields = retryInputs.map(el => {
                                const isCombo = this.isSearchableCombobox(el);
                                return {
                                    element: el,
                                    type: el.tagName === 'SELECT' ? 'select' : (isCombo || el.getAttribute?.('role') === 'combobox' ? 'custom-select' : (el.type || 'text')),
                                    label: (this.aue && typeof this.aue.extractLabel === 'function') ? this.aue.extractLabel(el) : ((typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : '') || el.placeholder || el.name || el.id || ''),
                                    name: el.name || el.id || ''
                                };
                            });
                            console.log(`[AgentOrchestrator] 📋 Dynamic poll found ${pageFields.length} application fields.`);
                            break;
                        }
                    }
                }

                if (pageFields.length === 0) {
                    this.cursor.setStatus('No form fields detected on this page', 'ℹ️', 'idle');
                    await this.cursor.sleep(2000);
                    break;
                }

                this.stats.total += pageFields.length;

                let pageFilledCount = 0;

                // Step 4: Execute Autonomous Fill Loop for Current Page in strict visual sequence
                pageFields = this.sortFieldsSequentially(pageFields);
                // Stamp stable data-agent-uid upfront on every field so sibling inputs can be re-queried after React re-renders
                pageFields.forEach((pf, pfIdx) => {
                    const elNode = pf?.element;
                    if (!elNode) return;
                    const preUid = pf.uid || (typeof elNode.getAttribute === 'function' && (elNode.getAttribute('data-agent-uid') || elNode.getAttribute('data-agent-id'))) ||
                        `agent-uid-p${currentPage}-f${pfIdx}-${Math.random().toString(36).slice(2, 7)}`;
                    pf.uid = preUid;
                    pf.agentId = preUid;
                    if (typeof elNode.setAttribute === 'function') {
                        try {
                            elNode.setAttribute('data-agent-uid', preUid);
                            if (!elNode.getAttribute('data-agent-id')) elNode.setAttribute('data-agent-id', preUid);
                        } catch (e) { }
                    }
                });
                this._orderedFields = pageFields;
                const processedElements = new Set();
                const completedUids = new Set();
                const usedValues = new Set();

                // Hybrid @eN Snapshot Batched Ref-Mapping (preserves per-field brain.resolveAnswer if test mocks it)
                let batchActionByUid = new Map();
                const useBatchedSnapshotPlan = Boolean(
                    this.snapshotEngine &&
                    this.brain &&
                    typeof this.brain.resolveSnapshotBatch === 'function' &&
                    !Object.prototype.hasOwnProperty.call(this.brain, 'resolveAnswer')
                );
                if (useBatchedSnapshotPlan) {
                    try {
                        const pageSnap = this.snapshotEngine.captureSnapshot(document, { excludeUids: completedUids });
                        if (pageSnap && pageSnap.nodes && pageSnap.nodes.length > 0) {
                            const batchRes = await this.brain.resolveSnapshotBatch(pageSnap, { ...pageContext, usedValues: new Set(usedValues), virtualCursor: this.cursor });
                            for (const act of (batchRes?.actions || [])) {
                                if (act.uid) batchActionByUid.set(act.uid, act);
                            }
                        }
                    } catch (snapErr) {
                        console.warn('[AgentOrchestrator] ⚠️ Snapshot batch planning skipped:', snapErr.message);
                    }
                }

                for (let i = 0; i < pageFields.length; i++) {
                    await this.checkPauseGate();
                    if (!this.isRunning) break;
                    if (this._pendingResumeIndex !== null && this._pendingResumeIndex !== undefined) {
                        i = Math.max(0, this._pendingResumeIndex);
                        this._pendingResumeIndex = null;
                        if (i >= pageFields.length) break;
                    }
                    this._currentFieldIndex = i;

                    const field = pageFields[i];
                    this.activeField = field;
                    let element = this._requeryLiveFieldElement(field, processedElements) || field.element || (field.id && typeof document !== 'undefined' ? document.getElementById(field.id) : null);
                    const existingFieldUid = field.uid || (element && typeof element.getAttribute === 'function' && (element.getAttribute('data-agent-uid') || element.getAttribute('data-agent-id'))) || '';
                    if (existingFieldUid && this.sessionSkippedUids.has(existingFieldUid)) {
                        this.stats.skipped++;
                        continue;
                    }

                    // Skip hidden, disabled, non-visible, or already processed elements
                    if (!element || processedElements.has(element) || !this.isElementVisible(element) || element.disabled) {
                        this.stats.skipped++;
                        continue;
                    }

                    // Assign a stable data-agent-uid & data-agent-id attribute before resolution so DOM can be safely re-queried after async prompts
                    const uid = field.uid || (typeof element.getAttribute === 'function' && (element.getAttribute('data-agent-uid') || element.getAttribute('data-agent-id'))) ||
                        `agent-uid-p${currentPage}-f${i}-${Math.random().toString(36).slice(2, 7)}`;
                    if (typeof element.setAttribute === 'function') {
                        try {
                            element.setAttribute('data-agent-uid', uid);
                            if (!element.getAttribute('data-agent-id')) element.setAttribute('data-agent-id', uid);
                        } catch (e) { }
                    }
                    field.uid = uid;
                    field.agentId = uid;
                    completedUids.add(uid);
                    if (this.scanner?.registry) {
                        this.scanner.registry.set(element, field);
                        this.scanner.uidMap.set(uid, element);
                    }

                    // Safeguard: Check if DropdownInteractionEngine has already processed or exceeded attempts on this field
                    if (this.dropdownEngine) {
                        const DropdownClass = (typeof window !== 'undefined' && window.DropdownInteractionEngine) || (typeof DropdownInteractionEngine !== 'undefined' ? DropdownInteractionEngine : null);
                        if (DropdownClass) {
                            const sig = DropdownClass.getFieldSignature(element);
                            const rec = this.dropdownEngine.processedFields.get(sig);
                            if (rec && (rec.status === 'completed' || rec.status === 'skipped' || rec.attempts >= this.dropdownEngine.maxAttemptsPerField)) {
                                this.stats.skipped++;
                                continue;
                            }
                        }
                    }
                    processedElements.add(element);

                    // 1. Move Virtual Cursor smoothly and sequentially to element (monotonic downward progression)
                    this.cursor.setStatus(`Checking: ${field.label || 'Field'}...`, '👀', 'moving');
                    await this.cursor.moveTo(element);

                    // Verify if field is already filled — AND validate against Profile & Stale/Corrupted Data!
                    if (this.isFieldAlreadyFilled(field, element)) {
                        const currentVal = (element.value || element.textContent || '').trim();
                        const isCorrupted = this.isStaleOrCorruptedValue(field, currentVal);

                        // Check if field has an authoritative Profile value that differs from what's currently in the DOM
                        let profileExpected = null;
                        if (this.brain && typeof this.brain.getDeterministicValue === 'function') {
                            profileExpected = this.brain.getDeterministicValue(field.label, field.intent || field.semanticIntent?.intent, field);
                        }

                        const differsFromProfile = (() => {
                            if (!profileExpected || String(profileExpected).trim() === '') return false;
                            const expStr = String(profileExpected).trim();
                            const curStr = String(currentVal).trim();
                            if (/phone|mobile|tel/i.test((field.label || '') + ' ' + (field.type || ''))) {
                                const expDigits = expStr.replace(/\D/g, '').slice(-10);
                                const curDigits = curStr.replace(/\D/g, '').slice(-10);
                                return expDigits.length >= 7 && curDigits !== expDigits;
                            }
                            return curStr.toLowerCase() !== expStr.toLowerCase();
                        })();

                        if (!isCorrupted && !differsFromProfile) {
                            console.log(`[AgentOrchestrator] ✅ Field already filled & matches profile: "${field.label}" = "${currentVal}". Leaving as is.`);
                            this.cursor.setStatus(`Verified: ${field.label || 'Field'} ✅`, '✅', 'idle');
                            this.cursor.highlightElement(element);
                            if (currentVal) {
                                usedValues.add(currentVal.toLowerCase());
                            }
                            // Mark all radio buttons in this group as processed
                            if (element.type === 'radio' && element.name) {
                                const groupRadios = document.querySelectorAll(`input[name="${element.name}"]`);
                                groupRadios.forEach(r => processedElements.add(r));
                            }
                            this.filledFieldsRecord.push({
                                id: field.id || field.name || field.label,
                                label: field.label,
                                intent: field.intent || field.semanticIntent?.intent,
                                type: field.type,
                                value: currentVal,
                                status: 'pre_filled'
                            });
                            await this.cursor.sleep(150);
                            continue;
                        }

                        console.log(`[AgentOrchestrator] 🔄 Field "${field.label}" has ${isCorrupted ? 'stale/corrupted' : 'mismatched'} value "${currentVal}" (Profile expects "${profileExpected || 'AI answer'}"). Modifying to match profile...`);
                    }

                    // 2. Handle File / Resume Upload directly if element is file input
                    if (field.type === 'file' || element.type === 'file' || /resume|cv|file\s*upload/i.test(field.label || '')) {
                        if (element.tagName === 'INPUT' && element.type === 'file') {
                            const fileUploaded = await this.handleFileUploadAction(field);
                            if (fileUploaded) {
                                this.stats.filled++;
                                pageFilledCount++;
                                this.filledFieldsRecord.push({
                                    id: field.id || field.name || field.label,
                                    label: field.label,
                                    intent: 'resume_upload',
                                    type: 'file',
                                    value: 'uploaded',
                                    status: 'auto_filled'
                                });
                                await this.cursor.sleep(300);
                                continue;
                            }
                        }
                    }

                    // 3. Ask Personal Agent Brain to resolve answer from database & profile (with page-scoped usedValues)
                    this.cursor.setStatus(`Consulting Personal Agent...`, '🧠', 'thinking');
                    this.emitProgress('plan', `Reasoning: "${(field.label || 'Field').slice(0, 40)}"`);
                    const context = {
                        jobTitle: pageContext.jobTitle,
                        company: pageContext.company,
                        virtualCursor: this.cursor,
                        usedValues
                    };

                    const preMapped = batchActionByUid.get(uid);
                    const resolution = (preMapped && preMapped.value !== undefined)
                        ? { value: preMapped.value, source: preMapped.source || 'llm_batched_snapshot', confidence: preMapped.confidence || 0.85 }
                        : await this.brain.resolveAnswer({ ...field, usedValues }, context);
                    let answer = resolution ? resolution.value : null;

                    // 4. Required Missing-Evidence Check & Scoped Ask-User Fallback (skip optional unknown fields cleanly)
                    const isRequiredField = field.required ||
                        (this.engine && typeof this.engine.isRequired === 'function' && this.engine.isRequired(element)) ||
                        (field.label && (field.label.includes('*') || /\brequired\b/i.test(field.label))) ||
                        (typeof element.hasAttribute === 'function' && (element.hasAttribute('required') || element.getAttribute('aria-required') === 'true'));

                    let cleanLabel = (field.label || field.name || '').replace(/[\*:]+/g, '').trim();
                    if (!cleanLabel && element) {
                        if (this.engine && typeof this.engine.extractLabel === 'function') {
                            cleanLabel = (this.engine.extractLabel(element) || '').replace(/[\*:]+/g, '').trim();
                        }
                        if (!cleanLabel) {
                            const container = (typeof element.closest === 'function' ? element.closest('.form-group, .field, fieldset, [role="radiogroup"], .c-field, spl-input, spl-textarea, spl-select, spl-radio-group') : null) || element.parentElement;
                            if (container) {
                                const heading = container.querySelector('label, [class*="label" i], [class*="title" i], [class*="question" i], legend, h1, h2, h3, h4');
                                if (heading && heading !== element && !heading.contains(element)) {
                                    cleanLabel = (heading.textContent || '').replace(/[\*:]+/g, '').trim();
                                }
                            }
                        }
                        if (!cleanLabel) {
                            cleanLabel = (field.name || field.id || 'Application Question').replace(/[\*:]+/g, '').trim();
                        }
                    }
                    cleanLabel = cleanLabel.replace(/\s*\d+\s*\/\s*\d+\s*$/g, '').trim();

                    if ((answer === null || answer === undefined || answer === '') && resolution?.source !== 'missing_evidence') {
                        if (this.brain && typeof this.brain.generateCandidateAnswer === 'function') {
                            console.log(`[AgentOrchestrator] 🧠 Consulting evidence reasoning for: "${cleanLabel}"...`);
                            this.cursor.setStatus(`Reasoning: "${cleanLabel.slice(0, 30)}..."`, '🧠', 'thinking');
                            const genRes = await this.brain.generateCandidateAnswer(field, cleanLabel, context);
                            if (genRes && genRes.value) {
                                answer = genRes.value;
                            }
                        }
                    }

                    // Pre-fill Universal Format Gate right before acting: reject malformed values & prompt user if required
                    if (answer !== null && answer !== undefined && String(answer).trim() !== '' &&
                        this.brain && typeof this.brain.isValidAnswerForField === 'function' &&
                        !this.brain.isValidAnswerForField(answer, cleanLabel, { ...field, usedValues })) {
                        console.warn(`[AgentOrchestrator] 🛡️ Rejected format-invalid answer "${answer}" for "${cleanLabel}". Resetting to askUser/skip.`);
                        answer = null;
                    }

                    let usedAskUser = false;
                    if (answer === null || answer === undefined || answer === '') {
                        const isRadioGroupField = Boolean(
                            field.type === 'radio' ||
                            field.role === 'radiogroup' ||
                            field.fieldKind === 'radio_group' ||
                            field.fieldKind === 'yes_no' ||
                            element?.getAttribute?.('role') === 'radiogroup' ||
                            element?.getAttribute?.('role') === 'radio' ||
                            element?.type === 'radio'
                        );
                        if (isRadioGroupField) {
                            const skipUid = field.uid || field.agentId || cleanLabel || element?.name;
                            if (!this.skippedRadioGroups) this.skippedRadioGroups = new Set();
                            if (skipUid) {
                                this.skippedRadioGroups.add(skipUid);
                                this.sessionSkippedUids.add(skipUid);
                            }
                            if (element && element.style) {
                                try { element.style.outline = '1.5px dashed rgba(217, 119, 87, 0.55)'; } catch (e) { }
                            }
                            this.filledFieldsRecord.push({
                                id: field.id || field.name || field.label,
                                uid: skipUid,
                                label: field.label || cleanLabel,
                                intent: field.intent || field.semanticIntent?.intent,
                                type: field.type || 'radio',
                                value: null,
                                status: 'skipped_no_evidence',
                                reason: 'no_profile_evidence'
                            });
                            this.stats.skipped++;
                            console.log(`[AgentOrchestrator] ⏭️ Radio group "${field.label || cleanLabel}" missing profile evidence — skipping without blocking.`);
                            continue;
                        }
                        // Prompt user ONLY for required fields (optional unrecognized/missing fields are skipped cleanly)
                        if (isRequiredField) {
                            console.log(`[AgentOrchestrator] ⚠️ Required field "${field.label || cleanLabel}" missing evidence. Prompting user once...`);
                            this.cursor.setStatus(`Question: "${cleanLabel.slice(0, 35)}..."`, '❓', 'asking');
                            this.cursor.highlightElement(element);

                            let optionsList = (field.options || []).map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                            if (optionsList.length === 0 && element.tagName === 'SELECT') {
                                optionsList = Array.from(element.options).map(o => o.text.trim()).filter(t => t && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(t));
                            } else if (optionsList.length === 0 && (field.type === 'radio' || element.type === 'radio' || element.getAttribute('role') === 'radio')) {
                                const radioGroup = this.getRadioGroup(element);
                                if (radioGroup.length > 0) {
                                    optionsList = radioGroup.map(r => {
                                        const aria = r.getAttribute && (r.getAttribute('aria-label') || r.getAttribute('label'));
                                        if (aria) return aria.trim();
                                        if (r.id) {
                                            const l = document.querySelector(`label[for="${CSS.escape(r.id)}"]`);
                                            if (l) return l.textContent.trim();
                                        }
                                        if (r.parentElement) {
                                            const l = r.parentElement.querySelector('label, .c-radio__text, .radio-label, [class*="label" i], [class*="text" i]');
                                            if (l && l !== r) return l.textContent.trim();
                                        }
                                        return r.value;
                                    }).filter(Boolean);
                                }
                            } else if (optionsList.length === 0 && (element.getAttribute('role') === 'combobox' || element.getAttribute('role') === 'listbox')) {
                                const optEls = element.querySelectorAll('[role="option"], li');
                                if (optEls.length > 0) {
                                    optionsList = Array.from(optEls).map(o => o.textContent.trim()).filter(Boolean);
                                }
                            }

                            if (optionsList.length === 0 && (field.intent === 'country' || (/\bcountry\b/i.test(cleanLabel) && !/\b(code|dial|prefix|isd)\b/i.test(cleanLabel)))) {
                                optionsList = ['India', 'United States', 'United Kingdom', 'Canada', 'Germany', 'Australia'];
                            } else if (field.type === 'checkbox' || element.type === 'checkbox' || element.getAttribute?.('role') === 'checkbox') {
                                optionsList = ['I agree', 'Decline'];
                            } else if (optionsList.length === 0 && (field.type === 'radio' || element.type === 'radio' || /^(?:are|is|do|does|did|have|has|will|can|should|would)\b/i.test(cleanLabel))) {
                                optionsList = ['Yes', 'No'];
                            }
                            optionsList = optionsList.slice(0, 8);

                            const promptLabel = field.disclosureText
                                ? `${cleanLabel} — ${field.disclosureText.slice(0, 140)}`
                                : cleanLabel;
                            const displayPrompt = promptLabel ? `${promptLabel} (*)` : `Application Question (*):`;
                            const userChoice = await this.promptUserForField(displayPrompt, optionsList, { ...field, element });
                            usedAskUser = true;
                            if (this._pendingResumeIndex !== null && this._pendingResumeIndex !== undefined) {
                                i = Math.max(0, this._pendingResumeIndex) - 1;
                                this._pendingResumeIndex = null;
                                continue;
                            }

                            // Re-query the live DOM element after askUser() via data-agent-uid / data-agent-id
                            if (typeof document !== 'undefined' && (field.uid || field.agentId)) {
                                const lookupId = field.uid || field.agentId;
                                const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                                    ? CSS.escape(lookupId)
                                    : lookupId.replace(/"/g, '\\"');
                                const refreshedEl = document.querySelector?.(`[data-agent-uid="${escapedId}"]`) || document.querySelector?.(`[data-agent-id="${escapedId}"]`);
                                if (refreshedEl) {
                                    element = refreshedEl;
                                    field.element = refreshedEl;
                                }
                            }

                            if (userChoice && String(userChoice).trim() !== '') {
                                answer = userChoice.trim();
                                if (this.brain && typeof this.brain.saveToMemory === 'function') {
                                    const isCompanySpecific = this.isCompanyOrRoleSpecificQuestion(cleanLabel, field.semanticIntent?.intent || field.intent, pageContext);
                                    this.brain.saveToMemory(
                                        field.label || cleanLabel,
                                        answer,
                                        field,
                                        isCompanySpecific ? { sessionOnly: true } : { userConfirmed: true }
                                    );
                                }
                            }
                        }

                        if (answer === null || answer === undefined || answer === '') {
                            console.log(`[AgentOrchestrator] Optional/unresolved input "${field.label || cleanLabel}" skipped.`);
                            this.stats.skipped++;
                            continue;
                        }
                    }

                    // Auto-push ONLY session cache for unconfirmed agent-resolved answers; never auto-overwrite Active Persona profile on disk
                    if (answer && !usedAskUser && this.brain && typeof this.brain.saveToMemory === 'function') {
                        this.brain.saveToMemory(field.label || cleanLabel, answer, field, { sessionOnly: true });
                    }

                    // 5. Execute Visual Action & Native Typing / Dropdown Selection (ACT phase)
                    await this.checkPauseGate();
                    if (!this.isRunning) break;
                    if (this._pendingResumeIndex !== null && this._pendingResumeIndex !== undefined) {
                        i = Math.max(0, this._pendingResumeIndex) - 1;
                        this._pendingResumeIndex = null;
                        continue;
                    }
                    this.emitProgress('act', `Filling: "${(field.label || 'Field').slice(0, 40)}"`);
                    this._beginFillPass();
                    let success = false;
                    try {
                        success = await this.executeAction(field, answer, isRequiredField);
                    } finally {
                        this._endFillPass();
                    }

                    // 5.5. Closed-Loop Verification & Self-Correction (VERIFY phase - Claude in Chrome pattern)
                    let isVerified = success !== false;
                    if (isVerified && element) {
                        const verification = await this.verifyAndCorrectAction(field, element, answer);
                        isVerified = verification.verified;
                    }

                    if (isVerified) {
                        this.stats.filled++;
                        pageFilledCount++;
                        if (answer !== null && answer !== undefined && String(answer).trim() !== '') {
                            usedValues.add(String(answer).trim().toLowerCase());
                        }
                        this.emitProgress('verify', `Verified: "${(field.label || 'Field').slice(0, 35)}" ✅`);
                        this.cursor.setStatus(`Verified: ${field.label || 'Field'} ✅`, '✅', 'idle');
                        this.filledFieldsRecord.push({
                            id: field.id || field.name || field.label,
                            label: field.label,
                            intent: field.intent || field.semanticIntent?.intent,
                            type: field.type,
                            value: answer,
                            status: 'auto_filled',
                            verified: true
                        });
                    } else {
                        console.warn(`[AgentOrchestrator] ⚠️ Field "${field.label}" failed post-action verification.`);
                        this.stats.failed++;
                    }

                    // Re-sync any disconnected upcoming sibling elements after dropdown/combobox re-render (e.g., Phone * after Country *)
                    for (let k = i + 1; k < pageFields.length; k++) {
                        if (pageFields[k]?.element && pageFields[k].element.isConnected === false) {
                            this._requeryLiveFieldElement(pageFields[k], processedElements);
                        }
                    }

                    // 6. Dynamically check if new conditional fields were unlocked on the form
                    const knownElements = new Set([
                        ...processedElements,
                        ...pageFields.map(f => f.element || (f.id && typeof document !== 'undefined' ? document.getElementById(f.id) : null)).filter(Boolean)
                    ]);
                    const newlyRevealed = this.detectNewlyRevealedFields(knownElements);
                    if (newlyRevealed.length > 0) {
                        console.log(`[AgentOrchestrator] 💡 Found ${newlyRevealed.length} newly revealed conditional fields. Merging into sequence.`);
                        this.stats.total += newlyRevealed.length;
                        const remaining = pageFields.slice(i + 1);
                        const mergedRemaining = this.sortFieldsSequentially([...remaining, ...newlyRevealed]);
                        pageFields = [...pageFields.slice(0, i + 1), ...mergedRemaining];
                        this._orderedFields = pageFields;
                    }

                    await this.checkPauseGate();
                    await this.cursor.sleep(60);
                }

                // Step 4.5: Observe-Act-Resnapshot cycles for newly revealed conditional/ShadowDOM controls (max 3 cycles)
                if (this.snapshotEngine && this.actionExecutor && this.brain && typeof this.brain.resolveSnapshotBatch === 'function' &&
                    !Object.prototype.hasOwnProperty.call(this.brain, 'resolveAnswer') && pageFilledCount > 0) {
                    this.actionExecutor.setDependencies({ orchestrator: this, snapshotEngine: this.snapshotEngine, brain: this.brain, cursor: this.cursor });
                    for (let resnapCycle = 0; resnapCycle < 3 && this.isRunning; resnapCycle++) {
                        await this.checkPauseGate();
                        await this.cursor.sleep(80);
                        const followSnap = this.snapshotEngine.captureSnapshot(document, { excludeUids: completedUids });
                        const unseenNodes = (followSnap?.nodes || []).filter(n => n.role !== 'button' && !n.state?.value && !n.state?.checked && (!n.uid || !this.sessionSkippedUids.has(n.uid)));
                        if (unseenNodes.length === 0) break;

                        const followBatch = await this.brain.resolveSnapshotBatch({ ...followSnap, nodes: unseenNodes }, { ...pageContext, usedValues, virtualCursor: this.cursor });
                        let cycleActed = 0;
                        for (const act of (followBatch?.actions || [])) {
                            await this.checkPauseGate();
                            if (!this.isRunning) break;
                            if (act.uid) completedUids.add(act.uid);
                            this.stats.total++;
                            const execRes = await this.actionExecutor.executeActionByRef(act.ref, { ...act, recordSession: true }, { usedValues, pageContext });
                            if (execRes?.success && !execRes?.skipped) {
                                this.stats.filled++;
                                pageFilledCount++;
                                cycleActed++;
                            } else {
                                this.stats.skipped++;
                            }
                        }
                        if (cycleActed === 0) break;
                    }
                }

                // Step 5: Check for Next / Progression Button to advance to Page N+1
                const advanced = await this.handleNextStepProgression();
                if (advanced) {
                    currentPage++;
                    await this.waitForPageTransition();
                } else {
                    // Check for unfilled required fields BEFORE calling final review or reporting Completed
                    const unfilledRequired = this.countRemainingUnfilledRequired(pageFields);
                    if (unfilledRequired.length === 0) {
                        await this.handlePreSubmissionReview(pageContext);
                    }
                    break;
                }
            }

            // Completion Gate: NEVER report "Completed" when required fields remain empty (unless explicitly skipped by user)
            const remainingRequired = this.countRemainingUnfilledRequired(this._orderedFields);
            this._lastRemainingRequiredCount = remainingRequired.length;
            if (remainingRequired.length > 0 && this.state !== 'STOPPED') {
                this._needsAttentionHalt = true;
                const firstMissing = remainingRequired[0];
                const attentionMsg = `Paused — ${remainingRequired.length} required field${remainingRequired.length === 1 ? '' : 's'} need attention`;
                this.scrollIfNeeded(firstMissing.element);
                try { this.cursor.highlightElement?.(firstMissing.element); } catch (e) { }
                this.isRunning = false;
                this.setState('PAUSED_NEEDS_ATTENTION', attentionMsg, '⚠️');
                return {
                    status: 'PAUSED_NEEDS_ATTENTION',
                    unfilledRequiredCount: remainingRequired.length,
                    firstUnresolvedField: firstMissing,
                    stats: this.stats
                };
            }

            if (this.stats.filled > 0) {
                this.setState('COMPLETED', `Completed! Filled ${this.stats.filled} fields across ${currentPage} page(s) 🎉`, '✅');
            } else {
                this.setState('COMPLETED', `Completed scan: ${this.stats.total} fields inspected`, 'ℹ️');
            }
            await this.cursor.sleep(600);

            return { status: 'COMPLETED', stats: this.stats };
        } catch (error) {
            if (error?.isAgentStopped || error?.name === 'AgentStoppedError' || this.state === 'STOPPED') {
                console.log('[AgentOrchestrator] ⏹ Execution halted cleanly via ExecutionGateController.');
                return { status: 'STOPPED', stats: this.stats };
            }
            console.error('[AgentOrchestrator] ❌ Execution error:', error);
            this.cursor.setStatus(`Error: ${error.message}`, '❌', 'error');
            try { await this.cursor.sleep(3000); } catch (_) { }
            return { status: 'ERROR', error: error.message, stats: this.stats };
        } finally {
            if (this._needsAttentionHalt) {
                this.detachReverseSyncListener();
                this.detachUserCursorAnchorTracker();
                if (this.beforeUnloadHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                    window.removeEventListener('beforeunload', this.beforeUnloadHandler);
                    this.beforeUnloadHandler = null;
                }
                this._needsAttentionHalt = false;
            } else {
                this.stop();
            }
        }
    }

    /**
     * Inspect visible enabled required fields and return any remaining empty ones
     * that were NOT explicitly skipped by the user (userSkippedUids).
     */
    countRemainingUnfilledRequired(fields = this._orderedFields) {
        if (!Array.isArray(fields) || fields.length === 0) return [];
        const unfilled = [];
        for (const f of fields) {
            const el = f?.element || (f?.id && typeof document !== 'undefined' ? document.getElementById(f.id) : null);
            if (!el || el.disabled || !this.isElementVisible(el)) continue;
            const uid = f.uid || f.agentId || el.getAttribute?.('data-agent-uid') || el.getAttribute?.('data-agent-id') || '';
            if (uid && this.userSkippedUids?.has(uid)) continue;

            const isReq = Boolean(
                f.required ||
                (this.engine && typeof this.engine.isRequired === 'function' && this.engine.isRequired(el)) ||
                (f.label && (String(f.label).includes('*') || /\brequired\b/i.test(f.label))) ||
                (typeof el.hasAttribute === 'function' && (el.hasAttribute('required') || el.getAttribute('aria-required') === 'true'))
            );
            if (!isReq) continue;
            if (!this.isFieldAlreadyFilled(f, el)) {
                unfilled.push({ ...f, element: el, uid });
            }
        }
        return unfilled;
    }

    /**
     * Standalone Observe-Act-Resnapshot Loop using AccessibilitySnapshotEngine (@eN) +
     * PersonalAgentBrain.resolveSnapshotBatch + UniversalActionExecutor.
     * Captures up to MAX_RESNAPSHOT_CYCLES = 3 snapshots, excluding completedUids so
     * already-filled controls are never re-filled when new conditional fields unlock.
     */
    async runObserveActResnapshotLoop(options = {}) {
        if (!this.snapshotEngine || !this.actionExecutor || !this.brain) {
            return { status: 'error', reason: 'missing_snapshot_dependencies', cycles: 0, filled: 0 };
        }
        this.actionExecutor.setDependencies({ orchestrator: this, snapshotEngine: this.snapshotEngine, brain: this.brain, cursor: this.cursor });

        const maxCycles = options.maxResnapshotCycles || 3;
        const rootNode = options.rootNode || (typeof document !== 'undefined' ? document : null);
        const completedUids = options.completedUids instanceof Set ? options.completedUids : new Set();
        const usedValues = options.usedValues instanceof Set ? options.usedValues : new Set();
        const pageContext = options.pageContext || this.extractPageContext?.() || {};

        let cyclesRun = 0;
        let totalFilled = 0;
        let totalSkipped = 0;
        const executedActions = [];

        const wasRunning = this.isRunning;
        if (!wasRunning) {
            this.isRunning = true;
            this.state = 'RUNNING';
        }
        try {
            for (let cycle = 0; cycle < maxCycles && this.isRunning; cycle++) {
                await this.waitIfPaused();
                if (!this.isRunning) break;
                const snapshot = this.snapshotEngine.captureSnapshot(rootNode, { excludeUids: completedUids });
                const interactiveNodes = (snapshot?.nodes || []).filter(n => n.role !== 'button' && (!n.uid || !this.sessionSkippedUids.has(n.uid)));
                if (interactiveNodes.length === 0) break;

                cyclesRun++;
                const batchPlan = await this.brain.resolveSnapshotBatch(
                    { ...snapshot, nodes: interactiveNodes },
                    { ...pageContext, usedValues, virtualCursor: this.cursor, strictInstantOnly: Boolean(options.strictInstantOnly) }
                );

                let actedThisCycle = 0;
                for (const act of (batchPlan?.actions || [])) {
                    await this.waitIfPaused();
                    if (!this.isRunning) break;
                    if (act.uid && this.sessionSkippedUids.has(act.uid)) {
                        completedUids.add(act.uid);
                        totalSkipped++;
                        continue;
                    }
                    const execRes = await this.actionExecutor.executeActionByRef(
                        act.ref,
                        { ...act, recordSession: true },
                        {
                            usedValues,
                            pageContext,
                            enhancedCompatibilityMode: options.enhancedCompatibilityMode
                        }
                    );
                    if (act.uid) completedUids.add(act.uid);
                    executedActions.push({ cycle, ref: act.ref, uid: act.uid, action: act.action, value: execRes?.value ?? act.value, ...execRes });
                    if (execRes?.success && !execRes?.skipped) {
                        totalFilled++;
                        actedThisCycle++;
                    } else {
                        totalSkipped++;
                    }
                }

                if (actedThisCycle === 0) break;
                if (options.resnapshotDelayMs && this.cursor?.sleep) {
                    await this.cursor.sleep(options.resnapshotDelayMs);
                }
            }
        } finally {
            if (!wasRunning) {
                this.isRunning = false;
                if (this.state === 'RUNNING') this.state = 'COMPLETED';
            }
        }

        return {
            status: 'completed',
            cycles: cyclesRun,
            filled: totalFilled,
            skipped: totalSkipped,
            completedUids: Array.from(completedUids),
            actions: executedActions
        };
    }

    /**
     * Determine whether an askUser question is company- or role-specific (kept session-only)
     * vs. a global candidate fact (persisted permanently with user_confirmed: true).
     */
    isCompanyOrRoleSpecificQuestion(label, intent = '', context = {}) {
        const q = String(label || '').toLowerCase();
        const normIntent = String(intent || '').toLowerCase();
        if (normIntent === 'how_did_you_hear' || normIntent === 'why_company') return true;
        if (/\b(how\s+did\s+you\s+hear|where\s+did\s+you\s+hear|hear\s+about\s+us|why\s+(?:this\s*)?(?:company|role|position|team)|why\s+do\s+you\s+want\s+to\s+work\s+(?:at|for|here)|relocat(?:e|ing)\s+to\s+[a-z]+|work\s+onsite\s+at|hybrid\s+schedule\s+at|available\s+for\s+this\s+shift)\b/i.test(q)) {
            return true;
        }
        const comp = String(context?.company || '').trim().toLowerCase();
        if (comp && comp.length >= 3 && q.includes(comp)) {
            return true;
        }
        return false;
    }

    /**
     * Execute interaction (click, type, select, file upload)
     */
    async executeAction(field, answer, isRequiredField = false) {
        await this.checkPauseGate();
        if (!this.isRunning && this.state === 'STOPPED') return false;
        const lookupId = field.uid || field.agentId;
        if (lookupId && typeof document !== 'undefined') {
            const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                ? CSS.escape(lookupId)
                : String(lookupId).replace(/"/g, '\\"');
            const liveEl = document.querySelector?.(`[data-agent-uid="${escapedId}"]`) || document.querySelector?.(`[data-agent-id="${escapedId}"]`);
            if (liveEl) {
                field.element = liveEl;
            }
        }
        const element = field.element;
        if (!element) return false;
        const fieldType = field.type;

        // 1. File Upload (Resume / Document attachment)
        if (fieldType === 'file' || element.type === 'file' || (element.tagName === 'INPUT' && element.type === 'file')) {
            return await this.handleFileUploadAction(field);
        }

        // 2. Searchable Comboboxes (React-Select, Select2, Downshift, ATS comboboxes)
        if (this.isSearchableCombobox(element)) {
            return await this.fillSearchableCombobox(element, answer, field, isRequiredField);
        }

        // 3. Select & Custom Dropdowns
        if (fieldType === 'select' || fieldType === 'custom-select') {
            return await this.selectFromDropdown(field, answer, isRequiredField);
        } else if (fieldType === 'radio' || element.type === 'radio' || (element.getAttribute && (element.getAttribute('role') === 'radio' || element.getAttribute('role') === 'switch')) || (element.tagName === 'BUTTON' && element.closest?.('[role="radiogroup"], .yes-no-group'))) {
            const ok = await this.selectChoiceOption(field, answer, { isRequiredField });
            if (ok) return true;
            return await this.selectRadioButton(field, answer, isRequiredField);
        } else if (fieldType === 'checkbox' || element.type === 'checkbox' || (element.getAttribute && element.getAttribute('role') === 'checkbox')) {
            return await this.selectChoiceOption({ ...field, fieldKind: field.fieldKind || 'checkbox_single' }, answer, { isRequiredField });
        } else {
            // Text inputs, textareas, search inputs, dates, and phone numbers
            const fieldLabel = (field.label || '').toLowerCase();
            const isPhoneField = fieldType === 'tel' || /phone|mobile/i.test(fieldLabel) || field.intent === 'phone';
            const isCountryCodeField = field.intent === 'country_code' || /country\s*code|dial\s*code/i.test(fieldLabel);

            // 2.1. Dedicated Country Code Selection ONLY when profile has country/code
            if (isCountryCodeField || isPhoneField) {
                const userCountryCode = this.brain?.profile?.country_code || '';
                const userCountry = this.brain?.profile?.country || '';
                if (userCountryCode || userCountry) {
                    await this.handlePhoneCountryCode(element, userCountryCode, userCountry);
                }
                if (isCountryCodeField) return true;
            }

            // 2.2. Value Preparation & Cleansing
            let typeVal = String(answer || '');
            if (/city|town|residing/i.test(fieldLabel)) {
                // Strip degree/technology prefix noise if ever present
                typeVal = typeVal.replace(/^(?:technology|engineering|bachelor|master|science|arts|university|college|school|institute)[\s\-_]*/i, '').trim();
            } else if (isPhoneField && !isCountryCodeField) {
                // Strip international dial prefix ONLY when a separate country code selector is active on the form
                typeVal = this.formatPhoneForField(typeVal, element, field, this._orderedFields);
            }

            this.cursor.setStatus(`Typing: ${field.label}...`, '✍️', 'typing');
            await this.cursor.moveTo(element);
            await this.cursor.click(element);

            // Clear element completely before typing
            try {
                if (this.cursor && typeof this.cursor.setNativeValue === 'function') {
                    this.cursor.setNativeValue(element, '');
                } else {
                    element.value = '';
                }
                element.dispatchEvent(new Event('input', { bubbles: true }));
            } catch (e) { }

            await this.cursor.type(element, typeVal, { humanSpeed: true });

            // Enforce React/Vue/Angular native prototype descriptor sync
            try {
                const proto = Object.getPrototypeOf(element);
                const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                    || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set)
                    || (typeof window !== 'undefined' && window.HTMLTextAreaElement && Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set);
                if (nativeSetter) {
                    nativeSetter.call(element, String(typeVal));
                } else {
                    element.value = String(typeVal);
                }
                element.dispatchEvent(new Event('input', { bubbles: true }));
                element.dispatchEvent(new Event('change', { bubbles: true }));
                // NOTICE: We do NOT dispatch blur here, because premature blur causes autocomplete dropdowns to unmount!
            } catch (e) { }

            // CRITICAL: Inspect and actively select from any dropdown / popoff appearing after typing
            // The agent MUST select from that dropdown before moving to the next field!
            await this.ensureDropdownSelectionAndDismiss(element, typeVal, field, isRequiredField);

            // Now that dropdown selection has been made and committed, safely blur the element
            try {
                element.dispatchEvent(new Event('blur', { bubbles: true }));
            } catch (e) { }

            return true;
        }
    }

    /**
     * Inspect and actively select country code for phone number inputs across ATS platforms
     * (e.g. SmartRecruiters .c-phone-input__country-select, Greenhouse, Lever, Workday, intl-tel-input)
     */
    async handlePhoneCountryCode(phoneElement, targetCode = '+91', targetCountry = 'India') {
        if (!phoneElement) return false;

        const rawCode = String(targetCode || '+91').trim();
        const countryName = String(targetCountry || 'India').trim();
        const cleanDigitsCode = rawCode.replace(/\D/g, '') || '91';
        const withPlusCode = `+${cleanDigitsCode}`;

        // 1. Check parent/container for a country code <select> or custom button trigger
        const container = phoneElement.closest('.c-phone-input, .phone-input, .intl-tel-input, .iti, [class*="phone" i], .form-group, .field') || phoneElement.parentElement;
        if (!container) return false;

        // Check A: Native <select> country code dropdown
        const selectEl = container.querySelector('select[name*="country" i], select[id*="country" i], select[name*="dial" i], select[name*="prefix" i], select[class*="country" i]');
        if (selectEl && this.isElementVisible(selectEl)) {
            const options = Array.from(selectEl.options);
            const matched = options.find(o => {
                const text = (o.text + ' ' + o.value).toLowerCase();
                return text.includes(withPlusCode) || text.includes(countryName.toLowerCase()) || text.includes(`(${cleanDigitsCode})`);
            });
            if (matched) {
                selectEl.value = matched.value;
                matched.selected = true;
                selectEl.dispatchEvent(new Event('input', { bubbles: true }));
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
        }

        // Check B: Custom button trigger (e.g. SmartRecruiters .c-phone-input__country-select, .iti__selected-flag)
        const triggerBtn = container.querySelector(
            '.c-phone-input__country-select, .iti__selected-flag, [class*="country-select" i], [class*="dial-code" i], [aria-haspopup="listbox"], button[data-testid*="country" i], [class*="country-picker" i]'
        );

        if (!triggerBtn || !this.isElementVisible(triggerBtn)) {
            return false;
        }

        // Check if the trigger already displays the correct country code
        const currentTriggerText = (triggerBtn.textContent || triggerBtn.innerText || '').trim();
        if (currentTriggerText.includes(withPlusCode) || currentTriggerText.includes(countryName)) {
            console.log(`[AgentOrchestrator] ✅ Country code "${withPlusCode}" is already selected on phone input.`);
            return true;
        }

        console.log(`[AgentOrchestrator] 🌐 Opening country code selector for "${withPlusCode}" (${countryName})...`);
        this.cursor.setStatus(`Selecting Country Code: ${withPlusCode}...`, '🌐', 'moving');

        // Click trigger button to open the country dropdown popover
        await this.cursor.moveTo(triggerBtn);
        this.cursor.highlightElement(triggerBtn);
        await this.cursor.click(triggerBtn);
        if (typeof triggerBtn.click === 'function') triggerBtn.click();
        await this.cursor.sleep(400);

        // Check if there is an open search bar inside the popover
        const searchInput = document.querySelector(
            '.c-country-select__search-input, input[placeholder*="country" i], input[placeholder*="search" i], input[type="search"], [role="listbox"] input, input[aria-label*="search" i]'
        );

        if (searchInput && this.isElementVisible(searchInput)) {
            await this.cursor.moveTo(searchInput);
            await this.cursor.click(searchInput);
            // Type the country name to filter list
            await this.cursor.type(searchInput, countryName, { humanSpeed: true });
            await this.cursor.sleep(350);
        }

        // Locate country items in the open popover
        const countryItemSelectors = [
            '.c-country-select__list li',
            '.c-country-select__item',
            '.iti__country',
            '[role="listbox"] [role="option"]',
            '[role="listbox"] li',
            'li[data-country-code]',
            'li[data-dial-code]',
            '.country-list li',
            'ul[class*="country"] li'
        ];

        let visibleItems = [];
        for (const sel of countryItemSelectors) {
            const found = Array.from(document.querySelectorAll(sel)).filter(el => this.isElementVisible(el));
            if (found.length > 0) {
                visibleItems = found;
                break;
            }
        }

        let bestItem = null;
        if (visibleItems.length > 0) {
            // Priority 1: Contains both country name and code (e.g. "India +91")
            bestItem = visibleItems.find(el => {
                const txt = (el.textContent || el.innerText || '').toLowerCase();
                return txt.includes(countryName.toLowerCase()) && (txt.includes(withPlusCode) || txt.includes(cleanDigitsCode));
            });

            // Priority 2: Contains withPlusCode (e.g. "+91")
            if (!bestItem) {
                bestItem = visibleItems.find(el => {
                    const txt = (el.textContent || el.innerText || '').toLowerCase();
                    return txt.includes(withPlusCode);
                });
            }

            // Priority 3: Contains country name (e.g. "India")
            if (!bestItem) {
                bestItem = visibleItems.find(el => {
                    const txt = (el.textContent || el.innerText || '').toLowerCase();
                    return txt.includes(countryName.toLowerCase());
                });
            }

            // Interactive Fallback: If not found or ambiguous, ask user!
            if (!bestItem && this.cursor && typeof this.cursor.askUser === 'function') {
                const choices = visibleItems
                    .map(el => (el.textContent || el.innerText || '').trim())
                    .filter(t => t.length > 0)
                    .slice(0, 8);
                if (choices.length > 0) {
                    this.cursor.setStatus(`Select your Country Code:`, '❓', 'asking');
                    const picked = await this.cursor.askUser(`Select your Country Code:`, choices);
                    if (picked) {
                        bestItem = visibleItems.find(el => (el.textContent || el.innerText || '').trim().toLowerCase() === picked.toLowerCase().trim());
                    }
                }
            }

            if (bestItem) {
                const itemText = (bestItem.textContent || bestItem.innerText || '').trim();
                console.log(`[AgentOrchestrator] ✅ Selecting country code item: "${itemText}"`);
                await this.cursor.moveTo(bestItem);
                this.cursor.highlightElement(bestItem);
                await this.cursor.click(bestItem);
                bestItem.click();
                if (typeof MouseEvent !== 'undefined') {
                    bestItem.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                    bestItem.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
                    bestItem.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                }
                await this.cursor.sleep(300);
            }
        }

        // Ensure popover is dismissed cleanly
        await this.dismissLingeringPopoffs();
        return !!bestItem;
    }

    /**
     * Inspect and actively select from any dropdown / popoff appearing after typing
     * (e.g. City autocomplete on SmartRecruiters, Google Places, Lever, Workday)
     * The agent MUST select from that dropdown before moving to the next field!
     */
    async ensureDropdownSelectionAndDismiss(element, answer, field = {}, isRequiredField = false) {
        if (!element) return;

        const targetText = String(answer || '').trim().toLowerCase();
        const fieldLabel = (field.label || '').toLowerCase();

        // Detect if this field is known to show an autocomplete dropdown
        const isLikelyDropdownField =
            (typeof element.getAttribute === 'function' && (
                element.getAttribute('role') === 'combobox' ||
                element.getAttribute('aria-autocomplete') ||
                element.getAttribute('aria-haspopup') === 'listbox'
            )) ||
            Boolean(element.closest?.('.select__control, .select2-container, [data-combobox]')) ||
            /city|location|country|state|province|school|university|degree|discipline|month|year|privacy|sponsorship|hear\s*about/i.test(fieldLabel);

        const maxWaitMs = isLikelyDropdownField ? 2000 : 80;
        const pollInterval = 80;
        const startTime = Date.now();

        // Common autocomplete suggestions container & item selectors across ATS platforms
        const suggestionSelectors = [
            // Standard ARIA listbox & option
            '[role="listbox"] [role="option"]',
            '[role="listbox"] li',
            '[role="listbox"] > div[tabindex]',
            // SmartRecruiters specific (.oneclick-ui, spl-autocomplete, c-autocomplete)
            '.c-autocomplete__list li',
            '.c-autocomplete__item',
            '.c-autocomplete__menu li',
            '.c-autocomplete__menu > div',
            '.spl-select-options li',
            '.spl-autocomplete-item',
            '.spl-autocomplete__option',
            // Google Places & Typeahead
            '.pac-container .pac-item',
            '.typeahead-dropdown .item',
            '.typeahead .dropdown-item',
            '.suggestions-list li',
            '.suggestions-list [class*="item"]',
            'ul[class*="suggestion"] li',
            'div[class*="suggestion-item"]',
            'ul[class*="autocomplete"] li',
            'div[class*="autocomplete-item"]',
            'ul[class*="options"] li',
            'div[class*="option-item"]',
            // Generic active dropdown menus
            '.dropdown-menu.show li',
            '.dropdown-menu.show a',
            '.dropdown-menu.visible li',
            '[aria-expanded="true"] + [role="listbox"] [role="option"]'
        ];

        let visibleOptions = [];

        // Actively watch via MutationObserver + fast poll until suggestions dropdown appears
        visibleOptions = await this.waitForPopupOptions(suggestionSelectors, maxWaitMs, pollInterval);
        if (visibleOptions.length === 0) {
            visibleOptions = this.findVisibleDropdownOptions(element);
        }

        if (visibleOptions.length > 0) {
            console.log(`[AgentOrchestrator] 🎯 Dropdown detected for "${field.label || 'field'}" with ${visibleOptions.length} options! Must select option before moving to next field...`);
            this.cursor.setStatus(`Selecting from dropdown for "${field.label || 'field'}"...`, '🎯', 'moving');

            // Priority 0: Ranked similarity scorer (exact normalized, prefix/paren-strip, token+bigram similarity)
            const rankedPick = this.pickBestDropdownOption(visibleOptions, answer, field.label || '');
            let bestOption = rankedPick ? rankedPick.element : null;

            // Priority 1: Exact text match (preserved fallback)
            if (!bestOption) {
                bestOption = visibleOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text === targetText;
                });
            }

            // Priority 2: Option text includes target answer (e.g. "Ghaziabad, Uttar Pradesh, India" includes "ghaziabad")
            if (!bestOption) {
                bestOption = visibleOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text.includes(targetText);
                });
            }

            // Priority 3: Token overlap match
            if (!bestOption && targetText.length > 2) {
                const targetTokens = targetText.split(/[\s,]+/).filter(w => w.length > 2);
                bestOption = visibleOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return targetTokens.some(tok => text.includes(tok));
                });
            }

            // Priority 4: Scroll inside scrollable pop-up container if option wasn't in initial visible slice
            if (!bestOption && visibleOptions.length > 0) {
                bestOption = await this.scrollPopupForMatchingOption(visibleOptions[0], targetText);
            }

            // Priority 5: Vision AI Set-of-Mark Fallback if DOM matching was ambiguous
            if (!bestOption && visibleOptions.length > 1) {
                const visionPick = await this.locateTargetViaVision(
                    `Select the option that best matches "${answer}" for "${field.label || 'field'}"`,
                    visibleOptions.slice(0, 12)
                );
                if (visionPick && visionPick.element) {
                    bestOption = visionPick.element;
                }
            }

            // Priority 6: Interactive selection if required and match is still ambiguous
            if (!bestOption && isRequiredField && this.cursor && typeof this.cursor.askUser === 'function') {
                const choices = visibleOptions
                    .map(opt => (opt.textContent || opt.innerText || '').trim())
                    .filter(t => t.length > 0)
                    .slice(0, 8);
                if (choices.length > 0) {
                    this.cursor.setStatus(`Select your ${field.label || 'Choice'}:`, '❓', 'asking');
                    const picked = await this.cursor.askUser(`Select option for: ${field.label}`, choices);
                    if (picked) {
                        bestOption = visibleOptions.find(opt =>
                            (opt.textContent || opt.innerText || '').trim().toLowerCase() === picked.toLowerCase().trim()
                        );
                        if (bestOption && this.brain && typeof this.brain.saveToMemory === 'function') {
                            this.brain.saveToMemory(field.label, picked, field);
                        }
                    }
                }
            }

            // Priority 7: Fallback selection — pick the top suggestion provided by the ATS
            if (!bestOption) {
                bestOption = visibleOptions[0];
            }

            if (bestOption) {
                const optText = (bestOption.textContent || bestOption.innerText || '').trim();
                console.log(`[AgentOrchestrator] ✅ Selecting dropdown item: "${optText}"`);
                this.cursor.setStatus(`Selected: "${optText}"`, '🎯', 'moving');

                if (this.scrollIfNeeded(bestOption)) {
                    await this.cursor.sleep(40);
                }

                await this.trustedClick(bestOption);

                await this.cursor.sleep(150);

                // Commit check: Press Enter if element is still focused and dropdown needs confirmation
                try {
                    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                    element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                } catch (e) { }

                await this.cursor.sleep(100);
            }
        } else {
            // Check if there is a manual entry link (e.g. "Cannot find your city? Click here to fill in manually")
            if (/city|location/i.test(fieldLabel)) {
                try {
                    const manualLinks = Array.from(document.querySelectorAll('a, button, [role="button"], span')).filter(el => {
                        const txt = (el.textContent || '').trim().toLowerCase();
                        return /cannot\s*find.*city|fill\s*in\s*manually|enter\s*manually/i.test(txt);
                    });
                    if (manualLinks.length > 0 && this.isElementVisible(manualLinks[0])) {
                        console.log('[AgentOrchestrator] ℹ️ Found "fill in manually" link for city. Clicking...');
                        manualLinks[0].click();
                        await this.cursor.sleep(300);
                    }
                } catch (e) { }
            }
        }

        // Final check: Ensure no popoff or listbox remains open before moving to the next field
        await this.dismissLingeringPopoffs();
    }

    /**
     * Dismiss any lingering or unclosed popoffs, open dropdowns, or country code overlays
     */
    async dismissLingeringPopoffs() {
        try {
            // Check if open listboxes, country code menus, or typeahead suggestions are still visible
            const openMenus = Array.from(document.querySelectorAll(
                '[role="listbox"]:not([aria-hidden="true"]), .dropdown-menu.show, .c-autocomplete__list, .c-autocomplete__menu, .spl-select-options, .c-country-select, .c-country-select__menu, .iti__country-list'
            )).filter(el => this.isElementVisible(el));

            if (openMenus.length > 0) {
                // Press Escape to dismiss
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
                document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));

                // Dispatch click on document body to clear focus
                if (document.body) {
                    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
                    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                }
                await this.cursor.sleep(120);
            }
        } catch (e) { }
    }

    /**
     * Post-action verification and self-correction loop (Claude in Chrome verify-actuator pattern)
     */
    async verifyAndCorrectAction(field, element, expectedAnswer) {
        if (!element) return { verified: true };
        await this.cursor.sleep(80);

        const type = field.type || element.type || (element.tagName ? element.tagName.toLowerCase() : 'text');
        const expectedStr = String(expectedAnswer).trim().toLowerCase();
        const isCombobox = this.isSearchableCombobox(element);
        let actualStr = '';

        if (element.tagName === 'SELECT') {
            const opt = element.options ? element.options[element.selectedIndex] : null;
            actualStr = opt ? (opt.value || opt.text || '').trim().toLowerCase() : '';
        } else if (isCombobox || type === 'custom-select') {
            const wrapper = element.closest?.('.select__control, .select2-container, [data-combobox], [class*="select" i]') || element.parentElement;
            const singleVal = wrapper?.querySelector?.('.select__single-value, [class*="singleValue" i], .select2-selection__rendered, [aria-selected="true"]');
            actualStr = String(element.value || singleVal?.textContent || element.textContent || '').trim().toLowerCase();
        } else if (type === 'radio' || (element.getAttribute && element.getAttribute('role') === 'radio')) {
            const group = this.getRadioGroup(element);
            const anySelected = group.some(r => {
                if (r.checked || (r.getAttribute && r.getAttribute('aria-checked') === 'true')) return true;
                if (r.shadowRoot && typeof r.shadowRoot.querySelector === 'function') {
                    const inner = r.shadowRoot.querySelector('input[type="radio"], [role="radio"]');
                    if (inner && (inner.checked || (inner.getAttribute && inner.getAttribute('aria-checked') === 'true'))) return true;
                }
                return false;
            });
            return { verified: anySelected, actual: anySelected ? 'selected' : 'unselected' };
        } else if (type === 'checkbox' || (element.getAttribute && element.getAttribute('role') === 'checkbox')) {
            const isChecked = !!(element.checked || (element.getAttribute && element.getAttribute('aria-checked') === 'true'));
            return { verified: isChecked, actual: isChecked ? 'checked' : 'unchecked' };
        } else {
            actualStr = (element.value || element.textContent || '').trim().toLowerCase();
        }

        const isPhoneVerify = type === 'tel' || field.intent === 'phone' || (/phone|mobile|tel\b/i.test(field.label || '') && !/country/i.test(field.label || ''));
        let matches = actualStr.length > 0 && (actualStr === expectedStr || actualStr.includes(expectedStr) || expectedStr.includes(actualStr));
        if (!matches && isPhoneVerify && actualStr.length >= 7) {
            const aDigits = actualStr.replace(/\D/g, '').slice(-10);
            const eDigits = expectedStr.replace(/\D/g, '').slice(-10);
            if (aDigits.length >= 7 && aDigits === eDigits) matches = true;
        }
        if (!matches && (isCombobox || type === 'custom-select') && actualStr.length > 0) {
            const pickCheck = this.pickBestDropdownOption([actualStr], expectedStr, field.label || '');
            if (pickCheck && pickCheck.score >= 0.45) matches = true;
            else if (/^\d{1,2}$/.test(expectedStr)) {
                const MONTH_ABBR = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
                const mNum = parseInt(expectedStr, 10);
                if (mNum >= 1 && mNum <= 12 && actualStr.startsWith(MONTH_ABBR[mNum - 1])) matches = true;
            }
        }
        const isInvalid = element.getAttribute && element.getAttribute('aria-invalid') === 'true';

        // Check for visible error message container (supports LinkedIn Easy Apply & standard ATS error nodes)
        const container = (typeof element.closest === 'function')
            ? element.closest('.fb-dash-form-element, .artdeco-text-input--container, .form-group, [data-automation-id="formField"], .field, fieldset') || element.parentElement
            : element.parentElement;
        const errorNode = (container && typeof container.querySelector === 'function')
            ? container.querySelector('.has-error, .is-invalid, .invalid-feedback, .error-message, [role="alert"], .artdeco-inline-feedback--error, [data-test-form-element-error], .fb-dash-form-element__error-message')
            : null;
        const errorText = errorNode ? (errorNode.textContent || errorNode.innerText || '').trim() : '';

        let counterMax = (typeof element.maxLength === 'number' && element.maxLength > 0 && element.maxLength < 100000) ? element.maxLength : 0;
        let counterOverflow = false;
        if (container && typeof container.querySelectorAll === 'function') {
            for (const n of Array.from(container.querySelectorAll('.fb-dash-form-element__character-count, span, p, div'))) {
                const m = (n.textContent || '').trim().match(/^(\d+)\s*\/\s*(\d+)$/);
                if (m) {
                    const cur = parseInt(m[1], 10);
                    const max = parseInt(m[2], 10);
                    if (max > 0) counterMax = counterMax ? Math.min(counterMax, max) : max;
                    if (max > 0 && cur > max) counterOverflow = true;
                }
            }
        }
        const hasErrorNode = Boolean(errorNode && errorText.length > 0) || Boolean(container?.classList?.contains('fb-dash-form-element--error'));

        if (matches && !isInvalid && !hasErrorNode && !counterOverflow) {
            return { verified: true, actual: actualStr };
        }
        if (isCombobox) {
            return { verified: matches && !isInvalid && !hasErrorNode, actual: actualStr };
        }

        // Self-Correction Fallback Loop
        console.warn(`[AgentOrchestrator] ⚠️ Verification flag on "${field.label}" (err="${errorText}"). Attempting intelligent self-correction...`);
        this.cursor.setStatus(`Validating: ${field.label || 'Field'}...`, '🔧', 'moving');

        let correctedVal = expectedAnswer;
        if (type === 'tel' || /phone|mobile/i.test(field.label || '')) {
            const digits = String(expectedAnswer).replace(/\D/g, '');
            correctedVal = digits.length > 10 ? digits.slice(-10) : digits;
        } else if (type === 'date' || /date|birth/i.test(field.label || '')) {
            const dStr = String(expectedAnswer).trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
                const [y, m, d] = dStr.split('-');
                correctedVal = `${m}/${d}/${y}`;
            } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(dStr)) {
                const [m, d, y] = dStr.split('/');
                correctedVal = `${y}-${m}-${d}`;
            }
        } else if (this.brain && (isInvalid || hasErrorNode || counterOverflow || type === 'number')) {
            if (typeof this.brain.resolveValidationRepair === 'function') {
                const repairRes = await this.brain.resolveValidationRepair(field.label || '', expectedAnswer, {
                    errorText,
                    maxLength: counterMax,
                    type,
                    element
                });
                if (repairRes && repairRes.value !== null && repairRes.value !== undefined) {
                    correctedVal = repairRes.value;
                }
            } else if (typeof this.brain.deriveNumericOrShortFallback === 'function') {
                correctedVal = this.brain.deriveNumericOrShortFallback(field.label || '', expectedAnswer, {
                    errorText,
                    maxLength: counterMax,
                    forceNumeric: isInvalid || hasErrorNode,
                    isNumeric: type === 'number' || isInvalid || hasErrorNode,
                    element
                });
            }
        }

        try {
            const proto = Object.getPrototypeOf(element);
            const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set);
            if (nativeSetter) {
                nativeSetter.call(element, String(correctedVal));
            } else {
                element.value = String(correctedVal);
            }
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
            element.dispatchEvent(new Event('blur', { bubbles: true }));
        } catch (e) { }

        await this.cursor.sleep(100);
        const recheckVal = (element.value || '').trim();
        const recheckMatches = recheckVal.length > 0;
        const recheckInvalid = element.getAttribute && element.getAttribute('aria-invalid') === 'true';

        if (recheckMatches && !recheckInvalid) {
            console.log(`[AgentOrchestrator] 🎯 Self-correction succeeded for "${field.label}" with value: ${correctedVal}`);
            this.cursor.setStatus(`Corrected: ${field.label || 'Field'} 🎯`, '🎯', 'idle');
            return { verified: true, corrected: true, value: correctedVal };
        }

        return { verified: recheckMatches, actual: recheckVal, warning: true };
    }

    /**
     * Collect all radio options in a group (supports native, ARIA role="radio", and Shadow DOM)
     */
    getRadioGroup(element) {
        if (!element) return [];
        const name = element.name;
        let radioGroup = [];
        if (name) {
            radioGroup = Array.from(document.querySelectorAll(`input[type="radio"][name="${name}"]`));
        }
        if (radioGroup.length <= 1) {
            let cur = element;
            let container = null;
            for (let s = 0; s < 8 && cur; s++) {
                if (typeof cur.matches === 'function' && cur.matches('fieldset, [role="radiogroup"], spl-radio-group, [role="listitem"], .form-group, .question, .field, [class*="question" i]')) {
                    container = cur;
                    break;
                }
                cur = cur.parentElement || (typeof cur.getRootNode === 'function' && cur.getRootNode().host ? cur.getRootNode().host : null);
            }
            if (!container) container = element.parentElement;
            if (container && typeof container.querySelectorAll === 'function') {
                const found = Array.from(container.querySelectorAll('input[type="radio"], [role="radio"], spl-radio'));
                if (found.length > 0) radioGroup = found;
            }
        }
        if (radioGroup.length === 0) {
            radioGroup = [element];
        }
        return radioGroup;
    }

    /**
     * Resolve interactive visible click target for a radio/checkbox control (label before hidden 0x0 input)
     */
    getChoiceClickTarget(element) {
        if (!element) return null;
        if (this.aue && typeof this.aue.getChoiceClickTarget === 'function') {
            const t = this.aue.getChoiceClickTarget(element);
            if (t) return t;
        }
        const root = typeof element.getRootNode === 'function' ? element.getRootNode() : null;
        if (element.id) {
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(element.id) : element.id;
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : (typeof document !== 'undefined' ? document : null);
            const forLbl = searchRoot?.querySelector?.(`label[for="${escId}"]`) || (typeof document !== 'undefined' ? document.querySelector?.(`label[for="${escId}"]`) : null);
            if (forLbl) return forLbl;
        }
        if (typeof element.closest === 'function') {
            const wrapLbl = element.closest('label, .c-radio, .radio-label, .form-check, .checkbox-wrapper, spl-radio, spl-checkbox');
            if (wrapLbl) return wrapLbl;
        }
        if (element.parentElement && typeof element.parentElement.querySelector === 'function') {
            const adj = element.parentElement.querySelector('label, .c-radio__label, .radio-label, .custom-control-label');
            if (adj && adj !== element && !adj.contains?.(element)) return adj;
        }
        return element;
    }

    /**
     * Reliable selection & post-click state verification for radios, checkboxes, ARIA switches, and button toggles
     */
    async selectChoiceOption(fieldOrEl, targetValue, options = {}) {
        const field = (fieldOrEl && (fieldOrEl.element || fieldOrEl.options))
            ? fieldOrEl
            : { element: fieldOrEl, label: '', type: fieldOrEl?.type || 'radio', options: [] };
        const element = field.element;
        const fieldKind = field.fieldKind || (field.type === 'checkbox' || element?.type === 'checkbox' || element?.getAttribute?.('role') === 'checkbox' ? 'checkbox_single' : 'radio_group');
        const questionLabel = String(field.questionLabel || field.label || element?.getAttribute?.('aria-label') || element?.name || 'Choice').trim();
        const isRequiredField = Boolean(options.isRequiredField ?? field.required);
        const sleepMs = async (ms) => {
            if (this.executionGate && (this.isRunning || this.executionGate.status === 'RUNNING' || this.executionGate.status === 'PAUSED') && typeof this.executionGate.interruptibleSleep === 'function') {
                await this.executionGate.interruptibleSleep(ms);
            } else if (this.cursor && typeof this.cursor.sleep === 'function') {
                await this.cursor.sleep(ms);
            } else {
                await new Promise(r => setTimeout(r, ms));
            }
        };

        const dispatchPointerMouse = (target) => {
            if (!target) return;
            if (typeof target.dispatchEvent === 'function') {
                for (const evType of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'mouseup', 'click']) {
                    try {
                        const Ctor = (evType.startsWith('pointer') && typeof PointerEvent !== 'undefined')
                            ? PointerEvent
                            : (typeof MouseEvent !== 'undefined' ? MouseEvent : null);
                        if (Ctor) target.dispatchEvent(new Ctor(evType, { bubbles: true, cancelable: true }));
                    } catch (e) { }
                }
            }
            const hasOwnClick = Object.prototype.hasOwnProperty.call(target, 'click');
            if ((typeof target.dispatchEvent !== 'function' || hasOwnClick) && typeof target.click === 'function') {
                try { target.click(); } catch (e) { }
            }
        };

        const readChoiceOptionLabel = (inp) => {
            if (!inp) return '';
            const aria = inp.getAttribute?.('aria-label') || inp.getAttribute?.('label');
            if (aria) return String(aria).trim();
            if (inp.id && typeof document !== 'undefined') {
                const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(inp.id) : inp.id;
                const l = document.querySelector(`label[for="${escId}"]`);
                if (l) return String(l.textContent || '').trim();
            }
            const wrap = inp.closest?.('label');
            if (wrap) return String(wrap.textContent || '').trim();
            if (inp.parentElement?.querySelector) {
                const sibling = inp.parentElement.querySelector('label, .c-radio__text, .radio-label, .checkbox-label, span');
                if (sibling && sibling !== inp && !sibling.contains?.(inp)) {
                    const txt = String(sibling.textContent || '').trim();
                    if (txt) return txt;
                }
            }
            return String(inp.textContent || inp.getAttribute?.('data-value') || inp.value || '').trim();
        };

        // Build normalized choice items: [{ value, label, inputEl, clickTargetEl }]
        let choiceItems = [];
        if (Array.isArray(field.options) && field.options.length > 0 && field.options[0]?.inputEl) {
            choiceItems = field.options.map(o => ({
                value: String(o.value ?? o.label ?? '').trim(),
                label: String(o.label ?? o.value ?? '').trim(),
                inputEl: o.inputEl,
                clickTargetEl: o.clickTargetEl || this.getChoiceClickTarget(o.inputEl) || o.inputEl
            }));
        } else if (fieldKind === 'checkbox_single' && element) {
            choiceItems = [{
                value: element.value || 'Yes',
                label: field.checkboxLabel || readChoiceOptionLabel(element) || questionLabel,
                inputEl: element,
                clickTargetEl: this.getChoiceClickTarget(element) || element
            }];
        } else if (element) {
            const rawEls = this.getRadioGroup(element);
            choiceItems = rawEls.map(inp => ({
                value: String(inp.getAttribute?.('data-value') || inp.value || readChoiceOptionLabel(inp)).trim(),
                label: readChoiceOptionLabel(inp),
                inputEl: inp,
                clickTargetEl: this.getChoiceClickTarget(inp) || inp
            }));
        }

        if (choiceItems.length === 0) return false;

        const isOptionChecked = (item) => {
            const { inputEl, clickTargetEl } = item;
            if (inputEl?.checked === true) return true;
            if (inputEl?.getAttribute?.('aria-checked') === 'true' || inputEl?.getAttribute?.('aria-pressed') === 'true') return true;
            if (clickTargetEl?.checked === true) return true;
            if (clickTargetEl?.getAttribute?.('aria-checked') === 'true' || clickTargetEl?.getAttribute?.('aria-pressed') === 'true') return true;
            if (inputEl?.shadowRoot && typeof inputEl.shadowRoot.querySelector === 'function') {
                const inner = inputEl.shadowRoot.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
                if (inner && (inner.checked === true || inner.getAttribute?.('aria-checked') === 'true')) return true;
            }
            return false;
        };

        const applyNativeSync = (item, desiredState = true) => {
            const { inputEl } = item;
            const keyTarget = item.clickTargetEl || item.ariaRadioEl || inputEl;
            if (!inputEl && !keyTarget) return;
            if (inputEl && inputEl.tagName === 'INPUT') {
                try {
                    const desc = (typeof HTMLInputElement !== 'undefined' && Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked'))
                        || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'checked'));
                    if (desc && desc.set) {
                        desc.set.call(inputEl, desiredState);
                    } else {
                        inputEl.checked = desiredState;
                    }
                } catch (e) {
                    inputEl.checked = desiredState;
                }
                if (typeof Event !== 'undefined' && typeof inputEl.dispatchEvent === 'function') {
                    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                }
            } else if (desiredState && keyTarget) {
                try { keyTarget.focus?.(); } catch (e) { }
                if (typeof KeyboardEvent !== 'undefined' && typeof keyTarget.dispatchEvent === 'function') {
                    keyTarget.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true, cancelable: true }));
                    keyTarget.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', keyCode: 32, bubbles: true, cancelable: true }));
                } else if (typeof keyTarget.click === 'function') {
                    keyTarget.click();
                }
            }
            if (inputEl && inputEl.shadowRoot && typeof inputEl.shadowRoot.querySelector === 'function') {
                const inner = inputEl.shadowRoot.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
                if (inner) {
                    if (inner.tagName === 'INPUT') inner.checked = desiredState;
                    if (typeof inner.click === 'function') inner.click();
                    inner.dispatchEvent?.(new Event('input', { bubbles: true }));
                    inner.dispatchEvent?.(new Event('change', { bubbles: true }));
                }
            }
        };

        const clickAndVerifyItem = async (item, desiredState = true) => {
            const clickTargetEl = item.clickTargetEl || item.inputEl;
            if (!clickTargetEl) return false;

            if (desiredState && isOptionChecked(item)) return true;
            if (!desiredState && !isOptionChecked(item)) return true;

            this.scrollIfNeeded(clickTargetEl);
            if (this.cursor) {
                this.cursor.setStatus?.(`Selecting option: "${item.label || item.value}"...`, '☑️', 'moving');
                await this.cursor.moveTo?.(clickTargetEl);
                this.cursor.highlightElement?.(clickTargetEl);
                await this.cursor.click?.(clickTargetEl);
            }

            if (desiredState && this.actionExecutor && typeof this.actionExecutor.forceSelectRadioOption === 'function') {
                const forceOk = await this.actionExecutor.forceSelectRadioOption(item, options);
                if (forceOk) return true;
            }

            dispatchPointerMouse(clickTargetEl);

            // Wait 120ms and verify state
            await sleepMs(options.verifyDelayMs ?? 120);

            const currentlyChecked = isOptionChecked(item);
            if (currentlyChecked !== desiredState) {
                // Framework did not toggle natively from click alone -> sync native <input> checked setter + input/change
                applyNativeSync(item, desiredState);
                await sleepMs(40);
            }

            const finalState = isOptionChecked(item);
            if (finalState !== desiredState) {
                console.warn(`[AgentOrchestrator] ⚠️ Selection verification failed for "${item.label || questionLabel}" (checked=${finalState}, expected=${desiredState}).`);
                return false;
            }
            return true;
        };

        // Handle single checkbox directly ("I agree" / "Unfollow" / Yes/No)
        if (fieldKind === 'checkbox_single' && choiceItems.length === 1) {
            const wantChecked = /^(yes|true|1|checked|on|agree|i\s*agree|accept|confirm)$/i.test(String(targetValue ?? '').trim());
            const ok = await clickAndVerifyItem(choiceItems[0], wantChecked);
            if (!ok && isRequiredField && options.askOnFail !== false && this.cursor && typeof this.cursor.askUser === 'function') {
                const picked = await this.cursor.askUser(`Required Checkbox (*): ${questionLabel}`, ['I agree', 'Skip']);
                if (picked && /^(yes|agree|i\s*agree|true)/i.test(picked)) {
                    return await clickAndVerifyItem(choiceItems[0], true);
                }
            }
            return ok;
        }

        // Handle multi-select checkbox group
        if (fieldKind === 'checkbox_group') {
            const targets = Array.isArray(targetValue)
                ? targetValue.map(v => String(v).trim()).filter(Boolean)
                : String(targetValue || '').split(/\s*[;,]\s*/).map(v => v.trim()).filter(Boolean);
            let anyApplied = false;
            for (const t of targets) {
                const match = this.pickBestDropdownOption(choiceItems, t, questionLabel);
                if (match && match.element) {
                    const ok = await clickAndVerifyItem(match.element, true);
                    if (ok) anyApplied = true;
                }
            }
            return anyApplied;
        }

        // Single-choice group (radio_group / yes_no / button toggle)
        const findMatchingItem = (valStr) => {
            const want = String(valStr || '').trim().toLowerCase();
            if (!want) return null;

            // 1. Exact label or value match
            let found = choiceItems.find(it => it.label.toLowerCase() === want || it.value.toLowerCase() === want);
            if (found) return found;

            // 2. Numeric bracket match (e.g. age 22 -> "20 - 29")
            const numericVal = Number(want);
            if (Number.isFinite(numericVal) && this.brain && typeof this.brain.matchNumericBracket === 'function') {
                const bracketLabel = this.brain.matchNumericBracket(choiceItems, numericVal);
                if (bracketLabel !== null) {
                    found = choiceItems.find(it => it.label === bracketLabel || it.value === bracketLabel);
                    if (found) return found;
                }
            }

            // 3. Boolean polarity match
            if (/^(yes|true|y|i\s*agree)$/i.test(want)) {
                found = choiceItems.find(it => /^(yes|true|y|i\s*agree)$/i.test(it.label.toLowerCase()) || /^(yes|true|y)$/i.test(it.value.toLowerCase()));
                if (found) return found;
            } else if (/^(no|false|n)$/i.test(want)) {
                found = choiceItems.find(it => /^(no|false|n)$/i.test(it.label.toLowerCase()) || /^(no|false|n)$/i.test(it.value.toLowerCase()));
                if (found) return found;
            }

            // 4. Ranked similarity scorer
            const ranked = this.pickBestDropdownOption(choiceItems, valStr, questionLabel);
            return ranked ? ranked.element : null;
        };

        let chosenItem = findMatchingItem(targetValue);

        if (!chosenItem && isRequiredField && this.cursor && typeof this.cursor.askUser === 'function') {
            const optLabels = choiceItems.map(c => c.label || c.value).filter(Boolean).slice(0, 8);
            if (optLabels.length > 0) {
                const userChoice = await this.cursor.askUser(`${questionLabel} (*)`, optLabels);
                if (userChoice) {
                    chosenItem = findMatchingItem(userChoice);
                    if (chosenItem && this.brain && typeof this.brain.saveToMemory === 'function') {
                        this.brain.saveToMemory(questionLabel, chosenItem.label || userChoice, field, { userConfirmed: true });
                    }
                }
            }
        }

        if (!chosenItem) return false;

        let selectedOk = await clickAndVerifyItem(chosenItem, true);
        if (!selectedOk && isRequiredField && options.askOnFail !== false && this.cursor && typeof this.cursor.askUser === 'function') {
            const optLabels = choiceItems.map(c => c.label || c.value).filter(Boolean).slice(0, 8);
            const fallbackChoice = await this.cursor.askUser(`Please confirm selection (*): ${questionLabel}`, optLabels);
            if (fallbackChoice) {
                const retryItem = findMatchingItem(fallbackChoice) || chosenItem;
                selectedOk = await clickAndVerifyItem(retryItem, true);
                if (selectedOk && this.brain && typeof this.brain.saveToMemory === 'function') {
                    this.brain.saveToMemory(questionLabel, retryItem.label || fallbackChoice, field, { userConfirmed: true });
                }
            }
        }
        return selectedOk;
    }

    /**
     * Select radio button matching target value (supports native, Google Forms ARIA, and Shadow DOM)
     */
    async selectRadioButton(field, answer, isRequiredField = false) {
        const element = field.element;
        if (!element) return false;

        const radioGroup = this.getRadioGroup(element);
        const ansLower = String(answer || '').trim().toLowerCase();

        // Helper to extract label text associated with a radio button
        const getRadioLabel = (r) => {
            if (!r) return '';
            const aria = r.getAttribute && (r.getAttribute('aria-label') || r.getAttribute('label'));
            if (aria) return aria.trim().toLowerCase();
            const dataVal = r.getAttribute && r.getAttribute('data-value');
            if (dataVal) return dataVal.trim().toLowerCase();

            // Check Shadow DOM host label (SmartRecruiters <spl-radio label="Yes">)
            const root = typeof r.getRootNode === 'function' ? r.getRootNode() : null;
            if (root && root.host) {
                const hostLbl = root.host.getAttribute('label') || root.host.getAttribute('aria-label') || root.host.textContent;
                if (hostLbl && hostLbl.trim()) return hostLbl.trim().toLowerCase();
            }

            let labelText = '';
            if (r.id) {
                const l = document.querySelector(`label[for="${r.id}"]`);
                if (l) labelText = l.textContent || '';
            }
            if (!labelText && typeof r.closest === 'function') {
                const wrapLabel = r.closest('label');
                if (wrapLabel) labelText = wrapLabel.textContent || '';
            }
            if (!labelText && r.nextElementSibling && r.nextElementSibling.tagName === 'LABEL') {
                labelText = r.nextElementSibling.textContent || '';
            }
            if (!labelText && r.textContent && r.textContent.trim().length > 0 && r.textContent.trim().length < 80) {
                labelText = r.textContent;
            }
            return (labelText || r.value || '').trim().toLowerCase();
        };

        // Find best matching radio
        let targetRadio = null;

        // 1. Exact match by value or label
        targetRadio = radioGroup.find(r => {
            const val = (r.value || '').trim().toLowerCase();
            const lbl = getRadioLabel(r);
            return val === ansLower || lbl === ansLower;
        });

        // 2. Gender specific matching
        if (!targetRadio && /male|man/i.test(ansLower) && !/fe/i.test(ansLower)) {
            targetRadio = radioGroup.find(r => {
                const val = (r.value || '').trim().toLowerCase();
                const lbl = getRadioLabel(r);
                return /^(male|man|m)$/i.test(val) || (/male/i.test(lbl) && !/female/i.test(lbl));
            });
        } else if (!targetRadio && /female|woman/i.test(ansLower)) {
            targetRadio = radioGroup.find(r => {
                const val = (r.value || '').trim().toLowerCase();
                const lbl = getRadioLabel(r);
                return /^(female|woman|f)$/i.test(val) || /female/i.test(lbl);
            });
        }

        // 3. Boolean Yes / No matching
        if (!targetRadio && /^(yes|true|y)$/i.test(ansLower)) {
            targetRadio = radioGroup.find(r => {
                const val = (r.value || '').trim().toLowerCase();
                const lbl = getRadioLabel(r);
                return /^(yes|true|y)$/i.test(val) || /^(yes|true|y)$/i.test(lbl);
            });
        } else if (!targetRadio && /^(no|false|n)$/i.test(ansLower)) {
            targetRadio = radioGroup.find(r => {
                const val = (r.value || '').trim().toLowerCase();
                const lbl = getRadioLabel(r);
                return /^(no|false|n)$/i.test(val) || /^(no|false|n)$/i.test(lbl);
            });
        }

        // 4. Substring matching
        if (!targetRadio && ansLower.length > 2) {
            targetRadio = radioGroup.find(r => {
                const val = (r.value || '').trim().toLowerCase();
                const lbl = getRadioLabel(r);
                return lbl.includes(ansLower) || ansLower.includes(lbl) || val.includes(ansLower);
            });
        }

        // Prompt user if required and not matched
        if (!targetRadio && isRequiredField && this.cursor && typeof this.cursor.askUser === 'function') {
            const choices = radioGroup.map(r => getRadioLabel(r) || r.value).filter(Boolean);
            if (choices.length > 0) {
                const userChoice = await this.cursor.askUser(`Required Option (*): ${field.label}`, choices);
                if (userChoice) {
                    targetRadio = radioGroup.find(r => getRadioLabel(r) === userChoice.toLowerCase().trim() || r.value === userChoice);
                    if (this.brain && typeof this.brain.saveToMemory === 'function') {
                        this.brain.saveToMemory(field.label, userChoice, field);
                    }
                }
            }
        }

        if (targetRadio) {
            const rLabel = getRadioLabel(targetRadio);

            // Find best clickable element (visible label or custom styled container)
            let clickableTarget = targetRadio;
            if (targetRadio.id) {
                const l = document.querySelector(`label[for="${CSS.escape(targetRadio.id)}"]`);
                if (l) clickableTarget = l;
            }
            if (clickableTarget === targetRadio && typeof targetRadio.closest === 'function') {
                const parentWrapper = targetRadio.closest('.c-radio, .radio-label, label, .form-check, spl-radio');
                if (parentWrapper) clickableTarget = parentWrapper;
            }

            if (this.cursor) {
                this.cursor.setStatus(`Selecting option: "${rLabel || targetRadio.value}"...`, '🔘', 'moving');
                await this.cursor.moveTo(clickableTarget);
                this.cursor.highlightElement(clickableTarget);
                await this.cursor.click(clickableTarget);
            }

            // A. Native React/Vue descriptor setter for checked state
            if (targetRadio.tagName === 'INPUT') {
                try {
                    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
                    if (descriptor && descriptor.set) {
                        descriptor.set.call(targetRadio, true);
                    } else {
                        targetRadio.checked = true;
                    }
                } catch (e) {
                    targetRadio.checked = true;
                }
            }

            const isAriaRadio = targetRadio.getAttribute && targetRadio.getAttribute('role') === 'radio';
            if (isAriaRadio) {
                targetRadio.setAttribute('aria-checked', 'true');
            }

            // B. Handle Web Components / Shadow DOM internal radios
            if (targetRadio.shadowRoot && typeof targetRadio.shadowRoot.querySelector === 'function') {
                const innerRadio = targetRadio.shadowRoot.querySelector('input[type="radio"], [role="radio"]');
                if (innerRadio) {
                    if (innerRadio.tagName === 'INPUT') {
                        try {
                            const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
                            if (desc && desc.set) desc.set.call(innerRadio, true);
                            else innerRadio.checked = true;
                        } catch (e) {
                            innerRadio.checked = true;
                        }
                    }
                    if (typeof innerRadio.click === 'function') innerRadio.click();
                    innerRadio.dispatchEvent(new Event('input', { bubbles: true }));
                    innerRadio.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }

            // C. Dispatch full mouse/pointer events on clickableTarget & targetRadio
            try {
                if (typeof MouseEvent !== 'undefined') {
                    clickableTarget.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                    clickableTarget.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                    clickableTarget.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                }
            } catch (e) { }

            if (clickableTarget !== targetRadio) {
                try {
                    if (typeof targetRadio.click === 'function') targetRadio.click();
                } catch (e) { }
            }

            targetRadio.dispatchEvent(new Event('input', { bubbles: true }));
            targetRadio.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }

        return false;
    }

    /**
     * Determine if a field is truly pre-filled with a valid user value
     */
    isFieldAlreadyFilled(field, element) {
        if (!element) return false;

        // 1. File Inputs
        if (field.type === 'file' || element.type === 'file') {
            return !!(element.files && element.files.length > 0);
        }

        // 2. Radio & Checkbox (supports native inputs and ARIA role="radio" / role="checkbox")
        const role = element.getAttribute ? element.getAttribute('role') : '';
        if (field.type === 'radio' || element.type === 'radio' || role === 'radio') {
            const group = this.getRadioGroup(element);
            return group.some(r => {
                if (r.checked || (r.getAttribute && r.getAttribute('aria-checked') === 'true')) return true;
                if (r.shadowRoot && typeof r.shadowRoot.querySelector === 'function') {
                    const inner = r.shadowRoot.querySelector('input[type="radio"], [role="radio"]');
                    if (inner && (inner.checked || (inner.getAttribute && inner.getAttribute('aria-checked') === 'true'))) return true;
                }
                return false;
            });
        }
        if (field.type === 'checkbox' || element.type === 'checkbox' || role === 'checkbox') {
            return !!(element.checked || (element.getAttribute && element.getAttribute('aria-checked') === 'true'));
        }

        // 3. HTML <select> Element
        if (element.tagName === 'SELECT') {
            if (element.selectedIndex < 0) return false;
            const opt = element.options[element.selectedIndex];
            if (!opt) return false;
            const text = (opt.text || '').trim();
            const val = (opt.value || '').trim();
            if (!val && !text) return false;
            return !/^(?:select|choose|--|\bselect\s*an\s*option\b|\bchoose\s*one\b|\bnone\b)$/i.test(text);
        }

        // 4. Custom Dropdowns, Comboboxes & ARIA listboxes (handles React-Select .select__placeholder vs .select__single-value)
        if (field.type === 'custom-select' || (typeof element.getAttribute === 'function' && (element.getAttribute('role') === 'combobox' || element.getAttribute('role') === 'listbox'))) {
            const placeholderRe = /^(?:select|choose|search|type\s+to\s+search|please\s+(?:select|choose)|--|\bselect\s*an\s*option\b)(?:\.{0,3})$/i;
            const comboWrapper = typeof element.closest === 'function' ? element.closest('.select__control, .select2-container, [data-combobox]') : null;
            if (comboWrapper && typeof comboWrapper.querySelector === 'function') {
                const singleVal = comboWrapper.querySelector('.select__single-value, .select2-selection__rendered');
                if (singleVal) {
                    const svText = (singleVal.textContent || singleVal.innerText || '').trim();
                    if (svText.length > 0 && !placeholderRe.test(svText)) return true;
                }
                const placeholderEl = comboWrapper.querySelector('.select__placeholder, .select2-selection__placeholder');
                if (placeholderEl && !element.value) return false;
            }

            const ariaSelected = (typeof element.querySelector === 'function')
                ? element.querySelector('[aria-selected="true"], [class*="singleValue"], .selected-option, .is-selected')
                : null;
            if (ariaSelected) {
                const text = (ariaSelected.textContent || '').trim();
                return text.length > 0 && !placeholderRe.test(text) && text.toLowerCase() !== (field.label || '').toLowerCase();
            }

            const valAttr = (typeof element.getAttribute === 'function' ? (element.getAttribute('data-value') || element.getAttribute('aria-valuenow')) : '') || '';
            if (valAttr && !placeholderRe.test(valAttr)) return true;

            if (element.tagName === 'INPUT' && element.value && !placeholderRe.test(String(element.value).trim())) {
                const hasVisiblePlaceholder = Boolean(comboWrapper && typeof comboWrapper.querySelector === 'function' && comboWrapper.querySelector('.select__placeholder, .select2-selection__placeholder'));
                if (!hasVisiblePlaceholder) return true;
            }

            const innerText = (element.innerText || element.textContent || '').trim();
            if (innerText.length > 0 && !placeholderRe.test(innerText) && innerText.toLowerCase() !== (field.label || '').toLowerCase()) {
                return true;
            }
            return false;
        }

        // 5. Contenteditable & ARIA textbox
        if ((typeof element.hasAttribute === 'function' && element.hasAttribute('contenteditable')) || (typeof element.getAttribute === 'function' && element.getAttribute('role') === 'textbox')) {
            const text = (element.innerText || element.textContent || '').trim();
            return text.length > 0 && text.toLowerCase() !== (field.label || '').toLowerCase();
        }

        // 6. Text inputs, textareas, search inputs, dates
        const val = (element.value || '').trim();
        const placeholder = (element.placeholder || '').trim();
        if (!val) return false;
        if (placeholder && val.toLowerCase() === placeholder.toLowerCase()) return false;
        return true;
    }

    /**
     * Automatically attach user resume to file input without popping OS file dialog
     */
    async handleFileUploadAction(field) {
        const element = field.element || (field.id ? document.getElementById(field.id) : null);
        if (!element) return false;

        this.cursor.setStatus(`Attaching Resume file...`, '📎', 'moving');
        await this.cursor.moveTo(element);
        this.cursor.highlightElement(element);

        // Fetch stored resume from storage
        let resumeBlob = null;
        let resumeName = 'Resume.pdf';
        let candidateName = '';

        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            const data = await new Promise((resolve) => {
                chrome.storage.local.get(['resume', 'parsedResume', 'uploadedResume', 'default_resume'], resolve);
            });

            if (data.resume && data.resume.text) {
                resumeBlob = new Blob([data.resume.text], { type: 'application/pdf' });
                candidateName = (data.resume.metadata && data.resume.metadata.filename) || '';
            } else if (data.uploadedResume && data.uploadedResume.content) {
                resumeBlob = new Blob([data.uploadedResume.content], { type: 'application/pdf' });
                candidateName = data.uploadedResume.filename || '';
            } else if (this.brain && this.brain.resumeText) {
                resumeBlob = new Blob([this.brain.resumeText], { type: 'application/pdf' });
            }
        }

        if (!resumeBlob && this.brain && this.brain.resumeText) {
            resumeBlob = new Blob([this.brain.resumeText], { type: 'application/pdf' });
        }

        // Tailor resume filename to target job & applicant name for maximum ATS compatibility
        const pageContext = this.extractPageContext();
        const userName = (this.brain && this.brain.profile && (this.brain.profile.full_name || `${this.brain.profile.first_name || ''} ${this.brain.profile.last_name || ''}`.trim())) || 'Applicant';
        const roleClean = (pageContext.jobTitle || '').replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').slice(0, 30);
        const nameClean = userName.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_');

        if (roleClean && nameClean && roleClean !== 'Target_Position') {
            resumeName = `${nameClean}_${roleClean}_Resume.pdf`;
        } else if (candidateName) {
            resumeName = candidateName;
        } else {
            resumeName = `${nameClean || 'Applicant'}_Resume.pdf`;
        }

        if (resumeBlob && typeof DataTransfer !== 'undefined' && typeof File !== 'undefined') {
            const file = new File([resumeBlob], resumeName, { type: 'application/pdf' });
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            element.files = dataTransfer.files;

            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));

            this.cursor.setStatus(`Attached Resume: "${resumeName}" 🎉`, '📎', 'idle');
            await this.cursor.sleep(600);
            return true;
        }

        console.warn('[AgentOrchestrator] No resume file available in storage to attach.');
        return false;
    }

    /**
     * Collect all open shadow roots reachable from document/root (depth-limited, cycle-safe)
     */
    _collectShadowRoots(rootNode, visited = new Set(), out = [], depth = 0) {
        if (!rootNode || depth > 4 || visited.has(rootNode)) return out;
        visited.add(rootNode);
        try {
            const nodes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
            for (let i = 0; i < nodes.length; i++) {
                const sr = nodes[i]?.shadowRoot;
                if (sr && !visited.has(sr)) {
                    out.push(sr);
                    this._collectShadowRoots(sr, visited, out, depth + 1);
                }
            }
        } catch (e) { }
        return out;
    }

    /**
     * Check whether a candidate option row is non-selectable (disabled, spinner, empty banner)
     */
    _isNonSelectableOption(optEl) {
        if (!optEl) return true;
        if (optEl.disabled === true || optEl.getAttribute?.('aria-disabled') === 'true') return true;
        if (optEl.classList?.contains?.('disabled') || optEl.classList?.contains?.('is-disabled')) return true;
        if (optEl.getAttribute?.('aria-busy') === 'true' || optEl.querySelector?.('.spinner, [aria-busy="true"]')) return true;
        const txt = (optEl.textContent || optEl.innerText || '').trim();
        if (!txt) return true;
        if (/^\s*(?:loading\.{0,3}|searching\.{0,3}|fetching\.{0,3}|no\s+results(?:\s+(?:were\s+)?found)?\.?|no\s+options(?:\s+found)?|no\s+matches(?:\s+found)?|nothing\s+found)\s*$/i.test(txt)) {
            return true;
        }
        return false;
    }

    /**
     * Discover visible selectable dropdown options across:
     * 1. ARIA linked listbox (aria-controls / aria-owns)
     * 2. Local / ancestor combobox wrappers
     * 3. Global floating portals (document.body) and open Shadow DOM roots
     */
    findVisibleDropdownOptions(inputEl) {
        if (!inputEl) return [];
        const seen = new Set();
        const results = [];
        const optionSel = '[role="option"], .pac-container .pac-item, .pac-item, .select__option, .select2-results__option, .MuiAutocomplete-option, [data-radix-collection-item], li[data-value], [role="listbox"] li, [role="listbox"] [tabindex], .c-autocomplete__item, .c-country-select__item';

        const addUnique = (nodes = []) => {
            for (const el of nodes) {
                if (!el || seen.has(el) || el === inputEl) continue;
                if (!this.isElementVisible(el) || this._isNonSelectableOption(el)) continue;
                seen.add(el);
                results.push(el);
            }
        };

        // 1. ARIA Linked Listbox (aria-controls / aria-owns)
        const ariaRefs = `${inputEl.getAttribute?.('aria-controls') || ''} ${inputEl.getAttribute?.('aria-owns') || ''}`
            .split(/\s+/)
            .map(s => s.trim())
            .filter(Boolean);
        const inputRoot = typeof inputEl.getRootNode === 'function' ? inputEl.getRootNode() : null;
        for (const id of ariaRefs) {
            const target = (inputRoot && typeof inputRoot.getElementById === 'function' ? inputRoot.getElementById(id) : null)
                || (typeof document !== 'undefined' && typeof document.getElementById === 'function' ? document.getElementById(id) : null);
            if (target && typeof target.querySelectorAll === 'function') {
                addUnique(Array.from(target.querySelectorAll('[role="option"], li, [data-value]') || []));
            }
        }
        if (results.length > 0) return results;

        // 2. Nearby / Local Container
        const localContainers = [];
        const comboAncestor = inputEl.closest?.('.select__control, .select2-container, [role="combobox"], [data-combobox], .form-group, .field');
        if (comboAncestor) {
            localContainers.push(comboAncestor);
            if (comboAncestor.parentElement) localContainers.push(comboAncestor.parentElement);
        }
        if (inputEl.parentElement && !localContainers.includes(inputEl.parentElement)) {
            localContainers.push(inputEl.parentElement);
        }
        for (const container of localContainers) {
            if (!container || typeof container.querySelectorAll !== 'function') continue;
            try {
                addUnique(Array.from(container.querySelectorAll(optionSel) || []));
                if (results.length > 0) return results;
            } catch (e) { }
        }

        // 3. Global Portal Fallback (document.body + open Shadow DOM)
        const roots = [];
        if (typeof document !== 'undefined') {
            if (document.body) roots.push(document.body);
            roots.push(document);
            this._collectShadowRoots(document, new Set(), roots);
        }

        const portalOptionSel = '[role="listbox"] [role="option"], .pac-container .pac-item, .pac-item, .select__option, .select2-results__option, .MuiAutocomplete-option, [data-radix-collection-item], [data-testid*="option" i], [role="option"], .c-autocomplete__item, .c-country-select__item';
        for (const root of roots) {
            if (!root || typeof root.querySelectorAll !== 'function') continue;
            try {
                addUnique(Array.from(root.querySelectorAll(portalOptionSel) || []));
            } catch (e) { }
            if (results.length > 0) return results;
        }

        // Fallback proximity scan on floating popover containers near inputEl
        const inputRect = typeof inputEl.getBoundingClientRect === 'function' ? inputEl.getBoundingClientRect() : null;
        for (const root of roots) {
            if (!root || typeof root.querySelectorAll !== 'function') continue;
            try {
                const popovers = Array.from(root.querySelectorAll('[role="listbox"], .select__menu, .select2-dropdown, [data-radix-popper-content-wrapper], div[class*="menu" i], div[class*="popover" i], ul[class*="dropdown" i], ul[class*="menu" i]') || []);
                for (const pop of popovers) {
                    if (!pop || !this.isElementVisible(pop)) continue;
                    if (inputRect && typeof pop.getBoundingClientRect === 'function') {
                        const pr = pop.getBoundingClientRect();
                        if (pr && pr.height > 0 && Math.abs(pr.top - inputRect.bottom) > 500 && Math.abs(pr.bottom - inputRect.top) > 500) {
                            continue;
                        }
                    }
                    addUnique(Array.from(pop.querySelectorAll('[role="option"], li, [data-value], div[tabindex]') || []));
                    if (results.length > 0) return results;
                }
            } catch (e) { }
        }

        return results;
    }

    /**
     * Check whether the associated listbox/portal currently shows an explicit empty-state message
     */
    _hasEmptyDropdownState(inputEl) {
        const emptyNoticeSelectors = [
            '.select__menu-notice--no-options',
            '.select__menu-notice',
            '.select2-results__message',
            '[class*="no-options" i]',
            '[class*="noOptions" i]',
            '[class*="empty" i]'
        ];
        const emptyRe = /no\s+results|no\s+options|no\s+matches|nothing\s+found/i;
        const roots = [];
        const controlsId = inputEl?.getAttribute?.('aria-controls') || inputEl?.getAttribute?.('aria-owns');
        if (controlsId && typeof document !== 'undefined') {
            const c = document.getElementById?.(controlsId);
            if (c) roots.push(c);
        }
        const wrapper = inputEl?.closest?.('.select__control, .select2-container, [data-combobox]')?.parentElement || inputEl?.parentElement;
        if (wrapper) roots.push(wrapper);
        if (typeof document !== 'undefined') {
            if (document.body) roots.push(document.body);
            roots.push(document);
        }

        for (const root of roots) {
            if (!root || typeof root.querySelectorAll !== 'function') continue;
            for (const sel of emptyNoticeSelectors) {
                try {
                    const nodes = Array.from(root.querySelectorAll(sel) || []);
                    for (const n of nodes) {
                        if (!this.isElementVisible(n)) continue;
                        const txt = (n.textContent || n.innerText || '').trim();
                        if (txt && emptyRe.test(txt)) return true;
                    }
                } catch (e) { }
            }
            try {
                const rowNodes = Array.from(root.querySelectorAll('[role="option"], [role="listbox"] li, [role="status"]') || []);
                for (const r of rowNodes) {
                    if (!this.isElementVisible(r)) continue;
                    const txt = (r.textContent || r.innerText || '').trim();
                    if (txt && /^\s*(?:no\s+results(?:\s+(?:were\s+)?found)?\.?|no\s+options(?:\s+found)?|no\s+matches(?:\s+found)?|nothing\s+found)\s*$/i.test(txt)) {
                        return true;
                    }
                }
            } catch (e) { }
        }
        return false;
    }

    /**
     * Normalize dropdown / answer text and expand common abbreviations
     */
    _normalizeDropdownText(text, questionLabel = '') {
        let s = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
        if (!s) return { full: '', stripped: '', tokens: [] };

        const qLower = String(questionLabel || '').toLowerCase();
        const isDialCodeQ = /country\s*code|dial|calling\s*code|phone\s*prefix|isd/i.test(qLower);

        // Strip trailing parenthetical suffixes like "(+91)" or "(IN)" unless dialing code explicitly requested
        const stripped = (isDialCodeQ ? s : s.replace(/\s*\([^)]*\)\s*/g, ' ')).replace(/\s+/g, ' ').trim();

        const expandAliases = (str) => {
            return str
                .replace(/[\u2018\u2019]/g, "'")
                .replace(/\bb\.?\s*tech\b/g, 'bachelor of technology')
                .replace(/\bb\.?\s*e\.?\b/g, 'bachelor of engineering')
                .replace(/\bm\.?\s*tech\b/g, 'master of technology')
                .replace(/\bb\.?\s*s\.?\b|\bbsc\b/g, 'bachelor of science')
                .replace(/\bm\.?\s*s\.?\b|\bmsc\b/g, 'master of science')
                .replace(/\b(bachelor(?:'?s)?(?:\s+degree)?|undergraduate)\b(?!\s+of\b)/g, 'bachelor degree')
                .replace(/\b(master(?:'?s)?(?:\s+degree)?|postgraduate)\b(?!\s+of\b)/g, 'master degree')
                .replace(/\b(ph\.?\s*d\.?|doctorate|doctoral(?:\s+degree)?)\b/g, 'phd')
                .replace(/\b(high\s*school|12th|secondary\s*school|diploma)\b/g, 'high school')
                .replace(/\bai\b/g, 'artificial intelligence')
                .replace(/\bml\b/g, 'machine learning')
                .replace(/\biot\b/g, 'internet of things')
                .replace(/\b(cs|cse)\b/g, 'computer science')
                .replace(/\bu\.?s\.?a?\.?\b|\bunited states of america\b/g, 'united states')
                .replace(/\bu\.?k\.?\b|\bgreat britain\b|\bbritain\b/g, 'united kingdom')
                .replace(/\buae\b/g, 'united arab emirates')
                .replace(/\bi\s+agree\b|\bi\s+confirm\b|\baffirmative\b/g, 'yes')
                .replace(/\bman\b/g, 'male')
                .replace(/\bwoman\b/g, 'female')
                .replace(/\s+/g, ' ')
                .trim();
        };

        const normFull = expandAliases(s);
        const normStripped = expandAliases(stripped);
        const tokenize = (str) => str.split(/[\s,/|()\-_:;.+]+/).map(t => t.trim()).filter(Boolean);
        return {
            full: normFull,
            stripped: normStripped,
            tokens: tokenize(normStripped || normFull)
        };
    }

    /**
     * Ranked similarity scorer across visible dropdown options:
     * Returns { element, text, index, score, ranked } or null if no viable match
     */
    pickBestDropdownOption(options = [], targetValue = '', questionLabel = '') {
        if (!Array.isArray(options) || options.length === 0) return null;
        const rawWant = String(targetValue || '').trim();
        if (!rawWant) return null;

        const want = this._normalizeDropdownText(rawWant, questionLabel);
        const wantClean = want.stripped || want.full;

        const bigrams = (str) => {
            const clean = str.replace(/\s+/g, '');
            const set = [];
            for (let i = 0; i < clean.length - 1; i++) {
                set.push(clean.slice(i, i + 2));
            }
            return set;
        };

        const diceSimilarity = (a, b) => {
            if (!a || !b) return 0;
            if (a === b) return 1;
            const bgA = bigrams(a);
            const bgB = bigrams(b);
            if (bgA.length === 0 || bgB.length === 0) return a === b ? 1 : 0;
            const counts = new Map();
            for (const g of bgA) counts.set(g, (counts.get(g) || 0) + 1);
            let hits = 0;
            for (const g of bgB) {
                const c = counts.get(g) || 0;
                if (c > 0) {
                    hits++;
                    counts.set(g, c - 1);
                }
            }
            return (2 * hits) / (bgA.length + bgB.length);
        };

        const isMaleTarget = /^(male|man|m)$/i.test(wantClean);
        const isFemaleTarget = /^(female|woman|f)$/i.test(wantClean);
        const isYesTarget = /^(yes|true|y)$/i.test(wantClean);
        const isNoTarget = /^(no|false|n)$/i.test(wantClean);

        const scored = options.map((opt, index) => {
            const rawText = typeof opt === 'string'
                ? opt.trim()
                : String(opt?.textContent || opt?.innerText || opt?.label || opt?.value || '').trim();
            const dataVal = typeof opt === 'object' && opt?.getAttribute ? String(opt.getAttribute('data-value') || '').trim().toLowerCase() : '';
            const norm = this._normalizeDropdownText(rawText, questionLabel);
            const optClean = norm.stripped || norm.full;

            // Strict polarity guards
            if (isMaleTarget && (/\bfemale\b|\bwoman\b/i.test(optClean) || /^f$/i.test(optClean))) {
                return { element: opt, text: rawText, index, score: 0 };
            }
            if (isFemaleTarget && !/\bfemale\b|\bwoman\b/i.test(optClean) && /\bmale\b|\bman\b/i.test(optClean)) {
                return { element: opt, text: rawText, index, score: 0 };
            }
            if (isYesTarget && /^(no|false|i\s*disagree|decline)$/i.test(optClean)) {
                return { element: opt, text: rawText, index, score: 0 };
            }
            if (isNoTarget && /^(yes|true|i\s*agree)$/i.test(optClean)) {
                return { element: opt, text: rawText, index, score: 0 };
            }

            let score = 0;

            // 1. Exact normalized match (1.0)
            if (optClean === wantClean || norm.full === want.full || (dataVal && dataVal === rawWant.toLowerCase())) {
                score = 1.0;
            } else {
                // 2. Prefix / word-boundary / substring containment (0.85 - 0.95)
                const escaped = wantClean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const wordBoundaryRe = wantClean.length >= 2 ? new RegExp(`(?:^|[\\s,/(-])${escaped}(?=$|[\\s,/)-])`, 'i') : null;
                if (optClean.startsWith(wantClean)) {
                    // Prefer options starting cleanly at word boundary (e.g. "India (+91)" for "India")
                    const isWholeLeadingToken = optClean.length === wantClean.length || /^[\s,/(+-]/.test(optClean.slice(wantClean.length));
                    score = isWholeLeadingToken ? 0.95 : 0.87;
                } else if (wordBoundaryRe && wordBoundaryRe.test(norm.full)) {
                    score = 0.90;
                } else if (norm.full.includes(wantClean) && wantClean.length >= 3) {
                    const coverage = wantClean.length / Math.max(optClean.length, wantClean.length);
                    score = Math.min(0.88, 0.72 + coverage * 0.16);
                } else if (wantClean.includes(optClean) && optClean.length >= 3) {
                    score = 0.85;
                } else {
                    // 3. Token overlap (Jaccard) + bigram Dice similarity (0.0 - 0.85)
                    const wantTokens = new Set(want.tokens);
                    const optTokens = new Set(norm.tokens);
                    let tokenHits = 0;
                    for (const wt of wantTokens) {
                        if (optTokens.has(wt)) {
                            tokenHits += 1;
                        } else if (wt.length >= 3) {
                            const partial = Array.from(optTokens).some(ot => ot.startsWith(wt) || wt.startsWith(ot));
                            if (partial) tokenHits += 0.65;
                        }
                    }
                    const unionSize = new Set([...wantTokens, ...optTokens]).size;
                    const jaccard = unionSize > 0 ? tokenHits / unionSize : 0;
                    const dice = diceSimilarity(wantClean, optClean);
                    score = Math.min(0.84, (jaccard * 0.55) + (dice * 0.45));

                    // Generic degree level match (e.g. "bachelor of technology" -> "Bachelor's Degree" when no specific major opt exists)
                    if (/^bachelor\b/.test(wantClean) && optClean === 'bachelor degree') {
                        score = Math.max(score, 0.88);
                    } else if (/^master\b/.test(wantClean) && optClean === 'master degree') {
                        score = Math.max(score, 0.88);
                    }
                    // Discipline / Degree domain-alias fallback (e.g. "AI & IoT" -> "Computer Science")
                    if (/\b(discipline|field\s*of\s*study|branch|major|degree)\b/i.test(questionLabel) &&
                        (wantClean.includes('artificial intelligence') || wantClean.includes('machine learning') || wantClean.includes('data science') || wantClean.includes('information technology')) &&
                        norm.full.includes('computer science')) {
                        score = Math.max(score, 0.72);
                    }
                    // Country dial-code fallback when options show only "+91" style items
                    if (/\bcountry\b/i.test(questionLabel) && this.brain?.profile?.country_code) {
                        const pDial = String(this.brain.profile.country_code).trim().toLowerCase();
                        if (pDial && (rawText.toLowerCase().trim() === pDial || norm.full === pDial)) {
                            score = Math.max(score, 0.78);
                        }
                    }
                }
            }

            return { element: opt, text: rawText, index, score };
        });

        scored.sort((a, b) => (b.score - a.score) || (a.index - b.index));
        const best = scored[0];
        if (!best) return null;

        const minThreshold = (options.length >= 1 && options.length <= 3) ? 0.45 : 0.65;
        if (best.score < minThreshold) {
            return null;
        }

        return {
            element: best.element,
            text: best.text,
            index: best.index,
            score: best.score,
            ranked: scored
        };
    }

    /**
     * Multi-step selection handler for searchable comboboxes / custom dropdown inputs
     * (React-Select, Select2, Downshift, Radix, MUI, and ARIA comboboxes across portals & Shadow DOM)
     */
    async fillSearchableCombobox(el, targetValue, field = {}, isRequiredField = true) {
        if (!el) return false;

        const cleanLabel = String(field.label || el.getAttribute?.('aria-label') || el.name || el.id || 'Selection')
            .replace(/[\*:]+/g, '')
            .trim();
        let candidate = targetValue === null || targetValue === undefined ? '' : String(targetValue).trim();

        // Pre-fill safety check (never inject phone numbers into country dropdowns, etc.)
        if (candidate && this.brain && typeof this.brain.isValidAnswerForField === 'function') {
            const isValid = this.brain.isValidAnswerForField(candidate, cleanLabel, {
                ...field,
                element: el,
                intent: field.intent || field.semanticIntent?.intent
            });
            if (!isValid) {
                console.warn(`[AgentOrchestrator] 🛡️ Blocked invalid value "${candidate}" from combobox "${cleanLabel}".`);
                candidate = '';
            }
        }

        const setNativeInputValue = (inputEl, val) => {
            const valStr = String(val ?? '');
            try {
                const proto = Object.getPrototypeOf(inputEl);
                const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
                    || (typeof HTMLInputElement !== 'undefined' && Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set)
                    || (typeof window !== 'undefined' && window.HTMLInputElement && Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set);
                if (setter) {
                    setter.call(inputEl, valStr);
                } else {
                    inputEl.value = valStr;
                }
            } catch (e) {
                inputEl.value = valStr;
            }
        };

        const dispatchInput = (inputEl, val = '', withKeyup = false) => {
            const lastKey = val ? String(val).slice(-1) : 'Backspace';
            try {
                if (typeof inputEl.dispatchEvent === 'function') {
                    let inputEv;
                    if (typeof InputEvent !== 'undefined') {
                        inputEv = new InputEvent('input', { bubbles: true, inputType: val ? 'insertText' : 'deleteContentBackward', data: val || null });
                    } else if (typeof Event !== 'undefined') {
                        inputEv = new Event('input', { bubbles: true });
                        inputEv.inputType = val ? 'insertText' : 'deleteContentBackward';
                        inputEv.data = val || null;
                    }
                    if (inputEv) inputEl.dispatchEvent(inputEv);
                    if (typeof Event !== 'undefined') {
                        inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                }
            } catch (e) { }
            if (withKeyup && typeof KeyboardEvent !== 'undefined' && typeof inputEl.dispatchEvent === 'function') {
                try {
                    inputEl.dispatchEvent(new KeyboardEvent('keyup', { key: lastKey, bubbles: true }));
                } catch (e) { }
            }
        };

        const clearAndClose = async () => {
            setNativeInputValue(el, '');
            dispatchInput(el, '', true);
            if (typeof KeyboardEvent !== 'undefined' && typeof el.dispatchEvent === 'function') {
                try {
                    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
                    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
                } catch (e) { }
            }
            try { el.blur?.(); } catch (e) { }
            if (typeof this.dismissLingeringPopoffs === 'function') {
                await this.dismissLingeringPopoffs();
            }
        };

        const isCountryLabel = field.intent === 'country' || (/\bcountry\b/i.test(cleanLabel) && !/\b(code|dial|prefix|isd|phone|mobile|tel)\b/i.test(cleanLabel));
        const promptFallback = async (reason = 'empty') => {
            await clearAndClose();
            if (isRequiredField === false && !field._allowOptionalAsk) return false;
            if (this.cursor && typeof this.cursor.askUser === 'function') {
                const chips = isCountryLabel ? ['India', 'United States', 'United Kingdom', 'Canada', 'Germany', 'Australia'] : [];
                const promptMsg = reason === 'no_results'
                    ? `No matching option found for "${cleanLabel}". Please choose or enter a value:`
                    : `${cleanLabel || 'Required Selection'} (*)`;
                const picked = await this.cursor.askUser(promptMsg, chips);
                if (picked && String(picked).trim() !== '') {
                    const confirmed = String(picked).trim();
                    if (this.brain && typeof this.brain.saveToMemory === 'function') {
                        this.brain.saveToMemory(field.label || cleanLabel, confirmed, field, { userConfirmed: true });
                    }
                    if (!field._comboboxRetried && confirmed.toLowerCase() !== candidate.toLowerCase()) {
                        return await this.fillSearchableCombobox(el, confirmed, { ...field, _comboboxRetried: true }, isRequiredField);
                    }
                }
            }
            return false;
        };

        if (!candidate) {
            return await promptFallback('missing');
        }

        const sleepMs = async (ms) => {
            if (this.executionGate && (this.isRunning || this.executionGate.status === 'RUNNING' || this.executionGate.status === 'PAUSED') && typeof this.executionGate.interruptibleSleep === 'function') {
                await this.executionGate.interruptibleSleep(ms);
            } else if (this.cursor && typeof this.cursor.sleep === 'function') {
                await this.cursor.sleep(ms);
            } else {
                await new Promise(r => setTimeout(r, ms));
            }
        };

        const dispatchPointerMouse = (target, types = []) => {
            if (!target || typeof target.dispatchEvent !== 'function') return;
            for (const t of types) {
                try {
                    const Ctor = (t.startsWith('pointer') && typeof PointerEvent !== 'undefined')
                        ? PointerEvent
                        : (typeof MouseEvent !== 'undefined' ? MouseEvent : null);
                    if (Ctor) {
                        target.dispatchEvent(new Ctor(t, { bubbles: true, cancelable: true }));
                    }
                } catch (e) { }
            }
        };

        // Step A: Focus and dispatch pointerdown -> mousedown -> click on input (and wrapper toggle if still closed)
        if (this.cursor) {
            this.cursor.setStatus?.(`Selecting "${candidate}" in ${cleanLabel}...`, '🎯', 'moving');
            await this.cursor.moveTo?.(el);
            this.cursor.highlightElement?.(el);
        }
        try { el.focus?.(); } catch (e) { }
        dispatchPointerMouse(el, ['pointerdown', 'mousedown', 'mouseup', 'click']);
        try { el.click?.(); } catch (e) { }

        if (el.getAttribute?.('aria-expanded') === 'false') {
            const toggleBtn = el.closest?.('.select__control, .select2-container, [data-combobox]')?.querySelector?.('.select__dropdown-indicator, .select2-selection__arrow, button[aria-label*="open" i], button[aria-label*="toggle" i]');
            if (toggleBtn && toggleBtn !== el) {
                dispatchPointerMouse(toggleBtn, ['pointerdown', 'mousedown', 'mouseup', 'click']);
                try { toggleBtn.click?.(); } catch (e) { }
            }
        }

        const isLocationFieldQ = /\b(location|city|town)\b/i.test(cleanLabel) && !/\bcountry\b/i.test(cleanLabel);
        const isSchoolFieldQ = /\b(school|university|college|institution|alma\s*mater)\b/i.test(cleanLabel);
        const rawSearchQuery = (isLocationFieldQ && candidate.includes(',')) ? candidate.split(',')[0].trim() : candidate;

        // Step B: Clear existing text
        setNativeInputValue(el, '');
        dispatchInput(el, '', false);

        // Step C: Type targetValue (or short city search query for geolocation autocomplete) via native setter + InputEvent/Event('input') + change + keyup
        setNativeInputValue(el, rawSearchQuery);
        dispatchInput(el, rawSearchQuery, true);

        // Step D: Wait with MutationObserver + short poll interval (up to 2,000ms) for options or empty state
        const maxWaitMs = Number.isFinite(field.comboboxWaitMs) ? field.comboboxWaitMs : 2000;
        const pollMs = Number.isFinite(field.pollIntervalMs) ? field.pollIntervalMs : (maxWaitMs >= 500 ? 150 : 50);
        const waitForDropdownResults = async () => {
            const checkNow = () => {
                const opts = this.findVisibleDropdownOptions(el);
                if (opts.length > 0) return { opts, hasEmptyState: false };
                if (this._hasEmptyDropdownState(el)) return { opts: [], hasEmptyState: true };
                return null;
            };
            const immediate = checkNow();
            if (immediate) return immediate;

            const bodyTarget = (typeof document !== 'undefined' && document.body && typeof MutationObserver !== 'undefined') ? document.body : null;
            if (!bodyTarget) {
                const deadline = Date.now() + maxWaitMs;
                while (Date.now() < deadline) {
                    await sleepMs(pollMs);
                    const snap = checkNow();
                    if (snap) return snap;
                }
                return { opts: [], hasEmptyState: this._hasEmptyDropdownState(el) };
            }

            return await new Promise((resolve) => {
                let done = false;
                let observer = null;
                let poller = null;
                let timer = null;
                const finish = (res) => {
                    if (done) return;
                    done = true;
                    try { observer?.disconnect(); } catch (e) { }
                    if (poller) clearInterval(poller);
                    if (timer) clearTimeout(timer);
                    resolve(res);
                };

                try {
                    observer = new MutationObserver(() => {
                        const snap = checkNow();
                        if (snap) finish(snap);
                    });
                    observer.observe(bodyTarget, { childList: true, subtree: true, attributes: true });
                } catch (e) { }

                poller = setInterval(() => {
                    const snap = checkNow();
                    if (snap) finish(snap);
                }, pollMs);

                timer = setTimeout(() => {
                    finish({ opts: this.findVisibleDropdownOptions(el), hasEmptyState: this._hasEmptyDropdownState(el) });
                }, maxWaitMs);
            });
        };

        const snapshot = await waitForDropdownResults();

        // Step E: Handle empty-state / no selectable results
        // For School/Institution comboboxes that permit custom school names when directory has no match, commit custom text + Enter
        if ((snapshot.hasEmptyState || snapshot.opts.length === 0) && isSchoolFieldQ) {
            setNativeInputValue(el, candidate);
            dispatchInput(el, candidate, true);
            if (typeof KeyboardEvent !== 'undefined' && typeof el.dispatchEvent === 'function') {
                try {
                    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                } catch (e) { }
            }
            try { el.blur?.(); } catch (e) { }
            await sleepMs(60);
            if (String(el.value || '').trim().length > 0 && el.getAttribute?.('aria-invalid') !== 'true') {
                if (typeof this.dismissLingeringPopoffs === 'function') {
                    await this.dismissLingeringPopoffs();
                }
                return true;
            }
        }
        if (snapshot.hasEmptyState || snapshot.opts.length === 0) {
            console.warn(`[AgentOrchestrator] ⚠️ Searchable combobox "${cleanLabel}" returned no selectable results for "${candidate}". Clearing and asking user.`);
            return await promptFallback('no_results');
        }

        // Step F: Ranked option scoring & selection
        const picked = this.pickBestDropdownOption(snapshot.opts, candidate, cleanLabel) ||
            (rawSearchQuery !== candidate ? this.pickBestDropdownOption(snapshot.opts, rawSearchQuery, cleanLabel) : null);
        if (!picked || !picked.element) {
            console.warn(`[AgentOrchestrator] ⚠️ No sufficiently similar option (>= 0.45) for "${candidate}" in "${cleanLabel}". Clearing and prompting user.`);
            return await promptFallback('no_results');
        }

        const matchedOption = picked.element;
        const chosenText = picked.text;
        const chosenClean = this._normalizeDropdownText(chosenText, cleanLabel).stripped;

        try { this.scrollIfNeeded(matchedOption); } catch (e) { }
        if (this.cursor) {
            await this.cursor.moveTo?.(matchedOption);
            this.cursor.highlightElement?.(matchedOption);
        }

        // Dispatch full pointer/mouse cascade so menus that close on blur capture mousedown/pointerdown
        dispatchPointerMouse(matchedOption, ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'mouseup', 'click']);
        const hasOwnClick = Object.prototype.hasOwnProperty.call(matchedOption, 'click');
        if ((typeof matchedOption.dispatchEvent !== 'function' || hasOwnClick) && typeof matchedOption.click === 'function') {
            try { matchedOption.click(); } catch (e) { }
        }

        // Verify selection commitment after 150ms, falling back to ArrowDown + Enter if menu remains open
        await sleepMs(field.verifyDelayMs ?? 150);

        const isSelectionCommitted = () => {
            const stillVisible = this.findVisibleDropdownOptions(el);
            const menuClosed = stillVisible.length === 0 || el.getAttribute?.('aria-expanded') === 'false';
            const wrapper = el.closest?.('.select__control, .select2-container, [data-combobox]')?.parentElement || el.parentElement;
            const singleValNode = wrapper?.querySelector?.('.select__single-value, [class*="singleValue" i], .select2-selection__rendered, [aria-selected="true"]');
            const singleValText = (singleValNode?.textContent || '').trim().toLowerCase();
            const hasChip = Boolean(singleValText && (singleValText.includes(chosenClean) || chosenClean.includes(singleValText) || singleValText === chosenText.toLowerCase()));
            const elValNorm = this._normalizeDropdownText(el.value || '', cleanLabel);
            const inputMatchesChosen = Boolean(elValNorm.stripped && (elValNorm.stripped === chosenClean || elValNorm.full === chosenText.toLowerCase())) && menuClosed;
            const optSelected = matchedOption.getAttribute?.('aria-selected') === 'true';
            return menuClosed || hasChip || inputMatchesChosen || optSelected;
        };

        if (!isSelectionCommitted()) {
            try { el.focus?.(); } catch (e) { }
            const activeId = el.getAttribute?.('aria-activedescendant');
            const firstOpt = snapshot.opts[0];
            const firstAlreadyFocused = Boolean(
                (activeId && firstOpt?.id && activeId === firstOpt.id) ||
                firstOpt?.classList?.contains?.('select__option--is-focused')
            );
            const arrowSteps = firstAlreadyFocused ? Math.max(1, picked.index) : (picked.index + 1);
            if (typeof KeyboardEvent !== 'undefined' && typeof el.dispatchEvent === 'function') {
                for (let k = 0; k < arrowSteps; k++) {
                    try {
                        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
                        el.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true }));
                    } catch (e) { }
                }
                try {
                    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
                } catch (e) { }
            }
            await sleepMs(80);
        }

        if (typeof this.dismissLingeringPopoffs === 'function') {
            await this.dismissLingeringPopoffs();
        }
        return true;
    }

    /**
     * Select from HTML <select> or custom web dropdowns, comboboxes, and scrollable listboxes
     */
    async selectFromDropdown(field, answer, isRequiredField = false) {
        const element = field.element || (field.id ? document.getElementById(field.id) : null);
        if (!element) return false;

        if (this.isSearchableCombobox(element)) {
            return await this.fillSearchableCombobox(element, answer, field, isRequiredField);
        }

        const DropdownClass = (typeof window !== 'undefined' && window.DropdownInteractionEngine) ||
            (typeof DropdownInteractionEngine !== 'undefined' ? DropdownInteractionEngine : null);
        if (DropdownClass) {
            if (!this.dropdownEngine) {
                this.dropdownEngine = new DropdownClass({ maxAttemptsPerField: 2 });
            }
            const res = await this.dropdownEngine.handleDropdown(field, answer, {
                cursor: this.cursor,
                profile: this.brain?.profile
            });
            if (res && (res.success || res.status === 'completed')) {
                return true;
            }
            if (res && res.status === 'skipped_no_match') {
                return false;
            }
        }

        const targetText = String(answer || '').trim().toLowerCase();
        if (!targetText && !isRequiredField) return false;

        // --- 1. Standard HTML <select> Element ---
        if (element.tagName === 'SELECT') {
            if (this.cursor) {
                this.cursor.setStatus(`Selecting option: "${answer || field.label}"...`, '🖱️', 'moving');
                await this.cursor.moveTo(element);
                this.cursor.highlightElement(element);
                await this.cursor.click(element);
            }

            const options = Array.from(element.options);
            let opt = null;
            if (targetText) {
                // Priority 1: Exact match by text or value
                opt = options.find(o =>
                    o.text.toLowerCase().trim() === targetText ||
                    o.value.toLowerCase().trim() === targetText
                );

                // Priority 2: Gender specific matching (never match female for male)
                if (!opt && /male|man/i.test(targetText) && !/fe/i.test(targetText)) {
                    opt = options.find(o => {
                        const t = o.text.toLowerCase().trim();
                        return (/^(male|man|m)$/i.test(t) || (t.includes('male') && !t.includes('female')));
                    });
                } else if (!opt && /female|woman/i.test(targetText)) {
                    opt = options.find(o => {
                        const t = o.text.toLowerCase().trim();
                        return (/^(female|woman|f)$/i.test(t) || t.includes('female'));
                    });
                }

                // Priority 3: Country code matching
                if (!opt && (targetText.includes('+91') || targetText === '91' || targetText.includes('india'))) {
                    opt = options.find(o => {
                        const t = (o.text + ' ' + o.value).toLowerCase();
                        return t.includes('+91') || t.includes('india') || t.includes('(91)');
                    });
                }

                // Priority 4: Safe substring matching
                if (!opt && !/^(male|man|m|fe)$/i.test(targetText)) {
                    opt = options.find(o =>
                        o.text.toLowerCase().includes(targetText) ||
                        (targetText.length > 4 && targetText.includes(o.text.toLowerCase().trim())) ||
                        o.value.toLowerCase().includes(targetText)
                    );
                }
            }

            if (!opt && isRequiredField && this.cursor && typeof this.cursor.askUser === 'function') {
                const choices = options.map(o => o.text.trim()).filter(t => t && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(t)).slice(0, 8);
                if (choices.length > 0) {
                    const picked = await this.cursor.askUser(`Required Dropdown (*): ${field.label}`, choices);
                    if (picked) {
                        opt = options.find(o => o.text.trim().toLowerCase() === picked.toLowerCase().trim());
                        if (opt && this.brain && typeof this.brain.saveToMemory === 'function') {
                            this.brain.saveToMemory(field.label, picked, field);
                        }
                    }
                }
            }

            if (opt) {
                element.value = opt.value;
                opt.selected = true;
                const idx = options.indexOf(opt);
                if (idx !== -1) element.selectedIndex = idx;
                try {
                    const selectSetter = (typeof window !== 'undefined' && window.HTMLSelectElement)
                        ? Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
                        : null;
                    if (selectSetter) selectSetter.call(element, opt.value);
                } catch (e) { }
                element.dispatchEvent(new Event('input', { bubbles: true }));
                element.dispatchEvent(new Event('change', { bubbles: true }));
                element.blur();
                return true;
            }
            return false;
        }

        // --- 2. Custom Web Dropdowns, Comboboxes & Scrollable Listboxes ---
        this.cursor.setStatus(`Opening dropdown: ${field.label || 'Choice'}...`, '📂', 'moving');
        await this.cursor.moveTo(element);
        this.cursor.highlightElement(element);
        await this.cursor.click(element);

        // Human-like click to trigger framework dropdown state
        if (this.automation && typeof this.automation.clickHumanLike === 'function') {
            await this.automation.clickHumanLike(element);
        } else {
            element.click();
        }

        // Allow popup animation to complete
        await this.cursor.sleep(400);

        // Check if there is an inner search input to filter options
        const searchInput = document.querySelector('input[type="search"], input[role="searchbox"], [role="listbox"] input, .select-menu input, [class*="search"] input, input[placeholder*="search" i], input[placeholder*="country" i], input[aria-label*="search" i]');
        if (searchInput && this.isElementVisible(searchInput) && answer) {
            const innerRes = await this.fillSearchableCombobox(searchInput, answer, field, isRequiredField);
            if (innerRes) return true;
        }

        // Collect candidate options via portal/shadow-aware discovery first, then extended ATS selectors
        let candidateOptions = this.findVisibleDropdownOptions(element);

        const optionSelectors = [
            '[role="option"]',
            '.select__option',
            '.select2-results__option',
            '.MuiAutocomplete-option',
            '[data-radix-collection-item]',
            '.c-country-select__item',
            '.c-country-select__list li',
            '.c-autocomplete__item',
            '.c-autocomplete__list li',
            '.c-autocomplete__menu li',
            '.spl-select-options li',
            '.spl-autocomplete-item',
            '.iti__country',
            '.country-list li',
            'li[data-country-code]',
            '.office-form-theme-dropdown-item',
            '.office-form-question-dropdown-item',
            '.ms-Dropdown-item',
            '[data-automation-id="selectOption"]',
            '.ant-select-item-option',
            '.select-option',
            '[class*="option-item"]',
            '[class*="menu-item"]',
            '.MuiMenuItem-root',
            'li[role="option"]'
        ];

        if (candidateOptions.length === 0) {
            for (const sel of optionSelectors) {
                const found = Array.from(document.querySelectorAll(sel)).filter(el => this.isElementVisible(el) && !this._isNonSelectableOption(el));
                if (found.length > 0) {
                    candidateOptions = found;
                    break;
                }
            }
        }

        // Fallback: look inside nearby or active listbox containers
        if (candidateOptions.length === 0) {
            const listbox = document.querySelector('[role="listbox"]:not([aria-hidden="true"]), .office-form-theme-listbox, .ms-Dropdown-items, .select-options, ul[role="listbox"]');
            if (listbox) {
                candidateOptions = Array.from(listbox.querySelectorAll('li, div[tabindex], span[tabindex], div')).filter(el => {
                    return this.isElementVisible(el) && (el.textContent || '').trim().length > 0;
                });
            }
        }

        console.log(`[AgentOrchestrator] Found ${candidateOptions.length} dropdown options for "${targetText}".`);

        if (candidateOptions.length > 0) {
            // Priority 0: Ranked similarity scorer
            const rankedPick = this.pickBestDropdownOption(candidateOptions, answer, field.label || '');
            let matchedOption = rankedPick ? rankedPick.element : null;

            // Priority 1: Exact match
            if (!matchedOption) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text === targetText;
                });
            }

            // Priority 2: Gender specific matching (never match female for male)
            if (!matchedOption && /male|man/i.test(targetText) && !/fe/i.test(targetText)) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return (/^(male|man|m)$/i.test(text) || (text.includes('male') && !text.includes('female')));
                });
            } else if (!matchedOption && /female|woman/i.test(targetText)) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return (/^(female|woman|f)$/i.test(text) || text.includes('female'));
                });
            }

            // Priority 3: Country code matching
            if (!matchedOption && (targetText.includes('+91') || targetText === '91' || targetText.includes('india'))) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text.includes('+91') || text.includes('india') || text.includes('(91)');
                });
            } else if (!matchedOption && (/^\+?1$/i.test(targetText) || /united\s*states|usa?\b/i.test(targetText))) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text.includes('united states') || text.includes('+1') || text.includes('(1)');
                });
            }

            // Priority 4: Substring match (avoiding male inside female)
            if (!matchedOption && !/^(male|man|m|fe)$/i.test(targetText)) {
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return text.includes(targetText) || (targetText.length > 4 && targetText.includes(text));
                });
            }

            // Priority 5: Token / word overlap match
            if (!matchedOption && !/^(male|man|m|fe)$/i.test(targetText)) {
                const tokens = targetText.split(/\s+/).filter(w => w.length > 2);
                matchedOption = candidateOptions.find(opt => {
                    const text = (opt.textContent || opt.innerText || '').trim().toLowerCase();
                    return tokens.some(tok => text.includes(tok));
                });
            }

            // Interactive Fallback: If not matched and field is required (or user-promptable), prompt user with visible options
            if (!matchedOption && isRequiredField && this.cursor && typeof this.cursor.askUser === 'function') {
                const choices = candidateOptions
                    .map(opt => (opt.textContent || opt.innerText || '').trim())
                    .filter(t => t.length > 0 && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(t))
                    .slice(0, 8);
                if (choices.length > 0) {
                    this.cursor.setStatus(`Choose option for: "${field.label}"`, '❓', 'asking');
                    const picked = await this.cursor.askUser(`Required Field (*): ${field.label}`, choices);
                    if (picked) {
                        matchedOption = candidateOptions.find(opt =>
                            (opt.textContent || opt.innerText || '').trim().toLowerCase() === picked.toLowerCase().trim()
                        );
                        if (this.brain && typeof this.brain.saveToMemory === 'function') {
                            this.brain.saveToMemory(field.label, picked, field);
                        }
                    }
                }
            }

            if (matchedOption) {
                const optText = (matchedOption.textContent || '').trim();
                this.cursor.setStatus(`Selecting: "${optText}"...`, '🎯', 'moving');

                // SCROLL DOWN into view ONLY if permitted by ExecutionGateController.safeScrollIntoView
                const scrollParent = this.getScrollableParent(matchedOption);
                if (scrollParent && this.scrollIfNeeded(matchedOption)) {
                    await this.cursor.sleep(300);
                }

                // Move virtual cursor smoothly to the scrolled option
                await this.cursor.moveTo(matchedOption);
                this.cursor.highlightElement(matchedOption);
                await this.cursor.click(matchedOption);

                if (this.automation && typeof this.automation.clickHumanLike === 'function') {
                    await this.automation.clickHumanLike(matchedOption);
                } else {
                    matchedOption.click();
                }

                // Dispatch full pointer/mouse cascade
                if (typeof matchedOption.dispatchEvent === 'function') {
                    for (const evType of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'mouseup', 'click']) {
                        const Ctor = (evType.startsWith('pointer') && typeof PointerEvent !== 'undefined')
                            ? PointerEvent
                            : (typeof MouseEvent !== 'undefined' ? MouseEvent : null);
                        if (Ctor) {
                            matchedOption.dispatchEvent(new Ctor(evType, { bubbles: true, cancelable: true }));
                        }
                    }
                }

                await this.cursor.sleep(350);
                await this.dismissLingeringPopoffs();
                return true;
            } else {
                console.warn(`[AgentOrchestrator] No matching dropdown option found for: "${targetText}"`);
                await this.dismissLingeringPopoffs();
            }
        }

        // Final fallback: try fillFieldRobustly
        if (this.automation && typeof this.automation.fillFieldRobustly === 'function') {
            const res = await this.automation.fillFieldRobustly(element, answer);
            await this.dismissLingeringPopoffs();
            return res;
        }

        await this.dismissLingeringPopoffs();
        return false;
    }

    /**
     * Find nearest scrollable ancestor element
     */
    getScrollableParent(element) {
        if (!element) return null;
        let parent = element.parentElement;
        while (parent && parent !== document.body) {
            const style = window.getComputedStyle(parent);
            const overflowY = style.overflowY || style.overflow;
            if (/(auto|scroll)/.test(overflowY) && parent.scrollHeight > parent.clientHeight) {
                return parent;
            }
            parent = parent.parentElement;
        }
        return null;
    }

    /**
     * Detect and click an initial "Apply" / "Apply Now" button on job posting pages before the form opens
     */
    async handleInitialApplyButton() {
        const applySelectors = [
            'button',
            'a.btn',
            'a',
            '[role="button"]',
            'input[type="button"]',
            '[data-automation-id*="apply"]',
            '[data-automation-id="adventureButton"]',
            '[data-testid*="apply"]',
            '.jobs-apply-button',
            '.apply-button',
            '.postings-btn'
        ];

        const candidates = Array.from(document.querySelectorAll(applySelectors.join(',')));
        let applyBtn = candidates.find(el => {
            if (!this.isElementVisible(el)) return false;
            // Exclude footer, nav, and header elements
            if (el.closest?.('footer, .global-footer, .global-footer-compact, #compactfooter-current-year, [role="contentinfo"], nav, header')) {
                return false;
            }

            // Check text
            const text = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
            if (!text || text.length > 70) return false;

            // Exclude non-application actions and footer/help links
            if (/already\s*applied|terms\s*apply|how\s*to\s*apply|who\s*can\s*apply|apply\s*filter|apply\s*coupon|apply\s*discount|questions\?|help\s*center|privacy/i.test(text)) {
                return false;
            }

            // Priority patterns for Apply buttons (including SmartRecruiters "I'm interested")
            const isMatch = /^(?:apply|easy\s*apply|quick\s*apply|start\s*application|i['’]m\s*interested|interested)\b/i.test(text) ||
                /\b(?:apply\s*(?:now|online|for\s*this\s*job|to\s*job|with\s*resume|today|externally|on\s*company\s*site)|i['’]m\s*interested)\b/i.test(text) ||
                /^(?:apply|easy\s*apply|i['’]m\s*interested)$/i.test(text) ||
                (el.getAttribute('data-automation-id') || '').includes('apply') ||
                (el.getAttribute('data-testid') || '').includes('apply') ||
                el.classList.contains('jobs-apply-button') ||
                el.classList.contains('postings-btn');
            return isMatch;
        });

        // Fallback: If on a career portal / job board listing and no apply button is visible yet, select the active or first job card
        if (!applyBtn) {
            const jobListingSelectors = [
                '.job-card-container--clickable',
                '.job-card-list__title',
                '.jobs-search-results__list-item',
                '[data-job-id]',
                '.job-card',
                '.job-listing',
                '.posting-title',
                'a[href*="/jobs/"]',
                'a[href*="/job/"]',
                '.career-job-item'
            ];
            const jobCards = Array.from(document.querySelectorAll(jobListingSelectors.join(','))).filter(el => {
                if (!this.isElementVisible(el)) return false;
                if (el.closest?.('footer, .global-footer, .global-footer-compact, #compactfooter-current-year, [role="contentinfo"], nav, header')) {
                    return false;
                }
                const text = (el.textContent || '').trim().toLowerCase();
                if (/questions\?|help\s*center|privacy|terms|select\s*language|recommendation\s*transparency/i.test(text)) {
                    return false;
                }
                return true;
            });
            if (jobCards.length > 0) {
                const targetJob = jobCards[0];
                console.log('[AgentOrchestrator] 📄 Detected job listing card. Clicking to open job description...');
                this.cursor.setStatus('Selecting job listing...', '🔍', 'moving');
                await this.cursor.moveTo(targetJob);
                await this.cursor.click(targetJob);
                targetJob.click();
                await this.cursor.sleep(1500);

                // Re-scan for Apply button now that job details are displayed
                const recheckedCandidates = Array.from(document.querySelectorAll(applySelectors.join(',')));
                applyBtn = recheckedCandidates.find(el => {
                    if (!this.isElementVisible(el)) return false;
                    if (el.closest?.('footer, .global-footer, .global-footer-compact, #compactfooter-current-year, [role="contentinfo"], nav, header')) {
                        return false;
                    }
                    const text = (el.textContent || el.value || el.getAttribute('aria-label') || '').trim().toLowerCase();
                    return /^(?:apply|easy\s*apply|quick\s*apply|start\s*application)\b/i.test(text) ||
                        /\bapply\s*(?:now|online|for\s*this\s*job|to\s*job|with\s*resume|today)\b/i.test(text);
                });
            }
        }

        if (applyBtn) {
            const btnText = (applyBtn.textContent || applyBtn.value || 'Apply').trim();
            console.log(`[AgentOrchestrator] 🚀 Found initial Apply button: "${btnText}"`);
            this.cursor.setStatus(`Found "${btnText}"! Opening application form...`, '🚀', 'moving');

            const isNewTab = (applyBtn.getAttribute && applyBtn.getAttribute('target') === '_blank') ||
                (applyBtn.tagName === 'A' && applyBtn.target === '_blank');
            const targetUrl = applyBtn.href || (applyBtn.getAttribute && applyBtn.getAttribute('href')) || '';

            // Persist session before clicking in case of page navigation or new tab
            await this.saveAgentSession({
                lastAction: 'clicked_apply',
                targetUrl: targetUrl,
                isNewTab: !!isNewTab,
                timestamp: Date.now()
            });

            await this.cursor.moveTo(applyBtn);
            this.cursor.highlightElement(applyBtn);
            await this.cursor.sleep(400);
            await this.cursor.click(applyBtn);

            if (this.automation && typeof this.automation.clickHumanLike === 'function') {
                await this.automation.clickHumanLike(applyBtn);
            } else {
                applyBtn.click();
            }

            // If Apply opened a new tab, notify user and gracefully transfer control
            if (isNewTab) {
                console.log('[AgentOrchestrator] 🚀 Apply opened in a new tab! Transferring agent session...');
                this.cursor.setStatus('Application opened in new tab! Transferring agent...', '🚀', 'moving');
                await this.cursor.sleep(1200);

                const localInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"]'))
                    .filter(el => this.isElementVisible(el) && this.isJobApplicationField(el));
                if (localInputs.length === 0) {
                    this.cursor.setStatus('Agent active in application tab! Check new tab.', '✨', 'idle');
                    await this.cursor.sleep(1800);
                    // Stop local instance only, keeping global session active for the new tab
                    this.stop(false);
                    return true;
                }
            }

            // Wait for application form / modal / drawer to render
            this.cursor.setStatus('Opening application form...', '⏳', 'moving');
            await this.cursor.sleep(1200);

            // Check for secondary gateways (e.g. "Apply as Guest", "Autofill with Resume")
            const secondaryCandidates = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter(el => this.isElementVisible(el));
            const guestBtn = secondaryCandidates.find(el => {
                const txt = (el.textContent || el.value || '').trim().toLowerCase();
                return /apply\s*as\s*guest|continue\s*as\s*guest|autofill\s*with\s*resume|apply\s*without\s*(?:an\s*)?account|quick\s*apply/i.test(txt);
            });
            if (guestBtn) {
                console.log(`[AgentOrchestrator] 🚀 Found guest gateway button: "${guestBtn.textContent.trim()}"`);
                this.cursor.setStatus(`Clicking "${guestBtn.textContent.trim()}"...`, '🚀', 'moving');
                await this.saveAgentSession({ lastAction: 'clicked_guest_gateway', timestamp: Date.now() });
                await this.cursor.moveTo(guestBtn);
                await this.cursor.click(guestBtn);
                guestBtn.click();
                await this.cursor.sleep(1200);
            }

            // Wait up to 7 seconds for fields to appear
            const startTime = Date.now();
            while (Date.now() - startTime < 7000) {
                const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"], [role="listbox"]'))
                    .filter(el => this.isElementVisible(el) && this.isJobApplicationField(el));
                if (inputs.length > 0) {
                    console.log(`[AgentOrchestrator] 📋 Detected ${inputs.length} application form fields after Apply click.`);
                    await this.cursor.sleep(500);
                    return true;
                }
                await this.cursor.sleep(400);
            }
            return true;
        }

        return false;
    }

    /**
     * Determine whether the page currently has an active job application form
     */
    hasActiveApplicationForm(fields = []) {
        if (!fields || fields.length === 0) return false;

        // 1. Check if fields are inside an explicit application form or modal
        const insideAppContainer = fields.some(f => {
            const el = f.element;
            if (!el || typeof el.closest !== 'function') return false;
            return !!el.closest('form, [role="dialog"], .modal, .application-form, #application_form, [data-automation-id*="application"], .jobs-easy-apply-modal, .freebirdFormviewerViewFormCard');
        });

        // 2. Check if visible fields have at least 1 core applicant field (name, email, phone, resume, etc.)
        const coreSignals = /name|email|phone|resume|cv|file|experience|education|salary|work.*auth|sponsorship|notice.*period|first.*name|last.*name/i;
        const hasCoreApplicantField = fields.some(f => {
            const label = (f.label || f.name || f.placeholder || '').toLowerCase();
            return coreSignals.test(label) || f.type === 'file';
        });

        return insideAppContainer || hasCoreApplicantField;
    }

    /**
     * Strictly verify that an interactive element belongs to a real job application form
     * and is NOT a website header/navigation, language switcher, site search, or cookie banner.
     */
    isJobApplicationField(element) {
        if (!element) return false;

        // 1. Check if element is inside website navigation, header, footer, or banners
        if (typeof element.closest === 'function') {
            const forbiddenContainer = element.closest(`
                header, nav, footer,
                #header, #nav, #navbar, #footer,
                .header, .nav, .navbar, .footer, .site-header, .site-footer,
                .navigation, .main-nav, .top-bar, .menu,
                .cookie-banner, .cookie-consent, #cookieConsent, #onetrust-consent-sdk,
                .goog-te-gadget, #google_translate_element, .skiptranslate,
                .translation-bar, .language-selector, .locale-picker, .language-menu
            `);

            if (forbiddenContainer) {
                const isFormModal = element.closest('form, [role="dialog"], .application-form, #application_form, [data-automation-id*="application"], .jobs-easy-apply-modal');
                if (!isFormModal || (typeof forbiddenContainer.contains === 'function' && forbiddenContainer.contains(isFormModal))) {
                    return false;
                }

            }
        }

        // 2. Reject website language switchers and translation widgets
        const tag = (element.tagName || '').toLowerCase();
        const className = (typeof element.className === 'string' ? element.className : (typeof element.getAttribute === 'function' ? element.getAttribute('class') : '')) || '';
        const id = element.id || '';
        const name = element.name || '';
        const ariaLabel = (typeof element.getAttribute === 'function' ? element.getAttribute('aria-label') : '') || '';
        const placeholder = element.placeholder || '';
        const testId = (typeof element.getAttribute === 'function' ? element.getAttribute('data-testid') : '') || '';

        const allAttrs = `${className} ${id} ${name} ${ariaLabel} ${placeholder} ${testId}`.toLowerCase();

        // Language / Currency / Translation widgets
        if (/goog-te|google_translate|googtrans|\btranslate\b|skiptranslate/i.test(allAttrs)) {
            return false;
        }

        // Language / Locale switcher (unless it is a question inside the form like "Languages spoken")
        if (/(?:select|choose|change|switch)\s*(?:a\s*)?language|language\s*selector|locale\s*picker|\blang\b|select-language|site-language/i.test(allAttrs)) {
            if (!allAttrs.includes('proficiency') && !allAttrs.includes('spoken') && !allAttrs.includes('known')) {
                return false;
            }
        }

        // If it's a select element whose only options are languages
        if (tag === 'select' && element.options && element.options.length > 1) {
            const optTexts = Array.from(element.options).slice(0, 6).map(o => (o.text || '').toLowerCase().trim());
            const isLanguageDropdown = optTexts.some(t => /^(?:english|español|spanish|french|français|deutsch|german|chinese|japanese|português|arabic)$/i.test(t));
            if (isLanguageDropdown && !allAttrs.includes('proficiency') && !allAttrs.includes('spoken') && !allAttrs.includes('known')) {
                return false;
            }
        }

        // 3. Reject global site search bars
        if (element.type === 'search' || (typeof element.getAttribute === 'function' && element.getAttribute('role') === 'searchbox')) {
            return false;
        }
        if (allAttrs.includes('search-input') || allAttrs.includes('global-search') || allAttrs.includes('site-search')) {
            return false;
        }

        // 4. Reject newsletter subscription fields
        if (/newsletter|subscribe|mailing\s*list/i.test(allAttrs)) {
            return false;
        }

        // 5. Reject Captchas, security verification widgets, honeypots, and token responses
        if (/captcha|recaptcha|hcaptcha|turnstile|challenge-response|cf-turnstile/i.test(allAttrs)) {
            return false;
        }
        if (typeof element.closest === 'function' && element.closest('.h-captcha, .g-recaptcha, .cf-turnstile, [id*="captcha"], [class*="captcha"]')) {
            return false;
        }

        return true;
    }

    static get DEFAULT_FOCUS_SETTINGS() {
        return { globalMode: 'auto', siteOverrides: {} };
    }

    static normalizeFocusHostname(hostOrUrl = '') {
        let raw = String(hostOrUrl || '').trim().toLowerCase();
        if (!raw) return '';
        if (raw.includes('://')) {
            try { raw = new URL(raw).hostname.toLowerCase(); } catch (e) { }
        } else {
            raw = raw.split('/')[0].split(':')[0];
        }
        return raw.replace(/^www\./, '');
    }

    static normalizeFocusSettings(raw = {}) {
        const valid = new Set(['auto', 'on', 'off']);
        const globalMode = valid.has(raw?.globalMode) ? raw.globalMode : 'auto';
        const siteOverrides = {};
        if (raw?.siteOverrides && typeof raw.siteOverrides === 'object') {
            for (const [k, v] of Object.entries(raw.siteOverrides)) {
                const nh = AutonomousAgentOrchestrator.normalizeFocusHostname(k);
                if (nh && valid.has(v)) {
                    siteOverrides[nh] = v;
                }
            }
        }
        return { globalMode, siteOverrides };
    }

    static resolveEffectiveFocusMode(rawSettings = {}, hostOrUrl = '') {
        const settings = AutonomousAgentOrchestrator.normalizeFocusSettings(rawSettings);
        const host = AutonomousAgentOrchestrator.normalizeFocusHostname(
            hostOrUrl || (typeof window !== 'undefined' ? window.location?.hostname || window.location?.href : '')
        );
        const override = host && settings.siteOverrides[host] ? settings.siteOverrides[host] : null;
        return {
            effectiveMode: override || settings.globalMode,
            source: override ? 'site' : 'global',
            globalMode: settings.globalMode,
            siteOverride: override,
            host
        };
    }

    static detectJobApplicationPortal(doc = (typeof document !== 'undefined' ? document : null), loc = (typeof window !== 'undefined' ? window.location : null), targetElement = null) {
        const href = String(loc?.href || '').toLowerCase();
        const hostname = AutonomousAgentOrchestrator.normalizeFocusHostname(loc?.hostname || href);
        const path = String(loc?.pathname || '').toLowerCase();

        // 1. Direct ATS & job board host matches (fast O(1) without outerHTML serialization)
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
            ['glassdoor.', 'Glassdoor']
        ];
        for (const [pattern, name] of atsHosts) {
            if (hostname.includes(pattern)) {
                return { isJobPortal: true, portalName: name, reason: 'ats_host' };
            }
        }

        if (hostname.includes('indeed.') && (hostname.includes('smartapply') || /\/apply|viewjob|beta-apply/i.test(href))) {
            return { isJobPortal: true, portalName: 'Indeed', reason: 'indeed_apply' };
        }

        if (hostname.includes('linkedin.com')) {
            const hasEasyApplyModal = Boolean(doc?.querySelector?.('.jobs-easy-apply-modal, [data-test-modal-id="easy-apply-modal"], [role="dialog"] [data-test-form-element-label]'));
            if (hasEasyApplyModal || path.startsWith('/jobs')) {
                return { isJobPortal: true, portalName: 'LinkedIn', reason: hasEasyApplyModal ? 'linkedin_easy_apply' : 'linkedin_jobs' };
            }
            return { isJobPortal: false, portalName: 'LinkedIn', reason: 'linkedin_non_jobs' };
        }

        // 2. ATS-specific DOM containers on custom company career domains
        if (doc && typeof doc.querySelector === 'function') {
            const atsDomMatches = [
                ['#grnhse_app, form#application_form[action*="greenhouse"]', 'Greenhouse'],
                ['.ashby-application-form, [data-testid="application-form"]', 'AshbyHQ'],
                ['[data-automation-id="applyManually"], [data-automation-id*="workdayApplication"]', 'Workday'],
                ['#lever-jobs-container, form[action*="lever.co"]', 'Lever'],
                ['.smartrecruiters-application, oc-application-form', 'SmartRecruiters'],
                ['iframe[src*="greenhouse.io"], iframe[src*="lever.co"], iframe[src*="ashbyhq.com"], iframe[src*="myworkdayjobs.com"], iframe[src*="smartrecruiters.com"], iframe[src*="icims.com"], iframe[src*="workable.com"]', 'Embedded ATS Portal']
            ];
            for (const [sel, name] of atsDomMatches) {
                try {
                    if (doc.querySelector(sel)) {
                        return { isJobPortal: true, portalName: name, reason: 'ats_dom_marker' };
                    }
                } catch (e) { }
            }
        }

        // 3. Google Forms & Generic Career Portals — require job/application signals (never disturb plain consumer forms)
        const isGoogleForm = hostname.includes('docs.google.com') && href.includes('/forms/');
        const titleText = String(doc?.title || '').toLowerCase();
        const headingText = String(doc?.querySelector?.('h1, [role="heading"][aria-level="1"]')?.textContent || '').toLowerCase();
        const urlOrTitleJobSignal = /\b(apply|application|careers?|jobs?|candidate|recruit(?:ment|ing)?|hiring|talent|position|vacancy|internship|fellowship|resume)\b/i.test(`${path} ${titleText} ${headingText}`);

        const formRoot = targetElement?.closest?.('form, [role="dialog"], dialog, main') || doc?.querySelector?.('form, [role="dialog"], main') || doc;
        let formJobSignal = false;
        if (formRoot && typeof formRoot.querySelector === 'function') {
            const hasResumeUpload = Boolean(formRoot.querySelector('input[type="file"][name*="resume" i], input[type="file"][name*="cv" i], input[type="file"][id*="resume" i], input[type="file"][id*="cv" i]'));
            if (hasResumeUpload) {
                formJobSignal = true;
            } else {
                const sampleText = Array.from(formRoot.querySelectorAll?.('label, legend, [role="heading"]') || [])
                    .slice(0, 20)
                    .map(n => n?.textContent || '')
                    .join(' ');
                if (/\b(resume|curriculum\s*vitae|\bcv\b|linkedin\s*(?:profile|url)|work\s*authorization|sponsorship|notice\s*period|expected\s*salary|years?\s*of\s*experience|github\s*(?:profile|url))\b/i.test(sampleText)) {
                    formJobSignal = true;
                }
            }
        }

        if (isGoogleForm) {
            if (urlOrTitleJobSignal && formJobSignal) {
                return { isJobPortal: true, portalName: 'Google Forms (Job Application)', reason: 'google_form_job' };
            }
            return { isJobPortal: false, portalName: 'Google Forms', reason: 'google_form_non_job' };
        }

        if (urlOrTitleJobSignal && formJobSignal) {
            return { isJobPortal: true, portalName: 'Career Portal', reason: 'generic_career_form' };
        }

        return { isJobPortal: false, portalName: hostname || 'Webpage', reason: 'non_job_page' };
    }

    static isEligibleFocusFillTarget(el, effectiveMode = 'auto', orchInstance = null) {
        if (!el || typeof el !== 'object') return false;
        if (el.disabled || el.readOnly) return false;
        if (el.isConnected === false) return false;
        if (typeof el.closest === 'function' && el.closest('#ats-unified-autofill-button, #ats-agent-ghost-overlay')) {
            return false;
        }
        const tag = String(el.tagName || '').toUpperCase();
        const role = String(el.getAttribute?.('role') || '').toLowerCase();
        const type = String(el.type || '').toLowerCase();
        const isEditable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' ||
            role === 'combobox' || role === 'textbox' ||
            el.isContentEditable || el.getAttribute?.('contenteditable') === 'true';
        if (!isEditable) return false;

        if (tag === 'INPUT' && ['hidden', 'password', 'file', 'submit', 'button', 'image', 'reset', 'search', 'radio', 'checkbox'].includes(type)) {
            return false;
        }
        if (role === 'searchbox' || role === 'radio' || role === 'checkbox' || role === 'switch') return false;

        // Block sensitive auth / OTP / credit-card / checkout inputs even when mode === 'on'
        const autoComp = String(el.getAttribute?.('autocomplete') || '').toLowerCase();
        if (/^cc-|current-password|new-password|one-time-code/.test(autoComp)) return false;

        const attrText = `${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${el.getAttribute?.('aria-label') || ''}`.toLowerCase();
        if (/\b(password|passcode|pin|otp|one[-_\s]*time|cvv|cvc|card\s*number|credit\s*card|debit\s*card|expiry|search|query)\b/i.test(attrText)) {
            return false;
        }

        if (orchInstance && typeof orchInstance.isJobApplicationField === 'function') {
            if (!orchInstance.isJobApplicationField(el)) return false;
        } else if (typeof AutonomousAgentOrchestrator.prototype.isJobApplicationField === 'function') {
            if (!AutonomousAgentOrchestrator.prototype.isJobApplicationField(el)) return false;
        }

        return true;
    }

    /**
     * Scroll element into view via shared ExecutionGateController.safeScrollIntoView:
     * requires status === 'RUNNING', honors 2.5s user-scroll cooldown, 64px viewport band, and block: 'nearest'.
     */
    scrollIfNeeded(el) {
        const gate = this._getScrollGate();
        if (gate && typeof gate.safeScrollIntoView === 'function') {
            return gate.safeScrollIntoView(el);
        }
        return false;
    }

    /**
     * Sort fields strictly by visual on-screen coordinates (top-to-bottom, left-to-right)
     * Guarantees monotonic downward progression without random jumping or scrolling.
     */
    sortFieldsSequentially(fields) {
        if (!Array.isArray(fields) || fields.length <= 1) return fields;

        const scrollY = (typeof window !== 'undefined' && typeof window.scrollY === 'number' ? window.scrollY : 0);
        const scrollX = (typeof window !== 'undefined' && typeof window.scrollX === 'number' ? window.scrollX : 0);

        return [...fields].sort((a, b) => {
            const elA = a.element || (a.id && typeof document !== 'undefined' ? document.getElementById(a.id) : null);
            const elB = b.element || (b.id && typeof document !== 'undefined' ? document.getElementById(b.id) : null);

            if (!elA || !elB) return 0;

            const rectA = typeof elA.getBoundingClientRect === 'function' ? elA.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = typeof elB.getBoundingClientRect === 'function' ? elB.getBoundingClientRect() : { top: 0, left: 0 };

            const topA = (rectA.top || 0) + scrollY;
            const topB = (rectB.top || 0) + scrollY;
            const leftA = (rectA.left || 0) + scrollX;
            const leftB = (rectB.left || 0) + scrollX;

            // Same visual row (within 8px): sort left-to-right, otherwise strictly top-to-bottom
            if (Math.abs(topA - topB) > 8) {
                return topA - topB;
            }
            if (Math.abs(leftA - leftB) > 4) {
                return leftA - leftB;
            }
            if (typeof elA.compareDocumentPosition === 'function' && typeof Node !== 'undefined') {
                const pos = elA.compareDocumentPosition(elB);
                if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
                if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
            }
            return 0;
        });
    }

    /**
     * Detect conditional fields newly unlocked/revealed on the form dynamically
     */
    detectNewlyRevealedFields(alreadyProcessedElements = new Set()) {
        if (typeof document === 'undefined') return [];
        const rawInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"], [role="listbox"], [contenteditable="true"]'))
            .filter(el => this.isJobApplicationField(el) && this.isElementVisible(el) && !el.disabled && !alreadyProcessedElements.has(el));

        if (rawInputs.length === 0) return [];

        const newFields = rawInputs.map(el => {
            const tag = (el.tagName || '').toLowerCase();
            const role = (typeof el.getAttribute === 'function' ? el.getAttribute('role') : '') || '';
            return {
                element: el,
                id: el.id || '',
                type: tag === 'select' ? 'select' : (role === 'combobox' || role === 'listbox' ? 'custom-select' : (el.type || 'text')),
                label: (this.aue && typeof this.aue.extractLabel === 'function') ? this.aue.extractLabel(el) : ((typeof el.getAttribute === 'function' ? el.getAttribute('aria-label') : '') || el.placeholder || el.name || el.id || ''),
                name: el.name || el.id || ''
            };
        });

        return this.sortFieldsSequentially(newFields);
    }

    /**
     * Inspect page for Next, Continue, or Submit button
     * Returns true if advanced to next page, false otherwise
     */
    async handleNextStepProgression() {
        const buttonSelectors = [
            'button',
            'input[type="submit"]',
            'input[type="button"]',
            '[role="button"]',
            'a.btn',
            '[data-automation-id="nextButton"]',
            '[data-automation-id="submitButton"]',
            '.office-form-bottom-button',
            '.freebirdFormviewerViewNavigationButtons div[role="button"]'
        ];

        const buttons = Array.from(document.querySelectorAll(buttonSelectors.join(',')));

        // 1. Look for Next / Continue / Proceed button
        const nextBtn = buttons.find(b => {
            const hasGetAttr = typeof b.getAttribute === 'function';
            if (!this.isElementVisible(b) || b.disabled || (hasGetAttr && b.getAttribute('aria-disabled') === 'true')) {
                return false;
            }
            const autoId = hasGetAttr ? (b.getAttribute('data-automation-id') || '') : '';
            if (autoId === 'nextButton') return true;

            const text = (b.textContent || b.value || '').trim().toLowerCase();
            if (/^(next|continue|save\s*&\s*continue|proceed|next\s*step|next\s*page|next\s*section|review\s*application|go\s*to\s*next\s*step)$/i.test(text)) {
                return true;
            }
            if (/^(next|continue)\b/i.test(text) && !/back|prev|cancel/i.test(text)) {
                return true;
            }
            return false;
        });

        if (nextBtn) {
            const btnText = (nextBtn.textContent || nextBtn.value || 'Next Step').trim();
            this.cursor.setStatus(`Advancing to next page: "${btnText}"...`, '🚀', 'moving');

            // Persist session before page transition in case page reloads/navigates
            await this.saveAgentSession({
                stats: this.stats,
                lastAction: 'clicked_next',
                lastUrl: (typeof window !== 'undefined' && window.location ? window.location.href : ''),
                timestamp: Date.now()
            });

            await this.cursor.moveTo(nextBtn);
            this.cursor.highlightElement(nextBtn);
            await this.cursor.click(nextBtn);

            await this.cursor.sleep(300);
            if (this.automation && typeof this.automation.clickHumanLike === 'function') {
                await this.automation.clickHumanLike(nextBtn);
            } else {
                nextBtn.click();
            }

            this.cursor.setStatus(`Transitioning to next page...`, '✨', 'idle');
            await this.cursor.sleep(1200);
            return true;
        }

        // 2. Check for Final Submit Button (do not click automatically, notify user ready for review)
        const submitBtn = buttons.find(b => {
            if (!this.isElementVisible(b)) return false;
            const hasGetAttr = typeof b.getAttribute === 'function';
            const autoId = hasGetAttr ? (b.getAttribute('data-automation-id') || '') : '';
            if (autoId === 'submitButton') return true;

            const text = (b.textContent || b.value || '').trim().toLowerCase();
            return /^(submit|submit\s*application|apply\s*now|send\s*application|finish)$/i.test(text);
        });

        if (submitBtn) {
            this.cursor.setStatus('Application Ready for Review! 🚀 (Click Submit to finish)', '🎉', 'idle');
            await this.cursor.moveTo(submitBtn);
            this.cursor.highlightElement(submitBtn);
            await this.cursor.sleep(2500);
            return false;
        }

        return false;
    }

    /**
     * Wait for DOM transition / new fields after clicking Next
     */
    async waitForPageTransition(timeoutMs = 6000) {
        this.cursor.setStatus('Waiting for next page to load...', '⏳', 'moving');
        await this.cursor.sleep(800);

        const startTime = Date.now();
        const initialCount = document.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"]').length;

        while (Date.now() - startTime < timeoutMs) {
            // Check for loading spinners / busy state
            const isBusy = document.querySelector('[aria-busy="true"], .spinner, .loading, .office-form-loading, [data-automation-id="loadingSpinner"]');
            if (isBusy && this.isElementVisible(isBusy)) {
                await this.cursor.sleep(400);
                continue;
            }

            // Check if page has visible inputs
            const currentInputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), select, textarea, [role="combobox"], [role="listbox"]'));
            const visibleInputs = currentInputs.filter(el => this.isElementVisible(el));

            if (visibleInputs.length > 0) {
                // If there are unfilled visible fields, or field count changed, transition complete
                const hasUnfilled = visibleInputs.some(el => {
                    const val = (el.value || el.textContent || '').trim();
                    return val.length === 0 || /^(?:select|choose)/i.test(val);
                });

                if (hasUnfilled || visibleInputs.length !== initialCount) {
                    console.log(`[AgentOrchestrator] 📄 Next page ready with ${visibleInputs.length} visible fields.`);
                    await this.cursor.sleep(500);
                    return true;
                }
            }

            await this.cursor.sleep(300);
        }

        console.log('[AgentOrchestrator] Page transition wait complete.');
        return true;
    }

    /**
     * Detect stale, corrupted, or format-mismatched values already inside form fields
     */
    isStaleOrCorruptedValue(field, val) {
        if (!val) return false;
        const v = String(val).trim();
        const label = (field.label || field.name || '').toLowerCase();

        // 1. PDF/LaTeX metadata artifacts (e.g. "This is pdfTeX", "Version")
        if (/\b(?:pdftex|xetex|luatex|latex|overleaf|endobj|flatedecode)\b/i.test(v) || /^version$/i.test(v)) {
            return true;
        }
        // 2. Phone number field containing only a bare dial code like "+1" or "+91"
        if ((field.type === 'tel' || /phone|mobile|contact\s*number/i.test(label)) && v.replace(/\D/g, '').length < 7) {
            return true;
        }
        // 3. Short numeric/academic fields containing essays or wrong formats
        if (/\b(cgpa|gpa|percentage)\b/i.test(label) && (v.split(/\s+/).length > 3 || !/\d/.test(v))) {
            return true;
        }
        if (/\b(year\s*of\s*completion|graduation\s*year|passing\s*year)\b/i.test(label) && !/^(?:19|20)\d{2}$/.test(v)) {
            return true;
        }
        if (/\b(branch|speciali[sz]ation)\b/i.test(label) && v.split(/\s+/).length > 8) {
            return true;
        }
        // 4. Gender words inside non-gender fields (e.g. "Male" inside "Other social network")
        if (!/\b(gender|sex)\b/i.test(label) && /^(male|female|non-binary|man|woman|decline to self-identify|prefer not to say)$/i.test(v)) {
            return true;
        }
        // 5. Narrative essay inside Location, City, Social Network, or URL fields
        if (/\b(present\s*location|current\s*location|\blocation\b|\bcity\b|\bstate\b|\bcountry\b|social\s*network|social\s*media|other\s*social|linkedin|github|twitter|portfolio|website)\b/i.test(label) &&
            (v.length > 85 || v.split(/\s+/).length > 10 || /with a proven track record|i bring rigorous|i am excited to apply/i.test(v))) {
            return true;
        }
        return false;
    }

    /**
     * Extract Job Title and Company from DOM
     */
    extractPageContext() {
        let jobTitle = '';
        let company = '';

        // 1. Hosted ATS URL slug extraction (Ashby, Lever, Greenhouse, Workable, SmartRecruiters)
        if (typeof window !== 'undefined' && window.location) {
            const host = (window.location.hostname || '').toLowerCase();
            const pathParts = (window.location.pathname || '').split('/').filter(Boolean);
            if (/ashbyhq\.com|greenhouse\.io|lever\.co|workable\.com|smartrecruiters\.com/i.test(host) && pathParts.length >= 1) {
                const slug = pathParts[0].replace(/[-_]+/g, ' ').trim();
                if (slug && !/^(jobs|apply|careers|v\d+)$/i.test(slug)) {
                    company = slug.replace(/\b\w/g, (c) => c.toUpperCase());
                }
            }
        }

        // Try h1 or Google Forms title heading
        const h1 = document.querySelector('h1, [role="heading"][aria-level="1"], .F9yp7e');
        if (h1) jobTitle = h1.textContent.trim();

        // Try meta tags (excluding generic form hosting names like "Google Docs", "Typeform")
        const ogTitle = document.querySelector('meta[property="og:title"]');
        if (ogTitle && ogTitle.content) {
            jobTitle = jobTitle || ogTitle.content;
        }

        // Parse "Role Application – Company" or "Role at Company"
        if (jobTitle) {
            const sepMatch = jobTitle.match(/^(.+?)\s+(?:application\s*[-–—|@]\s*|at\s+)(.+)$/i);
            if (sepMatch) {
                jobTitle = sepMatch[1].replace(/\bapplication\b/i, '').trim();
                if (!company) company = sepMatch[2].trim();
            }
        }

        const ogSite = document.querySelector('meta[property="og:site_name"]');
        if (!company && ogSite && ogSite.content) {
            const siteName = ogSite.content.trim();
            if (!/^(?:google\s*docs|google\s*forms|typeform|tally|jotform|greenhouse|lever|workday|smartrecruiters|ashby)$/i.test(siteName)) {
                company = siteName;
            }
        }

        // Hostname fallback
        if (!company) {
            const hostParts = (typeof window !== 'undefined' && window.location && window.location.hostname) ? window.location.hostname.split('.') : [];
            const hostBase = hostParts[hostParts.length - 2] || '';
            if (!/^(?:google|typeform|tally|jotform)$/i.test(hostBase)) {
                company = hostBase || 'the employer';
            }
        }

        return { jobTitle: jobTitle || 'Target Position', company: company || 'your organization' };
    }

    isElementVisible(element) {
        if (!element) return false;
        try {
            if (element.type === 'hidden' || (typeof element.getAttribute === 'function' && String(element.getAttribute('type') || '').toLowerCase() === 'hidden')) {
                return false;
            }
            if (typeof element.getAttribute === 'function' && element.getAttribute('aria-hidden') === 'true') {
                return false;
            }
            const hiddenParent = typeof element.closest === 'function' ? element.closest('[aria-hidden="true"]') : null;
            if (hiddenParent && hiddenParent.getAttribute?.('aria-hidden') === 'true') {
                return false;
            }
            const isNativeChoice = element.tagName === 'INPUT' && (element.type === 'radio' || element.type === 'checkbox');
            if (typeof element.getBoundingClientRect === 'function') {
                const rect = element.getBoundingClientRect();
                if (!rect || rect.width === 0 || rect.height === 0) {
                    if (isNativeChoice) {
                        const clickTarget = this.getChoiceClickTarget(element);
                        if (clickTarget && clickTarget !== element && typeof clickTarget.getBoundingClientRect === 'function') {
                            const tRect = clickTarget.getBoundingClientRect();
                            if (tRect && tRect.width > 0 && tRect.height > 0) {
                                const cStyle = (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') ? window.getComputedStyle(clickTarget) : null;
                                return !cStyle || (cStyle.display !== 'none' && cStyle.visibility !== 'hidden' && cStyle.opacity !== '0');
                            }
                        }
                    }
                    return false;
                }
            }
            if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
                const style = window.getComputedStyle(element);
                if (style) {
                    if (style.display === 'none' || style.visibility === 'hidden') return false;
                    if (style.opacity === '0') {
                        if (isNativeChoice) {
                            const clickTarget = this.getChoiceClickTarget(element);
                            if (clickTarget && clickTarget !== element) {
                                const cStyle = window.getComputedStyle(clickTarget);
                                return !cStyle || (cStyle.display !== 'none' && cStyle.visibility !== 'hidden' && cStyle.opacity !== '0');
                            }
                        }
                        return false;
                    }
                }
            }
            return true;
        } catch (e) {
            return true;
        }
    }

    /**
     * Check for Captcha / Security verifications (Cloudflare, reCAPTCHA, hCaptcha, Arkose)
     * Gracefully pauses the agent only when an active unsolved challenge is present,
     * alerts the user with an audio chime, and auto-resumes once the user solves it.
     */
    async checkAndHandleCaptcha() {
        if (typeof document === 'undefined') return;

        const isUnsolvedCaptcha = () => {
            // 1. Active challenge popups or interactive challenge iframes
            const activeModalSelectors = [
                'iframe[src*="hcaptcha.com/check"]',
                'iframe[title*="hCaptcha challenge"]',
                'iframe[title*="recaptcha challenge"]',
                'iframe[src*="recaptcha/api2/bframe"]',
                'div[style*="visibility: visible"] iframe[src*="cloudflare"]'
            ];
            for (const sel of activeModalSelectors) {
                const el = document.querySelector(sel);
                if (el && this.isElementVisible(el)) return { el, type: 'active_challenge_modal' };
            }

            // 2. Visible unsolved hCaptcha checkbox
            const hcaptchaIframe = document.querySelector('iframe[src*="hcaptcha"]');
            if (hcaptchaIframe && this.isElementVisible(hcaptchaIframe)) {
                const responseArea = document.querySelector('textarea[name="h-captcha-response"], [data-hcaptcha-response]');
                const isChecked = hcaptchaIframe.getAttribute('aria-checked') === 'true' ||
                    (responseArea && responseArea.value && responseArea.value.trim().length > 0);
                if (!isChecked) {
                    return { el: hcaptchaIframe, type: 'hcaptcha_checkbox' };
                }
            }

            // 3. Visible unsolved reCAPTCHA checkbox
            const recaptchaIframe = document.querySelector('iframe[src*="recaptcha"]');
            if (recaptchaIframe && this.isElementVisible(recaptchaIframe)) {
                const recaptchaResponse = document.querySelector('textarea[name="g-recaptcha-response"]');
                if (recaptchaResponse && !recaptchaResponse.value) {
                    return { el: recaptchaIframe, type: 'recaptcha_checkbox' };
                }
            }

            // 4. Visible unsolved Cloudflare Turnstile
            const turnstileIframe = document.querySelector('iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]');
            if (turnstileIframe && this.isElementVisible(turnstileIframe)) {
                const turnstileResponse = document.querySelector('input[name="cf-turnstile-response"]');
                if (turnstileResponse && !turnstileResponse.value) {
                    return { el: turnstileIframe, type: 'turnstile_checkbox' };
                }
            }

            return null;
        };

        const activeCaptcha = isUnsolvedCaptcha();
        if (activeCaptcha) {
            console.log('[AgentOrchestrator] ⚠️ Unsolved security challenge detected:', activeCaptcha.type);
            if (this.cursor && typeof this.cursor.playChime === 'function') {
                this.cursor.playChime('alert');
            }
            this.cursor.setStatus('Security Check Detected: Please complete it on screen...', '🛡️', 'asking');
            this.cursor.highlightElement(activeCaptcha.el);

            // Wait until the captcha is resolved or verified
            const maxWaitMs = 120000; // 2 minutes max
            const startWait = Date.now();

            while (this.isRunning && Date.now() - startWait < maxWaitMs) {
                await this.cursor.sleep(1500);
                if (!isUnsolvedCaptcha()) {
                    console.log('[AgentOrchestrator] ✅ Security verification passed / resolved!');
                    if (this.cursor && typeof this.cursor.playChime === 'function') {
                        this.cursor.playChime('prompt');
                    }
                    this.cursor.setStatus('Security check passed! Resuming agent...', '✅', 'moving');
                    await this.cursor.sleep(500);
                    break;
                }
            }
        }
    }

    /**
     * Pre-submission review gate: pulses the submit button and prompts the user to review or auto-submit
     */
    async handlePreSubmissionReview(pageContext) {
        const submitSelectors = [
            'button[type="submit"]',
            'input[type="submit"]',
            'button[data-automation-id="submitButton"]',
            'button[id*="submit" i]',
            'button[class*="submit" i]',
            'a[role="button"][id*="submit" i]',
            'button[aria-label*="submit" i]'
        ];

        let submitButton = null;
        for (const sel of submitSelectors) {
            const btn = document.querySelector(sel);
            if (btn && this.isElementVisible(btn) && !btn.disabled) {
                const text = (btn.textContent || btn.value || '').toLowerCase().trim();
                if (/submit|apply|send\s*application|complete\s*application/i.test(text) || btn.type === 'submit') {
                    submitButton = btn;
                    break;
                }
            }
        }

        if (submitButton) {
            await this.cursor.moveTo(submitButton);
            this.cursor.highlightElement(submitButton);
        }

        let shouldAutoSubmit = true;
        if (this.cursor && typeof this.cursor.showReviewModal === 'function') {
            shouldAutoSubmit = await this.cursor.showReviewModal(this.stats);
        }

        if (shouldAutoSubmit && submitButton) {
            this.cursor.setStatus('Submitting Application...', '🚀', 'moving');
            await this.cursor.click(submitButton);
            submitButton.click();
            await this.cursor.sleep(1000);
        }

        // Automatically log this application record
        await this.logApplicationRecord(pageContext, this.stats);
    }

    /**
     * Auto-track completed application into local storage, User Context Graph, and backend database
     */
    async logApplicationRecord(pageContext, stats) {
        try {
            const jobTitle = pageContext.jobTitle || (typeof document !== 'undefined' ? document.title.split('-')[0].trim() : '') || 'Software Engineer';
            const company = pageContext.company || 'Company';
            const jobUrl = (typeof window !== 'undefined' && window.location && window.location.href) || '';
            const location = pageContext.location || '';
            const appliedDate = new Date().toISOString();
            const platformName = pageContext.platform || (this.aue?.platformDetector ? this.aue.platformDetector.detect().name : 'Custom ATS');
            const profileName = this.brain?.profile?.full_name || 'Candidate';
            const filledDataSnapshot = [...(this.filledFieldsRecord || [])];

            const appRecord = {
                id: 'app_' + Date.now(),
                job_title: jobTitle,
                company: company,
                location: location,
                job_url: jobUrl,
                status: 'applied',
                applied_date: appliedDate,
                platform: platformName,
                profile_name: profileName,
                fields_filled: stats ? stats.filled : filledDataSnapshot.length,
                form_data: filledDataSnapshot,
                source: 'AutonomousVisualAgent'
            };

            console.log('[AgentOrchestrator] 📊 Auto-tracking application record with full form data:', appRecord);

            // Feed form snapshot to candidate User Context Graph
            if (this.brain && typeof this.brain.recordFormApplication === 'function') {
                await this.brain.recordFormApplication({
                    url: jobUrl,
                    company: company,
                    jobTitle: jobTitle,
                    profileName: profileName,
                    platform: platformName,
                    status: 'applied',
                    formData: filledDataSnapshot
                });
            }

            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(['appliedJobs'], (data) => {
                    const existing = Array.isArray(data.appliedJobs) ? data.appliedJobs : [];
                    const filtered = existing.filter(j => j.job_url !== jobUrl && !(j.company === company && j.job_title === jobTitle));
                    filtered.unshift(appRecord);
                    chrome.storage.local.set({ appliedJobs: filtered.slice(0, 100) });
                });

                chrome.storage.local.get(['token', 'authToken', 'extensionToken', 'apiUrl'], async (tokenData) => {
                    const token = tokenData.token || tokenData.authToken || tokenData.extensionToken;
                    if (token && typeof fetch !== 'undefined') {
                        try {
                            const baseUrl = tokenData.apiUrl || 'http://localhost:3000/api';
                            const backendUrl = `${baseUrl}/applications`;
                            await fetch(backendUrl, {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'Authorization': `Bearer ${token}`
                                },
                                body: JSON.stringify({
                                    jobTitle: jobTitle,
                                    company: company,
                                    jobUrl: jobUrl,
                                    status: 'applied',
                                    platform: platformName,
                                    profileName: profileName,
                                    formData: filledDataSnapshot,
                                    notes: `Auto-filled and verified ${stats ? stats.filled : filledDataSnapshot.length} fields via Autonomous Agent`
                                })
                            });
                            console.log('[AgentOrchestrator] ✅ Successfully synced application record & form data to backend database!');
                        } catch (err) {
                            console.warn('[AgentOrchestrator] Backend application sync skipped:', err.message);
                        }
                    }
                });
            }
        } catch (e) {
            console.warn('[AgentOrchestrator] Failed to log application record:', e);
        }
    }

    async saveAgentSession(extra = {}) {
        try {
            const sessionData = {
                isActive: true,
                sessionId: this.sessionId || (this.sessionId = `session_${Date.now()}`),
                startedAt: this.sessionStartedAt || (this.sessionStartedAt = Date.now()),
                profile: this.brain?.profile || null,
                stats: this.stats || { filled: 0, skipped: 0, failed: 0, total: 0 },
                lastUrl: (typeof window !== 'undefined' && window.location ? window.location.href : ''),
                currentJobTitle: this.currentJobTitle || '',
                currentCompany: this.currentCompany || '',
                timestamp: Date.now(),
                ...extra
            };
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                await new Promise(r => chrome.storage.local.set({ autonomousAgentSession: sessionData }, r));
            }
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                chrome.runtime.sendMessage({ type: 'AGENT_SESSION_UPDATE', session: sessionData }).catch(() => { });
            }
        } catch (e) {
            console.warn('[AgentOrchestrator] Failed to save agent session:', e);
        }
    }

    async clearAgentSession() {
        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                await new Promise(r => chrome.storage.local.remove(['autonomousAgentSession'], r));
            }
            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                chrome.runtime.sendMessage({ type: 'AGENT_SESSION_STOP' }).catch(() => { });
            }
        } catch (e) {
            console.warn('[AgentOrchestrator] Failed to clear agent session:', e);
        }
    }

    /**
     * Broadcast live execution progress to SidePanel & Extension UI
     */
    emitProgress(step, desc, extra = {}) {
        try {
            const rawTotal = this.stats.total || 0;
            const rawProcessed = (this.stats.filled || 0) + (this.stats.skipped || 0) + (this.stats.failed || 0);
            const total = Math.max(rawTotal, rawProcessed);
            this.stats.total = total;
            const processed = total > 0 ? Math.min(rawProcessed, total) : rawProcessed;
            const percent = extra.percent !== undefined
                ? extra.percent
                : (total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0);

            if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                chrome.runtime.sendMessage({
                    type: 'AGENT_PROGRESS',
                    step,
                    desc,
                    stats: { ...this.stats, total },
                    percent,
                    isRunning: this.isRunning,
                    ...extra
                }).catch(() => { });
            }
        } catch (e) { }
    }

    /**
     * Phase 2: Real-Time MutationObserver + Poll Pop-up Detector
     * Reacts immediately (< 20ms) when a pop-up/portal/dropdown mounts onto the DOM.
     */
    async waitForPopupOptions(selectors = [], maxWaitMs = 700, pollInterval = 80) {
        const scan = () => {
            for (const sel of selectors) {
                try {
                    const found = Array.from(document.querySelectorAll(sel)).filter(el => this.isElementVisible(el));
                    if (found.length > 0) return found;
                } catch (e) { }
            }
            return [];
        };

        const immediate = scan();
        if (immediate.length > 0) return immediate;

        if (typeof MutationObserver === 'undefined' || !document.body) {
            const start = Date.now();
            while (Date.now() - start < maxWaitMs) {
                await this.cursor.sleep(pollInterval);
                const found = scan();
                if (found.length > 0) return found;
            }
            return [];
        }

        return new Promise((resolve) => {
            let resolved = false;
            const finish = (res) => {
                if (resolved) return;
                resolved = true;
                try { observer.disconnect(); } catch (e) { }
                clearTimeout(timer);
                clearInterval(poller);
                resolve(res);
            };

            const observer = new MutationObserver(() => {
                const found = scan();
                if (found.length > 0) finish(found);
            });
            try {
                observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'aria-expanded'] });
            } catch (e) { }

            const poller = setInterval(() => {
                const found = scan();
                if (found.length > 0) finish(found);
            }, pollInterval);

            const timer = setTimeout(() => {
                finish(scan());
            }, maxWaitMs);
        });
    }

    /**
     * Phase 2: Scroll inside a scrollable pop-up / dropdown container to find hidden options
     */
    async scrollPopupForMatchingOption(sampleOptionEl, targetText) {
        if (!sampleOptionEl || !targetText) return null;
        const container = typeof sampleOptionEl.closest === 'function'
            ? sampleOptionEl.closest('[role="listbox"], [role="menu"], ul, .c-country-select__list, .c-autocomplete__menu, [class*="menu" i], [class*="list" i]') || sampleOptionEl.parentElement
            : sampleOptionEl.parentElement;
        if (!container) return null;

        const tokens = targetText.split(/[\s,]+/).filter(w => w.length > 2);
        for (let step = 0; step < 6; step++) {
            const items = Array.from(container.querySelectorAll('[role="option"], li, [data-value], div[tabindex]'));
            const match = items.find(el => {
                const txt = (el.textContent || '').trim().toLowerCase();
                return txt === targetText || txt.includes(targetText) || (tokens.length > 0 && tokens.some(t => txt.includes(t)));
            });
            if (match) {
                this.scrollIfNeeded(match);
                return match;
            }
            const gate = this._getScrollGate();
            if (typeof container.scrollTop === 'number' && (!gate || gate.canProgrammaticScroll?.())) {
                container.scrollTop += 180;
                await this.cursor.sleep(50);
            } else {
                break;
            }
        }
        return null;
    }

    /**
     * Phase 3: Set-of-Mark (SoM) Screenshot + Vision AI Grounding
     * Overlays temporary numbered badges [1..N], captures screenshot, asks Vision AI, removes badges.
     */
    async locateTargetViaVision(goalDescription, candidateElements = []) {
        if (!candidateElements || candidateElements.length === 0) return null;
        if (!this.brain?.llmClient || typeof this.brain.llmClient.completeWithVision !== 'function') return null;
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) return null;

        const overlays = [];
        const markMap = new Map();
        try {
            candidateElements.forEach((el, idx) => {
                if (!el || typeof el.getBoundingClientRect !== 'function') return;
                const rect = el.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) return;
                const id = idx + 1;
                markMap.set(id, { element: el, rect, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });

                if (typeof document !== 'undefined' && document.body && typeof document.createElement === 'function') {
                    const badge = document.createElement('div');
                    badge.textContent = `[${id}]`;
                    badge.style.cssText = `position:fixed;left:${Math.max(2, rect.left)}px;top:${Math.max(2, rect.top)}px;z-index:2147483647;background:#D97757;color:#fff;font:bold 11px monospace;padding:1px 4px;border-radius:4px;pointer-events:none;box-shadow:0 1px 4px rgba(0,0,0,0.4);`;
                    document.body.appendChild(badge);
                    overlays.push(badge);
                }
            });

            if (markMap.size === 0) return null;

            const capRes = await new Promise((resolve) => {
                chrome.runtime.sendMessage({ type: 'CAPTURE_VISIBLE_TAB' }, (res) => resolve(res || null));
            });

            // Immediately remove SoM badges
            overlays.forEach(b => b.remove());
            overlays.length = 0;

            if (!capRes || !capRes.success || !capRes.dataUrl) return null;

            const visionRes = await this.brain.llmClient.completeWithVision(
                'You are a visual UI grounding agent. Look at the numbered orange [N] badges in the screenshot. Reply ONLY with the integer N of the element that satisfies the goal, or 0 if none match.',
                `Goal: ${goalDescription}`,
                capRes.dataUrl
            );

            const matchNum = visionRes ? parseInt(String(visionRes).replace(/[^\d]/g, ''), 10) : 0;
            if (matchNum && markMap.has(matchNum)) {
                return markMap.get(matchNum);
            }
        } catch (e) {
            overlays.forEach(b => { try { b.remove(); } catch (_) { } });
        }
        return null;
    }

    /**
     * Phase 4: Trusted Hardware-Level Click (CDP Input.dispatchMouseEvent with smooth DOM fallback)
     */
    async trustedClick(element) {
        if (!element) return false;
        await this.cursor.moveTo(element);
        this.cursor.highlightElement(element);
        await this.cursor.click(element);

        const coords = this.cursor?.lastTargetCoords;
        if (coords && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            try {
                const cdpRes = await new Promise((resolve) => {
                    chrome.runtime.sendMessage({ type: 'CDP_CLICK', x: coords.x, y: coords.y }, (r) => resolve(r));
                });
                if (cdpRes && cdpRes.success && cdpRes.trusted) {
                    return true;
                }
            } catch (e) { }
        }

        if (this.automation && typeof this.automation.clickHumanLike === 'function') {
            await this.automation.clickHumanLike(element);
        } else if (typeof element.click === 'function') {
            element.click();
        }
        if (typeof MouseEvent !== 'undefined') {
            element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
            element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
            element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        }
        return true;
    }

    async stop(clearSession = true) {
        this.isRunning = false;
        this.isPaused = false;
        this.activeField = null;
        this._pendingResumeIndex = null;
        this.detachReverseSyncListener();
        this.detachUserCursorAnchorTracker();
        if (typeof this._externalAskResolver === 'function') {
            try { this._externalAskResolver(null); } catch (e) { }
            this._externalAskResolver = null;
        }
        const waiters = this._pauseWaiters.splice(0, this._pauseWaiters.length);
        waiters.forEach(fn => { try { fn(); } catch (e) { } });
        this.currentWaitingField = null;
        this.setState('STOPPED', 'Agent stopped.', '⏹');
        this._dismissWorkdayPopupsOnce();
        this.emitProgress('stopped', 'Agent stopped.', { isRunning: false, done: true, state: 'STOPPED', status: 'STOPPED' });
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({ type: 'CDP_DETACH' }).catch(() => { });
        }
        if (this.beforeUnloadHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('beforeunload', this.beforeUnloadHandler);
            this.beforeUnloadHandler = null;
        }
        if (clearSession) {
            await this.clearAgentSession();
        }
        if (this.cursor) {
            this.cursor.unmount();
        }
        if (typeof window !== 'undefined' && window.__unifiedAutofillButtonInstance) {
            window.__unifiedAutofillButtonInstance.setRunningState(false);
        }
    }
}

// Export to window
if (typeof window !== 'undefined') {
    window.AutonomousAgentOrchestrator = AutonomousAgentOrchestrator;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = AutonomousAgentOrchestrator;
}
