/**
 * Clerk JWT + Neon Postgres Data API (PostgREST) Sync Client
 *
 * Designed for non-blocking extension execution:
 * - Side panel paints immediately from cached `chrome.storage.local` before calling `pullLatestFromNeon()`.
 * - Attaches `Authorization: Bearer <clerkNeonJwt>` and `Prefer: resolution=merge-duplicates,return=representation`.
 * - Merges profile rows by newest `updated_at` timestamp and validates pulled fields through `isValidAnswerForField()`
 *   before writing to `Active Persona` / `autofillProfile`.
 * - Debounces outgoing pushes (`800ms`) and skips redundant writes when signed out or unchanged.
 */
(function (globalScope) {
    const USER_SCOPED_STORAGE_KEYS = [
        'authSession',
        'jobOrbitSession',
        'jobOrbitAuth',
        'activePersona',
        'autofillProfile',
        'userProfile',
        'currentProfile',
        'profile',
        'user_profile',
        'candidate_profile',
        'personas',
        'ai_memory',
        'aiAnswers',
        'aiAnswerMemory',
        'qa_cache',
        'cf_qa_cache',
        'applications',
        'jobOrbitApplications',
        'appliedJobIds',
        'ats_user_context_graph',
        'lastNeonSyncMeta'
    ];

    function getAuthConfig() {
        if (typeof globalScope !== 'undefined' && globalScope.JobOrbitAuthConfig) {
            return globalScope.JobOrbitAuthConfig;
        }
        if (typeof require === 'function') {
            try { return require('./authConfig.js'); } catch (e) {}
        }
        return {
            NEON_DATA_API_URL: '',
            TOKEN_REFRESH_THRESHOLD_MS: 30000,
            isPlaceholderValue: (v) => !v || /YOUR_NEON_DATA_API_HOST/i.test(String(v))
        };
    }

    function getFallbackValidator() {
        if (typeof globalScope !== 'undefined' && typeof globalScope.validateFieldValue === 'function') {
            return globalScope.validateFieldValue;
        }
        if (typeof require === 'function') {
            try { return require('../contentScript/agent/UniversalFormScanner.js').validateFieldValue; } catch (e) {}
        }
        return null;
    }

    class ClerkNeonSyncClient {
        constructor(options = {}) {
            this.fetchFn = options.fetchFn || (typeof fetch === 'function' ? fetch.bind(globalScope) : null);
            this.validatorFn = options.validatorFn || null;
            this.debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 800;
            this.syncStatus = 'idle';
            this.onStatusChange = typeof options.onStatusChange === 'function' ? options.onStatusChange : null;
            this._pushTimer = null;
            this._lastPushedHash = '';
            this._isApplyingPull = false;
        }

        _setStatus(status, detail = '') {
            this.syncStatus = status;
            if (this.onStatusChange) {
                try { this.onStatusChange(status, detail); } catch (e) {}
            }
        }

        _getNeonBaseUrl(overrideUrl = '') {
            const cfg = getAuthConfig();
            const raw = String(overrideUrl || cfg.NEON_DATA_API_URL || '').trim().replace(/\/+$/, '');
            if (!raw || (typeof cfg.isPlaceholderValue === 'function' && cfg.isPlaceholderValue(raw))) {
                return '';
            }
            return raw;
        }

        async getStoredSession() {
            if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
            const res = await chrome.storage.local.get(['authSession']);
            return res?.authSession && res.authSession.token && res.authSession.user?.id
                ? res.authSession
                : null;
        }

        async ensureValidSession() {
            const session = await this.getStoredSession();
            if (!session) return null;
            const cfg = getAuthConfig();
            const threshold = cfg.TOKEN_REFRESH_THRESHOLD_MS || 30000;
            const expiresAt = Number(session.expiresAt || 0);

            if (expiresAt > 0 && (expiresAt - Date.now()) <= threshold) {
                if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                    try {
                        const refreshed = await new Promise((resolve) => {
                            chrome.runtime.sendMessage({ type: 'REQUEST_TOKEN_REFRESH' }, (resp) => {
                                void chrome.runtime?.lastError;
                                resolve(resp || null);
                            });
                        });
                        if (refreshed?.success && refreshed?.session?.token) {
                            return refreshed.session;
                        }
                    } catch (e) {
                        // Offline or refresh unavailable: return existing session cleanly if still unexpired
                    }
                }
            }
            return session;
        }

        isFieldValueValid(fieldKey, value, validatorOverride = null) {
            if (value === null || value === undefined) return false;
            const str = String(value).trim();
            if (!str) return false;

            const validator = validatorOverride || this.validatorFn;
            if (typeof validator === 'function') {
                return Boolean(validator(fieldKey, 'FACTUAL_PROFILE', str));
            }
            const fallbackVal = getFallbackValidator();
            if (typeof fallbackVal === 'function') {
                return Boolean(fallbackVal(fieldKey, str));
            }
            // Minimal safe guard if no external validator loaded
            if (['linkedin_url', 'github_url', 'portfolio_url', 'twitter_url', 'linkedin', 'github', 'portfolio', 'twitter'].includes(fieldKey)) {
                return /^(?:https?:\/\/|www\.|@)/i.test(str) && !/\s/.test(str);
            }
            return true;
        }

        mapProfileToNeonRow(userId, profile = {}) {
            const p = profile || {};
            const skillsStr = Array.isArray(p.skills) ? p.skills.join(', ') : String(p.skills || p.core_skills || '').trim();
            return {
                user_id: userId,
                first_name: String(p.first_name || p.firstName || '').trim(),
                last_name: String(p.last_name || p.lastName || '').trim(),
                email: String(p.email || p.userEmail || '').trim(),
                phone_country_code: String(p.country_code || p.phone_country_code || p.countryCode || '').trim(),
                phone: String(p.phone || p.phoneNumber || '').trim(),
                street_address: String(p.street_address || p.address || '').trim(),
                city: String(p.city || p.location || '').trim(),
                state: String(p.state || p.province || '').trim(),
                postal_code: String(p.postal_code || p.zip || p.postalCode || '').trim(),
                country: String(p.country || '').trim(),
                linkedin_url: String(p.linkedin_url || p.linkedin || '').trim(),
                github_url: String(p.github_url || p.github || '').trim(),
                portfolio_url: String(p.portfolio_url || p.portfolio || p.website || '').trim(),
                twitter_url: String(p.twitter_url || p.twitter || '').trim(),
                job_title: String(p.job_title || p.current_title || p.title || '').trim(),
                current_company: String(p.current_company || p.company || '').trim(),
                years_of_experience: String(p.years_of_experience || p.yearsOfExperience || '').trim(),
                notice_period: String(p.notice_period || p.noticePeriod || '').trim(),
                core_skills: skillsStr,
                education: Array.isArray(p.education) ? p.education : [],
                experience: Array.isArray(p.experience) ? p.experience : [],
                updated_at: p.updated_at || new Date().toISOString()
            };
        }

        mapNeonRowToValidatedProfile(row = {}, validatorOverride = null) {
            if (!row || typeof row !== 'object') return {};
            const candidate = {};
            const assignValid = (profileKey, validatorKey, rawVal) => {
                if (rawVal === null || rawVal === undefined) return;
                const val = String(rawVal).trim();
                if (!val) return;
                if (this.isFieldValueValid(validatorKey, val, validatorOverride)) {
                    candidate[profileKey] = val;
                }
            };

            assignValid('first_name', 'first_name', row.first_name);
            assignValid('last_name', 'last_name', row.last_name);
            assignValid('email', 'email', row.email);
            if (row.phone_country_code) candidate.country_code = String(row.phone_country_code).trim();
            assignValid('phone', 'phone', row.phone);
            assignValid('street_address', 'street_address', row.street_address);
            if (row.street_address && candidate.street_address) candidate.address = candidate.street_address;
            assignValid('city', 'city', row.city);
            if (candidate.city) candidate.location = candidate.city;
            assignValid('state', 'state', row.state);
            if (row.postal_code) {
                candidate.postal_code = String(row.postal_code).trim();
                candidate.zip = candidate.postal_code;
            }
            assignValid('country', 'country', row.country);
            assignValid('linkedin', 'linkedin', row.linkedin_url);
            assignValid('github', 'github', row.github_url);
            assignValid('portfolio', 'portfolio', row.portfolio_url);
            if (candidate.portfolio) candidate.website = candidate.portfolio;
            assignValid('twitter', 'twitter', row.twitter_url);
            assignValid('current_title', 'job_title', row.job_title);
            if (candidate.current_title) candidate.title = candidate.current_title;
            assignValid('current_company', 'company', row.current_company);
            if (candidate.current_company) candidate.company = candidate.current_company;
            assignValid('years_of_experience', 'years_of_experience', row.years_of_experience);
            assignValid('notice_period', 'notice_period', row.notice_period);

            if (row.core_skills) {
                candidate.skills = String(row.core_skills).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
            }
            if (Array.isArray(row.education)) candidate.education = row.education;
            if (Array.isArray(row.experience)) candidate.experience = row.experience;
            if (candidate.first_name || candidate.last_name) {
                candidate.full_name = `${candidate.first_name || ''} ${candidate.last_name || ''}`.trim();
                candidate.name = candidate.full_name;
            }
            if (row.updated_at) candidate.updated_at = row.updated_at;
            if (Object.keys(candidate).length > 0) {
                candidate.user_confirmed = true;
                if (candidate.country) candidate.country_user_confirmed = true;
            }
            return candidate;
        }

        mergeByNewestTimestamp(localObj = {}, remoteObj = {}) {
            const localTs = Date.parse(localObj?.updated_at || '') || 0;
            const remoteTs = Date.parse(remoteObj?.updated_at || '') || 0;
            if (remoteTs >= localTs) {
                return {
                    merged: { ...localObj, ...remoteObj, updated_at: remoteObj.updated_at || localObj.updated_at },
                    winner: 'remote',
                    changed: true
                };
            }
            return {
                merged: { ...remoteObj, ...localObj, updated_at: localObj.updated_at || remoteObj.updated_at },
                winner: 'local',
                changed: false
            };
        }

        async _request(pathWithQuery, { method = 'GET', token = '', body = null, neonUrl = '', timeoutMs = 4500 } = {}) {
            const base = this._getNeonBaseUrl(neonUrl);
            if (!base || !token || typeof this.fetchFn !== 'function') {
                return { ok: false, skipped: true, status: 0, data: null };
            }
            const url = `${base}${pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`}`;
            const headers = {
                Authorization: `Bearer ${token}`,
                Accept: 'application/json'
            };
            if (body !== null && body !== undefined) {
                headers['Content-Type'] = 'application/json';
                headers.Prefer = 'resolution=merge-duplicates,return=representation';
            }

            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = setTimeout(() => { try { controller?.abort(); } catch (e) {} }, timeoutMs);
            try {
                const res = await this.fetchFn(url, {
                    method,
                    headers,
                    body: body !== null && body !== undefined ? JSON.stringify(body) : undefined,
                    signal: controller?.signal
                });
                clearTimeout(timer);
                if (!res || !res.ok) {
                    return { ok: false, status: res?.status || 0, data: null };
                }
                const text = typeof res.text === 'function' ? await res.text() : '';
                const data = text ? JSON.parse(text) : null;
                return { ok: true, status: res.status, data };
            } catch (err) {
                clearTimeout(timer);
                return { ok: false, offline: true, status: 0, error: err?.message || 'network_error', data: null };
            }
        }

        async pullLatestFromNeon(options = {}) {
            const session = options.session || await this.ensureValidSession();
            if (!session?.token || !session?.user?.id) {
                this._setStatus('signed_out');
                return { success: false, reason: 'signed_out' };
            }
            const baseUrl = this._getNeonBaseUrl(options.neonUrl);
            if (!baseUrl) {
                this._setStatus('idle', 'Neon URL not configured');
                return { success: false, reason: 'unconfigured' };
            }

            this._setStatus('syncing');
            const uid = encodeURIComponent(session.user.id);
            const [profRes, ansRes, jobsRes] = await Promise.all([
                this._request(`/candidate_profiles?user_id=eq.${uid}&limit=1`, { token: session.token, neonUrl: baseUrl }),
                this._request(`/saved_answers?user_id=eq.${uid}`, { token: session.token, neonUrl: baseUrl }),
                this._request(`/applied_jobs?user_id=eq.${uid}`, { token: session.token, neonUrl: baseUrl })
            ]);

            if (profRes.offline && ansRes.offline && jobsRes.offline) {
                this._setStatus('offline', 'Offline — cached');
                return { success: false, offline: true, reason: 'offline' };
            }
            if (!profRes.ok && !ansRes.ok && !jobsRes.ok) {
                this._setStatus('offline', 'Sync unavailable');
                return { success: false, status: profRes.status || ansRes.status || jobsRes.status };
            }

            const storagePatch = {};
            const validator = options.validatorFn || this.validatorFn;

            // 1. Profile merge by newest updated_at + strict validation
            const remoteProfileRow = Array.isArray(profRes.data) ? profRes.data[0] : null;
            if (remoteProfileRow) {
                const validatedRemote = this.mapNeonRowToValidatedProfile(remoteProfileRow, validator);
                let localProfile = {};
                if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                    const cur = await chrome.storage.local.get(['activePersona', 'autofillProfile']);
                    localProfile = Object.assign({}, cur?.autofillProfile || {}, cur?.activePersona || {});
                }
                const { merged, winner } = this.mergeByNewestTimestamp(localProfile, validatedRemote);
                if (winner === 'remote') {
                    storagePatch.activePersona = merged;
                    storagePatch.autofillProfile = merged;
                    storagePatch.userProfile = merged;
                    storagePatch.profile = merged;
                }
            }

            // 2. Saved answers merge by newest updated_at + strict validation
            if (Array.isArray(ansRes.data) && ansRes.data.length > 0 && typeof chrome !== 'undefined' && chrome.storage?.local) {
                const cur = await chrome.storage.local.get(['qa_cache', 'ai_memory']);
                const nextQaCache = Object.assign({}, cur?.qa_cache || {});
                const memList = Array.isArray(cur?.ai_memory) ? [...cur.ai_memory] : [];
                let ansChanged = false;

                for (const row of ansRes.data) {
                    const qKey = String(row?.question_key || row?.question_label || '').trim().toLowerCase();
                    const qLabel = String(row?.question_label || row?.question_key || '').trim();
                    const ansVal = String(row?.answer_value || '').trim();
                    if (!qKey || !ansVal) continue;
                    if (!this.isFieldValueValid(qLabel || qKey, ansVal, validator)) continue;

                    const memIdx = memList.findIndex(m => String(m?.question || '').trim().toLowerCase() === qKey);
                    const localMemTs = memIdx >= 0 ? (Date.parse(memList[memIdx]?.updated_at || '') || 0) : 0;
                    const remoteAnsTs = Date.parse(row.updated_at || '') || 0;

                    if (memIdx < 0 || remoteAnsTs >= localMemTs) {
                        nextQaCache[qKey] = ansVal;
                        const entry = {
                            question: qLabel,
                            answer: ansVal,
                            scope: row.scope || 'global',
                            user_confirmed: row.user_confirmed !== false,
                            updated_at: row.updated_at || new Date().toISOString()
                        };
                        if (memIdx >= 0) memList[memIdx] = entry;
                        else memList.push(entry);
                        ansChanged = true;
                    }
                }
                if (ansChanged) {
                    storagePatch.qa_cache = nextQaCache;
                    storagePatch.ai_memory = memList;
                }
            }

            // 3. Applied jobs merge into appliedJobIds
            if (Array.isArray(jobsRes.data) && jobsRes.data.length > 0 && typeof chrome !== 'undefined' && chrome.storage?.local) {
                const cur = await chrome.storage.local.get(['appliedJobIds']);
                const existingIds = Array.isArray(cur?.appliedJobIds) ? [...cur.appliedJobIds] : [];
                const idSet = new Set(existingIds.map(String));
                let jobsChanged = false;
                for (const j of jobsRes.data) {
                    const extId = String(j?.external_job_id || '').trim();
                    if (extId && !idSet.has(extId)) {
                        idSet.add(extId);
                        existingIds.push(extId);
                        jobsChanged = true;
                    }
                }
                if (jobsChanged) {
                    storagePatch.appliedJobIds = existingIds;
                }
            }

            if (Object.keys(storagePatch).length > 0 && typeof chrome !== 'undefined' && chrome.storage?.local) {
                this._isApplyingPull = true;
                try {
                    await chrome.storage.local.set(storagePatch);
                } finally {
                    setTimeout(() => { this._isApplyingPull = false; }, 100);
                }
            }

            this._setStatus('synced');
            return { success: true, updatedKeys: Object.keys(storagePatch) };
        }

        async pushProfileToNeon(profile = {}, options = {}) {
            const session = options.session || await this.ensureValidSession();
            if (!session?.token || !session?.user?.id) return { skipped: true, reason: 'signed_out' };
            const baseUrl = this._getNeonBaseUrl(options.neonUrl);
            if (!baseUrl) return { skipped: true, reason: 'unconfigured' };

            const row = this.mapProfileToNeonRow(session.user.id, profile);
            const comparable = { ...row };
            delete comparable.updated_at;
            const payloadHash = JSON.stringify(comparable);
            if (!options.force && payloadHash === this._lastPushedHash) {
                return { skipped: true, reason: 'unchanged' };
            }

            this._setStatus('syncing');
            const res = await this._request('/candidate_profiles?on_conflict=user_id', {
                method: 'POST',
                token: session.token,
                neonUrl: baseUrl,
                body: [row]
            });

            if (res.ok) {
                this._lastPushedHash = payloadHash;
                this._setStatus('synced');
                return { success: true, data: res.data };
            }
            this._setStatus(res.offline ? 'offline' : 'error');
            return { success: false, offline: Boolean(res.offline), status: res.status };
        }

        async pushSavedAnswersToNeon(answers = [], options = {}) {
            const session = options.session || await this.ensureValidSession();
            if (!session?.token || !session?.user?.id) return { skipped: true, reason: 'signed_out' };
            const baseUrl = this._getNeonBaseUrl(options.neonUrl);
            if (!baseUrl || !Array.isArray(answers) || answers.length === 0) return { skipped: true };

            const rows = answers
                .map((a) => {
                    const label = String(a.question_label || a.question || '').trim();
                    const key = String(a.question_key || label).trim().toLowerCase();
                    const val = String(a.answer_value || a.answer || '').trim();
                    if (!key || !val) return null;
                    return {
                        user_id: session.user.id,
                        question_key: key,
                        question_label: label || key,
                        answer_value: val,
                        scope: a.scope === 'company' ? 'company' : 'global',
                        user_confirmed: a.user_confirmed !== false,
                        updated_at: a.updated_at || new Date().toISOString()
                    };
                })
                .filter(Boolean);
            if (rows.length === 0) return { skipped: true };

            this._setStatus('syncing');
            const res = await this._request('/saved_answers?on_conflict=user_id,question_key', {
                method: 'POST',
                token: session.token,
                neonUrl: baseUrl,
                body: rows
            });
            this._setStatus(res.ok ? 'synced' : (res.offline ? 'offline' : 'error'));
            return { success: res.ok, status: res.status, data: res.data };
        }

        schedulePush(getPayloadFn, delayMs = this.debounceMs) {
            if (this._isApplyingPull || typeof getPayloadFn !== 'function') return;
            clearTimeout(this._pushTimer);
            this._pushTimer = setTimeout(async () => {
                try {
                    const session = await this.getStoredSession();
                    if (!session?.token || !session?.user?.id) return;
                    const payload = await getPayloadFn();
                    if (!payload) return;
                    if (payload.profile) {
                        await this.pushProfileToNeon(payload.profile, { session, neonUrl: payload.neonUrl });
                    }
                    if (Array.isArray(payload.answers) && payload.answers.length > 0) {
                        await this.pushSavedAnswersToNeon(payload.answers, { session, neonUrl: payload.neonUrl });
                    }
                } catch (e) {}
            }, delayMs);
        }

        async clearUserScopedCache() {
            clearTimeout(this._pushTimer);
            this._lastPushedHash = '';
            this._setStatus('signed_out');
            if (typeof chrome !== 'undefined' && chrome.storage?.local?.remove) {
                await new Promise((resolve) => {
                    chrome.storage.local.remove(USER_SCOPED_STORAGE_KEYS, () => resolve());
                });
            }
            if (typeof chrome !== 'undefined' && chrome.storage?.session?.remove) {
                try {
                    await chrome.storage.session.remove(['pendingAuthState']);
                } catch (e) {}
            }
            return { clearedKeys: USER_SCOPED_STORAGE_KEYS };
        }
    }

    const exported = {
        ClerkNeonSyncClient,
        USER_SCOPED_STORAGE_KEYS
    };

    if (typeof globalScope !== 'undefined') {
        globalScope.ClerkNeonSyncClient = ClerkNeonSyncClient;
        globalScope.CLERK_NEON_USER_SCOPED_KEYS = USER_SCOPED_STORAGE_KEYS;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exported;
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
