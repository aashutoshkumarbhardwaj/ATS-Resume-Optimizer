/**
 * Application Understanding Engine
 * Intelligently detects, classifies, and fills job application forms
 * Supports multiple ATS platforms and custom forms
 */

class ApplicationUnderstandingEngine {
    constructor() {
        this.detectedFields = [];
        this.formStructure = null;
        this.platformDetector = new PlatformDetector();
        this.fieldClassifier = new FieldClassifier();
        this.optionMatcher = new IntelligentOptionMatcher();
        this.learningEngine = new LearningEngine();
        const ScannerCls = (typeof window !== 'undefined' && window.UniversalFormScanner) ||
            (typeof UniversalFormScanner !== 'undefined' ? UniversalFormScanner : null) ||
            (typeof require === 'function' ? (() => { try { return require('./agent/UniversalFormScanner.js').UniversalFormScanner; } catch (e) { return null; } })() : null);
        this.scanner = ScannerCls ? new ScannerCls() : null;
        const SnapshotCls = (typeof window !== 'undefined' && window.AccessibilitySnapshotEngine) ||
            (typeof AccessibilitySnapshotEngine !== 'undefined' ? AccessibilitySnapshotEngine : null) ||
            (typeof require === 'function' ? (() => { try { return require('./AccessibilitySnapshotEngine.js').AccessibilitySnapshotEngine; } catch (e) { return null; } })() : null);
        this.snapshotEngine = SnapshotCls ? new SnapshotCls() : null;
    }

    getAccessibilitySnapshot(rootNode = (typeof document !== 'undefined' ? document : null), options = {}) {
        if (!this.snapshotEngine) return { snapshotId: 'snap_none', nodes: [], text: '', refCount: 0 };
        return this.snapshotEngine.captureSnapshot(rootNode, options);
    }

    /**
     * Main entry point - Detect and understand the entire application form
     */
    async analyzeApplication() {
        console.log('[AUE] 🚀 Starting application analysis...');

        try {
            // Step 1: Detect platform
            const platform = this.platformDetector.detect();
            console.log('[AUE] 📍 Platform detected:', platform);

            // Step 2: Detect all form fields
            const fields = await this.detectAllFields();
            console.log(`[AUE] 📋 Detected ${fields.length} fields`);

            // Step 3: Classify semantic intent
            const classifiedFields = await this.classifyFields(fields);
            console.log(`[AUE] 🧠 Classified ${classifiedFields.length} fields`);

            // Step 4: Build structured representation
            this.formStructure = this.buildFormStructure(classifiedFields, platform);
            console.log('[AUE] 📦 Form structure built');

            return this.formStructure;
        } catch (error) {
            console.error('[AUE] ❌ Analysis error:', error);
            throw error;
        }
    }

    /**
     * Detect all form fields on the page
     */
    async detectAllFields() {
        const fields = [];
        const selectors = [
            // Standard HTML inputs (exclude hidden and aria-hidden accessibility inputs)
            'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([aria-hidden="true"])',
            'textarea:not([aria-hidden="true"])',
            'select:not([aria-hidden="true"])',
            // Contenteditable & ARIA controls
            '[contenteditable="true"]',
            '[role="textbox"]',
            '[role="combobox"]',
            '[role="listbox"]',
            '[role="radio"]',
            '[role="checkbox"]',
            '[role="switch"]',
            '.yes-no-group button',
            '[role="radiogroup"] button',
            '[aria-haspopup="listbox"]',
            // Explicit custom dropdown trigger controls
            '[data-automation-id="selectOption"]',
            '[data-testid*="select"]'
        ];

        const allSelector = selectors.join(',');
        const rawElements = this.collectElementsDeep(document, allSelector);

        // Sort elements strictly by visual page coordinates (top-to-bottom, then left-to-right)
        const scrollY = (typeof window !== 'undefined' ? window.scrollY : 0);
        const scrollX = (typeof window !== 'undefined' ? window.scrollX : 0);

        // Helper to determine true visual coordinate even if element is inside an iframe or hidden behind a styled <label>
        const getTrueVisualCoords = (el) => {
            if (!el) return { top: 0, left: 0 };
            let target = el;
            let rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0, left: 0, width: 0, height: 0 };
            if ((el.type === 'radio' || el.type === 'checkbox') && (!rect || rect.width === 0 || rect.height === 0)) {
                const clickTarget = this.getChoiceClickTarget(el);
                if (clickTarget && clickTarget.getBoundingClientRect) {
                    target = clickTarget;
                    rect = clickTarget.getBoundingClientRect();
                }
            }
            let top = (rect.top || 0) + scrollY;
            let left = (rect.left || 0) + scrollX;
            try {
                const win = target.ownerDocument ? target.ownerDocument.defaultView : null;
                if (win && win !== window && win.frameElement && win.frameElement.getBoundingClientRect) {
                    const fRect = win.frameElement.getBoundingClientRect();
                    top += (fRect.top || 0);
                    left += (fRect.left || 0);
                }
            } catch (e) { }
            return { top, left };
        };

        rawElements.sort((a, b) => {
            if (a === b) return 0;
            const coordA = getTrueVisualCoords(a);
            const coordB = getTrueVisualCoords(b);

            // If elements are on the same visual row (within 24px), sort left-to-right
            if (Math.abs(coordA.top - coordB.top) <= 24) {
                return coordA.left - coordB.left;
            }

            // Otherwise, sort strictly top-to-bottom
            return coordA.top - coordB.top;
        });

        for (const element of rawElements) {
            if (!element || element.type === 'hidden' || (element.getAttribute && String(element.getAttribute('type') || '').toLowerCase() === 'hidden')) {
                continue;
            }
            // Guard: Ignore container elements that already encapsulate a visible child input/select/textarea
            if (['DIV', 'SECTION', 'FIELDSET', 'UL', 'LI', 'SPAN'].includes(element.tagName)) {
                if (element.querySelector && element.querySelector('input:not([type="hidden"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [contenteditable="true"]')) {
                    continue;
                }
            }

            if (this.isVisible(element) && this.isJobApplicationField(element) && !this.isDuplicate(element, fields)) {
                const fieldData = await this.extractFieldData(element);
                if (fieldData) {
                    fields.push(fieldData);
                }
            }
        }

        return fields;
    }

    /**
     * Collect elements deeply across document, accessible child iframes, and open shadow roots
     */
    collectElementsDeep(rootNode = document, selector = '', collected = [], visited = new Set(), depth = 0) {
        if (!rootNode || depth > 5 || visited.has(rootNode)) return collected;
        visited.add(rootNode);

        try {
            // 1. Direct query inside rootNode
            if (typeof rootNode.querySelectorAll === 'function') {
                const els = rootNode.querySelectorAll(selector);
                for (let i = 0; i < els.length; i++) {
                    collected.push(els[i]);
                }
            }

            // 2. Traverse shadow roots for Web Components
            const allNodes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
            for (let i = 0; i < allNodes.length; i++) {
                const node = allNodes[i];
                if (node && node.shadowRoot && !visited.has(node.shadowRoot)) {
                    this.collectElementsDeep(node.shadowRoot, selector, collected, visited, depth + 1);
                }
            }

            // 3. Traverse accessible child iframes
            const iframes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('iframe, frame') : [];
            for (let i = 0; i < iframes.length; i++) {
                try {
                    const iframe = iframes[i];
                    const iframeDoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
                    if (iframeDoc && !visited.has(iframeDoc)) {
                        this.collectElementsDeep(iframeDoc, selector, collected, visited, depth + 1);
                    }
                } catch (frameErr) {
                    // Cross-origin iframe: protected by browser SOP
                }
            }
        } catch (e) {
            console.warn('[AUE] Error traversing deep DOM nodes:', e);
        }

        return collected;
    }

    /**
     * Extract comprehensive data from a single field
     */
    async extractFieldData(element) {
        const type = this.detectFieldType(element);
        const ariaLabel = element.getAttribute ? (element.getAttribute('aria-label') || '') : '';
        const accessibleName = (this.scanner && typeof this.scanner.computeAccessibleName === 'function')
            ? this.scanner.computeAccessibleName(element)
            : '';
        let label = this.extractLabel(element) || accessibleName;
        const uid = (element.getAttribute && (element.getAttribute('data-agent-uid') || element.getAttribute('data-agent-id'))) ||
            (this.scanner ? `agent-uid-${++this.scanner._uidCounter}-${Math.random().toString(36).slice(2, 6)}` : (element.id || this.generateFieldId(element)));
        if (typeof element.setAttribute === 'function') {
            try {
                element.setAttribute('data-agent-uid', uid);
                if (!element.getAttribute('data-agent-id')) element.setAttribute('data-agent-id', uid);
            } catch (e) { }
        }
        const fieldData = {
            element,
            elementRef: element,
            uid,
            agentId: uid,
            id: element.id || this.generateFieldId(element),
            type,
            label,
            accessibleName: accessibleName || label,
            autocomplete: String(element.getAttribute?.('autocomplete') || '').trim().toLowerCase(),
            placeholder: element.placeholder || '',
            name: element.name || '',
            required: this.isRequired(element),
            value: this.getCurrentValue(element),
            section: this.detectSection(element),
            ariaLabel,
            options: [],
            metadata: {}
        };
        if (this.scanner && this.scanner.registry) {
            this.scanner.registry.set(element, fieldData);
            this.scanner.uidMap.set(uid, element);
        }

        // Extract options for select/radio/checkbox fields
        if (['select', 'radio', 'checkbox', 'custom-select'].includes(fieldData.type)) {
            fieldData.options = await this.extractOptions(element, fieldData.type);
            if (fieldData.type === 'radio') {
                const optTexts = fieldData.options.map(o => String(o.label || o.value || '').trim().toLowerCase());
                fieldData.fieldKind = (optTexts.length === 2 && optTexts.includes('yes') && optTexts.includes('no')) ? 'yes_no' : 'radio_group';
            } else if (fieldData.type === 'checkbox') {
                const container = this.closestCrossingShadow(element, 'fieldset, [role="group"], [role="checkboxgroup"], .checkbox-group');
                const siblingCheckboxes = container && typeof container.querySelectorAll === 'function'
                    ? container.querySelectorAll('input[type="checkbox"], [role="checkbox"]')
                    : [];
                if (siblingCheckboxes && siblingCheckboxes.length > 1) {
                    fieldData.fieldKind = 'checkbox_group';
                } else {
                    fieldData.fieldKind = 'checkbox_single';
                    fieldData.checkboxLabel = this.extractOptionLabel(element) || label;
                    fieldData.disclosureText = this.extractDisclosureText(element);
                    if (fieldData.disclosureText && /^(?:i\s*agree|agree|accept|yes|confirm|acknowledge)$/i.test(String(fieldData.checkboxLabel || '').trim())) {
                        fieldData.questionLabel = `${fieldData.checkboxLabel} — ${fieldData.disclosureText.slice(0, 140)}`;
                    }
                }
            }
        }

        // Extract additional metadata
        fieldData.metadata = {
            xpath: this.getXPath(element),
            classList: element.classList ? Array.from(element.classList) : [],
            dataAttributes: this.getDataAttributes(element),
            validationRules: this.extractValidationRules(element)
        };

        return fieldData;
    }

    /**
     * Detect whether an element is a searchable combobox / custom autocomplete dropdown
     */
    isSearchableCombobox(element) {
        if (!element || element.tagName !== 'INPUT') return false;
        const type = String(element.type || 'text').toLowerCase();
        if (['hidden', 'radio', 'checkbox', 'file', 'submit', 'button', 'reset', 'password'].includes(type)) {
            return false;
        }
        const getAttr = (k) => (typeof element.getAttribute === 'function' ? element.getAttribute(k) : null);
        const role = String(getAttr('role') || '').toLowerCase();
        const ariaAuto = getAttr('aria-autocomplete');
        const ariaPopup = String(getAttr('aria-haspopup') || '').toLowerCase();
        const ariaExpanded = getAttr('aria-expanded');

        if (role === 'combobox' || (ariaAuto && ariaAuto !== 'none') || ariaPopup === 'listbox' || ariaExpanded !== null) {
            return true;
        }
        if (typeof element.closest === 'function') {
            const wrapper = element.closest('.select__control, .select__input-container, .select2-container, [data-combobox], [role="combobox"]');
            if (wrapper) {
                const wCls = typeof wrapper.className === 'string' ? wrapper.className.toLowerCase() : '';
                const wRole = String(wrapper.getAttribute?.('role') || '').toLowerCase();
                const wCombo = wrapper.getAttribute?.('data-combobox');
                if (wRole === 'combobox' || (wCombo !== null && wCombo !== undefined) || /select__control|select__input-container|select2-container/.test(wCls)) {
                    return true;
                }
            }
        }
        const parent = element.parentElement;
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
     * Detect field type (including custom component types)
     */
    detectFieldType(element) {
        // Standard HTML types
        if (element.tagName === 'INPUT') {
            if (this.isSearchableCombobox(element)) {
                return 'custom-select';
            }
            return element.type || 'text';
        }
        if (element.tagName === 'TEXTAREA') {
            return 'textarea';
        }
        if (element.tagName === 'SELECT') {
            return 'select';
        }

        // Custom select & dropdown components (React Select, MUI, Ant Design, MS Forms, Google Forms)
        const classList = element.classList ? Array.from(element.classList).join(' ').toLowerCase() : '';
        const role = element.getAttribute ? (element.getAttribute('role') || '').toLowerCase() : '';
        const hasPopup = element.getAttribute ? element.getAttribute('aria-haspopup') : '';

        if (role === 'radio' || element.tagName === 'SPL-RADIO') {
            return 'radio';
        }
        if (element.tagName === 'BUTTON' && element.closest && element.closest('[role="radiogroup"], .yes-no-group')) {
            return 'radio';
        }
        if (role === 'checkbox' || role === 'switch' || element.tagName === 'SPL-CHECKBOX') {
            return 'checkbox';
        }
        if (role === 'combobox' || role === 'listbox' || hasPopup === 'listbox' || classList.includes('select') || classList.includes('dropdown')) {
            return 'custom-select';
        }
        if (role === 'textbox' || element.hasAttribute('contenteditable')) {
            return 'contenteditable';
        }
        if (classList.includes('date') || element.type === 'date') {
            return 'date';
        }

        return 'text';
    }

    /**
     * Check if extracted label is a useless generic framework placeholder or counter
     */
    isGenericLabel(text) {
        if (!text) return true;
        const norm = text.trim().toLowerCase();
        if (/^\d+\s*\/\s*\d+$/.test(norm)) return true; // Character counters like "0/200"
        if (/^(?:spl[\s_-]*(?:input|textarea|select)|question|input|field)[\s_-]*\d*$/i.test(norm)) return true;
        return /^(?:single\s*line\s*text|multi\s*line\s*text|text\s*box|text\s*input|text|input|text\s*question|choice\s*question|rating|date|please\s*enter\s*your\s*answer|enter\s*your\s*answer|please\s*enter\s*a\s*url|enter\s*a\s*url|required|\*+)$/i.test(norm);
    }

    /**
     * Get parent element, seamlessly crossing Shadow DOM boundaries via rootNode.host
     */
    getParentCrossingShadow(node) {
        if (!node) return null;
        if (node.parentElement) return node.parentElement;
        const root = typeof node.getRootNode === 'function' ? node.getRootNode() : null;
        if (root && root.host) return root.host;
        return null;
    }

    /**
     * Equivalent to element.closest(selector) that crosses Shadow DOM boundaries
     */
    closestCrossingShadow(node, selector) {
        let cur = node;
        while (cur) {
            if (typeof cur.matches === 'function') {
                try {
                    if (cur.matches(selector)) return cur;
                } catch (e) { }
            }
            cur = this.getParentCrossingShadow(cur);
        }
        return null;
    }

    /**
     * Clean trailing character counters (e.g. "0/200") and excess whitespace from extracted question text
     */
    stripQuestionNoise(text) {
        if (!text) return '';
        return this.cleanText(text)
            .replace(/\s*\d+\s*\/\s*\d+\s*$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    /**
     * Extract label text for a field (comprehensive approach, including Shadow DOM & SmartRecruiters)
     */
    extractLabel(element) {
        if (!element) return '';

        // 0. Check Shadow DOM host (e.g. SmartRecruiters <spl-input label="...">, <spl-textarea>)
        const root = typeof element.getRootNode === 'function' ? element.getRootNode() : null;
        if (root && root.host) {
            const host = root.host;
            const hostLabel = host.getAttribute('label') || host.getAttribute('aria-label');
            if (hostLabel) {
                const cleaned = this.stripQuestionNoise(hostLabel);
                if (cleaned && !this.isGenericLabel(cleaned)) return cleaned;
            }
            // Check light DOM children of the host (e.g. <label slot="label"> or <span slot="label">)
            if (typeof host.querySelector === 'function') {
                const slottedLabel = host.querySelector('[slot="label"], label, .label, [class*="label" i], [class*="question" i]');
                if (slottedLabel) {
                    const cleaned = this.stripQuestionNoise(slottedLabel.textContent);
                    if (cleaned && !this.isGenericLabel(cleaned)) return cleaned;
                }
            }
        }

        // 1. Direct control label associations first (prevents composite containers like Country * + Phone * from colliding)
        // 1a. Try associated HTML label (<label for="id">)
        if (element.id) {
            const searchRoot = root && typeof root.querySelector === 'function' ? root : document;
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(element.id) : element.id;
            let label = searchRoot.querySelector(`label[for="${escId}"]`);
            if (!label && searchRoot !== document) {
                label = document.querySelector(`label[for="${escId}"]`);
            }
            if (label) {
                const text = this.stripQuestionNoise(label.textContent);
                if (text && !this.isGenericLabel(text)) return text;
            }
        }

        // 1b. Try wrapping <label> (crossing Shadow DOM)
        const parentLabel = this.closestCrossingShadow(element, 'label');
        if (parentLabel) {
            const text = this.stripQuestionNoise(parentLabel.textContent.replace(element.textContent || '', ''));
            if (text && !this.isGenericLabel(text)) return text;
        }

        // 1c. Try aria-labelledby (handles multi-id lists, filters out boilerplate helper IDs)
        const labelledBy = element.getAttribute('aria-labelledby');
        if (labelledBy) {
            const ids = labelledBy.split(/\s+/).filter(Boolean);
            const textParts = ids.map(id => {
                const el = (root && typeof root.getElementById === 'function' ? root.getElementById(id) : null) || document.getElementById(id);
                return el ? this.stripQuestionNoise(el.textContent) : '';
            }).filter(t => t && !this.isGenericLabel(t) && !/^(?:please\s*enter|required|\*+)$/i.test(t));
            if (textParts.length > 0) return textParts.join(' ');
        }

        // 1d. Try aria-label (skip generic screen-reader types like "Single line text" or "Select...")
        const ariaLabel = element.getAttribute('aria-label');
        if (ariaLabel) {
            const cleanAria = this.stripQuestionNoise(ariaLabel);
            if (cleanAria && !this.isGenericLabel(cleanAria)) return cleanAria;
        }

        // 2. Check dedicated question containers ONLY when container does not hold multiple independent non-radio controls
        const questionContainer = this.closestCrossingShadow(
            element,
            '[data-automation-id="questionItem"], [data-item-id], .office-form-question, .freebirdFormviewerViewNumberedItemContainer, [role="listitem"], .form-group, .field, [class*="questionItem"], [class*="question" i], [data-test*="question" i], [data-qa*="question" i], spl-input, spl-textarea, spl-select, spl-radio-group'
        );
        if (questionContainer) {
            const innerControls = typeof questionContainer.querySelectorAll === 'function'
                ? Array.from(questionContainer.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [role="combobox"]'))
                : [];
            const isCompositeMultiControl = innerControls.length > 1;
            if (!isCompositeMultiControl) {
                const titleEls = questionContainer.querySelectorAll('[data-automation-id="questionTitle"], [role="heading"], h1, h2, h3, h4, label, .office-form-question-title, [class*="questionTitle"], [class*="question-text" i], [class*="title" i], [class*="label" i]');
                for (const titleEl of titleEls) {
                    if (titleEl === element || (typeof titleEl.contains === 'function' && titleEl.contains(element))) continue;
                    const titleText = this.stripQuestionNoise(titleEl.textContent);
                    if (titleText && !this.isGenericLabel(titleText)) return titleText;
                }
                // Check previous sibling of the custom element / container if title wasn't inside
                let prev = questionContainer.previousElementSibling;
                for (let s = 0; s < 2 && prev; s++) {
                    if (!prev.querySelector || !prev.querySelector('input, select, textarea')) {
                        const prevText = this.stripQuestionNoise(prev.textContent);
                        if (prevText && prevText.length < 500 && !this.isGenericLabel(prevText)) return prevText;
                    }
                    prev = prev.previousElementSibling;
                }
                const containerText = this.stripQuestionNoise((questionContainer.textContent || '').replace(element.textContent || '', ''));
                if (containerText && containerText.length < 500 && !this.isGenericLabel(containerText)) return containerText;
            }
        }

        // 3. Look for nearby text across Shadow DOM BEFORE falling back to placeholder/name/id
        const nearby = this.extractNearbyText(element);
        if (nearby && !this.isGenericLabel(nearby)) return nearby;

        // 4. Composite Country / Phone semantic isolation fallback
        if (String(element.type || '').toLowerCase() === 'tel') return 'Phone';
        if (this.isSearchableCombobox(element) && typeof element.closest === 'function' && element.closest('[class*="country" i], .iti__country, [data-field*="country" i]')) {
            return 'Country';
        }

        // 7. Try placeholder (if non-generic)
        if (element.placeholder) {
            const cleanPlaceholder = this.stripQuestionNoise(element.placeholder);
            if (cleanPlaceholder && !this.isGenericLabel(cleanPlaceholder)) return cleanPlaceholder;
        }

        // 8. Try name attribute (convert to human-readable)
        if (element.name) {
            const cleanName = this.stripQuestionNoise(element.name.replace(/[_-]/g, ' '));
            if (cleanName && !this.isGenericLabel(cleanName)) return cleanName;
        }

        return '';
    }

    /**
     * Extract nearby text to determine field label (crosses Shadow DOM + 2D visual proximity)
     */
    extractNearbyText(element) {
        // Check immediate previous sibling directly first (e.g. <label>Phone *</label><input type="tel"> inside composite group)
        let directPrev = element.previousElementSibling;
        while (directPrev && directPrev.tagName !== 'FORM') {
            if (!directPrev.querySelector || !directPrev.querySelector('input:not([type="hidden"]), select, textarea, [role="combobox"]')) {
                if (['LABEL', 'SPAN', 'DIV', 'P', 'DT', 'TH', 'LEGEND', 'STRONG'].includes(directPrev.tagName)) {
                    const text = this.stripQuestionNoise(directPrev.textContent);
                    if (text && text.length < 500 && !this.isGenericLabel(text)) {
                        return text;
                    }
                }
            }
            directPrev = directPrev.previousElementSibling;
        }

        // Walk up parents (up to 6 levels, crossing Shadow DOM) ONLY while container encloses at most 1 non-radio control
        let parent = this.getParentCrossingShadow(element);
        for (let i = 0; i < 6 && parent; i++) {
            if (parent.tagName === 'BODY' || parent.tagName === 'HTML' || parent.tagName === 'FORM') break;
            const innerControls = typeof parent.querySelectorAll === 'function'
                ? Array.from(parent.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([aria-hidden="true"]), select:not([aria-hidden="true"]), textarea:not([aria-hidden="true"]), [role="combobox"]'))
                : [];
            if (innerControls.length > 1) {
                break;
            }
            if (typeof parent.querySelectorAll === 'function') {
                const titleEls = parent.querySelectorAll('[role="heading"], h1, h2, h3, h4, label, p, [class*="title" i], [class*="label" i], [class*="question" i]');
                for (const titleEl of titleEls) {
                    if (titleEl === element || (typeof titleEl.contains === 'function' && titleEl.contains(element))) continue;
                    const titleText = this.stripQuestionNoise(titleEl.textContent);
                    if (titleText && textLenValid(titleText) && !this.isGenericLabel(titleText)) return titleText;
                }
            }
            // Check previous sibling of parent (very common when label/question sits above <spl-input> wrapper)
            let prev = parent.previousElementSibling;
            if (prev && (!prev.querySelector || !prev.querySelector('input, select, textarea'))) {
                const prevText = this.stripQuestionNoise(prev.textContent);
                if (prevText && prevText.length > 0 && prevText.length < 500 && !this.isGenericLabel(prevText)) {
                    return prevText;
                }
            }
            const text = this.stripQuestionNoise(parent.innerText || parent.textContent);
            if (text && text.length > 0 && text.length < 500 && !this.isGenericLabel(text)) {
                return text;
            }
            parent = this.getParentCrossingShadow(parent);
        }

        return '';
        function textLenValid(t) { return t.length < 500; }
    }

    /**
     * Extract the discrete option label for a radio button or checkbox item
     * (e.g. "Yes", "No", "Male", "Female"), avoiding the enclosing question title.
     */
    extractOptionLabel(input) {
        if (!input) return '';

        // 1. Attribute labels (aria-label, data-value, label)
        const aria = input.getAttribute && (input.getAttribute('aria-label') || input.getAttribute('label'));
        if (aria && aria.trim().length < 80 && !this.isGenericLabel(aria)) return aria.trim();

        // 2. Explicit <label for="id">
        if (input.id) {
            const root = typeof input.getRootNode === 'function' ? input.getRootNode() : null;
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : document;
            const labelEl = searchRoot.querySelector(`label[for="${CSS.escape(input.id)}"]`);
            if (labelEl) {
                let text = '';
                if (typeof labelEl.cloneNode === 'function') {
                    const clone = labelEl.cloneNode(true);
                    const reqs = typeof clone.querySelectorAll === 'function' ? clone.querySelectorAll('.asterisk, .required, [title="required"]') : [];
                    reqs.forEach(r => r.remove());
                    text = (clone.textContent || '').trim();
                } else {
                    text = (labelEl.textContent || '').trim();
                }
                if (text && text.length < 100 && !this.isGenericLabel(text)) return text;
            }
        }

        // 3. Immediate parent or enclosing <label>
        const parentLabel = typeof input.closest === 'function' ? input.closest('label') : null;
        if (parentLabel) {
            let text = '';
            if (typeof parentLabel.cloneNode === 'function') {
                const clone = parentLabel.cloneNode(true);
                const nestedInput = typeof clone.querySelector === 'function' ? clone.querySelector('input') : null;
                if (nestedInput) nestedInput.remove();
                text = (clone.textContent || '').trim();
            } else {
                text = (parentLabel.textContent || '').trim();
            }
            if (text && text.length < 100 && !this.isGenericLabel(text)) return text;
        }

        // 4. Sibling label or span/div text (e.g. SmartRecruiters .c-radio__text, .c-radio__label, or adjacent span)
        const parent = input.parentElement;
        if (parent) {
            const siblingLabel = parent.querySelector('label, .c-radio__text, .c-radio__label, .radio-label, .custom-control-label, [class*="label" i], [class*="text" i]');
            if (siblingLabel && siblingLabel !== input && !siblingLabel.contains(input)) {
                const text = siblingLabel.textContent.trim();
                if (text && text.length < 100 && !this.isGenericLabel(text)) return text;
            }
        }

        // 5. Next immediate sibling element or text node
        let next = input.nextSibling;
        while (next) {
            if (next.nodeType === Node.TEXT_NODE) {
                const t = next.textContent.trim();
                if (t && t.length < 80 && !this.isGenericLabel(t)) return t;
            } else if (next.nodeType === Node.ELEMENT_NODE) {
                const t = next.textContent.trim();
                if (t && t.length < 100 && !this.isGenericLabel(t)) return t;
                break;
            }
            next = next.nextSibling;
        }

        if (input.value && !/^(?:on|off|true|false)$/i.test(input.value)) {
            return input.value.trim();
        }

        return input.value || '';
    }

    /**
     * Resolve the interactive visible click target for a radio/checkbox (associated <label>, wrapper, or element itself)
     */
    getChoiceClickTarget(element) {
        if (!element) return null;
        const root = typeof element.getRootNode === 'function' ? element.getRootNode() : null;
        if (element.id) {
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(element.id) : element.id;
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : (typeof document !== 'undefined' ? document : null);
            const forLbl = searchRoot?.querySelector?.(`label[for="${escId}"]`) || (typeof document !== 'undefined' ? document.querySelector?.(`label[for="${escId}"]`) : null);
            if (forLbl) return forLbl;
        }
        if (typeof this.closestCrossingShadow === 'function') {
            const wrapLbl = this.closestCrossingShadow(element, 'label, .c-radio, .radio-label, .form-check, .checkbox-wrapper, spl-radio, spl-checkbox');
            if (wrapLbl) return wrapLbl;
        }
        if (typeof element.closest === 'function') {
            const wrapLbl = element.closest('label');
            if (wrapLbl) return wrapLbl;
        }
        const parent = element.parentElement;
        if (parent && typeof parent.querySelector === 'function') {
            const adjLbl = parent.querySelector('label, .c-radio__label, .radio-label, .custom-control-label, span');
            if (adjLbl && adjLbl !== element && !adjLbl.contains?.(element)) return adjLbl;
        }
        return element;
    }

    /**
     * Extract immediately preceding privacy/diversity disclosure paragraph for standalone checkboxes
     */
    extractDisclosureText(element) {
        if (!element) return '';
        const chunks = [];
        let prev = element.previousElementSibling;
        if (!prev && element.parentElement) {
            prev = element.parentElement.previousElementSibling;
        }
        if (!prev && typeof this.closestCrossingShadow === 'function') {
            const container = this.closestCrossingShadow(element, '.form-group, .field, [role="listitem"], .disclosure, .privacy-statement, section');
            if (container && typeof container.querySelectorAll === 'function') {
                const paras = Array.from(container.querySelectorAll('p, .disclosure, .policy-text, .statement, [class*="privacy" i], [class*="disclaimer" i]') || []);
                for (const pEl of paras) {
                    if (pEl !== element && !pEl.contains?.(element)) {
                        const txt = this.cleanText(pEl.textContent || pEl.innerText || '');
                        if (txt.length > 20) chunks.push(txt);
                    }
                }
            }
            if (chunks.length === 0 && container?.previousElementSibling) {
                prev = container.previousElementSibling;
            }
        }
        if (chunks.length === 0 && prev && (!prev.querySelector || !prev.querySelector('input, select, textarea'))) {
            const txt = this.cleanText(prev.textContent || prev.innerText || '');
            if (txt.length > 15) chunks.push(txt);
        }
        return chunks.join(' ').trim().slice(0, 600);
    }

    extractAllRadioGroups(root = typeof document !== 'undefined' ? document : null) {
        if (this.snapshotEngine && typeof this.snapshotEngine.extractAllRadioGroups === 'function') {
            const snapGroups = this.snapshotEngine.extractAllRadioGroups(root);
            if (snapGroups && snapGroups.length > 0) return snapGroups;
        }
        return this.extractChoiceGroups(root).filter(g => g.type === 'radio');
    }

    /**
     * Bundle radio buttons, checkboxes, ARIA switches, and Yes/No button groups into clean choice group descriptors
     */
    extractChoiceGroups(root = typeof document !== 'undefined' ? document : null) {
        if (!root) return [];
        const selector = 'input[type="radio"]:not([aria-hidden="true"]), input[type="checkbox"]:not([aria-hidden="true"]), [role="radio"], [role="checkbox"], [role="switch"], [role="radiogroup"] button, .yes-no-group button, spl-radio';
        const candidates = this.collectElementsDeep(root, selector);
        const groups = [];

        const getGroupContainerAndKey = (el, idx) => {
            const isRadio = el.type === 'radio' || el.getAttribute?.('role') === 'radio' || el.tagName === 'SPL-RADIO' ||
                (el.tagName === 'BUTTON' && el.closest?.('[role="radiogroup"], .yes-no-group'));
            const questionCard = this.closestCrossingShadow(el, '[data-automation-id="questionItem"], .office-form-question, [role="listitem"], .form-group, .field');
            if (isRadio && el.name) {
                return { key: `radio_name:${el.name}`, container: this.closestCrossingShadow(el, 'fieldset, [role="radiogroup"], spl-radio-group, .form-group, .field, [role="listitem"]') || el.parentElement, isRadio: true };
            }
            const radioWrap = this.closestCrossingShadow(el, '[role="radiogroup"], .yes-no-group, spl-radio-group, fieldset');
            if (isRadio && radioWrap) {
                return { key: radioWrap, container: radioWrap, isRadio: true };
            }
            if (isRadio && questionCard) {
                return { key: questionCard, container: questionCard, isRadio: true };
            }
            const cbGroup = !isRadio ? this.closestCrossingShadow(el, '[role="checkboxgroup"], [role="group"], fieldset') : null;
            if (cbGroup) {
                return { key: cbGroup, container: cbGroup, isRadio: false };
            }
            return { key: `single:${idx}`, container: questionCard || el.parentElement, isRadio: false };
        };

        const groupBuckets = new Map();
        candidates.forEach((el, idx) => {
            if (!el || !this.isVisible(el) || !this.isJobApplicationField(el)) return;
            const { key, container, isRadio } = getGroupContainerAndKey(el, idx);
            if (!groupBuckets.has(key)) {
                groupBuckets.set(key, { container, isRadio, elements: [] });
            }
            const bucket = groupBuckets.get(key);
            if (!bucket.elements.includes(el)) bucket.elements.push(el);
        });

        let gCounter = 0;
        for (const [, bucket] of groupBuckets.entries()) {
            const els = bucket.elements;
            if (els.length === 0) continue;
            gCounter++;
            const primary = els[0];
            const container = bucket.container;

            let questionLabel = '';
            if (container && typeof container.querySelector === 'function') {
                const heading = container.querySelector('legend, [role="heading"], h1, h2, h3, h4, [data-automation-id="questionTitle"], .fb-dash-form-element__label, [class*="question" i], [class*="title" i]');
                if (heading && !els.some(e => e === heading || heading.contains?.(e))) {
                    questionLabel = this.stripQuestionNoise(heading.textContent || heading.innerText || '');
                }
            }
            if (!questionLabel && container?.getAttribute?.('aria-label')) {
                questionLabel = this.stripQuestionNoise(container.getAttribute('aria-label'));
            }
            if (!questionLabel) {
                questionLabel = this.extractLabel(primary) || this.extractOptionLabel(primary);
            }

            const options = els.map((inputEl) => {
                const clickTargetEl = this.getChoiceClickTarget(inputEl) || inputEl;
                const optLabel = this.cleanText(this.extractOptionLabel(inputEl) || clickTargetEl?.textContent || inputEl.value || '');
                const optValue = inputEl.getAttribute?.('data-value') || inputEl.value || optLabel;
                const checked = Boolean(inputEl.checked || inputEl.getAttribute?.('aria-checked') === 'true' || clickTargetEl?.getAttribute?.('aria-checked') === 'true');
                return {
                    value: optValue,
                    label: optLabel,
                    inputEl,
                    clickTargetEl,
                    checked
                };
            });

            let fieldKind = 'checkbox_single';
            let disclosureText = '';
            if (bucket.isRadio) {
                const lowerLabels = options.map(o => o.label.toLowerCase());
                fieldKind = (options.length === 2 && lowerLabels.includes('yes') && lowerLabels.includes('no')) ? 'yes_no' : 'radio_group';
            } else if (els.length > 1) {
                fieldKind = 'checkbox_group';
            } else {
                fieldKind = 'checkbox_single';
                disclosureText = this.extractDisclosureText(primary);
                if (disclosureText && /^(?:i\s*agree|agree|accept|yes|confirm|acknowledge)$/i.test(questionLabel.trim())) {
                    questionLabel = `${questionLabel} — ${disclosureText.slice(0, 140)}`;
                }
            }

            const required = els.some(e => this.isRequired(e)) ||
                Boolean(container && (container.getAttribute?.('aria-required') === 'true' || /\*|\brequired\b/i.test(questionLabel)));

            groups.push({
                agentId: `group_${gCounter}`,
                fieldKind,
                questionLabel,
                required,
                element: primary,
                groupEl: container || primary.parentElement,
                disclosureText,
                type: bucket.isRadio ? 'radio' : 'checkbox',
                options
            });
        }

        return groups;
    }

    /**
     * Extract options from select/radio/checkbox fields
     */
    async extractOptions(element, fieldType) {
        const options = [];

        if (fieldType === 'select') {
            // Standard HTML select
            const optionElements = element.querySelectorAll('option');
            for (const option of optionElements) {
                if (option.value && option.value !== '') {
                    options.push({
                        value: option.value,
                        label: this.cleanText(option.textContent),
                        selected: option.selected
                    });
                }
            }
        } else if (fieldType === 'radio' || fieldType === 'checkbox') {
            // Radio/checkbox group (supports native inputs, ARIA role="radio"/"switch", buttons, and Shadow DOM spl-radio)
            const name = element.name;
            let group = [];
            if (name) {
                group = Array.from(document.querySelectorAll(`input[name="${name}"]`));
            }
            if (group.length <= 1) {
                const container = this.closestCrossingShadow(element, 'fieldset, [role="radiogroup"], .yes-no-group, spl-radio-group, [role="checkboxgroup"], [role="group"], [role="listitem"], .form-group, .field');
                if (container) {
                    group = this.collectElementsDeep(container, 'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"], [role="switch"], [role="radiogroup"] button, .yes-no-group button, spl-radio');
                }
            }
            if (group.length === 0) group = [element];
            for (const input of group) {
                const optLabel = this.extractOptionLabel(input) || input.value || '';
                const clickTargetEl = this.getChoiceClickTarget(input) || input;
                options.push({
                    value: (input.getAttribute && input.getAttribute('data-value')) || input.value || optLabel,
                    label: this.cleanText(optLabel),
                    inputEl: input,
                    clickTargetEl,
                    checked: !!(input.checked || (input.getAttribute && input.getAttribute('aria-checked') === 'true'))
                });
            }
        } else if (fieldType === 'custom-select') {
            // Custom select components - wait for options to load
            options.push(...await this.extractCustomSelectOptions(element));
        }

        return options;
    }

    /**
     * Extract options from custom select components (React Select, MUI, Ant Design)
     */
    async extractCustomSelectOptions(element) {
        const options = [];
        const optionSelectors = [
            '[role="option"]',
            '.select__option',
            '.select2-results__option',
            '.MuiAutocomplete-option',
            '[data-radix-collection-item]',
            '[class*="option"]',
            '[class*="Option"]',
            '[class*="menu"] li',
            '[class*="Menu"] li',
            '.ant-select-item',
            '.MuiMenuItem-root',
            '[data-value]'
        ];

        const readOptionsFromRoot = (root) => {
            if (!root || typeof root.querySelectorAll !== 'function') return false;
            for (const selector of optionSelectors) {
                const optionElements = root.querySelectorAll(selector);
                if (optionElements && optionElements.length > 0) {
                    for (const opt of optionElements) {
                        const value = opt.getAttribute?.('data-value') || opt.textContent;
                        const label = this.cleanText(opt.textContent);
                        if (label && !/^(?:no\s+results|no\s+options|loading)/i.test(label)) {
                            options.push({ value, label, selected: false });
                        }
                    }
                    if (options.length > 0) return true;
                }
            }
            return false;
        };

        // 0. Check ARIA linked container (aria-controls / aria-owns) or local wrapper without toggling the popup
        const controlsId = element.getAttribute?.('aria-controls') || element.getAttribute?.('aria-owns');
        if (controlsId && typeof document !== 'undefined') {
            const linked = document.getElementById?.(controlsId);
            if (readOptionsFromRoot(linked)) return options;
        }
        const localWrapper = element.closest?.('.select__control, .select2-container, [data-combobox]')?.parentElement || element.parentElement;
        if (readOptionsFromRoot(localWrapper)) return options;

        // Avoid clicking searchable <input> comboboxes during passive form perception (options appear dynamically while typing)
        if (this.isSearchableCombobox(element)) {
            return options;
        }

        // Click to open non-searchable custom dropdown and wait for options to appear
        try {
            element.click?.();
            await this.wait(180);

            readOptionsFromRoot(typeof document !== 'undefined' ? document : null);

            // Close dropdown
            if (typeof document !== 'undefined' && document.body) {
                document.body.click?.();
            }
            await this.wait(80);
        } catch (error) {
            console.warn('[AUE] Could not extract custom select options:', error);
        }

        return options;
    }


    /**
     * Convenience helper to classify semantic intent of a single field
     */
    classifyFieldIntent(field) {
        return this.fieldClassifier ? this.fieldClassifier.classify(field) : { intent: 'unknown', confidence: 0 };
    }

    /**
     * Classify semantic intent of fields
     */
    async classifyFields(fields) {
        return fields.map(field => {
            const semanticIntent = this.fieldClassifier.classify(field);
            return {
                ...field,
                semanticIntent,
                confidence: semanticIntent.confidence
            };
        });
    }

    /**
     * Build structured form representation
     */
    buildFormStructure(fields, platform) {
        return {
            platform,
            url: window.location.href,
            timestamp: new Date().toISOString(),
            totalFields: fields.length,
            sections: this.groupFieldsBySections(fields),
            fields: fields.map(f => ({
                element: f.element,
                id: f.id,
                type: f.type,
                label: f.label,
                semanticIntent: f.semanticIntent,
                required: f.required,
                options: f.options,
                section: f.section,
                metadata: f.metadata
            }))
        };
    }

    /**
     * Group fields by sections
     */
    groupFieldsBySections(fields) {
        const sections = {};
        for (const field of fields) {
            const sectionName = field.section || 'General';
            if (!sections[sectionName]) {
                sections[sectionName] = [];
            }
            sections[sectionName].push(field);
        }
        return sections;
    }

    /**
     * Detect section for a field
     */
    detectSection(element) {
        if (!element) return 'General';
        // Look for heading elements above the field
        let current = element.parentElement;
        while (current && current !== document.body && current !== document.documentElement) {
            if (typeof current.querySelector === 'function') {
                // Check for section headings
                const heading = current.querySelector('h1, h2, h3, h4, h5, h6');
                if (heading) {
                    return this.cleanText(heading.textContent);
                }

                // Check for fieldset legend
                if (current.tagName === 'FIELDSET') {
                    const legend = current.querySelector('legend');
                    if (legend) {
                        return this.cleanText(legend.textContent);
                    }
                }

                // Check for div with section-like class
                const classList = current.classList ? Array.from(current.classList).join(' ').toLowerCase() : '';
                if (classList.includes('section') || classList.includes('step')) {
                    const sectionText = this.extractSectionTitle(current);
                    if (sectionText) return sectionText;
                }
            }

            current = current.parentElement;
        }

        return 'General';
    }

    /**
     * Extract section title from container
     */
    extractSectionTitle(container) {
        if (!container || typeof container.querySelector !== 'function') return '';
        const heading = container.querySelector('h1, h2, h3, h4, h5, h6');
        if (heading) {
            return this.cleanText(heading.textContent);
        }

        const title = container.querySelector('[class*="title"], [class*="Title"], [class*="heading"]');
        if (title) {
            return this.cleanText(title.textContent);
        }

        return '';
    }

    /**
     * Check if field is required
     */
    isRequired(element) {
        if (!element) return false;
        // Check standard HTML required
        if (element.hasAttribute && (element.hasAttribute('required') || element.required)) {
            return true;
        }

        // Check aria-required
        if (typeof element.getAttribute === 'function' && element.getAttribute('aria-required') === 'true') {
            return true;
        }

        // Check for asterisk or required in label
        const label = this.extractLabel(element) || '';
        if (label.includes('*') || /\brequired\b/i.test(label)) {
            return true;
        }

        // Check question container for required star / indicator (Microsoft Forms, Google Forms, Greenhouse, Workday)
        if (typeof element.closest === 'function') {
            const container = element.closest('[data-automation-id="questionItem"], .office-form-question, .form-group, .field, [role="listitem"], .freebirdFormviewerViewNumberedItemContainer');
            if (container) {
                const star = container.querySelector('.required, .required-star, [class*="required"], [class*="star"], [aria-label*="required"]');
                if (star || (container.textContent && container.textContent.includes('*'))) {
                    return true;
                }
            }
        }

        return false;
    }

    /**
     * Get current value of field
     */
    getCurrentValue(element) {
        if (element.type === 'checkbox' || element.type === 'radio') {
            return element.checked;
        }
        if (element.hasAttribute('contenteditable')) {
            return element.textContent;
        }
        return element.value || '';
    }

    /**
     * Check if element is visible and not an internal/accessibility hidden input
     */
    isVisible(element) {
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
     * Check if field is duplicate (also deduplicates radio buttons in the same group)
     */
    isDuplicate(element, existingFields) {
        if (existingFields.some(f => f.element === element)) return true;

        const isRadio = element.type === 'radio' ||
            (element.getAttribute && element.getAttribute('role') === 'radio') ||
            (element.tagName === 'BUTTON' && element.closest && element.closest('[role="radiogroup"], .yes-no-group'));
        if (isRadio) {
            if (element.name && existingFields.some(f => f.element && f.element.type === 'radio' && f.element.name === element.name)) {
                return true;
            }
            const groupContainer = this.closestCrossingShadow(element, '[role="radiogroup"], .yes-no-group, spl-radio-group, fieldset');
            if (groupContainer) {
                return existingFields.some(f => f.element && (
                    f.element.type === 'radio' ||
                    (f.element.getAttribute && f.element.getAttribute('role') === 'radio') ||
                    (f.element.tagName === 'BUTTON' && f.element.closest && f.element.closest('[role="radiogroup"], .yes-no-group'))
                ) && this.closestCrossingShadow(f.element, '[role="radiogroup"], .yes-no-group, spl-radio-group, fieldset') === groupContainer);
            }
        }
        return false;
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

            // If it's inside one of these non-application containers, reject it!
            if (forbiddenContainer) {
                // Exception: if the container is ALSO explicitly an application modal/form
                const isFormModal = element.closest('form, [role="dialog"], .application-form, #application_form, [data-automation-id*="application"], .jobs-easy-apply-modal');
                if (!isFormModal || (typeof forbiddenContainer.contains === 'function' && forbiddenContainer.contains(isFormModal))) {
                    return false;
                }

            }
        }

        // 2. Reject website language switchers and translation widgets
        const tag = (element.tagName || '').toLowerCase();
        const className = (typeof element.className === 'string' ? element.className : '') || '';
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

        // If it's a select element whose only options are languages (e.g. English, Español, Français, Deutsch, etc.)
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

        return true;
    }

    /**
     * Generate unique field ID
     */
    generateFieldId(element) {
        return `field_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }

    /**
     * Get XPath for element
     */
    getXPath(element) {
        if (element.id) {
            return `//*[@id="${element.id}"]`;
        }
        const parts = [];
        while (element && element.nodeType === Node.ELEMENT_NODE) {
            let index = 0;
            let sibling = element.previousSibling;
            while (sibling) {
                if (sibling.nodeType === Node.ELEMENT_NODE && sibling.nodeName === element.nodeName) {
                    index++;
                }
                sibling = sibling.previousSibling;
            }
            const tagName = element.nodeName.toLowerCase();
            const pathIndex = index ? `[${index + 1}]` : '';
            parts.unshift(`${tagName}${pathIndex}`);
            element = element.parentNode;
        }
        return parts.length ? `/${parts.join('/')}` : '';
    }

    /**
     * Get data attributes
     */
    getDataAttributes(element) {
        const dataAttrs = {};
        for (const attr of element.attributes) {
            if (attr.name.startsWith('data-')) {
                dataAttrs[attr.name] = attr.value;
            }
        }
        return dataAttrs;
    }

    /**
     * Extract validation rules
     */
    extractValidationRules(element) {
        const rules = {};

        if (element.hasAttribute('minlength')) {
            rules.minLength = parseInt(element.getAttribute('minlength'));
        }
        if (element.hasAttribute('maxlength')) {
            rules.maxLength = parseInt(element.getAttribute('maxlength'));
        }
        if (element.hasAttribute('min')) {
            rules.min = element.getAttribute('min');
        }
        if (element.hasAttribute('max')) {
            rules.max = element.getAttribute('max');
        }
        if (element.hasAttribute('pattern')) {
            rules.pattern = element.getAttribute('pattern');
        }
        if (element.type === 'email') {
            rules.email = true;
        }
        if (element.type === 'url') {
            rules.url = true;
        }

        return rules;
    }

    /**
     * Clean text (remove extra whitespace, etc.)
     */
    cleanText(text) {
        return text ? text.trim().replace(/\s+/g, ' ').replace(/\*/g, '') : '';
    }

    /**
     * Wait helper
     */
    wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}


/**
 * Platform Detector - Identifies which ATS platform is being used
 */
class PlatformDetector {
    detect() {
        const url = window.location.href;
        const hostname = window.location.hostname;
        const html = document.documentElement.outerHTML;

        // Google Forms
        if (hostname.includes('docs.google.com') && url.includes('/forms/')) {
            return { name: 'Google Forms', type: 'google-forms' };
        }

        // LinkedIn
        if (hostname.includes('linkedin.com') && url.includes('/jobs/')) {
            return { name: 'LinkedIn', type: 'linkedin' };
        }

        // Greenhouse
        if (hostname.includes('greenhouse.io') || html.includes('greenhouse')) {
            return { name: 'Greenhouse', type: 'greenhouse' };
        }

        // Lever
        if (hostname.includes('lever.co') || html.includes('lever-framework')) {
            return { name: 'Lever', type: 'lever' };
        }

        // Workday
        if (hostname.includes('myworkdayjobs.com') || html.includes('workday')) {
            return { name: 'Workday', type: 'workday' };
        }

        // Ashby
        if (hostname.includes('ashbyhq.com') || html.includes('ashby')) {
            return { name: 'Ashby', type: 'ashby' };
        }

        // BambooHR
        if (hostname.includes('bamboohr.com')) {
            return { name: 'BambooHR', type: 'bamboohr' };
        }

        // Jobvite
        if (hostname.includes('jobvite.com')) {
            return { name: 'Jobvite', type: 'jobvite' };
        }

        // iCIMS
        if (hostname.includes('icims.com')) {
            return { name: 'iCIMS', type: 'icims' };
        }

        // Taleo
        if (html.includes('taleo') || hostname.includes('taleo')) {
            return { name: 'Taleo', type: 'taleo' };
        }

        // SmartRecruiters
        if (hostname.includes('smartrecruiters.com') || html.includes('smartrecruiters')) {
            return { name: 'SmartRecruiters', type: 'smartrecruiters' };
        }

        // Breezy HR
        if (hostname.includes('breezy.hr') || html.includes('breezy-hr') || html.includes('breezy-app')) {
            return { name: 'Breezy HR', type: 'breezy' };
        }

        // Rippling
        if (hostname.includes('rippling.com') || html.includes('rippling-ats')) {
            return { name: 'Rippling', type: 'rippling' };
        }

        // JazzHR
        if (hostname.includes('jazz.co') || hostname.includes('applytojob.com') || html.includes('jazzhr')) {
            return { name: 'JazzHR', type: 'jazzhr' };
        }

        // Bullhorn
        if (hostname.includes('bullhorn.com') || hostname.includes('bullhornstaffing.com')) {
            return { name: 'Bullhorn', type: 'bullhorn' };
        }

        // Recruitee
        if (hostname.includes('recruitee.com') || html.includes('recruitee')) {
            return { name: 'Recruitee', type: 'recruitee' };
        }

        // Workable
        if (hostname.includes('workable.com') || html.includes('workable-application')) {
            return { name: 'Workable', type: 'workable' };
        }

        // SAP SuccessFactors
        if (hostname.includes('successfactors.com') || hostname.includes('sapsf.com')) {
            return { name: 'SuccessFactors', type: 'successfactors' };
        }

        // Oracle Cloud HCM
        if (hostname.includes('oraclecloud.com') || html.includes('ora-form')) {
            return { name: 'Oracle Cloud', type: 'oracle-cloud' };
        }

        // Microsoft Forms
        if (hostname.includes('forms.office.com') || html.includes('office-form')) {
            return { name: 'Microsoft Forms', type: 'ms-forms' };
        }

        // Indeed
        if (hostname.includes('indeed.com')) {
            return { name: 'Indeed', type: 'indeed' };
        }

        // Custom/Unknown
        return { name: 'Custom ATS', type: 'custom' };
    }
}


/**
 * Field Classifier - Classifies semantic intent of form fields
 */
class FieldClassifier {
    constructor() {
        this.intentPatterns = this.buildIntentPatterns();
    }

    /**
     * Build comprehensive intent patterns - ENHANCED with 100+ real-world variations
     */
    buildIntentPatterns() {
        return {
            // ==================== PERSONAL INFORMATION ====================
            email: {
                patterns: [
                    'email', 'e-mail', 'mail', 'email address', 'e-mail address',
                    'electronic mail', 'mail address', 'work email', 'personal email',
                    'contact email', 'primary email', 'business email', 'email id',
                    'your email', 'applicant email', 'candidate email', 'professional email'
                ],
                confidence: 0.95
            },

            full_name: {
                patterns: [
                    'full name', 'full legal name', 'complete name', 'legal name',
                    'your name', 'applicant name', 'candidate name', 'your full name',
                    'name as per records', 'official name', 'name in full', 'entire name',
                    'person name', 'individual name', 'preferred name', 'name of applicant'
                ],
                confidence: 0.90
            },

            first_name: {
                patterns: [
                    'first name', 'firstname', 'first', 'given name', 'forename',
                    'fname', 'your first name', 'applicant first name', 'first given name',
                    'christian name', 'personal name'
                ],
                confidence: 0.95
            },

            middle_name: {
                patterns: [
                    'middle name', 'middlename', 'middle', 'middle initial', 'mi',
                    'second name', 'middle given name'
                ],
                confidence: 0.95
            },

            last_name: {
                patterns: [
                    'last name', 'lastname', 'surname', 'family name', 'last',
                    'lname', 'second name', 'your last name', 'applicant last name',
                    'family surname', 'inherited name'
                ],
                confidence: 0.95
            },

            country_code: {
                patterns: [
                    'country code', 'dial code', 'dialing code', 'phone prefix',
                    'calling code', 'isd', 'isd code', 'phone country code',
                    'country dial code', 'telecom prefix'
                ],
                confidence: 0.95
            },

            phone: {
                patterns: [
                    'phone', 'phone number', 'mobile', 'mobile number', 'telephone',
                    'cell', 'cell phone', 'cellphone', 'cellular', 'contact number',
                    'contact phone', 'phone no', 'tel', 'telephone number', 'phno',
                    'primary phone', 'whatsapp', 'whatsapp number', 'alternate phone',
                    'secondary phone', 'home phone', 'work phone', 'mobile phone number',
                    'contact details', 'reachable number', 'best contact number'
                ],
                confidence: 0.90
            },

            date_of_birth: {
                patterns: [
                    'date of birth', 'dob', 'birth date', 'birthday', 'birthdate',
                    'date born', 'your dob', 'dd/mm/yyyy', 'mm/dd/yyyy', 'birth day',
                    'when were you born'
                ],
                confidence: 0.95
            },

            age: {
                patterns: [
                    'age', 'your age', 'how old', 'years old', 'current age',
                    'age range', 'age bracket', 'age group', 'what is your age'
                ],
                confidence: 0.95
            },

            // ==================== LOCATION ====================
            address: {
                patterns: [
                    'address', 'street address', 'street', 'residential address',
                    'home address', 'current address', 'permanent address', 'mailing address',
                    'correspondence address', 'full address', 'complete address',
                    'residence', 'address line', 'address 1', 'address line 1',
                    'street name', 'house number', 'apartment', 'flat', 'building'
                ],
                confidence: 0.90
            },

            address_line_2: {
                patterns: [
                    'address line 2', 'address 2', 'apartment', 'apt', 'suite', 'unit',
                    'floor', 'building name', 'landmark', 'near'
                ],
                confidence: 0.90
            },

            city: {
                patterns: [
                    'city', 'town', 'municipality', 'urban area', 'your city',
                    'city name', 'current city', 'home city', 'residing city',
                    'present location', 'current location', 'your location', 'location'
                ],
                confidence: 0.95
            },

            state: {
                patterns: [
                    'state', 'province', 'region', 'state/province', 'state province',
                    'territory', 'county', 'administrative division', 'your state',
                    'state name', 'state/region'
                ],
                confidence: 0.95
            },

            zip: {
                patterns: [
                    'zip', 'zip code', 'postal', 'postal code', 'postcode', 'post code',
                    'pin', 'pin code', 'pincode', 'area code', 'zip/postal'
                ],
                confidence: 0.95
            },

            country: {
                patterns: [
                    'country', 'nation', 'country of residence', 'your country',
                    'country name', 'residing country', 'current country', 'nationality'
                ],
                exclude: ['code', 'dial', 'dialing', 'prefix', 'isd', 'calling', 'phone', 'mobile', 'tel'],
                confidence: 0.95
            },

            // ==================== PROFESSIONAL ====================
            current_company: {
                patterns: [
                    'current company', 'company', 'employer', 'current employer',
                    'present company', 'organization', 'current organization', 'workplace',
                    'company name', 'current employment', 'present employer', 'working at',
                    'employed at', 'company you work for', 'current workplace', 'firm',
                    'business name', 'organization name'
                ],
                confidence: 0.85
            },

            previous_company: {
                patterns: [
                    'previous company', 'former company', 'last company', 'previous employer',
                    'former employer', 'last employer', 'past company', 'past employer'
                ],
                confidence: 0.85
            },

            ex_employee: {
                patterns: [
                    'ex-employee', 'ex employee', 'former employee', 'previously employed',
                    'previously been employed', 'worked here before', 'previous employment with us',
                    'have you ever worked for', 'have you previously worked', 'have you ever worked'
                ],
                confidence: 0.95
            },

            current_title: {
                patterns: [
                    'current title', 'job title', 'position', 'current position',
                    'role', 'current role', 'designation', 'current designation',
                    'job role', 'position title', 'your title', 'your role',
                    'current job title', 'present position', 'occupation', 'your position',
                    'what do you do', 'job function', 'work role'
                ],
                confidence: 0.85
            },

            linkedin: {
                patterns: [
                    'linkedin', 'linkedin profile', 'linkedin url', 'linkedin link',
                    'linkedin username', 'linkedin id', 'linkedin account', 'linkedin page',
                    'linkedin handle', 'linkedin address', 'linkedin profile url',
                    'linkedin profile link'
                ],
                confidence: 0.95
            },

            github: {
                patterns: [
                    'github', 'github profile', 'github url', 'github link',
                    'github username', 'github id', 'github account', 'github page',
                    'github handle', 'git', 'github repository', 'github repo'
                ],
                confidence: 0.95
            },

            portfolio: {
                patterns: [
                    'portfolio', 'portfolio url', 'portfolio link', 'portfolio website',
                    'personal website', 'personal site', 'web portfolio',
                    'online portfolio', 'your website', 'personal page',
                    'portfolio page', 'professional website', 'portfolio / website'
                ],
                confidence: 0.92
            },

            twitter: {
                patterns: [
                    'twitter', 'twitter handle', 'twitter profile', 'twitter username',
                    'twitter id', 'twitter url', 'twitter link', 'twitter account', 'x profile'
                ],
                confidence: 0.95
            },

            gitlab: {
                patterns: [
                    'gitlab', 'gitlab profile', 'gitlab url', 'gitlab link', 'gitlab username'
                ],
                confidence: 0.95
            },

            stackoverflow: {
                patterns: [
                    'stackoverflow', 'stack overflow', 'stackoverflow profile',
                    'stackoverflow url', 'stackoverflow link', 'stackoverflow account',
                    'stack overflow profile'
                ],
                confidence: 0.95
            },

            behance: {
                patterns: [
                    'behance', 'behance profile', 'behance url', 'behance link',
                    'behance portfolio', 'behance account'
                ],
                confidence: 0.95
            },

            dribbble: {
                patterns: [
                    'dribbble', 'dribbble profile', 'dribbble url', 'dribbble link',
                    'dribbble portfolio', 'dribbble account'
                ],
                confidence: 0.95
            },

            social_other: {
                patterns: [
                    'other social', 'other social network', 'social network', 'social media',
                    'social profile', 'social link', 'social media link', 'other social profile',
                    'x (fka twitter)'
                ],
                exclude: ['linkedin'],
                confidence: 0.93
            },

            generic_url: {
                patterns: [
                    'url', 'website', 'website url', 'web url', 'link',
                    'profile url', 'additional link', 'other url', 'personal link',
                    'web link', 'homepage', 'home page'
                ],
                exclude: ['linkedin', 'github', 'gitlab', 'portfolio', 'other social', 'social network', 'social media', 'social profile', 'resume', 'cv'],
                confidence: 0.90
            },

            // ==================== EXPERIENCE & SKILLS ====================
            years_of_experience: {
                patterns: [
                    'years of experience', 'experience', 'yoe', 'total experience',
                    'work experience', 'professional experience', 'experience years',
                    'years experience', 'how many years', 'years in industry',
                    'career experience', 'overall experience', 'relevant experience',
                    'years of work experience', 'total years', 'work years'
                ],
                confidence: 0.90
            },

            relevant_experience: {
                patterns: [
                    'relevant experience', 'related experience', 'experience in this field',
                    'experience in this role', 'specific experience'
                ],
                confidence: 0.85
            },

            skills: {
                patterns: [
                    'skills', 'technical skills', 'skill set', 'skillset', 'competencies',
                    'expertise', 'abilities', 'core skills', 'key skills', 'your skills',
                    'professional skills', 'technical competencies', 'technologies',
                    'tech stack', 'tools', 'proficiencies', 'technical expertise',
                    'core competencies', 'technical proficiency'
                ],
                confidence: 0.90
            },

            certifications: {
                patterns: [
                    'certifications', 'certificates', 'professional certifications',
                    'cert', 'certified', 'professional certificates', 'credentials',
                    'professional credentials', 'licenses', 'accreditations'
                ],
                confidence: 0.90
            },

            languages: {
                patterns: [
                    'languages', 'language', 'language known', 'languages known',
                    'language proficiency', 'spoken languages', 'language skills',
                    'linguistic skills', 'fluent in', 'speak'
                ],
                confidence: 0.90
            },

            // ==================== COMPENSATION & AVAILABILITY ====================
            expected_salary: {
                patterns: [
                    'salary', 'expected salary', 'salary expectation', 'salary expectations',
                    'desired salary', 'compensation', 'expected compensation', 'pay',
                    'expected pay', 'salary requirement', 'salary range', 'ctc',
                    'expected ctc', 'current ctc', 'salary cts', 'current cts',
                    'annual salary', 'annual ctc', 'compensation expectation', 'pay expectation',
                    'expected annual salary', 'salary per annum', 'salary per month',
                    'monthly salary', 'yearly salary', 'salary bracket', 'remuneration',
                    'expected remuneration', 'compensation package'
                ],
                confidence: 0.85
            },

            current_salary: {
                patterns: [
                    'current salary', 'current ctc', 'current compensation',
                    'current pay', 'present salary', 'existing salary', 'current package',
                    'current annual salary', 'current monthly salary'
                ],
                confidence: 0.85
            },

            notice_period: {
                patterns: [
                    'notice period', 'notice', 'notice required', 'availability',
                    'when can you start', 'start date', 'joining date', 'available from',
                    'earliest start date', 'how soon can you join', 'when available',
                    'notice length', 'notice duration', 'days notice', 'weeks notice',
                    'months notice', 'serving notice', 'immediate joiner'
                ],
                confidence: 0.85
            },

            earliest_date: {
                patterns: [
                    'earliest start date', 'earliest date', 'when can you start',
                    'start date', 'joining date', 'available from', 'earliest joining date',
                    'availability date', 'date available', 'expected joining date'
                ],
                confidence: 0.95
            },

            // ==================== WORK PREFERENCES ====================
            work_authorization: {
                patterns: [
                    'work authorization', 'visa', 'visa status', 'work visa',
                    'work permit', 'eligible to work', 'authorization', 'work eligibility',
                    'legal to work', 'authorized to work', 'right to work', 'immigration status',
                    'sponsorship', 'require sponsorship', 'need sponsorship', 'visa type',
                    'citizen', 'citizenship', 'permanent resident', 'green card'
                ],
                confidence: 0.90
            },

            work_environment: {
                patterns: [
                    'work environment', 'work type', 'work mode', 'working mode',
                    'office', 'remote', 'hybrid', 'work from home', 'wfh', 'onsite',
                    'work location preference', 'working preference', 'location preference',
                    'preferred work environment', 'in-office', 'work remotely',
                    'telecommute', 'work preference'
                ],
                confidence: 0.85
            },

            preferred_location: {
                patterns: [
                    'preferred location', 'desired location', 'location preference',
                    'willing to relocate', 'open to relocate', 'relocation', 'relocate',
                    'preferred city', 'preferred work location', 'work location',
                    'job location preference', 'where would you like to work'
                ],
                confidence: 0.85
            },

            employment_type: {
                patterns: [
                    'employment type', 'job type', 'type of employment', 'contract type',
                    'full time', 'part time', 'contract', 'freelance', 'internship',
                    'temporary', 'permanent', 'consulting', 'full-time', 'part-time'
                ],
                confidence: 0.90
            },

            // ==================== APPLICATION-SPECIFIC QUESTIONS ====================
            why_company: {
                patterns: [
                    'why do you want to work', 'why this company', 'why are you interested',
                    'why join', 'why our company', 'why us', 'interest in company',
                    'why apply', 'what interests you', 'attracted to company', 'why here',
                    'motivation to join', 'why do you want this job'
                ],
                confidence: 0.80
            },

            why_hire: {
                patterns: [
                    'why should we hire you', 'why hire you', 'what makes you suitable',
                    'why you', 'why are you the best', 'what makes you unique',
                    'your strengths', 'why good fit', 'what can you bring',
                    'value you add', 'what makes you stand out', 'convince us'
                ],
                confidence: 0.80
            },

            cover_letter: {
                patterns: [
                    'cover letter', 'letter', 'motivation letter', 'motivation',
                    'why are you applying', 'letter of interest', 'application letter',
                    'letter of motivation', 'introductory letter', 'covering letter'
                ],
                confidence: 0.85
            },

            about_you: {
                patterns: [
                    'about you', 'about yourself', 'tell us about yourself',
                    'introduce yourself', 'your background', 'introduction',
                    'describe yourself', 'who are you', 'personal statement',
                    'brief introduction', 'profile summary', 'summary', 'bio',
                    'biography', 'tell me about yourself'
                ],
                confidence: 0.80
            },

            strengths: {
                patterns: [
                    'strengths', 'your strengths', 'strong points', 'what are your strengths',
                    'key strengths', 'core strengths', 'greatest strengths'
                ],
                confidence: 0.85
            },

            weaknesses: {
                patterns: [
                    'weaknesses', 'your weaknesses', 'weak points', 'what are your weaknesses',
                    'areas of improvement', 'areas for improvement', 'growth areas'
                ],
                confidence: 0.85
            },

            career_goals: {
                patterns: [
                    'career goals', 'career objectives', 'future goals', 'professional goals',
                    'career aspirations', 'long term goals', 'where do you see yourself',
                    '5 year plan', '10 year plan', 'career plan'
                ],
                confidence: 0.85
            },

            achievements: {
                patterns: [
                    'achievements', 'accomplishments', 'major achievements', 'key achievements',
                    'professional achievements', 'career highlights', 'biggest achievement',
                    'proud of', 'success stories'
                ],
                confidence: 0.85
            },

            projects: {
                patterns: [
                    'projects', 'key projects', 'major projects', 'project experience',
                    'projects worked on', 'relevant projects', 'significant projects'
                ],
                confidence: 0.85
            },

            // ==================== REFERENCES ====================
            reference_name: {
                patterns: [
                    'reference name', 'reference', 'referral', 'referee', 'referee name',
                    'referred by', 'reference person', 'referral name', 'who referred you',
                    'recommendation', 'professional reference'
                ],
                confidence: 0.85
            },

            reference_email: {
                patterns: [
                    'reference email', 'referee email', 'referral email',
                    'reference contact email', 'reference mail'
                ],
                confidence: 0.90
            },

            reference_phone: {
                patterns: [
                    'reference phone', 'referee phone', 'reference contact',
                    'reference number', 'referral phone', 'referral contact'
                ],
                confidence: 0.90
            },

            reference_company: {
                patterns: [
                    'reference company', 'referee company', 'reference organization',
                    'referral company', 'reference workplace'
                ],
                confidence: 0.85
            },

            reference_relationship: {
                patterns: [
                    'reference relationship', 'relationship with reference',
                    'how do you know', 'relationship to referee', 'connection'
                ],
                confidence: 0.85
            },

            how_did_you_hear: {
                patterns: [
                    'how did you hear', 'how did you find', 'where did you hear',
                    'source', 'referral source', 'heard about us', 'found us',
                    'know about this position', 'learn about this job'
                ],
                confidence: 0.85
            },

            // ==================== EDUCATION ====================
            education: {
                patterns: [
                    'education', 'educational background', 'education details',
                    'degree', 'qualification', 'qualifications', 'school', 'university',
                    'college', 'educational qualification', 'academic background',
                    'education level', 'highest education', 'academic qualification'
                ],
                confidence: 0.85
            },

            degree: {
                patterns: [
                    'degree', 'degree type', 'degree name', 'what degree', 'bachelors',
                    'masters', 'phd', 'doctorate', 'undergraduate', 'graduate',
                    'postgraduate', 'diploma'
                ],
                confidence: 0.90
            },

            major: {
                patterns: [
                    'major', 'field of study', 'specialization', 'specialisation',
                    'major subject', 'course', 'stream', 'branch', 'concentration',
                    'academic major', 'subject'
                ],
                confidence: 0.85
            },

            university: {
                patterns: [
                    'university', 'college', 'school', 'institution', 'university name',
                    'college name', 'school name', 'educational institution',
                    'institute', 'alma mater'
                ],
                confidence: 0.90
            },

            graduation_year: {
                patterns: [
                    'graduation year', 'graduated', 'year of graduation', 'completion year',
                    'passing year', 'when did you graduate', 'graduation date',
                    'year completed', 'finish year', 'year passed'
                ],
                confidence: 0.85
            },

            gpa: {
                patterns: [
                    'gpa', 'grade point average', 'cgpa', 'percentage', 'marks',
                    'grades', 'academic performance', 'score', 'grade'
                ],
                confidence: 0.90
            },

            // ==================== LEGAL & COMPLIANCE ====================
            gender: {
                patterns: [
                    'gender', 'sex', 'gender identity',
                    'your gender', 'what is your gender', 'gender preference',
                    'gender identification'
                ],
                confidence: 0.95
            },

            ethnicity: {
                patterns: [
                    'ethnicity', 'race', 'ethnic background', 'racial background',
                    'ethnic origin', 'racial identity', 'heritage', 'ancestry'
                ],
                confidence: 0.95
            },

            veteran_status: {
                patterns: [
                    'veteran', 'military', 'veteran status', 'military service',
                    'served in military', 'armed forces', 'military veteran',
                    'ex-military', 'ex-serviceman'
                ],
                confidence: 0.95
            },

            disability: {
                patterns: [
                    'disability', 'disabled', 'disability status', 'accommodation',
                    'special needs', 'accessibility', 'accessibility needs',
                    'require accommodation', 'reasonable accommodation',
                    'physical disability', 'medical condition'
                ],
                confidence: 0.90
            },

            criminal_record: {
                patterns: [
                    'criminal record', 'conviction', 'convicted', 'criminal history',
                    'background check', 'ever been convicted', 'criminal background'
                ],
                confidence: 0.95
            },

            // ==================== DOCUMENTS ====================
            resume_upload: {
                patterns: [
                    'resume', 'cv', 'curriculum vitae', 'upload resume', 'attach resume',
                    'resume upload', 'cv upload', 'attach cv', 'upload cv', 'resume file',
                    'cv file', 'your resume', 'your cv', 'resume attachment',
                    'upload your resume', 'resume document'
                ],
                confidence: 0.95
            },

            cover_letter_upload: {
                patterns: [
                    'cover letter upload', 'upload cover letter', 'attach cover letter',
                    'cover letter file', 'cover letter document', 'upload letter'
                ],
                confidence: 0.95
            },

            transcript: {
                patterns: [
                    'transcript', 'academic transcript', 'transcripts', 'marksheet',
                    'mark sheet', 'grade sheet', 'academic records', 'upload transcript'
                ],
                confidence: 0.95
            },

            // ==================== ADDITIONAL ====================
            additional_info: {
                patterns: [
                    'additional information', 'additional info', 'anything else',
                    'other information', 'other details', 'comments', 'notes',
                    'anything to add', 'further information', 'extra information',
                    'is there anything else', 'additional comments', 'additional details'
                ],
                confidence: 0.75
            },

            start_date_preference: {
                patterns: [
                    'start date', 'joining date', 'available to start', 'can you start',
                    'when can you join', 'earliest start date', 'preferred start date',
                    'when available', 'start availability', 'joining availability'
                ],
                confidence: 0.85
            }
        };
    }

    /**
     * Classify a field's semantic intent
     */
    classify(field) {
        const acMap = {
            'given-name': 'first_name',
            'additional-name': 'middle_name',
            'family-name': 'last_name',
            'name': 'full_name',
            'email': 'email',
            'tel': 'phone',
            'tel-national': 'phone',
            'tel-country-code': 'country_code',
            'street-address': 'address',
            'address-line1': 'address',
            'address-line2': 'address_line_2',
            'address-level2': 'city',
            'address-level1': 'state',
            'postal-code': 'zip',
            'country': 'country',
            'country-name': 'country',
            'organization': 'current_company',
            'organization-title': 'current_title',
            'url': 'generic_url'
        };
        const rawLabel = String(field.label || '');
        const rawPlaceholder = String(field.placeholder || '');
        const rawAria = String(field.ariaLabel || '');
        const rawNameId = `${field.name || ''} ${field.id || ''}`.replace(/[_-]+/g, ' ');
        const fieldType = String(field.inputType || field.type || '').toLowerCase();
        const combinedLinkCue = `${rawLabel} ${rawPlaceholder} ${rawAria} ${rawNameId}`.toLowerCase();

        // Preserve platform-specific cues over generic autocomplete="url"
        const acToken = String(field.autocomplete || field.element?.getAttribute?.('autocomplete') || '').trim().toLowerCase().split(/\s+/).pop() || '';
        if (acToken && acMap[acToken] && (!rawLabel || !/\bother\s*social\b/i.test(rawLabel))) {
            if (acToken === 'url') {
                if (this.hasBoundaryMatch(combinedLinkCue, 'linkedin')) {
                    return { intent: 'linkedin', linkIntent: 'linkedin_url', confidence: 0.96, matchedPattern: 'autocomplete=url+linkedin' };
                }
                if (this.hasBoundaryMatch(combinedLinkCue, 'github')) {
                    return { intent: 'github', linkIntent: 'github_url', confidence: 0.96, matchedPattern: 'autocomplete=url+github' };
                }
                if (this.hasBoundaryMatch(combinedLinkCue, 'twitter') || this.hasBoundaryMatch(combinedLinkCue, 'x profile')) {
                    return { intent: 'twitter', linkIntent: 'twitter_url', confidence: 0.96, matchedPattern: 'autocomplete=url+twitter' };
                }
                if (this.hasBoundaryMatch(combinedLinkCue, 'portfolio')) {
                    return { intent: 'portfolio', linkIntent: 'portfolio_url', confidence: 0.96, matchedPattern: 'autocomplete=url+portfolio' };
                }
                return { intent: 'generic_url', linkIntent: 'generic_url', confidence: 0.92, matchedPattern: 'autocomplete=url' };
            }
            return {
                intent: acMap[acToken],
                confidence: 0.96,
                matchedPattern: `autocomplete=${acToken}`
            };
        }

        const rawLabelOnly = rawLabel.toLowerCase();
        if (/\bcountry\b/i.test(rawLabelOnly) && !/\b(code|dial(?:ing)?|prefix|isd|calling|phone|mobile|tel|authorized|eligible|citizen)\b/i.test(rawLabelOnly)) {
            return {
                intent: 'country',
                confidence: 0.95,
                matchedPattern: 'country'
            };
        }

        const label = (rawLabel + ' ' + rawPlaceholder + ' ' + rawAria).toLowerCase();

        let bestMatch = null;
        let bestConfidence = 0;

        for (const [intent, config] of Object.entries(this.intentPatterns)) {
            if (config.exclude && config.exclude.some(ex => this.hasBoundaryMatch(label, ex))) {
                continue;
            }
            for (const pattern of config.patterns) {
                const rawConfidence = this.calculateSimilarity(label, pattern);
                const score = rawConfidence * config.confidence;

                // Favor higher score or more specific (longer) pattern on ties
                const isBetter = score > bestConfidence || (
                    Math.abs(score - bestConfidence) < 0.001 &&
                    bestMatch &&
                    pattern.length > (bestMatch.matchedPattern?.length || 0)
                );

                if (isBetter) {
                    bestConfidence = score;
                    bestMatch = {
                        intent,
                        confidence: score,
                        matchedPattern: pattern
                    };
                }
            }
        }

        const linkIntentMap = {
            linkedin: 'linkedin_url',
            github: 'github_url',
            twitter: 'twitter_url',
            portfolio: 'portfolio_url',
            generic_url: 'generic_url',
            social_other: 'social_other',
            gitlab: 'gitlab_url'
        };

        // Return best match or inspect URL HTML cues (type="url", name/id/placeholder containing url/website/portfolio/link/https://www.)
        if (bestMatch && bestMatch.confidence >= 0.75) {
            if (linkIntentMap[bestMatch.intent]) {
                bestMatch.linkIntent = linkIntentMap[bestMatch.intent];
            }
            return bestMatch;
        }

        if (!this.hasBoundaryMatch(combinedLinkCue, 'company') && !this.hasBoundaryMatch(combinedLinkCue, 'school') && !this.hasBoundaryMatch(combinedLinkCue, 'email')) {
            if (this.hasBoundaryMatch(combinedLinkCue, 'linkedin')) {
                return { intent: 'linkedin', linkIntent: 'linkedin_url', confidence: 0.90, matchedPattern: 'attr=linkedin' };
            }
            if (this.hasBoundaryMatch(combinedLinkCue, 'github')) {
                return { intent: 'github', linkIntent: 'github_url', confidence: 0.90, matchedPattern: 'attr=github' };
            }
            if (this.hasBoundaryMatch(combinedLinkCue, 'gitlab')) {
                return { intent: 'gitlab', linkIntent: 'gitlab_url', confidence: 0.90, matchedPattern: 'attr=gitlab' };
            }
            if (this.hasBoundaryMatch(combinedLinkCue, 'twitter')) {
                return { intent: 'twitter', linkIntent: 'twitter_url', confidence: 0.90, matchedPattern: 'attr=twitter' };
            }
            if (this.hasBoundaryMatch(combinedLinkCue, 'portfolio')) {
                return { intent: 'portfolio', linkIntent: 'portfolio_url', confidence: 0.88, matchedPattern: 'attr=portfolio' };
            }
            const hasUrlHtmlCue = fieldType === 'url' ||
                /(?:https?:\/\/|www\.)/i.test(rawPlaceholder) ||
                /\b(?:url|website|portfolio|linkedin|github|twitter|gitlab|link)\b/i.test(rawNameId) ||
                /\b(?:url|website|link|profile\s*url|additional\s*link|other\s*url)\b/i.test(label);
            if (hasUrlHtmlCue) {
                return { intent: 'generic_url', linkIntent: 'generic_url', confidence: 0.88, matchedPattern: 'url_html_cue' };
            }
        }

        return {
            intent: 'unknown',
            confidence: 0,
            matchedPattern: null,
            originalLabel: field.label
        };
    }

    /**
     * Symbol-safe word boundary check: prevents plain words from colliding with substrings
     * (e.g. 'exp' matching 'Expected...', 'age' matching 'Language') while preserving
     * technical tokens such as 'C++', 'C#', '.NET', and 'Node.js'.
     */
    hasBoundaryMatch(label, pattern) {
        const lbl = String(label || '');
        const pat = String(pattern || '').trim();
        if (!lbl || !pat) return false;
        const escapedPattern = pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const boundaryRegex = new RegExp(`(?:^|[\\s/:()\\-.,?*])${escapedPattern}(?=$|[\\s/:()\\-.,?*])`, 'i');
        return boundaryRegex.test(lbl);
    }

    /**
     * Calculate similarity between label and pattern
     */
    calculateSimilarity(label, pattern) {
        // Symbol-safe boundary match
        if (this.hasBoundaryMatch(label, pattern)) {
            return 0.95;
        }

        // Word-based matching
        const tokenize = (s) => String(s || '')
            .split(/[\s/:(),?*]+/)
            .map(w => w.replace(/^[.\-]+|[.,?*]+$/g, '').trim())
            .filter(w => w.length > 0);
        const labelWords = tokenize(label);
        const patternWords = tokenize(pattern);

        const labelSet = new Set(labelWords);
        const patternSet = new Set(patternWords);

        const intersection = [...labelSet].filter(word => patternSet.has(word)).length;
        const union = new Set([...labelSet, ...patternSet]).size;

        if (union === 0) return 0;

        return intersection / union;
    }
}


/**
 * Intelligent Option Matcher - Chooses best option from dropdowns
 */
class IntelligentOptionMatcher {
    constructor() {
        this.learningEngine = null; // Will be set by AUE
    }

    /**
     * Find best matching option for a field
     */
    async findBestMatch(field, profile, context = {}) {
        const { options, semanticIntent } = field;

        if (!options || options.length === 0) {
            return null;
        }

        // Get user value from profile
        const userValue = this.getUserValue(semanticIntent.intent, profile);
        const intent = semanticIntent?.intent || '';
        const label = (field.label || '').toLowerCase();

        // 1. Gender Option Selection
        if (intent === 'gender' || /\bgender\b|\bsex\b/i.test(label)) {
            const userGen = String(userValue || profile.gender || 'Male').toLowerCase();
            if (/male|man/i.test(userGen) && !/fe/i.test(userGen)) {
                const opt = options.find(o => {
                    const t = String(o.label || o.value || o || '').toLowerCase().trim();
                    return /^(male|man|m)$/i.test(t) || (t.includes('male') && !t.includes('female'));
                });
                if (opt) return opt;
            } else if (/female|woman/i.test(userGen)) {
                const opt = options.find(o => {
                    const t = String(o.label || o.value || o || '').toLowerCase().trim();
                    return /^(female|woman|f)$/i.test(t) || t.includes('female');
                });
                if (opt) return opt;
            }
        }

        // 2. Country Code Dropdown Selection
        if (intent === 'country_code' || /country\s*code|dial\s*code|\bisd\b/i.test(label)) {
            const code = String(userValue || profile.country_code || '+91');
            const rawCode = code.replace(/^\+/, '');
            const opt = options.find(o => {
                const t = String(o.label || o.value || o || '').toLowerCase();
                return t.includes(`+${rawCode}`) || t.includes(`(${rawCode})`) || t.includes(code) || t.includes('india');
            });
            if (opt) return opt;
        }

        // 3. Ex-Employee Option Selection (Default 'No' for ex-employee)
        if (intent === 'ex_employee' || /ex[- ]employee|former\s*employee|previously\s*(?:been\s*)?(?:worked|employed)|ever\s*worked/i.test(label)) {
            const opt = options.find(o => /^(no|false|never)$/i.test(String(o.label || o.value || o || '').trim()));
            if (opt) return opt;
        }

        // 4. Notice Period & Earliest Date Options
        if (intent === 'notice_period' || intent === 'earliest_date' || /notice|availability|start\s*date/i.test(label)) {
            const userNotice = String(userValue || profile.notice_period || 'Immediately').toLowerCase();
            const opt = options.find(o => {
                const t = String(o.label || o.value || o || '').toLowerCase();
                if (/immediate|now/i.test(userNotice) && /immediate|now|less\s*than/i.test(t)) return true;
                if (/30\s*day|1\s*month/i.test(userNotice) && (/30\s*day/i.test(t) || /1\s*month/i.test(t))) return true;
                if (/15\s*day|2\s*week/i.test(userNotice) && (/15\s*day/i.test(t) || /2\s*week/i.test(t))) return true;
                if (/60\s*day|2\s*month/i.test(userNotice) && (/60\s*day/i.test(t) || /2\s*month/i.test(t))) return true;
                if (/90\s*day|3\s*month/i.test(userNotice) && (/90\s*day/i.test(t) || /3\s*month/i.test(t))) return true;
                return false;
            });
            if (opt) return opt;
        }

        if (!userValue) {
            return null;
        }

        // Check learning engine for previous selection
        const previousSelection = await this.getPreviousSelection(field, userValue);
        if (previousSelection && previousSelection.confidence > 0.8) {
            return previousSelection.option;
        }

        // Try exact match
        const exactMatch = this.findExactMatch(options, userValue);
        if (exactMatch) {
            return exactMatch;
        }

        // Try fuzzy match
        const fuzzyMatch = this.findFuzzyMatch(options, userValue);
        if (fuzzyMatch && fuzzyMatch.confidence > 0.7) {
            return fuzzyMatch.option;
        }

        // Use context-aware matching
        const contextMatch = this.findContextualMatch(options, userValue, context);
        if (contextMatch && contextMatch.confidence > 0.6) {
            // Ask user for confirmation if confidence is low
            if (contextMatch.confidence < 0.8) {
                const confirmed = await this.askUserConfirmation(field, contextMatch.option);
                if (confirmed) {
                    await this.saveUserChoice(field, userValue, contextMatch.option);
                    return contextMatch.option;
                }
            }
            return contextMatch.option;
        }

        // If no good match, ask user
        return await this.askUserToSelect(field, options);
    }

    /**
     * Get user value from profile based on intent
     */
    getUserValue(intent, profile) {
        // Map intent to profile field
        const mapping = {
            email: profile.email,
            full_name: profile.full_name,
            first_name: profile.first_name,
            last_name: profile.last_name,
            phone: profile.phone,
            address: profile.address,
            city: profile.city,
            state: profile.state,
            zip: profile.zip,
            country: profile.country,
            current_company: profile.current_company,
            current_title: profile.current_title,
            linkedin: profile.linkedin,
            github: profile.github,
            portfolio: profile.portfolio,
            years_of_experience: profile.years_of_experience,
            skills: profile.skills,
            expected_salary: profile.expected_salary,
            notice_period: profile.notice_period,
            earliest_date: profile.earliest_date || profile.notice_period,
            work_authorization: profile.work_authorization,
            work_environment: profile.work_environment,
            preferred_location: profile.preferred_location,
            gender: profile.gender || 'Male',
            country_code: profile.country_code || '+91',
            street_address: profile.street_address || profile.address,
            address_line_2: profile.address_line2 || profile.address_line_2 || ''
        };

        return mapping[intent] || null;
    }

    /**
     * Find exact match in options
     */
    findExactMatch(options, userValue) {
        const valueStr = String(userValue).toLowerCase().trim();

        for (const option of options) {
            const optionValue = String(option.value).toLowerCase().trim();
            const optionLabel = String(option.label).toLowerCase().trim();

            if (optionValue === valueStr || optionLabel === valueStr) {
                return option;
            }
        }

        return null;
    }

    /**
     * Find fuzzy match using string similarity
     */
    findFuzzyMatch(options, userValue) {
        const valueStr = String(userValue).toLowerCase().trim();
        let bestMatch = null;
        let bestScore = 0;

        for (const option of options) {
            const optionLabel = String(option.label).toLowerCase().trim();

            // Check if option contains user value
            if (optionLabel.includes(valueStr)) {
                const score = valueStr.length / optionLabel.length;
                if (score > bestScore) {
                    bestScore = score;
                    bestMatch = option;
                }
            }

            // Check if user value contains option
            if (valueStr.includes(optionLabel)) {
                const score = optionLabel.length / valueStr.length;
                if (score > bestScore) {
                    bestScore = score;
                    bestMatch = option;
                }
            }
        }

        return bestMatch ? { option: bestMatch, confidence: bestScore } : null;
    }

    /**
     * Find contextual match using job description and other context
     */
    findContextualMatch(options, userValue, context) {
        // For now, use fuzzy match
        // TODO: Implement ML-based contextual matching
        return this.findFuzzyMatch(options, userValue);
    }

    /**
     * Get previous user selection from learning engine
     */
    async getPreviousSelection(field, userValue) {
        if (!this.learningEngine) return null;
        return await this.learningEngine.getPreviousChoice(field, userValue);
    }

    /**
     * Save user choice to learning engine
     */
    async saveUserChoice(field, userValue, selectedOption) {
        if (!this.learningEngine) return;
        await this.learningEngine.saveChoice(field, userValue, selectedOption);
    }

    /**
     * Ask user for confirmation
     */
    async askUserConfirmation(field, suggestedOption) {
        // TODO: Implement UI for user confirmation
        // For now, accept suggestion
        return true;
    }

    /**
     * Ask user to manually select
     */
    async askUserToSelect(field, options) {
        // TODO: Implement UI for manual selection
        // For now, return null (skip field)
        console.log(`[Matcher] ⚠️ Could not auto-select for field: ${field.label}`);
        return null;
    }
}


/**
 * Learning Engine - Learns from user selections and corrections
 */
class LearningEngine {
    constructor() {
        this.storageKey = 'aue_learning_data';
    }

    /**
     * Get previous choice for a field
     */
    async getPreviousChoice(field, userValue) {
        const data = await this.loadLearningData();
        const key = this.generateKey(field.label, field.semanticIntent.intent, userValue);

        if (data[key]) {
            return {
                option: data[key].option,
                confidence: data[key].confidence,
                uses: data[key].uses
            };
        }

        return null;
    }

    /**
     * Save user choice
     */
    async saveChoice(field, userValue, selectedOption) {
        const data = await this.loadLearningData();
        const key = this.generateKey(field.label, field.semanticIntent.intent, userValue);

        if (data[key]) {
            // Increment uses and adjust confidence
            data[key].uses++;
            data[key].confidence = Math.min(0.95, data[key].confidence + 0.05);
        } else {
            // New entry
            data[key] = {
                fieldLabel: field.label,
                intent: field.semanticIntent.intent,
                userValue: userValue,
                option: selectedOption,
                confidence: 0.7,
                uses: 1,
                timestamp: new Date().toISOString()
            };
        }

        await this.saveLearningData(data);
    }

    /**
     * Record user correction (when user changes an auto-filled value)
     */
    async recordCorrection(field, oldValue, newValue) {
        const data = await this.loadLearningData();
        const key = this.generateKey(field.label, field.semanticIntent.intent, oldValue);

        // Lower confidence for old choice
        if (data[key]) {
            data[key].confidence = Math.max(0.3, data[key].confidence - 0.2);
        }

        // Create new entry for corrected value
        await this.saveChoice(field, oldValue, newValue);
    }

    /**
     * Generate unique key for field + value combination
     */
    generateKey(fieldLabel, intent, userValue) {
        const normalized = `${fieldLabel}_${intent}_${userValue}`.toLowerCase().replace(/\s+/g, '_');
        return normalized.substring(0, 100); // Limit length
    }

    /**
     * Load learning data from storage
     */
    async loadLearningData() {
        return new Promise((resolve) => {
            chrome.storage.local.get([this.storageKey], (result) => {
                resolve(result[this.storageKey] || {});
            });
        });
    }

    /**
     * Save learning data to storage
     */
    async saveLearningData(data) {
        return new Promise((resolve) => {
            chrome.storage.local.set({ [this.storageKey]: data }, resolve);
        });
    }

    /**
     * Export learning data
     */
    async exportData() {
        return await this.loadLearningData();
    }

    /**
     * Clear learning data
     */
    async clearData() {
        await this.saveLearningData({});
    }
}

// Export classes
if (typeof window !== 'undefined') {
    window.ApplicationUnderstandingEngine = ApplicationUnderstandingEngine;
    window.PlatformDetector = PlatformDetector;
    window.FieldClassifier = FieldClassifier;
    window.IntelligentOptionMatcher = IntelligentOptionMatcher;
    window.LearningEngine = LearningEngine;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = ApplicationUnderstandingEngine;
    module.exports.ApplicationUnderstandingEngine = ApplicationUnderstandingEngine;
    module.exports.PlatformDetector = PlatformDetector;
    module.exports.FieldClassifier = FieldClassifier;
    module.exports.IntelligentOptionMatcher = IntelligentOptionMatcher;
    module.exports.LearningEngine = LearningEngine;
}

