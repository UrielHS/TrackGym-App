/**
 * Vistas del superadmin, el buzón y el revisor de ejercicios.
 * Todo texto escrito por usuarios se escapa antes de insertarse.
 */
import { escapeHTML } from '../utils/sanitize.js';
import { MUSCLE_GROUPS } from './analytics.js';

const DAY_MS = 86400000;
const LABEL = { sugerencia: 'Sugerencia', observacion: 'Observación', error: 'Error' };
export const STATUS = { nueva: 'Nueva', en_revision: 'En revisión', planeada: 'Planeada', hecha: 'Hecha', descartada: 'Descartada' };
const EVENTS = {
    open: 'Abrir la app', view_dashboard: 'Ver dashboard', view_history: 'Ver historial', view_routine: 'Ver rutina',
    view_add: 'Ver registrar', view_settings: 'Ver ajustes', view_feedback: 'Ver buzón',
    workout_start: 'Iniciar entrenamiento', workout_finish: 'Guardar entrenamiento', export: 'Exportar Excel', import: 'Importar Excel'
};

const daysSince = (iso) => iso ? Math.floor((Date.now() - new Date(iso).getTime()) / DAY_MS) : null;

function ago(iso) {
    const d = daysSince(iso);
    if (d === null) return 'Nunca';
    if (d <= 0) return 'Últimas 24 h';
    return d === 1 ? 'Hace 1 día' : `Hace ${d} días`;
}

const fmtDate = (v) => v ? new Date(String(v).length === 10 ? v + 'T00:00:00' : v).toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: '2-digit' }) : '—';

/** Estado de uso: lo que cuenta es si entra y si entrena. */
/** Última señal de vida: la medición de uso es nueva, así que también cuentan el inicio de sesión y el último entreno. */
export function lastSeen(u) {
    const dates = [u.last_activity_at, u.last_sign_in_at, u.last_session].filter(Boolean)
        .map(v => new Date(String(v).length === 10 ? v + 'T12:00:00' : v)).filter(d => !isNaN(d));
    return dates.length ? new Date(Math.max(...dates)).toISOString() : null;
}

export function userStatus(u) {
    const d = daysSince(lastSeen(u));
    if (d === null) return { id: 'nunca', label: 'Nunca entró', css: 'text-gray-400 border-gray-700' };
    if (d >= 30) return { id: 'inactivo', label: 'Inactivo', css: 'text-danger border-danger/40' };
    if (d >= 7) return { id: 'riesgo', label: 'En riesgo', css: 'text-warning border-warning/40' };
    if (!u.sessions_total) return { id: 'sin_entrenar', label: 'Entra, no registra', css: 'text-primary border-primary/40' };
    return { id: 'activo', label: 'Activo', css: 'text-accent border-accent/40' };
}

export function adminSummary(users) {
    const within = (iso, n) => { const d = daysSince(iso); return d !== null && d < n; };
    return [
        ['Usuarios', users.length],
        ['Nuevos (7 días)', users.filter(u => within(u.created_at, 7)).length],
        ['Activos (7 días)', users.filter(u => within(lastSeen(u), 7)).length],
        ['Activos (30 días)', users.filter(u => within(lastSeen(u), 30)).length],
        ['Entrenaron (30 días)', users.filter(u => u.sessions_30 > 0).length],
        ['Sin ningún registro', users.filter(u => !u.sessions_total).length]
    ];
}

const STATUS_FILTERS = [
    ['activo', 'Activos'], ['sin_entrenar', 'Entran sin registrar'], ['riesgo', 'En riesgo'],
    ['inactivo', 'Inactivos'], ['nunca', 'Nunca entraron']
];
const time = (iso) => iso ? new Date(iso).getTime() : 0;
const SORTS = {
    actividad: (a, b) => time(lastSeen(b)) - time(lastSeen(a)),
    entrenos: (a, b) => (b.sessions_30 || 0) - (a.sessions_30 || 0) || (b.sessions_total || 0) - (a.sessions_total || 0),
    alta: (a, b) => time(b.created_at) - time(a.created_at),
    nombre: (a, b) => (a.display_name || a.email || '').localeCompare(b.display_name || b.email || '', 'es')
};

/** Resumen en una frase de cuánto entrena. */
function trainingLine(u) {
    const total = Number(u.sessions_total) || 0;
    if (!total) return 'Aún no registra entrenamientos';
    const month = Number(u.sessions_30) || 0;
    const m = month ? `${month} ${month === 1 ? 'entreno' : 'entrenos'} este mes` : 'Sin entrenos este mes';
    return `${m} · ${total} en total${u.last_session ? ` · último ${fmtDate(u.last_session)}` : ''}`;
}

/** Grupos del buzón: lo pendiente primero, que es lo que hay que atender. */
const FEEDBACK_FILTERS = [
    ['pendientes', 'Pendientes', s => ['nueva', 'en_revision', 'planeada'].includes(s.status)],
    ['nueva', 'Nuevas', s => s.status === 'nueva'],
    ['hecha', 'Hechas', s => s.status === 'hecha'],
    ['descartada', 'Descartadas', s => s.status === 'descartada'],
    ['todas', 'Todas', () => true]
];

const chip = (attr, value, label, n, active) => `
    <button type="button" ${attr}="${value}" aria-pressed="${active}"
        class="px-3 py-1.5 rounded-full border text-sm font-semibold transition-colors ${active ? 'bg-primary text-darker border-primary' : 'border-gray-700 text-gray-300 hover:border-gray-500'}">
        ${escapeHTML(label)} <span class="${active ? 'text-darker/70' : 'text-gray-500'}">${n}</span>
    </button>`;

const moreButton = (attr, shown, total, step) => total > shown ? `
    <button type="button" ${attr} class="w-full py-3 border border-gray-700 rounded-xl text-sm font-semibold text-gray-200 hover:bg-gray-800">
        Ver ${Math.min(step, total - shown)} más <span class="text-gray-500 font-normal">(${shown} de ${total})</span>
    </button>` : '';

const badge = (text, css) => `<span class="inline-block text-[11px] font-semibold px-2 py-0.5 rounded border whitespace-nowrap ${css}">${escapeHTML(text)}</span>`;
const empty = (text) => `<p class="text-sm text-gray-400 py-6 text-center">${escapeHTML(text)}</p>`;
const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };

function storyBody(s) {
    return `
        <p class="text-sm text-gray-200 leading-relaxed break-words">
            <b class="text-primary">Como</b> ${escapeHTML(s.as_a)}, <b class="text-primary">quiero</b> ${escapeHTML(s.i_want)},
            <b class="text-primary">para</b> ${escapeHTML(s.so_that)}.
        </p>
        ${s.criteria ? `<p class="text-xs text-gray-400 mt-2 break-words"><b>Criterios de aceptación:</b> ${escapeHTML(s.criteria)}</p>` : ''}`;
}

const storyHead = (s) => `
    <div class="flex flex-wrap items-center gap-2 mb-2">
        ${badge(LABEL[s.kind] || s.kind, s.kind === 'error' ? 'text-danger border-danger/40' : 'text-gray-300 border-gray-700')}
        ${badge(STATUS[s.status] || s.status, s.status === 'hecha' ? 'text-accent border-accent/40' : 'text-primary border-primary/40')}
        <span class="text-xs text-gray-400">${escapeHTML(s.area)} · ${fmtDate(s.created_at)}</span>
    </div>`;

export const Panels = {
    renderMessage(id, text) { set(id, empty(text)); },

    renderMyFeedback(list) {
        set('feedbackList', list.length ? list.map(s => `
            <div class="bg-darker border border-gray-800 rounded-xl p-4">
                ${storyHead(s)}${storyBody(s)}
                ${s.admin_reply ? `<p class="text-sm text-gray-200 mt-3 pl-3 border-l-2 border-accent break-words"><b>Respuesta:</b> ${escapeHTML(s.admin_reply)}</p>` : ''}
            </div>`).join('') : empty('Aún no has enviado nada. Tu primera idea aparecerá aquí con su estado.'));
    },

    renderAdminSummary(users, usage) {
        set('adminStats', adminSummary(users).map(([label, value]) => `
            <div class="bg-darker border border-gray-800 p-4 rounded-xl">
                <p class="text-xs text-gray-400">${label}</p>
                <p class="text-2xl font-semibold text-white mt-1">${value}</p>
            </div>`).join(''));
        set('adminUsage', usage.length ? usage.map(e => `
            <div class="flex justify-between gap-3 py-2 border-b border-gray-800 last:border-0 text-sm">
                <span class="text-gray-200">${escapeHTML(EVENTS[e.event] || e.event)}</span>
                <span class="text-gray-400 whitespace-nowrap">${Number(e.total)} ${Number(e.total) === 1 ? 'vez' : 'veces'} · ${Number(e.users)} ${Number(e.users) === 1 ? 'usuario' : 'usuarios'}</span>
            </div>`).join('') : empty('La medición empieza con esta versión; todavía no hay eventos.'));
    },

    /**
     * Lista de usuarios: filtros por estado con conteo, orden y filas que se expanden.
     * @param {object[]} users  ya sin las cuentas de superadmin si así se eligió
     * @param {{search?: string, status?: string, sort?: string}} opts
     */
    renderAdminUsers(users, { search = '', status = '', sort = 'actividad', limit = 10 } = {}) {
        const counts = users.reduce((acc, u) => { const id = userStatus(u).id; acc[id] = (acc[id] || 0) + 1; return acc; }, {});
        set('adminFilters', [['', 'Todos', users.length], ...STATUS_FILTERS.map(([id, label]) => [id, label, counts[id] || 0])]
            .map(([id, label, n]) => chip('data-admin-filter', id, label, n, id === status)).join(''));

        const q = search.toLowerCase().trim();
        const rows = users.filter(u => (!q || `${u.display_name || ''} ${u.email || ''}`.toLowerCase().includes(q))
            && (!status || userStatus(u).id === status));
        rows.sort(SORTS[sort] || SORTS.actividad);
        set('adminCount', rows.length === users.length ? `${users.length} ${users.length === 1 ? 'usuario' : 'usuarios'}` : `${rows.length} de ${users.length}`);

        set('adminUsers', rows.length ? rows.slice(0, limit).map(u => {
            const st = userStatus(u);
            const name = u.display_name || (u.email || '').split('@')[0] || 'Sin nombre';
            const fact = (label, value) => `<div><dt class="text-[11px] text-gray-500">${label}</dt><dd class="text-sm text-gray-100">${escapeHTML(String(value))}</dd></div>`;
            return `
            <details class="group bg-darker border border-gray-800 rounded-xl open:border-gray-700">
                <summary class="flex items-center gap-3 p-3 sm:p-4 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                    <span class="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 border ${st.css}">${escapeHTML(name.slice(0, 2).toUpperCase())}</span>
                    <span class="min-w-0 flex-1">
                        <span class="flex items-center gap-2 min-w-0">
                            <span class="font-semibold text-white truncate">${escapeHTML(name)}</span>
                            ${u.is_admin ? '<span class="text-[11px] text-primary flex-shrink-0">superadmin</span>' : ''}
                        </span>
                        <span class="block text-xs text-gray-400 truncate">${escapeHTML(u.email || '')}</span>
                        <span class="block text-xs text-gray-300 mt-1">${escapeHTML(trainingLine(u))}</span>
                    </span>
                    <span class="flex flex-col items-end gap-1 flex-shrink-0">
                        ${badge(st.label, st.css)}
                        <span class="text-[11px] text-gray-500 whitespace-nowrap">${escapeHTML(ago(lastSeen(u)))}</span>
                    </span>
                    <i class="ph ph-caret-down text-gray-500 transition-transform group-open:rotate-180 hidden sm:block"></i>
                </summary>
                <dl class="grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 pb-4 pt-3 border-t border-gray-800">
                    ${fact('Se registró', fmtDate(u.created_at))}
                    ${fact('Último inicio de sesión', ago(u.last_sign_in_at))}
                    ${fact('Días que abrió la app (30)', u.active_days_30 || 0)}
                    ${fact('Último entreno', fmtDate(u.last_session))}
                    ${fact('Entrenos este mes', u.sessions_30 || 0)}
                    ${fact('Entrenos en total', u.sessions_total || 0)}
                    ${fact('Ejercicios en su rutina', u.routine_exercises || 0)}
                    ${fact('Mensajes al buzón', u.feedback_count || 0)}
                </dl>
            </details>`;
        }).join('') + moreButton('data-admin-more', Math.min(limit, rows.length), rows.length, 10) : empty(users.length ? 'Ningún usuario coincide con la búsqueda o el filtro.' : 'Todavía no hay usuarios (sin contar tus cuentas de superadmin).'));
    },

    renderAdminTabs(active, feedback) {
        const fresh = feedback.filter(s => s.status === 'nueva').length;
        const tabs = [['usuarios', 'Usuarios', 'ph-users'], ['buzon', 'Buzón', 'ph-chat-circle-text'], ['uso', 'Uso', 'ph-chart-bar']];
        set('adminTabs', tabs.map(([id, label, icon]) => `
            <button type="button" role="tab" data-admin-tab="${id}" aria-selected="${id === active}"
                class="flex-1 min-w-[6.5rem] flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg text-sm font-semibold transition-colors ${id === active ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-white'}">
                <i class="ph ${icon} text-lg"></i> ${label}
                ${id === 'buzon' && fresh ? `<span class="bg-primary text-darker text-[11px] font-bold rounded-full px-1.5 min-w-[1.25rem]">${fresh}</span>` : ''}
            </button>`).join(''));
    },

    renderAdminFeedback(list, users, filter = 'pendientes') {
        const groups = FEEDBACK_FILTERS.map(([id, label, test]) => [id, label, list.filter(test)]);
        set('adminFeedbackFilters', groups.map(([id, label, items]) => chip('data-feedback-filter', id, label, items.length, id === filter)).join(''));
        list = (groups.find(([id]) => id === filter) || groups[0])[2];
        const who = new Map(users.map(u => [u.id, u.display_name || u.email]));
        set('adminFeedback', list.length ? list.map(s => `
            <article class="bg-darker border border-gray-800 rounded-xl p-4" data-feedback-id="${escapeHTML(s.id)}">
                ${storyHead(s)}
                <p class="text-xs text-gray-400 mb-2">De ${escapeHTML(who.get(s.user_id) || 'usuario')}</p>
                ${storyBody(s)}
                <div class="flex flex-col sm:flex-row gap-2 mt-3">
                    <select aria-label="Estado" class="fb-status bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white">
                        ${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === s.status ? 'selected' : ''}>${v}</option>`).join('')}
                    </select>
                    <input aria-label="Respuesta" maxlength="1000" class="fb-reply flex-1 min-w-0 bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white" placeholder="Respuesta al usuario (opcional)" value="${escapeHTML(s.admin_reply || '')}">
                    <button type="button" data-save-feedback class="bg-primary hover:bg-primary-600 text-darker font-semibold rounded-lg px-4 py-2.5 text-sm">Guardar</button>
                </div>
            </article>`).join('') : empty(filter === 'pendientes' ? 'No hay nada pendiente en el buzón.' : 'No hay historias en este filtro.'));
    },

    renderExerciseReview(issues, catalog, selected, canUndo, limit = 3) {
        const byKey = new Map(catalog.map(c => [c.key, c]));
        const options = (current) => [...new Set([...MUSCLE_GROUPS, ...(current ? [current] : [])])]
            .map(m => `<option value="${escapeHTML(m)}" ${m === current ? 'selected' : ''}>${escapeHTML(m)}</option>`).join('');
        const line = (c) => `${escapeHTML(c.name)} <span class="text-gray-400">(${escapeHTML(Object.keys(c.muscles).join(', '))} · ${c.count} ${c.count === 1 ? 'registro' : 'registros'}${c.inRoutine ? ' · en rutina' : ''})</span>`;
        const form = (name, muscle, buttons) => `
            <div class="flex flex-col sm:flex-row gap-2 mt-3">
                <input aria-label="Nombre final" maxlength="100" class="rv-name flex-1 min-w-0 bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white" value="${escapeHTML(name)}">
                <select aria-label="Grupo muscular final" class="rv-muscle bg-dark border border-gray-700 rounded-lg p-2.5 text-sm text-white">${options(muscle)}</select>
                ${buttons}
            </div>`;
        const primary = (text, attr) => `<button type="button" ${attr} class="bg-primary hover:bg-primary-600 text-darker font-semibold rounded-lg px-4 py-2.5 text-sm whitespace-nowrap">${text}</button>`;

        const issuesHtml = issues.length ? `<p class="text-sm text-gray-300">Encontré <b>${issues.length}</b> ${issues.length === 1 ? 'caso' : 'casos'} para revisar. Ve uno por uno; los demás no cambian.</p>` + issues.slice(0, limit).map(i => `
            <article class="bg-darker border border-gray-800 rounded-xl p-4" data-review-keys="${escapeHTML(JSON.stringify(i.keys))}" data-review-id="${escapeHTML(i.id)}">
                <p class="text-xs font-semibold ${i.certain ? 'text-warning' : 'text-primary'} mb-2">${escapeHTML(i.reason)}</p>
                <ul class="text-sm text-gray-100 space-y-1 break-words">${i.keys.map(k => `<li>${line(byKey.get(k))}</li>`).join('')}</ul>
                ${form(i.name, i.muscle, primary(i.keys.length > 1 ? 'Unificar' : 'Corregir', 'data-review-apply')
                    + '<button type="button" data-review-dismiss class="text-gray-400 hover:text-white rounded-lg px-3 py-2.5 text-sm whitespace-nowrap">Está bien así</button>')}
            </article>`).join('') + moreButton('data-review-more', Math.min(limit, issues.length), issues.length, 5) : empty('No encontré nombres duplicados ni grupos contradictorios.');

        const picked = catalog.filter(c => selected.has(c.key));
        const main = [...picked].sort((a, b) => b.count - a.count)[0];
        set('exerciseReview', `
            ${canUndo ? '<button type="button" data-review-undo class="w-full mb-4 border border-gray-700 rounded-lg py-2.5 text-sm text-gray-200 hover:bg-gray-800">Deshacer el último cambio</button>' : ''}
            <div class="space-y-3">${issuesHtml}</div>
            <details class="mt-4" ${selected.size ? 'open' : ''}>
                <summary class="cursor-pointer text-sm text-gray-200 py-2">Ver todos mis ejercicios (${catalog.length}) y unificarlos a mano</summary>
                <div class="max-h-80 overflow-y-auto mt-2 border border-gray-800 rounded-xl divide-y divide-gray-800">
                    ${catalog.map(c => `<label class="flex gap-3 items-start p-3 text-sm text-gray-100 cursor-pointer"><input type="checkbox" class="mt-1" data-review-pick="${escapeHTML(c.key)}" ${selected.has(c.key) ? 'checked' : ''}><span class="min-w-0 break-words">${line(c)}</span></label>`).join('')}
                </div>
                ${main ? `<div data-review-keys="${escapeHTML(JSON.stringify(picked.map(c => c.key)))}">${form(main.name, main.muscle, primary(`Aplicar a ${picked.length}`, 'data-review-apply'))}</div>` : ''}
            </details>`);
    }
};
