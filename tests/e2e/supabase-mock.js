// Cliente Supabase simulado en memoria para pruebas E2E (sustituye al CDN de supabase-js).
(function () {
    // Persistido en sessionStorage para sobrevivir a recargas de página dentro de la prueba
    const saved = (() => { try { return JSON.parse(sessionStorage.getItem('__mock')); } catch { return null; } })();
    const db = saved?.db || { profiles: [], gym_sessions: [], gym_routines: [], workout_logs: [], feedback: [], usage: [], admins: [] };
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
        insert(row) { this.op = 'insert'; this.payload = [row]; return this; }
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
            const own = r => (r.user_id ?? r.id) === uid || (this.table === 'feedback' && db.admins.includes(uid));
            if (this.op === 'insert') {
                rows.push({ id: crypto.randomUUID(), user_id: uid, status: 'nueva', admin_reply: null, created_at: new Date().toISOString(), ...this.payload[0] });
                persist();
                return { data: null, error: null };
            }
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
        async rpc(name, args) {
            const uid = session?.user.id;
            const admin = db.admins.includes(uid);
            if (name === 'is_admin') return { data: admin, error: null };
            if (name === 'delete_my_account') {
                if (!uid) return { data: null, error: { message: 'Necesitas iniciar sesión' } };
                for (const t of ['profiles', 'gym_sessions', 'gym_routines', 'workout_logs', 'feedback']) {
                    db[t] = db[t].filter(r => (r.user_id ?? r.id) !== uid);
                }
                window.__mockDb = db;
                db.admins = db.admins.filter(a => a !== uid);
                users.splice(users.findIndex(u => u.id === uid), 1);
                persist();
                return { data: null, error: null };
            }
            if (name === 'track_event') { db.usage.push([uid, args.p_event]); persist(); return { data: null, error: null }; }
            if (!admin) return { data: null, error: { message: 'Acceso restringido' } };
            if (name === 'admin_usage') {
                const by = {};
                db.usage.forEach(([u, e]) => { (by[e] ??= []).push(u); });
                return { data: Object.entries(by).map(([event, l]) => ({ event, total: l.length, users: new Set(l).size })), error: null };
            }
            const now = new Date().toISOString();
            return { data: [...users, ...(window.__mockExtraUsers || [])].map(u => ({ id: u.id, email: u.email, display_name: u.user_metadata.display_name, is_admin: db.admins.includes(u.id), created_at: now, last_sign_in_at: now, last_activity_at: now, active_days_30: 1, sessions_total: db.gym_sessions.filter(s => s.user_id === u.id).length, sessions_30: 0, last_session: null, routine_exercises: 0, feedback_count: 0 })), error: null };
        },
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
            async updateUser({ password, email }, opts) {
                const me = users.find(u => u.id === session.user.id);
                if (password) me.password = password;
                if (email) {
                    if (users.some(u => u.email === email && u.id !== me.id)) return { data: {}, error: { message: 'A user with this email address has already been registered' } };
                    // Como Supabase con "Confirm email" desactivado: el cambio se aplica al momento
                    window.__mockEmailRedirect = opts?.emailRedirectTo;
                    me.email = email;
                    session.user = { ...session.user, email };
                    const profile = db.profiles.find(p => p.id === me.id);
                    if (profile) profile.email = email;
                    emit('USER_UPDATED');
                }
                persist();
                return { data: { user: session.user }, error: null };
            },
            async resetPasswordForEmail(email, opts) { window.__mockReset = [email, opts.redirectTo]; return { data: {}, error: null }; },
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
