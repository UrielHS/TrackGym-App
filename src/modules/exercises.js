/**
 * Catálogo de ejercicios del usuario: detecta nombres duplicados y grupos musculares
 * inconsistentes, y aplica la unificación. Funciones puras (sin DOM ni red).
 */
import { normalizeExerciseName } from '../utils/sanitize.js';
import { resolveMuscleGroup } from './analytics.js';

const STOP_WORDS = new Set(['de', 'del', 'al', 'a', 'en', 'con', 'el', 'la', 'los', 'las', 'un', 'una', 'por', 'para', 'y', 'o']);

const SYNONYMS = {
    inclinada: 'inclinado', declinada: 'declinado', plana: 'plano', sentada: 'sentado', parada: 'parado',
    recto: 'recta', dumbbell: 'mancuerna', cable: 'polea', banco: 'banca', incline: 'inclinado',
    gemelo: 'pantorrilla', lagartija: 'flexion', trasnuca: 'copa', mariposa: 'peck', deltoide: 'hombro', deck: 'peck'
};

// Distinguen variantes reales: "Press inclinado" no es "Press declinado"
const EQUIPMENT = new Set(['barra', 'mancuerna', 'maquina', 'polea', 'smith', 'multipower', 'banca']);
const VARIANT = new Set([
    'inclinado', 'declinado', 'plano', 'recta', 'z', 'frontal', 'lateral', 'posterior', 'trasero', 'unilateral', 'bulgara',
    'sumo', 'rumano', 'supino', 'prono', 'neutro', 'cerrado', 'abierto', 'alto', 'alta', 'bajo', 'baja', 'martillo',
    'predicador', 'concentrado', 'cuerda', 'triangulo', 'sentado', 'parado', 'acostado', 'invertido', 'militar', 'arnold',
    'aductor', 'abductor', 'aduccion', 'abduccion', 'flexion', 'extension', 'frances', 'copa', 'hack', 'goblet',
    'bicep', 'tricep', 'pecho', 'hombro', 'espalda', 'pierna', 'femoral', 'cuadricep', 'pantorrilla', 'gluteo', 'peck'
]);
const GENERIC = new Set(['press', 'curl', 'remo', 'extension', 'elevacion', 'jalon', 'sentadilla', 'peso', 'muerto', 'apertura', 'flexion', 'fondo', 'patada', 'cruce']);

// Orden: de lo más específico a lo más general. Solo casos inequívocos.
const MUSCLE_HINTS = [
    [/press (militar|arnold|de hombro)|elevacion(es)? (lateral|frontal)|pajaro|face ?pull|desarrollo/, 'Hombro'],
    [/press (de )?(banca|pecho|inclinado|declinado|plano)|apertura|peck|pec deck|cruce.*polea/, 'Pecho'],
    [/jalon|dominada|\bremo\b|pull ?over/, 'Espalda'],
    [/sentadilla|\bhack\b|prensa|desplante|zancada|hip thrust|pantorrilla|femoral|cuadricep|(aductor|abductor)/, 'Pierna'],
    [/press frances|\bcopa\b|tricep/, 'Tricep'],
    [/\bbicep|predicador|curl martillo/, 'Bicep']
];

/** Grupo que sugiere el nombre, o null si es ambiguo. */
export function inferMuscle(name) {
    const n = normalizeExerciseName(name);
    const groups = new Set(MUSCLE_HINTS.filter(([re]) => re.test(n)).map(([, m]) => m));
    return groups.size === 1 ? [...groups][0] : null;
}

export function exerciseTokens(name) {
    const tokens = normalizeExerciseName(name)
        .split(/[^a-z0-9ñ]+/)
        .filter(t => t && !STOP_WORDS.has(t))
        .map(t => {
            let s = t;
            if (s.length > 4 && s.endsWith('iones')) s = s.slice(0, -2);
            else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss') && s !== 'frances') s = s.slice(0, -1);
            if (s === 'unilaterale' || s === 'laterale' || s === 'frontale') s = s.slice(0, -1);
            return SYNONYMS[s] || s;
        });
    return [...new Set(tokens)];
}

/** Distancia de edición ≤ 1 (errores de dedo). */
function isTypo(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
    // Dos variantes conocidas nunca son un error de dedo (aductor / abductor)
    if (VARIANT.has(a) && VARIANT.has(b)) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}

/** @returns {'igual'|'posible'|null} */
export function compareExercises(nameA, nameB) {
    let a = exerciseTokens(nameA);
    let b = exerciseTokens(nameB);
    if (!a.length || !b.length) return null;
    if (a.length > b.length) [a, b] = [b, a];
    const rest = [...b];
    for (const t of a) {
        let idx = rest.indexOf(t);
        if (idx === -1) idx = rest.findIndex(x => isTypo(t, x));
        if (idx === -1) return null;
        rest.splice(idx, 1);
    }
    if (rest.length === 0) return 'igual';
    // Nombre más corto contenido en el largo: solo si lo que sobra no define otra variante
    if (rest.some(t => VARIANT.has(t) && !EQUIPMENT.has(t))) return null;
    if (a.every(t => GENERIC.has(t))) return null;
    return 'posible';
}

export function routineItems(routine) {
    const list = x => Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.values(x).flat() : []);
    return [...list(routine?.active), ...list(routine?.archived)].filter(e => e?.name);
}

/** Un registro por nombre (sin distinguir acentos ni mayúsculas). */
export function buildCatalog(sessions, routine) {
    const map = new Map();
    const add = (ex, date) => {
        const key = normalizeExerciseName(ex?.name);
        if (!key) return;
        if (!map.has(key)) map.set(key, { key, spellings: {}, muscles: {}, count: 0, lastDate: '', inRoutine: false });
        const item = map.get(key);
        const name = ex.name.trim();
        const muscle = resolveMuscleGroup(ex.muscle) || ex.muscle || 'General';
        item.spellings[name] = (item.spellings[name] || 0) + 1;
        item.muscles[muscle] = (item.muscles[muscle] || 0) + 1;
        if (date) {
            item.count++;
            if (date > item.lastDate) item.lastDate = date;
        } else item.inRoutine = true;
    };
    (sessions || []).forEach(s => (s.exercises || []).forEach(ex => add(ex, s.date)));
    routineItems(routine).forEach(ex => add(ex, null));
    const top = o => Object.entries(o).sort((x, y) => y[1] - x[1])[0][0];
    return [...map.values()]
        .map(i => ({ ...i, name: top(i.spellings), muscle: top(i.muscles) }))
        .sort((x, y) => x.name.localeCompare(y.name, 'es'));
}

/** Grupo con el que el usuario suele registrar un ejercicio: su rutina manda, luego lo más reciente. */
export function knownMuscle(name, sessions, routine) {
    const key = normalizeExerciseName(name);
    if (!key) return null;
    const inRoutine = routineItems({ active: routine?.active }).find(e => normalizeExerciseName(e.name) === key);
    if (inRoutine) return resolveMuscleGroup(inRoutine.muscle);
    const sorted = [...(sessions || [])].sort((a, b) => (a.date < b.date ? 1 : -1));
    for (const s of sorted) {
        const ex = (s.exercises || []).find(e => normalizeExerciseName(e.name) === key);
        if (ex) return resolveMuscleGroup(ex.muscle);
    }
    return null;
}

/**
 * Hallazgos para revisar. Cada uno trae las claves afectadas y una propuesta.
 * @returns {Array<{id, reason, keys, name, muscle}>}
 */
export function findIssues(sessions, routine) {
    const catalog = buildCatalog(sessions, routine);
    const issues = [];
    const inMerge = new Set();

    for (let i = 0; i < catalog.length; i++) {
        for (let j = i + 1; j < catalog.length; j++) {
            const verdict = compareExercises(catalog[i].name, catalog[j].name);
            if (!verdict) continue;
            const [main] = [catalog[i], catalog[j]].sort((x, y) => y.count - x.count);
            inMerge.add(catalog[i].key).add(catalog[j].key);
            issues.push({
                id: [catalog[i].key, catalog[j].key].sort().join('|'),
                reason: verdict === 'igual' ? 'Mismo ejercicio con distinto nombre' : 'Posible duplicado: revisa si es el mismo',
                certain: verdict === 'igual',
                keys: [catalog[i].key, catalog[j].key],
                name: main.name,
                muscle: inferMuscle(main.name) || main.muscle
            });
        }
    }
    catalog.forEach(item => {
        const groups = Object.keys(item.muscles);
        const hint = inferMuscle(item.name);
        if (groups.length > 1) {
            issues.push({
                id: `${item.key}|grupos:${groups.sort().join(',')}`, reason: `Registrado en varios grupos: ${groups.join(' y ')}`,
                certain: true, keys: [item.key], name: item.name, muscle: hint || item.muscle
            });
        } else if (hint && hint !== item.muscle && !inMerge.has(item.key)) {
            issues.push({
                id: `${item.key}|hint:${hint}`, reason: `Está en ${item.muscle}, pero por su nombre parece ${hint}`,
                certain: false, keys: [item.key], name: item.name, muscle: hint
            });
        }
    });
    return issues.sort((a, b) => Number(b.certain) - Number(a.certain));
}

/**
 * Renombra y reclasifica. No muta la entrada; devuelve copias y las fechas modificadas.
 * Si en una misma sesión quedan dos registros con el nombre unificado, junta sus series.
 */
export function unifyExercises(sessions, routine, keys, name, muscle) {
    const targets = new Set(keys);
    const finalKey = normalizeExerciseName(name);
    const changedDates = [];
    const copy = JSON.parse(JSON.stringify(sessions || []));
    const newRoutine = JSON.parse(JSON.stringify(routine || { active: [], archived: [] }));
    let routineChanged = false;

    copy.forEach(session => {
        let changed = false;
        let renamed = false;
        (session.exercises || []).forEach(ex => {
            const key = normalizeExerciseName(ex.name);
            if (!targets.has(key) || (ex.name === name && ex.muscle === muscle)) return;
            if (key !== finalKey) renamed = true;
            ex.name = name;
            ex.muscle = muscle;
            changed = true;
        });
        if (renamed) {
            const merged = [];
            let first = null;
            session.exercises.forEach(ex => {
                if (normalizeExerciseName(ex.name) !== finalKey) return merged.push(ex);
                if (!first) { first = ex; return merged.push(ex); }
                first.sets = [...(first.sets || []), ...(ex.sets || [])];
                if (ex.note) first.note = [first.note, ex.note].filter(Boolean).join(' / ');
            });
            session.exercises = merged;
        }
        if (changed) changedDates.push(session.date);
    });
    routineItems(newRoutine).forEach(ex => {
        if (!targets.has(normalizeExerciseName(ex.name)) || (ex.name === name && ex.muscle === muscle)) return;
        ex.name = name;
        ex.muscle = muscle;
        routineChanged = true;
    });
    return { sessions: copy, routine: newRoutine, changedDates, routineChanged };
}
