/**
 * ExtensionBridge
 * Safe runtime/storage communication wrapper and orphan script lifecycle manager.
 * - Eliminates uncaught "Extension context invalidated" errors when the extension reloads
 * - Cleanly tears down prior orphaned content scripts via 'ats-agent-orphan-teardown'
 * - Tracks intervals, MutationObservers, listeners, and UI hosts for zero-leak replacement
 */
(function (globalScope) {
    const TEARDOWN_EVENT = 'ats-agent-orphan-teardown';
    const generationId = `gen_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    // 1. Signal any previous/orphaned script instances in this frame to tear down BEFORE registering new ones
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
            window.dispatchEvent(new CustomEvent(TEARDOWN_EVENT, {
                detail: { generationId, reason: 'new_injection' }
            }));
        } catch (e) {}
    }

    class ExtensionBridge {
        constructor(genId) {
            this.generationId = genId;
            this.isTornDown = false;
            this.hasShownInvalidToast = false;
            this._cleanups = [];
            this._intervals = new Set();
            this._timeouts = new Set();
            this._observers = new Set();
            this._listeners = [];

            if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
                this._onTeardown = (ev) => {
                    const incomingGen = ev?.detail?.generationId;
                    if (incomingGen && incomingGen === this.generationId) return;
                    this.teardown(ev?.detail?.reason || 'orphan_replaced');
                };
                window.addEventListener(TEARDOWN_EVENT, this._onTeardown);
            }
        }

        /**
         * Safely verify whether this content script's chrome.runtime context is still live.
         */
        isContextValid() {
            if (this.isTornDown) return false;
            try {
                if (typeof chrome === 'undefined' || !chrome.runtime) return false;
                return Boolean(chrome.runtime.id);
            } catch (e) {
                return false;
            }
        }

        _isInvalidationError(errOrMsg) {
            const msg = typeof errOrMsg === 'string'
                ? errOrMsg
                : String(errOrMsg?.message || errOrMsg || '');
            return /extension context invalidated|context invalidated|receiving end does not exist|message port closed/i.test(msg);
        }

        /**
         * Show a non-intrusive toast in the top frame when the extension context is invalidated.
         */
        showReconnectToast(text = 'Extension updated — reconnecting...') {
            if (this.hasShownInvalidToast) return;
            this.hasShownInvalidToast = true;
            try {
                if (typeof window === 'undefined' || window.self !== window.top) return;
                if (typeof document === 'undefined' || !document.body) return;
                const existing = document.getElementById?.('job-orbit-reconnect-toast');
                if (existing) existing.remove?.();

                const toast = document.createElement('div');
                toast.id = 'job-orbit-reconnect-toast';
                toast.textContent = text;
                if (toast.style) {
                    toast.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#1F1E1D;color:#FAF9F5;padding:10px 18px;border-radius:999px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:13px;font-weight:500;z-index:2147483647;box-shadow:0 8px 24px rgba(0,0,0,0.22);border:1px solid rgba(217,119,87,0.55);pointer-events:none;';
                }
                document.body.appendChild?.(toast);
                setTimeout(() => {
                    try { toast.remove?.(); } catch (e) {}
                }, 3500);
            } catch (e) {}
        }

        registerCleanup(fn) {
            if (typeof fn === 'function') this._cleanups.push(fn);
        }

        registerInterval(id) {
            if (id !== undefined && id !== null) this._intervals.add(id);
            return id;
        }

        registerTimeout(id) {
            if (id !== undefined && id !== null) this._timeouts.add(id);
            return id;
        }

        registerObserver(obs) {
            if (obs && typeof obs.disconnect === 'function') this._observers.add(obs);
            return obs;
        }

        registerListener(target, eventName, handler, options) {
            if (target && typeof target.addEventListener === 'function' && typeof handler === 'function') {
                target.addEventListener(eventName, handler, options);
                this._listeners.push({ target, eventName, handler, options });
            }
        }

        /**
         * Cleanly release all UI hosts, timers, observers, and event listeners for this generation.
         */
        teardown(reason = 'manual') {
            if (this.isTornDown) return;
            this.isTornDown = true;

            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function' && this._onTeardown) {
                try { window.removeEventListener(TEARDOWN_EVENT, this._onTeardown); } catch (e) {}
            }

            for (const id of this._intervals) {
                try { clearInterval(id); } catch (e) {}
            }
            this._intervals.clear();

            for (const id of this._timeouts) {
                try { clearTimeout(id); } catch (e) {}
            }
            this._timeouts.clear();

            for (const obs of this._observers) {
                try { obs.disconnect(); } catch (e) {}
            }
            this._observers.clear();

            for (const l of this._listeners) {
                try { l.target.removeEventListener?.(l.eventName, l.handler, l.options); } catch (e) {}
            }
            this._listeners = [];

            for (const fn of this._cleanups) {
                try { fn(reason); } catch (e) {}
            }
            this._cleanups = [];

            if (typeof document !== 'undefined') {
                try { document.getElementById?.('ats-unified-autofill-button')?.remove?.(); } catch (e) {}
                try { document.getElementById?.('ats-agent-ghost-overlay')?.remove?.(); } catch (e) {}
                try {
                    const cursors = document.querySelectorAll?.('[data-agent-virtual-cursor]') || [];
                    Array.from(cursors).forEach(el => { try { el.remove?.(); } catch (e) {} });
                } catch (e) {}
            }

            if (typeof window !== 'undefined') {
                if (window.__jobOrbitBridgeGenerationId === this.generationId) {
                    window.resumeFixerScriptInjected = false;
                    window.__autofillButtonInitialized = false;
                    window.__unifiedAutofillButtonInstance = null;
                }
            }
        }

        _handleInvalidation(reasonText = '') {
            const wasInvalidated = /context invalidated/i.test(String(reasonText || '')) || !this.isContextValid();
            if (wasInvalidated && !this.isTornDown) {
                this.showReconnectToast('Extension updated — reconnecting...');
                this.teardown('context_invalidated');
            }
        }

        safeSendMessage(message, callback) {
            if (!this.isContextValid()) {
                this._handleInvalidation('Extension context invalidated');
                if (typeof callback === 'function') {
                    try { callback({ success: false, contextInvalidated: true, error: 'Extension context invalidated' }); } catch (e) {}
                }
                return false;
            }
            try {
                chrome.runtime.sendMessage(message, (response) => {
                    try {
                        const lastErr = chrome.runtime?.lastError;
                        if (lastErr) {
                            const msg = lastErr.message || 'Runtime message failed';
                            if (/context invalidated/i.test(msg)) {
                                this._handleInvalidation(msg);
                            }
                            if (typeof callback === 'function') {
                                callback({ success: false, contextInvalidated: /context invalidated/i.test(msg), error: msg });
                            }
                            return;
                        }
                        if (typeof callback === 'function') {
                            callback(response);
                        }
                    } catch (cbErr) {
                        if (this._isInvalidationError(cbErr)) this._handleInvalidation(cbErr.message);
                    }
                });
                return true;
            } catch (err) {
                if (this._isInvalidationError(err)) {
                    this._handleInvalidation(err.message);
                }
                if (typeof callback === 'function') {
                    try { callback({ success: false, contextInvalidated: true, error: err?.message || 'Extension context invalidated' }); } catch (e) {}
                }
                return false;
            }
        }

        sendMessageAsync(message) {
            return new Promise((resolve) => {
                this.safeSendMessage(message, (res) => resolve(res || { success: false }));
            });
        }

        safeStorageGet(keys, callback) {
            if (!this.isContextValid() || typeof chrome === 'undefined' || !chrome.storage?.local?.get) {
                if (!this.isContextValid()) this._handleInvalidation('Extension context invalidated');
                if (typeof callback === 'function') {
                    try { callback({}); } catch (e) {}
                }
                return false;
            }
            try {
                chrome.storage.local.get(keys, (res) => {
                    try {
                        const lastErr = chrome.runtime?.lastError;
                        if (lastErr) {
                            if (/context invalidated/i.test(lastErr.message || '')) {
                                this._handleInvalidation(lastErr.message);
                            }
                            if (typeof callback === 'function') callback({});
                            return;
                        }
                        if (typeof callback === 'function') callback(res || {});
                    } catch (e) {
                        if (this._isInvalidationError(e)) this._handleInvalidation(e.message);
                        if (typeof callback === 'function') callback({});
                    }
                });
                return true;
            } catch (err) {
                if (this._isInvalidationError(err)) this._handleInvalidation(err.message);
                if (typeof callback === 'function') {
                    try { callback({}); } catch (e) {}
                }
                return false;
            }
        }

        storageGetAsync(keys) {
            return new Promise((resolve) => {
                this.safeStorageGet(keys, (res) => resolve(res || {}));
            });
        }

        safeStorageSet(data, callback) {
            if (!this.isContextValid() || typeof chrome === 'undefined' || !chrome.storage?.local?.set) {
                if (!this.isContextValid()) this._handleInvalidation('Extension context invalidated');
                if (typeof callback === 'function') {
                    try { callback(false); } catch (e) {}
                }
                return false;
            }
            try {
                chrome.storage.local.set(data, () => {
                    try {
                        const lastErr = chrome.runtime?.lastError;
                        if (lastErr) {
                            if (/context invalidated/i.test(lastErr.message || '')) {
                                this._handleInvalidation(lastErr.message);
                            }
                            if (typeof callback === 'function') callback(false);
                            return;
                        }
                        if (typeof callback === 'function') callback(true);
                    } catch (e) {
                        if (this._isInvalidationError(e)) this._handleInvalidation(e.message);
                        if (typeof callback === 'function') callback(false);
                    }
                });
                return true;
            } catch (err) {
                if (this._isInvalidationError(err)) this._handleInvalidation(err.message);
                if (typeof callback === 'function') {
                    try { callback(false); } catch (e) {}
                }
                return false;
            }
        }

        storageSetAsync(data) {
            return new Promise((resolve) => {
                this.safeStorageSet(data, (ok) => resolve(Boolean(ok)));
            });
        }
    }

    const bridgeInstance = new ExtensionBridge(generationId);
    if (typeof window !== 'undefined') {
        window.__jobOrbitBridgeGenerationId = generationId;
        window.JobOrbitExtensionBridge = ExtensionBridge;
        window.jobOrbitBridge = bridgeInstance;
    }
    if (globalScope) {
        globalScope.JobOrbitExtensionBridge = ExtensionBridge;
        globalScope.jobOrbitBridge = bridgeInstance;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { ExtensionBridge, bridgeInstance, TEARDOWN_EVENT };
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
