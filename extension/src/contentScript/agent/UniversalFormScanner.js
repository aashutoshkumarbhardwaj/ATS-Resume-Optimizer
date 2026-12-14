/**
 * UniversalFormScanner
 * Element-bound W3C accessible-name DOM & Open Shadow DOM scanner,
 * WeakMap + data-agent-uid field registry, strict per-field format validators,
 * and one-time Active Persona profile sanitizer.
 */

const ESSAY_BOILERPLATE_RE = /with\s+a\s+proven\s+track\s+record|i\s+bring\s+rigorous|i\s+am\s+excited\s+to\s+apply|specializing\s+in|in\s+my\s+previous\s+role|delivered\s+measurable|immediate\s+execution\s+capability/i;
const SENTENCE_END_RE = /[.!?]\s+\S/;
const DIAL_CODE_PAREN_RE = /\(\+\d+\)/;

const KNOWN_COUNTRY_NAMES = new Set([
    'afghanistan', 'albania', 'algeria', 'andorra', 'angola', 'argentina', 'armenia', 'australia',
    'austria', 'azerbaijan', 'bahamas', 'bahrain', 'bangladesh', 'belarus', 'belgium', 'belize',
    'bhutan', 'bolivia', 'bosnia and herzegovina', 'botswana', 'brazil', 'brunei', 'bulgaria',
    'cambodia', 'cameroon', 'canada', 'chile', 'china', 'colombia', 'costa rica', 'croatia',
    'cuba', 'cyprus', 'czechia', 'czech republic', 'denmark', 'dominican republic', 'ecuador',
    'egypt', 'el salvador', 'estonia', 'ethiopia', 'finland', 'france', 'georgia', 'germany',
    'ghana', 'greece', 'guatemala', 'haiti', 'honduras', 'hong kong', 'hungary', 'iceland',
    'india', 'indonesia', 'iran', 'iraq', 'ireland', 'israel', 'italy', 'jamaica', 'japan',
    'jordan', 'kazakhstan', 'kenya', 'kuwait', 'kyrgyzstan', 'latvia', 'lebanon', 'libya',
    'lithuania', 'luxembourg', 'malaysia', 'maldives', 'malta', 'mexico', 'moldova', 'monaco',
    'mongolia', 'montenegro', 'morocco', 'myanmar', 'nepal', 'netherlands', 'new zealand',
    'nicaragua', 'nigeria', 'north korea', 'north macedonia', 'norway', 'oman', 'pakistan',
    'panama', 'paraguay', 'peru', 'philippines', 'poland', 'portugal', 'qatar', 'romania',
    'russia', 'rwanda', 'saudi arabia', 'senegal', 'serbia', 'singapore', 'slovakia', 'slovenia',
    'south africa', 'south korea', 'spain', 'sri lanka', 'sudan', 'sweden', 'switzerland',
    'syria', 'taiwan', 'tajikistan', 'tanzania', 'thailand', 'tunisia', 'turkey', 'turkmenistan',
    'uganda', 'ukraine', 'united arab emirates', 'united kingdom', 'united states',
    'united states of america', 'uruguay', 'uzbekistan', 'venezuela', 'vietnam', 'yemen', 'zambia', 'zimbabwe'
]);

/**
 * Strict per-field format validators (used both pre-fill and on manual user edits)
 */
const UniversalFieldValidators = {
    email(value) {
        const s = String(value ?? '').trim();
        if (!s) return false;
        return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
    },

    phone(value) {
        const s = String(value ?? '').trim();
        if (!s) return false;
        if (/[a-zA-Z]/.test(s)) return false;
        const digits = s.replace(/\D/g, '');
        return digits.length >= 7 && digits.length <= 15;
    },

    country(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 60) return false;
        if (/\d/.test(s) || /\+/.test(s)) return false;
        if (!/[a-zA-Z]{2,}/.test(s)) return false;
        if (SENTENCE_END_RE.test(s) || ESSAY_BOILERPLATE_RE.test(s)) return false;
        return /^[a-zA-Z\u00C0-\u024F\s.\-',()]+$/.test(s);
    },

    city(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 60) return false;
        if (/[.!?]\s/.test(s) || ESSAY_BOILERPLATE_RE.test(s)) return false;
        return true;
    },

    location(value) {
        return UniversalFieldValidators.city(value);
    },

    street_address(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 160) return false;
        if (DIAL_CODE_PAREN_RE.test(s) || /^\+\d{1,4}\s*$/.test(s)) return false;
        if (ESSAY_BOILERPLATE_RE.test(s) || SENTENCE_END_RE.test(s)) return false;
        return true;
    },

    state(value, context = {}) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 60) return false;
        if (DIAL_CODE_PAREN_RE.test(s) || ESSAY_BOILERPLATE_RE.test(s) || SENTENCE_END_RE.test(s)) return false;
        const low = s.toLowerCase();
        const countryLow = String(context.country || '').trim().toLowerCase();
        if (countryLow && low === countryLow) return false;
        if (KNOWN_COUNTRY_NAMES.has(low) && low !== 'georgia' && low !== 'jordan') return false;
        return true;
    },

    first_name(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length < 1 || s.length > 40) return false;
        if (/@|https?:\/\/|www\.|\d/i.test(s)) return false;
        if (ESSAY_BOILERPLATE_RE.test(s) || SENTENCE_END_RE.test(s)) return false;
        return true;
    },

    last_name(value) {
        return UniversalFieldValidators.first_name(value);
    },

    full_name(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length < 1 || s.length > 80) return false;
        if (/@|https?:\/\/|www\.|\d/i.test(s)) return false;
        if (ESSAY_BOILERPLATE_RE.test(s) || SENTENCE_END_RE.test(s)) return false;
        return true;
    },

    company(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 80) return false;
        if (SENTENCE_END_RE.test(s) || ESSAY_BOILERPLATE_RE.test(s)) return false;
        return true;
    },

    job_title(value) {
        return UniversalFieldValidators.company(value);
    },

    notice_period(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 60) return false;
        if (SENTENCE_END_RE.test(s) || ESSAY_BOILERPLATE_RE.test(s)) return false;
        return true;
    },

    years_of_experience(value) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 25) return false;
        if (SENTENCE_END_RE.test(s) || ESSAY_BOILERPLATE_RE.test(s)) return false;
        return /^(?:less\s+than\s+|more\s+than\s+|over\s+|under\s+|at\s+least\s+)?\d+(?:\.\d+)?(?:\s*(?:-|–|—|to)\s*\d+(?:\.\d+)?)?\s*\+?\s*(?:years?|yrs?|months?|mos?)?$/i.test(s) ||
            /^\d+(?:\.\d+)?$/.test(s);
    },

    url(value, context = {}) {
        const s = String(value ?? '').trim();
        if (!s || s.length > 180 || /\s/.test(s)) return false;
        const isAtHandle = /^@[a-z0-9_.-]{2,}$/i.test(s);
        const isHttpOrWww = /^(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(s);
        if (!isAtHandle && !isHttpOrWww) return false;
        if (context.usedValues instanceof Set) {
            const norm = s.toLowerCase().replace(/\/+$/, '');
            for (const used of context.usedValues) {
                if (String(used || '').trim().toLowerCase().replace(/\/+$/, '') === norm) {
                    return false;
                }
            }
        }
        return true;
    }
};

/**
 * Validate a candidate value against a canonical field key / intent
 */
function validateFieldValue(fieldKeyOrIntent, value, context = {}) {
    if (value === null || value === undefined) return false;
    const str = String(value).trim();
    if (!str || /^unknown$/i.test(str)) return false;

    const key = String(fieldKeyOrIntent || '').toLowerCase().trim();
    const map = {
        email: 'email',
        useremail: 'email',
        phone: 'phone',
        phonenumber: 'phone',
        mobile: 'phone',
        country: 'country',
        present_location: 'city',
        current_location: 'city',
        location: 'city',
        city: 'city',
        street_address: 'street_address',
        streetaddress: 'street_address',
        address: 'street_address',
        state: 'state',
        region: 'state',
        first_name: 'first_name',
        firstname: 'first_name',
        last_name: 'last_name',
        lastname: 'last_name',
        full_name: 'full_name',
        fullname: 'full_name',
        current_company: 'company',
        currentcompany: 'company',
        previous_company: 'company',
        company: 'company',
        current_title: 'job_title',
        currenttitle: 'job_title',
        job_title: 'job_title',
        jobtitle: 'job_title',
        notice_period: 'notice_period',
        noticeperiod: 'notice_period',
        years_of_experience: 'years_of_experience',
        yearsofexperience: 'years_of_experience',
        url: 'url',
        generic_url: 'url',
        social_other: 'url',
        social_network: 'url',
        linkedin: 'url',
        linkedin_url: 'url',
        github: 'url',
        github_url: 'url',
        gitlab: 'url',
        gitlab_url: 'url',
        twitter: 'url',
        twitter_url: 'url',
        portfolio: 'url',
        portfolio_url: 'url',
        website: 'url',
        resume_url: 'url'
    };

    const validatorKey = map[key];
    if (validatorKey && typeof UniversalFieldValidators[validatorKey] === 'function') {
        return UniversalFieldValidators[validatorKey](str, context);
    }
    return true;
}

/**
 * Purge corrupted / poisoned entries from Active Persona / stored profile objects
 */
function sanitizeProfileData(rawProfile = {}) {
    if (!rawProfile || typeof rawProfile !== 'object') {
        return { sanitized: rawProfile, changed: false, clearedFields: [] };
    }
    const sanitized = { ...rawProfile };
    const clearedFields = [];
    let changed = false;

    const clearIfInvalid = (keys, validatorFn) => {
        for (const k of keys) {
            if (!Object.prototype.hasOwnProperty.call(sanitized, k)) continue;
            const v = sanitized[k];
            if (v === undefined || v === null || String(v).trim() === '') continue;
            if (!validatorFn(v, sanitized)) {
                sanitized[k] = '';
                clearedFields.push(k);
                changed = true;
            }
        }
    };

    clearIfInvalid(['street_address', 'streetAddress', 'address'], (v) => {
        const s = String(v).trim();
        if (!UniversalFieldValidators.street_address(s)) return false;
        const countryLow = String(sanitized.country || '').trim().toLowerCase();
        if (countryLow && s.toLowerCase() === countryLow) return false;
        if (KNOWN_COUNTRY_NAMES.has(s.toLowerCase())) return false;
        return true;
    });

    clearIfInvalid(['state', 'region'], (v) => UniversalFieldValidators.state(v, { country: sanitized.country }));
    clearIfInvalid(['country', 'currentCountry'], (v) => UniversalFieldValidators.country(v));
    clearIfInvalid(['email', 'userEmail', 'user_email'], (v) => UniversalFieldValidators.email(v));
    clearIfInvalid(['current_company', 'currentCompany', 'company'], (v) => UniversalFieldValidators.company(v));
    clearIfInvalid(['current_title', 'currentTitle', 'jobTitle', 'job_title', 'title'], (v) => UniversalFieldValidators.job_title(v));
    clearIfInvalid(['years_of_experience', 'yearsOfExperience', 'yearsExperience'], (v) => UniversalFieldValidators.years_of_experience(v));
    clearIfInvalid(['notice_period', 'noticePeriod'], (v) => UniversalFieldValidators.notice_period(v));
    clearIfInvalid(['location', 'city', 'currentCity'], (v) => UniversalFieldValidators.city(v));
    clearIfInvalid(['first_name', 'firstName'], (v) => UniversalFieldValidators.first_name(v));
    clearIfInvalid(['last_name', 'lastName'], (v) => UniversalFieldValidators.last_name(v));

    if (sanitized.customFields && typeof sanitized.customFields === 'object' && !Array.isArray(sanitized.customFields)) {
        const cleanCustom = { ...sanitized.customFields };
        for (const [k, v] of Object.entries(cleanCustom)) {
            const valStr = String(v ?? '').trim();
            if (!valStr) continue;
            if (DIAL_CODE_PAREN_RE.test(valStr) && /address|street|location|country/i.test(k) && !/code|dial/i.test(k)) {
                delete cleanCustom[k];
                clearedFields.push(`customFields.${k}`);
                changed = true;
            } else if (ESSAY_BOILERPLATE_RE.test(valStr) && /company|title|role|experience|notice|location|city|salary|address|country|state|social|network/i.test(k)) {
                delete cleanCustom[k];
                clearedFields.push(`customFields.${k}`);
                changed = true;
            }
        }
        sanitized.customFields = cleanCustom;
    }

    return { sanitized, changed, clearedFields };
}

class UniversalFormScanner {
    constructor() {
        this.registry = new WeakMap();
        this.uidMap = new Map();
        this._uidCounter = 0;
        this._activeScanAbort = null;
        this._inFlightScan = null;
    }

    /**
     * Detect searchable comboboxes / custom dropdown <input> controls
     */
    isSearchableCombobox(el) {
        if (!el) return false;
        const tag = String(el.tagName || '').toUpperCase();
        const role = String(el.getAttribute?.('role') || '').toLowerCase();
        if (role === 'combobox' || role === 'listbox') return true;
        if (tag !== 'INPUT') return false;

        const t = String(el.type || 'text').toLowerCase();
        if (['hidden', 'radio', 'checkbox', 'file', 'submit', 'button', 'reset', 'password'].includes(t)) {
            return false;
        }
        const ariaAuto = el.getAttribute?.('aria-autocomplete');
        const ariaPopup = String(el.getAttribute?.('aria-haspopup') || '').toLowerCase();
        const ariaExpanded = el.getAttribute?.('aria-expanded');
        if ((ariaAuto && ariaAuto !== 'none') || ariaPopup === 'listbox' || ariaExpanded !== null) {
            return true;
        }
        if (typeof el.closest === 'function') {
            const wrapper = el.closest('.select__control, .select__input-container, .select2-container, [data-combobox], [role="combobox"]');
            if (wrapper) {
                const wCls = typeof wrapper.className === 'string' ? wrapper.className.toLowerCase() : '';
                const wRole = String(wrapper.getAttribute?.('role') || '').toLowerCase();
                const wCombo = wrapper.getAttribute?.('data-combobox');
                if (wRole === 'combobox' || (wCombo !== null && wCombo !== undefined) || /select__control|select__input-container|select2-container/.test(wCls)) {
                    return true;
                }
            }
        }
        const parent = el.parentElement;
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
     * Resolve interactive label/wrapper click target for native radio/checkbox controls
     */
    getChoiceClickTarget(el) {
        if (!el) return null;
        const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
        if (el.id) {
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(el.id) : el.id;
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : (typeof document !== 'undefined' ? document : null);
            const forLbl = searchRoot?.querySelector?.(`label[for="${escId}"]`) || (typeof document !== 'undefined' ? document.querySelector?.(`label[for="${escId}"]`) : null);
            if (forLbl) return forLbl;
        }
        if (typeof el.closest === 'function') {
            const wrapLbl = el.closest('label');
            if (wrapLbl && wrapLbl.tagName === 'LABEL') return wrapLbl;
        }
        if (el.parentElement && typeof el.parentElement.querySelector === 'function') {
            const adj = el.parentElement.querySelector('label, .c-radio__label, .radio-label, .custom-control-label');
            if (adj && adj !== el && !adj.contains?.(el)) return adj;
        }
        return el;
    }

    /**
     * Visibility & enabled gate (skips getBoundingClientRect/getComputedStyle on non-interactive layout DIV/SPAN nodes)
     */
    isControlUsable(el) {
        if (!el) return false;

        // Cheap tag/role guard before triggering any layout or style calculation
        const tag = String(el.tagName || '').toUpperCase();
        const role = String(el.getAttribute?.('role') || '').toLowerCase();
        const isNativeFormTag = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'SPL-RADIO-GROUP';
        const isInteractiveRole = role === 'combobox' || role === 'listbox' || role === 'radiogroup' || role === 'radio' || role === 'checkbox' || role === 'switch' || role === 'textbox' || role === 'spinbutton';
        const isCE = el.isContentEditable === true || el.getAttribute?.('contenteditable') === 'true';
        if (!isNativeFormTag && !isInteractiveRole && !isCE) {
            return false;
        }

        if (el.disabled === true || el.readOnly === true) return false;
        if (el.getAttribute?.('aria-disabled') === 'true' || el.getAttribute?.('readonly') !== null) return false;
        if (el.type === 'hidden' || String(el.getAttribute?.('type') || '').toLowerCase() === 'hidden') return false;
        if (el.getAttribute?.('aria-hidden') === 'true') return false;
        const hiddenAncestor = typeof el.closest === 'function' ? el.closest('[aria-hidden="true"]') : null;
        if (hiddenAncestor && hiddenAncestor.getAttribute?.('aria-hidden') === 'true') return false;

        // Exclude extension UI widgets
        if (el.id === 'ats-unified-autofill-button' || el.id === 'ats-agent-ghost-overlay') return false;
        if (typeof el.closest === 'function') {
            const extUi = el.closest('#ats-unified-autofill-button, #ats-agent-ghost-overlay');
            if (extUi && (extUi.id === 'ats-unified-autofill-button' || extUi.id === 'ats-agent-ghost-overlay')) return false;
        }

        const isNativeChoice = tag === 'INPUT' && (el.type === 'radio' || el.type === 'checkbox');
        if (typeof el.getBoundingClientRect === 'function') {
            const rect = el.getBoundingClientRect();
            if (!rect || rect.width === 0 || rect.height === 0) {
                if (isNativeChoice) {
                    const target = this.getChoiceClickTarget(el);
                    if (target && target !== el && typeof target.getBoundingClientRect === 'function') {
                        const tr = target.getBoundingClientRect();
                        if (tr && tr.width > 0 && tr.height > 0) {
                            const cs = (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') ? window.getComputedStyle(target) : null;
                            return !cs || (cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0');
                        }
                    }
                }
                return false;
            }
        }
        if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            try {
                const s = window.getComputedStyle(el);
                if (s && (s.display === 'none' || s.visibility === 'hidden')) return false;
                if (s && s.opacity === '0' && !isNativeChoice) return false;
            } catch (e) { }
        }
        return true;
    }

    /**
     * Clean extracted label text
     */
    _cleanLabel(text) {
        return String(text || '')
            .replace(/\s*\d+\s*\/\s*\d+\s*$/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    _isGenericPlaceholder(text) {
        const norm = String(text || '').trim().toLowerCase();
        if (!norm) return true;
        return /^(?:select\.{0,3}|choose\.{0,3}|search\.{0,3}|type\s+to\s+search\.{0,3}|please\s+(?:select|choose).*|--|\*+|required|single\s*line\s*text|multi\s*line\s*text|text\s*box|enter\s*your\s*answer|please\s*enter\s*your\s*answer)$/i.test(norm);
    }

    /**
     * Map standard HTML autocomplete attribute tokens to readable labels
     */
    _labelFromAutocomplete(autocompleteVal) {
        const token = String(autocompleteVal || '').trim().toLowerCase().split(/\s+/).pop() || '';
        const map = {
            'given-name': 'First Name',
            'additional-name': 'Middle Name',
            'family-name': 'Last Name',
            'name': 'Full Name',
            'email': 'Email',
            'tel': 'Phone',
            'tel-national': 'Phone',
            'tel-country-code': 'Country Code',
            'street-address': 'Street Address',
            'address-line1': 'Street Address',
            'address-line2': 'Address Line 2',
            'address-level2': 'City',
            'address-level1': 'State',
            'postal-code': 'Postal Code',
            'country': 'Country',
            'country-name': 'Country',
            'organization': 'Company',
            'organization-title': 'Job Title',
            'url': 'Website'
        };
        return map[token] || '';
    }

    /**
     * Compute W3C Accessible Name directly on an element without relying on array indices:
     * 1. aria-labelledby
     * 2. aria-label
     * 3. <label for="<id>">
     * 4. Wrapping <label> (excluding nested option labels)
     * 5. Closest preceding sibling or single-field form-group label/legend/dt/th
     * 6. placeholder / name / autocomplete
     */
    computeAccessibleName(el) {
        if (!el) return '';
        const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null;
        const doc = (typeof document !== 'undefined') ? document : null;
        const findById = (id) => (root && typeof root.getElementById === 'function' ? root.getElementById(id) : null) || doc?.getElementById?.(id) || null;

        // 1. aria-labelledby
        const labelledBy = el.getAttribute?.('aria-labelledby');
        if (labelledBy) {
            const parts = String(labelledBy).split(/\s+/).filter(Boolean).map(id => {
                const ref = findById(id);
                return ref ? this._cleanLabel(ref.textContent || ref.innerText || '') : '';
            }).filter(t => t && !this._isGenericPlaceholder(t));
            if (parts.length > 0) return parts.join(' ');
        }

        // 2. aria-label
        const ariaLabel = this._cleanLabel(el.getAttribute?.('aria-label') || '');
        if (ariaLabel && !this._isGenericPlaceholder(ariaLabel)) {
            return ariaLabel;
        }

        // 3. Explicit <label for="<el.id>">
        if (el.id) {
            const escId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(el.id) : String(el.id).replace(/["\\]/g, '\\$&');
            const searchRoot = (root && typeof root.querySelector === 'function') ? root : doc;
            const forLabel = searchRoot?.querySelector?.(`label[for="${escId}"]`) || doc?.querySelector?.(`label[for="${escId}"]`);
            if (forLabel && forLabel !== el) {
                const txt = this._cleanLabel(forLabel.textContent || forLabel.innerText || '');
                if (txt && !this._isGenericPlaceholder(txt)) return txt;
            }
        }

        // 4. Wrapping <label> ancestor (excluding nested option labels / inputs)
        const wrapLabel = typeof el.closest === 'function' ? el.closest('label') : null;
        if (wrapLabel && wrapLabel.tagName === 'LABEL') {
            let txt = '';
            if (typeof wrapLabel.cloneNode === 'function') {
                const clone = wrapLabel.cloneNode(true);
                clone.querySelectorAll?.('input, select, textarea, [role="option"], [role="radio"], [role="checkbox"], .option-label').forEach(n => n.remove?.());
                txt = this._cleanLabel(clone.textContent || '');
            } else {
                txt = this._cleanLabel(String(wrapLabel.textContent || '').replace(el.textContent || '', ''));
            }
            if (txt && !this._isGenericPlaceholder(txt)) return txt;
        }

        // 5. Closest preceding sibling or local single-field form-group header/label
        const isGroupContainer = (node) => {
            if (!node || typeof node.querySelectorAll !== 'function') return false;
            const inputs = Array.from(node.querySelectorAll('input:not([type="hidden"]), select, textarea, [contenteditable="true"], [role="combobox"]') || []);
            if (inputs.length <= 1) return true;
            if (el.type === 'radio' && inputs.every(i => i.type === 'radio' && i.name === el.name)) return true;
            return false;
        };

        const elTypeRaw = String(el.type || '').toLowerCase();
        const elHintStr = `${el.className || ''} ${el.id || ''} ${el.name || ''}`.toLowerCase();
        const isExplicitCountryCombo = this.isSearchableCombobox(el) && (
            /\b(country|dial|isd|calling)\b/i.test(elHintStr) ||
            Boolean(typeof el.closest === 'function' && el.closest('[class*="country" i], .iti__country, [data-field*="country" i]'))
        );

        let cur = el;
        for (let depth = 0; depth < 5 && cur; depth++) {
            const parent = cur.parentElement || (typeof cur.getRootNode === 'function' && cur.getRootNode()?.host) || null;
            if (!parent || ['BODY', 'HTML', 'FORM'].includes(parent.tagName)) break;

            const multiInputParent = !isGroupContainer(parent);
            if (depth > 0 && multiInputParent) {
                if (isExplicitCountryCombo) return 'Country';
                if (elTypeRaw === 'tel') return 'Phone';
            }

            // Check immediate preceding sibling of cur (e.g. <label>Email *</label><input> or <th>Email</th><td><input></td>)
            let prev = cur.previousElementSibling;
            for (let s = 0; s < 2 && prev; s++) {
                const hasInnerField = prev.querySelector?.('input:not([type="hidden"]), select, textarea, [role="combobox"]');
                if (!hasInnerField && ['LABEL', 'SPAN', 'DIV', 'P', 'DT', 'TH', 'LEGEND', 'H1', 'H2', 'H3', 'H4', 'STRONG'].includes(prev.tagName)) {
                    const txt = this._cleanLabel(prev.textContent || prev.innerText || '');
                    if (txt && txt.length <= 180 && !this._isGenericPlaceholder(txt)) {
                        if (!(isExplicitCountryCombo && /\b(phone|mobile|telephone)\b/i.test(txt) && !/\bcountry\b/i.test(txt)) &&
                            !(elTypeRaw === 'tel' && /\bcountry\b/i.test(txt) && !/\b(phone|mobile|telephone)\b/i.test(txt))) {
                            return txt;
                        }
                    }
                }
                prev = prev.previousElementSibling;
            }

            // Check inside parent ONLY if parent scopes a single control or homogeneous radio group
            if (!multiInputParent && typeof parent.querySelectorAll === 'function') {
                const headers = Array.from(parent.querySelectorAll('label, .field-label, .label, legend, dt, th, [class*="label" i], [class*="title" i], [class*="question" i]') || []);
                for (const h of headers) {
                    if (h === el || h.contains?.(el)) continue;
                    const txt = this._cleanLabel(h.textContent || h.innerText || '');
                    if (txt && txt.length <= 180 && !this._isGenericPlaceholder(txt)) return txt;
                }
            }

            if (parent.matches?.('.form-group, .field, .c-field, fieldset, [role="radiogroup"], [role="listitem"], [data-automation-id="questionItem"]')) {
                break;
            }
            cur = parent;
        }

        // Also support <tr><th>Label</th><td><input></td></tr> table rows
        const td = typeof el.closest === 'function' ? el.closest('td') : null;
        if (td && td.previousElementSibling?.tagName === 'TH') {
            const txt = this._cleanLabel(td.previousElementSibling.textContent || '');
            if (txt && !this._isGenericPlaceholder(txt)) return txt;
        }

        // 6. placeholder / name / autocomplete / semantic container fallback (isolates side-by-side Country & Phone)
        const acLabel = this._labelFromAutocomplete(el.getAttribute?.('autocomplete'));
        const ph = this._cleanLabel(el.placeholder || el.getAttribute?.('placeholder') || '');
        if (ph && !this._isGenericPlaceholder(ph)) return ph;
        if (acLabel) return acLabel;

        const elTypeLow = String(el.type || '').toLowerCase();
        if (elTypeLow === 'tel') return 'Phone';
        if (this.isSearchableCombobox(el) && typeof el.closest === 'function' && el.closest('[class*="country" i], .iti__country, [data-field*="country" i]')) {
            return 'Country';
        }

        const rawName = this._cleanLabel((el.name || el.id || '').replace(/[_-]+/g, ' '));
        if (rawName && !this._isGenericPlaceholder(rawName)) return rawName;

        return '';
    }

    /**
     * Collect all interactive controls deeply across Document, Open Shadow DOM roots, and same-origin iframes
     */
    _collectDeep(rootNode, selector, out = [], visited = new Set(), depth = 0) {
        if (!rootNode || depth > 5 || visited.has(rootNode)) return out;
        visited.add(rootNode);
        try {
            if (typeof rootNode.querySelectorAll === 'function') {
                const matches = rootNode.querySelectorAll(selector);
                for (let i = 0; i < matches.length; i++) {
                    out.push(matches[i]);
                }
            }
            const doc = rootNode.nodeType === 9 ? rootNode : (rootNode.ownerDocument || (typeof document !== 'undefined' ? document : null));
            const walkRoot = rootNode.body || rootNode;
            if (doc && typeof doc.createTreeWalker === 'function' && walkRoot && typeof walkRoot === 'object' && typeof NodeFilter !== 'undefined') {
                try {
                    const walker = doc.createTreeWalker(walkRoot, NodeFilter.SHOW_ELEMENT);
                    let cur = walker.currentNode;
                    while (cur) {
                        if (cur.shadowRoot && !visited.has(cur.shadowRoot)) {
                            this._collectDeep(cur.shadowRoot, selector, out, visited, depth + 1);
                        }
                        cur = walker.nextNode();
                    }
                } catch (e) {
                    const all = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
                    for (let i = 0; i < all.length; i++) {
                        const node = all[i];
                        if (node?.shadowRoot && !visited.has(node.shadowRoot)) {
                            this._collectDeep(node.shadowRoot, selector, out, visited, depth + 1);
                        }
                    }
                }
            } else {
                const all = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('*') : [];
                for (let i = 0; i < all.length; i++) {
                    const node = all[i];
                    if (node?.shadowRoot && !visited.has(node.shadowRoot)) {
                        this._collectDeep(node.shadowRoot, selector, out, visited, depth + 1);
                    }
                }
            }
            const iframes = typeof rootNode.querySelectorAll === 'function' ? rootNode.querySelectorAll('iframe, frame') : [];
            for (let i = 0; i < iframes.length; i++) {
                try {
                    const frameDoc = iframes[i].contentDocument || iframes[i].contentWindow?.document;
                    if (frameDoc && !visited.has(frameDoc)) {
                        this._collectDeep(frameDoc, selector, out, visited, depth + 1);
                    }
                } catch (e) { }
            }
        } catch (e) { }
        return out;
    }

    _getControlSelector() {
        return [
            'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"])',
            'textarea',
            'select',
            '[role="combobox"]',
            '[role="radiogroup"]',
            '[role="radio"]',
            '[role="checkbox"]',
            '[role="switch"]',
            '[contenteditable="true"]'
        ].join(',');
    }

    _buildDescriptor(el, seenElements, seenRadioKeys, rawElSet) {
        if (!el || seenElements.has(el)) return null;
        const tagName = String(el.tagName || '').toUpperCase();
        const role = String(el.getAttribute?.('role') || '').toLowerCase();

        // Skip wrapper divs that merely enclose an interactive control (except [role="radiogroup"])
        if (role !== 'radiogroup' && ['DIV', 'SECTION', 'FIELDSET', 'UL', 'LI', 'SPAN'].includes(tagName)) {
            if (el.querySelector?.('input:not([type="hidden"]):not([aria-hidden="true"]), select, textarea, [contenteditable="true"]')) {
                return null;
            }
        }

        if (role === 'radiogroup') {
            // Radiogroup handled via its child radios or standalone custom children
            const children = Array.from(el.querySelectorAll?.('input[type="radio"], [role="radio"], button') || []);
            if (children.length > 0 && children.some(c => rawElSet.has(c))) {
                return null;
            }
        }

        if (!this.isControlUsable(el)) return null;

        // Deduplicate radio groups cleanly by name or enclosing radiogroup
        const isRadio = el.type === 'radio' || role === 'radio';
        if (isRadio) {
            const groupEl = el.closest?.('[role="radiogroup"], fieldset, spl-radio-group');
            const key = el.name ? `name:${el.name}` : (groupEl ? groupEl : el);
            if (seenRadioKeys.has(key)) return null;
            seenRadioKeys.add(key);
        }

        seenElements.add(el);

        const existingUid = el.getAttribute?.('data-agent-uid') || el.getAttribute?.('data-agent-id');
        const uid = existingUid || `agent-uid-${++this._uidCounter}-${Math.random().toString(36).slice(2, 6)}`;
        if (typeof el.setAttribute === 'function') {
            try {
                el.setAttribute('data-agent-uid', uid);
                if (!el.getAttribute('data-agent-id')) el.setAttribute('data-agent-id', uid);
            } catch (e) { }
        }

        const isCombobox = this.isSearchableCombobox(el);
        let accessibleName = '';
        if (isRadio) {
            const rgContainer = typeof el.closest === 'function' ? el.closest('[role="radiogroup"], fieldset, spl-radio-group, .form-group, .field, [role="listitem"], [data-automation-id="questionItem"]') : null;
            if (rgContainer) {
                const rgAria = this._cleanLabel(rgContainer.getAttribute?.('aria-label') || '');
                const rgHead = rgContainer.querySelector?.('legend, [role="heading"], h1, h2, h3, h4, [data-automation-id="questionTitle"], .fb-dash-form-element__label, [class*="question" i], [class*="label" i]');
                const rgHeadTxt = (rgHead && rgHead !== el && !rgHead.contains?.(el)) ? this._cleanLabel(rgHead.textContent || '') : '';
                accessibleName = (rgHeadTxt && !this._isGenericPlaceholder(rgHeadTxt)) ? rgHeadTxt : rgAria;
            }
        }
        if (!accessibleName) {
            accessibleName = this.computeAccessibleName(el);
        }
        const autocomplete = String(el.getAttribute?.('autocomplete') || '').trim().toLowerCase();
        const rawType = tagName === 'SELECT'
            ? 'select'
            : (tagName === 'TEXTAREA'
                ? 'textarea'
                : (isCombobox
                    ? 'custom-select'
                    : (role === 'radio' ? 'radio' : ((role === 'checkbox' || role === 'switch') ? 'checkbox' : (el.type || 'text').toLowerCase()))));

        const required = Boolean(
            el.required ||
            el.hasAttribute?.('required') ||
            el.getAttribute?.('aria-required') === 'true' ||
            accessibleName.includes('*') ||
            /\brequired\b/i.test(accessibleName)
        );

        let options = [];
        if (tagName === 'SELECT' && el.options) {
            options = Array.from(el.options).map(o => ({
                value: o.value,
                label: String(o.textContent || o.text || '').trim(),
                selected: Boolean(o.selected)
            })).filter(o => o.label);
        }

        const descriptor = {
            uid,
            agentId: uid,
            id: el.id || '',
            name: el.name || '',
            elementRef: el,
            element: el,
            accessibleName,
            label: accessibleName,
            tagName,
            inputType: rawType,
            type: rawType,
            autocomplete,
            placeholder: el.placeholder || '',
            ariaLabel: el.getAttribute?.('aria-label') || '',
            required,
            isCombobox,
            options
        };

        this.registry.set(el, descriptor);
        this.uidMap.set(uid, el);
        return descriptor;
    }

    /**
     * Scan DOM + Open Shadow Roots synchronously and return Element-Bound descriptors backed by WeakMap + data-agent-uid
     */
    scan(root = typeof document !== 'undefined' ? document : null) {
        if (!root) return [];

        const rawEls = this._collectDeep(root, this._getControlSelector());
        const rawElSet = new Set(rawEls);
        const descriptors = [];
        const seenElements = new Set();
        const seenRadioKeys = new Set();

        for (const el of rawEls) {
            const desc = this._buildDescriptor(el, seenElements, seenRadioKeys, rawElSet);
            if (desc) descriptors.push(desc);
        }

        return descriptors;
    }

    /**
     * Time-sliced async scan with 40-node chunking (>12ms yields) and AbortController cancellation
     */
    async scanAsync(root = typeof document !== 'undefined' ? document : null, options = {}) {
        if (!root) return [];

        if (this._activeScanAbort) {
            try { this._activeScanAbort.abort(); } catch (e) { }
        }
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
        this._activeScanAbort = controller;
        const signal = options.signal || controller?.signal;

        const runTask = async () => {
            const perf = (typeof performance !== 'undefined' && typeof performance.now === 'function')
                ? () => performance.now()
                : () => Date.now();
            const tStart = perf();
            const CHUNK_SIZE = Number.isFinite(options.chunkSize) ? options.chunkSize : 40;
            const YIELD_BUDGET_MS = Number.isFinite(options.budgetMs) ? options.budgetMs : 12;

            const rawEls = this._collectDeep(root, this._getControlSelector());
            if (signal?.aborted) return [];

            const rawElSet = new Set(rawEls);
            const descriptors = [];
            const seenElements = new Set();
            const seenRadioKeys = new Set();

            let chunkStart = perf();
            for (let i = 0; i < rawEls.length; i++) {
                if (signal?.aborted) return [];
                const desc = this._buildDescriptor(rawEls[i], seenElements, seenRadioKeys, rawElSet);
                if (desc) descriptors.push(desc);

                if ((i + 1) % CHUNK_SIZE === 0 && (perf() - chunkStart) >= YIELD_BUDGET_MS) {
                    if (typeof options.onYield === 'function') options.onYield(i + 1, rawEls.length);
                    await new Promise((r) => setTimeout(r, 0));
                    if (signal?.aborted) return [];
                    chunkStart = perf();
                }
            }

            if (typeof globalThis !== 'undefined' && globalThis.__JOB_ORBIT_DEBUG_TIMING) {
                console.debug(`[UniversalFormScanner] scanAsync: ${rawEls.length} candidates -> ${descriptors.length} controls in ${(perf() - tStart).toFixed(1)}ms`);
            }
            return descriptors;
        };

        const promise = runTask().finally(() => {
            if (this._activeScanAbort === controller) this._activeScanAbort = null;
            if (this._inFlightScan === promise) this._inFlightScan = null;
        });
        this._inFlightScan = promise;
        return promise;
    }

    getDescriptor(el) {
        return el ? (this.registry.get(el) || null) : null;
    }

    getElementByUid(uid, root = typeof document !== 'undefined' ? document : null) {
        if (!uid) return null;
        if (root && typeof root.querySelector === 'function') {
            const escaped = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape(uid) : String(uid).replace(/["\\]/g, '\\$&');
            const live = root.querySelector(`[data-agent-uid="${escaped}"]`) || root.querySelector(`[data-agent-id="${escaped}"]`);
            if (live) return live;
        }
        return this.uidMap.get(uid) || null;
    }
}

if (typeof window !== 'undefined') {
    window.UniversalFormScanner = UniversalFormScanner;
    window.UniversalFieldValidators = UniversalFieldValidators;
    window.validateFieldValue = validateFieldValue;
    window.sanitizeProfileData = sanitizeProfileData;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        UniversalFormScanner,
        UniversalFieldValidators,
        validateFieldValue,
        sanitizeProfileData
    };
}
