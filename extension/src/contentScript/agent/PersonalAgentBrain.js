/**
 * Personal Agent Brain
 * Manages candidate personal knowledge, resume context, and reasoning
 * via stored database profile, Job Orbit session, SmartAnswerEngine, and LLMs.
 * Inspired by OpenClaw's personal digital assistant architecture.
 */

function getFreeLLMClientClass() {
    if (typeof window !== 'undefined' && window.FreeLLMClient) return window.FreeLLMClient;
    if (typeof FreeLLMClient !== 'undefined') return FreeLLMClient;
    if (typeof require !== 'undefined') {
        try { return require('./FreeLLMClient.js'); } catch (e) {}
    }
    return null;
}

function getUserContextGraphEngineClass() {
    if (typeof window !== 'undefined' && window.UserContextGraphEngine) return window.UserContextGraphEngine;
    if (typeof UserContextGraphEngine !== 'undefined') return UserContextGraphEngine;
    if (typeof require !== 'undefined') {
        try { return require('./UserContextGraphEngine.js'); } catch (e) {}
    }
    return null;
}

function getSmartAnswerEngine() {
    if (typeof window !== 'undefined' && window.SmartAnswerEngine) return window.SmartAnswerEngine;
    if (typeof SmartAnswerEngine !== 'undefined') return SmartAnswerEngine;
    if (typeof require !== 'undefined') {
        try { return require('../../utils/smartAnswerEngine.js'); } catch (e) {}
    }
    return null;
}

function getUniversalScannerHelpers() {
    if (typeof window !== 'undefined' && window.sanitizeProfileData && window.validateFieldValue) {
        return {
            sanitizeProfileData: window.sanitizeProfileData,
            validateFieldValue: window.validateFieldValue,
            UniversalFieldValidators: window.UniversalFieldValidators
        };
    }
    if (typeof require !== 'undefined') {
        try { return require('./UniversalFormScanner.js'); } catch (e) {}
    }
    return null;
}

function getFieldClassifierClass() {
    if (typeof window !== 'undefined' && window.FieldClassifier) return window.FieldClassifier;
    if (typeof FieldClassifier !== 'undefined') return FieldClassifier;
    if (typeof require !== 'undefined') {
        try { return require('../ApplicationUnderstandingEngine.js').FieldClassifier; } catch (e) {}
    }
    return null;
}

class PersonalAgentBrain {
    constructor() {
        const ClientClass = getFreeLLMClientClass();
        this.llmClient = ClientClass ? new ClientClass() : null;
        const GraphClass = getUserContextGraphEngineClass();
        this.contextGraphEngine = GraphClass ? new GraphClass() : null;
        this.profile = {};
        this.resumeData = {};
        this.resumeText = '';
        this.aiMemory = [];
        this.activePersona = null;
        this.answerCache = new Map();
        this.isInitialized = false;
    }

    /**
     * Initialize profile data, memory, and LLM configuration
     * Uses targeted storage reads to minimize memory footprint and latency.
     */
    async init() {
        const _perf = (typeof performance !== 'undefined' && typeof performance.now === 'function')
            ? () => performance.now()
            : () => Date.now();
        const _debugTiming = typeof globalThis !== 'undefined' && Boolean(globalThis.__JOB_ORBIT_DEBUG_TIMING);
        const _tInitStart = _debugTiming ? _perf() : 0;
        try {
            const targetKeys = [
                'jobOrbitSession', 'jobOrbitSyncData', 'autofillProfile',
                'userProfile', 'currentProfile', 'profile', 'user_profile', 'candidate_profile',
                'parsedResume', 'uploadedResume', 'resume', 'default_resume', 'resumeData',
                'ai_memory', 'aiAnswers', 'aiAnswerMemory', 'qa_cache', 'cf_qa_cache', 'activePersona', 'personas',
                'strict_evidence_cleanup_v1',
                'cf_worker_url', 'cfWorkerUrl', 'cloudflare_worker_url', 'cloudflareWorkerUrl',
                'cf_account_id', 'cfAccountId', 'cf_api_token', 'cfApiToken', 'cf_model', 'cfModel',
                'gemini_api_key', 'ai_agent_provider', 'groq_api_key',
                'geminiApiKey', 'groqApiKey', 'llmProvider'
            ];

            // Step 1: Read targeted keys from local storage
            const _tLocalStart = _debugTiming ? _perf() : 0;
            const localData = await new Promise(resolve => {
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    chrome.storage.local.get(targetKeys, resolve);
                } else {
                    resolve({});
                }
            });
            if (_debugTiming) {
                const keySizes = {};
                for (const k of Object.keys(localData || {})) {
                    try { keySizes[k] = JSON.stringify(localData[k]).length; } catch (e) { keySizes[k] = -1; }
                }
                console.debug(`[PersonalAgentBrain] storage.local.get(${targetKeys.length} keys) took ${(_perf() - _tLocalStart).toFixed(1)}ms`, keySizes);
            }

            // Step 2: Read targeted sync storage
            const syncData = await new Promise(resolve => {
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
                    chrome.storage.sync.get(['jobOrbitSession', 'autofillProfile', 'activePersona', 'gemini_api_key', 'ai_agent_provider', 'groq_api_key', 'geminiApiKey', 'groqApiKey', 'llmProvider'], resolve);
                } else {
                    resolve({});
                }
            });

            // Extract Job Orbit Session & Auth
            const session = syncData.jobOrbitSession || localData.jobOrbitSession || {};
            const sessionProfile = session.cachedProfile || {};
            const sessionUser = session.user || {};
            const syncStore = localData.jobOrbitSyncData || {};
            const dbProfile = syncStore.profile || {};
            const autoProfile = syncData.autofillProfile || localData.autofillProfile || {};
            const activePersonaProfile = syncData.activePersona || localData.activePersona || {};
            const userModelProfile = syncData.userProfile || localData.userProfile || {};
            const legacyProfile = localData.currentProfile || localData.profile || localData.user_profile || localData.candidate_profile || {};

            // Candidate objects in priority order (Active Persona -> autofill profile -> userModel -> synced DB -> session -> legacy)
            const profileSources = [
                activePersonaProfile,
                activePersonaProfile.customFields,
                autoProfile,
                autoProfile.customFields,
                userModelProfile,
                userModelProfile.customFields,
                dbProfile,
                dbProfile.customFields,
                sessionProfile,
                sessionProfile.customFields,
                sessionUser,
                localData.currentProfile,
                legacyProfile,
                legacyProfile.customFields
            ].filter(Boolean);

            const isPdfArtifact = (val) => /\b(?:pdftex|xetex|luatex|latex|overleaf|endobj|flatedecode|fontdescriptor|mediabox|creator|producer)\b/i.test(String(val || '')) || /^version$/i.test(String(val || '').trim());
            const pickVal = (...keys) => {
                for (const src of profileSources) {
                    for (const k of keys) {
                        if (src && src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
                            const val = String(src[k]).trim();
                            if (!isPdfArtifact(val)) return val;
                        }
                    }
                }
                return '';
            };

            // Consolidate rich profile object (prioritize most specific non-empty values)
            // Safe one-time cleanup of unconfirmed default values ('India', 'Male') and corrupted entries from legacy storage
            const scannerHelpers = getUniversalScannerHelpers();
            if (localData && (localData.strict_evidence_cleanup_v1 !== true || localData.profile_corruption_purged_v1 !== true)) {
                let mutatedStorage = false;
                const dirtyPatch = {
                    strict_evidence_cleanup_v1: true,
                    profile_corruption_purged_v1: true
                };
                const scrubUnconfirmedObj = (obj) => {
                    if (!obj || typeof obj !== 'object') return false;
                    let changed = false;
                    if (obj.country === 'India' && !obj.country_user_confirmed && !obj.user_confirmed) {
                        obj.country = '';
                        changed = true;
                    }
                    if (obj.gender === 'Male' && !obj.gender_user_confirmed && !obj.user_confirmed) {
                        obj.gender = '';
                        changed = true;
                    }
                    if (scannerHelpers && typeof scannerHelpers.sanitizeProfileData === 'function') {
                        const res = scannerHelpers.sanitizeProfileData(obj);
                        if (res.changed) {
                            Object.assign(obj, res.sanitized);
                            changed = true;
                        }
                    }
                    return changed;
                };
                for (const key of ['autofillProfile', 'userProfile', 'currentProfile', 'profile', 'user_profile', 'candidate_profile', 'activePersona']) {
                    if (scrubUnconfirmedObj(localData[key])) {
                        dirtyPatch[key] = localData[key];
                        mutatedStorage = true;
                    }
                }
                if (Array.isArray(localData.personas)) {
                    let personaMutated = false;
                    for (const persona of localData.personas) {
                        if (scrubUnconfirmedObj(persona)) personaMutated = true;
                    }
                    if (personaMutated) {
                        dirtyPatch.personas = localData.personas;
                        mutatedStorage = true;
                    }
                }
                if (localData.jobOrbitSyncData?.profile && scrubUnconfirmedObj(localData.jobOrbitSyncData.profile)) {
                    dirtyPatch.jobOrbitSyncData = localData.jobOrbitSyncData;
                    mutatedStorage = true;
                }
                if (mutatedStorage && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
                    try {
                        chrome.storage.local.set(dirtyPatch);
                    } catch (e) {}
                }
            }

            this.profile = {
                // Identity
                full_name: pickVal('full_name', 'fullName', 'name', 'candidate_name'),
                first_name: pickVal('first_name', 'firstName', 'given_name', 'givenName'),
                last_name: pickVal('last_name', 'lastName', 'family_name', 'familyName', 'surname'),
                preferred_name: pickVal('preferred_name', 'preferredName', 'nickname'),
                gender: pickVal('gender', 'sex') || '',
                age: pickVal('age') || '',
                age_range: pickVal('age_range', 'ageRange') || '',
                date_of_birth: pickVal('date_of_birth', 'dateOfBirth', 'dob') || '',
                race_ethnicity: pickVal('race_ethnicity', 'raceEthnicity', 'ethnicity') || '',
                ethnicity: pickVal('ethnicity', 'race_ethnicity', 'raceEthnicity') || '',
                veteran_status: pickVal('veteran_status', 'veteranStatus', 'veteran') || '',
                disability_status: pickVal('disability_status', 'disabilityStatus', 'disability') || '',
                auto_acknowledge_privacy: Boolean(
                    localData.autoAcknowledgePrivacy ||
                    localData.autoAcknowledgeDisclosures ||
                    autoProfile?.auto_acknowledge_privacy ||
                    autoProfile?.autoAcknowledgePrivacy ||
                    userModelProfile?.auto_acknowledge_privacy ||
                    userModelProfile?.autoAcknowledgePrivacy
                ),
                user_confirmed: Boolean(activePersonaProfile?.user_confirmed || autoProfile?.user_confirmed || dbProfile?.user_confirmed || userModelProfile?.user_confirmed || sessionProfile?.user_confirmed),
                gender_user_confirmed: Boolean(activePersonaProfile?.gender_user_confirmed || autoProfile?.gender_user_confirmed || dbProfile?.gender_user_confirmed || userModelProfile?.gender_user_confirmed || activePersonaProfile?.user_confirmed || autoProfile?.user_confirmed || dbProfile?.user_confirmed),
                age_user_confirmed: Boolean(activePersonaProfile?.age_user_confirmed || autoProfile?.age_user_confirmed || dbProfile?.age_user_confirmed || userModelProfile?.age_user_confirmed || activePersonaProfile?.user_confirmed || autoProfile?.user_confirmed || dbProfile?.user_confirmed),
                
                // Contact
                email: pickVal('email', 'userEmail', 'user_email', 'contact_email'),
                phone: pickVal('phone', 'phoneNumber', 'phone_number', 'mobile', 'mobileNumber', 'mobile_number', 'contact', 'contactNumber', 'contact_number', 'mobilePhone', 'cellPhone', 'cell_phone', 'tel'),
                country_code: pickVal('country_code', 'countryCode', 'dial_code', 'dialCode', 'phone_country_code'),
                
                // Location
                location: pickVal('location', 'presentLocation', 'present_location', 'currentLocation', 'current_location', 'city', 'currentCity', 'current_city', 'Present Location', 'Current City'),
                city: pickVal('city', 'currentCity', 'current_city', 'location', 'presentLocation', 'present_location', 'currentLocation', 'current_location', 'Present Location', 'Current City'),
                state: pickVal('state', 'province', 'region'),
                country: pickVal('country', 'currentCountry') || '',
                zip: pickVal('zip', 'postal_code', 'postalCode', 'pinCode', 'pincode', 'zipCode'),
                street_address: pickVal('street_address', 'address', 'addressLine1', 'address_line1', 'street'),
                address_line2: pickVal('address_line2', 'addressLine2', 'apt', 'suite', 'unit', 'building'),
                
                // Online Presence & Portfolio
                linkedin: pickVal('linkedin', 'linkedIn', 'linkedinUrl', 'linkedin_url', 'LinkedIn Profile'),
                github: pickVal('github', 'gitHub', 'githubUrl', 'github_url', 'githubProfile', 'github_profile', 'GitHub Profile'),
                portfolio: pickVal('portfolio', 'website', 'personalWebsite', 'portfolioUrl', 'portfolio_link', 'websiteUrl', 'website_url'),
                twitter: pickVal('twitter', 'twitterUrl', 'twitter_url', 'xUrl', 'x_url', 'x'),
                resume_url: pickVal('resume_url', 'resume_link', 'resumeUrl', 'default_resume') || pickVal('portfolio', 'linkedin', 'github'),
                
                // Professional Background
                current_title: pickVal('current_title', 'currentJobTitle', 'jobTitle', 'title', 'role', 'current_role'),
                current_company: pickVal('current_company', 'currentCompany', 'company', 'employer'),
                years_of_experience: pickVal('years_of_experience', 'yearsOfExperience', 'yearsExperience', 'experience_years', 'totalExperience', 'total_experience', 'yoe', 'Total Years of Experience', 'experience'),
                notice_period: pickVal('notice_period', 'noticePeriod', 'availability', 'earliestStartDate', 'earliest_start_date', 'Notice Period') || 'Immediately',
                current_salary: pickVal('current_salary', 'currentSalary', 'currentCTC', 'current_ctc'),
                expected_salary: pickVal('expected_salary', 'expectedSalary', 'salary', 'expectedCTC', 'expected_ctc'),
                hourly_rate: pickVal('hourly_rate', 'hourlyRate', 'target_hourly'),
                willing_to_relocate: pickVal('willing_to_relocate', 'willingToRelocate', 'relocate') || 'Yes',
                skills: pickVal('skills', 'skill_list', 'technicalSkills'),
                
                // Education
                degree: pickVal('degree', 'highest_degree', 'education', 'highestEducation', 'qualification'),
                branch: pickVal('branch', 'major', 'specialization'),
                university: pickVal('university', 'college', 'school', 'institution'),
                graduation_year: pickVal('graduation_year', 'graduationYear', 'gradYear'),
                gpa: pickVal('gpa', 'cgpa'),
                
                // Legal & Work Auth
                work_authorization: pickVal('work_authorization', 'workAuthorization', 'authorized_to_work', 'visaStatus') || 'Yes',
                require_sponsorship: pickVal('require_sponsorship', 'sponsorshipRequired', 'requireSponsorship') || 'No',

                // Pre-filled Smart Q&A Answers from Database / Profile
                answer_about_you: pickVal('answer_about_you', 'aboutYou', 'about_you', 'summary', 'bio', 'introduction'),
                answer_why_company: pickVal('answer_why_company', 'why_company', 'why_interested', 'whyInterested'),
                answer_hire_you: pickVal('answer_hire_you', 'hire_you', 'key_strength', 'keyStrength'),
                key_strength: pickVal('key_strength', 'keyStrength', 'strength'),
                why_interested: pickVal('why_interested', 'whyInterested', 'interest'),

                // Dynamic Learned / Custom Candidate Details (shown & editable permanently in Profile)
                customFields: Object.assign(
                    {},
                    legacyProfile?.customFields || {},
                    sessionProfile?.customFields || {},
                    dbProfile?.customFields || {},
                    userModelProfile?.customFields || {},
                    autoProfile?.customFields || {},
                    activePersonaProfile?.customFields || {}
                )
            };

            if (scannerHelpers && typeof scannerHelpers.sanitizeProfileData === 'function') {
                this.profile = scannerHelpers.sanitizeProfileData(this.profile).sanitized;
            }

            // Auto-detect Country and Country Code ONLY when backed by explicit profile evidence (phone prefix or city/country)
            const phoneStr = this.profile.phone || '';
            if (!this.profile.country_code) {
                if (phoneStr.startsWith('+91') || /^91\d{10}$/.test(phoneStr) || /india/i.test(this.profile.country)) {
                    this.profile.country_code = '+91';
                } else if (phoneStr.startsWith('+1') || /united states|usa|us/i.test(this.profile.country)) {
                    this.profile.country_code = '+1';
                } else if (phoneStr.startsWith('+44') || /united kingdom|uk/i.test(this.profile.country)) {
                    this.profile.country_code = '+44';
                } else {
                    this.profile.country_code = '';
                }
            }
            if (!this.profile.country) {
                if (this.profile.country_code === '+91' || phoneStr.startsWith('+91') || /bengaluru|bangalore|delhi|mumbai|hyderabad|chennai|pune|noida|gurgaon|gurugram|kolkata|ahmedabad|karnataka|maharashtra|tamil nadu|uttar pradesh/i.test(this.profile.city || '')) {
                    this.profile.country = 'India';
                } else if (this.profile.country_code === '+1' || phoneStr.startsWith('+1')) {
                    this.profile.country = 'United States';
                } else if (this.profile.country_code === '+44' || phoneStr.startsWith('+44')) {
                    this.profile.country = 'United Kingdom';
                }
            }

            // Derive first/last name if only full_name is present
            if (!this.profile.first_name && this.profile.full_name) {
                const parts = this.profile.full_name.trim().split(/\s+/);
                this.profile.first_name = parts[0] || '';
                this.profile.last_name = parts.slice(1).join(' ') || '';
            } else if (!this.profile.full_name && this.profile.first_name) {
                this.profile.full_name = `${this.profile.first_name} ${this.profile.last_name || ''}`.trim();
            }

            // Extract Resume Data
            this.resumeData = localData.parsedResume || 
                              localData.resumeData ||
                              syncStore.resumes?.[0] || 
                              session.cachedResumes?.[0] || 
                              localData.uploadedResume || 
                              localData.resume || {};

            // Extract Plain Resume Text
            this.resumeText = localData.resume_text || 
                             this.resumeData.content || 
                             this.resumeData.rawText || 
                             localData.default_resume || '';

            // Augment missing profile fields from resume if available
            if (!this.profile.skills && Array.isArray(this.resumeData.skills) && this.resumeData.skills.length > 0) {
                this.profile.skills = this.resumeData.skills.join(', ');
            }
            if (!this.profile.current_title && this.resumeData.experience?.[0]?.title) {
                this.profile.current_title = this.resumeData.experience[0].title;
            }
            if (!this.profile.current_company && this.resumeData.experience?.[0]?.company) {
                this.profile.current_company = this.resumeData.experience[0].company;
            }
            if (!this.profile.degree && this.resumeData.education?.[0]?.degree) {
                this.profile.degree = this.resumeData.education[0].degree;
            }
            if (!this.profile.university && this.resumeData.education?.[0]?.institution) {
                this.profile.university = this.resumeData.education[0].institution;
            }

            // Build candidate verified past employers list
            this.knownCompanies = new Set();
            if (this.profile.current_company) {
                this.knownCompanies.add(this.profile.current_company.toLowerCase().trim());
            }
            if (Array.isArray(this.resumeData.experience)) {
                this.resumeData.experience.forEach(exp => {
                    if (exp && exp.company) {
                        this.knownCompanies.add(exp.company.toLowerCase().trim());
                    }
                });
            }
            if (Array.isArray(this.profile.work_history)) {
                this.profile.work_history.forEach(exp => {
                    if (exp && (exp.company || exp.name)) {
                        this.knownCompanies.add((exp.company || exp.name).toLowerCase().trim());
                    }
                });
            }

            // Augment missing contact and identity from plain resume text if missing
            if (!this.profile.phone && this.resumeText) {
                const phoneMatch = this.resumeText.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/);
                if (phoneMatch) this.profile.phone = phoneMatch[0];
            }
            if (!this.profile.email && this.resumeText) {
                const emailMatch = this.resumeText.match(/[\w.-]+@[\w.-]+\.[a-zA-Z]{2,}/);
                if (emailMatch) this.profile.email = emailMatch[0];
            }
            if (!this.profile.full_name && this.resumeText) {
                const lines = this.resumeText.split('\n').map(l => l.trim()).filter(Boolean);
                if (lines.length > 0 && lines[0].length < 40 && !/@|http|\d/.test(lines[0])) {
                    this.profile.full_name = lines[0];
                }
            }
            if (!this.profile.linkedin && this.resumeText) {
                const liMatch = this.resumeText.match(/(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?linkedin\.com\/in\/([a-zA-Z0-9_\-\/]+)/i);
                if (liMatch) this.profile.linkedin = liMatch[0].startsWith('http') ? liMatch[0] : `https://${liMatch[0]}`;
            }
            if (!this.profile.github && this.resumeText) {
                const ghMatch = this.resumeText.match(/(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?github\.com\/([a-zA-Z0-9_\-\.]+)/i);
                if (ghMatch) this.profile.github = ghMatch[0].startsWith('http') ? ghMatch[0] : `https://${ghMatch[0]}`;
            }
            if (!this.profile.twitter && this.resumeText) {
                const twMatch = this.resumeText.match(/(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?(?:twitter\.com|x\.com)\/([a-zA-Z0-9_]+)/i);
                if (twMatch) this.profile.twitter = twMatch[0].startsWith('http') ? twMatch[0] : `https://${twMatch[0]}`;
            }
            if (!this.profile.portfolio && this.resumeText) {
                const portMatch = this.resumeText.match(/(?:portfolio|website|site)[:\s]*(https?:\/\/[^\s,;<>"\']+)/i) ||
                    this.resumeText.match(/https?:\/\/[a-zA-Z0-9-._~:/?#[\]@!$&'()*+,;=%]+/i);
                if (portMatch) {
                    const u = portMatch[1] || portMatch[0];
                    if (!u.includes('linkedin.com') && !u.includes('github.com') && !u.includes('twitter.com') && !u.includes('x.com')) {
                        this.profile.portfolio = u;
                    }
                }
            }

            // Consolidate AI Memory / Answers from all DB and storage sources
            const rawMemory = [
                ...(localData.ai_memory || []),
                ...(localData.aiAnswers || []),
                ...(localData.aiAnswerMemory || []),
                ...(syncStore.answers || []),
                ...(session.cachedAnswers || [])
            ];

            const seenQuestions = new Set();
            this.aiMemory = [];
            for (const item of rawMemory) {
                if (!item) continue;
                const q = (item.question || item.context?.question || item.question_type || item.prompt || item.q || '').trim();
                const a = (item.answer || item.editedAnswer || item.originalAnswer || item.response_content || item.content || item.text || item.a || '').trim();
                if (q && a && !isPdfArtifact(a)) {
                    const normQ = q.toLowerCase();
                    if (!seenQuestions.has(normQ)) {
                        seenQuestions.add(normQ);
                        this.aiMemory.push({ question: q, answer: a });
                    }
                }
            }

            // Pre-seed high-speed persistent Q&A Cache from storage and memory (filtering stale/corrupted entries)
            const persistentCache = Object.assign({}, localData.qa_cache || {}, localData.cf_qa_cache || {});
            for (const [k, v] of Object.entries(persistentCache)) {
                if (k && v && !isPdfArtifact(v)) this.answerCache.set(String(k).toLowerCase().trim(), String(v).trim());
            }
            for (const item of this.aiMemory) {
                if (item && item.question && item.answer && !isPdfArtifact(item.answer)) {
                    this.answerCache.set(item.question.toLowerCase().trim(), String(item.answer).trim());
                }
            }
            console.log(`[PersonalAgentBrain] ⚡ Seeded local Q&A cache with ${this.answerCache.size} verified responses.`);

            // Configure LLM Client with Cloudflare AI Worker, Gemini, and Groq keys
            if (!this.llmClient) {
                const ClientClass = getFreeLLMClientClass();
                if (ClientClass) this.llmClient = new ClientClass();
            }

            const activeCfWorkerUrl = localData.cf_worker_url || syncData.cf_worker_url || localData.cfWorkerUrl || syncData.cfWorkerUrl || localData.cloudflare_worker_url || '';
            const activeCfAccountId = localData.cf_account_id || syncData.cf_account_id || localData.cfAccountId || syncData.cfAccountId || '';
            const activeCfApiToken = localData.cf_api_token || syncData.cf_api_token || localData.cfApiToken || syncData.cfApiToken || localData.cloudflare_api_token || '';
            const activeCfModel = localData.cf_model || syncData.cf_model || localData.cfModel || '@cf/meta/llama-3.3-70b-instruct';

            const activeGeminiKey = localData.gemini_api_key || syncData.gemini_api_key || localData.geminiApiKey || syncData.geminiApiKey || '';
            const activeGroqKey = localData.groq_api_key || syncData.groq_api_key || localData.groqApiKey || syncData.groqApiKey || '';
            let activeProvider = localData.ai_agent_provider || syncData.ai_agent_provider || localData.llmProvider || syncData.llmProvider;
            if (!activeProvider) {
                activeProvider = (activeCfWorkerUrl || (activeCfAccountId && activeCfApiToken)) ? 'cloudflare' : (activeGeminiKey ? 'gemini' : (activeGroqKey ? 'groq' : 'cloudflare'));
            }

            if (this.llmClient) {
                this.llmClient.configure({
                    provider: activeProvider || this.llmClient.provider,
                    cfWorkerUrl: activeCfWorkerUrl || this.llmClient.cfWorkerUrl,
                    cfAccountId: activeCfAccountId || this.llmClient.cfAccountId,
                    cfApiToken: activeCfApiToken || this.llmClient.cfApiToken,
                    cfModel: activeCfModel || this.llmClient.cfModel,
                    geminiApiKey: activeGeminiKey || this.llmClient.geminiApiKey,
                    groqApiKey: activeGroqKey || this.llmClient.groqApiKey
                });
                console.log(`[PersonalAgentBrain] 🤖 LLM Client configured: provider=${this.llmClient.provider}, hasCloudflare=${!!(this.llmClient.cfWorkerUrl || this.llmClient.cfApiToken)}, hasGemini=${!!this.llmClient.geminiApiKey}, hasGroq=${!!this.llmClient.groqApiKey}`);
            }

            // Initialize User Context Graph
            if (this.contextGraphEngine) {
                await this.contextGraphEngine.init(this.profile, this.aiMemory);
            }

            this.authToken = session.extensionToken || localData.jobOrbitAuth?.extensionToken || syncData.jobOrbitAuth?.extensionToken || null;
            this.isInitialized = true;
            if (_debugTiming) {
                console.debug(`[PersonalAgentBrain] init() completed in ${(_perf() - _tInitStart).toFixed(1)}ms`);
            }
            console.log('[PersonalAgentBrain] 🧠 Brain initialized with consolidated database profile:', {
                name: this.profile.full_name,
                email: this.profile.email,
                phone: this.profile.phone,
                country: this.profile.country,
                country_code: this.profile.country_code,
                gender: this.profile.gender,
                keysCount: Object.values(this.profile).filter(Boolean).length,
                memoryCount: this.aiMemory.length
            });
        } catch (e) {
            console.error('[PersonalAgentBrain] ❌ Initialization failed:', e);
            this.isInitialized = true;
        }
    }

    /**
     * Calculate earliest start date by adding candidate notice period to current date
     */
    calculateEarliestStartDate(formatHint = 'YYYY-MM-DD') {
        const notice = (this.profile.notice_period || 'Immediately').toLowerCase().trim();
        let daysToAdd = 1; // Default to 1 day for Immediate

        if (/(\d+)\s*month/i.test(notice)) {
            const m = notice.match(/(\d+)\s*month/i);
            daysToAdd = parseInt(m[1], 10) * 30;
        } else if (/(\d+)\s*week/i.test(notice)) {
            const w = notice.match(/(\d+)\s*week/i);
            daysToAdd = parseInt(w[1], 10) * 7;
        } else if (/(\d+)\s*day/i.test(notice)) {
            const d = notice.match(/(\d+)\s*day/i);
            daysToAdd = Math.max(1, parseInt(d[1], 10));
        } else if (/\b(?:immediate|now|none)\b/i.test(notice)) {
            daysToAdd = 1;
        } else {
            daysToAdd = 15;
        }

        const target = new Date();
        target.setDate(target.getDate() + daysToAdd);

        const yyyy = target.getFullYear();
        const mm = String(target.getMonth() + 1).padStart(2, '0');
        const dd = String(target.getDate()).padStart(2, '0');

        if (formatHint === 'date_input' || formatHint === 'YYYY-MM-DD') {
            return `${yyyy}-${mm}-${dd}`;
        }
        if (formatHint === 'DD/MM/YYYY' || formatHint === 'DD-MM-YYYY') {
            return `${dd}/${mm}/${yyyy}`;
        }
        if (formatHint === 'MM/DD/YYYY') {
            return `${mm}/${dd}/${yyyy}`;
        }

        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        return `${monthNames[target.getMonth()]} ${target.getDate()}, ${yyyy}`;
    }

    /**
     * Get candidate country code (e.g. +91 or 91)
     */
    getCountryCode(formatWithPlus = true) {
        let code = this.profile.country_code || '';
        if (!code) {
            const country = (this.profile.country || '').toLowerCase();
            const phone = (this.profile.phone || '');
            if (country.includes('india') || phone.startsWith('+91') || /^91\d{10}$/.test(phone)) {
                code = '+91';
            } else if (country.includes('united states') || country.includes('usa') || phone.startsWith('+1')) {
                code = '+1';
            } else if (country.includes('uk') || phone.startsWith('+44')) {
                code = '+44';
            } else {
                return '';
            }
        }
        if (!formatWithPlus) {
            return code.replace(/^\+/, '');
        }
        return code.startsWith('+') ? code : `+${code}`;
    }

    /**
     * Check if candidate previously worked for a target company
     */
    isCandidateFormerEmployee(targetCompany) {
        if (!targetCompany || !this.knownCompanies) return false;
        const normTarget = targetCompany.toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
        for (const comp of this.knownCompanies) {
            const normComp = comp.replace(/[^a-z0-9]/g, ' ').trim();
            if (normComp && (normTarget.includes(normComp) || normComp.includes(normTarget))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Compute confirmed candidate age in years from profile.age or profile.date_of_birth / dob / dateOfBirth
     */
    getCandidateAge() {
        const p = this.profile || {};
        if (p.user_confirmed === false || p.age_user_confirmed === false) return null;
        if (p.age !== undefined && p.age !== null && String(p.age).trim() !== '') {
            const parsed = Number(String(p.age).trim());
            if (Number.isFinite(parsed) && parsed >= 14 && parsed <= 100) {
                return Math.floor(parsed);
            }
        }
        const dobStr = p.date_of_birth || p.dob || p.dateOfBirth || '';
        if (dobStr && typeof dobStr === 'string') {
            const d = new Date(dobStr.trim());
            if (!Number.isNaN(d.getTime())) {
                const now = new Date();
                let age = now.getFullYear() - d.getFullYear();
                const m = now.getMonth() - d.getMonth();
                if (m < 0 || (m === 0 && now.getDate() < d.getDate())) {
                    age--;
                }
                if (age >= 14 && age <= 100) return age;
            }
        }
        return null;
    }

    /**
     * Parse numeric interval labels such as "20 - 29", "18-24", "2-3 years", "20+", "< 1", "20"
     */
    parseNumericRange(rawText) {
        const text = String(rawText || '').trim().toLowerCase().replace(/,/g, '');
        if (!text) return null;

        // Open lower bound: "< 1", "less than 2", "under 25", "below 5"
        const lessMatch = text.match(/(?:^|\b)(?:<|less\s*than|under|below)\s*(\d+(?:\.\d+)?)/i);
        if (lessMatch) {
            return { min: -Infinity, max: parseFloat(lessMatch[1]), exclusiveMax: true, isRange: true };
        }

        // Range: "20 - 29", "18-24", "2 to 5 years"
        const rangeMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(\d+(?:\.\d+)?)/i);
        if (rangeMatch) {
            const a = parseFloat(rangeMatch[1]);
            const b = parseFloat(rangeMatch[2]);
            return { min: Math.min(a, b), max: Math.max(a, b), exclusiveMax: false, isRange: true };
        }

        // Open upper bound: "20+", "5+ years", ">= 5", "over 18", "at least 2"
        const plusMatch = text.match(/(?:(?:>=|over|at\s*least|more\s*than)\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*\+)/i);
        if (plusMatch) {
            const num = parseFloat(plusMatch[1] || plusMatch[2]);
            return { min: num, max: Infinity, exclusiveMax: false, isRange: true };
        }

        // Standalone single number: "20"
        const singleMatch = text.match(/^(\d+(?:\.\d+)?)\b/);
        if (singleMatch && !/\d\s*(?:-|–|—|to|\+)/.test(text)) {
            const n = parseFloat(singleMatch[1]);
            return { min: n, max: n, exclusiveMax: false, isRange: false };
        }

        return null;
    }

    /**
     * Match a numeric candidate value against bracket/interval option labels (e.g. 22 -> "20 - 29")
     */
    matchNumericBracket(options = [], numericValue) {
        const val = typeof numericValue === 'number' ? numericValue : parseFloat(String(numericValue || '').trim());
        if (!Number.isFinite(val) || !Array.isArray(options) || options.length === 0) return null;

        let exactDiscrete = null;
        const matchingRanges = [];

        for (const opt of options) {
            const label = String(typeof opt === 'string' ? opt : (opt?.label || opt?.value || '')).trim();
            const valStr = typeof opt === 'string' ? opt : (opt?.value || opt?.label || label);
            if (!label) continue;

            const parsed = this.parseNumericRange(label);
            if (!parsed) continue;

            if (!parsed.isRange) {
                if (val === parsed.min && !exactDiscrete) {
                    exactDiscrete = valStr;
                }
            } else {
                const upperOk = parsed.exclusiveMax ? (val < parsed.max) : (val <= parsed.max);
                if (val >= parsed.min && upperOk) {
                    const span = Number.isFinite(parsed.max) && Number.isFinite(parsed.min) ? (parsed.max - parsed.min) : Infinity;
                    matchingRanges.push({ valStr, span });
                }
            }
        }

        if (exactDiscrete !== null) return exactDiscrete;
        if (matchingRanges.length > 0) {
            matchingRanges.sort((a, b) => a.span - b.span);
            return matchingRanges[0].valStr;
        }
        return null;
    }

    /**
     * Check if candidate is eligible to work in target country
     */
    isEligibleInCountry(targetCountry) {
        if (!targetCountry) return (this.profile.work_authorization !== 'No');
        const candCountry = (this.profile.country || '').toLowerCase();
        const normTarget = (targetCountry || '').toLowerCase();
        if (candCountry && (normTarget.includes(candCountry) || candCountry.includes(normTarget))) {
            return true;
        }
        if (/india/i.test(candCountry) && /india/i.test(normTarget)) {
            return true;
        }
        if (/united\s*states|u\.?s\.?a?|america/i.test(normTarget)) {
            return this.profile.work_authorization === 'Yes';
        }
        return this.profile.work_authorization === 'Yes';
    }

    /**
     * Clean boilerplate noise from raw form field labels
     */
    cleanQuestionLabel(rawLabel) {
        if (!rawLabel) return '';
        let cleaned = String(rawLabel).trim();
        // Remove question numbering prefixes: "1. ", "Question 1:", "Q1:"
        cleaned = cleaned.replace(/^(?:question\s*\d+[:.]?|\bq\d+[:.]?|\d+[\).:-]\s*)/i, '');
        // Remove trailing asterisks and required notes
        cleaned = cleaned.replace(/\s*\*+\s*$/g, '').replace(/\s*\((?:required|optional)\)\s*/gi, '');
        // Remove common form placeholders and framework artifacts
        const boilerplate = [
            'please enter your answer',
            'enter your answer',
            'please enter a url',
            'enter a url',
            'single line text',
            'multiline text',
            'required',
            'this question is required',
            'please provide an answer',
            'enter answer'
        ];
        for (const phrase of boilerplate) {
            const reg = new RegExp(phrase, 'gi');
            cleaned = cleaned.replace(reg, '');
        }
        return cleaned.trim().replace(/\s+/g, ' ');
    }

    /**
     * Classify a field question into FACTUAL_PROFILE, BEHAVIORAL_ESSAY, or UNKNOWN_FACTUAL
     * so single-line/factual/unknown inputs are NEVER hijacked by essay generators.
     */
    classifyQuestionKind(cleanLabel, fieldData = {}) {
        const label = String(cleanLabel || fieldData.label || fieldData.name || '').trim();
        const intent = String(fieldData.semanticIntent?.intent || fieldData.intent || '').toLowerCase();
        const tag = String(fieldData.element?.tagName || '').toUpperCase();
        const isTextArea = fieldData.type === 'textarea' || tag === 'TEXTAREA';

        const explicitFactualIntents = new Set([
            'first_name', 'middle_name', 'last_name', 'full_name',
            'email', 'phone', 'country_code',
            'address', 'address_line_2', 'city', 'state', 'zip', 'country', 'present_location', 'preferred_location',
            'linkedin', 'linkedin_url', 'github', 'github_url', 'gitlab', 'gitlab_url', 'portfolio', 'portfolio_url', 'twitter', 'twitter_url', 'generic_url', 'social_other', 'social_network', 'resume_upload', 'resume_url',
            'current_company', 'previous_company', 'current_title', 'ex_employee',
            'years_of_experience', 'relevant_experience', 'skills', 'certifications', 'languages',
            'expected_salary', 'current_salary', 'notice_period', 'earliest_date', 'start_date_preference',
            'work_authorization', 'work_environment', 'employment_type',
            'degree', 'major', 'university', 'graduation_year', 'gpa', 'education',
            'gender', 'ethnicity', 'veteran_status', 'disability', 'criminal_record',
            'reference_name', 'reference_email', 'reference_phone', 'reference_company', 'reference_relationship'
        ]);

        const explicitFactualRegex = /\b(first\s*name|middle\s*name|last\s*name|full\s*name|legal\s*name|e-?mail|phone|mobile|country\s*code|dial\s*code|present\s*location|current\s*location|your\s*location|\blocation\b|\bcity\b|\bstate\b|\bcountry\b|\baddress\b|zip|postal|pin\s*code|linkedin|github|gitlab|twitter|\bx\b.*profile|portfolio|website|\burl\b|profile\s*url|additional\s*link|other\s*url|\blink\b|other\s*social|social\s*network|social\s*profile|social\s*media|(?:current|expected|desired|present|annual|base|monthly)?\s*(?:salary|ctc|compensation|remuneration|stipend|package)|hourly\s*rate|notice\s*period|earliest\s*(?:start\s*)?date|start\s*date(?:\s*month|\s*year)?|end\s*date(?:\s*month|\s*year)?|joining\s*date|how\s*soon|cgpa|gpa|percentage|marks|graduation\s*year|grad\s*year|passing\s*year|completion\s*year|degree|university|college|school|discipline|field\s*of\s*study|branch|major|speciali[sz]ation|applicant\s*privacy|privacy\s*policy|certif(?:ication|ied)|license|passport|pan\s*(?:card|number)?|aadhaar|roll\s*no|enrollment|gender|sex|ethnicity|veteran|disability|authorized\s*to\s*work|legal.*work|eligib(?:le|ility)|require.*sponsorship|visa\s*sponsorship|ever\s*worked\s*for|former\s*employee|essential\s*functions|how\s*many\s*(?:years|months)|how\s*long\s*(?:have\s*you\s*been|did\s*you|have\s*you\s*worked|coding|programming|developing)|years?\s*(?:of\s*)?(?:work\s*)?experience|yoe|if\s*not\s*(?:type|enter|write)?\s*n\/?a|suggest\s*you\s*apply|if\s*yes\s*(?:to\s*(?:the\s*)?above|please\s*provide)|have\s*you\s*ever|do\s*you\s*(?:have|hold|possess|currently)|are\s*you\s*(?:willing|able|open|authorized|eligible|over\s*18))\b/i;

        const explicitBehavioralRegex = /\b(why\s*(?:do\s*you\s*want|are\s*you\s*interested|this\s*company|join|our\s*company|should\s*we\s*hire|apply|here)|tell\s*(?:us|me)\s*about\s*(?:yourself|a\s*time|a\s*project|an\s*achievement|a\s*challenge)|describe\s*(?:a|your|an)|elaborate|explain\s*(?:your|why|how)|how\s+(?:have|did|would|do)\s+you\s+(?:use|used|apply|build|built|design|architect|implement|handle|solve)|what\s*makes\s*you\s*(?:a\s*)?(?:good|great)\s*fit|what\s*(?:excites|attracts|motivates)\s*you|cover\s*letter|career\s*goals?|strengths?|weaknesses?|greatest\s*achievement|biggest\s*challenge|proud\s*of|summary\s*of\s*qualifications)\b/i;

        if (!isTextArea && explicitBehavioralRegex.test(label)) {
            return 'BEHAVIORAL_ESSAY';
        }
        if (!isTextArea && explicitFactualRegex.test(label)) {
            return 'FACTUAL_PROFILE';
        }
        if (isTextArea && /\b(present\s*location|current\s*location|linkedin|github|twitter|other\s*social|social\s*network|salary|ctc|notice\s*period|cgpa|gpa|passport)\b/i.test(label) && !explicitBehavioralRegex.test(label)) {
            return 'FACTUAL_PROFILE';
        }
        if (explicitBehavioralRegex.test(label)) {
            return 'BEHAVIORAL_ESSAY';
        }
        if (isTextArea) {
            return 'BEHAVIORAL_ESSAY';
        }
        if (explicitFactualIntents.has(intent) || fieldData.type === 'url' || fieldData.type === 'email' || fieldData.type === 'tel' || fieldData.type === 'number' || fieldData.type === 'date') {
            return 'FACTUAL_PROFILE';
        }
        return 'UNKNOWN_FACTUAL';
    }

    /**
     * Detect whether a field/question expects a multi-word narrative or reasoned answer
     * rather than a factual profile attribute or unrecognized single-line field.
     */
    isOpenEndedNarrativeQuestion(cleanLabel, fieldData = {}) {
        const maxLen = parseInt(fieldData?.maxLength || fieldData?.element?.maxLength || 0, 10);
        if (
            fieldData.isNumeric ||
            fieldData.type === 'number' ||
            fieldData.inputMode === 'numeric' ||
            fieldData.inputMode === 'decimal' ||
            /[0-9]|\\d/.test(fieldData.pattern || '') ||
            (maxLen > 0 && maxLen <= 25)
        ) {
            return false;
        }
        return this.classifyQuestionKind(cleanLabel, fieldData) === 'BEHAVIORAL_ESSAY';
    }

    /**
     * Extract a clean numeric experience duration from verified profile / resume data (never fabricates a default)
     */
    extractExperienceNumber(label = '', options = {}) {
        const { allowDecimal = false, minVal = 0, maxVal = 99 } = options;
        const p = this.profile || {};
        const q = String(label || '').toLowerCase();

        // Check if asking about a specific tool/language and verify it exists in candidate skills/resume
        const toolMatch = q.match(/(?:coding|programming|developing|working|experience)\s*(?:in|with)\s+([a-z0-9+#.\-]{2,25})/i);
        if (toolMatch && toolMatch[1] && !/^(?:years?|months?|this|the|a|an|role|field|industry|total|work|overall)$/i.test(toolMatch[1])) {
            const tool = toolMatch[1].toLowerCase().trim();
            const skillsStr = [
                p.skills || '',
                Array.isArray(this.resumeData?.skills) ? this.resumeData.skills.join(' ') : '',
                this.resumeText || ''
            ].join(' ').toLowerCase();
            if (!skillsStr || !skillsStr.includes(tool)) {
                return null;
            }
        }

        let num = NaN;
        const rawYoe = String(
            this.getProfileVal(
                'years_of_experience', 'yearsOfExperience', 'yearsExperience',
                'yoe', 'totalExperience', 'total_experience', 'experience_years',
                'Total Years of Experience', 'Years of Experience'
            ) || ''
        );
        const yoeMatch = rawYoe.match(/(\d+(?:\.\d+)?)/);
        const hadExplicitYoe = Boolean(yoeMatch);
        if (yoeMatch) {
            num = parseFloat(yoeMatch[1]);
        }

        // Compute from resumeData experience dates ONLY if profile lacks explicit YOE
        if (isNaN(num) && Array.isArray(this.resumeData?.experience) && this.resumeData.experience.length > 0) {
            let minYear = new Date().getFullYear();
            let foundYear = false;
            for (const exp of this.resumeData.experience) {
                const start = String(exp?.startDate || exp?.dates || '');
                const ym = start.match(/\b(19\d{2}|20\d{2})\b/);
                if (ym) {
                    const y = parseInt(ym[1], 10);
                    if (y < minYear) {
                        minYear = y;
                        foundYear = true;
                    }
                }
            }
            if (foundYear) {
                num = Math.max(1, new Date().getFullYear() - minYear);
            }
        }

        if (isNaN(num) || (!hadExplicitYoe && num <= 0) || num < 0) {
            return null;
        }

        // Convert to months if the prompt explicitly asks in months
        if (/\bhow\s*many\s*months\b|\bin\s*months\b/i.test(q) && num < 10) {
            num = Math.round(num * 12);
        }

        if (!allowDecimal) {
            num = Math.max(1, Math.round(num));
        }
        if (typeof minVal === 'number' && !isNaN(minVal) && num < minVal) num = minVal;
        if (typeof maxVal === 'number' && !isNaN(maxVal) && num > maxVal) num = maxVal;
        return String(num);
    }

    /**
     * Intelligently convert verified text or numeric-constrained fields into valid numeric or concise values
     * without synthesizing unverified salary/YOE/GPA defaults.
     */
    deriveNumericOrShortFallback(label = '', currentValue = '', constraintOpts = {}) {
        const q = String(label || '').toLowerCase();
        const err = String(constraintOpts.errorText || '').toLowerCase();
        const p = this.profile || {};
        const maxLen = parseInt(constraintOpts.maxLength || constraintOpts.element?.maxLength || 0, 10);

        let minVal = 0;
        let maxVal = Infinity;
        const rangeMatch = err.match(/between\s+(\d+(?:\.\d+)?)\s+and\s+(\d+(?:\.\d+)?)/i);
        if (rangeMatch) {
            minVal = parseFloat(rangeMatch[1]);
            maxVal = parseFloat(rangeMatch[2]);
        }
        const allowDecimal = /decimal/i.test(err) || constraintOpts.inputMode === 'decimal';
        const requiresNumeric = Boolean(
            constraintOpts.forceNumeric ||
            constraintOpts.isNumeric ||
            constraintOpts.type === 'number' ||
            constraintOpts.inputMode === 'numeric' ||
            constraintOpts.inputMode === 'decimal' ||
            /[0-9]|\\d/.test(constraintOpts.pattern || '') ||
            /whole\s*number|decimal\s*number|numeric|digits?\s*only|enter\s*a\s*number|invalid\s*input|valid\s*number/i.test(err)
        );

        const fitLength = (str) => {
            if (str === null || str === undefined) return null;
            const s = String(str).trim();
            if (!s) return null;
            if (maxLen > 0 && s.length > maxLen) {
                return s.slice(0, maxLen).trim();
            }
            return s;
        };

        // 1. Experience / Duration / "How long..." / "How many years..." / "Coding in X"
        if (/\b(how\s*long|how\s*many\s*(?:years|months)|years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*experience|yoe|coding\s*in|programming\s*in|experience\s*(?:with|in))\b/i.test(q)) {
            const expNum = this.extractExperienceNumber(q, {
                allowDecimal,
                minVal: Math.max(0, minVal),
                maxVal: isFinite(maxVal) ? maxVal : 99
            });
            return expNum !== null ? fitLength(expNum) : null;
        }

        // 2. Salary / Expected CTC / Compensation / Remuneration / Hourly Rate
        if (/\b(salary|ctc|compensation|remuneration|pay|stipend|hourly|package|wage)\b/i.test(q)) {
            const isCurrentSalaryQ = /\bcurrent\s*(?:salary|ctc|compensation|pay|package)\b|\bpresent\s*(?:salary|ctc)\b/i.test(q);
            const profSalary = isCurrentSalaryQ
                ? String(p.current_salary || p.currentCTC || currentValue || '')
                : String(p.expected_salary || p.expectedSalary || currentValue || '');
            const digitsMatch = profSalary.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
            if (!digitsMatch || parseFloat(digitsMatch[1]) <= 0) {
                return null;
            }

            // Hourly rate conversion (only if profile value is plausible or explicitly provided)
            if (/\bhourly|per\s*hour\b/i.test(q) && parseFloat(digitsMatch[1]) <= 500) {
                return fitLength(digitsMatch[1]);
            }

            // Explicitly asking in LPA / Lakhs (or small max range <= 200 or tiny maxLength <= 3)
            const isLpaOrLakhs = /\blpa\b|\blakhs?\b|\blacs?\b/i.test(q) || (isFinite(maxVal) && maxVal <= 200) || (maxLen > 0 && maxLen <= 3);
            if (isLpaOrLakhs) {
                let lpaNum = parseFloat(digitsMatch[1]);
                if (lpaNum >= 100000) lpaNum = Math.round(lpaNum / 100000);
                else if (lpaNum >= 1000) lpaNum = Math.round(lpaNum / 100000);
                if (lpaNum <= 0) return null;
                if (lpaNum < minVal) lpaNum = minVal;
                if (isFinite(maxVal) && lpaNum > maxVal) lpaNum = maxVal;
                return fitLength(String(Math.round(lpaNum)));
            }

            // Full annual numeric salary
            let num = parseFloat(digitsMatch[1]);
            if (/lpa|lakh|lac/i.test(profSalary) && num < 200) {
                num = num * 100000;
            }
            if (num < minVal) num = minVal;
            if (isFinite(maxVal) && num > maxVal) num = maxVal;
            const cleanNum = String(Math.round(num));
            return (!maxLen || cleanNum.length <= maxLen) ? cleanNum : fitLength(cleanNum);
        }

        // 3. Notice Period / Availability / Joining Days (only when notice_period or currentValue exists)
        if (/\b(notice|availability|joining\s*(?:time|days)|how\s*soon|start\s*in)\b/i.test(q)) {
            const rawNotice = String(p.notice_period || currentValue || '').trim().toLowerCase();
            if (!rawNotice) return null;
            let days = null;
            const monthMatch = rawNotice.match(/(\d+)\s*month/i);
            const weekMatch = rawNotice.match(/(\d+)\s*week/i);
            const dayMatch = rawNotice.match(/(\d+)\s*day/i);
            const bareNum = rawNotice.match(/^\s*(\d+)\s*$/);

            if (monthMatch) days = String(parseInt(monthMatch[1], 10) * 30);
            else if (weekMatch) days = String(parseInt(weekMatch[1], 10) * 7);
            else if (dayMatch) days = dayMatch[1];
            else if (bareNum) days = bareNum[1];
            else if (/immediate|now|none|zero/i.test(rawNotice)) days = '0';
            if (days === null) return null;

            if (requiresNumeric) {
                let dNum = parseInt(days, 10);
                if (dNum < minVal) dNum = minVal;
                if (isFinite(maxVal) && dNum > maxVal) dNum = maxVal;
                return fitLength(String(dNum));
            }
            return maxLen > 0 && maxLen < 12 ? fitLength(days) : fitLength(p.notice_period || currentValue);
        }

        // 4. Academic Score (CGPA / GPA / Percentage) - only from verified profile/value
        if (/\b(cgpa|gpa|grade\s*point)\b/i.test(q)) {
            const rawGpa = String(p.cgpa || p.gpa || currentValue || '');
            const m = rawGpa.match(/(\d+(?:\.\d+)?)/);
            return m ? fitLength(m[1]) : null;
        }
        if (/\b(percentage|percent|marks)\b/i.test(q)) {
            const rawPct = String(p.percentage || currentValue || '');
            const m = rawPct.match(/(\d+(?:\.\d+)?)/);
            return m ? fitLength(m[1]) : null;
        }

        // 5. Graduation / Passing Year
        if (/\b(graduation\s*year|grad\s*year|passing\s*year|completion\s*year|year\s*of\s*(?:passing|completion))\b/i.test(q)) {
            const yr = String(p.graduation_year || currentValue || '').match(/\b((?:19|20)\d{2})\b/)?.[1];
            return yr ? fitLength(yr) : null;
        }

        // 6. Generic numeric extraction ONLY when digits already exist in currentValue
        if (requiresNumeric) {
            const existingNum = String(currentValue || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
            if (existingNum) {
                let valNum = parseFloat(existingNum[1]);
                if (valNum < minVal) valNum = minVal;
                if (isFinite(maxVal) && valNum > maxVal) valNum = maxVal;
                return fitLength(allowDecimal ? String(valNum) : String(Math.round(valNum)));
            }
            return null;
        }

        // 7. Length constraint truncation without numeric requirement
        if (maxLen > 0 && String(currentValue || '').length > maxLen) {
            const sliced = String(currentValue).slice(0, maxLen);
            const lastSpace = sliced.lastIndexOf(' ');
            return (lastSpace > maxLen * 0.5 ? sliced.slice(0, lastSpace) : sliced).trim();
        }

        return currentValue || null;
    }

    /**
     * Vice-versa fallback: convert a rejected integer/numeric value into clean concise TEXT
     */
    deriveTextFallback(label = '', rejectedNum = '', constraintOpts = {}) {
        const q = String(label || '').toLowerCase();
        const p = this.profile || {};
        const maxLen = parseInt(constraintOpts.maxLength || constraintOpts.element?.maxLength || 0, 10);

        const fit = (str) => {
            const s = String(str ?? '').trim();
            if (maxLen > 0 && s.length > maxLen) {
                const sliced = s.slice(0, maxLen);
                const lastSpace = sliced.lastIndexOf(' ');
                return (lastSpace > maxLen * 0.5 ? sliced.slice(0, lastSpace) : sliced).trim();
            }
            return s;
        };

        if (/\b(how\s*long|how\s*many\s*(?:years|months)|years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*experience|yoe|coding\s*in|programming\s*in)\b/i.test(q)) {
            const n = String(rejectedNum || '').match(/\d+/)?.[0] || this.extractExperienceNumber(q);
            const unit = /\bmonths?\b/i.test(q) ? 'months' : 'years';
            const phrase = (maxLen > 0 && maxLen < 8) ? `${n} yrs` : `${n} ${unit}`;
            return fit(phrase);
        }

        if (/\b(notice|availability|joining|how\s*soon|start\s*in)\b/i.test(q)) {
            const np = (p.notice_period && !/^\d+$/.test(String(p.notice_period).trim())) ? p.notice_period : 'Immediate';
            return fit(maxLen > 0 && maxLen < 10 ? 'Immediate' : np);
        }

        if (/\b(salary|ctc|compensation|remuneration|pay|stipend|hourly|package)\b/i.test(q)) {
            if (p.expected_salary && !/^\d+$/.test(String(p.expected_salary).trim())) {
                return fit(p.expected_salary);
            }
            const isIndia = /india|\binr\b|rupee|₹/i.test(`${p.country || ''} ${q}`);
            const rawNum = parseFloat(String(rejectedNum || '').replace(/,/g, ''));
            if (isIndia && !isNaN(rawNum) && rawNum >= 100000) {
                return fit(`${Math.round(rawNum / 100000)} LPA`);
            }
            return fit(maxLen > 0 && maxLen < 12 ? 'Negotiable' : 'Open to negotiate');
        }

        if (/\b(cgpa|gpa)\b/i.test(q)) {
            const n = String(rejectedNum || p.cgpa || p.gpa || '8.5').match(/\d+(?:\.\d+)?/)?.[0] || '8.5';
            return fit(`${n} CGPA`);
        }

        if (/\b(city|location|town)\b/i.test(q)) return fit(p.city || 'Remote');
        if (/\b(title|role|designation)\b/i.test(q)) return fit(p.current_title || 'Software Engineer');
        if (/\b(company|employer)\b/i.test(q)) return fit(p.current_company || 'Independent');
        if (/\b(skill|stack|tech)\b/i.test(q)) return fit(p.skills || 'JavaScript, Python');

        return fit('Yes');
    }

    /**
     * Bidirectional Validation Error Recovery powered by Cloudflare AI Worker + deterministic fallback:
     * - If previous input was TEXT and field rejected it -> replace with INT (numeric)
     * - If previous input was INT and field rejected it -> replace with concise TEXT (vice versa)
     */
    async resolveValidationRepair(label = '', attemptedVal = '', errorInfo = {}) {
        const currentStr = String(attemptedVal ?? '').trim();
        const err = String(errorInfo.errorText || '').toLowerCase();
        const maxLen = parseInt(errorInfo.maxLength || errorInfo.element?.maxLength || 0, 10);

        const wasNumeric = /^\s*-?\d+(?:\.\d+)?\s*$/.test(currentStr);
        const explicitlyNumericErr = /whole\s*number|integer|decimal\s*number|numeric|digits?\s*only|enter\s*a\s*number|valid\s*number|between\s+\d+\s+and\s+\d+/i.test(err) ||
            errorInfo.type === 'number' || errorInfo.inputMode === 'numeric' || errorInfo.inputMode === 'decimal';
        const explicitlyTextErr = /letters?\s*only|alphabet|text\s*only|must\s*contain\s*letters|invalid\s*characters.*number|not\s*a\s*valid\s*(?:name|text|word)/i.test(err);

        let targetType;
        if (explicitlyNumericErr) targetType = 'int';
        else if (explicitlyTextErr) targetType = 'text';
        else if (wasNumeric) targetType = 'text'; // Entered INT and field rejected it -> flip to TEXT
        else targetType = 'int'; // Entered TEXT and field rejected it -> flip to INT

        // 1. Try Cloudflare AI Worker FIRST (completeWithCloudflare or configured llmClient)
        if (this.llmClient) {
            const hasCloudflareConfig = Boolean(
                this.llmClient.cfWorkerUrl ||
                (this.llmClient.cfAccountId && this.llmClient.cfApiToken) ||
                this.llmClient.backendProxyUrl ||
                this.llmClient.provider === 'cloudflare'
            );

            if (hasCloudflareConfig) {
                try {
                    const p = this.profile || {};
                    const sysPrompt = `You are a precision ATS form validation repair agent.
A form input rejected the previous value with a validation error.
Respond with ONLY the exact fixed replacement value—no quotes, no explanation, no punctuation padding.`;

                    const typeInstruction = targetType === 'int'
                        ? `Previous TEXT was rejected. Output ONLY a pure INTEGER or DECIMAL number (digits only, e.g. 2, 0, 600000).`
                        : `Previous NUMBER/INTEGER ("${currentStr}") was rejected. Output ONLY concise natural TEXT (e.g. "2 years", "Immediate", "Negotiable", "6 LPA") within character limits.`;

                    const userPrompt = `Field Label: "${label}"
Rejected Value: "${currentStr}"
Validation Error: "${errorInfo.errorText || 'Invalid input / wrong input type'}"
Max Characters: ${maxLen > 0 ? maxLen : 'unspecified'}
Required Action: ${typeInstruction}

Candidate Data:
- Experience: ${p.years_of_experience || '2'} years
- Notice Period: ${p.notice_period || 'Immediately'}
- Expected Salary: ${p.expected_salary || 'competitive'}
- Country: ${p.country || 'India'}
- Title: ${p.current_title || 'Software Engineer'}
- Skills: ${p.skills || ''}

Exact replacement value:`;

                    let aiVal = null;
                    if (typeof this.llmClient.completeWithCloudflare === 'function') {
                        aiVal = await this.llmClient.completeWithCloudflare(sysPrompt, userPrompt, { timeoutMs: 3500 });
                    }
                    if (!aiVal && typeof this.llmClient.complete === 'function') {
                        aiVal = await this.llmClient.complete(sysPrompt, userPrompt);
                    }

                    if (aiVal && typeof aiVal === 'string') {
                        let cleaned = aiVal.trim().replace(/^["'`]|["'`]$/g, '').replace(/\.$/, '').trim();
                        if (cleaned && !/unknown/i.test(cleaned)) {
                            if (targetType === 'int') {
                                const numMatch = cleaned.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)/);
                                if (numMatch) {
                                    const numOut = numMatch[1];
                                    if ((!maxLen || numOut.length <= maxLen) && numOut !== currentStr) {
                                        return { value: numOut, source: 'cloudflare_ai_worker_int', targetType: 'int' };
                                    }
                                }
                            } else {
                                if (maxLen > 0 && cleaned.length > maxLen) {
                                    cleaned = cleaned.slice(0, maxLen).trim();
                                }
                                if (cleaned.length > 0 && cleaned !== currentStr && !/^\d+$/.test(cleaned)) {
                                    return { value: cleaned, source: 'cloudflare_ai_worker_text', targetType: 'text' };
                                }
                            }
                        }
                    }
                } catch (cfErr) {
                    console.warn('[PersonalAgentBrain] Cloudflare AI validation repair fallback:', cfErr.message);
                }
            }
        }

        // 2. Deterministic Bidirectional Fallback (strictly evidence-backed; returns null when evidence is absent)
        if (targetType === 'int') {
            const intVal = this.deriveNumericOrShortFallback(label, currentStr, {
                ...errorInfo,
                forceNumeric: true,
                isNumeric: true,
                maxLength: maxLen
            });
            if (intVal === null || intVal === undefined || String(intVal).trim() === '') {
                return { value: null, source: 'missing_evidence', askUserRequired: true, targetType: 'int' };
            }
            return { value: intVal, source: 'deterministic_int_fallback', targetType: 'int' };
        } else {
            const textVal = this.deriveTextFallback(label, currentStr, {
                ...errorInfo,
                maxLength: maxLen
            });
            if (textVal === null || textVal === undefined || String(textVal).trim() === '') {
                return { value: null, source: 'missing_evidence', askUserRequired: true, targetType: 'text' };
            }
            return { value: textVal, source: 'deterministic_text_fallback', targetType: 'text' };
        }
    }

    /**
     * Enforce numeric and character-length field constraints across all resolution tiers
     */
    applyFieldConstraints(val, cleanLabel, fieldData = {}) {
        if (val === null || val === undefined) return val;
        let str = String(val).trim();
        if (!str) return str;

        const maxLen = parseInt(fieldData?.maxLength || fieldData?.element?.maxLength || 0, 10);
        const isNumericField = Boolean(
            fieldData.forceNumeric ||
            fieldData.isNumeric ||
            fieldData.type === 'number' ||
            fieldData.inputMode === 'numeric' ||
            fieldData.inputMode === 'decimal' ||
            /[0-9]|\\d/.test(fieldData.pattern || '')
        );
        const isDurationOrCountQ = /\b(how\s*long\s*(?:have\s*you\s*been|did\s*you)|how\s*many\s*(?:years|months)|years?\s*(?:of\s*)?(?:work\s*)?experience|yoe)\b/i.test(cleanLabel || '');

        if (isNumericField && !/^\s*-?\d+(?:\.\d+)?\s*$/.test(str)) {
            return this.deriveNumericOrShortFallback(cleanLabel, str, { ...fieldData, forceNumeric: true, maxLength: maxLen });
        }

        if (isDurationOrCountQ && (str.split(/\s+/).length > 2 || str.length > 15)) {
            return this.deriveNumericOrShortFallback(cleanLabel, str, { ...fieldData, forceNumeric: true, maxLength: maxLen });
        }

        if (maxLen > 0 && str.length > maxLen) {
            return this.deriveNumericOrShortFallback(cleanLabel, str, { ...fieldData, maxLength: maxLen });
        }

        return str;
    }

    /**
     * Evaluate & sanitize an AI-generated answer before displaying or filling (Phase 5):
     * - Strips generic ChatGPT/corporate clichés
     * - Respects field maxLength
     * - Flags potential experience-inflation hallucinations
     */
    evaluateGeneratedAnswer(answer, questionText = '', fieldData = {}, context = {}) {
        if (!answer) return { valid: false, text: '', warnings: ['Empty answer'] };
        let text = String(answer).trim().replace(/^["']|["']$/g, '');
        const warnings = [];

        // Strip common AI filler openers
        const clichePatterns = [
            /^(?:i am writing to express my (?:keen |strong )?interest in[^.]*\.\s*)/i,
            /^(?:based on my background and experience,\s*)/i,
            /^(?:as a highly motivated (?:and results-driven )?[^,]*,\s*)/i,
            /^(?:i am thrilled to apply for[^.]*\.\s*)/i
        ];
        for (const pat of clichePatterns) {
            text = text.replace(pat, '');
        }
        text = text.trim();
        if (text.length > 0) {
            text = text.charAt(0).toUpperCase() + text.slice(1);
        }

        // Check for exaggerated years of experience vs profile
        const profYears = parseFloat(this.profile?.years_of_experience ?? this.profile?.yearsOfExperience ?? 0) || 0;
        const claimedMatch = text.match(/\b(\d+)\+?\s+years?\s+of\s+(?:professional\s+)?experience\b/i);
        if (claimedMatch && parseInt(claimedMatch[1], 10) > profYears + 1) {
            warnings.push(`Answer claimed ${claimedMatch[1]} years of experience, but profile lists ${profYears}.`);
        }

        // Enforce field maxLength cleanly at sentence or word boundary
        const maxLen = parseInt(fieldData?.maxLength || fieldData?.element?.maxLength || 0, 10);
        if (maxLen > 0 && text.length > maxLen) {
            const sliced = text.slice(0, maxLen);
            const lastStop = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf(' '));
            text = (lastStop > maxLen * 0.6 ? sliced.slice(0, lastStop + (sliced[lastStop] === '.' ? 1 : 0)) : sliced).trim();
            warnings.push(`Trimmed to field limit (${maxLen} chars).`);
        }

        return {
            valid: text.length > 0 && this.isValidAnswerForField(text, questionText, fieldData),
            text,
            warnings
        };
    }

    /**
     * Validate that a resolved or cached answer strictly satisfies constraints for its field intent and kind.
     * Supports both:
     *   - isValidAnswerForField(intent, questionKind, value, usedValues = new Set())
     *   - isValidAnswerForField(ans, cleanLabel, fieldData = {}, usedValues = new Set())
     */
    isValidAnswerForField(intentOrAns, questionKindOrLabel, fieldDataOrValue = {}, usedValues = new Set()) {
        const QUESTION_KINDS = new Set(['FACTUAL_PROFILE', 'BEHAVIORAL_ESSAY', 'UNKNOWN_FACTUAL']);
        let intent = '';
        let questionKind = '';
        let cleanLabel = '';
        let fieldData = {};
        let ans = null;
        let usedSet = usedValues instanceof Set ? usedValues : new Set();

        if (QUESTION_KINDS.has(questionKindOrLabel)) {
            intent = String(intentOrAns || '').toLowerCase().trim();
            questionKind = questionKindOrLabel;
            ans = fieldDataOrValue;
            cleanLabel = intent;
        } else {
            ans = intentOrAns;
            cleanLabel = String(questionKindOrLabel || '');
            fieldData = (fieldDataOrValue && typeof fieldDataOrValue === 'object') ? fieldDataOrValue : {};
            intent = String(fieldData.semanticIntent?.intent || fieldData.intent || '').toLowerCase().trim();
            questionKind = fieldData.questionKind || this.classifyQuestionKind(cleanLabel, fieldData);
            if (fieldData.usedValues instanceof Set && usedSet.size === 0) {
                usedSet = fieldData.usedValues;
            }
        }

        if (ans === null || ans === undefined) return false;
        const str = String(ans).trim();
        if (!str || /^unknown$/i.test(str)) return false;

        const label = cleanLabel.toLowerCase();
        const p = this.profile || {};
        const normUsed = new Set(Array.from(usedSet).map(v => String(v || '').trim().toLowerCase().replace(/\/+$/, '')));

        // 1. Never allow a person's name to fill a college/company/academic/numeric/contact field
        const isNonPersonField = /\b(university|college|school|institution|alma\s*mater|company|employer|organization|org|project|manager|referrer|reference|branch|speciali[sz]ation|degree|cgpa|gpa|percentage|marks|year|graduation|completion|passing|stipend|salary|ctc|compensation|city|state|country|email|phone|mobile|url|link|github|linkedin|portfolio)\b/i.test(label);
        if (isNonPersonField) {
            const normStr = str.toLowerCase();
            const fullName = String(p.full_name || '').trim().toLowerCase();
            const firstName = String(p.first_name || '').trim().toLowerCase();
            if ((fullName && normStr === fullName) || (firstName && normStr === firstName && !/\bfirst\s*name\b/i.test(label))) {
                return false;
            }
        }

        // 2. Reject handle/password-like strings (e.g. "Aashutosh@21") for non-username/password fields
        const isAuthOrHandleField = /\b(user\s*name|handle|password|passcode|pin|secret|referral\s*code|promo\s*code)\b/i.test(label) || fieldData.type === 'password';
        if (!isAuthOrHandleField && /^[a-z0-9_.-]+@\d{1,4}$/i.test(str)) {
            return false;
        }

        // Choice / radio / select groups whose answer matches an explicit option (e.g. Yes/No/categorical bracket)
        // bypass free-text format validators like URL or digit-only requirements.
        const isChoiceWithOptions = Boolean(
            fieldData.type === 'radio' ||
            fieldData.role === 'radiogroup' ||
            fieldData.fieldKind === 'yes_no' ||
            fieldData.fieldKind === 'radio_group' ||
            (Array.isArray(fieldData.options) && fieldData.options.some(o => {
                const t = String(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).trim().toLowerCase();
                return t === str.toLowerCase();
            }))
        );

        // 2.5 Universal Per-Field Format Validators (Email, Phone, Names, Street Address, State, Company, Title, YOE)
        const scannerHelpers = getUniversalScannerHelpers();
        if (!isChoiceWithOptions && scannerHelpers && typeof scannerHelpers.validateFieldValue === 'function') {
            let inferredKey = intent;
            if (!inferredKey || inferredKey === 'unknown') {
                if (fieldData.type === 'email' || /\be-?mail\b/i.test(label)) inferredKey = 'email';
                else if (fieldData.type === 'tel' || (/\b(phone|mobile|cell|telephone)\b/i.test(label) && !/\b(country\s*code|dial|isd)\b/i.test(label))) inferredKey = 'phone';
                else if (/\bfirst\s*name|given\s*name\b/i.test(label)) inferredKey = 'first_name';
                else if (/\blast\s*name|surname|family\s*name\b/i.test(label)) inferredKey = 'last_name';
                else if (/\bfull\s*name|candidate\s*name|your\s*name\b/i.test(label) && !/\b(company|school|university|college|user)\b/i.test(label)) inferredKey = 'full_name';
                else if (/\b(street\s*address|address\s*line|residential\s*address)\b/i.test(label)) inferredKey = 'street_address';
                else if (/\bcountry\b/i.test(label) && !/\b(code|dial|prefix|isd|phone|mobile|tel)\b/i.test(label)) inferredKey = 'country';
                else if (/\b(present\s*location|current\s*location|\blocation\b|\bcity\b)\b/i.test(label) && !/\b(relocat|preferred)\b/i.test(label)) inferredKey = 'city';
                else if (/\b(current\s*company|current\s*employer|company\s*name)\b/i.test(label)) inferredKey = 'company';
                else if (/\b(current\s*title|job\s*title|current\s*role|designation)\b/i.test(label)) inferredKey = 'job_title';
                else if (questionKind !== 'BEHAVIORAL_ESSAY' && /\b(years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*experience|\byoe\b)\b/i.test(label)) inferredKey = 'years_of_experience';
            }
            if (inferredKey && !scannerHelpers.validateFieldValue(inferredKey, str, { country: p.country, usedValues: usedSet })) {
                return false;
            }
        }

        // 3. Reject non-numeric text (or long prose essays) in numeric / salary / year / CGPA / stipend fields
        const isSalaryField = ['expected_salary', 'current_salary'].includes(intent) || /\b(?:current|expected|desired|present|annual|base|monthly)?\s*(?:salary|ctc|compensation|remuneration|stipend|package)\b/i.test(label);
        const isNumericField = ['gpa', 'graduation_year', 'years_of_experience', 'relevant_experience'].includes(intent) || /\b(cgpa|gpa|percentage|marks|year\s*of\s*completion|graduation\s*year|passing\s*year|completion\s*year|stipend|hourly\s*(?:rate|compensation))\b/i.test(label) || isSalaryField || fieldData.type === 'number';
        if (!isChoiceWithOptions && isNumericField && !/\d/.test(str)) {
            return false;
        }
        if (isSalaryField && (str.length > 25 || str.split(/\s+/).length > 4)) {
            return false;
        }

        // 4. Reject gender strings (e.g. "Male"/"Female") inside non-gender fields (such as Other social network, Location, etc.)
        const isGenderQ = intent === 'gender' || /\b(gender|sex)\b/i.test(label);
        if (!isGenderQ && /^(male|female|non-binary|man|woman|decline to self-identify|prefer not to say)$/i.test(str)) {
            return false;
        }

        // 5. Country & Location strict guards
        const isCountryCodeQ = intent === 'country_code' || /\b(country\s*code|dial(?:ing)?\s*code|phone\s*prefix|isd\s*code|calling\s*code)\b/i.test(label);
        const isCountryField = !isCountryCodeQ && (
            intent === 'country' ||
            (/\b(country|nationality|country\s*of\s*residence)\b/i.test(label) && !/\b(phone|mobile|tel|contact\s*number|code|dial|prefix|isd|calling)\b/i.test(label))
        );
        if (isCountryField) {
            if (/^\s*\+/.test(str) || /\d/.test(str) || !/[a-zA-Z]{2,}/.test(str)) {
                return false;
            }
            if (str.length > 60 || /[.!?]\s/.test(str) || /with a proven track record|i bring rigorous|i am excited to apply|specializing in/i.test(str)) {
                return false;
            }
        }

        const isLocationField = ['present_location', 'current_location', 'location', 'city', 'state', 'country', 'address', 'preferred_location'].includes(intent) ||
            /\b(present\s*location|current\s*location|your\s*location|\blocation\b|\bcity\b|\bstate\b|\bcountry\b|address)\b/i.test(label);
        if (isLocationField) {
            if (str.length > 60 || /[.!?]\s/.test(str) || /with a proven track record|i bring rigorous|i am excited to apply|specializing in/i.test(str)) {
                return false;
            }
        }

        // 6. Social / URL field strict guard: require valid URL or @handle and reject already-used URLs on the page
        //    (Skip URL syntax enforcement when the field is a radio/choice group whose valid options are Yes/No/categorical)
        const isSocialOrUrlField = !isChoiceWithOptions && (
            ['social_other', 'social_network', 'linkedin', 'linkedin_url', 'github', 'github_url', 'gitlab', 'gitlab_url', 'twitter', 'twitter_url', 'portfolio', 'portfolio_url', 'generic_url'].includes(intent) ||
            (/\b(social\s*network|social\s*media|social\s*profile|other\s*social|linkedin|github|gitlab|twitter|portfolio|website|\burl\b|profile\s*url|additional\s*link|other\s*url)\b/i.test(label) && !/\bemail\b/i.test(label)) ||
            fieldData.type === 'url' ||
            fieldData.inputType === 'url' ||
            String(fieldData.autocomplete || '').toLowerCase() === 'url'
        );
        if (isSocialOrUrlField) {
            const isAtHandle = /^@[a-z0-9_.-]{2,}$/i.test(str);
            const isValidUrl = /^(?:https?:\/\/|www\.)[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(str);
            if (!isAtHandle && !isValidUrl) {
                return false;
            }
            if (str.length > 180 || /\s/.test(str)) {
                return false;
            }
            const normUrl = str.toLowerCase().replace(/\/+$/, '');
            if (normUsed.has(normUrl)) {
                return false;
            }
        }

        // 7. Block multi-sentence narrative essays on FACTUAL_PROFILE and UNKNOWN_FACTUAL fields
        if (questionKind === 'FACTUAL_PROFILE' || questionKind === 'UNKNOWN_FACTUAL') {
            if (/[.!?]\s+\S/.test(str) || /with a proven track record|i bring rigorous|i am excited to apply|specializing in|in my previous role|delivered measurable/i.test(str)) {
                return false;
            }
            const isSkillsField = intent === 'skills' || /\b(skills?|technologies|tech\s*stack)\b/i.test(label);
            if (!isSkillsField && str.split(/\s+/).length > 18) {
                return false;
            }
        }

        // 8. Behavioral essay minimum length guard (never answer an essay with a 1-2 word stub)
        if (questionKind === 'BEHAVIORAL_ESSAY') {
            if (str.split(/\s+/).length < 3 || str.length < 15) {
                return false;
            }
        }
        return true;
    }

    /**
     * Purge an invalid or stale cached/memory answer for a question key so polluted history is cleaned automatically.
     */
    purgeInvalidCachedAnswer(rawQuestion, cleanQuestion = '') {
        const keys = [cleanQuestion, rawQuestion].map(k => String(k || '').toLowerCase().trim()).filter(Boolean);
        for (const k of keys) {
            this.answerCache.delete(k);
        }
        if (Array.isArray(this.aiMemory) && this.aiMemory.length > 0) {
            const beforeLen = this.aiMemory.length;
            this.aiMemory = this.aiMemory.filter(item => {
                if (!item) return false;
                const iq = this.cleanQuestionLabel(item.question || '').toLowerCase().trim();
                const rq = String(item.question || '').toLowerCase().trim();
                return !keys.includes(iq) && !keys.includes(rq);
            });
            if (this.aiMemory.length !== beforeLen && typeof chrome !== 'undefined' && chrome.storage?.local) {
                try {
                    chrome.storage.local.get(['qa_cache'], (res) => {
                        const qaCache = Object.assign({}, res?.qa_cache || {});
                        keys.forEach(k => { delete qaCache[k]; });
                        chrome.storage.local.set({ ai_memory: this.aiMemory, qa_cache: qaCache });
                    });
                } catch (e) {}
            }
        }
    }

    /**
     * Normalize URLs and valid bare domains (e.g. "github.com/user" or "example.dev" -> "https://..."),
     * while returning null for plain words without a valid domain dot (e.g. "Male").
     */
    normalizeCandidateUrl(raw) {
        if (!raw || typeof raw !== 'string') return null;
        let url = raw.trim().replace(/[),.;]+$/, '');
        if (!url || /\s/.test(url)) return null;
        // Reject emails masquerading as bare domains
        if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(url) && !url.startsWith('http')) return null;

        if (/^@[a-z0-9_.-]{2,}$/i.test(url)) return url;
        if (/^https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(url)) return url;
        if (/^www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i.test(url)) return `https://${url}`;
        if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?:\/[^\s]*)?$/i.test(url)) {
            return `https://${url}`;
        }
        return null;
    }

    /**
     * Unified URL & Social Profile Pool combining Active Persona and extracted resume hyperlinks.
     */
    getCandidateLinks(profile = this.profile, resumeData = this.resumeData, resumeText = this.resumeText) {
        const p = profile || {};
        const rd = (resumeData && typeof resumeData === 'object') ? resumeData : {};
        const pickFirstValid = (vals = []) => {
            for (const v of vals) {
                const n = this.normalizeCandidateUrl(v);
                if (n) return n;
            }
            return null;
        };

        const rawResumeLinks = [
            ...(Array.isArray(rd.links) ? rd.links : []),
            ...(Array.isArray(rd.hyperlinks) ? rd.hyperlinks : []),
            ...(Array.isArray(rd.urls) ? rd.urls : [])
        ];
        if (typeof resumeText === 'string' && resumeText) {
            const urlMatches = resumeText.match(/(?:https?:\/\/|www\.)[^\s,;<>)"']+/gi) || [];
            const domainMatches = resumeText.match(/\b(?:linkedin\.com\/in\/|github\.com\/|gitlab\.com\/|twitter\.com\/|x\.com\/)[a-zA-Z0-9_\-\/.]+/gi) || [];
            rawResumeLinks.push(...urlMatches, ...domainMatches);
        }

        const normResumeLinks = [];
        for (const r of rawResumeLinks) {
            const n = this.normalizeCandidateUrl(r);
            if (n) normResumeLinks.push(n);
        }

        const portfolio = pickFirstValid([
            p.portfolio, p.portfolioUrl, p.portfolio_url, p.website, p.websiteUrl, p.website_url,
            p.personalWebsite, p.personalSite, p['Portfolio'], p['Website'],
            rd.portfolio, rd.website, rd.portfolioUrl,
            ...normResumeLinks.filter(u => !/linkedin\.com|github\.com|gitlab\.com|twitter\.com|x\.com/i.test(u))
        ]);
        const linkedin = pickFirstValid([
            p.linkedin, p.linkedIn, p.linkedinUrl, p.linkedin_url, p['LinkedIn Profile'], p['LinkedIn'],
            rd.linkedin, rd.linkedinUrl,
            ...normResumeLinks.filter(u => /linkedin\.com\/(?:in|pub)\//i.test(u))
        ]);
        const github = pickFirstValid([
            p.github, p.gitHub, p.githubUrl, p.github_url, p.githubProfile, p.github_profile,
            p['GitHub Profile'], p['GitHub URL'], p['GitHub'],
            rd.github, rd.githubUrl,
            ...normResumeLinks.filter(u => /github\.com\//i.test(u))
        ]);
        const twitter = pickFirstValid([
            p.twitter, p.twitterUrl, p.twitter_url, p.xUrl, p.x_url, p.x, p['Twitter'], p['X URL'],
            rd.twitter, rd.twitterUrl,
            ...normResumeLinks.filter(u => /(?:twitter\.com|x\.com)\//i.test(u))
        ]);
        const gitlab = pickFirstValid([
            p.gitlab, p.gitlabUrl, p.gitlab_url, rd.gitlab,
            ...normResumeLinks.filter(u => /gitlab\.com\//i.test(u))
        ]);
        const other = pickFirstValid([
            this.getProfileVal('Other social network', 'social_other', 'socialNetwork', 'Social Profile'),
            ...normResumeLinks
        ]);

        const orderedUnique = [];
        const seen = new Set();
        const pushUnique = (category, label, url) => {
            const normUrl = this.normalizeCandidateUrl(url);
            if (!normUrl) return;
            const key = normUrl.toLowerCase().replace(/\/+$/, '');
            if (seen.has(key)) return;
            seen.add(key);
            orderedUnique.push({ category, label, url: normUrl });
        };

        pushUnique('portfolio', 'Portfolio', portfolio);
        pushUnique('linkedin', 'LinkedIn', linkedin);
        pushUnique('github', 'GitHub', github);
        pushUnique('twitter', 'X', twitter);
        pushUnique('gitlab', 'GitLab', gitlab);
        pushUnique('other', 'Link', other);
        for (const extra of normResumeLinks) {
            pushUnique('resume_link', 'Resume Link', extra);
        }

        return {
            portfolio,
            linkedin,
            github,
            twitter,
            gitlab,
            other,
            all: orderedUnique
        };
    }

    /**
     * Quick-switch list for inline URL field switcher pill (Portfolio | LinkedIn | GitHub | X)
     */
    getQuickSwitchLinks() {
        const pool = this.getCandidateLinks();
        const items = [];
        const add = (category, label, url) => {
            if (!url) return;
            const norm = url.toLowerCase().replace(/\/+$/, '');
            if (!items.some(i => i.url.toLowerCase().replace(/\/+$/, '') === norm)) {
                items.push({ category, label, url });
            }
        };
        add('portfolio', 'Portfolio', pool.portfolio);
        add('linkedin', 'LinkedIn', pool.linkedin);
        add('github', 'GitHub', pool.github);
        add('twitter', 'X', pool.twitter);
        return items;
    }

    /**
     * Resolve generic URL/Website/Link fields in priority order:
     *   portfolio -> linkedin -> github -> twitter (-> resume extras),
     * skipping any URL already used elsewhere on the current page.
     */
    resolveGenericUrl(usedValues = new Set()) {
        const pool = this.getCandidateLinks();
        const priority = [pool.portfolio, pool.linkedin, pool.github, pool.twitter, pool.gitlab, ...pool.all.map(i => i.url)];
        const normUsed = new Set(
            Array.from(usedValues || []).map(v => String(v || '').trim().toLowerCase().replace(/\/+$/, ''))
        );
        const seen = new Set();
        for (const candidate of priority) {
            const url = this.normalizeCandidateUrl(candidate);
            if (!url) continue;
            const norm = url.toLowerCase().replace(/\/+$/, '');
            if (seen.has(norm) || normUsed.has(norm)) continue;
            seen.add(norm);
            return url;
        }
        return null;
    }

    /**
     * Resolve secondary social profile URLs from an ordered candidate priority list,
     * skipping any URL already used elsewhere on the current page.
     */
    resolveSocialOther(usedValues = new Set()) {
        const pool = this.getCandidateLinks();
        const candidates = [
            pool.linkedin,
            pool.github,
            pool.twitter,
            pool.portfolio,
            pool.other,
            ...pool.all.map(i => i.url)
        ];

        const normUsed = new Set(
            Array.from(usedValues || []).map(v => String(v || '').trim().toLowerCase().replace(/\/+$/, ''))
        );

        const seen = new Set();
        for (const raw of candidates) {
            const url = this.normalizeCandidateUrl(raw);
            if (!url) continue;
            const norm = url.toLowerCase().replace(/\/+$/, '');
            if (seen.has(norm) || normUsed.has(norm)) continue;
            seen.add(norm);
            return url;
        }
        return null;
    }

    /**
     * Strict resume-only factual extraction for skills, tool proficiency, or education facts.
     * Returns null when explicit evidence is missing (never guesses 'Yes').
     */
    extractStrictResumeFact(cleanLabel, fieldData = {}) {
        const q = String(cleanLabel || '').trim();
        if (!q) return null;
        const p = this.profile || {};

        // 1. Tool / technology / certification binary verification (never triggers on open-ended "How/Why/Describe" questions)
        const certQMatch = !/^\s*(?:how|why|describe|explain|tell)\b/i.test(q) &&
            q.match(/(?:do\s+you\s+(?:hold|have|possess)\s+(?:an?\s+)?|are\s+you\s+(?:a\s+)?certified\s+(?:in|on|with)?\s*)([a-z0-9+#.\-/\s]{2,45}?(?:certification|certificate|license|certified)[a-z0-9+#.\-/\s]{0,20}|[a-z0-9+#.\-/\s]{2,30}?\s+(?:certification|certificate|license))/i);
        const toolQMatch = !/^\s*(?:how|why|describe|explain|tell)\b/i.test(q) &&
            (q.match(/(?:have\s+you\s+(?:ever\s+)?used|experience\s+(?:with|in|using)|familiar(?:ity)?\s+with|worked\s+with|proficient\s+(?:in|with)|do\s+you\s+know|have\s+you\s+worked\s+on)\s+([a-z0-9+#.\-/\s]{2,35}?)(?:\?|$|,|\bor\b|\band\b)/i) ||
             q.match(/do\s+you\s+have\s+([a-z0-9+#.\-/\s]{2,25}?)\s+experience\b/i) ||
             certQMatch);
        if (toolQMatch && toolQMatch[1]) {
            const targetTool = toolQMatch[1].trim().toLowerCase();
            if (targetTool.length >= 2) {
                const corpus = [
                    p.skills || '',
                    p.certifications || '',
                    Array.isArray(this.resumeData?.skills) ? this.resumeData.skills.join(' ') : '',
                    Array.isArray(this.resumeData?.certifications) ? this.resumeData.certifications.join(' ') : '',
                    this.resumeText || '',
                    ...(Array.isArray(this.resumeData?.experience)
                        ? this.resumeData.experience.map(e => `${e?.title || ''} ${(e?.bullets || []).join(' ')}`)
                        : [])
                ].join(' ').toLowerCase();

                const escaped = targetTool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const boundaryRe = new RegExp(`(?:^|[\\s/:(),\\-])${escaped}(?=$|[\\s/:(),\\-.?*])`, 'i');
                if (boundaryRe.test(corpus)) {
                    if (Array.isArray(fieldData.options) && fieldData.options.length > 0) {
                        const yesOpt = fieldData.options.find(o => /^(yes|true|y)$/i.test(String(typeof o === 'string' ? o : (o.label || o.value || '')).trim()));
                        if (yesOpt) return typeof yesOpt === 'string' ? yesOpt : (yesOpt.value || yesOpt.label);
                    }
                    return 'Yes';
                }
                return null;
            }
        }

        // 2. Education / Resume facts
        if (/\b(cgpa|gpa)\b/i.test(q) && this.resumeData?.education?.[0]?.gpa) {
            return String(this.resumeData.education[0].gpa);
        }
        if (/graduation\s*year|grad\s*year|passing\s*year/i.test(q) && this.resumeData?.education?.[0]?.year) {
            return String(this.resumeData.education[0].year);
        }
        return null;
    }

    /**
     * Strict evidence-only LLM lookup (returns null whenever LLM outputs UNKNOWN or unverified text)
     */
    async queryStrictEvidenceLLM(questionText, fieldData = {}, context = {}, questionKind = 'FACTUAL_PROFILE') {
        if (!this.llmClient) return null;
        const hasConfig = Boolean(
            this.llmClient.cfWorkerUrl ||
            (this.llmClient.cfAccountId && this.llmClient.cfApiToken) ||
            this.llmClient.provider === 'cloudflare' ||
            this.llmClient.geminiApiKey ||
            this.llmClient.groqApiKey ||
            this.llmClient.provider === 'window_ai'
        );
        if (!hasConfig) return null;

        try {
            const p = this.profile || {};
            let optionsPrompt = '';
            if (fieldData.options && fieldData.options.length > 0) {
                const opts = fieldData.options.map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                optionsPrompt = `\nOptions to choose from (Return EXACTLY one option ONLY if backed by facts, otherwise UNKNOWN):\n${JSON.stringify(opts)}`;
            }

            const skillsArr = Array.isArray(this.resumeData?.skills)
                ? this.resumeData.skills
                : (p.skills ? String(p.skills).split(/[,;]+/).map(s => s.trim()).filter(Boolean) : []);

            const systemPrompt = `You are a strict, evidence-only candidate form assistant.
Rules:
1. Answer ONLY if the exact factual answer is explicitly present in the Candidate Profile or Resume below.
2. If the answer is NOT explicitly stated in the profile or resume, reply with the exact single word: UNKNOWN
3. Do NOT guess, estimate, assume, invent numbers, invent IDs/licenses, or write essays for single-line factual fields.
4. For Yes/No questions, answer Yes or No ONLY if directly supported by the profile or resume; otherwise reply UNKNOWN.
5. Output ONLY the final direct answer string (or UNKNOWN) with no quotes or markdown.`;

            const prompt = `Question Kind: ${questionKind}
Application Question: "${questionText}"${optionsPrompt}

Candidate Profile & Resume Evidence:
- Full Name: ${p.full_name || ''}
- Email: ${p.email || ''}
- Phone: ${p.phone || ''}
- City / Location: ${p.city || ''}
- Country: ${p.country || ''}
- LinkedIn: ${p.linkedin || ''}
- GitHub: ${p.github || ''}
- Twitter: ${p.twitter || ''}
- Portfolio: ${p.portfolio || ''}
- Current Title: ${p.current_title || ''}
- Years of Experience: ${p.years_of_experience || ''}
- Expected Salary: ${p.expected_salary || ''}
- Current Salary: ${p.current_salary || ''}
- Notice Period: ${p.notice_period || ''}
- Skills: ${skillsArr.slice(0, 15).join(', ')}
- Education: ${p.degree || ''} ${p.branch || ''} ${p.university || ''} (${p.graduation_year || ''})
- Resume Text: ${this.resumeText ? this.resumeText.slice(0, 1200) : ''}`;

            const res = await this.llmClient.complete(systemPrompt, prompt);
            const cleaned = String(res || '').trim().replace(/^["']|["']$/g, '').trim();
            if (!cleaned || /\bUNKNOWN\b/i.test(cleaned)) {
                return null;
            }
            return cleaned;
        } catch (err) {
            console.warn('[PersonalAgentBrain] Strict evidence LLM error:', err);
            return null;
        }
    }

    _isUrlLikeField(cleanLabel = '', intent = '', fieldData = {}) {
        const fType = String(fieldData.type || fieldData.inputType || '').toLowerCase();
        const role = String(fieldData.role || '').toLowerCase();
        const fKind = String(fieldData.fieldKind || '').toLowerCase();
        if (
            role === 'radiogroup' ||
            role === 'radio' ||
            role === 'checkbox' ||
            role === 'switch' ||
            fieldData.isChoiceGroup ||
            ['radio', 'checkbox', 'switch'].includes(fType) ||
            ['radio_group', 'yes_no', 'checkbox_single', 'checkbox_group'].includes(fKind)
        ) {
            return false;
        }
        const lowerIntent = String(intent || '').toLowerCase();
        if ([
            'linkedin', 'linkedin_url', 'github', 'github_url', 'gitlab', 'gitlab_url',
            'twitter', 'twitter_url', 'portfolio', 'portfolio_url', 'generic_url',
            'social_other', 'social_network', 'resume_url'
        ].includes(lowerIntent)) {
            return true;
        }
        const ac = String(fieldData.autocomplete || fieldData.element?.getAttribute?.('autocomplete') || '').toLowerCase();
        if (fType === 'url' || ac === 'url') return true;
        const placeholder = String(fieldData.placeholder || '').toLowerCase();
        const nameId = `${fieldData.domName || fieldData.name || ''} ${fieldData.id || ''}`.replace(/[_-]+/g, ' ').toLowerCase();
        const lbl = String(cleanLabel || '').toLowerCase();
        if (/\bemail\b/.test(lbl)) return false;
        return /\b(linkedin|github|gitlab|twitter|portfolio|website|other\s*social|social\s*network|social\s*profile|profile\s*url|additional\s*link|other\s*url|\burl\b|\blink\b)\b/i.test(`${lbl} ${placeholder} ${nameId}`) ||
            /(?:https?:\/\/|www\.)/i.test(placeholder);
    }

    /**
     * Resolve the best answer for any detected form field using Strict Evidence-Only Waterfall:
     * For FACTUAL_PROFILE and UNKNOWN_FACTUAL:
     *   1. Verified profile fields
     *   2. Verified past qa_cache / ai_memory / customFields / non-placeholder context graph (validated & purged on fail)
     *   3. Strict resume fact extraction (resumeData.skills / resumeData.experience)
     *   4. Strict Cloudflare AI Worker instructed to return UNKNOWN if absent
     *   -> Otherwise returns { value: null, source: 'missing_evidence', askUserRequired: true }
     */
    async resolveAnswer(fieldData, context = {}) {
        if (!this.isInitialized) await this.init();

        const rawLabel = fieldData.label || fieldData.name || '';
        const cleanLabel = this.cleanQuestionLabel(rawLabel);
        const displayLabel = cleanLabel || rawLabel;
        const intent = fieldData.semanticIntent?.intent || fieldData.intent || 'unknown';
        const questionKind = this.classifyQuestionKind(displayLabel, fieldData);
        const cacheKey = displayLabel.toLowerCase().trim();
        const isUrlField = this._isUrlLikeField(displayLabel, intent, fieldData);
        const usedValues = (context && context.usedValues instanceof Set)
            ? context.usedValues
            : (fieldData && fieldData.usedValues instanceof Set ? fieldData.usedValues : new Set());

        const validateResolved = (candidateVal) => {
            if (candidateVal === null || candidateVal === undefined || String(candidateVal).trim() === '') return null;
            let preNormalized = candidateVal;
            if (isUrlField) {
                const normUrl = this.normalizeCandidateUrl(String(candidateVal));
                if (!normUrl) return null;
                preNormalized = normUrl;
            }
            const constrained = this.applyFieldConstraints(preNormalized, displayLabel, fieldData);
            if (constrained === null || constrained === undefined || String(constrained).trim() === '') return null;
            if (!this.isValidAnswerForField(constrained, displayLabel, { ...fieldData, questionKind, usedValues })) return null;
            return constrained;
        };

        const withLinkMeta = (res) => {
            if (!isUrlField || !res) return res;
            return {
                ...res,
                isUrlField: true,
                quickSwitchLinks: this.getQuickSwitchLinks()
            };
        };

        // --- BEHAVIORAL ESSAY PATH ---
        if (questionKind === 'BEHAVIORAL_ESSAY') {
            // Check verified pre-written profile essays / confirmed cache/memory first
            const detEssay = this.getDeterministicValue(rawLabel, intent, { ...fieldData, context, usedValues });
            const validDetEssay = validateResolved(detEssay);
            if (validDetEssay) {
                return { value: validDetEssay, source: 'deterministic_profile', confidence: 0.95, questionKind };
            }

            if (cacheKey && this.answerCache.has(cacheKey)) {
                const cached = this.answerCache.get(cacheKey);
                const validCached = validateResolved(cached);
                if (validCached) {
                    return { value: validCached, source: 'local_qa_cache', confidence: 0.90, questionKind };
                }
                this.purgeInvalidCachedAnswer(rawLabel, displayLabel);
            }

            const memEssay = this.findInMemory(displayLabel);
            if (memEssay) {
                const validMem = validateResolved(memEssay);
                if (validMem) {
                    return { value: validMem, source: 'ai_memory', confidence: 0.85, questionKind };
                }
                this.purgeInvalidCachedAnswer(rawLabel, displayLabel);
            }

            if (context && context.strictInstantOnly) {
                return { value: null, source: 'missing_evidence', askUserRequired: true, questionKind };
            }

            const candidateAnswer = await this.generateCandidateAnswer(fieldData, displayLabel, { ...context, usedValues });
            if (candidateAnswer && candidateAnswer.value) {
                const validGen = validateResolved(candidateAnswer.value);
                if (validGen) {
                    if (cacheKey) this.answerCache.set(cacheKey, validGen);
                    return { ...candidateAnswer, value: validGen, confidence: candidateAnswer.confidence || 0.85, questionKind };
                }
            }
            return { value: null, source: 'missing_evidence', askUserRequired: true, questionKind };
        }

        // --- STRICT FACTUAL_PROFILE & UNKNOWN_FACTUAL WATERFALL (never calls SmartAnswerEngine.open) ---
        // Step 1: Verified Active Persona / profile fields & explicit option matches (confidence: 1.0)
        const optTexts = Array.isArray(fieldData.options)
            ? fieldData.options.map(o => String(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).trim()).filter(Boolean)
            : [];
        const isFixedChoice = Boolean(fieldData.type === 'radio' || fieldData.role === 'radiogroup' || fieldData.tagName === 'SELECT');
        const matchesExactOpt = (v) => v && optTexts.some(o => o.toLowerCase() === String(v).trim().toLowerCase());

        const deterministicVal = this.getDeterministicValue(rawLabel, intent, { ...fieldData, context, usedValues });
        const validDet = validateResolved(deterministicVal);
        if (validDet !== null && (optTexts.length === 0 || matchesExactOpt(validDet))) {
            if (cacheKey && intent !== 'generic_url' && intent !== 'social_other') this.answerCache.set(cacheKey, validDet);
            return withLinkMeta({ value: validDet, source: 'deterministic_profile', confidence: 1.0, questionKind });
        }

        if (optTexts.length > 0) {
            const matchedOption = await this.matchOption(fieldData, { ...context, usedValues });
            const validOpt = validateResolved(matchedOption);
            if (validOpt !== null) {
                return withLinkMeta({ value: validOpt, source: 'option_matcher', confidence: 0.90, questionKind });
            }
            if (validDet !== null && !isFixedChoice) {
                if (cacheKey && intent !== 'generic_url' && intent !== 'social_other') this.answerCache.set(cacheKey, validDet);
                return withLinkMeta({ value: validDet, source: 'deterministic_profile', confidence: 1.0, questionKind });
            }
        }

        if (questionKind === 'FACTUAL_PROFILE') {
            const semanticMapMatch = this.matchSemanticSynonym(displayLabel, fieldData, usedValues);
            const validSem = validateResolved(semanticMapMatch);
            if (validSem !== null && (!isFixedChoice || optTexts.length === 0 || matchesExactOpt(validSem))) {
                if (cacheKey && intent !== 'generic_url' && intent !== 'social_other') this.answerCache.set(cacheKey, validSem);
                return withLinkMeta({ value: validSem, source: 'local_semantic_map', confidence: 0.85, questionKind });
            }
        }

        // Step 2: Verified past qa_cache / ai_memory / user_context_graph (MUST pass isValidAnswerForField on read, else purge)
        if (cacheKey && this.answerCache.has(cacheKey)) {
            const cached = this.answerCache.get(cacheKey);
            const validCached = validateResolved(cached);
            if (validCached !== null) {
                return withLinkMeta({ value: validCached, source: 'local_qa_cache', confidence: 0.90, questionKind });
            }
            this.purgeInvalidCachedAnswer(rawLabel, displayLabel);
        }

        const memoryAnswer = this.findInMemory(displayLabel);
        if (memoryAnswer) {
            const validMem = validateResolved(memoryAnswer);
            if (validMem !== null) {
                if (cacheKey) this.answerCache.set(cacheKey, validMem);
                return withLinkMeta({ value: validMem, source: 'ai_memory', confidence: 0.85, questionKind });
            }
            this.purgeInvalidCachedAnswer(rawLabel, displayLabel);
        }

        if (this.contextGraphEngine) {
            const graphMatch = this.contextGraphEngine.findBestAnswer(displayLabel, intent);
            if (graphMatch && !graphMatch.isPlaceholderSeed && (graphMatch.confidence ?? 0) >= 0.75) {
                const validGraph = validateResolved(graphMatch.answer);
                if (validGraph !== null) {
                    if (cacheKey) this.answerCache.set(cacheKey, validGraph);
                    return withLinkMeta({ value: validGraph, source: 'user_context_graph', confidence: graphMatch.confidence, questionKind });
                }
            }
        }

        // Step 3: Strict resume fact extraction (resumeData.skills / resumeData.experience)
        const resumeFact = this.extractStrictResumeFact(displayLabel, fieldData);
        const validResumeFact = validateResolved(resumeFact);
        if (validResumeFact !== null) {
            if (cacheKey) this.answerCache.set(cacheKey, validResumeFact);
            return withLinkMeta({ value: validResumeFact, source: 'resume_fact', confidence: 0.85, questionKind });
        }

        // Step 4: Strict Cloudflare AI Worker / LLM instructed to return UNKNOWN if absent (skipped in fast local Instant mode)
        if (!(context && context.strictInstantOnly)) {
            const llmEvidence = await this.queryStrictEvidenceLLM(displayLabel, fieldData, context, questionKind);
            const validLLM = validateResolved(llmEvidence);
            if (validLLM !== null) {
                return withLinkMeta({ value: validLLM, source: 'llm_evidence_only', confidence: 0.80, questionKind });
            }
        }

        return withLinkMeta({ value: null, source: 'missing_evidence', askUserRequired: true, questionKind });
    }

    /**
     * Fast semantic synonym matcher for standard profile keys (NEVER hijacks open-ended or social_other dedup)
     */
    matchSemanticSynonym(cleanLabel, fieldData = {}, usedValues = new Set()) {
        if (!cleanLabel) return null;
        if (this.isOpenEndedNarrativeQuestion(cleanLabel, fieldData)) {
            return null;
        }
        // Also skip if it's a long question sentence (>= 6 words)
        if (cleanLabel.trim().split(/\s+/).length >= 6) {
            return null;
        }

        const p = this.profile;
        const lowerQ = cleanLabel.toLowerCase();
        if (/other\s*social|social\s*network|social\s*media|social\s*profile|social\s*link/i.test(lowerQ)) {
            return this.resolveSocialOther(usedValues);
        }
        const isNonPersonNameQ = /\b(college|university|school|institution|company|employer|organization|org|project|manager|referrer|reference|user|file|first|last|middle|nick|preferred)\b/i.test(lowerQ);

        const isExplicitCountryOnly = /\bcountry\b/i.test(lowerQ) && !/\b(code|dial|prefix|isd|calling|phone|mobile|tel)\b/i.test(lowerQ);
        const semanticMap = [
            { keys: ['country'], synonyms: ['country of residence', 'your country', 'residing country', 'current country', 'country', 'nationality'] },
            ...(!isExplicitCountryOnly ? [{ keys: ['country_code'], synonyms: ['country code', 'dial code', 'calling code', 'phone prefix', 'isd code'] }] : []),
            ...(!isExplicitCountryOnly ? [{ keys: ['phone'], synonyms: ['phone', 'mobile', 'cell', 'contact number', 'telephone', 'whatsapp'] }] : []),
            { keys: ['email'], synonyms: ['email', 'email address'] },
            { keys: ['university'], synonyms: ['university', 'college', 'school', 'alma mater', 'institution'] },
            { keys: ['current_company'], synonyms: ['current company', 'current employer', 'present company'] },
            ...(!isNonPersonNameQ ? [{ keys: ['full_name'], synonyms: ['full name', 'applicant name', 'candidate name', 'full legal name', 'your name'] }] : []),
            { keys: ['city', 'street_address'], synonyms: ['city', 'current city', 'reside in', 'street address', 'current location', 'present location', 'your location', 'location', 'town'] },
            { keys: ['years_of_experience'], synonyms: ['years of experience', 'years experience', 'total experience', 'yoe', 'how many years'] },
            { keys: ['current_title'], synonyms: ['current title', 'job title', 'designation', 'current role', 'current position'] },
            { keys: ['notice_period'], synonyms: ['notice period', 'earliest start date', 'how soon can you join', 'availability date'] },
            { keys: ['expected_salary'], synonyms: ['expected salary', 'target compensation', 'expected ctc', 'salary expectation'] },
            { keys: ['skills'], synonyms: ['technical skills', 'core skills', 'tech stack'] },
            { keys: ['gender'], synonyms: ['gender', 'sex'] },
            { keys: ['degree'], synonyms: ['highest degree', 'degree', 'highest education'] },
            { keys: ['resume_url'], synonyms: ['resume link', 'cv link', 'curriculum vitae link'] },
            { keys: ['linkedin'], synonyms: ['linkedin'] },
            { keys: ['github'], synonyms: ['github', 'github url'] },
            { keys: ['twitter'], synonyms: ['twitter', 'x profile', 'x (fka twitter)', 'twitter profile'] },
            { keys: ['portfolio'], synonyms: ['portfolio', 'personal website', 'website url'] },
            { keys: ['work_authorization'], synonyms: ['authorized to work', 'legal to work', 'work eligibility', 'eligible to work'] },
            { keys: ['require_sponsorship'], synonyms: ['require sponsorship', 'visa sponsorship'] }
        ];

        for (const item of semanticMap) {
            for (const syn of item.synonyms) {
                if (new RegExp(`\\b${syn}\\b`, 'i').test(lowerQ)) {
                    for (const k of item.keys) {
                        if (p[k] && String(p[k]).trim() !== '') {
                            return p[k];
                        }
                    }
                }
            }
        }
        return null;
    }

    /**
     * Candidate Question Reasoning Engine
     * Restricts creative essay generation strictly to BEHAVIORAL_ESSAY fields.
     * Factual/unknown single-line fields run strict evidence-only lookup and never invoke SmartAnswerEngine.open.
     */
    async generateCandidateAnswer(fieldData, cleanLabel, context = {}) {
        const p = this.profile;
        const rawLabel = fieldData.label || fieldData.name || cleanLabel || '';
        const questionText = cleanLabel || rawLabel;
        if (!questionText || questionText.trim().length === 0) return null;

        const intent = fieldData.semanticIntent?.intent || fieldData.intent || 'unknown';
        const questionKind = this.classifyQuestionKind(questionText, fieldData);
        const usedValues = (context && context.usedValues instanceof Set)
            ? context.usedValues
            : (fieldData && fieldData.usedValues instanceof Set ? fieldData.usedValues : new Set());

        // Enforce strict evidence-only path for FACTUAL_PROFILE and UNKNOWN_FACTUAL
        if (questionKind !== 'BEHAVIORAL_ESSAY') {
            const detVal = this.getDeterministicValue(rawLabel, intent, { ...fieldData, context, usedValues });
            if (detVal !== null && detVal !== undefined && String(detVal).trim() !== '' && this.isValidAnswerForField(intent, questionKind, detVal, usedValues)) {
                return { value: detVal, source: 'deterministic_profile', confidence: 0.95, questionKind };
            }
            if (fieldData.options && fieldData.options.length > 0) {
                const matchedOpt = await this.matchOption(fieldData, { ...context, usedValues });
                if (matchedOpt && this.isValidAnswerForField(intent, questionKind, matchedOpt, usedValues)) {
                    return { value: matchedOpt, source: 'option_matcher', confidence: 0.85, questionKind };
                }
            }
            const resumeFact = this.extractStrictResumeFact(questionText, fieldData);
            if (resumeFact && this.isValidAnswerForField(intent, questionKind, resumeFact, usedValues)) {
                return { value: resumeFact, source: 'resume_fact', confidence: 0.85, questionKind };
            }
            const strictLLM = await this.queryStrictEvidenceLLM(questionText, fieldData, context, questionKind);
            if (strictLLM && this.isValidAnswerForField(intent, questionKind, strictLLM, usedValues)) {
                return { value: strictLLM, source: 'llm_evidence_only', confidence: 0.80, questionKind };
            }
            return { value: null, source: 'missing_evidence', askUserRequired: true, questionKind };
        }

        // BEHAVIORAL_ESSAY path:
        // 1. If options exist (select / radio / combobox), pick the best candidate option
        if (fieldData.options && fieldData.options.length > 0) {
            const matchedOpt = await this.matchOption(fieldData, { ...context, usedValues });
            if (matchedOpt) {
                this.saveToMemory(questionText, matchedOpt, fieldData);
                return { value: matchedOpt, source: 'option_matcher', confidence: 0.85, questionKind };
            }
        }

        // 2. LLM Reasoning for BEHAVIORAL_ESSAY
        if (this.llmClient && (this.llmClient.cfWorkerUrl || (this.llmClient.cfAccountId && this.llmClient.cfApiToken) || this.llmClient.provider === 'cloudflare' || this.llmClient.geminiApiKey || this.llmClient.groqApiKey || this.llmClient.provider === 'window_ai')) {
            try {
                let optionsPrompt = '';
                if (fieldData.options && fieldData.options.length > 0) {
                    const opts = fieldData.options.map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                    optionsPrompt = `\nOptions to choose from (Return EXACTLY one of these strings):\n${JSON.stringify(opts)}`;
                }

                const companyName = context.company || 'the hiring company';
                const jobRole = context.jobTitle || 'this role';
                const skillsArr = Array.isArray(this.resumeData.skills) ? this.resumeData.skills : (p.skills ? String(p.skills).split(/[,;]+/) : []);
                const topSkills = skillsArr.slice(0, 6).join(', ');
                const topAchievement = this.resumeData.experience?.[0]?.bullets?.[0] || '';

                const systemPrompt = `You are a thoughtful, articulate candidate applying for the role of ${jobRole} at ${companyName}.
Rules:
1. Answer in the first-person ('I') directly, authentically, and grounded ONLY in the candidate knowledge base below.
2. NEVER fabricate metrics, percentages, employers, or skills not listed below. If you lack enough facts, reply with UNKNOWN.
3. For behavioral questions / textareas: Write 2-3 specific sentences (~40-80 words) grounded in the candidate's real skills (${topSkills}) and achievements.
4. Return ONLY the final answer text (or UNKNOWN) with no quotes, markdown, or commentary.`;

                const prompt = `Application Question: "${questionText}"${optionsPrompt}

Candidate Knowledge Base:
- Full Name: ${p.full_name || ''}
- Current Title: ${p.current_title || ''}
- Years of Experience: ${p.years_of_experience || ''}
- Core Skills: ${topSkills}
- Primary Achievement: ${topAchievement}
- Location: ${[p.city, p.country].filter(Boolean).join(', ')}
- Target Company: ${companyName}
- Target Position: ${jobRole}`;

                const res = await this.llmClient.complete(systemPrompt, prompt);
                if (res && res.trim() && !/\bUNKNOWN\b/i.test(res) && res.trim().length > 0) {
                    const evalRes = this.evaluateGeneratedAnswer(res, questionText, fieldData, context);
                    if (evalRes.valid) {
                        this.saveToMemory(questionText, evalRes.text, fieldData);
                        return { value: evalRes.text, source: 'llm_deserving_candidate', confidence: 0.85, warnings: evalRes.warnings, questionKind };
                    }
                    console.warn(`[PersonalAgentBrain] ⚠️ LLM answer failed validation/evaluation. Falling back.`);
                }
            } catch (err) {
                console.warn('[PersonalAgentBrain] LLM candidate reasoning error:', err);
            }
        }

        // 3. Dynamic Resume-Grounded Synthesizer (strictly restricted to verified BEHAVIORAL_ESSAY fields)
        const SmartEngine = getSmartAnswerEngine();
        if (SmartEngine) {
            try {
                const smartRes = SmartEngine.generate(questionText, this.resumeData, this.profile, context, { questionKind });
                if (smartRes && smartRes.answer && smartRes.answer.trim().length > 0) {
                    const dynamicAnswer = this.applyFieldConstraints(smartRes.answer.trim(), questionText, fieldData);
                    if (this.isValidAnswerForField(intent, questionKind, dynamicAnswer, usedValues)) {
                        this.saveToMemory(questionText, dynamicAnswer, fieldData);
                        return { value: dynamicAnswer, source: 'smart_candidate_synthesizer', confidence: 0.80, questionKind };
                    }
                }
            } catch (err) {
                console.warn('[PersonalAgentBrain] Smart candidate synthesis error:', err);
            }
        }

        return { value: null, source: 'missing_evidence', askUserRequired: true, questionKind };
    }

    /**
     * Merge Active Persona education fields first, falling back cleanly to resumeData.education[0] and resumeText
     */
    getPrimaryEducation() {
        const p = this.profile || {};
        const edu0 = this.resumeData?.education?.[0] || {};
        const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const normalizeMonthName = (raw) => {
            if (raw === null || raw === undefined) return null;
            const s = String(raw).trim();
            if (!s) return null;
            const num = parseInt(s, 10);
            if (Number.isFinite(num) && num >= 1 && num <= 12 && /^\d{1,2}$/.test(s)) {
                return MONTH_NAMES[num - 1];
            }
            const low = s.toLowerCase();
            const found = MONTH_NAMES.find(m => m.toLowerCase() === low || m.toLowerCase().startsWith(low.slice(0, 3)));
            return found || null;
        };
        const parseEduDatePart = (dateStr, part) => {
            if (!dateStr) return null;
            const str = String(dateStr).trim();
            if (part === 'year') {
                const ym = str.match(/\b(19\d{2}|20\d{2})\b/);
                return ym ? ym[1] : null;
            }
            const mText = str.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i);
            if (mText) return normalizeMonthName(mText[1]);
            const slashMatch = str.match(/^(0?[1-9]|1[0-2])[\/\-]/);
            if (slashMatch) return normalizeMonthName(slashMatch[1]);
            return null;
        };

        const dateRange = String(edu0.dates || '').trim();
        const rangeParts = dateRange ? dateRange.split(/\s*[-\u2013\u2014to]+\s*/i) : [];
        const startDateStr = edu0.startDate || rangeParts[0] || '';
        const endDateStr = edu0.endDate || (rangeParts.length > 1 ? rangeParts[rangeParts.length - 1] : '');

        const school = String(
            p.university || p.school || p.college ||
            edu0.school || edu0.institution || edu0.university || edu0.college || ''
        ).trim() || null;

        const degree = String(p.degree || p.qualification || edu0.degree || '').trim() || null;

        let discipline = String(
            p.discipline || p.field_of_study || p.fieldOfStudy || p.branch || p.major ||
            edu0.discipline || edu0.fieldOfStudy || edu0.field_of_study || edu0.major || edu0.branch || ''
        ).trim() || null;
        if (!discipline && this.resumeText) {
            const m = this.resumeText.match(/\b(Computer Science(?:\s*(?:and|&)\s*Engineering)?|CSE|Information Technology|Electronics(?:\s*(?:and|&)\s*Communication)?|ECE|Artificial Intelligence(?:\s*(?:and|&)\s*(?:Machine Learning|IoT|Data Science))?|AI\s*(?:&|and)\s*(?:ML|IoT)|Machine Learning|Data Science|Mechanical Engineering)\b/i);
            if (m) discipline = m[1].trim();
        }

        const startMonth = normalizeMonthName(p.education_start_month || p.start_month || edu0.startMonth)
            || parseEduDatePart(startDateStr, 'month')
            || null;
        const startYear = String(
            p.education_start_year || p.start_year || edu0.startYear || parseEduDatePart(startDateStr, 'year') || ''
        ).trim() || null;
        const endMonth = normalizeMonthName(p.education_end_month || p.end_month || edu0.endMonth)
            || parseEduDatePart(endDateStr, 'month')
            || null;

        let endYear = String(
            p.education_end_year || p.end_year || p.graduation_year || edu0.endYear || edu0.year || parseEduDatePart(endDateStr, 'year') || ''
        ).trim() || null;
        if (!endYear && this.resumeText) {
            const m = this.resumeText.match(/(?:202[0-9]|2030)\b/);
            if (m) endYear = m[0];
        }

        let gpa = (p.cgpa || p.gpa || edu0.gpa) ? String(p.cgpa || p.gpa || edu0.gpa).trim() : null;
        if (!gpa && this.resumeText) {
            const m = this.resumeText.match(/(?:cgpa|gpa)[:\s-]*(\d+(?:\.\d+)?)/i);
            if (m) gpa = m[1];
        }

        return { school, degree, discipline, startMonth, startYear, endMonth, endYear, gpa, normalizeMonthName };
    }

    /**
     * Unified profile & customFields key normalizer across camelCase, snake_case, and human labels
     */
    getProfileVal(...keys) {
        const p = this.profile || {};
        const flatNormMap = new Map();
        const addEntries = (obj) => {
            if (!obj || typeof obj !== 'object') return;
            for (const [k, v] of Object.entries(obj)) {
                if (v === undefined || v === null || k === 'customFields') continue;
                const s = String(v).trim();
                if (!s) continue;
                const norm = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
                if (norm && !flatNormMap.has(norm)) flatNormMap.set(norm, s);
            }
        };
        addEntries(p);
        addEntries(p.customFields);

        for (const k of keys) {
            if (!k) continue;
            if (p[k] !== undefined && p[k] !== null && String(p[k]).trim() !== '') {
                return String(p[k]).trim();
            }
            if (p.customFields && p.customFields[k] !== undefined && p.customFields[k] !== null && String(p.customFields[k]).trim() !== '') {
                return String(p.customFields[k]).trim();
            }
            const nk = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
            if (nk && flatNormMap.has(nk)) {
                return flatNormMap.get(nk);
            }
        }
        return '';
    }

    /**
     * Fast deterministic lookup against consolidated profile & resume data
     */
    getDeterministicValue(rawLabel, intent, fieldData = {}) {
        const p = this.profile;
        const cleanLabel = this.cleanQuestionLabel(rawLabel).toLowerCase();
        const placeholder = (fieldData.placeholder || '').toLowerCase();
        const inputType = (fieldData.type || '').toLowerCase();
        const nameAttr = (fieldData.name || '').toLowerCase();
        const idAttr = (fieldData.id || '').toLowerCase();

        // Screening questions with explicit instructions (N/A, conditional follow-up, ex-employee, ADA essential functions)
        if (/if\s*not\s*(?:type|enter|write)?\s*n\/?a|\bsuggest\s*you\s*apply|\breferr(?:ed|al)\s*(?:you|by)/i.test(cleanLabel)) {
            return p.referred_by || 'N/A';
        }
        if (/if\s*yes\s*(?:to\s*(?:the\s*)?above|please\s*provide)/i.test(cleanLabel)) {
            return 'N/A';
        }
        if (/ever\s*worked\s*for|previously\s*(?:worked|employed)|former\s*employee/i.test(cleanLabel)) {
            let targetComp = fieldData.context?.company || '';
            if (!targetComp) {
                const m = cleanLabel.match(/(?:at|for|with)\s+([a-z0-9\s&.,-]+?)(?:\s+or|\?|$)/i);
                if (m) targetComp = m[1].trim();
            }
            return this.isCandidateFormerEmployee(targetComp) ? 'Yes' : 'No';
        }
        if (/essential\s*functions\s*of\s*the\s*position/i.test(cleanLabel)) {
            return 'Yes';
        }

        // Guard: If this is an open-ended narrative question, NEVER match short 1-word profile fields
        // (such as city, country, current_title, current_company, name, gender)
        if (this.isOpenEndedNarrativeQuestion(cleanLabel, fieldData)) {
            if (/about\s*(?:your)?self|introduction|tell\s*(?:me|us)\s*about\s*yourself|bio/i.test(cleanLabel)) {
                return p.answer_about_you || null;
            }
            if (/why\s*(?:this\s*)?company|why\s*(?:do\s*you\s*want\s*to\s*work|us)|interested\s*in\s*(?:this\s*)?(?:field|role)/i.test(cleanLabel)) {
                return p.answer_why_company || p.why_interested || null;
            }
            if (/why\s*should\s*we\s*hire\s*you|what\s*makes\s*you\s*(?:a\s*)?(?:good|great)\s*fit|key\s*strength/i.test(cleanLabel)) {
                return p.answer_hire_you || p.key_strength || null;
            }
            if (/authorized\s*to\s*work|legal.*work|eligib.*work/i.test(cleanLabel)) {
                if (/in\s+([a-zA-Z]+)/i.test(cleanLabel)) {
                    const match = cleanLabel.match(/in\s+([a-zA-Z]+)/i);
                    if (match && match[1]) return this.isEligibleInCountry(match[1]) ? 'Yes' : 'No';
                }
                return p.work_authorization || 'Yes';
            }
            if (/require.*sponsorship|sponsor.*visa/i.test(cleanLabel)) {
                return p.require_sponsorship || 'No';
            }
            return null;
        }

        // --- 1. Names (strictly guard against matching University Name, Company Name, Project Name, Referrer Name) ---
        if (intent === 'first_name' || /first\s*name|given\s*name|forename|fname/i.test(cleanLabel)) {
            return p.first_name || (p.full_name ? p.full_name.split(' ')[0] : null);
        }
        if (intent === 'last_name' || /last\s*name|surname|family\s*name|lname/i.test(cleanLabel)) {
            return p.last_name || (p.full_name ? p.full_name.split(' ').slice(1).join(' ') : null);
        }
        if (/university|college|school|institution|alma\s*mater/i.test(cleanLabel)) {
            return this.getPrimaryEducation().school || null;
        }
        if (/current\s*company|current\s*employer|present\s*company|company\s*name|employer\s*name/i.test(cleanLabel)) {
            return p.current_company || null;
        }
        const isNonPersonName = /first|last|middle|company|school|university|college|institution|employer|project|manager|referrer|reference|subsidiary|parent|user|file|org|sur|preferred|nick/i.test(cleanLabel) ||
                                /company|university|college|project|employer/i.test(placeholder);
        if (
            intent === 'full_name' ||
            /full\s*name|candidate\s*name|applicant\s*name|your\s*name|legal\s*name/i.test(cleanLabel) ||
            (/\bname\b/i.test(cleanLabel) && !isNonPersonName) ||
            (/full\s*name|candidate\s*name|your\s*name/i.test(placeholder) && !isNonPersonName)
        ) {
            return p.full_name || (p.first_name && p.last_name ? `${p.first_name} ${p.last_name}` : null);
        }

        // --- 2. Contact & Country Isolation ---
        if (intent === 'email' || /e-?mail/i.test(cleanLabel) || /e-?mail/i.test(placeholder) || inputType === 'email') {
            return p.email || (this.resumeText.match(/[\w.-]+@[\w.-]+\.[a-zA-Z]{2,}/)?.[0] || null);
        }

        // Strict Country guard BEFORE phone / country_code so "Country" never receives a phone number or dial code
        if (
            intent === 'country' ||
            (/\bcountry(?:\s*[\/\-]?\s*region)?\b|\bnationality\b/i.test(cleanLabel) &&
             !/\b(code|dial(?:ing)?|prefix|isd|calling|phone|mobile|tel)\b/i.test(cleanLabel) &&
             inputType !== 'tel')
        ) {
            return p.country || null;
        }

        // Country code / Dialing code
        if (
            intent === 'country_code' ||
            /country\s*code|dial(?:ing)?\s*code|phone\s*prefix|isd\s*code|\bisd\b|calling\s*code|\bintl(?:_|\s*)?code/i.test(cleanLabel) ||
            /country\s*code|dial(?:ing)?\s*code|\bisd\b/i.test(placeholder) ||
            /country.*code|dial.*code|isd|intl.*code/i.test(nameAttr) ||
            /country.*code|dial.*code|isd|intl.*code/i.test(idAttr)
        ) {
            const withPlus = !/^\d+$/.test(placeholder) && !/digits\s*only/i.test(placeholder);
            return this.getCountryCode(withPlus);
        }

        // Main Phone Number (never match explicit Country fields)
        if (
            intent === 'phone' ||
            (/phone|mobile|cell|contact\s*(?:number|phone|no|tel)|telephone|tel\b|phno|whatsapp/i.test(cleanLabel) && !/\bcountry\b/i.test(cleanLabel)) ||
            /phone|mobile|cell|contact\s*(?:number|phone)/i.test(placeholder) ||
            inputType === 'tel' ||
            (/phone|mobile|tel\b/i.test(nameAttr) && !/\bcountry\b/i.test(nameAttr)) ||
            (/phone|mobile|tel\b/i.test(idAttr) && !/\bcountry\b/i.test(idAttr))
        ) {
            let ph = p.phone || (this.resumeText.match(/(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/)?.[0] || null);
            if (ph && (fieldData.maxLength === 10 || /10\s*digit/i.test(placeholder) || /10\s*digit/i.test(cleanLabel))) {
                ph = ph.replace(/^\+91[\s-]?|^91[\s-]?|^\+1[\s-]?/, '').replace(/\D/g, '');
            }
            return ph;
        }

        // --- 3. Location & Address ---
        if (/address\s*line\s*2|apartment|apt|suite|unit\b|building|flat/i.test(cleanLabel)) {
            return p.address_line2 || '';
        }
        if (/street\s*address|address\s*line\s*1|address\s*1|residential\s*address|home\s*address|current\s*address|(?:^|\b)address\b/i.test(cleanLabel)) {
            return p.street_address || p.address || p.city || null;
        }
        if (
            intent === 'city' ||
            /(?:^|\b)city\b|current\s*city|residing\s*city|town|present\s*location|current\s*location|your\s*location|where\s*are\s*you\s*(?:currently\s*)?(?:located|based)|residing\s*(?:in|at)|based\s*(?:in|out\s*of)/i.test(cleanLabel) ||
            (/\blocation\b/i.test(cleanLabel) && !/relocat|preferred\s*location|desired\s*location|work\s*location\s*preference/i.test(cleanLabel))
        ) {
            const isExplicitLocationQ = /location/i.test(cleanLabel) && !/\bcity\b/i.test(cleanLabel);
            let cityVal = isExplicitLocationQ
                ? this.getProfileVal(
                    'presentLocation', 'present_location', 'location', 'currentLocation', 'current_location',
                    'Present Location', 'Current Location', 'Location', 'city', 'currentCity', 'current_city', 'Current City'
                )
                : this.getProfileVal(
                    'city', 'currentCity', 'current_city', 'Current City', 'location', 'presentLocation', 'present_location',
                    'currentLocation', 'current_location', 'Present Location', 'Current Location', 'Location'
                );
            if (cityVal) {
                cityVal = String(cityVal).replace(/^(?:technology|engineering|bachelor|master|science|arts|university|college|school|institute)[\s\-_]*/i, '').trim();
            }
            // Extract real city from resume header lines if missing in profile
            if (!cityVal && this.resumeText) {
                const topLines = this.resumeText.split('\n').slice(0, 8).join(' ');
                const cityMatch = topLines.match(/\b(Noida|New Delhi|Delhi|Bengaluru|Bangalore|Mumbai|Hyderabad|Pune|Chennai|Gurugram|Gurgaon|Kolkata|Ahmedabad|San Francisco|New York|Austin|Seattle|Boston|London|Toronto|Dubai)(?:,\s*[A-Za-z\s]+)?\b/i);
                if (cityMatch) cityVal = cityMatch[0].trim();
            }
            if (!cityVal && p.street_address && p.street_address.length <= 60) {
                cityVal = p.street_address.trim();
            }
            const isComboLocationField = Boolean(
                fieldData.isCombobox ||
                fieldData.role === 'combobox' ||
                fieldData.type === 'custom-select' ||
                fieldData.element?.getAttribute?.('role') === 'combobox' ||
                fieldData.element?.getAttribute?.('aria-autocomplete')
            );
            const isLocationQuestion = !isComboLocationField && /location/i.test(cleanLabel) && !/\bcity\b/i.test(cleanLabel);
            if (isLocationQuestion && cityVal && p.country && !cityVal.toLowerCase().includes(p.country.toLowerCase())) {
                return `${cityVal}, ${p.country}`;
            }
            if (isComboLocationField && cityVal && cityVal.includes(',')) {
                return cityVal.split(',')[0].trim();
            }
            return cityVal || null;
        }
        if (/country(?:\s*[\/\-]?\s*region)?|nationality/i.test(cleanLabel)) {
            return this.getProfileVal('country', 'currentCountry', 'Country') || null;
        }
        if (/(?:^|\b)state\b|province|\bregion\b|state\/province/i.test(cleanLabel)) {
            return this.getProfileVal('state', 'province', 'region', 'State') || null;
        }
        if (/postal|zip|pin\s*code|pincode|zipcode/i.test(cleanLabel)) {
            return this.getProfileVal('zip', 'postal_code', 'postalCode', 'pinCode', 'zipCode', 'Postal Code', 'Zip Code') || null;
        }

        const normUrl = (u) => this.normalizeCandidateUrl(u);
        const candidatePool = this.getCandidateLinks();
        const usedSet = (fieldData && fieldData.usedValues instanceof Set)
            ? fieldData.usedValues
            : (fieldData?.context?.usedValues instanceof Set ? fieldData.context.usedValues : new Set());
        const acAttr = String(fieldData.autocomplete || fieldData.element?.getAttribute?.('autocomplete') || '').toLowerCase();
        const combinedLinkCue = `${cleanLabel} ${placeholder} ${nameAttr} ${idAttr}`.toLowerCase();

        // --- 4. Resume & Links ---
        if (/resume|cv|curriculum\s*vitae/i.test(cleanLabel) || /paste.*resume|upload.*resume|host.*resume/i.test(cleanLabel)) {
            return normUrl(this.getProfileVal('resume_url', 'resumeUrl', 'resume_link')) || candidatePool.portfolio || candidatePool.linkedin || candidatePool.github || null;
        }
        if (intent === 'linkedin' || intent === 'linkedin_url' || (/linkedin/i.test(combinedLinkCue) && intent !== 'social_other' && intent !== 'generic_url')) {
            return candidatePool.linkedin || null;
        }
        if (
            intent === 'social_other' ||
            intent === 'social_network' ||
            /other\s*social|social\s*network|social\s*media|social\s*profile|social\s*link/i.test(combinedLinkCue)
        ) {
            return this.resolveSocialOther(usedSet);
        }
        if (intent === 'github' || intent === 'github_url' || /github/i.test(combinedLinkCue)) {
            return candidatePool.github || null;
        }
        if (intent === 'gitlab' || intent === 'gitlab_url' || /gitlab/i.test(combinedLinkCue)) {
            return candidatePool.gitlab || null;
        }
        if (intent === 'twitter' || intent === 'twitter_url' || /twitter|\bx\b.*(?:profile|handle|fka|url)|x\s*\(fka\s*twitter\)/i.test(combinedLinkCue)) {
            return candidatePool.twitter || null;
        }
        if (intent === 'portfolio' || intent === 'portfolio_url' || /portfolio|personal\s*(?:website|site)/i.test(combinedLinkCue)) {
            return candidatePool.portfolio || candidatePool.github || null;
        }
        if (
            intent === 'generic_url' ||
            inputType === 'url' ||
            acAttr === 'url' ||
            /(?:https?:\/\/|www\.)/i.test(placeholder) ||
            (/\b(?:url|website|link)\b/i.test(combinedLinkCue) && !/\bemail\b/i.test(combinedLinkCue))
        ) {
            return this.resolveGenericUrl(usedSet);
        }

        // --- 5. Strict Demographics (use ONLY verified/confirmed values; return null when missing so required asks user & optional skips) ---
        const isExplicitlyGenderLabel = /\bgender\b|\bsex\b/i.test(cleanLabel);
        const isConflictingNoun = /\b(social|network|link|url|location|city|company|title|experience|salary|other\s+(?:social|link|profile|info|detail))\b/i.test(cleanLabel);
        if (isExplicitlyGenderLabel || (intent === 'gender' && !isConflictingNoun)) {
            if (p.user_confirmed === false || p.gender_user_confirmed === false) return null;
            return p.gender || null;
        }

        // Age / Age Range (supports numeric interval matching e.g. age 22 -> "20 - 29")
        if ((intent === 'age' || /\bage\s*(?:range|bracket|group)?\b|\byour\s*age\b|\bhow\s*old\b/i.test(cleanLabel)) && !/18\s*years|legal\s*age|at\s*least\s*18|over\s*18/i.test(cleanLabel)) {
            if (p.user_confirmed === false || p.age_user_confirmed === false) return null;
            const candAge = this.getCandidateAge();
            if (candAge !== null && Array.isArray(fieldData.options) && fieldData.options.length > 0) {
                const bracket = this.matchNumericBracket(fieldData.options, candAge);
                if (bracket !== null) return bracket;
            }
            if (p.age_range) return p.age_range;
            return candAge !== null ? String(candAge) : null;
        }

        if (intent === 'ethnicity' || /\brace\b|\bethnic(?:ity)?\b/i.test(cleanLabel)) {
            if (p.user_confirmed === false || p.ethnicity_user_confirmed === false) return null;
            return p.race_ethnicity || p.ethnicity || null;
        }
        if (intent === 'veteran_status' || /\bveteran\b/i.test(cleanLabel)) {
            if (p.user_confirmed === false || p.veteran_user_confirmed === false) return null;
            return p.veteran_status || null;
        }
        if (intent === 'disability' || /\bdisabilit(?:y|ies)\b/i.test(cleanLabel)) {
            if (p.user_confirmed === false || p.disability_user_confirmed === false) return null;
            return p.disability_status || null;
        }

        // Consent / Privacy / Diversity Disclosures
        if (
            fieldData.fieldKind === 'checkbox_single' ||
            fieldData.type === 'checkbox' ||
            /\b(?:i\s*agree|privacy\s*(?:policy|notice|statement)|applicant\s*privacy|diversity\s*(?:statement|disclosure)|consent|acknowledge)\b/i.test(cleanLabel)
        ) {
            const autoAck = Boolean(
                p.auto_acknowledge_privacy === true ||
                p.autoAcknowledgePrivacy === true ||
                p.auto_acknowledge_disclosures === true ||
                fieldData.context?.autoAcknowledgePrivacy === true ||
                this.settings?.autoAcknowledgeDisclosures === true
            );
            const isPrivacyDropdown = /\b(applicant\s*privacy|privacy\s*policy|privacy\s*notice|data\s*privacy)\b/i.test(cleanLabel) &&
                fieldData.type !== 'checkbox' &&
                fieldData.fieldKind !== 'checkbox_single' &&
                (fieldData.tagName === 'SELECT' || fieldData.role === 'combobox' || fieldData.isCombobox || fieldData.type === 'custom-select' || (Array.isArray(fieldData.options) && fieldData.options.length > 0));
            if (isPrivacyDropdown) {
                if (Array.isArray(fieldData.options) && fieldData.options.length > 0) {
                    const agreeOpt = fieldData.options.find(o => {
                        const t = String(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).trim();
                        return /^(i\s*agree|agree|yes|acknowledge|accepted|accept|i\s*acknowledge)$/i.test(t) || /\b(agree|acknowledge|accept)\b/i.test(t);
                    });
                    if (agreeOpt) return typeof agreeOpt === 'string' ? agreeOpt : (agreeOpt.value || agreeOpt.label || agreeOpt.optionLabel);
                }
                return 'I agree';
            }
            const isDisclosureContext = /\b(i\s*agree|agree|consent|acknowledge|confirm|privacy|diversity|policy|statement|terms)\b/i.test(
                `${cleanLabel} ${fieldData.checkboxLabel || ''} ${fieldData.disclosureText || ''}`
            );
            if (isDisclosureContext) {
                return autoAck ? 'Yes' : null;
            }
        }

        // --- 6. Earliest Start Date & Notice Period Reasoning ---
        const noticeVal = this.getProfileVal('notice_period', 'noticePeriod', 'availability', 'earliestStartDate', 'earliest_start_date', 'Notice Period');
        if (/notice\s*period/i.test(cleanLabel) && inputType !== 'date' && noticeVal) {
            if (fieldData.isNumeric || fieldData.forceNumeric || (fieldData.maxLength > 0 && fieldData.maxLength <= 15)) {
                return this.deriveNumericOrShortFallback(cleanLabel, noticeVal, fieldData);
            }
            return noticeVal;
        }
        if (!/(?:start|end)\s*date\s*(?:month|year)/i.test(cleanLabel) && /earliest\s*(?:start|joining|date|available)|start\s*date|joining\s*date|when\s*can\s*you\s*start|available\s*(?:start\s*)?date|earliest\s*date/i.test(cleanLabel)) {
            if (!noticeVal) return null;
            const isDateField = inputType === 'date' || /yyyy|dd[\/-]mm|mm[\/-]dd|date/i.test(placeholder) || /date/i.test(nameAttr);
            const formatHint = inputType === 'date' ? 'date_input' : (/dd[\/-]mm/i.test(placeholder) ? 'DD/MM/YYYY' : (/mm[\/-]dd/i.test(placeholder) ? 'MM/DD/YYYY' : 'YYYY-MM-DD'));
            if (isDateField || /date/i.test(cleanLabel)) {
                return this.calculateEarliestStartDate(formatHint);
            }
            return this.calculateEarliestStartDate('text');
        }

        // --- 6.5 Screening & Candidate Eligibility ---
        // Referral / Did someone suggest you apply (only return 'N/A' when field explicitly asks for N/A)
        if (/\bsuggest(?:ed)?\s*you\s*apply|\bsomeone.*\bsuggest/i.test(cleanLabel) || /if\s*not.*(?:type|enter|write)?\s*n\/?a/i.test(cleanLabel)) {
            if (p.referrer_name || p.referred_by) return p.referrer_name || p.referred_by;
            if (/if\s*not.*(?:type|enter|write)?\s*n\/?a/i.test(cleanLabel)) return 'N/A';
            return null;
        }
        if (/\breferr(?:ed|al)\b/i.test(cleanLabel)) {
            return p.referrer_name || p.referred_by || null;
        }

        // Essential functions & reasonable accommodation
        if (/essential\s*functions|reasonable\s*accommodation|perform.*(?:essential|duties|functions)/i.test(cleanLabel)) {
            return 'Yes';
        }

        // --- 7. Ex-Employee / Former Employee Reasoning ---
        if (/ex[- ]employee|former\s*employee|previously\s*(?:been\s*)?(?:worked|employed)|ever\s*(?:been\s*)?(?:worked|employed)|previous\s*employment|worked\s*for.*(?:subsidiaries|global|contracting)/i.test(cleanLabel)) {
            let targetComp = fieldData.context?.company || '';
            if (!targetComp) {
                const compMatch = cleanLabel.match(/(?:at|of|for|with)\s+([A-Za-z0-9\s&.,-]+?)(?:\?|$)/i);
                if (compMatch) targetComp = compMatch[1].trim();
            }
            if (!targetComp && typeof window !== 'undefined' && window.location) {
                targetComp = window.location.hostname;
            }
            const worked = this.isCandidateFormerEmployee(targetComp);
            return worked ? 'Yes' : 'No';
        }

        // Follow-up details if yes to former employment
        if (/if\s*yes\s*to\s*above|if\s*applicable.*dates.*position/i.test(cleanLabel)) {
            return 'N/A';
        }

        // --- 8. Work Authorization & Country Eligibility ---
        if (/without\s*(?:required\s*)?sponsorship/i.test(cleanLabel)) {
            return p.work_authorization ? (p.work_authorization === 'Yes' ? 'Yes' : 'No') : null;
        }
        if (/authorized\s*to\s*work|legal.*work|eligib/i.test(cleanLabel)) {
            let targetCountry = '';
            if (/(?:united\s*states|u\.?s\.?a?|america)/i.test(cleanLabel)) {
                targetCountry = 'United States';
            } else {
                const match = cleanLabel.match(/\bin\s+([a-zA-Z\s]+?)(?:\?|\*|$)/i);
                if (match && match[1] && !/^(?:the|an?|any)$/i.test(match[1].trim())) {
                    targetCountry = match[1].trim();
                }
            }
            if (!p.country && !p.work_authorization) return null;
            return this.isEligibleInCountry(targetCountry) ? 'Yes' : 'No';
        }
        if (/require.*(?:any\s*form\s*of\s*)?sponsorship|sponsor.*visa/i.test(cleanLabel)) {
            if (p.require_sponsorship) return p.require_sponsorship;
            if (/india/i.test(String(p.country || '')) || (Array.isArray(fieldData.options) && fieldData.options.length > 0 && p.user_confirmed)) {
                return 'No';
            }
            return null;
        }
        if (/hourly.*(?:compensation|rate|salary|range)|compensation\s*range.*hourly|hourly\s*target/i.test(cleanLabel)) {
            return p.hourly_rate || p.target_hourly || null;
        }

        // --- 9. Professional Experience & Notice Period ---
        if (/current\s*(?:job\s*)?title|current\s*role|job\s*title|designation|current\s*position|present\s*role|position\s*applied/i.test(cleanLabel)) {
            return p.current_title || null;
        }
        if (/current\s*company|current\s*employer|present\s*company|organization|company\s*name|employer/i.test(cleanLabel)) {
            return p.current_company || null;
        }
        if (fieldData.type !== 'textarea' && !/describe|explain|tell\s*(?:us|me)/i.test(cleanLabel)) {
            if (/\b(?:years?\s*(?:of\s*)?(?:work\s*)?experience|total\s*experience|experience\s+in\s+years|how\s*many\s*(?:years|months)|how\s*long\s*(?:have\s*you\s*been|did\s*you|have\s*you\s*worked|coding|programming|developing|working|using)|yoe|overall\s*experience)\b/i.test(cleanLabel)) {
                const yoe = this.extractExperienceNumber(cleanLabel);
                if (yoe !== null && Array.isArray(fieldData.options) && fieldData.options.length > 0) {
                    const bracket = this.matchNumericBracket(fieldData.options, yoe);
                    if (bracket !== null) return bracket;
                }
                return yoe;
            }
        }
        if (/notice\s*period|availability|how\s*soon|joining\s*time/i.test(cleanLabel)) {
            const np = this.getProfileVal('notice_period', 'noticePeriod', 'availability', 'earliestStartDate', 'earliest_start_date', 'Notice Period');
            if (!np) return null;
            if (fieldData.isNumeric || fieldData.forceNumeric || (fieldData.maxLength > 0 && fieldData.maxLength <= 15)) {
                return this.deriveNumericOrShortFallback(cleanLabel, np, fieldData);
            }
            return np;
        }
        if (/current\s*(?:salary|ctc|compensation|pay|package)|\bpresent\s*(?:salary|ctc)\b/i.test(cleanLabel)) {
            if (p.current_salary && /\d/.test(String(p.current_salary))) {
                return this.deriveNumericOrShortFallback(cleanLabel, p.current_salary, { ...fieldData, forceNumeric: true });
            }
            return null;
        }
        if (/salary|compensation|expected\s*(?:pay|ctc)|desired\s*(?:salary|pay)|remuneration|\bctc\b/i.test(cleanLabel)) {
            if (p.expected_salary && /\d/.test(String(p.expected_salary))) {
                return this.deriveNumericOrShortFallback(cleanLabel, p.expected_salary, { ...fieldData, forceNumeric: true });
            }
            return null;
        }

        // --- 10. Skills ---
        if (/skills?|technical\s*skills?|core\s*competenc|technologies|tech\s*stack/i.test(cleanLabel)) {
            return p.skills || null;
        }

        // --- 11. Education (School, Degree, Discipline/Field of Study, Start/End Months & Years, CGPA) ---
        const edu = this.getPrimaryEducation();

        if (/\bstart\s*(?:date\s*)?month\b|\bfrom\s*month\b|\benrollment\s*month\b/i.test(cleanLabel)) {
            return edu.startMonth;
        }
        if (/\bstart\s*(?:date\s*)?year\b|\bfrom\s*year\b|\benrollment\s*year\b/i.test(cleanLabel)) {
            return edu.startYear;
        }
        if (/\bend\s*(?:date\s*)?month\b|\bgraduation\s*month\b|\bcompletion\s*month\b/i.test(cleanLabel)) {
            return edu.endMonth;
        }
        if (/\bend\s*(?:date\s*)?year\b|\bgraduation\s*year\b|\bgrad\s*year\b|\bpassing\s*year\b|\byear\s*of\s*completion\b|\bbatch\b/i.test(cleanLabel)) {
            return edu.endYear;
        }
        if (/\b(cgpa|gpa)\b/i.test(cleanLabel)) {
            return edu.gpa;
        }
        if (/\b(discipline|field\s*of\s*study|branch|speciali[sz]ation|stream|major)\b/i.test(cleanLabel)) {
            return edu.discipline || edu.degree || null;
        }
        if (/degree|education|qualification|highest\s*degree/i.test(cleanLabel)) {
            return edu.degree;
        }
        if (/university|college|school|institution|alma\s*mater/i.test(cleanLabel)) {
            return edu.school;
        }

        // --- 12. Pre-filled Q&A Answers from Profile ---
        if (/about\s*(?:your)?self|introduction|tell\s*(?:me|us)\s*about\s*yourself|bio/i.test(cleanLabel)) {
            return p.answer_about_you || null;
        }
        if (/why\s*(?:this\s*)?company|why\s*(?:do\s*you\s*want\s*to\s*work|us)|interested\s*in\s*(?:this\s*)?(?:field|role)/i.test(cleanLabel)) {
            return p.answer_why_company || p.why_interested || null;
        }
        if (/why\s*should\s*we\s*hire\s*you|what\s*makes\s*you\s*(?:a\s*)?(?:good|great)\s*fit|key\s*strength/i.test(cleanLabel)) {
            return p.answer_hire_you || p.key_strength || null;
        }

        // --- 13. Check Permanently Stored Custom Candidate Details ---
        if (p.customFields && typeof p.customFields === 'object') {
            const normTarget = cleanLabel.replace(/[^a-z0-9]/g, '');
            for (const [k, v] of Object.entries(p.customFields)) {
                if (!v || String(v).trim() === '') continue;
                const normKey = String(k).toLowerCase().replace(/[^a-z0-9]/g, '');
                if (normKey && (normKey === normTarget || (normKey.length >= 6 && normTarget.includes(normKey)) || (normTarget.length >= 6 && normKey.includes(normTarget)))) {
                    return String(v).trim();
                }
            }
        }

        return null;
    }

    /**
     * Select best option from radio / select choices
     */
    async matchOption(fieldDataOrLabel, optionsOrContext, maybeContext) {
        let fieldData = {};
        let options = [];
        let context = {};

        if (typeof fieldDataOrLabel === 'string') {
            fieldData = { label: fieldDataOrLabel };
            options = Array.isArray(optionsOrContext) ? optionsOrContext : [];
            context = maybeContext || {};
        } else {
            fieldData = fieldDataOrLabel || {};
            options = fieldData.options || (Array.isArray(optionsOrContext) ? optionsOrContext : []);
            context = (optionsOrContext && !Array.isArray(optionsOrContext)) ? optionsOrContext : (maybeContext || {});
        }

        if (!options || options.length === 0) return null;
        const label = (fieldData.label || fieldData.name || '').toLowerCase();
        const p = this.profile;

        // 1. Check direct profile value match against option labels/values (with normalization & abbreviation expansion)
        const profileVal = this.getDeterministicValue(label, fieldData.semanticIntent?.intent, Object.assign({}, fieldData, { context }));
        if (profileVal !== null && profileVal !== undefined && String(profileVal).trim() !== '') {
            const pStr = String(profileVal).toLowerCase().trim();
            const expandNorm = (s) => String(s || '').toLowerCase()
                .replace(/[\u2018\u2019]/g, "'")
                .replace(/\s*\([^)]*\)\s*/g, ' ')
                .replace(/\bb\.?\s*tech\b/g, 'bachelor of technology')
                .replace(/\bb\.?\s*e\.?\b/g, 'bachelor of engineering')
                .replace(/\bm\.?\s*tech\b/g, 'master of technology')
                .replace(/\bb\.?\s*s\.?\b|\bbsc\b/g, 'bachelor of science')
                .replace(/\bm\.?\s*s\.?\b|\bmsc\b/g, 'master of science')
                .replace(/\b(bachelor(?:'?s)?(?:\s+degree)?|undergraduate)\b(?!\s+of\b)/g, 'bachelor degree')
                .replace(/\b(master(?:'?s)?(?:\s+degree)?|postgraduate)\b(?!\s+of\b)/g, 'master degree')
                .replace(/\b(ph\.?\s*d\.?|doctorate|doctoral(?:\s+degree)?)\b/g, 'phd')
                .replace(/\b(high\s*school|12th|secondary\s*school|diploma)\b/g, 'high school')
                .replace(/\bai\b/g, 'artificial intelligence')
                .replace(/\bml\b/g, 'machine learning')
                .replace(/\biot\b/g, 'internet of things')
                .replace(/\b(cs|cse)\b/g, 'computer science')
                .replace(/\bu\.?s\.?a?\.?\b|\bunited states of america\b/g, 'united states')
                .replace(/\bu\.?k\.?\b|\bgreat britain\b/g, 'united kingdom')
                .replace(/\bi\s+agree\b|\bi\s+confirm\b/g, 'yes')
                .replace(/\bman\b/g, 'male')
                .replace(/\bwoman\b/g, 'female')
                .replace(/\s+/g, ' ').trim();
            const pNorm = expandNorm(pStr);

            // Try numeric interval / bracket match (e.g. age 22 -> "20 - 29", YOE 2 -> "2-3 years")
            const numericProfileVal = Number(pStr);
            if (Number.isFinite(numericProfileVal)) {
                const bracketMatch = this.matchNumericBracket(options, numericProfileVal);
                if (bracketMatch !== null) return bracketMatch;
            }

            // Try exact match first
            let directOpt = options.find(o => {
                const raw = (typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).toLowerCase().trim();
                const norm = expandNorm(raw);
                return raw === pStr || norm === pNorm;
            });
            // Try word boundary / normalized substring match next (avoiding 'male' inside 'female' or 'man' inside 'woman')
            if (!directOpt && !/^(male|man|m|fe)$/i.test(pStr)) {
                directOpt = options.find(o => {
                    const raw = (typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).toLowerCase().trim();
                    const norm = expandNorm(raw);
                    const words = norm.split(/[\s,()\/_-]+/);
                    return words.includes(pNorm) || (pNorm.length > 3 && (norm.startsWith(pNorm) || norm.includes(pNorm) || pNorm.includes(norm)));
                });
            }
            if (!directOpt && /\b(degree|education|qualification)\b/i.test(label)) {
                if (/^bachelor\b/.test(pNorm)) {
                    directOpt = options.find(o => expandNorm(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')) === 'bachelor degree');
                } else if (/^master\b/.test(pNorm)) {
                    directOpt = options.find(o => expandNorm(typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')) === 'master degree');
                }
            }
            // Domain token overlap fallback (e.g., "artificial intelligence & internet of things" -> "Artificial Intelligence" or "Computer Science")
            if (!directOpt && /\b(discipline|field\s*of\s*study|branch|major|degree|school|university|college)\b/i.test(label)) {
                const stop = new Set(['and', 'of', 'in', 'the', '&', 'or', 'degree']);
                const pTokens = pNorm.split(/[\s,()\/&_-]+/).filter(t => t.length >= 2 && !stop.has(t));
                let bestScore = 0;
                for (const o of options) {
                    const raw = (typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).toLowerCase().trim();
                    const norm = expandNorm(raw);
                    const oTokens = norm.split(/[\s,()\/&_-]+/).filter(t => t.length >= 2 && !stop.has(t));
                    if (oTokens.length === 0) continue;
                    const hits = pTokens.filter(t => oTokens.includes(t) || oTokens.some(ot => ot.startsWith(t) || t.startsWith(ot))).length;
                    let score = hits / Math.max(pTokens.length, oTokens.length);
                    if (hits === 0 && (pNorm.includes('artificial intelligence') || pNorm.includes('data science') || pNorm.includes('information technology')) && norm.includes('computer science')) {
                        score = 0.45;
                    }
                    if (score > bestScore && score >= 0.35) {
                        bestScore = score;
                        directOpt = o;
                    }
                }
            }
            // Short 3-letter month abbreviation fallback (e.g. "Aug" <-> "August")
            if (!directOpt && /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(pNorm)) {
                const pMon = pNorm.slice(0, 3);
                directOpt = options.find(o => {
                    const raw = (typeof o === 'string' ? o : (o.label || o.optionLabel || o.value || '')).toLowerCase().trim();
                    return raw.startsWith(pMon);
                });
            }
            if (directOpt) return typeof directOpt === 'string' ? directOpt : (directOpt.value || directOpt.label || directOpt.optionLabel);
        }

        // 1.5 GitHub / Portfolio / Remote / Relocation / Employment Type options from profile & resume
        if (/github/i.test(label) && (this.getProfileVal('github', 'gitHub', 'githubUrl', 'github_url') || /github\.com\//i.test(this.resumeText || ''))) {
            const yesOpt = options.find(o => /^(yes|true|y)$/i.test(String(o.label || o.optionLabel || o.value || o).trim()));
            if (yesOpt) return typeof yesOpt === 'string' ? yesOpt : (yesOpt.value || yesOpt.label || yesOpt.optionLabel);
        }
        if (/portfolio|personal\s*(?:website|site)/i.test(label) && this.getProfileVal('portfolio', 'website', 'portfolioUrl')) {
            const yesOpt = options.find(o => /^(yes|true|y)$/i.test(String(o.label || o.optionLabel || o.value || o).trim()));
            if (yesOpt) return typeof yesOpt === 'string' ? yesOpt : (yesOpt.value || yesOpt.label || yesOpt.optionLabel);
        }
        if (/relocat/i.test(label) && p.willing_to_relocate) {
            const want = /^no|false/i.test(String(p.willing_to_relocate)) ? 'no' : 'yes';
            const opt = options.find(o => new RegExp(`^${want}$`, 'i').test(String(o.label || o.optionLabel || o.value || o).trim()));
            if (opt) return typeof opt === 'string' ? opt : (opt.value || opt.label || opt.optionLabel);
        }
        if (/employment\s*type|job\s*type|work\s*type|full[- ]?time|part[- ]?time|internship|contract/i.test(label)) {
            const empType = this.getProfileVal('employment_type', 'employmentType', 'job_type', 'jobType', 'work_type', 'workType');
            if (empType) {
                const lowEmp = empType.toLowerCase();
                const empOpt = options.find(o => {
                    const t = String(o.label || o.optionLabel || o.value || o).toLowerCase().trim();
                    return t === lowEmp || t.includes(lowEmp) || lowEmp.includes(t);
                });
                if (empOpt) return typeof empOpt === 'string' ? empOpt : (empOpt.value || empOpt.label || empOpt.optionLabel);
            }
        }

        // 2. Gender Selection (only when profile gender is known)
        if (/\bgender\b|\bsex\b/i.test(label) && p.gender) {
            const userGender = String(p.gender).toLowerCase();
            if (/male|man/i.test(userGender) && !/fe/i.test(userGender)) {
                const maleOpt = options.find(o => {
                    const t = String(o.label || o.value || o).trim().toLowerCase();
                    return /^(male|man|m)$/i.test(t) || (t.includes('male') && !t.includes('female'));
                });
                if (maleOpt) return typeof maleOpt === 'string' ? maleOpt : (maleOpt.value || maleOpt.label);
            } else if (/female|woman/i.test(userGender)) {
                const femOpt = options.find(o => {
                    const t = String(o.label || o.value || o).trim().toLowerCase();
                    return /^(female|woman|f)$/i.test(t) || t.includes('female');
                });
                if (femOpt) return typeof femOpt === 'string' ? femOpt : (femOpt.value || femOpt.label);
            }
        }

        // 3. Country Code Dropdown (only if country_code/phone/country is known)
        if (/country\s*code|dial(?:ing)?\s*code|calling\s*code|phone\s*prefix|\bisd\b/i.test(label)) {
            const dialWithPlus = this.getCountryCode(true);
            const dialDigits = this.getCountryCode(false);
            if (dialWithPlus) {
                const opt = options.find(o => {
                    const text = String(o.label || o.value || o).toLowerCase();
                    return text.includes(dialWithPlus) || text.includes(`+${dialDigits}`) || text.includes(`(${dialDigits})`) || (/india/i.test(p.country || '') && text.includes('india'));
                });
                if (opt) return typeof opt === 'string' ? opt : (opt.value || opt.label);
            }
        }

        // 3.5 Essential Functions & Accommodations
        if (/essential\s*functions|reasonable\s*accommodation|perform.*(?:essential|duties|functions)/i.test(label)) {
            const yesOpt = options.find(o => /^(yes|true|y)$/i.test(String(o.label || o.value || o).trim()));
            if (yesOpt) return typeof yesOpt === 'string' ? yesOpt : (yesOpt.value || yesOpt.label);
        }

        // Referral Question Options
        if (/suggest(?:ed)?\s*you\s*apply|someone.*suggest|referr/i.test(label)) {
            const noOpt = options.find(o => /^(no|false|none|n\/?a)$/i.test(String(o.label || o.value || o).trim()));
            if (noOpt) return typeof noOpt === 'string' ? noOpt : (noOpt.value || noOpt.label);
        }

        // 4. Ex-Employee / Former Employee Options (Answer 'No' unless candidate worked there)
        if (/ex[- ]employee|former\s*employee|previously\s*(?:been\s*)?(?:worked|employed)|ever\s*(?:been\s*)?(?:worked|employed)|previous\s*employment|worked\s*for.*(?:subsidiaries|global|contracting)/i.test(label)) {
            let targetComp = context?.company || '';
            if (!targetComp) {
                const compMatch = label.match(/(?:at|of|for|with)\s+([A-Za-z0-9\s&.,-]+?)(?:\?|$)/i);
                if (compMatch) targetComp = compMatch[1].trim();
            }
            if (!targetComp && typeof window !== 'undefined' && window.location) {
                targetComp = window.location.hostname;
            }
            const worked = this.isCandidateFormerEmployee(targetComp);
            const targetChoice = worked ? 'yes' : 'no';
            const opt = options.find(o => new RegExp(`^${targetChoice}$`, 'i').test(String(o.label || o.value || o).trim()));
            if (opt) return typeof opt === 'string' ? opt : (opt.value || opt.label);
        }

        // 5. Work Authorization & Country Eligibility
        if (/without\s*(?:required\s*)?sponsorship/i.test(label)) {
            const yesOpt = options.find(o => /^(yes|true|y)$/i.test(String(o.label || o.value || o).trim()));
            if (yesOpt) return typeof yesOpt === 'string' ? yesOpt : (yesOpt.value || yesOpt.label);
        }

        if (/(?:authorized|legal.*work|eligib)/i.test(label)) {
            let targetCountry = '';
            if (/(?:united\s*states|u\.?s\.?a?|america)/i.test(label)) {
                targetCountry = 'United States';
            } else {
                const match = label.match(/\bin\s+([a-zA-Z\s]+?)(?:\?|\*|$)/i);
                if (match && match[1] && !/^(?:the|an?|any)$/i.test(match[1].trim())) {
                    targetCountry = match[1].trim();
                }
            }
            const isEligible = this.isEligibleInCountry(targetCountry);
            const choice = isEligible ? 'yes' : 'no';
            const opt = options.find(o => new RegExp(`^(${choice}|true|authorized|eligible)$`, 'i').test(String(o.label || o.value || o).trim()));
            if (opt) return typeof opt === 'string' ? opt : (opt.value || opt.label);
        }

        if (/require.*sponsor|sponsorship/i.test(label)) {
            const noOpt = options.find(o => /^(no|false|not\s*required|no\s*sponsorship)$/i.test(String(o.label || o.value || o).trim()));
            if (noOpt) return typeof noOpt === 'string' ? noOpt : (noOpt.value || noOpt.label);
        }

        // 6. Notice Period & Availability Options
        if (/notice\s*period|availability|start\s*date|earliest\s*date|join(?:ing)?|how\s*soon/i.test(label) && p.notice_period) {
            const userNotice = String(p.notice_period).toLowerCase();
            const opt = options.find(o => {
                const text = String(o.label || o.value || o).toLowerCase();
                if (/immediate|now/i.test(userNotice) && /immediate|now|less\s*than/i.test(text)) return true;
                if (/30\s*day|1\s*month/i.test(userNotice) && (/30\s*day/i.test(text) || /1\s*month/i.test(text))) return true;
                if (/15\s*day|2\s*week/i.test(userNotice) && (/15\s*day/i.test(text) || /2\s*week/i.test(text))) return true;
                if (/60\s*day|2\s*month/i.test(userNotice) && (/60\s*day/i.test(text) || /2\s*month/i.test(text))) return true;
                if (/90\s*day|3\s*month/i.test(userNotice) && (/90\s*day/i.test(text) || /3\s*month/i.test(text))) return true;
                return false;
            });
            if (opt) return typeof opt === 'string' ? opt : (opt.value || opt.label);
        }

        // 7. Strict Demographics: NEVER blindly guess 'Decline to self-identify' when missing; return null so required asks user

        // 8. Check AI Memory for this question
        const memAnswer = this.findInMemory(label);
        if (memAnswer) {
            const mStr = String(memAnswer).toLowerCase().trim();
            const memOpt = options.find(o => {
                const optText = (typeof o === 'string' ? o : (o.label || o.value || '')).toLowerCase().trim();
                return optText === mStr || optText.includes(mStr) || mStr.includes(optText);
            });
            if (memOpt) return typeof memOpt === 'string' ? memOpt : (memOpt.value || memOpt.label);
        }

        return null;
    }

    /**
     * Synthesize a customized, professional answer using LLM
     */
    async synthesizeAnswer(fieldData, context) {
        const question = fieldData.label || fieldData.name || '';
        const jobTitle = context.jobTitle || 'Target Role';
        const company = context.company || 'the company';

        // Only proceed if LLM is actually available with valid configuration
        if (!this.llmClient || (!this.llmClient.geminiApiKey && !this.llmClient.groqApiKey && this.llmClient.provider !== 'window_ai')) {
            return null;
        }

        const systemPrompt = `You are a world-class professional career assistant. 
Generate a compelling, authentic, and concise answer (1-3 sentences) for a job application question.
Write in the first-person ("I"). Do NOT use placeholders, bracketed text, or quotes.
Respect character limits. Only output the exact text to be typed into the field.`;

        const userPrompt = `Job Application Context:
Role: ${jobTitle}
Company: ${company}

Candidate Information:
Name: ${this.profile.full_name || 'Candidate'}
Background: ${this.profile.current_title || 'Software Professional'} with ${this.profile.years_of_experience || 'experience'} in ${this.profile.skills || 'technology'}.
Notice Period: ${this.profile.notice_period || 'Immediately'}
Location: ${this.profile.city || ''}, ${this.profile.country || 'India'}
Resume Highlights: ${this.resumeText ? this.resumeText.slice(0, 1000) : ''}

Application Question:
"${question}"

Generate the direct answer:`;

        try {
            const result = await this.llmClient.complete(systemPrompt, userPrompt);
            if (result && result.trim().length > 0) {
                if (fieldData.maxLength && result.length > fieldData.maxLength) {
                    return result.slice(0, fieldData.maxLength - 3) + '...';
                }
                return result.trim();
            }
        } catch (err) {
            console.warn('[PersonalAgentBrain] LLM completion error:', err);
        }

        return null;
    }

    /**
     * Level 5: Semantic and LLM Profile Understanding
     * Matches any question to candidate's profile keys via semantic dictionary or LLM
     */
    async matchWithSemanticOrLLM(fieldData, cleanLabel, context) {
        const p = this.profile;
        if (!cleanLabel || cleanLabel.trim().length === 0) return null;

        // 1. Semantic Synonym Map (Zero API local fallback)
        const lowerQ = cleanLabel.toLowerCase();
        const isNonPersonNameQ = /\b(college|university|school|institution|company|employer|organization|org|project|manager|referrer|reference|user|file|first|last|middle|nick|preferred)\b/i.test(lowerQ);

        const semanticMap = [
            { keys: ['phone'], synonyms: ['phone', 'mobile', 'cell', 'contact', 'tele', 'call', 'whatsapp', 'reach'] },
            { keys: ['country_code'], synonyms: ['country code', 'dial code', 'calling code', 'phone prefix', 'isd code'] },
            { keys: ['email'], synonyms: ['email', 'mail', 'inbox'] },
            { keys: ['university'], synonyms: ['university', 'college', 'school', 'institution', 'campus'] },
            { keys: ['current_company'], synonyms: ['company', 'employer', 'organization', 'firm', 'workplace'] },
            ...(!isNonPersonNameQ ? [{ keys: ['full_name'], synonyms: ['full name', 'applicant name', 'candidate name', 'who are you', 'full legal name'] }] : []),
            { keys: ['city', 'street_address'], synonyms: ['city', 'location', 'reside', 'live', 'address', 'town', 'where do you live', 'based in', 'currently based'] },
            { keys: ['years_of_experience'], synonyms: ['experience', 'years', 'yoe', 'how long have you worked'] },
            { keys: ['current_title'], synonyms: ['title', 'role', 'designation', 'position', 'profession'] },
            { keys: ['notice_period'], synonyms: ['notice', 'available', 'start date', 'join', 'joining', 'how soon'] },
            { keys: ['expected_salary'], synonyms: ['salary', 'ctc', 'compensation', 'pay', 'remuneration', 'rate', 'budget'] },
            { keys: ['skills'], synonyms: ['skills', 'tools', 'tech', 'technologies', 'stack', 'languages', 'frameworks'] },
            { keys: ['gender'], synonyms: ['gender', 'sex'] },
            { keys: ['degree'], synonyms: ['degree', 'education', 'qualification', 'major', 'study'] },
            { keys: ['resume_url'], synonyms: ['resume', 'cv', 'curriculum vitae', 'profile link'] },
            { keys: ['linkedin'], synonyms: ['linkedin'] },
            { keys: ['github'], synonyms: ['github', 'git', 'repo'] },
            { keys: ['twitter'], synonyms: ['twitter', 'x', 'x.com', 'x profile', 'x (fka twitter)', 'twitter profile'] },
            { keys: ['portfolio'], synonyms: ['portfolio', 'website', 'site', 'blog'] },
            { keys: ['work_authorization'], synonyms: ['authorized', 'legally', 'eligibility', 'eligible'] },
            { keys: ['require_sponsorship'], synonyms: ['sponsorship', 'visa'] }
        ];

        for (const item of semanticMap) {
            for (const syn of item.synonyms) {
                if (new RegExp(`\\b${syn}\\b`, 'i').test(lowerQ)) {
                    for (const k of item.keys) {
                        if (p[k] && String(p[k]).trim() !== '') {
                            return { value: p[k], source: 'local_semantic_map' };
                        }
                    }
                }
            }
        }

        // 2. LLM Reasoning (Google Gemini 1.5 Flash / 2.0 Flash)
        if (this.llmClient && (this.llmClient.geminiApiKey || this.llmClient.groqApiKey || this.llmClient.provider === 'window_ai')) {
            try {
                let optionsPrompt = '';
                if (fieldData.options && fieldData.options.length > 0) {
                    const opts = fieldData.options.map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                    optionsPrompt = `\nOptions to choose from (Your response MUST be an exact match to one of these):\n${JSON.stringify(opts)}`;
                }

                const prompt = `Form Question: "${cleanLabel}"${optionsPrompt}

Candidate Knowledge Base:
- Name: ${p.full_name}
- Email: ${p.email}
- Phone: ${p.phone}
- Country Code: ${this.getCountryCode(true)}
- Location: ${[p.city, p.country].filter(Boolean).join(', ')}
- Current Company: ${p.current_company || 'None'}
- Past Employers / Work History: ${Array.from(this.knownCompanies || []).join(', ') || p.current_company || 'None'}
- Job Title: ${p.current_title || ''}
- Total Experience: ${p.years_of_experience || ''}
- Notice Period: ${p.notice_period || ''}
- Earliest Joining Date: ${p.notice_period ? this.calculateEarliestStartDate('YYYY-MM-DD') : ''}
- Gender: ${p.gender || 'Unknown'}
- Work Authorization: ${p.work_authorization || 'Unknown'}
- Target Company Applying To: ${context?.company || 'Unknown'}

Reasoning Rules:
1. If the question asks if the candidate is an ex-employee / former employee / previously worked for ${context?.company || 'this company'}, and the company is NOT in Past Employers, answer "No".
2. Answer ONLY from explicit candidate facts above. If the answer is unknown or not stated, reply UNKNOWN.
3. If options are listed above, pick the single option that matches best (or UNKNOWN) and return ONLY that option string.
4. For open-ended behavioral questions, write a concise 1-2 sentence factual first-person response; for single-line factual questions, reply ONLY with the direct fact or UNKNOWN.`;

                const res = await this.llmClient.complete(
                    'You are an intelligent form reasoning agent. Output ONLY the raw answer string with no quotes, markdown, or explanations.',
                    prompt
                );
                if (res && res.trim() && !res.includes('UNKNOWN') && res.trim().length > 0) {
                    return { value: res.trim(), source: 'llm_semantic_understanding' };
                }
            } catch (err) {
                console.warn('[PersonalAgentBrain] LLM semantic error:', err);
            }
        }

        return null;
    }

    isComplexQuestion(label) {
        return /why|describe|explain|tell\s*us|summary|cover\s*letter|project|challenge|interest|experience/i.test(label);
    }

    /**
     * Look up previous answers in memory, protected against generic boilerplate false positives
     */
    findInMemory(rawLabel) {
        if (!this.aiMemory || !this.aiMemory.length) return null;
        const cleanQ = this.cleanQuestionLabel(rawLabel).toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
        if (!cleanQ || cleanQ.length < 3) return null;

        const stopWords = new Set([
            'what', 'is', 'your', 'the', 'for', 'you', 'are', 'in', 'to', 'of', 'and', 'a', 'an',
            'please', 'enter', 'below', 'above', 'here', 'provide', 'give', 'indicate', 'type',
            'text', 'single', 'line', 'answer', 'required', 'question'
        ]);
        const contentWords = cleanQ.split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));
        if (contentWords.length === 0) return null;

        // 1. Exact cleaned match
        for (const item of this.aiMemory) {
            if (!item || !item.answer) continue;
            const itemClean = this.cleanQuestionLabel(item.question || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
            if (!itemClean || itemClean.length < 3) continue;
            if (itemClean === cleanQ) {
                return item.answer;
            }
        }

        // 2. High-confidence word-boundary Jaccard match (>= 0.85 similarity, never substring-matching short words)
        if (contentWords.length >= 2) {
            const querySet = new Set(contentWords);
            for (const item of this.aiMemory) {
                if (!item || !item.answer) continue;
                const itemClean = this.cleanQuestionLabel(item.question || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
                const itemWords = itemClean.split(/\s+/).filter(w => w.length > 2 && !stopWords.has(w));
                if (itemWords.length === 0) continue;
                const itemSet = new Set(itemWords);
                const common = [...querySet].filter(w => itemSet.has(w)).length;
                const jaccard = common / Math.max(querySet.size, itemSet.size);
                if (jaccard >= 0.85) {
                    return item.answer;
                }
            }
        }

        return null;
    }

    /**
     * Map question text and field attributes to structured profile keys (both snake_case and camelCase)
     */
    extractSemanticProfileUpdates(question, answer, fieldData = {}) {
        if (!question || !answer) return {};
        const q = String(question).toLowerCase();
        const normAns = String(answer).trim();
        const updates = {};

        // 1. Names & Identity
        if (/first\s*name|given\s*name/i.test(q)) {
            updates.first_name = normAns;
            updates.firstName = normAns;
        } else if (/last\s*name|family\s*name|surname/i.test(q)) {
            updates.last_name = normAns;
            updates.lastName = normAns;
        } else if (/full\s*name|candidate\s*name|applicant\s*name|^name\b/i.test(q) && !/company|school|university|degree|middle/i.test(q)) {
            updates.full_name = normAns;
            const parts = normAns.split(/\s+/);
            if (parts.length > 1) {
                updates.first_name = parts[0];
                updates.firstName = parts[0];
                updates.last_name = parts.slice(1).join(' ');
                updates.lastName = parts.slice(1).join(' ');
            }
        }

        // 2. Contact Information
        if (/email/i.test(q) || fieldData.type === 'email') {
            updates.email = normAns;
        } else if (/phone|mobile|cell|contact\s*number|telephone/i.test(q) || fieldData.type === 'tel') {
            updates.phone = normAns;
        }

        // 3. Address & Location
        if (/\b(?:city|present\s*location|current\s*location|your\s*location)\b/i.test(q) || (/\blocation\b/i.test(q) && !/relocat|preferred/i.test(q))) {
            updates.city = normAns;
            if (/\blocation\b/i.test(q)) {
                updates.location = normAns;
            }
        } else if (/\bstate\b|province|region/i.test(q)) {
            updates.state = normAns;
        } else if (/\bcountry\b/i.test(q) && !/\b(code|dial(?:ing)?|prefix|isd|calling)\b/i.test(q)) {
            updates.country = normAns;
        } else if (/zip|postal\s*code|pin\s*code/i.test(q)) {
            updates.zip = normAns;
            updates.pinCode = normAns;
        } else if (/street|address\s*line|current\s*address/i.test(q)) {
            updates.street_address = normAns;
            updates.address = normAns;
        }

        // 4. Online Presence & Portfolios
        if (/linkedin/i.test(q)) {
            updates.linkedin = normAns;
            updates.linkedIn = normAns;
        } else if (/github/i.test(q)) {
            updates.github = normAns;
        } else if (/portfolio|personal\s*website/i.test(q)) {
            updates.portfolio = normAns;
            updates.personalWebsite = normAns;
        } else if (/\btwi?tter\b|x\s*\(fka|\bx\s*profile\b|\bx\s*handle\b/i.test(q)) {
            updates.twitter = normAns;
        } else if (/other\s*social|social\s*network|social\s*media|social\s*profile|social\s*link/i.test(q)) {
            if (/github\.com/i.test(normAns)) updates.github = normAns;
            else if (/(?:twitter|x)\.com|^@/i.test(normAns)) updates.twitter = normAns;
            else if (/linkedin\.com/i.test(normAns)) { updates.linkedin = normAns; updates.linkedIn = normAns; }
            else { updates.portfolio = normAns; updates.personalWebsite = normAns; }
        } else if (/website/i.test(q) && !updates.portfolio) {
            updates.portfolio = normAns;
            updates.personalWebsite = normAns;
        } else if (/resume|cv/i.test(q) && /(link|url)/i.test(q)) {
            updates.resume_url = normAns;
        }

        // 5. Employment, Experience & Compensation
        if (/current\s*(?:job\s*)?title|current\s*role/i.test(q)) {
            updates.current_title = normAns;
        } else if (/current\s*company|current\s*employer/i.test(q)) {
            updates.current_company = normAns;
            updates.currentCompany = normAns;
        } else if (/years\s*(?:of\s*)?experience|experience\s*level/i.test(q)) {
            updates.years_of_experience = normAns;
            updates.yearsExperience = normAns;
        } else if (/notice\s*period|availability|how\s*soon/i.test(q)) {
            updates.notice_period = normAns;
            updates.noticePeriod = normAns;
        } else if (/hourly\s*(?:rate|compensation|pay)/i.test(q)) {
            updates.hourly_rate = normAns;
            updates.hourlyRate = normAns;
        } else if (/current\s*(?:salary|ctc|compensation|pay|package)|\bpresent\s*(?:salary|ctc)/i.test(q)) {
            updates.current_salary = normAns;
            updates.currentSalary = normAns;
            updates.currentCTC = normAns;
        } else if (/expected\s*(?:salary|ctc|compensation|pay)|desired\s*(?:salary|ctc|compensation)|salary|compensation|\bctc\b/i.test(q)) {
            updates.expected_salary = normAns;
            updates.expectedSalary = normAns;
            updates.salary = normAns;
        }

        // 6. Education
        if (/degree|highest\s*education|qualification/i.test(q)) {
            updates.degree = normAns;
        } else if (/\b(branch|major|speciali[sz]ation)\b/i.test(q)) {
            updates.branch = normAns;
            updates.major = normAns;
        } else if (/university|college|institution|school/i.test(q)) {
            updates.university = normAns;
        } else if (/graduation\s*year|grad\s*year|year\s*of\s*passing/i.test(q)) {
            updates.graduation_year = normAns;
        } else if (/\b(?:c)?gpa\b|grade/i.test(q)) {
            updates.gpa = normAns;
        }

        // 7. Work Authorization & Legal
        if (/authorized\s*to\s*work|legal.*work|eligib/i.test(q)) {
            updates.work_authorization = normAns;
            updates.workAuthorization = normAns;
        } else if (/require\s*sponsorship|visa\s*sponsorship/i.test(q)) {
            updates.require_sponsorship = normAns;
            updates.sponsorshipRequired = /yes|true|require/i.test(normAns);
        } else if (/relocat/i.test(q)) {
            updates.willing_to_relocate = normAns;
        }

        // 8. Demographics & EEO
        if (/gender/i.test(q)) {
            updates.gender = normAns;
        } else if (/\bage\s*(?:range|bracket|group)?\b|\byour\s*age\b/i.test(q) && !/18\s*years|legal\s*age/i.test(q)) {
            if (/^\d{1,3}$/.test(normAns)) {
                updates.age = normAns;
            } else {
                updates.age_range = normAns;
                updates.ageRange = normAns;
            }
        } else if (/race|ethnicity/i.test(q)) {
            updates.race_ethnicity = normAns;
            updates.ethnicity = normAns;
        } else if (/veteran/i.test(q)) {
            updates.veteran_status = normAns;
        } else if (/disability/i.test(q)) {
            updates.disability_status = normAns;
        }

        // 9. Narrative Answers
        if (/tell\s*(?:me|us)\s*about\s*yourself|summary|bio|introduction/i.test(q)) {
            updates.answer_about_you = normAns;
            updates.aboutYou = normAns;
            updates.summary = normAns;
        } else if (/why\s*(?:do\s*you\s*want\s*to\s*work|join|interested\s*in)/i.test(q)) {
            updates.answer_why_company = normAns;
            updates.why_interested = normAns;
        } else if (/why\s*should\s*we\s*hire\s*you|key\s*strength/i.test(q)) {
            updates.answer_hire_you = normAns;
            updates.key_strength = normAns;
        }

        // 10. Custom / Any Newly Discovered Candidate Detail (stored permanently & shown in Profile)
        const cleanDisplayKey = this.cleanQuestionLabel(question).replace(/[\*:]+/g, '').trim();
        if (
            Object.keys(updates).length === 0 &&
            cleanDisplayKey.length >= 2 &&
            cleanDisplayKey.length <= 85 &&
            normAns.length > 0 &&
            normAns.length <= 200
        ) {
            updates.customFields = { [cleanDisplayKey]: normAns };
        }

        return updates;
    }

    /**
     * Store question-answer pairs and optionally persist structured profile attributes in storage.
     * Supports options = { sessionOnly: boolean, userConfirmed: boolean }.
     */
    saveToMemory(question, answer, fieldData = {}, options = {}) {
        if (!question || !answer) return;
        // Guard against synthetic/untrusted DOM reverse-sync events
        if (options && options.fromDomEvent && (!options.event || options.event.isTrusted !== true)) {
            return;
        }
        const cleanQ = this.cleanQuestionLabel(question);
        const normAns = String(answer).trim();
        if (!this.isValidAnswerForField(normAns, cleanQ || question, fieldData)) {
            return;
        }

        // Always update in-memory session cache for current page/application continuity
        this.answerCache.set(cleanQ.toLowerCase().trim(), normAns);
        if (question) this.answerCache.set(question.toLowerCase().trim(), normAns);

        // If company/role-specific or explicitly session-scoped, do NOT persist permanently across applications
        if (options && options.sessionOnly) {
            return;
        }

        // Check if question already exists in memory; update or push
        const existingIdx = this.aiMemory.findIndex(item => {
            if (!item) return false;
            const itemQ = this.cleanQuestionLabel(item.question || '');
            return itemQ.toLowerCase() === cleanQ.toLowerCase();
        });

        const entry = {
            question: cleanQ,
            rawQuestion: question,
            answer: normAns,
            user_confirmed: Boolean(options?.userConfirmed),
            timestamp: Date.now()
        };

        if (existingIdx >= 0) {
            this.aiMemory[existingIdx] = entry;
        } else {
            this.aiMemory.push(entry);
        }

        // Extract semantic key-value profile updates (strictly validated before saving onto profile)
        const rawUpdates = this.extractSemanticProfileUpdates(cleanQ || question, normAns, fieldData);
        const scannerHelpersSave = getUniversalScannerHelpers();
        const updates = {};
        for (const [k, v] of Object.entries(rawUpdates)) {
            if (k === 'customFields') {
                updates.customFields = v;
                continue;
            }
            if (!scannerHelpersSave || typeof scannerHelpersSave.validateFieldValue !== 'function' ||
                scannerHelpersSave.validateFieldValue(k, v, { country: rawUpdates.country || this.profile?.country })) {
                updates[k] = v;
            }
        }
        if (options && options.userConfirmed) {
            if (updates.country) updates.country_user_confirmed = true;
            if (updates.gender) updates.gender_user_confirmed = true;
            if (updates.age || updates.age_range) updates.age_user_confirmed = true;
            if (updates.race_ethnicity || updates.ethnicity) updates.ethnicity_user_confirmed = true;
            if (updates.veteran_status) updates.veteran_user_confirmed = true;
            if (updates.disability_status) updates.disability_user_confirmed = true;
            if (Object.keys(updates).length > 0) updates.user_confirmed = true;
        }
        if (Object.keys(updates).length > 0) {
            const mergedCustom = Object.assign({}, this.profile.customFields || {}, updates.customFields || {});
            Object.assign(this.profile, updates);
            if (Object.keys(mergedCustom).length > 0) {
                this.profile.customFields = mergedCustom;
            }
            console.log(`[PersonalAgentBrain] 💾 Learned structured attributes from user:`, updates);
        }

        // Continuously update User Context Graph
        if (this.contextGraphEngine) {
            this.contextGraphEngine.recordQA(cleanQ || question, normAns, fieldData?.intent || fieldData?.semanticIntent?.intent, {
                fieldId: fieldData?.id,
                source: options?.userConfirmed ? 'user_confirmed' : 'user_learning'
            });
        }

        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(['userProfile', 'autofillProfile', 'profile', 'qa_cache'], (res) => {
                const mergeProfileTarget = (base) => {
                    const out = Object.assign({}, base || {}, updates);
                    if (updates.customFields || base?.customFields) {
                        out.customFields = Object.assign({}, base?.customFields || {}, updates.customFields || {});
                    }
                    return out;
                };
                const userProf = mergeProfileTarget(res.userProfile);
                const autofillProf = mergeProfileTarget(res.autofillProfile);
                const plainProf = mergeProfileTarget(res.profile);
                const qaCache = Object.assign({}, res.qa_cache || {});
                qaCache[cleanQ.toLowerCase().trim()] = normAns;
                if (question && question.toLowerCase().trim() !== cleanQ.toLowerCase().trim()) {
                    qaCache[question.toLowerCase().trim()] = normAns;
                }

                chrome.storage.local.set({
                    ai_memory: this.aiMemory,
                    aiAnswers: this.aiMemory,
                    aiAnswerMemory: this.aiMemory,
                    qa_cache: qaCache,
                    userProfile: userProf,
                    autofillProfile: autofillProf,
                    profile: plainProf
                }, () => {
                    console.log(`[PersonalAgentBrain] ✅ Permanently persisted Q&A, cache (${Object.keys(qaCache).length} items), and profile updates to storage.`);
                });
            });

            if (chrome.storage.sync) {
                chrome.storage.sync.get(['userProfile', 'autofillProfile'], (res) => {
                    if (!chrome.runtime || !chrome.runtime.lastError) {
                        const mergeSync = (base) => {
                            const out = Object.assign({}, base || {}, updates);
                            if (updates.customFields || base?.customFields) {
                                out.customFields = Object.assign({}, base?.customFields || {}, updates.customFields || {});
                            }
                            return out;
                        };
                        chrome.storage.sync.set({
                            userProfile: mergeSync(res?.userProfile),
                            autofillProfile: mergeSync(res?.autofillProfile)
                        });
                    }
                });
            }

            // Sync to backend database if user is logged in
            if (this.authToken && typeof DataSyncManager !== 'undefined' && typeof DataSyncManager.syncSaveAnswer === 'function') {
                DataSyncManager.syncSaveAnswer(this.authToken, {
                    question_type: cleanQ.slice(0, 50),
                    context: { question: cleanQ },
                    response_content: normAns
                }).catch(err => console.warn('[PersonalAgentBrain] Backend sync answer failed:', err));
            }
        }
    }

    /**
     * Record a completed application form snapshot into the User Context Graph
     */
    async recordFormApplication(formRecord) {
        if (this.contextGraphEngine) {
            return await this.contextGraphEngine.recordFormSubmission(formRecord);
        }
        return null;
    }

    /**
     * Hybrid @eN Snapshot Batched Mapping:
     * 1. Runs Deterministic Fast-Path first across high-confidence profile & evidence rules
     * 2. Sends ONLY remaining unresolved @eN nodes in one batched JSON LLM call (strict UNKNOWN rule)
     * 3. Re-validates every value via isValidAnswerForField() + usedValues deduplication
     */
    async resolveSnapshotBatch(snapshot, context = {}) {
        if (!this.isInitialized) await this.init();

        const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
        const usedValues = context.usedValues instanceof Set ? context.usedValues : new Set();

        // Seed usedValues with any already-filled values present in snapshot nodes
        for (const n of nodes) {
            if (n?.role === 'button') continue;
            const cur = String(n?.state?.value ?? '').trim();
            if (cur && n?.role !== 'checkbox' && n?.role !== 'switch') {
                usedValues.add(cur.toLowerCase());
            }
        }

        const ClassifierCls = getFieldClassifierClass();
        const classifier = ClassifierCls ? new ClassifierCls() : null;

        const actionForNode = (node) => {
            if (node.role === 'radiogroup' || node.role === 'checkbox' || node.role === 'switch') return 'select_choice';
            if (node.role === 'combobox' || node.isCombobox || node.tagName === 'SELECT') return 'select_combobox';
            return 'fill_text';
        };

        const actionByRef = new Map();
        const unresolvedNodes = [];
        let fastPathCount = 0;

        // Pass 1: Deterministic Fast-Path + Local Verified Evidence first
        for (const node of nodes) {
            if (!node || node.role === 'button') continue;
            const label = node.accessibleName || node.label || node.name || '';
            const cleanLabel = this.cleanQuestionLabel(label) || label;

            let semanticIntent = node.semanticIntent || null;
            if (!semanticIntent && classifier) {
                semanticIntent = classifier.classify({
                    label,
                    placeholder: node.placeholder || '',
                    ariaLabel: node.ariaLabel || '',
                    autocomplete: node.autocomplete || '',
                    type: node.inputType || node.type || 'text',
                    name: node.domName || node.name || '',
                    id: node.id || ''
                });
            }
            const intent = (semanticIntent && semanticIntent.intent && semanticIntent.intent !== 'unknown')
                ? semanticIntent.intent
                : (node.intent || 'unknown');
            const questionKind = this.classifyQuestionKind(cleanLabel, { ...node, semanticIntent, intent });
            const enrichedField = { ...node, semanticIntent, intent, questionKind, usedValues };
            const isUrlNode = this._isUrlLikeField(cleanLabel, intent, enrichedField);

            const validateCandidate = (candVal) => {
                if (candVal === null || candVal === undefined || String(candVal).trim() === '') return null;
                let preNormalized = candVal;
                if (isUrlNode) {
                    const normUrl = this.normalizeCandidateUrl(String(candVal));
                    if (!normUrl) return null;
                    preNormalized = normUrl;
                }
                const constrained = this.applyFieldConstraints(preNormalized, cleanLabel, enrichedField);
                if (constrained === null || constrained === undefined || String(constrained).trim() === '') return null;
                if (!this.isValidAnswerForField(constrained, cleanLabel, enrichedField)) return null;
                return String(constrained).trim();
            };

            let matchedVal = null;
            let source = null;
            let conf = 0;

            const optTexts = Array.isArray(node.options)
                ? node.options.map(o => typeof o === 'string' ? o : (o.label || o.value || '')).filter(Boolean)
                : [];
            const isRadioOrSelect = node.role === 'radiogroup' || node.isChoiceGroup || node.tagName === 'SELECT';
            const matchesOptionExact = (v) => v && optTexts.some(o => o.trim().toLowerCase() === String(v).trim().toLowerCase());

            const detVal = this.getDeterministicValue(label, intent, { ...enrichedField, context });
            const validDet = validateCandidate(detVal);
            if (validDet !== null && (!isRadioOrSelect || optTexts.length === 0 || matchesOptionExact(validDet))) {
                matchedVal = validDet;
                source = 'deterministic_profile';
                conf = 0.95;
            } else if (questionKind === 'FACTUAL_PROFILE' && (!isRadioOrSelect || optTexts.length === 0)) {
                const syn = validateCandidate(this.matchSemanticSynonym(cleanLabel, enrichedField, usedValues));
                if (syn !== null) {
                    matchedVal = syn;
                    source = 'local_semantic_map';
                    conf = 0.88;
                }
            }

            if (matchedVal === null && optTexts.length > 0) {
                const optVal = validateCandidate(await this.matchOption(enrichedField, { ...context, usedValues }));
                if (optVal !== null) {
                    matchedVal = optVal;
                    source = 'option_matcher';
                    conf = 0.88;
                }
            }

            if (matchedVal === null && questionKind === 'FACTUAL_PROFILE' && isRadioOrSelect && optTexts.length > 0) {
                const syn = validateCandidate(this.matchSemanticSynonym(cleanLabel, enrichedField, usedValues));
                if (syn !== null && matchesOptionExact(syn)) {
                    matchedVal = syn;
                    source = 'local_semantic_map';
                    conf = 0.88;
                }
            }

            const cacheKey = cleanLabel.toLowerCase().trim();
            if (matchedVal === null && cacheKey && this.answerCache.has(cacheKey)) {
                const validCache = validateCandidate(this.answerCache.get(cacheKey));
                if (validCache !== null) {
                    matchedVal = validCache;
                    source = 'local_qa_cache';
                    conf = 0.90;
                } else {
                    this.purgeInvalidCachedAnswer(label, cleanLabel);
                }
            }

            if (matchedVal === null) {
                const mem = validateCandidate(this.findInMemory(cleanLabel));
                if (mem !== null) {
                    matchedVal = mem;
                    source = 'ai_memory';
                    conf = 0.85;
                }
            }

            if (matchedVal === null && questionKind !== 'BEHAVIORAL_ESSAY') {
                const fact = validateCandidate(this.extractStrictResumeFact(cleanLabel, enrichedField));
                if (fact !== null) {
                    matchedVal = fact;
                    source = 'resume_fact';
                    conf = 0.85;
                }
            }

            if (matchedVal !== null && conf >= 0.75) {
                usedValues.add(matchedVal.toLowerCase());
                fastPathCount++;
                actionByRef.set(node.refId, {
                    ref: node.refId,
                    uid: node.uid,
                    action: actionForNode(node),
                    intent,
                    value: matchedVal,
                    confidence: conf,
                    source,
                    required: Boolean(node.required),
                    descriptor: { ...enrichedField, semanticIntent }
                });
            } else {
                unresolvedNodes.push({ node, cleanLabel, intent, questionKind, enrichedField, semanticIntent });
            }
        }

        // Pass 2: Single Batched LLM Mapping Call for Remaining Unresolved @eN Refs
        let llmBatchCount = 0;
        const llmReady = Boolean(
            this.llmClient && (
                this.llmClient.cfWorkerUrl ||
                (this.llmClient.cfAccountId && this.llmClient.cfApiToken) ||
                this.llmClient.geminiApiKey ||
                this.llmClient.groqApiKey ||
                this.llmClient.provider === 'window_ai'
            )
        );

        if (unresolvedNodes.length > 0 && !(context && context.strictInstantOnly) && llmReady) {
            try {
                const p = this.profile || {};
                const lines = unresolvedNodes.map(({ node }) => {
                    const flags = [];
                    if (node.required || node.state?.required) flags.push('required');
                    if (node.role === 'combobox' || node.isCombobox) flags.push(`expanded=${Boolean(node.state?.expanded)}`);
                    const flagStr = flags.length ? ` (${flags.join(', ')})` : '';
                    let optStr = '';
                    if (Array.isArray(node.options) && node.options.length > 0) {
                        const opts = node.options.slice(0, 12).map(o => typeof o === 'string' ? o : (o.label || o.value)).filter(Boolean);
                        if (opts.length > 0) optStr = ` options=${JSON.stringify(opts)}`;
                    }
                    return `[${node.refId}] ${node.role} "${(node.accessibleName || node.label || '').replace(/"/g, '\\"')}"${flagStr}${optStr}`;
                }).join('\n');

                const safeProfileSummary = {
                    full_name: p.full_name || p.name || '',
                    first_name: p.first_name || p.firstName || '',
                    last_name: p.last_name || p.lastName || '',
                    email: p.email || '',
                    phone: p.phone || '',
                    country: p.country || '',
                    state: p.state || '',
                    city: p.city || p.location || '',
                    current_title: p.current_title || '',
                    current_company: p.current_company || '',
                    years_of_experience: p.years_of_experience || '',
                    notice_period: p.notice_period || '',
                    expected_salary: p.expected_salary || '',
                    age: p.age || '',
                    gender: p.gender_user_confirmed ? p.gender : '',
                    linkedin: p.linkedin || '',
                    github: p.github || '',
                    twitter: p.twitter || '',
                    portfolio: p.portfolio || '',
                    skills: Array.isArray(this.resumeData?.skills) ? this.resumeData.skills.slice(0, 15) : (p.skills || ''),
                    education: this.resumeData?.education || [],
                    customFields: p.customFields || {}
                };

                const sysPrompt = `You map unresolved form controls [@eN] to verified candidate facts.
STRICT RULES:
1. Return ONLY strict JSON: {"actions":[{"ref":"e1","action":"fill_text|select_combobox|select_choice|ask_user|skip","intent":"...","value":"..."|null,"confidence":0.95}]}.
2. NEVER guess, extrapolate, or fabricate missing factual values. If the exact fact is NOT in Candidate Data or Resume, return "value": null, "confidence": 0.0, and "action": "ask_user" (if marked (required)) or "skip" (if optional).
3. For options=[...] choose an exact string from options (including numeric range brackets such as age=22 matching "20 - 29").
4. Never return narrative sentences for short factual inputs.`;

                const userPrompt = `Target Role: ${context.jobTitle || ''} at ${context.company || ''}\n\nUnresolved Controls:\n${lines}\n\nVerified Candidate Data:\n${JSON.stringify(safeProfileSummary)}`;

                const rawJson = await this.llmClient.complete(sysPrompt, userPrompt);
                if (rawJson) {
                    const stripped = String(rawJson).replace(/```json|```/gi, '').trim();
                    const objMatch = stripped.match(/\{[\s\S]*\}/);
                    const parsed = objMatch ? JSON.parse(objMatch[0]) : JSON.parse(stripped);
                    const items = Array.isArray(parsed?.actions) ? parsed.actions : [];
                    const unresolvedByRef = new Map(unresolvedNodes.map(u => [u.node.refId, u]));

                    for (const act of items) {
                        const refId = String(act?.ref || '').replace(/^@/, '').trim();
                        const meta = unresolvedByRef.get(refId);
                        if (!meta) continue;

                        const { node, cleanLabel, questionKind, enrichedField } = meta;
                        const confScore = typeof act.confidence === 'number' ? act.confidence : 0;
                        const candVal = (act.value !== null && act.value !== undefined) ? String(act.value).trim() : '';

                        if (candVal && !/^unknown$/i.test(candVal) && confScore >= 0.75) {
                            const constrained = this.applyFieldConstraints(candVal, cleanLabel, enrichedField);
                            const checkField = { ...enrichedField, intent: act.intent || meta.intent, usedValues };
                            if (constrained && this.isValidAnswerForField(constrained, cleanLabel, checkField)) {
                                usedValues.add(String(constrained).trim().toLowerCase());
                                llmBatchCount++;
                                actionByRef.set(refId, {
                                    ref: refId,
                                    uid: node.uid,
                                    action: ['fill_text', 'select_combobox', 'select_choice'].includes(act.action) ? act.action : actionForNode(node),
                                    intent: act.intent || meta.intent,
                                    value: String(constrained).trim(),
                                    confidence: confScore,
                                    source: 'llm_batched_snapshot',
                                    required: Boolean(node.required),
                                    descriptor: checkField
                                });
                                continue;
                            }
                        }

                        const isRadioMeta = (node.role === 'radiogroup' || node.type === 'radio' || node.fieldKind === 'radio_group' || node.fieldKind === 'yes_no');
                        // Failed validation / low confidence / null / UNKNOWN -> non-blocking skip on radio groups, ask_user only for required non-radio inputs
                        actionByRef.set(refId, {
                            ref: refId,
                            uid: node.uid,
                            action: (!isRadioMeta && node.required) ? 'ask_user' : 'skip',
                            reason: 'no_profile_evidence',
                            intent: act.intent || meta.intent,
                            value: null,
                            confidence: 0,
                            source: 'missing_evidence',
                            required: Boolean(node.required),
                            descriptor: enrichedField
                        });
                    }
                }
            } catch (err) {
                console.warn('[PersonalAgentBrain] ⚠️ Batched snapshot mapping error, falling back to safe per-field checks:', err.message);
            }
        }

        // Pass 3: Fallback for anything still unmapped (BEHAVIORAL_ESSAY synthesizer or safe ask_user/skip)
        for (const item of unresolvedNodes) {
            const { node, cleanLabel, intent, questionKind, enrichedField } = item;
            if (actionByRef.has(node.refId)) continue;

            if (questionKind === 'BEHAVIORAL_ESSAY' && !(context && context.strictInstantOnly)) {
                const essayRes = await this.generateCandidateAnswer(enrichedField, cleanLabel, { ...context, usedValues });
                if (essayRes && essayRes.value && this.isValidAnswerForField(essayRes.value, cleanLabel, enrichedField)) {
                    usedValues.add(String(essayRes.value).trim().toLowerCase());
                    actionByRef.set(node.refId, {
                        ref: node.refId,
                        uid: node.uid,
                        action: actionForNode(node),
                        intent,
                        value: String(essayRes.value).trim(),
                        confidence: essayRes.confidence || 0.85,
                        source: essayRes.source || 'behavioral_essay',
                        required: Boolean(node.required),
                        descriptor: enrichedField
                    });
                    continue;
                }
            }

            const isRadioNode = (node.role === 'radiogroup' || node.type === 'radio' || node.fieldKind === 'radio_group' || node.fieldKind === 'yes_no');
            actionByRef.set(node.refId, {
                ref: node.refId,
                uid: node.uid,
                action: (!isRadioNode && node.required) ? 'ask_user' : 'skip',
                reason: 'no_profile_evidence',
                intent,
                value: null,
                confidence: 0,
                source: 'missing_evidence',
                required: Boolean(node.required),
                descriptor: enrichedField
            });
        }

        const orderedActions = [];
        for (const node of nodes) {
            if (actionByRef.has(node.refId)) {
                orderedActions.push(actionByRef.get(node.refId));
            }
        }

        return { actions: orderedActions, fastPathCount, llmBatchCount, usedValues };
    }
}

// Export to window
if (typeof window !== 'undefined') {
    window.PersonalAgentBrain = PersonalAgentBrain;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports = PersonalAgentBrain;
}
