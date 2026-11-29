/**
 * Question Extraction Engine
 * Extracts open-ended questions and form fields across major ATS platforms and generic HTML forms,
 * producing standardized JSON objects.
 */

class QuestionExtractionEngine {
    constructor() {
        this.platform = this.detectPlatform();
    }

    /**
     * Detect the ATS platform based on URL, meta tags, or DOM markers.
     */
    detectPlatform() {
        const url = (typeof window !== 'undefined' && window.location ? window.location.href : '').toLowerCase();
        
        if (url.includes('docs.google.com/forms') || url.includes('forms.gle')) return 'Google Forms';
        if (url.includes('typeform.com')) return 'Typeform';
        if (url.includes('tally.so')) return 'Tally';
        if (url.includes('jotform.com')) return 'Jotform';
        if (url.includes('greenhouse.io')) return 'Greenhouse';
        if (url.includes('jobs.lever.co') || url.includes('lever.co')) return 'Lever';
        if (url.includes('ashbyhq.com')) return 'Ashby';
        if (url.includes('myworkdayjobs.com') || url.includes('workday.com')) return 'Workday';
        if (url.includes('smartrecruiters.com')) return 'SmartRecruiters';
        if (url.includes('taleo.net')) return 'Taleo';
        if (url.includes('successfactors.com')) return 'SuccessFactors';
        if (url.includes('workable.com')) return 'Workable';
        if (url.includes('bamboohr.com')) return 'BambooHR';
        if (url.includes('breezy.hr')) return 'Breezy';
        if (url.includes('rippling.com')) return 'Rippling';
        if (url.includes('icims.com')) return 'iCIMS';
        if (url.includes('linkedin.com')) return 'LinkedIn';
        if (url.includes('indeed.com')) return 'Indeed';
        if (url.includes('wellfound.com')) return 'Wellfound';
        if (url.includes('internshala.com')) return 'Internshala';
        
        // Additional DOM checks if URL is masked / embedded iframe
        if (typeof document !== 'undefined') {
            if (document.querySelector('.freebirdFormviewerViewFormCard, [data-params*="entry."]')) return 'Google Forms';
            if (document.getElementById('grnhse_app')) return 'Greenhouse';
            if (document.querySelector('.lever-job-page')) return 'Lever';
            if (document.querySelector('meta[property="og:site_name"][content="Ashby"]')) return 'Ashby';
            if (document.querySelector('[data-automation-id="workday-logo"]')) return 'Workday';
            if (document.querySelector('meta[name="apple-itunes-app"][content*="smartrecruiters"]')) return 'SmartRecruiters';
        }
        
        return 'Generic';
    }

    /**
     * Main entry point to extract all questions on the page.
     * @returns {Array<Object>} Array of standardized Question JSON objects
     */
    extractAll() {
        console.log(`[QEE] Running extraction for platform: ${this.platform}`);
        
        // Find candidate inputs (we focus on inputs that usually hold open-ended questions)
        const rawCandidates = [
            ...document.querySelectorAll('textarea'),
            ...document.querySelectorAll('input[type="text"], input:not([type])'),
            // Including contenteditable for custom inputs
            ...document.querySelectorAll('[contenteditable="true"]'),
            ...document.querySelectorAll('[role="textbox"]')
        ];

        // Deduplicate elements while preserving order
        const uniqueCandidates = Array.from(new Set(rawCandidates));

        // Sort candidates in strict visual top-to-bottom, left-to-right reading sequence
        uniqueCandidates.sort((a, b) => {
            const rectA = a.getBoundingClientRect ? a.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, left: 0 };
            if (Math.abs(rectA.top - rectB.top) > 5) {
                return rectA.top - rectB.top;
            }
            return rectA.left - rectB.left;
        });

        const questions = [];
        
        uniqueCandidates.forEach(el => {
            // Filter out captcha widgets and response containers
            if (el.name && /captcha|recaptcha|turnstile/i.test(el.name)) return;
            if (el.id && /captcha|recaptcha|turnstile/i.test(el.id)) return;
            if (el.closest && el.closest('.h-captcha, .g-recaptcha, [data-sitekey], .cf-turnstile')) return;

            // Filter out hidden or tiny inputs
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 100, height: 20 };
            if (rect.width < 10 || rect.height < 10) return;
            if (el.offsetParent === null && rect.width === 0 && rect.height === 0) return;

            // Extract raw data
            const extracted = this.extractFieldData(el);
            
            // Heuristic to determine if this is actually a "Question" worth answering vs standard field (e.g. "First Name")
            if (this.isLikelyQuestion(extracted)) {
                questions.push(extracted);
            }
        });

        console.log(`[QEE] Extracted ${questions.length} questions`);
        return questions;
    }

    /**
     * Extracts full structured data for a single input element.
     */
    extractFieldData(el) {
        return {
            id: this.generateFieldId(el),
            questionText: this.extractQuestionText(el),
            placeholder: el.placeholder || el.getAttribute('placeholder') || '',
            helpText: this.extractHelpText(el),
            required: this.extractRequiredStatus(el),
            maxLength: this.extractMaxLength(el),
            fieldType: el.tagName.toLowerCase() === 'input' ? (el.type || 'text') : el.tagName.toLowerCase(),
            sectionHeading: this.extractSectionHeading(el),
            nearbyLabels: this.extractNearbyLabels(el),
            validationHints: this.extractValidationHints(el),
            element: el // Keep reference for filling later
        };
    }

    /**
     * Generate a stable, unique ID for the field.
     */
    generateFieldId(el) {
        if (el.id) return el.id;
        if (el.name) return `name-${el.name}`;
        
        // Generate a random stable-ish ID based on its position
        const index = Array.from(document.querySelectorAll(el.tagName)).indexOf(el);
        return `anon-${el.tagName.toLowerCase()}-${index}`;
    }

    /**
     * Extracts the primary question text / label for the field.
     */
    extractQuestionText(el) {
        let labelText = '';

        // 1. Check for standard <label for="...">
        if (el.id) {
            const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (label) {
                // Remove any child spans (like required '*' markers) before getting text
                const clone = label.cloneNode(true);
                const reqMarks = clone.querySelectorAll('.asterisk, .required, [title="required"]');
                reqMarks.forEach(m => m.remove());
                labelText = clone.textContent.trim();
            }
        }

        // 2. Check aria attributes
        if (!labelText && el.getAttribute('aria-label')) {
            labelText = el.getAttribute('aria-label');
        }

        if (!labelText && el.getAttribute('aria-labelledby')) {
            const ref = document.getElementById(el.getAttribute('aria-labelledby'));
            if (ref) labelText = ref.textContent.trim();
        }

        // 3. Platform specific logic (Workday often uses complex label structures)
        if (!labelText && this.platform === 'Workday') {
            const container = el.closest('[data-automation-id="formField"]');
            if (container) {
                const label = container.querySelector('[data-automation-id="formLabel"]');
                if (label) labelText = label.textContent.trim();
            }
        }

        // 4. Wrapping label
        if (!labelText) {
            const wrap = el.closest('label');
            if (wrap) {
                const clone = wrap.cloneNode(true);
                // Remove the input itself from the text
                const inputInClone = clone.querySelector(el.tagName);
                if (inputInClone) inputInClone.remove();
                labelText = clone.textContent.trim();
            }
        }

        // 4.5. Shadow DOM host & Surrounding container label (SmartRecruiters <spl-input>, Ashby, Workday)
        if (!labelText) {
            const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
            if (root && root.host) {
                const host = root.host;
                const hostAttr = host.getAttribute('label') || host.getAttribute('aria-label');
                if (hostAttr && hostAttr.trim().replace(/^\*+$/, '')) {
                    labelText = hostAttr.trim();
                } else if (typeof host.querySelector === 'function') {
                    const slotted = host.querySelector('[slot="label"], label, .label, [class*="label" i], [class*="question" i]');
                    if (slotted && slotted.textContent.trim().replace(/^\*+$/, '')) {
                        labelText = slotted.textContent.trim();
                    }
                }
            }
        }

        if (!labelText) {
            let cur = el;
            for (let step = 0; step < 8 && cur; step++) {
                if (typeof cur.matches === 'function' && cur.matches('.form-group, .field, [class*="field"], [class*="question" i], spl-input, spl-textarea, spl-select, spl-radio-group, custom-field, [data-qa*="field"]')) {
                    const candLabels = cur.querySelectorAll('label, [class*="label" i], [class*="title" i], [class*="question" i], [data-qa*="label"]');
                    for (const candLabel of candLabels) {
                        if (candLabel === el || (typeof candLabel.contains === 'function' && candLabel.contains(el))) continue;
                        let txt = '';
                        if (typeof candLabel.cloneNode === 'function') {
                            const clone = candLabel.cloneNode(true);
                            const reqMarks = typeof clone.querySelectorAll === 'function' ? clone.querySelectorAll('.asterisk, .required, [title="required"]') : [];
                            Array.from(reqMarks).forEach(m => typeof m.remove === 'function' && m.remove());
                            txt = clone.textContent.trim();
                        } else {
                            txt = (candLabel.textContent || '').trim();
                        }
                        if (txt && !/^(\*+|\d+\s*\/\s*\d+)$/.test(txt)) {
                            labelText = txt;
                            break;
                        }
                    }
                    if (!labelText && cur.previousElementSibling && (!cur.previousElementSibling.querySelector || !cur.previousElementSibling.querySelector('input, select, textarea'))) {
                        const prevTxt = (cur.previousElementSibling.textContent || '').trim();
                        if (prevTxt && prevTxt.length > 2 && prevTxt.length < 500 && !/^(\*+|\d+\s*\/\s*\d+)$/.test(prevTxt)) {
                            labelText = prevTxt;
                        }
                    }
                    if (labelText) break;
                }
                cur = cur.parentElement || (typeof cur.getRootNode === 'function' && cur.getRootNode().host ? cur.getRootNode().host : null);
            }
        }

        // 5. Preceding text heuristic
        if (!labelText) {
            let current = el.previousElementSibling;
            for (let i = 0; i < 3 && current; i++) {
                if (['LABEL', 'DIV', 'P', 'SPAN'].includes(current.tagName)) {
                    const txt = current.textContent.trim();
                    if (txt.length > 3 && !/^(\*+|\d+\s*\/\s*\d+)$/.test(txt)) {
                        labelText = txt;
                        break;
                    }
                }
                current = current.previousElementSibling;
            }
        }

        // 6. Visual proximity fallback (Claude in Chrome visual-geometric grounding)
        if (!labelText && typeof el.getBoundingClientRect === 'function') {
            labelText = this.findVisualProximityLabel(el);
        }

        // 7. Input attribute fallbacks (title, placeholder, data-qa, name, id)
        if (!labelText) {
            labelText = el.getAttribute('title') || 
                        el.placeholder || 
                        el.getAttribute('data-qa') || 
                        el.getAttribute('data-automation-id') || 
                        el.name || 
                        el.id || '';
        }

        return this.cleanText(labelText).replace(/\s*\d+\s*\/\s*\d+\s*$/g, '').trim();
    }

    /**
     * Extract the discrete option label for a radio button or checkbox item
     * (e.g. "Yes", "No", "Male", "Female"), avoiding the enclosing question title.
     */
    extractOptionLabel(input) {
        if (!input) return '';

        // 1. Explicit <label for="id">
        if (input.id) {
            const root = typeof input.getRootNode === 'function' ? input.getRootNode() : null;
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : document;
            const labelEl = searchRoot.querySelector(`label[for="${CSS.escape(input.id)}"]`);
            if (labelEl) {
                const clone = labelEl.cloneNode(true);
                const reqs = clone.querySelectorAll('.asterisk, .required, [title="required"]');
                reqs.forEach(r => r.remove());
                const text = clone.textContent.trim();
                if (text && text.length < 150) return text;
            }
        }

        // 2. Immediate parent or enclosing <label>
        const parentLabel = input.closest('label');
        if (parentLabel) {
            const clone = parentLabel.cloneNode(true);
            const nestedInput = clone.querySelector('input');
            if (nestedInput) nestedInput.remove();
            const text = clone.textContent.trim();
            if (text && text.length < 150) return text;
        }

        // 3. Sibling label or span/div text (e.g. SmartRecruiters .c-radio__text, .c-radio__label, or adjacent span)
        const parent = input.parentElement;
        if (parent) {
            const siblingLabel = parent.querySelector('label, .c-radio__text, .c-radio__label, .radio-label, .custom-control-label, [class*="label" i], [class*="text" i]');
            if (siblingLabel && siblingLabel !== input && !siblingLabel.contains(input)) {
                const text = siblingLabel.textContent.trim();
                if (text && text.length < 150) return text;
            }
        }

        // 4. Next immediate sibling element or text node
        let next = input.nextSibling;
        while (next) {
            if (next.nodeType === Node.TEXT_NODE) {
                const t = next.textContent.trim();
                if (t && t.length < 100) return t;
            } else if (next.nodeType === Node.ELEMENT_NODE) {
                const t = next.textContent.trim();
                if (t && t.length < 150) return t;
                break;
            }
            next = next.nextSibling;
        }

        // 5. Value or aria-label
        const ariaLabel = input.getAttribute('aria-label');
        if (ariaLabel && ariaLabel.trim().length < 100) return ariaLabel.trim();

        if (input.value && !/^(?:on|off|true|false)$/i.test(input.value)) {
            return input.value.trim();
        }

        return input.value || '';
    }

    /**
     * Find nearest label text based on 2D visual layout (above or to the left)
     * Inspired by vision-grounded web agents (Claude in Chrome / browser-use).
     */
    findVisualProximityLabel(el) {
        if (!el || typeof el.getBoundingClientRect !== 'function') return '';
        const targetRect = el.getBoundingClientRect();
        if (targetRect.width === 0 && targetRect.height === 0) return '';

        const container = el.closest('form, [role="form"], [data-automation-id="formField"], .form-group, fieldset') || el.parentElement;
        if (!container) return '';

        const textElements = Array.from(container.querySelectorAll('label, p, span, div, h1, h2, h3, h4, h5, h6, dt, b, strong'))
            .filter(node => {
                if (node === el || node.contains(el)) return false;
                const text = (node.textContent || '').trim();
                if (text.length < 2 || text.length > 250) return false;
                // Exclude other inputs/buttons/selects
                if (node.querySelector('input, select, textarea, button')) return false;
                return true;
            });

        let bestMatch = null;
        let lowestDistance = Infinity;

        for (const candidate of textElements) {
            const candRect = candidate.getBoundingClientRect();
            if (candRect.width === 0 && candRect.height === 0) continue;

            const deltaY = targetRect.top - candRect.bottom;
            const deltaX = targetRect.left - candRect.right;

            // Priority 1: Directly above within 100px vertical distance
            if (deltaY >= -10 && deltaY <= 100 && Math.abs(candRect.left - targetRect.left) < 150) {
                const dist = Math.abs(deltaY) + Math.abs(candRect.left - targetRect.left) * 0.5;
                if (dist < lowestDistance) {
                    lowestDistance = dist;
                    bestMatch = candidate;
                }
            }
            // Priority 2: Directly to the left on the same horizontal line (within 20px Y-alignment, 250px X-distance)
            else if (deltaX >= 0 && deltaX <= 250 && Math.abs(candRect.top - targetRect.top) < 25) {
                const dist = deltaX + Math.abs(candRect.top - targetRect.top) * 2;
                if (dist < lowestDistance) {
                    lowestDistance = dist;
                    bestMatch = candidate;
                }
            }
        }

        return bestMatch ? (bestMatch.textContent || '').trim() : '';
    }

    /**
     * Detect if an element is a sensitive field (Password, SSN, Credit Card, PIN)
     * Enables automatic masking & user safety pauses.
     */
    isSensitiveField(el, label = '') {
        if (!el) return false;
        const type = (el.type || '').toLowerCase();
        if (type === 'password') return true;

        const checkStr = `${el.id || ''} ${el.name || ''} ${el.autocomplete || ''} ${label}`.toLowerCase();
        const sensitiveRegex = /\b(ssn|social\s*security|tax\s*id|credit\s*card|card\s*number|cvv|cvc|expir|pin|otp|secret|auth\s*token)\b/i;
        return sensitiveRegex.test(checkStr);
    }

    /**
     * Detect if an element is a CAPTCHA or anti-bot challenge
     */
    isCaptchaElement(el) {
        if (!el) return false;
        const className = (typeof el.className === 'string' ? el.className : '') || (typeof el.getAttribute === 'function' ? (el.getAttribute('class') || '') : '');
        const siteKey = typeof el.getAttribute === 'function' ? (el.getAttribute('data-sitekey') || '') : '';
        const checkStr = `${el.id || ''} ${el.name || ''} ${className} ${siteKey}`.toLowerCase();
        if (/captcha|recaptcha|hcaptcha|turnstile|arkose|geetest|datadome|challenge/i.test(checkStr)) {
            return true;
        }
        if (el.closest && el.closest('.h-captcha, .g-recaptcha, [data-sitekey], .cf-turnstile, [id*="captcha"]')) {
            return true;
        }
        return false;
    }

    /**
     * Collect elements deeply across document, open shadow roots, and accessible child iframes.
     */
    collectElementsDeep(rootNode = document, selector = '', collected = [], visited = new Set(), depth = 0) {
        if (!rootNode || depth > 5 || visited.has(rootNode)) return collected;
        visited.add(rootNode);

        try {
            if (typeof rootNode.querySelectorAll === 'function') {
                const els = rootNode.querySelectorAll(selector);
                for (let i = 0; i < els.length; i++) {
                    collected.push(els[i]);
                }
            }

            // Traverse open shadow roots (Web Components / custom elements)
            const allNodes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
            for (let i = 0; i < allNodes.length; i++) {
                const node = allNodes[i];
                if (node && node.shadowRoot && !visited.has(node.shadowRoot)) {
                    this.collectElementsDeep(node.shadowRoot, selector, collected, visited, depth + 1);
                }
            }

            // Traverse accessible child iframes
            const iframes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('iframe, frame') : [];
            for (let i = 0; i < iframes.length; i++) {
                try {
                    const iframe = iframes[i];
                    const iframeDoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
                    if (iframeDoc && !visited.has(iframeDoc)) {
                        this.collectElementsDeep(iframeDoc, selector, collected, visited, depth + 1);
                    }
                } catch (frameErr) {
                    // Cross-origin iframe boundaries
                }
            }
        } catch (e) {
            console.warn('[QEE] Error collecting elements deep:', e);
        }

        return collected;
    }

    /**
     * Extract full Accessibility Tree (AXTree) snapshot of interactive elements on the page.
     * Implements Claude in Chrome's observe layer for multimodal & structured DOM inspection.
     */
    extractAccessibilitySnapshot(rootNode = document) {
        const interactiveSelectors = [
            'input:not([type="hidden"])',
            'textarea',
            'select',
            '[contenteditable="true"]',
            '[role="textbox"]',
            '[role="combobox"]',
            '[role="radio"]',
            '[role="checkbox"]',
            '[role="listbox"]'
        ];

        const selectorStr = interactiveSelectors.join(', ');
        const rawNodes = this.collectElementsDeep(rootNode, selectorStr);

        // Deduplicate while filtering out tiny/invisible nodes and captcha widgets
        const uniqueNodes = Array.from(new Set(rawNodes)).filter(el => {
            // Keep elements that are either visible or standard inputs
            if (el.type === 'hidden') return false;
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 100, height: 20 };
            if (rect.width === 0 && rect.height === 0 && el.offsetParent === null) {
                // If it's a styled radio or checkbox, check if its parent or label has visual dimensions
                if (el.type === 'radio' || el.type === 'checkbox') {
                    const parent = el.parentElement;
                    const pRect = parent && parent.getBoundingClientRect ? parent.getBoundingClientRect() : null;
                    if (pRect && (pRect.width > 0 || pRect.height > 0)) return true;
                }
                return false;
            }
            return true;
        });

        // Sort candidates in strict visual top-to-bottom reading sequence
        uniqueNodes.sort((a, b) => {
            const rectA = a.getBoundingClientRect ? a.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, left: 0 };
            if (Math.abs(rectA.top - rectB.top) > 6) {
                return rectA.top - rectB.top;
            }
            return rectA.left - rectB.left;
        });

        return uniqueNodes.map((el, index) => {
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { top: 0, left: 0, width: 0, height: 0 };
            const tag = (el.tagName || '').toLowerCase();
            const role = (el.getAttribute && el.getAttribute('role')) || (tag === 'select' ? 'combobox' : (el.type || 'textbox'));
            const label = this.extractQuestionText(el);
            const isSensitive = this.isSensitiveField(el, label);
            const isCaptcha = this.isCaptchaElement(el);

            let options = [];
            try {
                if (tag === 'select' && el.options) {
                    options = Array.from(el.options).map(o => ({
                        value: o.value,
                        label: (o.text || o.label || o.value || '').trim()
                    })).filter(o => o.label && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(o.label));
                } else if (role === 'combobox' || role === 'listbox') {
                    const optEls = el.querySelectorAll('[role="option"], li');
                    if (optEls && optEls.length > 0) {
                        options = Array.from(optEls).map(o => ({
                            value: o.getAttribute('data-value') || o.textContent.trim(),
                            label: o.textContent.trim()
                        })).filter(o => o.label);
                    }
                } else if (el.type === 'radio' && el.name) {
                    const group = document.querySelectorAll(`input[type="radio"][name="${CSS.escape(el.name)}"]`);
                    options = Array.from(group).map(r => {
                        const rLabel = this.extractOptionLabel(r) || r.value;
                        return { value: r.value, label: rLabel };
                    });
                }
            } catch (optErr) {}

            return {
                index,
                id: this.generateFieldId(el),
                tag,
                role,
                type: el.type || (tag === 'textarea' ? 'textarea' : (tag === 'select' ? 'select' : 'text')),
                label,
                placeholder: el.placeholder || '',
                helpText: this.extractHelpText(el),
                options,
                value: isSensitive ? '***MASKED***' : (el.value || el.textContent || ''),
                required: this.extractRequiredStatus(el),
                invalid: el.getAttribute('aria-invalid') === 'true' || !!(el.closest && el.closest('.has-error, .is-invalid')),
                disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
                sensitive: isSensitive,
                isCaptcha,
                rect: {
                    top: Math.round(rect.top),
                    left: Math.round(rect.left),
                    width: Math.round(rect.width),
                    height: Math.round(rect.height)
                },
                element: el
            };
        });
    }

    /**
     * Extracts supplementary help text (e.g. "Max 500 words" or "Please describe in detail").
     */
    extractHelpText(el) {
        let helpText = '';
        
        // 1. Check aria-describedby
        const describedBy = el.getAttribute('aria-describedby');
        if (describedBy) {
            const ref = document.getElementById(describedBy);
            if (ref) helpText = ref.textContent;
        }

        // 2. Check platform specific hints
        if (!helpText && this.platform === 'Greenhouse') {
            const desc = el.closest('.field')?.querySelector('.description');
            if (desc) helpText = desc.textContent;
        }

        if (!helpText && this.platform === 'Lever') {
            const desc = el.closest('.application-question')?.querySelector('.application-field-description');
            if (desc) helpText = desc.textContent;
        }

        // 3. Heuristic: Look for small text near the input
        if (!helpText) {
            const parent = el.parentElement;
            if (parent) {
                const hint = parent.querySelector('small, .hint, .help-block, .description, [class*="help"], [class*="hint"]');
                if (hint) helpText = hint.textContent;
            }
        }

        return this.cleanText(helpText);
    }

    /**
     * Determines if the field is required.
     */
    extractRequiredStatus(el) {
        if (el.required) return true;
        if (el.getAttribute('aria-required') === 'true') return true;
        
        // Check for required asterisks in the label
        if (el.id) {
            const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
            if (label && (label.textContent.includes('*') || label.querySelector('.required, .asterisk, [title="required"]'))) {
                return true;
            }
        }

        if (this.platform === 'Workday') {
            const container = el.closest('[data-automation-id="formField"]');
            if (container && container.querySelector('[data-automation-id="requiredStar"]')) return true;
        }

        return false;
    }

    /**
     * Extracts maximum length constraint, returning a number or null.
     */
    extractMaxLength(el) {
        if (el.hasAttribute('maxlength')) {
            const max = parseInt(el.getAttribute('maxlength'), 10);
            if (!isNaN(max) && max > 0) return max;
        }

        // Look for hints in help text like "Max 500 words" or "2000 characters left"
        const helpText = this.extractHelpText(el) || '';
        const charMatch = helpText.match(/(\d+)\s*(character|word)/i);
        if (charMatch) {
            return parseInt(charMatch[1], 10);
        }

        return null;
    }

    /**
     * Extracts the heading of the section this field belongs to.
     */
    extractSectionHeading(el) {
        let current = el.parentElement;
        while (current && current.tagName !== 'BODY') {
            // Check for explicit section elements
            if (current.tagName === 'FIELDSET') {
                const legend = current.querySelector('legend');
                if (legend) return this.cleanText(legend.textContent);
            }
            if (current.tagName === 'SECTION' || current.getAttribute('role') === 'group') {
                const heading = current.querySelector('h1, h2, h3, h4, h5, h6');
                if (heading) return this.cleanText(heading.textContent);
            }

            // Platform specific
            if (this.platform === 'Lever' && current.classList.contains('section-wrapper')) {
                const heading = current.querySelector('.section-heading');
                if (heading) return this.cleanText(heading.textContent);
            }

            // General heuristic: find the nearest preceding heading in the container
            const containerHeadings = current.querySelectorAll('h1, h2, h3');
            if (containerHeadings.length === 1) {
                // If there's exactly one prominent heading in a close wrapper, it's likely the section heading
                // But only use it if we are relatively deep in the DOM to avoid grabbing the page title
                if (current.querySelectorAll('input, textarea').length < 15) {
                     return this.cleanText(containerHeadings[0].textContent);
                }
            }

            current = current.parentElement;
        }
        return '';
    }

    /**
     * Extracts an array of labels/texts located nearby (to provide context for AI).
     */
    extractNearbyLabels(el) {
        const labels = [];
        let current = el.previousElementSibling;
        let count = 0;
        
        while (current && count < 3) {
            const text = this.cleanText(current.textContent);
            if (text && text.length > 3 && text.length < 100) {
                labels.push(text);
            }
            current = current.previousElementSibling;
            count++;
        }
        return labels;
    }

    /**
     * Extracts validation patterns or error messages (hints for how to answer).
     */
    extractValidationHints(el) {
        const hints = [];
        if (el.hasAttribute('pattern')) hints.push(`Pattern: ${el.getAttribute('pattern')}`);
        if (el.hasAttribute('minlength')) hints.push(`Min length: ${el.getAttribute('minlength')}`);
        
        const title = el.getAttribute('title');
        if (title && !this.extractQuestionText(el).includes(title)) {
            hints.push(`Hint: ${title}`);
        }

        // Look for hidden error messages that might reveal rules
        const parent = el.parentElement;
        if (parent) {
            const errors = parent.querySelectorAll('.error-message, .invalid-feedback, [role="alert"]');
            errors.forEach(err => {
                const text = this.cleanText(err.textContent);
                if (text) hints.push(`Error rule: ${text}`);
            });
        }

        return hints;
    }

    /**
     * Filter function to determine if a field is likely an open-ended question that AI should answer,
     * rather than a basic info field (Name, Email, etc).
     */
    isLikelyQuestion(extractedData) {
        const text = (extractedData.questionText + ' ' + extractedData.placeholder).toLowerCase();
        
        // If it's a textarea, it's almost always an open ended question, unless it's a cover letter (which we usually handle separately, but could handle here)
        if (extractedData.fieldType === 'textarea') return true;

        // Common patterns for open ended questions
        const questionPatterns = [
            /\?$/,
            /\bwhy\b/, /\bhow\b/, /\bdescribe\b/, /\btell us\b/, /\bexplain\b/,
            /\bwhat.{0,20}(experience|skills|background|motivat|bring)/,
            /\bplease (share|provide|describe|tell)/,
            /\bachievement\b/, /\bstrength\b/, /\bweakness\b/,
            /\bgoal\b/, /\bself.?introduc/
        ];

        return questionPatterns.some(pattern => pattern.test(text));
    }

    /**
     * Cleans up text by removing extra spaces, newlines, and asterisks.
     */
    cleanText(str) {
        if (!str) return '';
        return str.replace(/[\n\r]+/g, ' ') // replace newlines with space
                  .replace(/\s{2,}/g, ' ')   // collapse multiple spaces
                  .replace(/^\*|\*$/g, '')   // remove leading/trailing asterisks
                  .trim();
    }
}

// Export for module systems (or make available globally in content script)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = QuestionExtractionEngine;
} else {
    window.QuestionExtractionEngine = QuestionExtractionEngine;
}
