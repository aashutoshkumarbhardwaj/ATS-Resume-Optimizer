/**
 * ExecutionGateController
 * Shared interruptible execution gate for pause / resume / stop state transitions
 * across AutonomousAgentOrchestrator, LinkedInEasyApplyAgent, LinkedInJobQueueRunner,
 * UniversalActionExecutor, VirtualCursorEngine, and HumanBehaviorSimulator.
 */

(function initExecutionGateController(globalScope) {
    'use strict';

    class AgentStoppedError extends Error {
        constructor(message = 'Agent execution stopped by user') {
            super(message);
            this.name = 'AgentStoppedError';
            this.isAgentStopped = true;
        }
    }

    const VALID_STATES = new Set(['IDLE', 'RUNNING', 'PAUSED', 'STOPPED']);
    const USER_SCROLL_COOLDOWN_MS = 2500;
    const SCROLLBAR_EDGE_PX = 24;

    class ExecutionGateController {
        constructor(options = {}) {
            this.status = VALID_STATES.has(options.initialStatus) ? options.initialStatus : 'IDLE';
            this.reason = options.reason || '';
            this.waitingForUser = false;
            this.lastUserScrollAt = 0;
            this._listeners = new Set();
            this._resumeWaiters = [];
            this._sleepEntries = new Set();
            ExecutionGateController.initUserScrollTracker();
        }

        static initUserScrollTracker() {
            const win = typeof window !== 'undefined' ? window : globalScope;
            if (!win || typeof win.addEventListener !== 'function') return;
            if (win.__jobOrbitUserScrollBound) return;
            win.__jobOrbitUserScrollBound = true;

            const markScroll = () => {
                const now = Date.now();
                win.__jobOrbitLastUserScrollAt = now;
                if (win.__jobOrbitExecutionGate) {
                    win.__jobOrbitExecutionGate.lastUserScrollAt = now;
                }
            };
            const onPointerDown = (e) => {
                if (!e || typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
                const iw = typeof win.innerWidth === 'number' ? win.innerWidth : 1280;
                const ih = typeof win.innerHeight === 'number' ? win.innerHeight : 800;
                if ((iw - e.clientX) <= SCROLLBAR_EDGE_PX || (ih - e.clientY) <= SCROLLBAR_EDGE_PX) {
                    markScroll();
                }
            };

            try {
                win.addEventListener('wheel', markScroll, { passive: true, capture: true });
                win.addEventListener('touchstart', markScroll, { passive: true, capture: true });
                win.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
                win.addEventListener('ats-agent-orphan-teardown', () => {
                    try { win.removeEventListener('wheel', markScroll, { capture: true }); } catch (_) {}
                    try { win.removeEventListener('touchstart', markScroll, { capture: true }); } catch (_) {}
                    try { win.removeEventListener('pointerdown', onPointerDown, { capture: true }); } catch (_) {}
                    win.__jobOrbitUserScrollBound = false;
                }, { once: true, passive: true });
            } catch (_) {}
        }

        recordUserScroll(ts = Date.now()) {
            this.lastUserScrollAt = ts;
            const win = typeof window !== 'undefined' ? window : globalScope;
            if (win) win.__jobOrbitLastUserScrollAt = ts;
        }

        canProgrammaticScroll() {
            if (this.status !== 'RUNNING') return false;
            const win = typeof window !== 'undefined' ? window : globalScope;
            const lastAt = Math.max(this.lastUserScrollAt || 0, (win && win.__jobOrbitLastUserScrollAt) || 0);
            if (lastAt > 0 && (Date.now() - lastAt) < USER_SCROLL_COOLDOWN_MS) {
                return false;
            }
            return true;
        }

        safeScrollIntoView(el, opts = {}) {
            ExecutionGateController.initUserScrollTracker();
            if (!this.canProgrammaticScroll()) return false;
            if (!el || typeof el.getBoundingClientRect !== 'function') return false;

            const rect = el.getBoundingClientRect();
            const vh = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 800;
            const top = typeof rect.top === 'number' ? rect.top : 0;
            const bottom = typeof rect.bottom === 'number' ? rect.bottom : (top + (rect.height || 0));
            const topPad = Number.isFinite(opts.topPad) ? opts.topPad : 64;
            const bottomPad = Number.isFinite(opts.bottomPad) ? opts.bottomPad : 64;

            if (top >= topPad && bottom <= Math.max(topPad + 20, vh - bottomPad)) {
                return false;
            }
            if (typeof el.scrollIntoView === 'function') {
                try {
                    el.scrollIntoView({
                        behavior: opts.behavior || 'smooth',
                        block: 'nearest',
                        inline: 'nearest'
                    });
                    return true;
                } catch (_) {}
            }
            return false;
        }

        safeWindowScrollBy(deltaY, opts = {}) {
            ExecutionGateController.initUserScrollTracker();
            if (!this.canProgrammaticScroll()) return false;
            if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') {
                try {
                    window.scrollBy({ top: Number(deltaY) || 0, behavior: opts.behavior || 'smooth' });
                    return true;
                } catch (_) {}
            }
            return false;
        }

        safeScrollContainer(container, fnOrOpts = null) {
            ExecutionGateController.initUserScrollTracker();
            if (!this.canProgrammaticScroll() || !container) return false;
            try {
                if (typeof fnOrOpts === 'function') {
                    fnOrOpts(container);
                    return true;
                }
                if (fnOrOpts && typeof fnOrOpts.top === 'number') {
                    if (fnOrOpts.by && typeof container.scrollBy === 'function') {
                        container.scrollBy({ top: fnOrOpts.top, behavior: fnOrOpts.behavior || 'smooth' });
                    } else if (typeof container.scrollTo === 'function') {
                        container.scrollTo({ top: fnOrOpts.top, behavior: fnOrOpts.behavior || 'smooth' });
                    } else if ('scrollTop' in container) {
                        container.scrollTop = fnOrOpts.by ? (container.scrollTop + fnOrOpts.top) : fnOrOpts.top;
                    }
                    return true;
                }
            } catch (_) {}
            return false;
        }

        static safeScrollIntoView(el, opts = {}) {
            return ExecutionGateController.getShared().safeScrollIntoView(el, opts);
        }

        static dismissExpandedWorkdayListboxes() {
            if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return false;
            try {
                const expandedTriggers = Array.from(document.querySelectorAll('[aria-haspopup="listbox"][aria-expanded="true"], [role="combobox"][aria-expanded="true"]') || []);
                const openListboxes = Array.from(document.querySelectorAll('[role="listbox"]:not([aria-hidden="true"])') || []);
                if (expandedTriggers.length === 0 && openListboxes.length === 0) return false;
                const dispatchEsc = (target) => {
                    if (!target || typeof target.dispatchEvent !== 'function' || typeof KeyboardEvent === 'undefined') return;
                    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
                    target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
                };
                if (expandedTriggers[0]) dispatchEsc(expandedTriggers[0]);
                else dispatchEsc(document);
                return true;
            } catch (_) {
                return false;
            }
        }

        static getShared() {
            const target = typeof window !== 'undefined' ? window : globalScope;
            if (!target.__jobOrbitExecutionGate) {
                target.__jobOrbitExecutionGate = new ExecutionGateController();
            }
            return target.__jobOrbitExecutionGate;
        }

        static setShared(gate) {
            const target = typeof window !== 'undefined' ? window : globalScope;
            target.__jobOrbitExecutionGate = gate;
            return gate;
        }

        subscribe(listener) {
            if (typeof listener !== 'function') return () => {};
            this._listeners.add(listener);
            return () => {
                this._listeners.delete(listener);
            };
        }

        _emit(prevStatus, meta = {}) {
            const payload = {
                status: this.status,
                prevStatus,
                reason: this.reason,
                waitingForUser: this.waitingForUser,
                ...meta
            };
            for (const listener of Array.from(this._listeners)) {
                try {
                    listener(payload);
                } catch (err) {
                    console.warn('[ExecutionGateController] Listener error:', err);
                }
            }
        }

        _wakeWaiters() {
            const waiters = this._resumeWaiters.splice(0, this._resumeWaiters.length);
            for (const resolve of waiters) {
                try {
                    resolve();
                } catch (_) {
                    // ignore
                }
            }
        }

        setStatus(nextStatus, meta = {}) {
            if (!VALID_STATES.has(nextStatus)) {
                throw new Error(`Invalid ExecutionGateController state: ${nextStatus}`);
            }
            const prevStatus = this.status;
            this.status = nextStatus;
            if (typeof meta.reason === 'string') {
                this.reason = meta.reason;
            } else if (nextStatus === 'RUNNING' || nextStatus === 'IDLE') {
                this.reason = '';
            }
            if (typeof meta.waitingForUser === 'boolean') {
                this.waitingForUser = meta.waitingForUser;
            } else if (nextStatus !== 'PAUSED') {
                this.waitingForUser = false;
            }

            if (nextStatus === 'PAUSED') {
                ExecutionGateController.dismissExpandedWorkdayListboxes();
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onPause();
                }
            } else if (nextStatus === 'RUNNING') {
                this._wakeWaiters();
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onResume();
                }
            } else if (nextStatus === 'STOPPED') {
                ExecutionGateController.dismissExpandedWorkdayListboxes();
                this._wakeWaiters();
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onStop();
                }
            } else if (nextStatus === 'IDLE') {
                this._wakeWaiters();
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onIdle();
                }
            }

            if (prevStatus !== nextStatus || meta.forceEmit) {
                this._emit(prevStatus, meta);
            }
            return this.status;
        }

        start(reason = '') {
            return this.setStatus('RUNNING', { reason, waitingForUser: false, forceEmit: true });
        }

        pause(reason = 'manual_pause', meta = {}) {
            if (this.status === 'STOPPED') return this.status;
            return this.setStatus('PAUSED', { reason, ...meta, forceEmit: true });
        }

        resume(reason = 'manual_resume') {
            if (this.status === 'STOPPED') return this.status;
            return this.setStatus('RUNNING', { reason, waitingForUser: false, forceEmit: true });
        }

        stop(reason = 'manual_stop') {
            return this.setStatus('STOPPED', { reason, waitingForUser: false, forceEmit: true });
        }

        complete(reason = 'completed') {
            return this.setStatus('IDLE', { reason, waitingForUser: false, forceEmit: true });
        }

        reset(reason = 'reset') {
            return this.setStatus('IDLE', { reason, waitingForUser: false, forceEmit: true });
        }

        isPaused() {
            return this.status === 'PAUSED';
        }

        isStopped() {
            return this.status === 'STOPPED';
        }

        isRunning() {
            return this.status === 'RUNNING';
        }

        async checkpoint() {
            if (this.status === 'STOPPED') {
                throw new AgentStoppedError(this.reason || 'Agent execution stopped');
            }
            while (this.status === 'PAUSED') {
                await new Promise((resolve) => {
                    this._resumeWaiters.push(resolve);
                });
                if (this.status === 'STOPPED') {
                    throw new AgentStoppedError(this.reason || 'Agent execution stopped');
                }
            }
            return true;
        }

        async interruptibleSleep(ms, options = {}) {
            const totalMs = Math.max(0, Number(ms) || 0);
            const signal = options && options.signal ? options.signal : null;
            await this.checkpoint();

            if (signal && signal.aborted) {
                throw new AgentStoppedError('Aborted');
            }
            if (totalMs <= 0) return;

            let remainingMs = totalMs;
            let startedAt = Date.now();
            let timerId = null;

            await new Promise((resolve, reject) => {
                let settled = false;

                const cleanup = () => {
                    if (timerId !== null) {
                        clearTimeout(timerId);
                        timerId = null;
                    }
                    this._sleepEntries.delete(entry);
                    if (signal && onAbort) {
                        try {
                            signal.removeEventListener('abort', onAbort);
                        } catch (_) {}
                    }
                };

                const finish = () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    resolve();
                };

                const fail = (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    reject(err);
                };

                const armTimer = () => {
                    if (settled || this.status === 'PAUSED' || this.status === 'STOPPED') return;
                    startedAt = Date.now();
                    timerId = setTimeout(() => {
                        if (this.status === 'STOPPED') {
                            fail(new AgentStoppedError(this.reason || 'Agent execution stopped'));
                            return;
                        }
                        if (this.status === 'PAUSED') {
                            remainingMs = 0;
                            return;
                        }
                        finish();
                    }, remainingMs);
                };

                const onAbort = () => {
                    fail(new AgentStoppedError('Aborted'));
                };

                const entry = {
                    onPause: () => {
                        if (timerId !== null) {
                            clearTimeout(timerId);
                            timerId = null;
                            const elapsed = Date.now() - startedAt;
                            remainingMs = Math.max(0, remainingMs - elapsed);
                        }
                    },
                    onResume: () => {
                        if (settled) return;
                        if (remainingMs <= 0) {
                            finish();
                        } else {
                            armTimer();
                        }
                    },
                    onStop: () => {
                        fail(new AgentStoppedError(this.reason || 'Agent execution stopped'));
                    },
                    onIdle: () => {
                        finish();
                    }
                };

                this._sleepEntries.add(entry);
                if (signal) {
                    try {
                        signal.addEventListener('abort', onAbort, { once: true });
                    } catch (_) {}
                }

                if (this.status === 'STOPPED') {
                    fail(new AgentStoppedError(this.reason || 'Agent execution stopped'));
                    return;
                }
                if (this.status !== 'PAUSED') {
                    armTimer();
                }
            });

            await this.checkpoint();
        }
    }

    globalScope.AgentStoppedError = AgentStoppedError;
    globalScope.ExecutionGateController = ExecutionGateController;
    globalScope.safeScrollIntoView = ExecutionGateController.safeScrollIntoView;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            ExecutionGateController,
            AgentStoppedError,
            safeScrollIntoView: ExecutionGateController.safeScrollIntoView
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
