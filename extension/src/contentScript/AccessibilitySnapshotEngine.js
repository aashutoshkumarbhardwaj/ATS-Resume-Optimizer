/**
 * AccessibilitySnapshotEngine
 * Lightweight semantic DOM distiller modeled on W3C browser accessibility trees & DOM dehydration.
 * - Traverses Main DOM + Open Shadow DOM + accessible same-origin iframes
 * - Strips decorative wrappers (<div> / <span> without semantic roles)
 * - Computes W3C accessible name, role, state, and options for interactive controls
 * - Assigns ephemeral @eN short reference IDs backed by WeakRef + WeakMap + data-agent-uid
 */

(function (globalScope) {
    function getUniversalScannerPkg() {
        if (typeof window !== 'undefined' && window.UniversalFormScanner) {
            return {
                UniversalFormScanner: window.UniversalFormScanner,
                validateFieldValue: window.validateFieldValue
            };
        }
        if (typeof require === 'function') {
            try { return require('./agent/UniversalFormScanner.js'); } catch (e) {}
        }
        return {};
    }

    const INTERACTIVE_ROLES = new Set([
        'textbox', 'combobox', 'listbox', 'option', 'radio', 'radiogroup',
        'checkbox', 'switch', 'button', 'spinbutton'
    ]);

    const IGNORE_UI_SELECTOR = '#ats-unified-autofill-button, #ats-agent-ghost-overlay, .ats-floating-toolbar, .ats-ask-popup';

    class AccessibilitySnapshotEngine {
        constructor(options = {}) {
            const pkg = getUniversalScannerPkg();
            this.scanner = pkg.UniversalFormScanner ? new pkg.UniversalFormScanner() : null;
            this.maxOptionsPerControl = options.maxOptionsPerControl || 25;
            this.maxSnapshotNodes = options.maxSnapshotNodes || 120;

            // Ephemeral @eN reference bindings for the current snapshot
            this.refToWeakRef = new Map();
            this.refToDirectFallback = new Map(); // Only used if global WeakRef is absent in runtime
            this.refToUid = new Map();
            this.elementToRef = new WeakMap();
            this.refDescriptors = new Map();
            this.lastSnapshot = null;
            this._inFlightScan = null;
            this._activeScanAbort = null;
        }

        _makeWeakRef(el) {
            if (typeof WeakRef === 'function') {
                return new WeakRef(el);
            }
            return { deref: () => el };
        }

        _cleanText(str) {
            return String(str || '').replace(/\s+/g, ' ').replace(/\u00a0/g, ' ').trim();
        }

        _isExtensionUi(el) {
            if (!el) return false;
            if (el.id === 'ats-unified-autofill-button' || el.id === 'ats-agent-ghost-overlay') return true;
            if (typeof el.closest === 'function') {
                const match = el.closest(IGNORE_UI_SELECTOR);
                if (match && (match.id === 'ats-unified-autofill-button' || match.id === 'ats-agent-ghost-overlay' ||
                    match.classList?.contains?.('ats-floating-toolbar') || match.classList?.contains?.('ats-ask-popup'))) {
                    return true;
                }
            }
            return false;
        }

        _isHiddenOrDisabled(el) {
            if (!el || this._isExtensionUi(el)) return true;
            if (el.disabled || el.getAttribute?.('aria-disabled') === 'true') return true;
            const rawType = String(el.type || el.getAttribute?.('type') || '').toLowerCase();
            if (el.tagName === 'INPUT' && (rawType === 'hidden' || rawType === 'submit' && !this._includeButtons)) {
                if (rawType === 'hidden') return true;
            }
            if (el.getAttribute?.('aria-hidden') === 'true') return true;
            const hiddenAncestor = typeof el.closest === 'function' ? el.closest('[aria-hidden="true"]') : null;
            if (hiddenAncestor && hiddenAncestor.getAttribute?.('aria-hidden') === 'true') return true;

            if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return true;

            if (typeof el.getBoundingClientRect === 'function') {
                const r = el.getBoundingClientRect();
                if (r && (r.width === 0 || r.height === 0)) {
                    // Allow 0x0 native radio/checkbox if associated label renders visibly
                    if (rawType === 'radio' || rawType === 'checkbox') {
                        const target = this._getChoiceClickTarget(el);
                        if (target && target !== el && typeof target.getBoundingClientRect === 'function') {
                            const tr = target.getBoundingClientRect();
                            if (tr && tr.width > 0 && tr.height > 0) return false;
                        }
                    }
                    return true;
                }
            }
            return false;
        }

        _hasPointerEventsNone(node) {
            if (!node) return false;
            try {
                if (node.style?.pointerEvents === 'none') return true;
                // Skip expensive getComputedStyle on non-interactive layout DIV/SPAN nodes
                const tag = String(node.tagName || '').toUpperCase();
                const role = String(node.getAttribute?.('role') || '').toLowerCase();
                if ((tag === 'DIV' || tag === 'SPAN') && !role && !node.hasAttribute?.('data-test-text-selectable-option')) {
                    return false;
                }
                if (typeof getComputedStyle === 'function' && typeof window !== 'undefined' && node instanceof (window.Element || Object)) {
                    const cs = getComputedStyle(node);
                    if (cs && cs.pointerEvents === 'none') return true;
                }
            } catch (e) {}
            return false;
        }

        _getChoiceClickTarget(inputEl, doc = (typeof document !== 'undefined' ? document : null)) {
            if (!inputEl) return null;
            const role = String(inputEl.getAttribute?.('role') || '').toLowerCase();
            if ((role === 'radio' || role === 'checkbox' || inputEl.tagName === 'BUTTON') && !this._hasPointerEventsNone(inputEl)) {
                return inputEl;
            }
            if (this.scanner && typeof this.scanner.getChoiceClickTarget === 'function') {
                const scanTarget = this.scanner.getChoiceClickTarget(inputEl);
                if (scanTarget && scanTarget !== inputEl && !this._hasPointerEventsNone(scanTarget)) return scanTarget;
            }
            const id = inputEl.id || inputEl.getAttribute?.('id');
            if (id && doc && typeof doc.querySelector === 'function') {
                const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
                const explicit = doc.querySelector(`label[for="${esc}"]`);
                if (explicit && !this._hasPointerEventsNone(explicit)) return explicit;
            }
            const wrap = typeof inputEl.closest === 'function' ? inputEl.closest('label, [data-test-text-selectable-option], .artdeco-pill, .radio-card') : null;
            if (wrap && !this._hasPointerEventsNone(wrap)) return wrap;
            const parentLbl = inputEl.parentElement?.querySelector?.('label, [data-test-text-selectable-option], [class*="label" i], [class*="text" i], span');
            if (parentLbl && parentLbl !== inputEl && !parentLbl.contains?.(inputEl) && !this._hasPointerEventsNone(parentLbl)) return parentLbl;
            return inputEl;
        }

        _isVisiblyRenderedChoice(el, doc) {
            if (!el) return false;
            const checkNode = (node) => {
                if (!node) return false;
                if (node.style?.display === 'none' || node.style?.visibility === 'hidden') return false;
                if (node === el && (node.style?.opacity === '0' || (node.style?.clip && /rect\(0/i.test(node.style.clip)))) return false;
                if (typeof node.getBoundingClientRect === 'function') {
                    const r = node.getBoundingClientRect();
                    if (r && (r.width <= 1 || r.height <= 1)) return false;
                }
                const cls = String(node.className || '');
                if (/\bsr-only\b|\bvisually-hidden\b/i.test(cls) && node === el) return false;
                return true;
            };
            if (checkNode(el)) return true;
            const target = this._getChoiceClickTarget(el, doc);
            if (target && target !== el && checkNode(target)) return true;
            return false;
        }

        _isSearchableCombobox(el) {
            if (this.scanner && typeof this.scanner.isSearchableCombobox === 'function') {
                return this.scanner.isSearchableCombobox(el);
            }
            if (!el) return false;
            const role = String(el.getAttribute?.('role') || '').toLowerCase();
            if (role === 'combobox') return true;
            if (el.getAttribute?.('aria-autocomplete') === 'list' || el.getAttribute?.('aria-autocomplete') === 'both') return true;
            if (el.getAttribute?.('aria-haspopup') === 'listbox' || el.hasAttribute?.('aria-expanded')) return true;
            const wrap = typeof el.closest === 'function'
                ? el.closest('.select__control, .select2-container, [data-combobox], [class*="combobox" i], [class*="autocomplete" i]')
                : null;
            return Boolean(wrap);
        }

        _computeRole(el) {
            if (!el) return null;
            const tag = String(el.tagName || '').toUpperCase();
            const explicitRole = String(el.getAttribute?.('role') || '').toLowerCase().trim();
            const rawType = String(el.type || el.getAttribute?.('type') || '').toLowerCase();

            if (explicitRole && INTERACTIVE_ROLES.has(explicitRole)) {
                return explicitRole;
            }
            if (tag === 'SELECT') return 'combobox';
            if (tag === 'TEXTAREA') return 'textbox';
            if (tag === 'BUTTON') return this._includeButtons ? 'button' : null;
            if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') return 'textbox';
            if (tag === 'INPUT') {
                if (rawType === 'radio') return 'radio';
                if (rawType === 'checkbox') return 'checkbox';
                if (rawType === 'number') return 'spinbutton';
                if (rawType === 'hidden' || rawType === 'submit' || rawType === 'reset' || rawType === 'image') {
                    return (rawType === 'submit' && this._includeButtons) ? 'button' : null;
                }
                if (this._isSearchableCombobox(el)) return 'combobox';
                return 'textbox';
            }
            if (this._includeButtons && (explicitRole === 'button' || (tag === 'A' && el.hasAttribute?.('href')))) {
                return 'button';
            }
            return null;
        }

        _computeAccessibleName(el, doc = (typeof document !== 'undefined' ? document : null)) {
            if (this.scanner && typeof this.scanner.computeAccessibleName === 'function') {
                const name = this.scanner.computeAccessibleName(el, doc);
                if (name) return this._cleanText(name);
            }
            if (!el) return '';
            const labelledBy = el.getAttribute?.('aria-labelledby');
            if (labelledBy && doc) {
                const joined = String(labelledBy).split(/\s+/).map(id => {
                    const node = doc.getElementById?.(id);
                    return node ? (node.textContent || node.innerText || '') : '';
                }).join(' ').trim();
                if (joined) return this._cleanText(joined);
            }
            const aria = el.getAttribute?.('aria-label');
            if (aria && this._cleanText(aria)) return this._cleanText(aria);

            if (el.id && doc) {
                const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
                const lbl = doc.querySelector?.(`label[for="${esc}"]`);
                if (lbl && (lbl.textContent || lbl.innerText)) return this._cleanText(lbl.textContent || lbl.innerText);
            }
            const wrapLbl = typeof el.closest === 'function' ? el.closest('label') : null;
            if (wrapLbl && wrapLbl.tagName === 'LABEL') {
                const txt = this._cleanText(wrapLbl.textContent || wrapLbl.innerText || '');
                if (txt) return txt;
            }
            const innerTxt = (el.tagName === 'BUTTON' || el.getAttribute?.('role') === 'button' || el.getAttribute?.('role') === 'option')
                ? this._cleanText(el.textContent || el.innerText || '')
                : '';
            if (innerTxt) return innerTxt;

            return this._cleanText(el.placeholder || el.getAttribute?.('placeholder') || el.name || '');
        }

        _extractOptionsForControl(el, role, doc) {
            const opts = [];
            const pushOpt = (v) => {
                const t = this._cleanText(v);
                if (!t || /^(?:select|choose|--|select an option)$/i.test(t)) return;
                if (!opts.includes(t) && opts.length < this.maxOptionsPerControl) opts.push(t);
            };

            if (el.tagName === 'SELECT' && el.options) {
                for (const o of Array.from(el.options)) {
                    pushOpt(o.textContent || o.text || o.innerText || o.value);
                }
                return opts;
            }

            if (role === 'combobox' || role === 'listbox') {
                const ctrlId = el.getAttribute?.('aria-controls') || el.getAttribute?.('aria-owns');
                const expanded = el.getAttribute?.('aria-expanded') === 'true' || role === 'listbox';
                if (ctrlId && doc) {
                    const box = doc.getElementById?.(ctrlId);
                    if (box && typeof box.querySelectorAll === 'function') {
                        Array.from(box.querySelectorAll('[role="option"], li, [data-value]') || [])
                            .forEach(o => pushOpt(o.textContent || o.innerText));
                    }
                }
                if (expanded && opts.length === 0 && doc && typeof doc.querySelectorAll === 'function') {
                    Array.from(doc.querySelectorAll('[role="listbox"] [role="option"], .select__option, .select2-results__option') || [])
                        .forEach(o => pushOpt(o.textContent || o.innerText));
                }
            }
            return opts;
        }

        _findGroupQuestionPrompt(groupContainer, fallbackInput, doc, optionEls = []) {
            // 1. aria-labelledby referenced text on radiogroup / fieldset / container
            const labelledBy = groupContainer?.getAttribute?.('aria-labelledby');
            if (labelledBy && doc) {
                const t = String(labelledBy).split(/\s+/).map(id => {
                    const node = doc.getElementById?.(id);
                    return node ? (node.textContent || node.innerText || '') : '';
                }).join(' ');
                if (this._cleanText(t)) return this._cleanText(t);
            }
            // 2. aria-label on radiogroup / fieldset / container
            const aria = groupContainer?.getAttribute?.('aria-label');
            if (this._cleanText(aria)) return this._cleanText(aria);

            // 3. <legend> or component title element inside the container
            if (groupContainer && typeof groupContainer.querySelector === 'function') {
                const heading = groupContainer.querySelector('legend, [role="heading"], label.field-label, .field-label, .question-title, [data-automation-id="questionTitle"], .fb-dash-form-element__label, [class*="question" i], [class*="prompt" i], [class*="title" i], [class*="label" i], h1, h2, h3, h4, strong, p');
                const isOptionChild = optionEls.some(o => o === heading || heading?.contains?.(o));
                if (heading && !isOptionChild && !heading.contains?.(fallbackInput)) {
                    const txt = this._cleanText(heading.textContent || heading.innerText || '');
                    if (txt && txt.length <= 220) return txt;
                }
            }

            // 4. Closest preceding visible heading, <label>, <p>, or question text block above the group
            let prev = groupContainer?.previousElementSibling || fallbackInput?.previousElementSibling;
            for (let s = 0; s < 3 && prev; s++) {
                if (!prev.querySelector?.('input, select, textarea, [role="radio"], [role="combobox"]')) {
                    const t = this._cleanText(prev.textContent || prev.innerText || '');
                    if (t && t.length <= 220) return t;
                }
                prev = prev.previousElementSibling;
            }
            const parentPrev = groupContainer?.parentElement?.previousElementSibling;
            if (parentPrev && !parentPrev.querySelector?.('input, select, textarea, [role="radio"]')) {
                const pt = this._cleanText(parentPrev.textContent || parentPrev.innerText || '');
                if (pt && pt.length <= 220) return pt;
            }

            return this._computeAccessibleName(fallbackInput, doc) || this._cleanText(fallbackInput?.name || '').replace(/[_-]+/g, ' ');
        }

        /**
         * Universal Radio Group Extraction across:
         * 1. Native <input type="radio"> (including hidden sr-only / 0x0 / opacity:0 inputs behind visible labels)
         * 2. WAI-ARIA [role="radiogroup"] / <fieldset> + [role="radio"] (<button>, <div>, component libs)
         * 3. Proximity-grouped custom option pills/buttons beneath a shared question prompt
         */
        extractAllRadioGroups(rootNode = (typeof document !== 'undefined' ? document : null)) {
            if (!rootNode) return [];
            const startRoot = rootNode.body && typeof rootNode.querySelectorAll === 'function' ? rootNode : (rootNode.body || rootNode);

            const collectScopeNodes = (root, visited = new Set(), out = [], depth = 0) => {
                if (!root || depth > 5 || visited.has(root)) return out;
                visited.add(root);
                out.push(root);
                try {
                    const all = root.querySelectorAll?.('*') || [];
                    for (let i = 0; i < all.length; i++) {
                        const node = all[i];
                        if (!node || this._isExtensionUi(node)) continue;
                        if (node.shadowRoot && node.shadowRoot.mode !== 'closed') {
                            collectScopeNodes(node.shadowRoot, visited, out, depth + 1);
                        }
                        if (node.tagName === 'IFRAME') {
                            try {
                                const childDoc = node.contentDocument || node.contentWindow?.document;
                                if (childDoc) collectScopeNodes(childDoc, visited, out, depth + 1);
                            } catch (e) {}
                        }
                    }
                } catch (e) {}
                return out;
            };

            const scopes = collectScopeNodes(startRoot);
            const seenOptionEls = new Set();
            const extractedGroups = [];
            let gIdx = 0;

            const readOptionLabel = (optEl, clickTarget, doc) => {
                const ariaLbl = optEl.getAttribute?.('aria-label') || optEl.getAttribute?.('label');
                if (ariaLbl && this._cleanText(ariaLbl)) return this._cleanText(ariaLbl);
                if (optEl.tagName === 'INPUT') {
                    const id = optEl.id || optEl.getAttribute?.('id');
                    if (id && doc?.querySelector) {
                        const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
                        const lbl = doc.querySelector(`label[for="${esc}"]`);
                        if (lbl && this._cleanText(lbl.textContent || lbl.innerText)) return this._cleanText(lbl.textContent || lbl.innerText);
                    }
                    const wrap = typeof optEl.closest === 'function' ? optEl.closest('label') : null;
                    if (wrap && wrap.tagName === 'LABEL') {
                        const wt = this._cleanText(wrap.textContent || wrap.innerText || '');
                        if (wt) return wt;
                    }
                }
                const targetTxt = clickTarget && clickTarget !== optEl
                    ? this._cleanText(clickTarget.textContent || clickTarget.innerText || '')
                    : '';
                if (targetTxt) return targetTxt;
                const selfTxt = this._cleanText(optEl.textContent || optEl.innerText || optEl.getAttribute?.('data-value') || optEl.value || '');
                return selfTxt;
            };

            const buildGroupDescriptor = (architecture, groupContainer, optionEls, doc) => {
                if (!optionEls || optionEls.length === 0) return null;
                optionEls.forEach(o => seenOptionEls.add(o));

                const primaryEl = optionEls[0];
                let groupUid = primaryEl.getAttribute?.('data-agent-uid') || primaryEl.getAttribute?.('data-agent-id') || primaryEl.dataset?.agentUid || '';
                if (!groupUid) {
                    groupUid = `rg-uid-${++gIdx}-${Math.random().toString(36).slice(2, 6)}`;
                    try {
                        primaryEl.setAttribute?.('data-agent-uid', groupUid);
                        if (!primaryEl.getAttribute?.('data-agent-id')) primaryEl.setAttribute?.('data-agent-id', groupUid);
                    } catch (e) {}
                }

                const options = optionEls.map((optEl, optionIndex) => {
                    const roleAttr = String(optEl.getAttribute?.('role') || '').toLowerCase();
                    const isNativeInput = optEl.tagName === 'INPUT' && String(optEl.type || '').toLowerCase() === 'radio';
                    const isAriaRadio = roleAttr === 'radio';
                    const clickTargetEl = isNativeInput
                        ? (this._getChoiceClickTarget(optEl, doc) || optEl)
                        : optEl;
                    const optionLabel = readOptionLabel(optEl, clickTargetEl, doc);
                    const isChecked = Boolean(
                        optEl.checked === true ||
                        optEl.getAttribute?.('aria-checked') === 'true' ||
                        clickTargetEl?.getAttribute?.('aria-checked') === 'true' ||
                        clickTargetEl?.getAttribute?.('aria-pressed') === 'true' ||
                        optEl.classList?.contains?.('selected') ||
                        optEl.classList?.contains?.('is-selected')
                    );
                    const val = optEl.getAttribute?.('data-value') || optEl.value || optionLabel;
                    return {
                        optionIndex,
                        optionLabel,
                        label: optionLabel,
                        value: val,
                        inputEl: isNativeInput ? optEl : null,
                        ariaRadioEl: isAriaRadio ? optEl : (clickTargetEl?.getAttribute?.('role') === 'radio' ? clickTargetEl : null),
                        clickTargetEl,
                        isChecked,
                        checked: isChecked
                    };
                }).filter(o => o.optionLabel);

                if (options.length === 0) return null;

                const checkedOpt = options.find(o => o.isChecked) || null;
                const questionLabel = this._findGroupQuestionPrompt(groupContainer, primaryEl, doc, optionEls);
                const required = Boolean(
                    groupContainer?.getAttribute?.('aria-required') === 'true' ||
                    optionEls.some(o => o.required || o.getAttribute?.('aria-required') === 'true') ||
                    questionLabel.includes('*') ||
                    /\brequired\b/i.test(questionLabel)
                );

                const rect = (() => {
                    const r0 = typeof primaryEl.getBoundingClientRect === 'function' ? primaryEl.getBoundingClientRect() : null;
                    if (r0 && (r0.top > 0 || r0.left > 0 || r0.width > 0 || r0.height > 0)) return r0;
                    const ct = options[0]?.clickTargetEl;
                    if (ct && typeof ct.getBoundingClientRect === 'function') return ct.getBoundingClientRect();
                    return r0;
                })();

                return {
                    uid: groupUid,
                    agentId: groupUid,
                    architecture,
                    role: 'radiogroup',
                    fieldKind: options.length === 2 && options.every(o => /^(yes|no)$/i.test(o.optionLabel)) ? 'yes_no' : 'radio_group',
                    type: 'radio',
                    inputType: 'radio',
                    name: questionLabel,
                    label: questionLabel,
                    questionLabel,
                    accessibleName: questionLabel,
                    hasAccessibleIdentity: Boolean(questionLabel),
                    state: {
                        value: checkedOpt ? checkedOpt.optionLabel : '',
                        checked: Boolean(checkedOpt),
                        expanded: false,
                        required,
                        disabled: false,
                        hasPopup: false
                    },
                    required,
                    isChoiceGroup: true,
                    isCombobox: false,
                    options,
                    optionEls,
                    groupEl: groupContainer || primaryEl.parentElement,
                    rect,
                    elementRef: primaryEl,
                    element: primaryEl
                };
            };

            for (const scopeDoc of scopes) {
                if (!scopeDoc || typeof scopeDoc.querySelectorAll !== 'function') continue;

                // 1. Native <input type="radio"> grouped by form scope + name (including sr-only / 0x0 behind visible labels)
                const nativeRadios = Array.from(scopeDoc.querySelectorAll('input[type="radio"]') || [])
                    .filter(el => (
                        el.tagName === 'INPUT' &&
                        String(el.type || '').toLowerCase() === 'radio' &&
                        !seenOptionEls.has(el) &&
                        !this._isExtensionUi(el) &&
                        !el.disabled &&
                        el.getAttribute?.('aria-hidden') !== 'true' &&
                        this._isVisiblyRenderedChoice(el, scopeDoc)
                    ));
                const nativeBuckets = new Map();
                for (const r of nativeRadios) {
                    const formEl = typeof r.closest === 'function' ? (r.closest('form') || 'root') : 'root';
                    const nameKey = r.name || r.getAttribute?.('name') || '';
                    const container = typeof r.closest === 'function'
                        ? r.closest('fieldset[data-test-form-builder-radio-button-form-component], [role="radiogroup"], fieldset, .fb-dash-form-element[data-test-form-builder-radios], .form-group, .field, .c-field, [data-automation-id="questionItem"]')
                        : r.parentElement;
                    const bucketKey = nameKey ? `${formEl === 'root' ? 'root' : 'form'}:${nameKey}` : (container || r);
                    if (!nativeBuckets.has(bucketKey)) nativeBuckets.set(bucketKey, { container, els: [] });
                    nativeBuckets.get(bucketKey).els.push(r);
                }
                for (const bucket of nativeBuckets.values()) {
                    const desc = buildGroupDescriptor('native', bucket.container, bucket.els, scopeDoc);
                    if (desc) extractedGroups.push(desc);
                }

                // 2. WAI-ARIA Radio Groups ([role="radiogroup"], LinkedIn fieldsets, & <fieldset> holding [role="radio"] / toggle buttons)
                const ariaContainers = Array.from(scopeDoc.querySelectorAll('[role="radiogroup"], fieldset, fieldset[data-test-form-builder-radio-button-form-component], .fb-dash-form-element[data-test-form-builder-radios]') || [])
                    .filter(c => (c.getAttribute?.('role') === 'radiogroup' || c.tagName === 'FIELDSET' || c.hasAttribute?.('data-test-form-builder-radio-button-form-component')) && !this._isExtensionUi(c));
                for (const container of ariaContainers) {
                    if (container.querySelector?.('input[type="radio"]')) continue; // Already grouped by native pass
                    const items = Array.from(container.querySelectorAll?.('[role="radio"], [aria-checked], [data-test-text-selectable-option], .artdeco-pill, .radio-card, button, [role="button"], [data-value]') || [])
                        .filter(el => {
                            if (seenOptionEls.has(el) || el.disabled || this._isHiddenOrDisabled(el)) return false;
                            const roleAttr = String(el.getAttribute?.('role') || '').toLowerCase();
                            if (roleAttr === 'combobox' || el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return false;
                            return roleAttr === 'radio' || el.hasAttribute?.('aria-checked') || el.hasAttribute?.('data-test-text-selectable-option') || el.classList?.contains?.('artdeco-pill') || el.classList?.contains?.('radio-card') || el.tagName === 'BUTTON' || roleAttr === 'button' || el.hasAttribute?.('data-value');
                        });
                    if (items.length >= 2 || (container.getAttribute?.('role') === 'radiogroup' && items.length >= 1)) {
                        const desc = buildGroupDescriptor('aria_radiogroup', container, items, scopeDoc);
                        if (desc) extractedGroups.push(desc);
                    }
                }
                // Standalone [role="radio"] / [aria-checked] inside radio/dialog without explicit [role="radiogroup"] wrapper
                const looseAriaRadios = Array.from(scopeDoc.querySelectorAll('[role="radio"]') || [])
                    .filter(el => el.getAttribute?.('role') === 'radio' && !seenOptionEls.has(el) && !this._isExtensionUi(el) && !this._isHiddenOrDisabled(el));
                if (looseAriaRadios.length > 0) {
                    const looseBuckets = new Map();
                    for (const el of looseAriaRadios) {
                        const container = typeof el.closest === 'function'
                            ? (el.closest('fieldset[data-test-form-builder-radio-button-form-component], [role="radiogroup"], fieldset, .form-group, .field, .c-field, [data-automation-id="questionItem"], dialog, [role="dialog"]') || el.parentElement || el)
                            : (el.parentElement || el);
                        if (!looseBuckets.has(container)) looseBuckets.set(container, []);
                        looseBuckets.get(container).push(el);
                    }
                    for (const [container, items] of looseBuckets.entries()) {
                        const desc = buildGroupDescriptor('aria_radiogroup', container, items, scopeDoc);
                        if (desc) extractedGroups.push(desc);
                    }
                }

                // 3. Proximity-Grouped Custom Radios (cards, LinkedIn pills, label-wrapped buttons beneath a shared question prompt)
                const navActionRe = /^(?:submit|next|back|previous|continue|cancel|save|apply|upload|attach|choose\s*file|skip|close|clear|remove|delete|add|edit|reset)$/i;
                const questionContainers = Array.from(scopeDoc.querySelectorAll('.form-group, .field, .c-field, [data-question], [data-automation-id="questionItem"], [data-test-form-builder-radio-button-form-component], [class*="question" i], [class*="choice" i], .yes-no-group') || [])
                    .filter(c => {
                        if (this._isExtensionUi(c)) return false;
                        const roleAttr = String(c.getAttribute?.('role') || '').toLowerCase();
                        return c.tagName !== 'INPUT' && c.tagName !== 'SELECT' && c.tagName !== 'TEXTAREA' && roleAttr !== 'combobox';
                    });
                for (const container of questionContainers) {
                    if (container.querySelector?.('input, select, textarea, [role="radiogroup"], [role="radio"], [role="combobox"], [role="checkbox"]')) continue;
                    const pills = Array.from(container.querySelectorAll?.('[data-test-text-selectable-option], .artdeco-pill, .radio-card, label, button, [role="button"], [role="option"], [data-value], .option-pill, [class*="pill" i], [class*="option" i]') || [])
                        .filter(el => {
                            if (seenOptionEls.has(el) || el.disabled || this._isHiddenOrDisabled(el)) return false;
                            if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.getAttribute?.('role') === 'combobox') return false;
                            const txt = this._cleanText(el.textContent || el.innerText || el.getAttribute?.('aria-label') || '');
                            return txt.length >= 1 && txt.length <= 80 && !navActionRe.test(txt);
                        });
                    if (pills.length >= 2 && pills.length <= 12) {
                        const promptTxt = this._findGroupQuestionPrompt(container, pills[0], scopeDoc, pills);
                        if (promptTxt && !navActionRe.test(promptTxt)) {
                            const desc = buildGroupDescriptor('proximity_pills', container, pills, scopeDoc);
                            if (desc) extractedGroups.push(desc);
                        }
                    }
                }
            }

            return extractedGroups;
        }

        /**
         * Traverse document, open shadow roots, and same-origin iframes cleanly,
         * stripping decorative wrapper nodes (<div>, <span>) unless interactive.
         */
        _collectInteractiveCandidates(rootNode, visited = new Set(), out = [], depth = 0) {
            if (!rootNode || depth > 5 || visited.has(rootNode)) return out;
            visited.add(rootNode);

            const interactiveQuery = this._includeButtons
                ? 'input:not([type="hidden"]), textarea, select, button, [role="combobox"], [role="listbox"], [role="radiogroup"], [role="radio"], [role="checkbox"], [role="switch"], [role="textbox"], [role="spinbutton"], [contenteditable="true"]'
                : 'input:not([type="hidden"]), textarea, select, button[aria-haspopup], button[role="radio"], button[role="checkbox"], button[role="switch"], [role="combobox"], [role="listbox"], [role="radiogroup"], [role="radio"], [role="checkbox"], [role="switch"], [role="textbox"], [role="spinbutton"], [contenteditable="true"]';
            try {
                if (typeof rootNode.querySelectorAll === 'function') {
                    const found = rootNode.querySelectorAll(interactiveQuery) || [];
                    for (let i = 0; i < found.length; i++) {
                        const node = found[i];
                        if (node && !visited.has(node) && !this._isExtensionUi(node)) {
                            out.push({ el: node, doc: rootNode });
                        }
                    }

                    // Inspect same-origin iframes directly without scanning all layout divs/spans
                    const iframes = rootNode.querySelectorAll('iframe, frame') || [];
                    for (let i = 0; i < iframes.length; i++) {
                        const frameEl = iframes[i];
                        if (!frameEl || this._isExtensionUi(frameEl)) continue;
                        try {
                            const childDoc = frameEl.contentDocument || frameEl.contentWindow?.document;
                            if (childDoc) {
                                this._collectInteractiveCandidates(childDoc, visited, out, depth + 1);
                            }
                        } catch (crossOriginErr) { /* Ignore cross-origin iframes */ }
                    }

                    // Descend open shadow roots via fast element walk (avoid unnecessary layout calls)
                    if (typeof document !== 'undefined' && typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
                        const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT);
                        let cur = walker.nextNode();
                        while (cur) {
                            if (cur.shadowRoot && cur.shadowRoot.mode !== 'closed' && !this._isExtensionUi(cur)) {
                                this._collectInteractiveCandidates(cur.shadowRoot, visited, out, depth + 1);
                            }
                            cur = walker.nextNode();
                        }
                    } else {
                        const all = rootNode.querySelectorAll('*') || [];
                        for (let i = 0; i < all.length; i++) {
                            const node = all[i];
                            if (node && node.shadowRoot && node.shadowRoot.mode !== 'closed' && !this._isExtensionUi(node)) {
                                this._collectInteractiveCandidates(node.shadowRoot, visited, out, depth + 1);
                            }
                        }
                    }
                }
            } catch (e) { }

            return out;
        }

        _buildCandidateDescriptor(el, doc, i, assignUid, options = {}) {
            const role = this._computeRole(el);
            if (!role || role === 'radiogroup' || role === 'radio') return null;
            if (role === 'option' && !options.includeStandaloneOptions) return null;

            const elTagUpper = String(el.tagName || '').toUpperCase();
            if (['DIV', 'SECTION', 'SPAN', 'FIELDSET', 'UL', 'LI'].includes(elTagUpper) && typeof el.querySelector === 'function') {
                if (el.querySelector('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"])')) {
                    return null;
                }
            }
            if (this._isHiddenOrDisabled(el)) return null;

            const uid = assignUid(el, i);
            const excludeUids = options.excludeUids instanceof Set ? options.excludeUids : null;
            if (excludeUids && excludeUids.has(uid)) return null;

            const name = this._computeAccessibleName(el, doc);
            const autocomplete = String(el.getAttribute?.('autocomplete') || el.autocomplete || '').trim();
            const isCombobox = role === 'combobox' || this._isSearchableCombobox(el);
            const required = Boolean(
                el.required ||
                el.hasAttribute?.('required') ||
                el.getAttribute?.('aria-required') === 'true' ||
                name.includes('*') ||
                /\brequired\b/i.test(name)
            );

            let currentVal = '';
            if (role === 'checkbox' || role === 'switch') {
                currentVal = el.checked || el.getAttribute?.('aria-checked') === 'true' ? 'checked' : 'unchecked';
            } else if (el.tagName === 'SELECT') {
                const selOpt = el.options?.[el.selectedIndex];
                const optTxt = this._cleanText(selOpt?.textContent || selOpt?.text || el.value || '');
                currentVal = /^(?:select|choose|--|select an option)$/i.test(optTxt) ? '' : optTxt;
            } else if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
                currentVal = this._cleanText(el.textContent || '');
            } else {
                currentVal = String(el.value ?? '').trim();
            }

            const extractedOpts = this._extractOptionsForControl(el, role, doc);
            const expanded = el.getAttribute?.('aria-expanded') === 'true';
            const hasPopup = Boolean(el.getAttribute?.('aria-haspopup') || isCombobox);
            const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;

            let disclosureText = '';
            if (role === 'checkbox') {
                const prev = el.closest?.('.form-group, .field, fieldset, div')?.previousElementSibling;
                if (prev && /privacy|policy|consent|agree|terms|disclosure/i.test(prev.textContent || '')) {
                    disclosureText = this._cleanText(prev.textContent || '').slice(0, 180);
                }
            }

            const fieldType = role === 'checkbox' || role === 'switch'
                ? 'checkbox'
                : (isCombobox && el.tagName !== 'SELECT'
                    ? 'custom-select'
                    : (el.tagName === 'SELECT' ? 'select' : (el.tagName === 'TEXTAREA' ? 'textarea' : (el.type || 'text'))));

            return {
                refId: '',
                uid,
                agentId: uid,
                id: el.id || '',
                domName: el.name || '',
                role,
                type: fieldType,
                inputType: String(el.type || fieldType).toLowerCase(),
                tagName: el.tagName || '',
                name: name || '',
                label: name || el.placeholder || el.name || el.id || '',
                accessibleName: name || '',
                hasAccessibleIdentity: Boolean(name),
                autocomplete,
                placeholder: el.placeholder || el.getAttribute?.('placeholder') || '',
                ariaLabel: el.getAttribute?.('aria-label') || '',
                disclosureText,
                state: {
                    value: currentVal,
                    checked: Boolean(el.checked || el.getAttribute?.('aria-checked') === 'true'),
                    expanded,
                    required,
                    disabled: Boolean(el.disabled),
                    hasPopup
                },
                required,
                isCombobox,
                isChoiceGroup: role === 'checkbox' || role === 'switch',
                options: extractedOpts,
                rect,
                elementRef: el,
                element: el,
                clickTargetEl: role === 'checkbox' ? this._getChoiceClickTarget(el) : el
            };
        }

        _finalizeSnapshotNodes(semanticNodes) {
            semanticNodes.sort((a, b) => {
                const ra = a.rect;
                const rb = b.rect;
                if (!ra || !rb) return 0;
                const dy = (ra.top || 0) - (rb.top || 0);
                if (Math.abs(dy) > 8) return dy;
                return (ra.left || 0) - (rb.left || 0);
            });

            let refCounter = 0;
            for (const descriptor of semanticNodes) {
                refCounter++;
                const refId = `e${refCounter}`;
                descriptor.refId = refId;
                const targetEl = descriptor.elementRef || descriptor.element;
                if (targetEl) {
                    this.refToWeakRef.set(refId, this._makeWeakRef(targetEl));
                    this.refToDirectFallback.set(refId, targetEl);
                    this.elementToRef.set(targetEl, refId);
                }
                this.refToUid.set(refId, descriptor.uid);
                this.refDescriptors.set(refId, descriptor);
            }

            const snapshot = {
                snapshotId: `snap_${Date.now()}`,
                nodes: semanticNodes,
                refCount: semanticNodes.length,
                text: this.serializeSnapshot({ nodes: semanticNodes })
            };
            this.lastSnapshot = snapshot;
            return snapshot;
        }

        async captureSnapshotAsync(rootNode = (typeof document !== 'undefined' ? document : null), options = {}) {
            if (this._activeScanAbort) {
                try { this._activeScanAbort.abort(); } catch (e) {}
            }
            const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            this._activeScanAbort = abortCtrl;
            const externalSignal = options.signal || null;
            const isAborted = () => Boolean(abortCtrl?.signal?.aborted || externalSignal?.aborted);

            const runPromise = (async () => {
                this._includeButtons = Boolean(options.includeButtons);
                const excludeUids = options.excludeUids instanceof Set ? options.excludeUids : new Set();

                this.refToWeakRef.clear();
                this.refToDirectFallback.clear();
                this.refToUid.clear();
                this.elementToRef = new WeakMap();
                this.refDescriptors.clear();

                if (!rootNode || isAborted()) {
                    return this.lastSnapshot || { snapshotId: `snap_${Date.now()}`, nodes: [], text: '', refCount: 0 };
                }

                const startRoot = rootNode.body && typeof rootNode.querySelectorAll === 'function' ? rootNode : (rootNode.body || rootNode);
                const rawCandidates = this._collectInteractiveCandidates(startRoot);
                const seenEls = new Set();
                const semanticNodes = [];
                let yieldCount = 0;

                const assignUid = (el, fallbackSeed) => {
                    let uid = el.getAttribute?.('data-agent-uid') || el.getAttribute?.('data-agent-id') || el.dataset?.agentUid || '';
                    if (!uid) {
                        uid = `uid-${Date.now().toString(36)}-${fallbackSeed}-${Math.random().toString(36).slice(2, 6)}`;
                        try {
                            el.setAttribute?.('data-agent-uid', uid);
                            if (!el.getAttribute?.('data-agent-id')) el.setAttribute?.('data-agent-id', uid);
                        } catch (e) {}
                    }
                    return uid;
                };

                const radioGroups = this.extractAllRadioGroups(startRoot);
                for (const rg of radioGroups) {
                    if (isAborted() || semanticNodes.length >= this.maxSnapshotNodes) break;
                    if (Array.isArray(rg.optionEls)) rg.optionEls.forEach(o => seenEls.add(o));
                    if (rg.element) seenEls.add(rg.element);
                    if (rg.groupEl) seenEls.add(rg.groupEl);
                    if (!excludeUids.has(rg.uid)) semanticNodes.push({ ...rg, refId: '' });
                }

                const CHUNK_SIZE = 40;
                const budgetMs = Number.isFinite(options.chunkBudgetMs) ? options.chunkBudgetMs : 12;
                let chunkStart = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();

                for (let i = 0; i < rawCandidates.length; i++) {
                    if (isAborted() || semanticNodes.length >= this.maxSnapshotNodes) break;
                    const { el, doc } = rawCandidates[i];
                    if (el && !seenEls.has(el)) {
                        seenEls.add(el);
                        const desc = this._buildCandidateDescriptor(el, doc, i, assignUid, options);
                        if (desc) semanticNodes.push(desc);
                    }

                    if ((i + 1) % CHUNK_SIZE === 0 && i + 1 < rawCandidates.length) {
                        const now = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                        if ((now - chunkStart) > budgetMs || options.forceChunkYield) {
                            yieldCount++;
                            await new Promise((resolve) => setTimeout(resolve, 0));
                            chunkStart = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? performance.now() : Date.now();
                        }
                    }
                }

                if (isAborted()) {
                    return { snapshotId: `snap_${Date.now()}`, nodes: [], text: '', refCount: 0, aborted: true, yieldCount };
                }

                const snap = this._finalizeSnapshotNodes(semanticNodes);
                snap.yieldCount = yieldCount;
                return snap;
            })();

            this._inFlightScan = runPromise.finally(() => {
                if (this._inFlightScan === runPromise) this._inFlightScan = null;
            });
            return this._inFlightScan;
        }

        /**
         * Capture a fresh semantic Accessibility Snapshot with ephemeral @eN refs.
         * @param {Document|Element} rootNode
         * @param {Object} options - { excludeUids: Set<string>, includeButtons: boolean }
         */
        captureSnapshot(rootNode = (typeof document !== 'undefined' ? document : null), options = {}) {
            this._includeButtons = Boolean(options.includeButtons);
            const excludeUids = options.excludeUids instanceof Set ? options.excludeUids : new Set();

            // Clear ephemeral ref map for fresh snapshot generation
            this.refToWeakRef.clear();
            this.refToDirectFallback.clear();
            this.refToUid.clear();
            this.elementToRef = new WeakMap();
            this.refDescriptors.clear();

            if (!rootNode) {
                const empty = { snapshotId: `snap_${Date.now()}`, nodes: [], text: '', refCount: 0 };
                this.lastSnapshot = empty;
                return empty;
            }

            const startRoot = rootNode.body && typeof rootNode.querySelectorAll === 'function' ? rootNode : (rootNode.body || rootNode);
            const rawCandidates = this._collectInteractiveCandidates(startRoot);

            // Deduplicate elements & collapse radiogroups cleanly
            const seenEls = new Set();
            const handledRadioKeys = new Set();
            const semanticNodes = [];
            let refCounter = 0;

            const assignUid = (el, fallbackSeed) => {
                let uid = el.getAttribute?.('data-agent-uid') || el.getAttribute?.('data-agent-id') || el.dataset?.agentUid || '';
                if (!uid) {
                    uid = `uid-${Date.now().toString(36)}-${fallbackSeed}-${Math.random().toString(36).slice(2, 6)}`;
                    try {
                        el.setAttribute?.('data-agent-uid', uid);
                        if (!el.getAttribute?.('data-agent-id')) el.setAttribute?.('data-agent-id', uid);
                    } catch (e) {}
                }
                return uid;
            };

            const nextRefId = () => {
                refCounter++;
                return `e${refCounter}`;
            };

            // 0. Run Universal Radio Group Extraction first so native/ARIA/proximity radios become single semantic radiogroup nodes
            const radioGroups = this.extractAllRadioGroups(startRoot);
            for (const rg of radioGroups) {
                if (semanticNodes.length >= this.maxSnapshotNodes) break;
                if (Array.isArray(rg.optionEls)) {
                    rg.optionEls.forEach(o => seenEls.add(o));
                }
                if (rg.element) seenEls.add(rg.element);
                if (rg.groupEl) seenEls.add(rg.groupEl);
                if (!excludeUids.has(rg.uid)) {
                    semanticNodes.push({ ...rg, refId: '' });
                }
            }

            for (let i = 0; i < rawCandidates.length; i++) {
                if (semanticNodes.length >= this.maxSnapshotNodes) break;
                const { el, doc } = rawCandidates[i];
                if (!el || seenEls.has(el)) continue;
                seenEls.add(el);

                const role = this._computeRole(el);
                if (!role || role === 'radiogroup' || role === 'radio') continue;

                // Skip decorative option nodes when parent radiogroup/listbox handles them unless standalone
                if (role === 'option' && !options.includeStandaloneOptions) continue;
                // Skip container elements (div/span/etc.) that merely wrap an actual interactive input/select/textarea
                const elTagUpper = String(el.tagName || '').toUpperCase();
                if (['DIV', 'SECTION', 'SPAN', 'FIELDSET', 'UL', 'LI'].includes(elTagUpper) && typeof el.querySelector === 'function') {
                    if (el.querySelector('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"])')) {
                        continue;
                    }
                }
                if (this._isHiddenOrDisabled(el)) continue;

                const uid = assignUid(el, i);
                if (excludeUids.has(uid)) continue;

                const name = this._computeAccessibleName(el, doc);
                const autocomplete = String(el.getAttribute?.('autocomplete') || el.autocomplete || '').trim();
                const isCombobox = role === 'combobox' || this._isSearchableCombobox(el);
                const required = Boolean(
                    el.required ||
                    el.hasAttribute?.('required') ||
                    el.getAttribute?.('aria-required') === 'true' ||
                    name.includes('*') ||
                    /\brequired\b/i.test(name)
                );

                let currentVal = '';
                if (role === 'checkbox' || role === 'switch') {
                    currentVal = el.checked || el.getAttribute?.('aria-checked') === 'true' ? 'checked' : 'unchecked';
                } else if (el.tagName === 'SELECT') {
                    const selOpt = el.options?.[el.selectedIndex];
                    const optTxt = this._cleanText(selOpt?.textContent || selOpt?.text || el.value || '');
                    currentVal = /^(?:select|choose|--|select an option)$/i.test(optTxt) ? '' : optTxt;
                } else if (el.isContentEditable || el.getAttribute?.('contenteditable') === 'true') {
                    currentVal = this._cleanText(el.textContent || '');
                } else {
                    currentVal = String(el.value ?? '').trim();
                }

                const extractedOpts = this._extractOptionsForControl(el, role, doc);
                const expanded = el.getAttribute?.('aria-expanded') === 'true';
                const hasPopup = Boolean(el.getAttribute?.('aria-haspopup') || isCombobox);
                const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;

                let disclosureText = '';
                if (role === 'checkbox') {
                    const prev = el.closest?.('.form-group, .field, fieldset, div')?.previousElementSibling;
                    if (prev && /privacy|policy|consent|agree|terms|disclosure/i.test(prev.textContent || '')) {
                        disclosureText = this._cleanText(prev.textContent || '').slice(0, 180);
                    }
                }

                const fieldType = role === 'checkbox' || role === 'switch'
                    ? 'checkbox'
                    : (isCombobox && el.tagName !== 'SELECT'
                        ? 'custom-select'
                        : (el.tagName === 'SELECT' ? 'select' : (el.tagName === 'TEXTAREA' ? 'textarea' : (el.type || 'text'))));

                const descriptor = {
                    refId: '',
                    uid,
                    agentId: uid,
                    id: el.id || '',
                    domName: el.name || '',
                    role,
                    type: fieldType,
                    inputType: String(el.type || fieldType).toLowerCase(),
                    tagName: el.tagName || '',
                    name: name || '',
                    label: name || el.placeholder || el.name || el.id || '',
                    accessibleName: name || '',
                    hasAccessibleIdentity: Boolean(name),
                    autocomplete,
                    placeholder: el.placeholder || el.getAttribute?.('placeholder') || '',
                    ariaLabel: el.getAttribute?.('aria-label') || '',
                    disclosureText,
                    state: {
                        value: currentVal,
                        checked: Boolean(el.checked || el.getAttribute?.('aria-checked') === 'true'),
                        expanded,
                        required,
                        disabled: Boolean(el.disabled),
                        hasPopup
                    },
                    required,
                    isCombobox,
                    isChoiceGroup: role === 'checkbox' || role === 'switch',
                    options: extractedOpts,
                    rect,
                    elementRef: el,
                    element: el,
                    clickTargetEl: role === 'checkbox' ? this._getChoiceClickTarget(el) : el
                };

                semanticNodes.push(descriptor);
            }

            // Sort nodes in visual reading order (top-to-bottom, left-to-right) so Shadow DOM / iframes match visual layout
            semanticNodes.sort((a, b) => {
                const ra = a.rect;
                const rb = b.rect;
                if (!ra || !rb) return 0;
                const dy = (ra.top || 0) - (rb.top || 0);
                if (Math.abs(dy) > 8) return dy;
                return (ra.left || 0) - (rb.left || 0);
            });

            // Assign sequential @eN IDs and bind WeakRef / WeakMap registries
            for (const descriptor of semanticNodes) {
                const refId = nextRefId();
                descriptor.refId = refId;
                const targetEl = descriptor.elementRef || descriptor.element;
                if (targetEl) {
                    this.refToWeakRef.set(refId, this._makeWeakRef(targetEl));
                    this.refToDirectFallback.set(refId, targetEl);
                    this.elementToRef.set(targetEl, refId);
                }
                this.refToUid.set(refId, descriptor.uid);
                this.refDescriptors.set(refId, descriptor);
            }

            const snapshot = {
                snapshotId: `snap_${Date.now()}`,
                nodes: semanticNodes,
                refCount: semanticNodes.length,
                text: this.serializeSnapshot({ nodes: semanticNodes })
            };
            this.lastSnapshot = snapshot;
            return snapshot;
        }

        /**
         * Resolve live DOM Element from '@e1' or 'e1' via WeakRef, falling back to data-agent-uid / Shadow DOM query.
         */
        resolveRef(rawRefId, root = (typeof document !== 'undefined' ? document : null)) {
            if (!rawRefId) return null;
            const refId = String(rawRefId).replace(/^@/, '').trim();
            const weakRef = this.refToWeakRef.get(refId);
            let el = weakRef && typeof weakRef.deref === 'function' ? weakRef.deref() : this.refToDirectFallback.get(refId);
            if (el && el.isConnected !== false) {
                return el;
            }

            // Re-query DOM by persistent data-agent-uid after framework re-render / askUser
            const uid = this.refToUid.get(refId) || this.refDescriptors.get(refId)?.uid;
            if (uid && root && typeof root.querySelector === 'function') {
                const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(uid) : String(uid).replace(/["\\]/g, '\\$&');
                const found = root.querySelector(`[data-agent-uid="${esc}"]`) || root.querySelector(`[data-agent-id="${esc}"]`);
                if (found) {
                    this.refToWeakRef.set(refId, this._makeWeakRef(found));
                    this.refToDirectFallback.set(refId, found);
                    return found;
                }
                // Check open shadow roots if not found on top-level root
                const all = root.querySelectorAll?.('*') || [];
                for (let i = 0; i < all.length; i++) {
                    if (all[i]?.shadowRoot && typeof all[i].shadowRoot.querySelector === 'function') {
                        const shadowHit = all[i].shadowRoot.querySelector(`[data-agent-uid="${esc}"]`) ||
                            all[i].shadowRoot.querySelector(`[data-agent-id="${esc}"]`);
                        if (shadowHit) {
                            this.refToWeakRef.set(refId, this._makeWeakRef(shadowHit));
                            this.refToDirectFallback.set(refId, shadowHit);
                            return shadowHit;
                        }
                    }
                }
            }

            return el || null;
        }

        getDescriptor(rawRefId) {
            if (!rawRefId) return null;
            const refId = String(rawRefId).replace(/^@/, '').trim();
            return this.refDescriptors.get(refId) || null;
        }

        getRefForElement(el) {
            return el ? (this.elementToRef.get(el) || null) : null;
        }

        /**
         * Serialize semantic snapshot nodes into compact, low-token accessibility text.
         */
        serializeSnapshot(snapshotOrNodes) {
            const nodes = Array.isArray(snapshotOrNodes) ? snapshotOrNodes : (snapshotOrNodes?.nodes || []);
            return nodes.map((node) => {
                const labelText = this._cleanText(node.accessibleName || node.label || node.name || '');
                const flags = [];
                if (node.state?.required || node.required) flags.push('required');
                if (node.role === 'combobox' || node.isCombobox) {
                    flags.push(`expanded=${Boolean(node.state?.expanded)}`);
                }
                if (node.role === 'checkbox' || node.role === 'switch') {
                    flags.push(`checked=${Boolean(node.state?.checked)}`);
                }
                if (!node.hasAccessibleIdentity) {
                    flags.push('unlabeled');
                }
                const flagStr = flags.length > 0 ? ` (${flags.join(', ')})` : '';

                let suffix = '';
                if (Array.isArray(node.options) && node.options.length > 0) {
                    const cap = node.options.slice(0, 12).map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                    if (cap.length > 0) {
                        suffix += ` options=${JSON.stringify(cap)}`;
                    }
                }
                if (node.role !== 'radiogroup' && node.role !== 'button') {
                    const valPreview = String(node.state?.value ?? '').replace(/"/g, '\\"').slice(0, 80);
                    suffix += ` value="${valPreview}"`;
                } else if (node.role === 'radiogroup') {
                    suffix += node.state?.value
                        ? ` checked="${String(node.state.value).replace(/"/g, '\\"')}"`
                        : ' checked=null';
                }

                return `[${node.refId}] ${node.role} "${labelText.replace(/"/g, '\\"')}"${flagStr}${suffix}`;
            }).join('\n');
        }
    }

    if (typeof window !== 'undefined') {
        window.AccessibilitySnapshotEngine = AccessibilitySnapshotEngine;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { AccessibilitySnapshotEngine };
    }
})(typeof globalThis !== 'undefined' ? globalThis : window);
