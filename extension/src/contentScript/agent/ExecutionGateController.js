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

    class ExecutionGateController {
        constructor(options = {}) {
            this.status = VALID_STATES.has(options.initialStatus) ? options.initialStatus : 'IDLE';
            this.reason = options.reason || '';
            this.waitingForUser = false;
            this._listeners = new Set();
            this._resumeWaiters = [];
            this._sleepEntries = new Set();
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
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onPause();
                }
            } else if (nextStatus === 'RUNNING') {
                this._wakeWaiters();
                for (const entry of Array.from(this._sleepEntries)) {
                    entry.onResume();
                }
            } else if (nextStatus === 'STOPPED') {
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

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            ExecutionGateController,
            AgentStoppedError
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
