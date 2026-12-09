/**
 * Autofill Orchestrator - Phase 2 with Intelligent Mode
 * Coordinates automatic autofill workflow
 * Supports both simple and intelligent modes
 */

class AutofillOrchestrator {
    constructor() {
        this.maxRetries = 3;
        this.delayBetweenFields = 100; // ms
        this.intelligentMode = false; // Can be toggled
    }

    /**
     * Start automatic autofill workflow
     * @param {Object} options - { profile, intelligentMode }
     */
    async start(options = {}) {
        const startTime = Date.now();

        try {
            console.log('[Orchestrator] 🚀 Starting autofill workflow...');
            console.log('[Orchestrator] Options received:', options ? `${Object.keys(options).length} keys` : 'none');

            // Route Autonomous mode through AutonomousAgentOrchestrator.start(),
            // while Instant / simple mode runs the isolated one-shot runInstantFill() flow.
            const AgentClass = (typeof window !== 'undefined' && window.AutonomousAgentOrchestrator) || (typeof AutonomousAgentOrchestrator !== 'undefined' ? AutonomousAgentOrchestrator : null);
            if (AgentClass) {
                const isInstant = options.mode === 'simple' || options.mode === 'instant' || options.fastMode === true;
                const isVisual = !isInstant && !!(options.mode === 'autonomous' || options.visualAgent || options.autonomousMode);
                const agent = new AgentClass();
                if (isInstant && typeof agent.runInstantFill === 'function') {
                    console.log('[Orchestrator] ⚡ Routing Instant mode to isolated runInstantFill()...');
                    return await agent.runInstantFill(options);
                }
                console.log(`[Orchestrator] 🧠 Routing to unified high-precision engine (visual=${isVisual})...`);
                return await agent.start({
                    ...options,
                    mode: 'autonomous',
                    visualAgent: isVisual,
                    fastMode: false
                });
            }

            // Fallback only if AutonomousAgentOrchestrator is unavailable
            const useIntelligentMode = options.intelligentMode || this.intelligentMode;
            if (useIntelligentMode) {
                return await this.runIntelligentMode(options);
            } else {
                return await this.runSimpleMode(options);
            }
        } catch (error) {
            console.error('[Orchestrator] ❌ FATAL ERROR:', error);
            console.error('[Orchestrator] Stack:', error.stack);
            return {
                status: 'AUTOFILL_ERROR',
                data: { 
                    error: error.message,
                    filled: 0, 
                    skipped: 0, 
                    failed: 0, 
                    total: 0
                }
            };
        }
    }

    /**
     * Run intelligent mode using Application Understanding Engine
     */
    async runIntelligentMode(options) {
        try {
            const profile = options.profile || await this.loadProfile();
            
            if (!profile || Object.keys(profile).length === 0) {
                console.log('[Orchestrator] ❌ No profile available');
                return {
                    status: 'NO_PROFILE',
                    data: { filled: 0, skipped: 0, failed: 0, total: 0 }
                };
            }

            // Use Intelligent Form Filler
            const filler = new IntelligentFormFiller();
            const results = await filler.fillForm(profile, options.context || {});

            return {
                status: 'AUTOFILL_COMPLETE',
                mode: 'intelligent',
                data: results
            };
        } catch (error) {
            console.error('[Orchestrator] ❌ Intelligent mode error:', error);
            throw error;
        }
    }

    /**
     * Run simple mode (existing implementation)
     */
    async runSimpleMode(options) {
        const startTime = Date.now();

        try {
            // Step 1: Detect if we're on an application form
            console.log('[Orchestrator] Step 1: Detecting if this is an application form...');
            const isAppForm = this.detectApplicationForm();
            if (!isAppForm) {
                console.log('[Orchestrator] ⚠️  Step 1: Not an application form, aborting');
                return {
                    status: 'NOT_APPLICATION_FORM',
                    mode: 'simple',
                    data: { filled: 0, skipped: 0, failed: 0, total: 0 }
                };
            }
            console.log('[Orchestrator] ✅ Step 1: Confirmed this is an application form');

            // Step 2: Get profile (either from options or from storage)
            console.log('[Orchestrator] Step 2: Getting autofill profile...');
            let profile = options.profile;
            
            if (!profile) {
                // Load from storage if not provided
                console.log('[Orchestrator]   Loading profile from storage...');
                profile = await this.loadProfile();
            } else {
                console.log('[Orchestrator]   Profile provided in options');
            }
            
            if (!profile || Object.keys(profile).length === 0) {
                console.log('[Orchestrator] ❌ Step 2: No profile available');
                return {
                    status: 'NO_PROFILE',
                    mode: 'simple',
                    data: { filled: 0, skipped: 0, failed: 0, total: 0 }
                };
            }
            console.log(`[Orchestrator] ✅ Step 2: Profile loaded with ${Object.keys(profile).length} keys`);

            // Step 3: Detect and map form fields
            console.log('[Orchestrator] Step 3: Detecting form fields...');
            const fields = this.detectFormFields();

            if (!fields || fields.length === 0) {
                console.log('[Orchestrator] ❌ Step 3: No form fields detected');
                return {
                    status: 'NO_FIELDS_DETECTED',
                    data: { filled: 0, skipped: 0, failed: 0, total: 0 }
                };
            }
            console.log(`[Orchestrator] ✅ Step 3: Detected ${fields.length} form fields`);

            // Step 4: Auto-fill form fields
            console.log(`[Orchestrator] Step 4: Auto-filling ${fields.length} form fields...`);
            const results = await this.autofillFormFields(fields, profile);
            console.log(`[Orchestrator] ✅ Step 4: Auto-fill completed`);

            // Step 5: Report results
            const duration = Date.now() - startTime;
            console.log(`[Orchestrator] ⏱️  Autofill completed in ${duration}ms`);
            console.log('[Orchestrator] 📊 Final Results:', results);

            return {
                status: 'AUTOFILL_COMPLETE',
                mode: 'simple',
                data: {
                    filled: results.filled,
                    skipped: results.skipped,
                    failed: results.failed,
                    total: results.total,
                    details: results.details,
                    duration
                }
            };

        } catch (error) {
            console.error('[Orchestrator] ❌ Simple mode error:', error);
            throw error;
        }
    }

    /**
     * Load profile from storage
     */
    async loadProfile() {
        return new Promise((resolve) => {
            chrome.storage.local.get(['profile', 'autofillProfile'], (result) => {
                resolve(result.profile || result.autofillProfile);
            });
        });
    }

    /**
     * Detect if current page is an application form
     */
    detectApplicationForm() {
        const inputs = document.querySelectorAll('input, select, textarea, [role="textbox"], [contenteditable="true"]');
        return inputs.length > 0;
    }

    /**
     * Extract job description from page
     */
    async extractJobDescription() {
        // This would call existing job detection logic from content-script.js
        // For now, return placeholder
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                type: 'EXTRACT_JOB_DESCRIPTION'
            }, (response) => {
                resolve(response?.job || null);
            });
        });
    }

    /**
     * Load user's saved resume from storage
     */
    async loadResume() {
        return new Promise((resolve) => {
            chrome.storage.local.get(['uploadedResume', 'currentProfile'], (result) => {
                let resume = result.uploadedResume;

                if (!resume && result.currentProfile) {
                    // Try to load from profile
                    resume = result.currentProfile.resumeData;
                }

                resolve(resume);
            });
        });
    }

    /**
     * Detect and map all form fields - INTELLIGENT SEMANTIC MATCHING
     */
    detectFormFields() {
        const fields = [];
        // ENHANCED: Semantic field mapping with multiple pattern variations
        const fieldMapper = {
            // Email - multiple variations
            email: [
                'email', 'emailaddress', 'e-mail', 'mail', 'electronic mail',
                'email address', 'your email', 'contact email', 'business email'
            ],
            // Full Name - handles name field that accepts full name
            full_name: [
                'name', 'full name', 'fullname', 'full-name',
                'your name', 'applicant name', 'candidate name', 'person name',
                'complete name', 'entire name'
            ],
            // First Name
            first_name: [
                'first name', 'firstname', 'first-name', 'given name',
                'first', 'given', 'forename', 'your first name'
            ],
            // Last Name
            last_name: [
                'last name', 'lastname', 'last-name', 'family name',
                'surname', 'last', 'family', 'your last name'
            ],
            // Phone - multiple variations including whatsapp, mobile, cell
            phone: [
                'phone', 'telephone', 'mobile', 'cell', 'contact', 'mobile number',
                'phone number', 'cell phone', 'whatsapp', 'mobile phone',
                'contact number', 'phone no', 'tel', 'contact no', 'cellular'
            ],
            // Address
            address: [
                'address', 'street', 'street address', 'residential address',
                'home address', 'full address', 'mailing address', 'location'
            ],
            // City
            city: [
                'city', 'town', 'municipality', 'your city', 'city name'
            ],
            // State/Province/Region
            state: [
                'state', 'province', 'region', 'state/province', 'state province',
                'territory', 'county', 'administrative division', 'your state'
            ],
            // ZIP/Postal Code
            zip: [
                'zip', 'postal', 'postcode', 'zip code', 'postal code',
                'pincode', 'pin', 'postal zip', 'zip-code'
            ],
            // Country
            country: [
                'country', 'nation', 'country name', 'your country'
            ],
            // Current Company/Employment
            current_company: [
                'current company', 'current employer', 'employer', 'company',
                'organization', 'current organization', 'workplace', 'current job company',
                'company name', 'current employment'
            ],
            // Current Job Title
            current_title: [
                'current title', 'current position', 'job title', 'position',
                'current job', 'job title', 'occupation', 'current role',
                'current job title', 'designation'
            ],
            // Expected Salary / Current Salary / Salary (SMART: can fill both fields if needed)
            expected_salary: [
                'expected salary', 'desired salary', 'salary expectation',
                'expected compensation', 'salary requirement', 'salary',
                'annual salary', 'compensation', 'expected pay', 'salary expectancy',
                'current salary', 'current compensation', 'salary cts', 'current cts'
            ],
            // GitHub
            github: [
                'github', 'github profile', 'github url', 'github link',
                'github username', 'github account'
            ],
            // LinkedIn
            linkedin: [
                'linkedin', 'linkedin profile', 'linkedin url', 'linkedin link',
                'linkedin username'
            ],
            // Portfolio/Website
            portfolio: [
                'portfolio', 'website', 'portfolio url', 'portfolio link',
                'personal website', 'web url', 'portfolio website', 'your website'
            ],
            // Years of Experience
            years_of_experience: [
                'years of experience', 'experience', 'yoe', 'years exp',
                'total experience', 'professional experience', 'work experience',
                'experience years', 'exp', 'years in industry'
            ],
            // Skills
            skills: [
                'skills', 'technical skills', 'key skills', 'competencies',
                'expertise', 'abilities', 'skillset'
            ],
            // Notice Period
            notice_period: [
                'notice period', 'notice', 'availability', 'notice required',
                'when available', 'start date'
            ],
            // Work Authorization
            work_authorization: [
                'work authorization', 'authorization', 'visa', 'visa status',
                'work permit', 'eligible to work', 'authorization to work',
                'legal to work'
            ],
            // Work Environment
            work_environment: [
                'work environment', 'work type', 'office', 'remote',
                'working environment', 'work location preference'
            ]
        };

        // Detect all input elements
        const inputElements = document.querySelectorAll('input, select, textarea, [role="textbox"], [contenteditable="true"], [role="radio"], [role="checkbox"], [role="option"]');
        console.log(`[Orchestrator] 🔍 Found ${inputElements.length} input elements on the page`);

        for (const element of inputElements) {
            // Skip hidden fields and buttons
            if (element.type === 'hidden' || element.type === 'button' || element.type === 'submit') {
                continue;
            }

            if (!this.isVisible(element)) {
                continue;
            }

            // Get field label
            const label = this.getFieldLabel(element).toLowerCase().trim();
            
            if (!label) {
                console.log(`[Orchestrator] ⏭️  Skipping field with no label`);
                continue;
            }
            
            // Try to match to a profile field with SMART SEMANTIC MATCHING
            const match = this.semanticFieldMatch(label, fieldMapper);
            
            if (match) {
                fields.push({
                    element,
                    label,
                    fieldType: element.tagName.toLowerCase(),
                    resumeField: match.field,
                    confidence: match.confidence
                });
                console.log(`[Orchestrator] ✅ Detected field: "${label}" → "${match.field}" (confidence: ${match.confidence.toFixed(2)}, ${element.tagName})`);
            } else {
                console.log(`[Orchestrator] ⚠️  No pattern match for field: "${label}"`);
            }
        }

        console.log(`[Orchestrator] 📋 Total detected fields: ${fields.length}`, fields.map(f => ({ label: f.label, field: f.resumeField })));
        return fields;
    }

    /**
     * Check if element is visible
     */
    isVisible(element) {
        if (!element) return false;

        // Check display property
        if (element.style.display === 'none') return false;

        // Check visibility
        if (element.style.visibility === 'hidden') return false;

        // Check opacity
        if (element.style.opacity === '0') return false;

        // Check offsetParent
        if (element.offsetParent === null && element.tagName !== 'BODY') return false;

        return true;
    }

    /**
     * Get field label
     */
    getFieldLabel(element) {
        // Try associated label
        if (element.id) {
            const label = document.querySelector(`label[for="${element.id}"]`);
            if (label) return label.textContent.trim();
        }

        // Try aria-labelledby (Crucial for Google Forms)
        const ariaLabelledby = element.getAttribute('aria-labelledby');
        if (ariaLabelledby) {
            // aria-labelledby can be a space-separated list of IDs
            const ids = ariaLabelledby.split(' ');
            const texts = ids.map(id => {
                const el = document.getElementById(id);
                return el ? el.textContent.trim() : '';
            }).filter(Boolean);
            if (texts.length > 0) return texts.join(' ');
        }

        // Try aria-label
        const ariaLabel = element.getAttribute('aria-label');
        if (ariaLabel) return ariaLabel;

        // Try placeholder
        if (element.placeholder) return element.placeholder;

        // Try name attribute
        if (element.name) return element.name;

        // Try nearby text
        const parent = element.parentElement;
        if (parent) {
            const text = parent.textContent;
            if (text) return text.split(element.textContent)[0].trim();
        }

        // Special case for Google Forms: check preceding siblings of parent elements for role="heading" or just plain text
        let curr = element;
        for (let i = 0; i < 4; i++) { // go up a few levels
            if (!curr) break;
            const parentEl = curr.parentElement;
            if (!parentEl) break;
            // look at previous siblings
            let sibling = parentEl.previousElementSibling;
            if (sibling && sibling.textContent.trim() && sibling.textContent.trim().length < 150) {
                return sibling.textContent.trim();
            }
            curr = parentEl;
        }

        return '';
    }

    /**
     * INTELLIGENT SEMANTIC FIELD MATCHING
     * Matches form field labels to profile fields using:
     * 1. Exact substring matching (highest confidence)
     * 2. Semantic similarity (medium confidence)
     * 3. Word-by-word matching (lower confidence)
     */
    semanticFieldMatch(label, fieldMapper) {
        let bestMatch = null;
        let bestConfidence = 0;

        for (const [fieldName, patterns] of Object.entries(fieldMapper)) {
            for (const pattern of patterns) {
                const confidence = this.calculateMatchConfidence(label, pattern);
                
                if (confidence > bestConfidence) {
                    bestConfidence = confidence;
                    bestMatch = { field: fieldName, confidence };
                    
                    // Only return immediately for an absolute perfect match
                    if (confidence === 1.0) {
                        return bestMatch;
                    }
                }
            }
        }

        // Return match only if confidence is above threshold (0.6 = 60%)
        return bestConfidence >= 0.6 ? bestMatch : null;
    }

    /**
     * Calculate semantic similarity between field label and pattern
     * Returns confidence score 0-1
     */
    calculateMatchConfidence(label, pattern) {
        if (label === pattern) return 1.0;
        
        const labelWords = label.split(/[\s\-_/]+/).filter(w => w.length > 0);
        const patternWords = pattern.split(/[\s\-_/]+/).filter(w => w.length > 0);

        // Word-boundary based exact substring match (e.g. "first name" matches inside "please enter your first name")
        const paddedLabel = ` ${labelWords.join(' ')} `;
        const paddedPattern = ` ${patternWords.join(' ')} `;
        if (paddedLabel.includes(paddedPattern)) {
            // Give higher score if the lengths are closer (penalize "name" matching "first name")
            const lengthRatio = patternWords.length / labelWords.length;
            return 0.8 + (0.15 * lengthRatio);
        }

        // Check if one is prefix of other
        if (label.startsWith(pattern) || pattern.startsWith(label)) {
            return 0.85;
        }

        // Calculate word-level similarity (Jaccard similarity)
        const labelSet = new Set(labelWords.map(w => w.toLowerCase()));
        const patternSet = new Set(patternWords.map(w => w.toLowerCase()));

        // Find intersection and union
        const intersection = [...labelSet].filter(word => patternSet.has(word)).length;
        const union = new Set([...labelSet, ...patternSet]).size;

        if (union === 0) return 0;

        const similarity = intersection / union;

        // Boost confidence for perfect word matches
        if (similarity === 1.0) {
            return 0.95;
        }

        // If at least one word matches, give decent confidence
        if (intersection > 0) {
            // More words matching = higher confidence
            return Math.min(0.85, 0.5 + (intersection / Math.max(labelWords.length, patternWords.length)) * 0.35);
        }

        // Levenshtein distance for typos (e.g., "phne" vs "phone")
        const distance = this.levenshteinDistance(label, pattern);
        const maxLen = Math.max(label.length, pattern.length);
        
        if (distance <= 2 && maxLen > 0) {
            // Small typo distance = good match
            return 0.80 - (distance * 0.05);
        }

        return 0;
    }

    /**
     * Calculate Levenshtein distance for typo detection
     */
    levenshteinDistance(str1, str2) {
        const len1 = str1.length;
        const len2 = str2.length;
        const matrix = Array(len1 + 1).fill(null).map(() => Array(len2 + 1).fill(0));

        for (let i = 0; i <= len1; i++) matrix[i][0] = i;
        for (let j = 0; j <= len2; j++) matrix[0][j] = j;

        for (let i = 1; i <= len1; i++) {
            for (let j = 1; j <= len2; j++) {
                const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
                matrix[i][j] = Math.min(
                    matrix[i - 1][j] + 1,      // deletion
                    matrix[i][j - 1] + 1,      // insertion
                    matrix[i - 1][j - 1] + cost // substitution
                );
            }
        }

        return matrix[len1][len2];
    }

    /**
     * Check if a field is already filled by the user or pre-populated
     */
    isFieldAlreadyFilled(field, element) {
        const el = element || field?.element;
        if (!el) return false;

        const type = field?.type || el.type || el.tagName?.toLowerCase();

        // 1. File inputs
        if (type === 'file' || el.type === 'file') {
            return !!(el.files && el.files.length > 0);
        }

        // 2. Radio buttons
        if (type === 'radio' || el.type === 'radio') {
            if (el.name && typeof document !== 'undefined') {
                return !!document.querySelector(`input[type="radio"][name="${el.name}"]:checked`);
            }
            return !!el.checked;
        }

        // 3. Checkboxes
        if (type === 'checkbox' || el.type === 'checkbox') {
            return !!el.checked;
        }

        // 4. HTML <select> Element
        if (el.tagName === 'SELECT') {
            if (el.selectedIndex < 0) return false;
            const opt = el.options[el.selectedIndex];
            if (!opt) return false;
            const text = (opt.text || '').trim();
            const val = (opt.value || '').trim();
            if (!val && !text) return false;
            return !/^(?:select|choose|--|\bselect\s*an\s*option\b|\bchoose\s*one\b|\bnone\b)$/i.test(text);
        }

        // 5. Custom dropdowns & ARIA comboboxes
        if (type === 'custom-select' || (el.getAttribute && el.getAttribute('role') === 'combobox')) {
            const ariaSelected = (typeof el.querySelector === 'function')
                ? el.querySelector('[aria-selected="true"], [class*="singleValue"], .selected-option, [class*="value-container"]')
                : null;
            if (ariaSelected) {
                const text = (ariaSelected.textContent || '').trim();
                return text.length > 0 && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(text);
            }
            const innerText = (el.innerText || el.textContent || '').trim();
            return innerText.length > 0 && !/^(?:select|choose|--|\bselect\s*an\s*option\b)/i.test(innerText);
        }

        // 6. Contenteditable
        if ((typeof el.hasAttribute === 'function' && el.hasAttribute('contenteditable')) || (el.getAttribute && el.getAttribute('role') === 'textbox')) {
            const text = (el.innerText || el.textContent || '').trim();
            return text.length > 0;
        }

        // 7. Text, email, tel, number, textarea, date
        const val = (el.value || '').trim();
        const placeholder = (el.placeholder || '').trim();
        if (!val) return false;
        if (placeholder && val.toLowerCase() === placeholder.toLowerCase()) return false;
        return true;
    }

    /**
     * Sort fields strictly by visual on-screen coordinates (top-to-bottom, left-to-right)
     */
    sortFieldsSequentially(fields) {
        if (!Array.isArray(fields) || fields.length <= 1) return fields;
        const scrollY = (typeof window !== 'undefined' && typeof window.scrollY === 'number' ? window.scrollY : 0);
        const scrollX = (typeof window !== 'undefined' && typeof window.scrollX === 'number' ? window.scrollX : 0);

        return [...fields].sort((a, b) => {
            const elA = a.element || (a.id && typeof document !== 'undefined' ? document.getElementById(a.id) : null);
            const elB = b.element || (b.id && typeof document !== 'undefined' ? document.getElementById(b.id) : null);
            if (!elA || !elB) return 0;

            const rectA = elA.getBoundingClientRect ? elA.getBoundingClientRect() : { top: 0, left: 0 };
            const rectB = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, left: 0 };
            const topA = (rectA.top || 0) + scrollY;
            const topB = (rectB.top || 0) + scrollY;
            const leftA = (rectA.left || 0) + scrollX;
            const leftB = (rectB.left || 0) + scrollX;

            if (Math.abs(topA - topB) > 8) {
                return topA - topB;
            }
            return leftA - leftB;
        });
    }

    /**
     * Auto-fill all detected form fields - WORKING VERSION
     */
    async autofillFormFields(fields, profile) {
        const sortedFields = this.sortFieldsSequentially(fields);

        const results = {
            filled: 0,
            skipped: 0,
            failed: 0,
            total: sortedFields.length,
            details: [],
            missedFields: []
        };

        console.log(`[Orchestrator] 📋 Starting to fill ${sortedFields.length} fields sequentially with profile keys:`, Object.keys(profile));

        let brain = null;
        try {
            const BrainClass = (typeof window !== 'undefined' && window.PersonalAgentBrain) || (typeof PersonalAgentBrain !== 'undefined' ? PersonalAgentBrain : null);
            if (BrainClass) {
                brain = new BrainClass();
                await brain.init();
                if (profile) {
                    brain.profile = Object.assign({}, brain.profile, profile);
                }
            }
        } catch (e) {
            console.warn('[Orchestrator] Could not initialize PersonalAgentBrain:', e);
        }

        for (const field of sortedFields) {
            try {
                const element = field.element;

                // STRICT USER RULE: Never touch already filled data!
                if (this.isFieldAlreadyFilled(field, element)) {
                    results.skipped++;
                    results.details.push({
                        label: field.label,
                        field: field.resumeField,
                        status: 'skipped',
                        reason: 'Field already filled'
                    });
                    console.log(`[Orchestrator] ⏭️  Skipped field "${field.label}" - already filled with user data.`);
                    continue;
                }

                // Get value from profile using field name
                let value = profile[field.resumeField];

                // If not in profile or needs smart reasoning, consult PersonalAgentBrain
                if ((!value || String(value).trim() === '') && brain) {
                    const brainRes = await brain.resolveAnswer(field, { profile });
                    if (brainRes && brainRes.value !== null && brainRes.value !== undefined && String(brainRes.value).trim() !== '') {
                        value = brainRes.value;
                    }
                }

                if (!value) {
                    results.skipped++;
                    results.missedFields.push(field.label);
                    results.details.push({
                        label: field.label,
                        field: field.resumeField,
                        status: 'skipped',
                        reason: `No data in profile or brain for: ${field.resumeField || field.label}`
                    });
                    console.log(`[Orchestrator] ⏭️  Skipped field "${field.label}" - no value for "${field.resumeField || field.label}"`);
                    continue;
                }

                // Convert value to string
                value = String(value).trim();

                if (!value) {
                    results.skipped++;
                    results.missedFields.push(field.label);
                    console.log(`[Orchestrator] ⏭️  Skipped field "${field.label}" - empty value`);
                    continue;
                }

                // Try to fill the field
                console.log(`[Orchestrator] 🖊️  Filling field "${field.label}" with value: "${value.substring(0, 50)}${value.length > 50 ? '...' : ''}"`);
                const success = await this.fillField(field, value);

                if (success) {
                    results.filled++;
                    results.details.push({
                        label: field.label,
                        field: field.resumeField,
                        status: 'filled',
                        value: value
                    });
                    console.log(`[Orchestrator] ✅ Successfully filled field "${field.label}"`);
                } else {
                    results.failed++;
                    results.details.push({
                        label: field.label,
                        field: field.resumeField,
                        status: 'failed',
                        value: value,
                        reason: 'Element manipulation failed'
                    });
                    console.warn(`[Orchestrator] ❌ Failed to fill field "${field.label}"`);
                }

                // Add delay between fields
                await this.wait(this.delayBetweenFields);

            } catch (error) {
                console.error('[Orchestrator] ❌ Error filling field:', field.label, error);
                results.failed++;
                results.details.push({
                    label: field.label,
                    field: field.resumeField,
                    status: 'error',
                    error: error.message
                });
            }
        }

        console.log('[Orchestrator] 📊 Autofill summary:', { filled: results.filled, skipped: results.skipped, failed: results.failed, total: results.total });
        return results;
    }

    /**
     * Fill a single field - DIRECT IMPLEMENTATION
     */
    async fillField(field, value) {
        const { element, fieldType } = field;

        if (!element || !value) {
            console.warn(`[Orchestrator] ⚠️ Missing element or value for field "${field.label}"`);
            return false;
        }

        try {
            // Focus element first
            element.focus();
            await this.wait(50);

            // Handle different element types directly
            if (element.tagName === 'SELECT') {
                // Handle select/dropdown
                console.log(`[Orchestrator] 📍 Filling SELECT field "${field.label}"`);
                return this.fillSelect(element, value);
            } else if (element.tagName === 'TEXTAREA') {
                // Handle textarea
                console.log(`[Orchestrator] 📍 Filling TEXTAREA field "${field.label}"`);
                const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
                if (descriptor?.set) {
                    descriptor.set.call(element, value);
                } else {
                    element.value = value;
                }
                element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
                element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                return true;
            } else if (element.tagName === 'INPUT') {
                // Handle input field
                const type = element.type?.toLowerCase();
                
                if (type === 'checkbox') {
                    console.log(`[Orchestrator] 📍 Filling CHECKBOX field "${field.label}"`);
                    // Check checkbox based on value
                    const shouldCheck = this.shouldCheck(value);
                    element.checked = shouldCheck;
                    element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                    return true;
                } else if (type === 'radio') {
                    console.log(`[Orchestrator] 📍 Filling RADIO field "${field.label}"`);
                    // Select radio based on value
                    const radioGroup = document.querySelectorAll(`input[name="${element.name}"]`);
                    for (const radio of radioGroup) {
                        if (radio.value === value || radio.getAttribute('value') === value) {
                            radio.checked = true;
                            radio.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                            return true;
                        }
                    }
                    return false;
                } else {
                    console.log(`[Orchestrator] 📍 Filling TEXT INPUT field "${field.label}" (type: ${type})`);
                    // Text input
                    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
                    if (descriptor?.set) {
                        descriptor.set.call(element, value);
                    } else {
                        element.value = value;
                    }
                    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
                    element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                    element.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, composed: true }));
                    return true;
                }
            } else if (element.hasAttribute('contenteditable')) {
                console.log(`[Orchestrator] 📍 Filling CONTENTEDITABLE field "${field.label}"`);
                // Handle contenteditable elements
                element.textContent = value;
                element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
                element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                return true;
            } else {
                const role = element.getAttribute('role');
                if (role === 'radio' || role === 'checkbox' || role === 'option') {
                    console.log(`[Orchestrator] 📍 Filling ROLE=${role.toUpperCase()} field "${field.label}"`);
                    const labelText = field.label || element.getAttribute('aria-label') || element.innerText || '';
                    if (labelText.toLowerCase().includes(value.toLowerCase())) {
                        element.click();
                        return true;
                    }
                    return false;
                }
            }

            console.warn(`[Orchestrator] ⚠️ Unknown element type for field "${field.label}": ${element.tagName}`);
            return false;

        } catch (error) {
            console.error('[Orchestrator] ❌ Error filling field:', field.label, error.message);
            return false;
        }
    }

    /**
     * Fill select/dropdown field
     */
    fillSelect(element, value) {
        if (!element.options) {
            return false;
        }

        const valueStr = String(value).trim().toLowerCase();
        
        // Try to find exact match
        for (let i = 0; i < element.options.length; i++) {
            const option = element.options[i];
            if (option.value.toLowerCase() === valueStr || option.textContent.toLowerCase() === valueStr) {
                element.selectedIndex = i;
                element.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
        }

        // Try partial match
        for (let i = 0; i < element.options.length; i++) {
            const option = element.options[i];
            if (option.textContent.toLowerCase().includes(valueStr) || valueStr.includes(option.textContent.toLowerCase())) {
                element.selectedIndex = i;
                element.dispatchEvent(new Event('change', { bubbles: true }));
                return true;
            }
        }

        // Try value match
        element.value = value;
        element.dispatchEvent(new Event('change', { bubbles: true }));
        return element.value === value;
    }

    /**
     * Determine if value should be checked (for checkboxes)
     */
    shouldCheck(value) {
        if (typeof value === 'boolean') return value;

        const lowerValue = value.toString().toLowerCase();
        return ['yes', 'true', 'checked', '1', 'on'].includes(lowerValue);
    }

    /**
     * Send result back to popup
     */
    sendResult(type, data = {}) {
        chrome.runtime.sendMessage({
            type: 'AUTOFILL_RESULT',
            resultType: type,
            data
        }, (response) => {
            if (chrome.runtime.lastError) {
                console.warn('[Orchestrator] Send result error:', chrome.runtime.lastError);
            }
        });

        return { type, data };
    }

    /**
     * Helper: wait
     */
    wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// Export for use
if (typeof window !== 'undefined') {
    window.AutofillOrchestrator = AutofillOrchestrator;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = AutofillOrchestrator;
}
