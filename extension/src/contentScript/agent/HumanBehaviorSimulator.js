/**
 * HumanBehaviorSimulator
 * Anti-detection timing, natural scroll telemetry, realistic pointer/click dispatch,
 * and security/rate-limit circuit breakers for LinkedIn Auto-Queue execution.
 */
(function (globalScope) {
    'use strict';

    class HumanBehaviorSimulator {
        constructor(options = {}) {
            // Optional speedScale (< 1 allows fast deterministic unit testing while preserving full millisecond ranges)
            this.speedScale = typeof options.speedScale === 'number' && options.speedScale > 0 ? options.speedScale : 1;
            this.nextBreakThreshold = this.pickRandomInt(5, 7);
            this.lastBreakAppliedCount = 0;
            this.executionGate = options.executionGate || null;
        }

        setExecutionGate(gate) {
            this.executionGate = gate || null;
        }

        pickRandomInt(min, max) {
            return Math.floor(min + Math.random() * (max - min + 1));
        }

        /**
         * Clamped Gaussian / Bell-curve jitter (Box-Muller transform) so delays are never uniform or fixed.
         */
        sampleGaussianJitter(minMs, maxMs) {
            const lo = Math.min(minMs, maxMs);
            const hi = Math.max(minMs, maxMs);
            if (lo === hi) return lo;

            let u = 0;
            let v = 0;
            while (u === 0) u = Math.random();
            while (v === 0) v = Math.random();
            const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);

            const mean = (lo + hi) / 2;
            const stdDev = (hi - lo) / 4;
            const sampled = Math.round(mean + z * stdDev);
            return Math.min(hi, Math.max(lo, sampled));
        }

        /**
         * Abortable sleep that immediately cancels its timer if signal fires.
         */
        async abortableSleep(ms, signal = null) {
            const effectiveMs = Math.max(0, Math.round(ms * this.speedScale));
            if (signal?.aborted) {
                throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            }
            if (this.executionGate && typeof this.executionGate.interruptibleSleep === 'function') {
                return await this.executionGate.interruptibleSleep(effectiveMs, { signal });
            }
            if (effectiveMs === 0) {
                return Promise.resolve();
            }

            return new Promise((resolve, reject) => {
                let timer = null;
                const onAbort = () => {
                    if (timer !== null) clearTimeout(timer);
                    signal.removeEventListener('abort', onAbort);
                    reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
                };
                timer = setTimeout(() => {
                    if (signal && typeof signal.removeEventListener === 'function') {
                        signal.removeEventListener('abort', onAbort);
                    }
                    resolve();
                }, effectiveMs);

                if (signal && typeof signal.addEventListener === 'function') {
                    signal.addEventListener('abort', onAbort, { once: true });
                }
            });
        }

        /**
         * Randomized 4,000ms - 11,500ms dwell while reading job description + partial scroll telemetry.
         */
        async dwellOnJobDescription({ signal = null, scrollContainer = null } = {}) {
            const totalMs = this.sampleGaussianJitter(4000, 11500);
            const firstHalf = Math.round(totalMs * 0.45);
            const secondHalf = Math.max(0, totalMs - firstHalf);

            await this.abortableSleep(firstHalf, signal);
            if (scrollContainer && !signal?.aborted) {
                this.scrollJobDescriptionPartially(scrollContainer);
            }
            await this.abortableSleep(secondHalf, signal);
            return totalMs;
        }

        /**
         * Randomized 1,400ms - 3,600ms pause between Easy Apply modal steps (Next / Review).
         */
        async interStepDelay(signal = null) {
            const ms = this.sampleGaussianJitter(1400, 3600);
            await this.abortableSleep(ms, signal);
            return ms;
        }

        /**
         * Randomized 10,000ms - 28,000ms cooldown after completing an application.
         */
        async interApplicationCooldown(signal = null) {
            const ms = this.sampleGaussianJitter(10000, 28000);
            await this.abortableSleep(ms, signal);
            return ms;
        }

        /**
         * Every 5-7 applications (randomized), pause 45,000ms - 90,000ms and report natural break status.
         */
        async periodicMicroBreak({ appliedCount = 0, signal = null, onStatus = null } = {}) {
            if (appliedCount <= 0 || appliedCount - this.lastBreakAppliedCount < this.nextBreakThreshold) {
                return false;
            }
            this.lastBreakAppliedCount = appliedCount;
            this.nextBreakThreshold = this.pickRandomInt(5, 7);

            const breakMs = this.sampleGaussianJitter(45000, 90000);
            if (typeof onStatus === 'function') {
                onStatus('Taking a natural break...');
            }
            console.log(`[HumanBehavior] ☕ Taking a natural break (${Math.round(breakMs / 1000)}s)...`);
            await this.abortableSleep(breakMs, signal);
            return true;
        }

        _getGate() {
            if (this.executionGate) return this.executionGate;
            if (typeof window !== 'undefined' && window.ExecutionGateController?.getShared) {
                return window.ExecutionGateController.getShared();
            }
            return null;
        }

        smoothScrollIntoView(element, options = { behavior: 'smooth', block: 'nearest' }) {
            if (!element || typeof element.scrollIntoView !== 'function') return false;
            const gate = this._getGate();
            if (gate && typeof gate.safeScrollIntoView === 'function') {
                return gate.safeScrollIntoView(element, options);
            }
            try {
                element.scrollIntoView({ behavior: options?.behavior || 'smooth', block: 'nearest', inline: 'nearest' });
                return true;
            } catch (e) {
                try { element.scrollIntoView(); return true; } catch (_) { }
            }
            return false;
        }

        scrollJobDescriptionPartially(container) {
            if (!container) return;
            const maxScroll = Math.max(200, (container.scrollHeight || 900) - (container.clientHeight || 400));
            const fraction = 0.25 + Math.random() * 0.3;
            const delta = Math.round(maxScroll * fraction);
            const gate = this._getGate();
            if (gate && typeof gate.safeScrollContainer === 'function') {
                gate.safeScrollContainer(container, { top: delta, behavior: 'smooth' });
                return;
            }
            try {
                if (typeof container.scrollTo === 'function') {
                    container.scrollTo({ top: delta, behavior: 'smooth' });
                } else if (typeof container.scrollBy === 'function') {
                    container.scrollBy({ top: delta, behavior: 'smooth' });
                } else if ('scrollTop' in container) {
                    container.scrollTop = delta;
                }
            } catch (e) { }
        }

        /**
         * Dispatch realistic pointer + mouse events with jittered coordinates inside the target bounding rect.
         */
        async simulateHumanClick(element, { cursor = null, signal = null } = {}) {
            if (!element) return false;
            if (signal?.aborted) {
                throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
            }

            this.smoothScrollIntoView(element, { behavior: 'smooth', block: 'center' });
            if (cursor && typeof cursor.moveTo === 'function') {
                try { await cursor.moveTo(element); } catch (e) { }
            }

            const rect = typeof element.getBoundingClientRect === 'function'
                ? element.getBoundingClientRect()
                : { left: 100, top: 100, width: 120, height: 36 };
            const clientX = Math.round((rect.left || 0) + (rect.width || 100) * (0.35 + Math.random() * 0.3));
            const clientY = Math.round((rect.top || 0) + (rect.height || 30) * (0.35 + Math.random() * 0.3));

            const dispatchPointer = (type) => {
                try {
                    if (typeof PointerEvent !== 'undefined') {
                        element.dispatchEvent?.(new PointerEvent(type, { bubbles: true, cancelable: true, clientX, clientY, pointerId: 1 }));
                        return;
                    }
                    if (typeof MouseEvent !== 'undefined') {
                        element.dispatchEvent?.(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY }));
                    }
                } catch (e) { }
            };

            const dispatchMouse = (type) => {
                try {
                    if (typeof MouseEvent !== 'undefined') {
                        element.dispatchEvent?.(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }));
                    } else if (typeof Event !== 'undefined') {
                        element.dispatchEvent?.(new Event(type, { bubbles: true, cancelable: true }));
                    }
                } catch (e) { }
            };

            dispatchPointer('pointerover');
            dispatchMouse('mouseover');
            dispatchPointer('pointerenter');
            await this.abortableSleep(this.sampleGaussianJitter(25, 65), signal);

            dispatchPointer('pointerdown');
            dispatchMouse('mousedown');
            await this.abortableSleep(this.sampleGaussianJitter(30, 80), signal);

            dispatchPointer('pointerup');
            dispatchMouse('mouseup');
            dispatchMouse('click');

            // Ensure framework click callbacks without bubbling MouseEvent listeners fire cleanly if click wasn't triggered natively
            if (typeof element.click === 'function' && typeof MouseEvent === 'undefined') {
                element.click();
            }
            return true;
        }

        /**
         * Circuit breaker: scans URL & DOM for CAPTCHAs, security challenges, /checkpoint/, auth walls, or daily Easy Apply limits.
         */
        checkSafetyCircuitBreaker(doc = (typeof document !== 'undefined' ? document : null), loc = (typeof window !== 'undefined' ? window.location : null)) {
            try {
                const href = String(loc?.href || loc?.pathname || '').toLowerCase();
                if (/\/checkpoint\/|\/authwall|\/uas\/login|\/challenge/i.test(href)) {
                    return { safe: false, reason: 'Paused: Security/Rate Limit Detected' };
                }

                if (doc) {
                    const challengeEl = doc.querySelector?.(
                        '#captcha-internal, iframe[src*="checkpoint"], iframe[src*="captcha"], iframe[src*="recaptcha"], iframe[src*="turnstile"], .challenge-dialog, [data-test-id="authwall"]'
                    );
                    if (challengeEl) {
                        return { safe: false, reason: 'Paused: Security/Rate Limit Detected' };
                    }

                    const bodyText = String(doc.body?.innerText || doc.body?.textContent || '').toLowerCase();
                    if (
                        bodyText.includes("let's do a quick security check") ||
                        bodyText.includes("you've reached today's easy apply limit") ||
                        bodyText.includes("you've reached the easy apply limit") ||
                        bodyText.includes('reached today’s easy apply limit') ||
                        bodyText.includes('daily easy apply limit') ||
                        bodyText.includes('unusual activity detected') ||
                        bodyText.includes('verify you are human') ||
                        bodyText.includes('sign in to continue applying')
                    ) {
                        return { safe: false, reason: 'Paused: Security/Rate Limit Detected' };
                    }
                }
            } catch (e) { }

            return { safe: true, reason: null };
        }
    }

    if (typeof window !== 'undefined') {
        window.HumanBehaviorSimulator = HumanBehaviorSimulator;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = HumanBehaviorSimulator;
    }
    globalScope.HumanBehaviorSimulator = HumanBehaviorSimulator;
})(typeof globalThis !== 'undefined' ? globalThis : this);
