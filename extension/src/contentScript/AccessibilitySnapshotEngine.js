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

        _getChoiceClickTarget(inputEl) {
            if (this.scanner && typeof this.scanner.getChoiceClickTarget === 'function') {
                return this.scanner.getChoiceClickTarget(inputEl);
            }
            if (!inputEl) return null;
            const id = inputEl.id || inputEl.getAttribute?.('id');
            if (id && typeof document !== 'undefined') {
                const esc = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
                const explicit = document.querySelector?.(`label[for="${esc}"]`);
                if (explicit) return explicit;
            }
            const wrap = typeof inputEl.closest === 'function' ? inputEl.closest('label') : null;
            if (wrap && wrap.tagName === 'LABEL') return wrap;
            return inputEl;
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

        _findGroupQuestionPrompt(groupContainer, fallbackInput, doc) {
            if (groupContainer && typeof groupContainer.querySelector === 'function') {
                const heading = groupContainer.querySelector('legend, label.field-label, .field-label, .question-title, [class*="question" i], [class*="prompt" i], [class*="label" i], h1, h2, h3, h4, strong, p');
                if (heading && !heading.contains?.(fallbackInput)) {
                    const txt = this._cleanText(heading.textContent || heading.innerText || '');
                    if (txt && txt.length <= 220) return txt;
                }
            }
            const labelledBy = groupContainer?.getAttribute?.('aria-labelledby');
            if (labelledBy && doc) {
                const t = String(labelledBy).split(/\s+/).map(id => doc.getElementById?.(id)?.textContent || '').join(' ');
                if (this._cleanText(t)) return this._cleanText(t);
            }
            const aria = groupContainer?.getAttribute?.('aria-label');
            if (this._cleanText(aria)) return this._cleanText(aria);

            // Check preceding sibling of group container if inside a wrapper
            const prev = groupContainer?.previousElementSibling;
            if (prev && !prev.querySelector?.('input, select, textarea, [role="radio"]')) {
                const t = this._cleanText(prev.textContent || prev.innerText || '');
                if (t && t.length <= 220) return t;
            }
            return this._computeAccessibleName(fallbackInput, doc) || this._cleanText(fallbackInput?.name || '').replace(/[_-]+/g, ' ');
        }

        /**
         * Traverse document, open shadow roots, and same-origin iframes cleanly,
         * stripping decorative wrapper nodes (<div>, <span>) unless interactive.
         */
        _collectInteractiveCandidates(rootNode, visited = new Set(), out = [], depth = 0) {
            if (!rootNode || depth > 5 || visited.has(rootNode)) return out;
            visited.add(rootNode);

            const interactiveQuery = 'input, textarea, select, button, [role="combobox"], [role="listbox"], [role="radiogroup"], [role="radio"], [role="checkbox"], [role="switch"], [role="textbox"], [role="spinbutton"], [contenteditable="true"]';
            try {
                if (typeof rootNode.querySelectorAll === 'function') {
                    const found = rootNode.querySelectorAll(interactiveQuery) || [];
                    for (let i = 0; i < found.length; i++) {
                        if (!visited.has(found[i]) && !this._isExtensionUi(found[i])) {
                            out.push({ el: found[i], doc: rootNode });
                        }
                    }

                    // Descend open shadowRoots and accessible same-origin iframes via * scan
                    const all = rootNode.querySelectorAll('*') || [];
                    for (let i = 0; i < all.length; i++) {
                        const node = all[i];
                        if (!node || this._isExtensionUi(node)) continue;
                        if (node.shadowRoot && node.shadowRoot.mode !== 'closed') {
                            this._collectInteractiveCandidates(node.shadowRoot, visited, out, depth + 1);
                        }
                        if (node.tagName === 'IFRAME') {
                            try {
                                const childDoc = node.contentDocument || node.contentWindow?.document;
                                if (childDoc) {
                                    this._collectInteractiveCandidates(childDoc, visited, out, depth + 1);
                                }
                            } catch (crossOriginErr) { /* Ignore cross-origin iframes */ }
                        }
                    }
                }
            } catch (e) { }

            return out;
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

            for (let i = 0; i < rawCandidates.length; i++) {
                if (semanticNodes.length >= this.maxSnapshotNodes) break;
                const { el, doc } = rawCandidates[i];
                if (!el || seenEls.has(el)) continue;
                seenEls.add(el);

                const role = this._computeRole(el);
                if (!role) continue;

                // Group [role="radiogroup"] or grouped native/ARIA radios into a single radiogroup node
                if (role === 'radiogroup' || role === 'radio') {
                    const groupContainer = role === 'radiogroup'
                        ? el
                        : (typeof el.closest === 'function'
                            ? el.closest('[role="radiogroup"], fieldset, .form-group, .field, .c-field, [data-automation-id="questionItem"]')
                            : null);

                    const radioName = el.name || el.getAttribute?.('name') || '';
                    const groupKey = radioName ? `name:${radioName}` : (groupContainer ? groupContainer : el);
                    if (handledRadioKeys.has(groupKey)) continue;
                    handledRadioKeys.add(groupKey);

                    let optionEls = [];
                    if (radioName && doc && typeof doc.querySelectorAll === 'function') {
                        optionEls = Array.from(doc.querySelectorAll(`input[type="radio"][name="${(typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(radioName) : radioName}"]`) || []);
                    }
                    if (optionEls.length === 0 && groupContainer && typeof groupContainer.querySelectorAll === 'function') {
                        optionEls = Array.from(groupContainer.querySelectorAll('input[type="radio"], [role="radio"], button') || []);
                    }
                    if (optionEls.length === 0 && role === 'radio') {
                        // Gather sibling radio candidates from rawCandidates with matching parent container
                        optionEls = rawCandidates
                            .filter(c => c.el === el || (c.el.type === 'radio' && c.el.name && c.el.name === radioName) ||
                                (c.el.getAttribute?.('role') === 'radio' && c.el.parentElement && c.el.parentElement === el.parentElement))
                            .map(c => c.el);
                    }
                    if (optionEls.length === 0) optionEls = [el];
                    optionEls.forEach(o => seenEls.add(o));

                    const primaryEl = optionEls[0] || el;
                    const groupUid = assignUid(primaryEl, i);
                    if (excludeUids.has(groupUid)) continue;

                    const groupOptions = optionEls.map((optEl) => {
                        const clickTarget = this._getChoiceClickTarget(optEl) || optEl;
                        const optLabel = this._computeAccessibleName(optEl, doc) ||
                            this._cleanText(clickTarget?.textContent || clickTarget?.innerText || optEl.value || '');
                        const isChecked = Boolean(optEl.checked || optEl.getAttribute?.('aria-checked') === 'true');
                        return {
                            value: optEl.value || optLabel,
                            label: optLabel,
                            checked: isChecked,
                            inputEl: optEl,
                            clickTargetEl: clickTarget
                        };
                    }).filter(o => o.label);

                    if (groupOptions.length === 0) continue;

                    const checkedOpt = groupOptions.find(o => o.checked);
                    const questionLabel = this._findGroupQuestionPrompt(groupContainer, primaryEl, doc);
                    const required = Boolean(
                        el.required ||
                        primaryEl.required ||
                        groupContainer?.getAttribute?.('aria-required') === 'true' ||
                        optionEls.some(o => o.required || o.getAttribute?.('aria-required') === 'true') ||
                        questionLabel.includes('*') ||
                        /\brequired\b/i.test(questionLabel)
                    );

                    const radioRect = (() => {
                        const r0 = typeof primaryEl.getBoundingClientRect === 'function' ? primaryEl.getBoundingClientRect() : null;
                        if (r0 && (r0.top > 0 || r0.left > 0 || r0.width > 0 || r0.height > 0)) return r0;
                        const ct = groupOptions[0]?.clickTargetEl;
                        if (ct && typeof ct.getBoundingClientRect === 'function') return ct.getBoundingClientRect();
                        return r0;
                    })();

                    const descriptor = {
                        refId: '',
                        uid: groupUid,
                        agentId: groupUid,
                        role: 'radiogroup',
                        fieldKind: groupOptions.length === 2 && groupOptions.every(o => /^(yes|no)$/i.test(o.label)) ? 'yes_no' : 'radio_group',
                        type: 'radio',
                        inputType: 'radio',
                        name: questionLabel,
                        label: questionLabel,
                        questionLabel,
                        accessibleName: questionLabel,
                        hasAccessibleIdentity: Boolean(questionLabel),
                        state: {
                            value: checkedOpt ? checkedOpt.label : '',
                            checked: Boolean(checkedOpt),
                            expanded: false,
                            required,
                            disabled: false,
                            hasPopup: false
                        },
                        required,
                        isChoiceGroup: true,
                        isCombobox: false,
                        options: groupOptions,
                        rect: radioRect,
                        elementRef: primaryEl,
                        element: primaryEl
                    };

                    semanticNodes.push(descriptor);
                    continue;
                }

                // Skip decorative option nodes when parent radiogroup/listbox handles them unless standalone
                if (role === 'option' && !options.includeStandaloneOptions) continue;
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
                } else if (node.role === 'radiogroup' && node.state?.value) {
                    suffix += ` selected="${String(node.state.value).replace(/"/g, '\\"')}"`;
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
