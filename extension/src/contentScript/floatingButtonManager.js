/**
 * Unified Autofill Button Manager - FIXED VERSION
 * Defines UnifiedAutofillButton class on window object for global access
 * CRITICAL: This MUST load before content-script.js
 * 
 * FIX: Button now calls AutofillOrchestrator DIRECTLY instead of sending messages
 * This avoids "Unknown request type" errors from messaging
 */

console.log('[FloatingButtonManager] Loading...');

// DEFINE CLASS IMMEDIATELY AND EXPLICITLY ON WINDOW
window.UnifiedAutofillButton = class {
    constructor() {
        console.log('[UnifiedButton] Constructor called');
        this.buttonId = 'ats-unified-autofill-button';
        this.checkInterval = 10000; // 10 seconds
        this.monitorIntervalId = null;
        this.isProcessing = false;
        this.agentState = 'idle'; // 'idle' | 'running'
        this.activeOrchestrator = null;
        this.agentBtn = null;
        this.instantBtn = null;
        this.toast = null;
        this.wrapperEl = null;
        this.lastFocusedField = null;
        this.lastFocusedAt = 0;
        this._focusTrackingAttached = false;
        this._teardownCleanups = [];
        this._isDestroyed = false;

        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            this._onOrphanTeardown = () => this.destroy();
            window.addEventListener('ats-agent-orphan-teardown', this._onOrphanTeardown);
        }
    }

    _safeStorageGet(keys, cb) {
        if (typeof window !== 'undefined' && window.jobOrbitBridge) {
            return window.jobOrbitBridge.safeStorageGet(keys, cb);
        }
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local?.get) {
                chrome.storage.local.get(keys, (res) => {
                    if (chrome.runtime?.lastError) return cb({});
                    cb(res || {});
                });
                return true;
            }
        } catch (e) { }
        cb({});
        return false;
    }

    _safeStorageSet(data, cb) {
        if (typeof window !== 'undefined' && window.jobOrbitBridge) {
            return window.jobOrbitBridge.safeStorageSet(data, cb);
        }
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.local?.set) {
                chrome.storage.local.set(data, () => {
                    void chrome.runtime?.lastError;
                    if (cb) cb(true);
                });
                return true;
            }
        } catch (e) { }
        if (cb) cb(false);
        return false;
    }

    _safeSendRuntime(msg, cb) {
        if (typeof window !== 'undefined' && window.jobOrbitBridge) {
            return window.jobOrbitBridge.safeSendMessage(msg, cb);
        }
        try {
            if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.runtime?.sendMessage) {
                chrome.runtime.sendMessage(msg, (res) => {
                    void chrome.runtime?.lastError;
                    if (cb) cb(res);
                });
                return true;
            }
        } catch (e) { }
        if (cb) cb(null);
        return false;
    }

    destroy() {
        if (this._isDestroyed) return;
        this._isDestroyed = true;
        if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function' && this._onOrphanTeardown) {
            try { window.removeEventListener('ats-agent-orphan-teardown', this._onOrphanTeardown); } catch (e) { }
        }
        this.stopMonitoring();
        for (const fn of this._teardownCleanups) {
            try { fn(); } catch (e) { }
        }
        this._teardownCleanups = [];
        try { this.remove(); } catch (e) { }
        if (typeof window !== 'undefined' && window.__unifiedAutofillButtonInstance === this) {
            window.__unifiedAutofillButtonInstance = null;
        }
    }

    /**
     * Returns true if the node belongs to Job Orbit's own floating toolbar or Shadow DOM overlay.
     */
    isExtensionUiElement(node) {
        if (!node) return false;
        let cur = node;
        while (cur) {
            if (cur.id === this.buttonId || cur.id === 'ats-agent-ghost-overlay' || cur.id === 'ats-unified-autofill-button') {
                return true;
            }
            if (typeof cur.closest === 'function') {
                if (cur.closest(`#${this.buttonId}, #ats-agent-ghost-overlay, #ats-unified-autofill-button`)) {
                    return true;
                }
            }
            const root = typeof cur.getRootNode === 'function' ? cur.getRootNode() : null;
            if (root && root.host && root.host !== cur) {
                cur = root.host;
                continue;
            }
            cur = cur.parentElement || null;
        }
        return false;
    }

    /**
     * Resolve a real editable/selectable form control from a DOM focus or click event target.
     */
    resolveFormFieldTarget(target) {
        if (!target || typeof target !== 'object') return null;
        const isValidControl = (el) => {
            if (!el || el.disabled) return false;
            const tag = String(el.tagName || '').toUpperCase();
            if (tag === 'INPUT') {
                const t = String(el.type || 'text').toLowerCase();
                return !['hidden', 'submit', 'button', 'image', 'reset'].includes(t);
            }
            if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
            if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') return true;
            const role = String(el.getAttribute?.('role') || '').toLowerCase();
            return ['combobox', 'textbox', 'radio', 'listbox', 'checkbox'].includes(role);
        };

        if (isValidControl(target)) return target;

        if (typeof target.closest === 'function') {
            const directMatch = target.closest('input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="image"]):not([type="reset"]), textarea, select, [contenteditable="true"], [role="combobox"], [role="textbox"], [role="radio"], [role="checkbox"]');
            if (isValidControl(directMatch)) return directMatch;

            const lbl = target.closest('label');
            if (lbl) {
                const forId = lbl.getAttribute?.('for');
                if (forId && typeof document !== 'undefined') {
                    const bound = document.getElementById(forId);
                    if (isValidControl(bound)) return bound;
                }
                const nested = lbl.querySelector?.('input, textarea, select, [role="radio"], [role="checkbox"]');
                if (isValidControl(nested)) return nested;
            }
        }
        return null;
    }

    isUsableFocusedField(el) {
        if (!el || el.disabled) return false;
        if (el.isConnected === false) return false;
        if (typeof el.getBoundingClientRect === 'function') {
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0 && !el.offsetParent) return false;
        }
        return true;
    }

    /**
     * Track user-focused / clicked form fields globally while ignoring extension Shadow DOM UI.
     */
    setupFocusedFieldTracking() {
        if (this._focusTrackingAttached || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
            return;
        }
        this._focusTrackingAttached = true;

        const isEventInExtensionUi = (e) => {
            if (typeof e?.composedPath === 'function') {
                const path = e.composedPath();
                if (Array.isArray(path) && path.some(n => this.isExtensionUiElement(n))) {
                    return true;
                }
            }
            return this.isExtensionUiElement(e?.target);
        };

        const onFocusIn = (e) => {
            if (isEventInExtensionUi(e)) return;
            const ctrl = this.resolveFormFieldTarget(e.target);
            if (ctrl) {
                this.lastFocusedField = ctrl;
                this.lastFocusedAt = Date.now();
                if (typeof window !== 'undefined') window.__jobOrbitLastFocusedField = ctrl;
            }
        };
        const onDocClick = (e) => {
            if (isEventInExtensionUi(e)) return;
            const ctrl = this.resolveFormFieldTarget(e.target);
            if (ctrl) {
                this.lastFocusedField = ctrl;
                this.lastFocusedAt = Date.now();
                if (typeof window !== 'undefined') window.__jobOrbitLastFocusedField = ctrl;
            } else {
                this.lastFocusedField = null;
                this.lastFocusedAt = 0;
                if (typeof window !== 'undefined') window.__jobOrbitLastFocusedField = null;
            }
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                this.lastFocusedField = null;
                this.lastFocusedAt = 0;
                if (typeof window !== 'undefined') window.__jobOrbitLastFocusedField = null;
            }
        };

        document.addEventListener('focusin', onFocusIn, true);
        document.addEventListener('click', onDocClick, true);
        document.addEventListener('keydown', onKeyDown, { capture: true, passive: true });
        this._teardownCleanups.push(() => {
            try { document.removeEventListener('focusin', onFocusIn, true); } catch (e) { }
            try { document.removeEventListener('click', onDocClick, true); } catch (e) { }
            try { document.removeEventListener('keydown', onKeyDown, { capture: true }); } catch (e) { }
        });
    }

    /**
     * Initialize and inject button
     */
    async init() {
        // Guard against child iframes: The main floating controller UI belongs in the top-level window
        if (typeof window !== 'undefined' && window.self !== window.top) {
            console.log('[UnifiedButton] Child frame detected — skipping floating button creation in iframe.');
            return;
        }

        // Prevent multiple initializations
        if (window.__unifiedAutofillButtonInstance) {
            console.warn('[UnifiedButton] ⚠️ Button already initialized, skipping duplicate');
            return;
        }

        window.__unifiedAutofillButtonInstance = this;

        await this.loadPreferences();
        this.injectButton();
        this.setupFocusedFieldTracking();
        this.startMonitoring();
        this.setupStorageListeners();
        // Clear any old active session flag on page load so reload NEVER auto-starts
        if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage && chrome.storage.local) {
            try { chrome.storage.local.remove(['autonomousAgentSession']); } catch (e) { }
        }
        if (typeof window !== 'undefined' && window.jobOrbitBridge) {
            window.jobOrbitBridge.registerCleanup(() => this.destroy());
        }
        console.log('[UnifiedButton] ✅ Initialized successfully');
    }

    /**
     * Inject unified autofill button into page
     */
    injectButton() {
        // Ensure DOM is ready
        if (!document.body) {
            console.warn('[UnifiedButton] ⚠️ document.body not available, retrying in 500ms');
            setTimeout(() => this.injectButton(), 500);
            return;
        }

        // Remove any duplicate buttons first (defensive)
        const existingButtons = document.querySelectorAll(`#${this.buttonId}`);
        if (existingButtons.length > 1) {
            console.warn('[UnifiedButton] ⚠️ Found duplicate buttons, removing extras');
            for (let i = 1; i < existingButtons.length; i++) {
                existingButtons[i].remove();
            }
        }

        // Don't re-inject if already exists
        if (document.getElementById(this.buttonId)) {
            console.log('[UnifiedButton] Button already in DOM, skipping injection');
            return;
        }

        try {
            const container = document.createElement('div');
            container.id = this.buttonId;
            try {
                if (typeof container.setAttribute === 'function') container.setAttribute('popover', 'manual');
                if (container.style) {
                    container.style.cssText = 'pointer-events: none !important; background: transparent !important; overflow: visible !important; overscroll-behavior: auto !important;';
                    container.style.pointerEvents = 'none';
                    container.style.background = 'transparent';
                    container.style.overflow = 'visible';
                }
            } catch (e) { }

            // Create shadow DOM for style isolation
            const shadow = container.attachShadow({ mode: 'open' });

            // Create styles (Job Orbit Claude Aesthetic + Movable + Collapsible)
            const style = document.createElement('style');
            style.textContent = `
                @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap');

                :host,
                :host(:popover-open) {
                    position: fixed !important;
                    inset: auto;
                    bottom: 20px;
                    right: 20px;
                    width: fit-content;
                    height: fit-content;
                    margin: 0 !important;
                    padding: 0 !important;
                    border: none !important;
                    background: transparent !important;
                    pointer-events: none !important;
                    overflow: visible !important;
                    z-index: 2147483647 !important;
                    font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
                }

                :host::backdrop {
                    display: none !important;
                    background: transparent !important;
                    pointer-events: none !important;
                }
                
                .button-wrapper {
                    position: relative;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    gap: 5px;
                    background: rgba(255, 255, 255, 0.98);
                    padding: 5px 7px;
                    border-radius: 999px;
                    border: 1px solid #E5E2DC;
                    box-shadow: 0 4px 12px rgba(31, 30, 29, 0.12);
                    pointer-events: auto;
                    transition: box-shadow 0.2s ease, opacity 0.2s ease;
                }

                .button-wrapper:hover {
                    box-shadow: 0 6px 16px rgba(31, 30, 29, 0.16);
                }

                .drag-handle {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    width: 18px;
                    height: 26px;
                    color: #9A918A;
                    cursor: grab;
                    user-select: none;
                    border-radius: 12px;
                    transition: color 0.15s ease, background 0.15s ease;
                    flex-shrink: 0;
                }

                .drag-handle:hover {
                    color: #534741;
                    background: #FAF9F5;
                }

                .drag-handle:active {
                    cursor: grabbing;
                    color: #D97757;
                }
                
                .autofill-btn {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    padding: 7px 13px;
                    border: 1px solid transparent;
                    border-radius: 999px;
                    cursor: pointer;
                    font-size: 12px;
                    font-weight: 600;
                    transition: all 0.18s ease;
                    user-select: none;
                    white-space: nowrap;
                    letter-spacing: 0.01em;
                    font-family: inherit;
                }

                .agent-btn {
                    background: #D97757;
                    color: #FFFFFF;
                    box-shadow: 0 2px 8px rgba(217, 119, 87, 0.32);
                }

                .agent-btn:hover {
                    background: #C46546;
                    transform: translateY(-1px);
                    box-shadow: 0 4px 12px rgba(217, 119, 87, 0.44);
                }

                .stop-btn {
                    background: #DC2626 !important;
                    color: #FFFFFF !important;
                    box-shadow: 0 2px 10px rgba(220, 38, 38, 0.4) !important;
                    animation: stopBtnPulse 2s infinite ease-in-out !important;
                }

                .stop-btn:hover {
                    background: #B91C1C !important;
                    box-shadow: 0 4px 14px rgba(220, 38, 38, 0.55) !important;
                    transform: translateY(-1px);
                }

                @keyframes stopBtnPulse {
                    0%, 100% { box-shadow: 0 2px 10px rgba(220, 38, 38, 0.4); }
                    50% { box-shadow: 0 0 18px rgba(220, 38, 38, 0.7); }
                }

                .instant-btn {
                    background: #FAF9F5;
                    color: #1F1E1D;
                    border: 1px solid #E5E2DC;
                }

                .instant-btn:hover {
                    background: #F2EFE9;
                    border-color: #D5D0C7;
                    transform: translateY(-1px);
                }

                .queue-btn {
                    background: #0A66C2;
                    color: #FFFFFF;
                    box-shadow: 0 2px 8px rgba(10, 102, 194, 0.28);
                }

                .queue-btn:hover {
                    background: #004182;
                    transform: translateY(-1px);
                }

                .queue-ctrl-btn {
                    background: #FAF9F5;
                    color: #1F1E1D;
                    border: 1px solid #D5D0C7;
                    padding: 6px 10px;
                    font-size: 11px;
                }

                .queue-ctrl-btn.is-stop {
                    background: #DC2626;
                    color: #FFFFFF;
                    border-color: #DC2626;
                }

                .queue-filter-pill {
                    background: #F5F2EB;
                    color: #534741;
                    border: 1px solid #E5E2DC;
                    padding: 5px 9px;
                    border-radius: 999px;
                    font-size: 10.5px;
                    font-weight: 600;
                    cursor: pointer;
                    white-space: nowrap;
                }

                .queue-status-pill {
                    display: none;
                    align-items: center;
                    max-width: 240px;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    background: #EDF4FC;
                    color: #0A66C2;
                    border: 1px solid rgba(10, 102, 194, 0.25);
                    padding: 5px 10px;
                    border-radius: 999px;
                    font-size: 11px;
                    font-weight: 600;
                }

                .queue-status-pill.is-visible {
                    display: inline-flex;
                }

                .queue-status-pill.is-paused {
                    background: #FEF3C7;
                    color: #92400E;
                    border-color: #F59E0B;
                }

                .queue-status-pill.is-alert {
                    background: #FEE2E2;
                    color: #991B1B;
                    border-color: #EF4444;
                }
                
                .autofill-btn:active {
                    transform: scale(0.97);
                }
                
                .autofill-btn.loading {
                    opacity: 0.75;
                    cursor: not-allowed;
                }
                
                .autofill-btn.success {
                    background: #2E7D32 !important;
                    color: #FFFFFF !important;
                    border-color: #2E7D32 !important;
                }
                
                .autofill-btn.error {
                    background: #DC2626 !important;
                    color: #FFFFFF !important;
                    border-color: #DC2626 !important;
                }
                
                .btn-icon {
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 13px;
                }
                
                .btn-icon.spinner {
                    animation: spin 1s linear infinite;
                }
                
                @keyframes spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
                
                .icon-ctrl-btn {
                    width: 24px;
                    height: 24px;
                    padding: 0;
                    background: #FAF9F5;
                    color: #78706A;
                    border: 1px solid #E5E2DC;
                    border-radius: 50%;
                    cursor: pointer;
                    font-size: 13px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    transition: all 0.18s ease;
                    line-height: 1;
                    flex-shrink: 0;
                }
                
                .icon-ctrl-btn:hover {
                    background: #F0ECE3;
                    color: #1F1E1D;
                    border-color: #D5D0C7;
                }

                .minimized-pill {
                    display: none;
                    align-items: center;
                    gap: 6px;
                    padding: 7px 11px;
                    background: rgba(255, 255, 255, 0.98);
                    border: 1px solid #E5E2DC;
                    border-radius: 999px;
                    pointer-events: none;
                    box-shadow: 0 4px 12px rgba(31, 30, 29, 0.12);
                    cursor: pointer;
                    color: #1F1E1D;
                    font-size: 11.5px;
                    font-weight: 600;
                    user-select: none;
                    transition: all 0.18s ease;
                }

                .minimized-pill:hover {
                    border-color: #D97757;
                    transform: translateY(-1px);
                    box-shadow: 0 6px 14px rgba(217, 119, 87, 0.18);
                }

                .button-wrapper.is-minimized {
                    display: none !important;
                    pointer-events: none !important;
                }

                .minimized-pill.is-visible {
                    display: flex;
                    pointer-events: auto;
                }
                
                .toast-notification {
                    display: none;
                    position: absolute;
                    bottom: 48px;
                    right: 0;
                    background: #1F1E1D;
                    border: 1px solid rgba(217, 119, 87, 0.45);
                    color: #FAF9F5;
                    padding: 8px 13px;
                    border-radius: 10px;
                    font-size: 12px;
                    font-weight: 500;
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
                    opacity: 0;
                    transform: translateY(8px);
                    transition: all 0.25s ease;
                    pointer-events: none !important;
                    white-space: nowrap;
                }
                
                .toast-notification.show {
                    display: block;
                    opacity: 1;
                    transform: translateY(0);
                    pointer-events: none !important;
                }
                
                .hidden {
                    display: none !important;
                }
            `;

            // Create button HTML
            const wrapper = document.createElement('div');
            wrapper.className = 'button-wrapper';
            wrapper.innerHTML = `
                <span class="drag-handle" title="Drag to move anywhere">
                    <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
                        <circle cx="2.5" cy="2.5" r="1.2"/><circle cx="7.5" cy="2.5" r="1.2"/>
                        <circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/>
                        <circle cx="2.5" cy="11.5" r="1.2"/><circle cx="7.5" cy="11.5" r="1.2"/>
                    </svg>
                </span>
                <button class="autofill-btn agent-btn" id="run-agent-btn" title="Run Autonomous AI Agent with Visual Virtual Cursor">
                    <span class="btn-icon">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z"/></svg>
                    </span>
                    <span class="btn-text">Run Agent</span>
                </button>
                <button class="autofill-btn queue-ctrl-btn" id="agent-pause-btn" style="display:none;" title="Pause or Resume Autonomous Agent">⏸ Pause</button>
                <button class="autofill-btn queue-ctrl-btn" id="agent-continue-btn" style="display:none;" title="Continue / Skip Waiting Field">⏭ Continue</button>
                <button class="autofill-btn instant-btn" id="instant-fill-btn" title="Instant Fast Autofill">
                    <span class="btn-icon">⚡</span>
                    <span class="btn-text">Instant</span>
                </button>
                <button class="autofill-btn queue-btn" id="queue-apply-btn" title="Filter-Aware LinkedIn Easy Apply Auto-Queue">
                    <span class="btn-icon">▶</span>
                    <span class="btn-text">Auto-Apply Queue</span>
                </button>
                <button class="queue-filter-pill" id="queue-filter-toggle-btn" title="Toggle Page Filters vs Custom Filters">Filters: Page</button>
                <span class="queue-status-pill" id="queue-status-pill">Queue: 0/15 applied</span>
                <button class="autofill-btn queue-ctrl-btn" id="queue-pause-btn" style="display:none;" title="Pause / Resume Queue">⏸ Pause</button>
                <button class="autofill-btn queue-ctrl-btn is-stop" id="queue-stop-btn" style="display:none;" title="Stop Auto-Apply Queue">⏹ Stop</button>
                <button class="icon-ctrl-btn minimize-btn" title="Hide / Minimize to Sparkle">−</button>
                <button class="icon-ctrl-btn close-btn" title="Dismiss">×</button>
                <div class="toast-notification"></div>
            `;

            const minPill = document.createElement('div');
            minPill.className = 'minimized-pill';
            minPill.title = 'Show Job Orbit Controls (Drag to move)';
            minPill.innerHTML = `
                <svg width="14" height="14" viewBox="0 0 24 24" fill="#D97757"><path d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z"/></svg>
                <span>Job Orbit</span>
            `;

            shadow.appendChild(style);
            shadow.appendChild(wrapper);
            shadow.appendChild(minPill);
            document.body.appendChild(container);

            // Promote floating bar into Chrome Top Layer so LinkedIn modals never dim or cover it
            const promoteFloatingBar = () => {
                try {
                    if (typeof container.showPopover === 'function') {
                        if (typeof container.matches === 'function' && container.matches(':popover-open')) {
                            container.hidePopover();
                        }
                        container.showPopover();
                    }
                } catch (e) { }
            };
            promoteFloatingBar();

            // Re-promote cleanly whenever a new page modal/dialog mounts
            if (typeof MutationObserver !== 'undefined') {
                let rePromoteTimer = null;
                const obs = new MutationObserver((mutations) => {
                    const gate = typeof window !== 'undefined' ? window.ExecutionGateController?.getShared?.() : null;
                    if (gate && (gate.status === 'PAUSED' || gate.status === 'STOPPED')) return;
                    const hasDialog = mutations.some((m) =>
                        Array.from(m.addedNodes || []).some((n) =>
                            n && n.nodeType === 1 && (
                                n.tagName === 'DIALOG' ||
                                n.getAttribute?.('role') === 'dialog' ||
                                n.classList?.contains?.('artdeco-modal-overlay') ||
                                n.querySelector?.('[role="dialog"], dialog, .artdeco-modal')
                            )
                        )
                    );
                    if (hasDialog) {
                        clearTimeout(rePromoteTimer);
                        rePromoteTimer = setTimeout(promoteFloatingBar, 80);
                    }
                });
                obs.observe(document.documentElement || document.body, { childList: true, subtree: true });
            }

            // Get elements from shadow DOM
            const agentBtn = wrapper.querySelector('#run-agent-btn');
            const agentPauseBtn = wrapper.querySelector('#agent-pause-btn');
            const agentContinueBtn = wrapper.querySelector('#agent-continue-btn');
            const instantBtn = wrapper.querySelector('#instant-fill-btn');
            const queueApplyBtn = wrapper.querySelector('#queue-apply-btn');
            const queueFilterToggleBtn = wrapper.querySelector('#queue-filter-toggle-btn');
            const queueStatusPill = wrapper.querySelector('#queue-status-pill');
            const queuePauseBtn = wrapper.querySelector('#queue-pause-btn');
            const queueStopBtn = wrapper.querySelector('#queue-stop-btn');
            const minimizeBtn = wrapper.querySelector('.minimize-btn');
            const closeBtn = wrapper.querySelector('.close-btn');
            const dragHandle = wrapper.querySelector('.drag-handle');
            const toast = wrapper.querySelector('.toast-notification');

            this.agentBtn = agentBtn;
            this.agentPauseBtn = agentPauseBtn;
            this.agentContinueBtn = agentContinueBtn;
            this.instantBtn = instantBtn;
            this.queueApplyBtn = queueApplyBtn;
            this.queueFilterToggleBtn = queueFilterToggleBtn;
            this.queueStatusPill = queueStatusPill;
            this.queuePauseBtn = queuePauseBtn;
            this.queueStopBtn = queueStopBtn;
            this.toast = toast;
            this.wrapperEl = wrapper;
            this.activeQueueRunner = null;

            const isLinkedInJobs = typeof window !== 'undefined' && /linkedin\.com\/jobs/i.test(window.location?.href || '');
            if (!isLinkedInJobs) {
                if (queueApplyBtn) {
                    queueApplyBtn.style.display = 'none';
                    queueApplyBtn.dataset.hiddenOutsideLinkedIn = 'true';
                }
                if (queueFilterToggleBtn) {
                    queueFilterToggleBtn.style.display = 'none';
                    queueFilterToggleBtn.dataset.hiddenOutsideLinkedIn = 'true';
                }
            }
            if (queueFilterToggleBtn && typeof chrome !== 'undefined' && chrome.storage?.local) {
                try {
                    chrome.storage.local.get(['linkedinQueueSettings'], (res) => {
                        const src = res?.linkedinQueueSettings?.filterSource === 'custom' ? 'Custom' : 'Page';
                        queueFilterToggleBtn.textContent = `Filters: ${src}`;
                    });
                } catch (e) { }
            }

            // Smooth Dragging (works on drag handle, pill background, and minimized pill)
            let isDragging = false;
            let didMove = false;
            let startX = 0, startY = 0, origLeft = 0, origTop = 0;

            const onPointerDown = (e) => {
                if (e.button !== 0) return;
                // Don't start drag from control buttons unless it's the drag handle or minimized pill
                if (e.target.closest('button') && !e.target.closest('.drag-handle')) return;
                const rect = container.getBoundingClientRect();
                isDragging = true;
                didMove = false;
                startX = e.clientX;
                startY = e.clientY;
                origLeft = rect.left;
                origTop = rect.top;
                container.style.right = 'auto';
                container.style.bottom = 'auto';
                container.style.left = `${origLeft}px`;
                container.style.top = `${origTop}px`;
                e.preventDefault();
            };

            const onPointerMove = (e) => {
                if (!isDragging) return;
                const dx = e.clientX - startX;
                const dy = e.clientY - startY;
                if (Math.abs(dx) > 4 || Math.abs(dy) > 4) didMove = true;
                const rect = container.getBoundingClientRect();
                const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
                const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
                const nextLeft = Math.min(maxLeft, Math.max(8, origLeft + dx));
                const nextTop = Math.min(maxTop, Math.max(8, origTop + dy));
                container.style.left = `${nextLeft}px`;
                container.style.top = `${nextTop}px`;
            };

            const onPointerUp = () => {
                isDragging = false;
            };

            wrapper.addEventListener('pointerdown', onPointerDown);
            minPill.addEventListener('pointerdown', onPointerDown);
            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            this._teardownCleanups.push(() => {
                try { window.removeEventListener('pointermove', onPointerMove); } catch (e) { }
                try { window.removeEventListener('pointerup', onPointerUp); } catch (e) { }
            });

            // Attach event listeners
            agentBtn.addEventListener('click', () => {
                if (didMove) return;
                if (this.agentState === 'running') {
                    this.stopAutonomousAgent();
                } else {
                    // Synchronously request Chrome Side Panel open while user-gesture token is active
                    this._safeSendRuntime({ type: 'OPEN_SIDE_PANEL' });
                    this.performAutofill(toast, agentBtn, wrapper, 'autonomous');
                }
            });
            if (agentPauseBtn) {
                agentPauseBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const orch = (typeof window !== 'undefined' && window.__autonomousAgentOrchestratorInstance)
                        || this.activeOrchestrator?.autonomousOrchestrator
                        || this.activeOrchestrator;
                    const pausedNow = Boolean(orch && (orch.state === 'PAUSED_MANUAL' || orch.state === 'PAUSED_WAITING_FOR_USER' || orch.state === 'PAUSED_NEEDS_ATTENTION' || orch.isPaused));
                    if (orch) {
                        if (pausedNow) orch.resume?.();
                        else orch.pause?.();
                    }
                    this._safeSendRuntime({ type: pausedNow ? 'RESUME_AGENT' : 'PAUSE_AGENT' });
                });
            }
            if (agentContinueBtn) {
                agentContinueBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const orch = (typeof window !== 'undefined' && window.__autonomousAgentOrchestratorInstance)
                        || this.activeOrchestrator?.autonomousOrchestrator
                        || this.activeOrchestrator;
                    if (orch && typeof orch.continueOrSkip === 'function') {
                        orch.continueOrSkip();
                    }
                    this._safeSendRuntime({ type: 'CONTINUE_SKIP_AGENT' });
                });
            }
            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                const syncToolbarState = (detail = {}) => {
                    const st = detail.state || 'IDLE';
                    const isPausedState = Boolean(detail.status === 'PAUSED' || detail.isPaused || st === 'PAUSED_MANUAL' || st === 'PAUSED_WAITING_FOR_USER' || st === 'PAUSED_NEEDS_ATTENTION');
                    const active = Boolean((detail.isRunning || isPausedState) && st !== 'STOPPED' && st !== 'IDLE' && st !== 'COMPLETED');
                    if (active && this.agentState !== 'running') {
                        this.setRunningState(true);
                    } else if (!active && this.agentState === 'running') {
                        this.setRunningState(false);
                    }
                    if (this.agentPauseBtn) {
                        this.agentPauseBtn.style.display = active ? 'flex' : 'none';
                        this.agentPauseBtn.textContent = isPausedState ? '▶ Resume' : '⏸ Pause';
                    }
                    if (this.agentContinueBtn) {
                        this.agentContinueBtn.style.display = isPausedState ? 'flex' : 'none';
                    }
                };
                const onAgentStateEv = (ev) => syncToolbarState(ev?.detail || {});
                window.addEventListener('joborbit-agent-state', onAgentStateEv);
                this._teardownCleanups.push(() => {
                    try { window.removeEventListener('joborbit-agent-state', onAgentStateEv); } catch (e) { }
                });
                try {
                    if (typeof chrome !== 'undefined' && chrome.runtime?.id && chrome.storage?.session?.onChanged) {
                        const onSessChange = (changes) => {
                            if (!this._isDestroyed && changes?.jobOrbitAgentState?.newValue) {
                                syncToolbarState(changes.jobOrbitAgentState.newValue);
                            }
                        };
                        chrome.storage.session.onChanged.addListener(onSessChange);
                        this._teardownCleanups.push(() => {
                            try { chrome.storage?.session?.onChanged?.removeListener?.(onSessChange); } catch (e) { }
                        });
                    }
                } catch (e) { }
            }
            instantBtn.addEventListener('click', () => {
                if (didMove) return;
                this.performAutofill(toast, instantBtn, wrapper, 'simple');
            });
            if (queueFilterToggleBtn) {
                queueFilterToggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (didMove) return;
                    const currentlyCustom = /Custom/i.test(queueFilterToggleBtn.textContent || '');
                    const nextSource = currentlyCustom ? 'page' : 'custom';
                    queueFilterToggleBtn.textContent = `Filters: ${nextSource === 'custom' ? 'Custom' : 'Page'}`;
                    this._safeStorageGet(['linkedinQueueSettings'], (res) => {
                        const updated = Object.assign({ filterSource: 'page' }, res?.linkedinQueueSettings || {}, { filterSource: nextSource });
                        this._safeStorageSet({ linkedinQueueSettings: updated });
                    });
                    this.showToast(toast, `LinkedIn Queue: Using ${nextSource === 'custom' ? 'Custom Filters' : 'Active Page Filters'}`, 'info');
                });
            }
            if (queueApplyBtn) {
                queueApplyBtn.addEventListener('click', () => {
                    if (didMove) return;
                    this.startLinkedInQueue();
                });
            }
            if (queuePauseBtn) {
                queuePauseBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.togglePauseLinkedInQueue();
                });
            }
            if (queueStopBtn) {
                queueStopBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.stopLinkedInQueue();
                });
            }
            minimizeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                wrapper.classList.add('is-minimized');
                minPill.classList.add('is-visible');
            });
            minPill.addEventListener('click', (e) => {
                if (didMove) return;
                e.stopPropagation();
                minPill.classList.remove('is-visible');
                wrapper.classList.remove('is-minimized');
            });
            closeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.hideButton();
            });

            console.log('[UnifiedButton] Button injected successfully');
        } catch (error) {
            console.error('[UnifiedButton] Error injecting button:', error);
        }
    }

    /**
     * Switch button appearance between Idle (Run Agent) and Running (Stop Agent)
     */
    setRunningState(isRunning) {
        this.agentState = isRunning ? 'running' : 'idle';
        if (!this.agentBtn && this.buttonId) {
            const host = document.getElementById(this.buttonId);
            if (host && host.shadowRoot) {
                this.agentBtn = host.shadowRoot.querySelector('#run-agent-btn');
                this.instantBtn = host.shadowRoot.querySelector('#instant-fill-btn');
                this.toast = host.shadowRoot.querySelector('.toast-notification');
                this.wrapperEl = host.shadowRoot.querySelector('.button-wrapper');
            }
        }

        if (!this.agentBtn) return;

        const iconSpan = this.agentBtn.querySelector('.btn-icon');
        const textSpan = this.agentBtn.querySelector('.btn-text');

        if (isRunning) {
            this.agentBtn.classList.remove('agent-btn', 'loading', 'success', 'error');
            this.agentBtn.classList.add('stop-btn');
            this.agentBtn.title = 'Stop Autonomous AI Agent';
            if (iconSpan) {
                iconSpan.textContent = '⏹';
                iconSpan.classList.remove('spinner');
            }
            if (textSpan) textSpan.textContent = 'Stop Agent';
            if (this.agentPauseBtn) {
                this.agentPauseBtn.style.display = 'flex';
                this.agentPauseBtn.textContent = '⏸ Pause';
            }
            if (this.agentContinueBtn) this.agentContinueBtn.style.display = 'none';
            if (this.instantBtn) this.instantBtn.style.display = 'none';
        } else {
            this.isProcessing = false;
            this.agentBtn.classList.remove('stop-btn', 'loading', 'success', 'error');
            this.agentBtn.classList.add('agent-btn');
            this.agentBtn.title = 'Run Autonomous AI Agent with Visual Virtual Cursor';
            if (iconSpan) {
                iconSpan.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2L14.5 9.5L22 12L14.5 14.5L12 22L9.5 14.5L2 12L9.5 9.5L12 2Z"/></svg>`;
                iconSpan.classList.remove('spinner');
            }
            if (textSpan) textSpan.textContent = 'Run Agent';
            if (this.agentPauseBtn) this.agentPauseBtn.style.display = 'none';
            if (this.agentContinueBtn) this.agentContinueBtn.style.display = 'none';
            if (this.instantBtn) {
                this.instantBtn.style.display = 'flex';
                this.instantBtn.classList.remove('loading');
                const instIcon = this.instantBtn.querySelector('.btn-icon');
                const instText = this.instantBtn.querySelector('.btn-text');
                if (instIcon) {
                    instIcon.textContent = '⚡';
                    instIcon.classList.remove('spinner');
                }
                if (instText) instText.textContent = 'Instant';
            }
        }
    }

    /**
     * Stop Autonomous Agent immediately and reset UI
     */
    stopAutonomousAgent() {
        console.log('[UnifiedButton] ⏹ Stopping autonomous agent on user request...');
        if (this.activeOrchestrator && typeof this.activeOrchestrator.stop === 'function') {
            this.activeOrchestrator.stop(true);
            this.activeOrchestrator = null;
        }
        if (typeof window !== 'undefined' && window.__autonomousAgentOrchestratorInstance && typeof window.__autonomousAgentOrchestratorInstance.stop === 'function') {
            window.__autonomousAgentOrchestratorInstance.stop(true);
            window.__autonomousAgentOrchestratorInstance = null;
        }

        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove(['autonomousAgentSession']);
        }
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({ type: 'AGENT_SESSION_STOP' }).catch(() => { });
        }

        this.setRunningState(false);
        if (this.toast) {
            this.showToast(this.toast, '⏹ Agent stopped', 'info');
        }
    }

    /**
     * Launch the Filter-Aware LinkedIn Easy Apply Auto-Queue directly from the floating toolbar.
     */
    async startLinkedInQueue() {
        const RunnerClass = (typeof window !== 'undefined' && window.LinkedInJobQueueRunner) ||
            (typeof LinkedInJobQueueRunner !== 'undefined' ? LinkedInJobQueueRunner : null);
        if (!RunnerClass) {
            if (this.toast) this.showToast(this.toast, 'Queue runner unavailable. Reload tab.', 'error');
            return;
        }
        if (this.activeQueueRunner && (this.activeQueueRunner.state === 'running' || this.activeQueueRunner.state === 'paused' || this.activeQueueRunner.state === 'paused_input')) {
            return;
        }

        const storageData = await new Promise((resolve) => {
            if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                chrome.storage.local.get(['linkedinQueueSettings', 'autofillProfile', 'userProfile', 'profile'], resolve);
            } else {
                resolve({});
            }
        });
        const profile = storageData?.autofillProfile || storageData?.userProfile || storageData?.profile || {};
        const queueSettings = storageData?.linkedinQueueSettings || {};

        const runner = new RunnerClass({
            onStatusChange: (payload) => this.updateQueueProgress(payload)
        });
        this.activeQueueRunner = runner;
        if (typeof window !== 'undefined') window.__linkedInJobQueueRunnerInstance = runner;

        this.updateQueueProgress({ state: 'running', applied: 0, maxApplications: queueSettings.maxApplicationsPerSession || 15, statusText: 'Queue: Starting...' });
        const result = await runner.run({ ...queueSettings, profile });
        if (result?.status === 'completed') {
            if (this.toast) this.showToast(this.toast, `✅ Queue done: ${result.applied} applied, ${result.skipped} skipped`, 'success');
        }
    }

    togglePauseLinkedInQueue() {
        const runner = this.activeQueueRunner || (typeof window !== 'undefined' ? window.__linkedInJobQueueRunnerInstance : null);
        if (!runner) return;
        if (runner.isPaused) {
            runner.resume();
        } else {
            runner.pause('Paused: User requested pause');
        }
    }

    stopLinkedInQueue() {
        const runner = this.activeQueueRunner || (typeof window !== 'undefined' ? window.__linkedInJobQueueRunnerInstance : null);
        if (runner && typeof runner.stop === 'function') {
            runner.stop();
        }
        this.activeQueueRunner = null;
        this.updateQueueProgress({ state: 'stopped', statusText: 'Stopped' });
        if (this.toast) this.showToast(this.toast, '⏹ Auto-Apply Queue stopped', 'info');
    }

    updateQueueProgress(payload = {}) {
        const state = payload.state || 'idle';
        const isActive = state === 'running' || state === 'paused' || state === 'paused_input';

        if (this.queueApplyBtn) this.queueApplyBtn.style.display = isActive ? 'none' : (this.queueApplyBtn.dataset?.hiddenOutsideLinkedIn ? 'none' : 'flex');
        if (this.queueFilterToggleBtn) this.queueFilterToggleBtn.style.display = isActive ? 'none' : (this.queueFilterToggleBtn.dataset?.hiddenOutsideLinkedIn ? 'none' : 'inline-flex');
        if (this.queuePauseBtn) {
            this.queuePauseBtn.style.display = isActive ? 'flex' : 'none';
            this.queuePauseBtn.textContent = (state === 'paused' || state === 'paused_input') ? '▶ Resume' : '⏸ Pause';
        }
        if (this.queueStopBtn) this.queueStopBtn.style.display = isActive ? 'flex' : 'none';

        if (this.queueStatusPill) {
            const msg = payload.statusText || `Queue: ${payload.applied ?? 0}/${payload.maxApplications ?? 15} applied`;
            this.queueStatusPill.textContent = msg;
            this.queueStatusPill.classList.remove('is-paused', 'is-alert');
            if (isActive || state === 'security_halt' || state === 'completed') {
                this.queueStatusPill.classList.add('is-visible');
            } else {
                this.queueStatusPill.classList.remove('is-visible');
            }
            if (state === 'paused' || state === 'paused_input') this.queueStatusPill.classList.add('is-paused');
            if (state === 'security_halt' || state === 'error') this.queueStatusPill.classList.add('is-alert');
        }
    }

    /**
     * Check if an active agent session exists from a previous page navigation or redirect, and auto-resume
     */
    checkAndResumeSession() {
        try {
            if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
            chrome.storage.local.get(['autonomousAgentSession'], (result) => {
                const session = result.autonomousAgentSession;
                if (session && session.isActive) {
                    const age = Date.now() - (session.timestamp || 0);
                    // Check if session is fresh (within 3 minutes)
                    if (age < 180000) {
                        console.log(`[UnifiedButton] 🔄 Active session found across page navigation! Age: ${Math.round(age / 1000)}s. Resuming agent...`);
                        this.setRunningState(true);
                        setTimeout(() => {
                            if (this.agentState === 'running') {
                                this.performAutofill(this.toast, this.agentBtn, this.wrapperEl, 'autonomous', { resumeSession: true, session });
                            }
                        }, 1200);
                    } else {
                        console.log('[UnifiedButton] Stale agent session detected (> 3m). Resetting session...');
                        chrome.storage.local.set({ autonomousAgentSession: { isActive: false } });
                    }
                }
            });
        } catch (e) {
            console.warn('[UnifiedButton] Error checking agent session:', e);
        }
    }

    /**
     * Resume session triggered from background worker or runtime message
     */
    resumeSession(session) {
        console.log('[UnifiedButton] 🚀 Explicit resumeSession signal received');
        this.setRunningState(true);
        setTimeout(() => {
            this.performAutofill(this.toast, this.agentBtn, this.wrapperEl, 'autonomous', { resumeSession: true, session });
        }, 500);
    }

    /**
     * Listen for storage changes to sync button state across tabs
     */
    setupStorageListeners() {
        try {
            if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.storage || !chrome.storage.onChanged) return;
            const onChanged = (changes, area) => {
                if (this._isDestroyed) return;
                if (area === 'local' && changes.autonomousAgentSession) {
                    const newVal = changes.autonomousAgentSession.newValue;
                    if (newVal && newVal.isActive === false && this.agentState === 'running') {
                        console.log('[UnifiedButton] ⏹ Agent session deactivated. Reverting button UI to idle.');
                        this.setRunningState(false);
                    }
                }
            };
            chrome.storage.onChanged.addListener(onChanged);
            this._teardownCleanups.push(() => {
                try { chrome.storage?.onChanged?.removeListener?.(onChanged); } catch (e) { }
            });
        } catch (e) { }
    }

    /**
     * Perform autofill action - DIRECT ORCHESTRATOR CALL + SUBFRAME BROADCAST
     */
    performAutofill(toastEl, btnEl, wrapperEl, mode = 'autonomous', customOptions = {}) {
        if (this._isDestroyed) return;
        if (this.isProcessing && !customOptions.resumeSession) {
            console.log('[UnifiedButton] ⏳ Autofill already in progress, ignoring duplicate call');
            return;
        }
        this.isProcessing = true;

        const capturedTarget = (mode === 'simple' || mode === 'instant')
            ? (customOptions.targetElement || (this.isUsableFocusedField(this.lastFocusedField) ? this.lastFocusedField : null))
            : null;

        console.log(`[UnifiedButton] 🚀 Starting autofill process in ${mode} mode...${capturedTarget ? ' (targeted field selected)' : ''}`);

        if (mode === 'autonomous') {
            this.setRunningState(true);
        } else {
            // Show simple loading state for instant mode
            if (btnEl) {
                btnEl.classList.add('loading');
                const textSpan = btnEl.querySelector('.btn-text');
                if (textSpan) textSpan.textContent = 'Filling...';
                const iconSpan = btnEl.querySelector('.btn-icon');
                if (iconSpan) {
                    iconSpan.textContent = '⏳';
                    iconSpan.classList.add('spinner');
                }
            }
        }

        try {
            // Get profile from storage safely via ExtensionBridge (handles context invalidation gracefully)
            this._safeStorageGet(['autofillProfile', 'userProfile', 'user_profile', 'profile', 'candidate_profile', 'activePersona'], (result) => {
                if (this._isDestroyed) return;
                const profile = result.activePersona || result.autofillProfile || result.userProfile || result.user_profile || result.profile || result.candidate_profile || {};

                console.log('[UnifiedButton] 📦 Profile:', profile ? `present (${Object.keys(profile).length} keys)` : 'EMPTY');

                // Coordinate subframes (Greenhouse, Lever, Workday, SmartRecruiters, Zoho iframes) when triggered from top frame
                if (typeof window !== 'undefined' && window.self === window.top && !customOptions.skipIframeBroadcast && !capturedTarget) {
                    this._safeSendRuntime({
                        type: 'BROADCAST_FILL_FRAMES',
                        excludeTopFrame: true,
                        mode,
                        profile
                    });
                }

                // Call AutofillOrchestrator directly - no messaging!
                console.log(`[UnifiedButton] 🚀 Calling AutofillOrchestrator in ${mode} mode...`);

                try {
                    const OrchClass = (typeof window !== 'undefined' && window.AutofillOrchestrator) || (typeof AutofillOrchestrator !== 'undefined' ? AutofillOrchestrator : null);
                    if (!OrchClass) {
                        throw new Error('AutofillOrchestrator not available. Please reload the webpage (Ctrl+R / Cmd+R).');
                    }

                    const orchestrator = new OrchClass();
                    this.activeOrchestrator = orchestrator;

                    const startOptions = Object.assign({ profile, mode, targetElement: capturedTarget }, customOptions);
                    orchestrator.start(startOptions).then(result => {
                        console.log('[UnifiedButton] ✅ Autofill done:', result);

                        const filledCount = (result && result.data) ? (result.data.filled || 0) : ((result && result.stats) ? result.stats.filled : 0);

                        if (filledCount > 0) {
                            this.showToast(toastEl, `✅ Filled ${filledCount} field${filledCount !== 1 ? 's' : ''}!`, 'success');
                        } else {
                            this.showToast(toastEl, mode === 'simple' ? 'No empty matching fields' : 'Scan complete', 'info');
                        }

                        this.isProcessing = false;
                        this.setRunningState(false);
                    }).catch(error => {
                        console.error('[UnifiedButton] ❌ Orchestrator error:', error.message);
                        this.showToast(toastEl, 'Autofill failed: ' + error.message, 'error');
                        this.isProcessing = false;
                        this.setRunningState(false);
                    });

                } catch (error) {
                    console.error('[UnifiedButton] ❌ Error:', error.message);
                    this.showToast(toastEl, 'Error: ' + error.message, 'error');
                    this.setRunningState(false);
                }
            });
        } catch (error) {
            console.error('[UnifiedButton] ❌ Outer error:', error.message);
            this.showToast(toastEl, 'Error: ' + error.message, 'error');
            this.setRunningState(false);
        }
    }

    /**
     * Show toast notification
     */
    showToast(toastEl, message, type = 'info') {
        toastEl.textContent = message;
        toastEl.classList.add('show');

        setTimeout(() => {
            toastEl.classList.remove('show');
        }, 3000);
    }

    /**
     * Start monitoring for button presence
     */
    startMonitoring() {
        this.monitorIntervalId = setInterval(() => {
            if (this._isDestroyed) {
                this.stopMonitoring();
                return;
            }
            if (typeof window !== 'undefined' && window.jobOrbitBridge && !window.jobOrbitBridge.isContextValid()) {
                this.destroy();
                return;
            }
            const button = document.getElementById(this.buttonId);
            if (!button) {
                console.log('[UnifiedButton] Button missing, re-injecting...');
                this.injectButton();
            }
        }, this.checkInterval);
    }

    /**
     * Stop monitoring
     */
    stopMonitoring() {
        if (this.monitorIntervalId) {
            clearInterval(this.monitorIntervalId);
            this.monitorIntervalId = null;
        }
    }

    /**
     * Show button
     */
    show() {
        const button = document.getElementById(this.buttonId);
        if (button) {
            button.classList.remove('hidden');
        }
        this._safeStorageSet({ autofillButtonHidden: false });
        console.log('[UnifiedButton] Button shown');
    }

    /**
     * Hide button temporarily
     */
    hideButton() {
        const button = document.getElementById(this.buttonId);
        if (button) {
            button.classList.add('hidden');
        }
        console.log('[UnifiedButton] Button hidden');
    }

    /**
     * Remove button completely
     */
    remove() {
        const button = document.getElementById(this.buttonId);
        if (button) {
            button.remove();
        }
        this.stopMonitoring();
        console.log('[UnifiedButton] Button removed');
    }

    /**
     * Load user preferences
     */
    async loadPreferences() {
        return new Promise((resolve) => {
            this._safeStorageGet(['autofillButtonHidden'], () => {
                resolve();
            });
        });
    }

    /**
     * Detect if we're on an application form
     */
    static isApplicationForm() {
        const inputs = document.querySelectorAll('input, select, textarea, [role="textbox"]');
        return inputs.length > 0;
    }
};

console.log('[FloatingButtonManager] ✅ UnifiedAutofillButton class defined on window');
console.log('[FloatingButtonManager] typeof window.UnifiedAutofillButton:', typeof window.UnifiedAutofillButton);

if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.UnifiedAutofillButton;
}
