/**
 * Virtual Cursor Engine
 * Renders an independent, humanized agent cursor and thought HUD
 * inside an isolated Shadow DOM overlay without hijacking the user's physical mouse.
 * Inspired by open-source computer-use frameworks (trycua & ghost-cursor).
 */

class VirtualCursorEngine {
    constructor(options = {}) {
        const g = typeof window !== 'undefined' ? window : globalThis;
        if (!options?.forceNew && g && g.__atsVirtualCursorSingleton && g.__atsVirtualCursorSingleton instanceof VirtualCursorEngine) {
            return g.__atsVirtualCursorSingleton;
        }

        this.overlayId = 'ats-agent-ghost-overlay';
        this.shadowRoot = null;
        this.container = null;
        this.cursorEl = null;
        this.hudEl = null;
        this.hudTextEl = null;
        this.hudIconEl = null;
        this.spotlightEl = null;
        this.dialogueContainer = null;
        this.hostEl = null;
        this.lastHighlightedElement = null;
        this._highlightedStyleBackup = null;
        this.activeAskController = null;
        this.executionGate = options.executionGate || null;
        this._gateUnsubscribe = null;

        // State
        const iw = (typeof window !== 'undefined' && typeof window.innerWidth === 'number') ? window.innerWidth : 1280;
        const ih = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 800;
        this.currentX = iw / 2;
        this.currentY = ih / 2;
        this.isMounted = false;
        this.isAborted = false;
        this.currentSpeed = options.speed || 'normal'; // 'slow' | 'normal' | 'fast'

        if (!this.executionGate && g && g.ExecutionGateController && typeof g.ExecutionGateController.getShared === 'function') {
            this.executionGate = g.ExecutionGateController.getShared();
        }

        if (!options?.forceNew && g) {
            g.__atsVirtualCursorSingleton = this;
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            this._onOrphanTeardown = () => {
                try { this.isAborted = true; } catch (e) { }
                try { this.unmount?.(); } catch (e) { }
                try {
                    if (g && g.__atsVirtualCursorSingleton === this) {
                        g.__atsVirtualCursorSingleton = null;
                    }
                } catch (e) { }
            };
            window.addEventListener('ats-agent-orphan-teardown', this._onOrphanTeardown);
        }
    }

    static getInstance(options = {}) {
        const g = typeof window !== 'undefined' ? window : globalThis;
        if (g && g.__atsVirtualCursorSingleton instanceof VirtualCursorEngine) {
            return g.__atsVirtualCursorSingleton;
        }
        return new VirtualCursorEngine(options);
    }

    static cleanupAllCursors() {
        if (typeof document === 'undefined') return;
        const removeMatches = (root) => {
            if (!root || typeof root.querySelectorAll !== 'function') return;
            try {
                const nodes = Array.from(root.querySelectorAll('[data-agent-virtual-cursor], #ats-agent-ghost-overlay') || []);
                nodes.forEach((n) => {
                    try { n.remove?.(); } catch (e) { }
                });
                const all = Array.from(root.querySelectorAll('*') || []);
                for (const el of all) {
                    if (el && el.shadowRoot && el.shadowRoot !== root) {
                        removeMatches(el.shadowRoot);
                    }
                }
            } catch (e) { }
        };
        removeMatches(document);
        try {
            const staleById = document.getElementById?.('ats-agent-ghost-overlay');
            if (staleById) staleById.remove?.();
        } catch (e) { }
    }

    /**
     * Mount the overlay and cursor into the DOM (strict singleton + stale cursor cleanup)
     */
    mount(mountOpts = {}) {
        if (typeof document === 'undefined') return;
        // Keep floating HUD / virtual cursor strictly in the top-level window to avoid duplicate iframe overlays
        if (typeof window !== 'undefined' && window.self !== window.top && !mountOpts.allowSubframeMount) {
            return;
        }
        const existingValid = document.getElementById?.(this.overlayId);
        const allMarkers = typeof document.querySelectorAll === 'function'
            ? Array.from(document.querySelectorAll('[data-agent-virtual-cursor]') || [])
            : [];
        if (this.isMounted && existingValid && existingValid === this.hostEl && allMarkers.length <= 1) {
            this.promoteToTopLayer();
            return;
        }

        // Remove any duplicate or stale cursor nodes across document and open Shadow DOM hosts
        VirtualCursorEngine.cleanupAllCursors();

        const host = document.createElement('div');
        host.id = this.overlayId;
        try {
            host.setAttribute?.('data-agent-virtual-cursor', 'true');
            host.setAttribute?.('popover', 'manual');
            if (host.style) {
                host.style.cssText = 'position:fixed !important;inset:0 !important;pointer-events:none !important;background:transparent !important;overflow:visible !important;overscroll-behavior:auto !important;touch-action:auto !important;z-index:2147483647 !important;';
                host.style.position = 'fixed';
                host.style.pointerEvents = 'none';
                host.style.background = 'transparent';
                host.style.overflow = 'visible';
            }
        } catch (e) { }
        this.hostEl = host;
        this.shadowRoot = host.attachShadow({ mode: 'open' });

        // Inject styles
        const style = document.createElement('style');
        style.textContent = (typeof window !== 'undefined' && window.VirtualCursorStyles) ? window.VirtualCursorStyles : '';
        this.shadowRoot.appendChild(style);

        // Inject HTML (Keep #dialogue-container outside .virtual-cursor so transform never traps fixed popups!)
        this.container = document.createElement('div');
        this.container.className = 'virtual-cursor-container';
        if (this.container.style) this.container.style.pointerEvents = 'none';
        this.container.innerHTML = `
            <!-- Spotlight box around active element -->
            <div class="target-spotlight" id="target-spotlight" data-agent-highlight-box="true"></div>

            <!-- Visual cursor element -->
            <div class="virtual-cursor" id="virtual-cursor" data-state="moving">
                <div class="cursor-halo"></div>
                <svg class="cursor-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path class="cursor-fill" d="M3 2L10.5 21L13.5 13.5L21 10.5L3 2Z" fill="#d97757" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/>
                </svg>

                <!-- Floating Thought HUD -->
                <div class="agent-thought-hud" id="agent-thought-hud">
                    <span class="hud-pulse"></span>
                    <span class="hud-icon" id="hud-icon">🤖</span>
                    <span class="hud-text" id="hud-text">Agent initializing...</span>
                    <button class="hud-stop-btn" id="hud-stop-btn" title="Stop Autonomous Agent">⏹ Stop</button>
                </div>
            </div>
        `;

        // Mount interactive prompt container at ShadowRoot top level hidden by default with pass-through pointer-events
        this.dialogueContainer = document.createElement('div');
        this.dialogueContainer.id = 'dialogue-container';
        this.dialogueContainer.className = 'dialogue-layer';
        if (this.dialogueContainer.style) {
            this.dialogueContainer.style.display = 'none';
            this.dialogueContainer.style.position = 'fixed';
            this.dialogueContainer.style.inset = '0';
            this.dialogueContainer.style.width = '100vw';
            this.dialogueContainer.style.height = '100vh';
            this.dialogueContainer.style.background = 'transparent';
            this.dialogueContainer.style.overflow = 'visible';
            this.dialogueContainer.style.zIndex = '2147483647';
            this.dialogueContainer.style.pointerEvents = 'none';
        }

        this.shadowRoot.appendChild(this.container);
        this.shadowRoot.appendChild(this.dialogueContainer);
        (document.documentElement || document.body)?.appendChild?.(host);
        this.promoteToTopLayer();

        // Cache elements
        this.cursorEl = this.shadowRoot.getElementById('virtual-cursor');
        this.hudEl = this.shadowRoot.getElementById('agent-thought-hud');
        this.hudTextEl = this.shadowRoot.getElementById('hud-text');
        this.hudIconEl = this.shadowRoot.getElementById('hud-icon');
        this.hudStopBtn = this.shadowRoot.getElementById('hud-stop-btn');
        this.spotlightEl = this.shadowRoot.getElementById('target-spotlight');
        if (this.spotlightEl) {
            try {
                this.spotlightEl.setAttribute?.('data-agent-highlight-box', 'true');
                if (this.spotlightEl.style) this.spotlightEl.style.pointerEvents = 'none';
            } catch (e) { }
        }

        if (this.hudStopBtn && typeof this.hudStopBtn.addEventListener === 'function') {
            this.hudStopBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (typeof this.onStop === 'function') {
                    this.onStop();
                }
            });
        }

        // Initial position
        this.updateCursorPosition(this.currentX, this.currentY);
        this.isMounted = true;
        this.isAborted = false;

        // Subscribe to ExecutionGateController so cursor & spotlight hide whenever paused/idle/stopped
        const gateToBind = this.executionGate || ((typeof window !== 'undefined' && window.ExecutionGateController?.getShared) ? window.ExecutionGateController.getShared() : null);
        if (gateToBind) {
            this.bindExecutionGate(gateToBind);
        } else {
            this.setGateVisibility('IDLE', false);
        }
    }

    bindExecutionGate(gate) {
        if (!gate) return;
        if (this._gateUnsubscribe) {
            try { this._gateUnsubscribe(); } catch (e) { }
            this._gateUnsubscribe = null;
        }
        this.executionGate = gate;
        if (typeof gate.subscribe === 'function') {
            this._gateUnsubscribe = gate.subscribe((evt) => {
                this.setGateVisibility(evt?.status || gate.status, Boolean(evt?.waitingForUser));
            });
        }
        this.setGateVisibility(gate.status, Boolean(gate.waitingForUser));
    }

    setGateVisibility(status, waitingForUser = false) {
        const shouldHideCursor = status === 'PAUSED' || status === 'IDLE' || status === 'STOPPED' || waitingForUser;
        if (this.cursorEl) {
            try {
                this.cursorEl.setAttribute?.('data-hidden', shouldHideCursor ? 'true' : 'false');
                if (this.cursorEl.style) {
                    this.cursorEl.style.display = shouldHideCursor ? 'none' : '';
                    this.cursorEl.style.opacity = shouldHideCursor ? '0' : '1';
                    this.cursorEl.style.pointerEvents = 'none';
                }
            } catch (e) { }
        }
        if (shouldHideCursor) {
            this.clearHighlight();
            if (!waitingForUser && !this.activeAskController && this.dialogueContainer) {
                try {
                    this.dialogueContainer.classList?.remove?.('is-open');
                    if (this.dialogueContainer.style) {
                        this.dialogueContainer.style.display = 'none';
                        this.dialogueContainer.style.pointerEvents = 'none';
                    }
                } catch (e) { }
            }
        }
    }

    /**
     * Promote host into Chrome's native Top Layer (strictly above LinkedIn <dialog> and max-zIndex modals)
     */
    promoteToTopLayer() {
        const host = this.hostEl || document.getElementById(this.overlayId);
        if (!host) return;
        try {
            if (typeof host.setAttribute === 'function' && !host.hasAttribute('popover')) {
                host.setAttribute('popover', 'manual');
            }
            if (typeof host.showPopover === 'function') {
                if (typeof host.matches === 'function' && host.matches(':popover-open')) {
                    host.hidePopover();
                }
                host.showPopover();
            }
        } catch (e) {
            // Fallback: re-append as last child of documentElement
            try {
                if (document.documentElement && host.parentElement === document.documentElement) {
                    document.documentElement.appendChild(host);
                }
            } catch (e2) { }
        }
    }

    /**
     * Update transform position of cursor
     */
    updateCursorPosition(x, y) {
        this.currentX = x;
        this.currentY = y;
        if (this.cursorEl) {
            this.cursorEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        }
    }

    /**
     * Set HUD thought text and icon
     */
    setStatus(text, icon = '🤖', state = 'moving') {
        if (!this.hudTextEl) return;
        this.hudTextEl.textContent = text;
        this.hudIconEl.textContent = icon;
        if (this.cursorEl) {
            this.cursorEl.setAttribute('data-state', state);
        }
    }

    _getSharedGate() {
        if (this.executionGate) return this.executionGate;
        if (typeof window !== 'undefined' && window.ExecutionGateController?.getShared) {
            return window.ExecutionGateController.getShared();
        }
        if (typeof require === 'function') {
            try { return require('../agent/ExecutionGateController.js').ExecutionGateController.getShared(); } catch (e) { }
        }
        return null;
    }

    scrollIfNeeded(el) {
        const gate = this._getSharedGate();
        if (gate && typeof gate.safeScrollIntoView === 'function') {
            return gate.safeScrollIntoView(el);
        }
        return false;
    }

    /**
     * Calmly and smoothly ensure an element is comfortably visible via safeScrollIntoView
     * (honoring RUNNING state, 2.5s user-scroll cooldown, 64px band, and block: 'nearest').
     */
    async ensureElementInView(target) {
        const didScroll = this.scrollIfNeeded(target);
        if (didScroll) {
            await this.sleep(180);
        }
        return didScroll;
    }

    /**
     * Hit-test exact (x, y) viewport coordinates via document.elementFromPoint
     * to verify target is clickable and not obscured by a sticky header or overlay.
     */
    async verifyAndResolveHitTarget(targetElement, x, y) {
        if (!targetElement || typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
            return { x, y, unobstructed: true };
        }

        const isSameOrRelated = (hit) => {
            if (!hit) return false;
            if (hit === targetElement) return true;
            if (typeof targetElement.contains === 'function' && targetElement.contains(hit)) return true;
            if (typeof hit.contains === 'function' && hit.contains(targetElement)) return true;
            // Also check Shadow DOM host relationship
            const root = typeof targetElement.getRootNode === 'function' ? targetElement.getRootNode() : null;
            if (root && root.host && (hit === root.host || (typeof root.host.contains === 'function' && root.host.contains(hit)))) return true;
            return false;
        };

        let hitEl = document.elementFromPoint(x, y);
        if (isSameOrRelated(hitEl)) {
            return { x, y, unobstructed: true, hitEl };
        }

        // Obscured (likely by sticky header or floating bar) — nudge scroll ONLY if safeScrollWindowBy permits
        const gate = this._getSharedGate();
        const vh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
        const nudge = y < 120 ? -120 : (y > vh - 120 ? 120 : -80);
        if (gate && typeof gate.safeWindowScrollBy === 'function' && gate.safeWindowScrollBy(nudge, { behavior: 'instant' })) {
            await this.sleep(60);
            const rect = targetElement.getBoundingClientRect();
            const nx = rect.left + Math.max(8, Math.min(rect.width / 2, rect.width - 8));
            const ny = rect.top + Math.max(6, Math.min(rect.height / 2, rect.height - 6));
            hitEl = document.elementFromPoint(nx, ny);
            return { x: nx, y: ny, unobstructed: isSameOrRelated(hitEl), hitEl };
        }

        return { x, y, unobstructed: false, hitEl };
    }

    /**
     * Smoothly move the virtual cursor along a humanized cubic Bezier trajectory
     * to a target element or coordinates, with safe-zone scroll & elementFromPoint hit-test.
     */
    async moveTo(target, options = {}) {
        if (this.executionGate && typeof this.executionGate.checkpoint === 'function') {
            await this.executionGate.checkpoint();
        }
        if (!this.isMounted) this.mount();
        this.setGateVisibility('RUNNING', false);

        let targetX = 0;
        let targetY = 0;
        let targetElement = null;

        if ((typeof HTMLElement !== 'undefined' && target instanceof HTMLElement) || (target && typeof target.getBoundingClientRect === 'function')) {
            targetElement = target;
            let rect = targetElement.getBoundingClientRect();
            if ((rect.width === 0 || rect.height === 0) && typeof targetElement.querySelectorAll === 'function') {
                const visibleChild = Array.from(targetElement.querySelectorAll('*')).find((c) => {
                    const cr = c.getBoundingClientRect();
                    return cr.width > 4 && cr.height > 4;
                });
                if (visibleChild) {
                    targetElement = visibleChild;
                    rect = visibleChild.getBoundingClientRect();
                }
            }
            await this.ensureElementInView(targetElement);

            rect = targetElement.getBoundingClientRect();
            targetX = rect.left + Math.max(8, Math.min(rect.width / 2, rect.width - 8));
            targetY = rect.top + Math.max(6, Math.min(rect.height / 2, rect.height - 6));

            const hitCheck = await this.verifyAndResolveHitTarget(targetElement, targetX, targetY);
            targetX = hitCheck.x;
            targetY = hitCheck.y;
        } else if (typeof target.x === 'number' && typeof target.y === 'number') {
            targetX = target.x;
            targetY = target.y;
        }

        this.lastTargetCoords = { x: targetX, y: targetY };

        const startX = this.currentX;
        const startY = this.currentY;

        // Calculate distance and duration using Fitts's Law
        const dx = targetX - startX;
        const dy = targetY - startY;
        const distance = Math.hypot(dx, dy);

        let duration = options.duration;
        if (!duration) {
            if (this.currentSpeed === 'fast') {
                duration = Math.max(120, Math.min(300, distance * 0.4));
            } else if (this.currentSpeed === 'slow') {
                duration = Math.max(400, Math.min(900, distance * 0.9));
            } else {
                duration = Math.max(220, Math.min(550, distance * 0.65));
            }
        }

        // Generate human-like Bezier control points (ghost-cursor math)
        // Control point 1 curves outward; control point 2 eases into target
        const midX = (startX + targetX) / 2;
        const midY = (startY + targetY) / 2;
        const perpX = -dy * 0.2 * (Math.random() > 0.5 ? 1 : -1);
        const perpY = dx * 0.2 * (Math.random() > 0.5 ? 1 : -1);

        const p1x = midX + perpX + (Math.random() - 0.5) * 30;
        const p1y = midY + perpY + (Math.random() - 0.5) * 30;
        const p2x = targetX + (Math.random() - 0.5) * 15;
        const p2y = targetY + (Math.random() - 0.5) * 15;

        // Animate along Bezier curve
        await new Promise((resolve) => {
            const startTime = performance.now();

            const step = (currentTime) => {
                if (this.isAborted) {
                    resolve();
                    return;
                }

                const elapsed = currentTime - startTime;
                let t = Math.min(1, elapsed / duration);

                // Cubic ease-out timing function
                const easeT = 1 - Math.pow(1 - t, 3);

                // Cubic Bezier interpolation: (1-t)^3*P0 + 3*(1-t)^2*t*P1 + 3*(1-t)*t^2*P2 + t^3*P3
                const omt = 1 - easeT;
                const curX = omt * omt * omt * startX +
                    3 * omt * omt * easeT * p1x +
                    3 * omt * easeT * easeT * p2x +
                    easeT * easeT * easeT * targetX;

                const curY = omt * omt * omt * startY +
                    3 * omt * omt * easeT * p1y +
                    3 * omt * easeT * easeT * p2y +
                    easeT * easeT * easeT * targetY;

                this.updateCursorPosition(curX, curY);

                if (t < 1) {
                    requestAnimationFrame(step);
                } else {
                    this.updateCursorPosition(targetX, targetY);
                    resolve();
                }
            };

            requestAnimationFrame(step);
        });

        // Add micro-jitter / settle
        await this.sleep(30);
        this.updateCursorPosition(targetX + (Math.random() - 0.5) * 1.5, targetY + (Math.random() - 0.5) * 1.5);

        // Highlight element if element target
        if (targetElement) {
            this.highlightElement(targetElement);
        }
    }

    /**
     * Highlight element with a glowing spotlight box and track last target for askUser centering
     */
    highlightElement(element) {
        if (!element) return;
        if (this.executionGate && (this.executionGate.status === 'PAUSED' || this.executionGate.status === 'STOPPED' || this.executionGate.status === 'IDLE' || this.executionGate.waitingForUser)) {
            return;
        }
        this.lastHighlightedElement = element;
        if (!this.spotlightEl || typeof element.getBoundingClientRect !== 'function') return;
        const rect = element.getBoundingClientRect();
        this.spotlightEl.style.display = 'block';
        this.spotlightEl.style.opacity = '1';
        this.spotlightEl.style.pointerEvents = 'none';
        this.spotlightEl.style.left = `${rect.left - 3}px`;
        this.spotlightEl.style.top = `${rect.top - 3}px`;
        this.spotlightEl.style.width = `${rect.width + 6}px`;
        this.spotlightEl.style.height = `${rect.height + 6}px`;
        this.spotlightEl.classList?.add?.('active');
    }

    /**
     * Clear spotlight highlight
     */
    clearHighlight() {
        if (this.spotlightEl) {
            this.spotlightEl.classList?.remove?.('active');
            if (this.spotlightEl.style) {
                this.spotlightEl.style.display = 'none';
                this.spotlightEl.style.opacity = '0';
                this.spotlightEl.style.pointerEvents = 'none';
            }
        }
        if (this._highlightedStyleBackup && this._highlightedStyleBackup.el) {
            const { el, outline, boxShadow } = this._highlightedStyleBackup;
            try {
                if (el.style) {
                    el.style.outline = outline;
                    el.style.boxShadow = boxShadow;
                }
                el.removeAttribute?.('data-agent-focus-ring');
            } catch (e) { }
            this._highlightedStyleBackup = null;
        }
        if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
            try {
                document.querySelectorAll('[data-agent-focus-ring]').forEach((node) => {
                    node.removeAttribute?.('data-agent-focus-ring');
                    if (node.style) {
                        node.style.outline = '';
                        node.style.boxShadow = '';
                    }
                });
            } catch (e) { }
        }
    }

    /**
     * Visual click animation with expanding ripple
     */
    async click(element = null) {
        if (!this.cursorEl) return;

        const svg = this.cursorEl.querySelector('.cursor-svg');
        if (svg && svg.classList && typeof svg.classList.add === 'function') svg.classList.add('clicking');

        // Spawn ripple at cursor tip (offset by tip coordinates)
        const ripple = document.createElement('div');
        ripple.className = 'click-ripple';
        ripple.style.left = '3px';
        ripple.style.top = '3px';
        if (typeof this.cursorEl.appendChild === 'function') {
            this.cursorEl.appendChild(ripple);
        }

        setTimeout(() => {
            if (ripple && typeof ripple.remove === 'function') ripple.remove();
        }, 600);

        await this.sleep(120);
        if (svg && svg.classList && typeof svg.classList.remove === 'function') svg.classList.remove('clicking');
        await this.sleep(60);
    }

    /**
     * Animated typing into field with humanized cadence
     */
    async type(element, text, options = {}) {
        this.setStatus(`Typing...`, '✍️', 'typing');

        if (!element) return;
        element.focus();

        const isHumanSpeed = options.humanSpeed !== false;
        const stringVal = String(text || '');

        if (!isHumanSpeed || stringVal.length > 25) {
            // Fast mode for longer inputs & paragraphs
            this.setNativeValue(element, stringVal);
            this.triggerInputEvents(element);
            await this.sleep(40);
            return;
        }

        // Clear existing value if required
        this.setNativeValue(element, '');
        this.triggerInputEvents(element);

        // Type character-by-character with crisp responsive cadence
        let accumulated = '';
        for (let i = 0; i < stringVal.length; i++) {
            if (this.isAborted) break;

            accumulated += stringVal[i];
            this.setNativeValue(element, accumulated);
            this.triggerInputEvents(element);

            const char = stringVal[i];
            let delay = 8 + Math.random() * 10;
            if (char === ' ' || char === '.' || char === ',') {
                delay += 12;
            }

            // Subtle cursor typing wobble
            if (i % 4 === 0) {
                const wobble = (Math.random() - 0.5) * 2;
                this.updateCursorPosition(this.currentX + wobble, this.currentY);
            }

            await this.sleep(delay);
        }

        this.triggerChangeEvents(element);
        await this.sleep(100);
    }

    /**
     * Synthesize lightweight sound effects using browser-native Web Audio API
     */
    initAudio() {
        if (this.audioCtx) return this.audioCtx;
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (AudioContextClass) {
                this.audioCtx = new AudioContextClass();
            }
        } catch (e) {
            this.audioCtx = null;
        }
        return this.audioCtx;
    }

    playChime(type = 'prompt') {
        try {
            const ctx = this.initAudio();
            if (!ctx) return;
            if (ctx.state === 'suspended') {
                ctx.resume().catch(() => { });
            }

            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();

            osc.connect(gain);
            gain.connect(ctx.destination);

            if (type === 'prompt') {
                // Two gentle ascending chime notes (D5 587Hz -> A5 880Hz)
                osc.type = 'sine';
                osc.frequency.setValueAtTime(587.33, now);
                osc.frequency.setValueAtTime(880.00, now + 0.12);
                gain.gain.setValueAtTime(0.08, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
                osc.start(now);
                osc.stop(now + 0.36);
            } else if (type === 'success') {
                // Celebratory arpeggio fanfare (C5 -> E5 -> G5 -> C6)
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(523.25, now);
                osc.frequency.setValueAtTime(659.25, now + 0.09);
                osc.frequency.setValueAtTime(783.99, now + 0.18);
                osc.frequency.setValueAtTime(1046.50, now + 0.27);
                gain.gain.setValueAtTime(0.12, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
                osc.start(now);
                osc.stop(now + 0.66);
            } else if (type === 'alert') {
                // Soft warning alert beep (440Hz -> 349Hz)
                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(440.00, now);
                osc.frequency.setValueAtTime(349.23, now + 0.14);
                gain.gain.setValueAtTime(0.07, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
                osc.start(now);
                osc.stop(now + 0.36);
            }
        } catch (e) {
            // Audio silently fails if user interaction policies restrict it
        }
    }

    /**
     * Display an interactive in-page prompt locked inside the current viewport
     * and scroll the target input into view with a clear focus ring.
     */
    async askUser(questionText, options = [], askOpts = {}) {
        if (!this.isMounted) this.mount();
        this.promoteToTopLayer();
        this.playChime('prompt');
        this.setStatus(`Waiting for your input...`, '❓', 'asking');

        const targetEl = askOpts?.targetElement || this.lastHighlightedElement || null;
        let prevOutline = '';
        let prevBoxShadow = '';
        if (targetEl) {
            try {
                if (this.scrollIfNeeded(targetEl)) {
                    await new Promise(r => setTimeout(r, 140));
                }
                if (targetEl.style) {
                    prevOutline = targetEl.style.outline || '';
                    prevBoxShadow = targetEl.style.boxShadow || '';
                    targetEl.setAttribute?.('data-agent-focus-ring', 'true');
                    targetEl.style.outline = '2.5px solid #d97757';
                    targetEl.style.boxShadow = '0 0 0 4px rgba(217, 119, 87, 0.25)';
                    this._highlightedStyleBackup = { el: targetEl, outline: prevOutline, boxShadow: prevBoxShadow };
                }
            } catch (e) { }
        }

        // Hide moving virtual cursor and highlight square while waiting for user input
        this.setGateVisibility('PAUSED', true);

        const restoreTargetHighlight = () => {
            if (targetEl && targetEl.style) {
                try {
                    targetEl.style.outline = prevOutline;
                    targetEl.style.boxShadow = prevBoxShadow;
                    targetEl.removeAttribute?.('data-agent-focus-ring');
                } catch (e) { }
            }
            this._highlightedStyleBackup = null;
        };

        return new Promise((resolve) => {
            if (!this.dialogueContainer) {
                restoreTargetHighlight();
                resolve(null);
                return;
            }

            this.dialogueContainer.classList?.add?.('is-open');
            if (this.dialogueContainer.style) {
                this.dialogueContainer.style.display = 'block';
                this.dialogueContainer.style.position = 'fixed';
                this.dialogueContainer.style.inset = '0';
                this.dialogueContainer.style.pointerEvents = 'none';
                this.dialogueContainer.style.zIndex = '2147483647';
            }

            const card = document.createElement('div');
            card.className = 'agent-dialogue-card';

            // Strictly lock card into current viewport via position:fixed (beside field or centered)
            const vw = (typeof window !== 'undefined' && typeof window.innerWidth === 'number') ? window.innerWidth : 1280;
            const vh = (typeof window !== 'undefined' && typeof window.innerHeight === 'number') ? window.innerHeight : 800;
            const cardW = Math.min(360, Math.max(260, vw - 32));
            const cardH = 230;
            if (card.style) {
                card.style.position = 'fixed';
                card.style.zIndex = '2147483647';
                card.style.pointerEvents = 'auto';
                card.style.width = `${cardW}px`;

                let placed = false;
                if (targetEl && typeof targetEl.getBoundingClientRect === 'function') {
                    const r = targetEl.getBoundingClientRect();
                    if (r && (r.width > 0 || r.height > 0) && r.bottom >= 0 && r.top <= vh) {
                        const clampedLeft = Math.max(16, Math.min(vw - cardW - 16, r.right + 16 <= vw - cardW ? r.right + 16 : r.left));
                        const belowTop = r.bottom + 14;
                        const aboveTop = r.top - cardH - 14;
                        const chosenTop = (belowTop + cardH <= vh - 16)
                            ? belowTop
                            : (aboveTop >= 16 ? aboveTop : Math.max(16, Math.min(vh - cardH - 16, Math.round((vh - cardH) / 2))));
                        card.style.left = `${Math.round(clampedLeft)}px`;
                        card.style.top = `${Math.round(chosenTop)}px`;
                        card.style.right = 'auto';
                        card.style.transform = 'none';
                        placed = true;
                    }
                }
                if (!placed) {
                    card.style.left = `${Math.max(16, Math.round((vw - cardW) / 2))}px`;
                    card.style.top = `${Math.max(16, Math.round((vh - cardH) / 2))}px`;
                    card.style.right = 'auto';
                    card.style.transform = 'none';
                }
            }

            const escapeHtml = (str) => String(str || '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;');

            const rawQ = String(questionText || '').trim();
            const displayQ = (!rawQ || /^[\(\)\*\s:]+$/.test(rawQ))
                ? 'Please provide your answer for this required field:'
                : rawQ;

            let chipsHtml = '';
            if (options && options.length > 0) {
                chipsHtml = `
                    <div class="agent-dialogue-chips">
                        ${options.map(opt => {
                    const val = typeof opt === 'string' ? opt : (opt.value || opt.label || '');
                    const lbl = typeof opt === 'string' ? opt : (opt.label || opt.value || '');
                    return `<button type="button" class="agent-dialogue-chip" data-val="${escapeHtml(val)}">${escapeHtml(lbl)}</button>`;
                }).join('')}
                    </div>
                `;
            }

            card.innerHTML = `
                <div class="agent-dialogue-title">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#d97757" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z"/></svg>
                    <span>Job Orbit • Input Needed</span>
                </div>
                <div class="agent-dialogue-question">${escapeHtml(displayQ)}</div>
                ${chipsHtml}
                <input type="text" class="agent-dialogue-input" placeholder="Type your answer (leave empty & Resume to skip)..." />
                <div class="agent-dialogue-actions">
                    <button type="button" class="agent-dialogue-btn secondary" id="agent-skip-btn">⏭ Continue / Skip</button>
                    <button type="button" class="agent-dialogue-btn primary" id="agent-submit-btn">▶ Save & Resume</button>
                </div>
            `;

            this.dialogueContainer.innerHTML = '';
            this.dialogueContainer.appendChild(card);

            const inputEl = card.querySelector?.('.agent-dialogue-input');
            const submitBtn = card.querySelector?.('#agent-submit-btn');
            const skipBtn = card.querySelector?.('#agent-skip-btn');

            let settled = false;
            const finishPrompt = (val) => {
                if (settled) return;
                settled = true;
                if (this.activeAskController && this.activeAskController._id === controller._id) {
                    this.activeAskController = null;
                }
                restoreTargetHighlight();
                try { card.remove?.(); } catch (e) { }
                try {
                    if (this.dialogueContainer) {
                        this.dialogueContainer.innerHTML = '';
                        this.dialogueContainer.classList?.remove?.('is-open');
                        if (this.dialogueContainer.style) {
                            this.dialogueContainer.style.display = 'none';
                            this.dialogueContainer.style.pointerEvents = 'none';
                        }
                    }
                } catch (e) { }
                resolve(val);
            };

            const controller = {
                _id: Date.now() + Math.random(),
                getInputValue: () => (inputEl?.value ? String(inputEl.value).trim() : ''),
                submitOrSkip: (explicitVal) => {
                    const candidate = explicitVal !== undefined
                        ? String(explicitVal || '').trim()
                        : (inputEl?.value ? String(inputEl.value).trim() : '');
                    finishPrompt(candidate || null);
                },
                skip: () => finishPrompt(null)
            };
            this.activeAskController = controller;

            // Handle chip clicks
            card.querySelectorAll?.('.agent-dialogue-chip')?.forEach(chip => {
                chip.addEventListener?.('click', () => {
                    const val = chip.getAttribute('data-val');
                    finishPrompt(val || null);
                });
            });

            // Handle submit / resume (empty input safely continues & skips)
            const doSubmit = () => {
                const val = inputEl?.value ? String(inputEl.value).trim() : '';
                finishPrompt(val || null);
            };

            submitBtn?.addEventListener?.('click', doSubmit);
            inputEl?.addEventListener?.('keydown', (e) => {
                if (e.key === 'Enter') doSubmit();
            });

            // Handle skip / continue
            skipBtn?.addEventListener?.('click', () => {
                finishPrompt(null);
            });

            inputEl?.focus?.();
        });
    }

    /**
     * Display a pre-submission review safety gate modal before final submit
     */
    async showReviewModal(stats = {}) {
        if (!this.isMounted) this.mount();
        this.promoteToTopLayer();
        this.playChime('success');
        this.setStatus(`Review Application Ready 🎉`, '✅', 'idle');

        return new Promise((resolve) => {
            if (!this.dialogueContainer) {
                resolve(true);
                return;
            }

            const card = document.createElement('div');
            card.className = 'agent-review-card';
            card.innerHTML = `
                <div class="agent-review-header">
                    <span>🛡️</span> Application Ready for Review
                </div>
                <div class="agent-review-body">
                    All <strong>${stats.filled || 0} fields</strong> have been filled and verified.<br>
                    You can submit automatically now, or review your answers on-screen first.
                </div>
                <div class="agent-review-actions">
                    <button type="button" class="agent-review-btn-manual" id="agent-review-manual-btn">Review First</button>
                    <button type="button" class="agent-review-btn-submit" id="agent-review-submit-btn">Submit for Me 🚀</button>
                </div>
            `;

            this.dialogueContainer.classList?.add?.('is-open');
            if (this.dialogueContainer.style) {
                this.dialogueContainer.style.display = 'block';
                this.dialogueContainer.style.pointerEvents = 'none';
            }
            this.dialogueContainer.innerHTML = '';
            this.dialogueContainer.appendChild(card);

            const submitBtn = card.querySelector('#agent-review-submit-btn');
            const manualBtn = card.querySelector('#agent-review-manual-btn');

            const closeReviewCard = () => {
                try { card.remove(); } catch (e) {}
                if (this.dialogueContainer) {
                    this.dialogueContainer.innerHTML = '';
                    this.dialogueContainer.classList?.remove?.('is-open');
                    if (this.dialogueContainer.style) {
                        this.dialogueContainer.style.display = 'none';
                        this.dialogueContainer.style.pointerEvents = 'none';
                    }
                }
            };

            submitBtn.addEventListener('click', () => {
                closeReviewCard();
                resolve(true); // User approves auto-submit
            });

            manualBtn.addEventListener('click', () => {
                closeReviewCard();
                resolve(false); // User will submit manually
            });
        });
    }

    /**
     * Helpers for setting DOM values bypassing React/Vue
     */
    setNativeValue(element, value) {
        if (!element) return;
        const stringVal = String(value ?? '');
        try {
            if (element.tagName === 'INPUT') {
                const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
                if (nativeSetter) {
                    nativeSetter.call(element, stringVal);
                } else {
                    element.value = stringVal;
                }
            } else if (element.tagName === 'TEXTAREA') {
                const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
                if (nativeSetter) {
                    nativeSetter.call(element, stringVal);
                } else {
                    element.value = stringVal;
                }
            } else if (element.isContentEditable || element.getAttribute('contenteditable') === 'true') {
                element.textContent = stringVal;
                element.innerText = stringVal;
            } else {
                element.value = stringVal;
            }
        } catch (e) {
            element.value = stringVal;
        }
    }

    triggerInputEvents(element, char = '') {
        if (!element) return;
        try {
            element.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: char }));
        } catch (e) {
            element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
        }
    }

    triggerChangeEvents(element) {
        if (!element) return;
        try {
            element.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
            element.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
        } catch (e) { }
    }

    sleep(ms) {
        if (this.executionGate && (this.executionGate.status === 'RUNNING' || this.executionGate.status === 'PAUSED') && typeof this.executionGate.interruptibleSleep === 'function') {
            return this.executionGate.interruptibleSleep(ms);
        }
        return new Promise(r => setTimeout(r, ms));
    }

    abort() {
        this.isAborted = true;
        if (this.activeAskController) {
            try { this.activeAskController.skip(); } catch (e) { }
            this.activeAskController = null;
        }
        this.clearHighlight();
        if (this.dialogueContainer) {
            try {
                this.dialogueContainer.innerHTML = '';
                this.dialogueContainer.classList?.remove?.('is-open');
                if (this.dialogueContainer.style) {
                    this.dialogueContainer.style.display = 'none';
                    this.dialogueContainer.style.pointerEvents = 'none';
                }
            } catch (e) { }
        }
        if (this.hudEl) this.hudEl.classList.add('hidden');
    }

    unmount() {
        this.abort();
        VirtualCursorEngine.cleanupAllCursors();
        this.hostEl = null;
        this.isMounted = false;
    }
}

// Export to window
if (typeof window !== 'undefined') {
    window.VirtualCursorEngine = VirtualCursorEngine;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = VirtualCursorEngine;
}
