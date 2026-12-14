-- ============================================================================
-- Migration: 001_candidate_sync.sql
-- Purpose:   Candidate profile, saved Q&A answers, and applied jobs sync
--            keyed by Clerk string user_id (JWT sub) for Neon Postgres Data API.
-- Security:  Enforces Row-Level Security directly on (SELECT auth.user_id()) = user_id
--            for the Neon Data API `authenticated` role (no SECURITY DEFINER wrappers).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Candidate Profiles (1 row per Clerk user)
CREATE TABLE IF NOT EXISTS candidate_profiles (
    user_id TEXT PRIMARY KEY,
    first_name TEXT,
    last_name TEXT,
    email TEXT,
    phone_country_code TEXT,
    phone TEXT,
    street_address TEXT,
    city TEXT,
    state TEXT,
    postal_code TEXT,
    country TEXT,
    linkedin_url TEXT,
    github_url TEXT,
    portfolio_url TEXT,
    twitter_url TEXT,
    job_title TEXT,
    current_company TEXT,
    years_of_experience TEXT,
    notice_period TEXT,
    core_skills TEXT,
    education JSONB NOT NULL DEFAULT '[]'::jsonb,
    experience JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Saved Q&A Answers (persisted verified & askUser answers)
CREATE TABLE IF NOT EXISTS saved_answers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    question_key TEXT NOT NULL,
    question_label TEXT NOT NULL,
    answer_value TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'global' CHECK (scope IN ('global', 'company')),
    user_confirmed BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, question_key)
);

-- 3. Applied Jobs (deduplicated Kanban & queue history)
CREATE TABLE IF NOT EXISTS applied_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id TEXT NOT NULL,
    portal TEXT NOT NULL,
    external_job_id TEXT NOT NULL,
    company TEXT,
    role_title TEXT,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, portal, external_job_id)
);

CREATE INDEX IF NOT EXISTS idx_saved_answers_user_updated ON saved_answers (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_applied_jobs_user_applied ON applied_jobs (user_id, applied_at DESC);

-- Enable Row-Level Security on all candidate sync tables
ALTER TABLE candidate_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE saved_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE applied_jobs ENABLE ROW LEVEL SECURITY;

-- Grant PostgREST / Data API table permissions to `authenticated` role
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE candidate_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE saved_answers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE applied_jobs TO authenticated;

-- Strict per-user RLS policies evaluated directly against Clerk JWT sub via auth.user_id()
DROP POLICY IF EXISTS candidate_profiles_owner_policy ON candidate_profiles;
CREATE POLICY candidate_profiles_owner_policy
    ON candidate_profiles
    FOR ALL
    TO authenticated
    USING ((SELECT auth.user_id()) = user_id)
    WITH CHECK ((SELECT auth.user_id()) = user_id);

DROP POLICY IF EXISTS saved_answers_owner_policy ON saved_answers;
CREATE POLICY saved_answers_owner_policy
    ON saved_answers
    FOR ALL
    TO authenticated
    USING ((SELECT auth.user_id()) = user_id)
    WITH CHECK ((SELECT auth.user_id()) = user_id);

DROP POLICY IF EXISTS applied_jobs_owner_policy ON applied_jobs;
CREATE POLICY applied_jobs_owner_policy
    ON applied_jobs
    FOR ALL
    TO authenticated
    USING ((SELECT auth.user_id()) = user_id)
    WITH CHECK ((SELECT auth.user_id()) = user_id);
