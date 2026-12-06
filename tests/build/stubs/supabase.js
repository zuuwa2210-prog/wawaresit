export const createClient = (u, k, o) => (globalThis.__supabaseStub ? globalThis.__supabaseStub(u, k, o) : (() => { throw new Error('stub: install @supabase/supabase-js for a real build'); })());
