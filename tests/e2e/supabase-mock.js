// Cliente Supabase simulado en memoria para pruebas E2E (sustituye al CDN de supabase-js).
(function () {
    // Persistido en sessionStorage para sobrevivir a recargas de página dentro de la prueba
    const saved = (() => { try { return JSON.parse(sessionStorage.getItem('__mock')); } catch { return null; } })();
    const db = saved?.db || { profiles: [], gym_sessions: [], gym_routines: [], workout_logs: [] };
    const users = saved?.users || [];
    let session = saved?.session || null;
    const persist = () => { try { sessionStorage.setItem('__mock', JSON.stringify({ db, users, session })); } catch {} };
    const listeners = [];
    window.__mockDb = db;
    window.__mockCalls = [];
    window.__mockFailNext = 0;

    const emit = (event) => { persist(); listeners.forEach(cb => cb(event, session)); };

    class Query {
        constructor(table) { this.table = table; this.filters = []; this.op = 'select'; this.orderBy = null; this.single = false; }
        select() { return this; }
        eq(col, val) { this.filters.push([col, val]); return this; }
        order(col, opts) { this.orderBy = [col, opts?.ascending !== false]; return this; }
        maybeSingle() { this.single = true; return this; }
        upsert(payload, opts) { this.op = 'upsert'; this.payload = Array.isArray(payload) ? payload : [payload]; this.conflict = (opts?.onConflict || 'id').split(','); return this; }
        delete() { this.op = 'delete'; return this; }
        update(vals) { this.op = 'update'; this.vals = vals; return this; }
        match(row) { return this.filters.every(([c, v]) => row[c] === v); }
        run() {
            window.__mockCalls.push({ table: this.table, op: this.op });
            if (window.__mockFailNext > 0 && this.op !== 'select') {
                window.__mockFailNext--;
                return { data: null, error: { message: 'Fallo de red simulado' } };
            }
            const rows = db[this.table];
            if (!session) return { data: null, error: { message: 'JWT requerido' } };
            const uid = session.user.id;
            // RLS simulada: solo filas del usuario autenticado
            const own = r => (r.user_id ?? r.id) === uid;
            if (this.op === 'select') {
                let out = rows.filter(r => own(r) && this.match(r)).map(r => JSON.parse(JSON.stringify(r)));
                if (this.orderBy) { const [c, asc] = this.orderBy; out.sort((a, b) => (a[c] > b[c] ? 1 : -1) * (asc ? 1 : -1)); }
                return { data: this.single ? (out[0] || null) : out, error: null };
            }
            if (this.op === 'upsert') {
                for (const p of this.payload) {
                    if ((p.user_id ?? p.id) !== uid) return { data: null, error: { message: 'RLS violation' } };
                    const idx = rows.findIndex(r => this.conflict.every(k => r[k] === p[k]));
                    if (idx > -1) rows[idx] = { ...rows[idx], ...JSON.parse(JSON.stringify(p)) };
                    else rows.push(JSON.parse(JSON.stringify(p)));
                }
                persist();
                return { data: null, error: null };
            }
            if (this.op === 'delete') {
                db[this.table] = rows.filter(r => !(own(r) && this.match(r)));
                persist();
                return { data: null, error: null };
            }
            if (this.op === 'update') {
                rows.filter(r => own(r) && this.match(r)).forEach(r => Object.assign(r, this.vals));
                return { data: rows.find(r => own(r) && this.match(r)) || null, error: null };
            }
        }
        then(res, rej) { return Promise.resolve(this.run()).then(res, rej); }
    }

    const client = {
        from: (t) => new Query(t),
        auth: {
            async signUp({ email, password, options }) {
                if (users.find(u => u.email === email)) return { data: {}, error: { message: 'User already registered' } };
                const user = { id: crypto.randomUUID(), email, user_metadata: options?.data || {} };
                users.push({ ...user, password });
                db.profiles.push({ id: user.id, email, display_name: options?.data?.display_name, preferred_unit: options?.data?.preferred_unit || 'kg' });
                session = { user, access_token: 'x' };
                emit('SIGNED_IN');
                return { data: { user, session }, error: null };
            },
            async signInWithPassword({ email, password }) {
                const u = users.find(x => x.email === email && x.password === password);
                if (!u) return { data: {}, error: { message: 'Invalid login credentials' } };
                const { password: _p, ...user } = u;
                session = { user, access_token: 'x' };
                emit('SIGNED_IN');
                return { data: { user, session }, error: null };
            },
            async signOut() { session = null; emit('SIGNED_OUT'); return { error: null }; },
            async getSession() { return { data: { session } }; },
            async getUser() { return { data: { user: session?.user || null } }; },
            onAuthStateChange(cb) {
                listeners.push(cb);
                setTimeout(() => cb('INITIAL_SESSION', session), 0);
                return { data: { subscription: { unsubscribe() {} } } };
            }
        }
    };
    window.__mockSimulateRefocus = () => emit('SIGNED_IN');
    window.supabase = { createClient: () => client };
})();
