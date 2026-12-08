import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
    calculate1RM,
    convertToKg,
    resolveMuscleGroup,
    getExercisePeakMetrics,
    getExerciseProgressData,
    calculateWeeklyVolume,
    calculateMuscleRecovery,
    generateProgressiveOverloadSuggestions
} from '../../src/modules/analytics.js';
import { escapeHTML, sanitizeText, normalizeExerciseName, isValidDateString, sanitizeDuration } from '../../src/utils/sanitize.js';
import { WorkoutsService, parseDateText } from '../../src/services/workouts.service.js';
import { lastSeen, userStatus } from '../../src/modules/panels.js';
import { compareExercises, inferMuscle, findIssues, unifyExercises, knownMuscle } from '../../src/modules/exercises.js';

const localISO = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return localISO(d); };

test('1RM Epley', () => {
    assert.equal(calculate1RM(100, 1), 100);
    assert.equal(calculate1RM(100, 10), 133.3);
    assert.equal(calculate1RM(0, 10), 0);
    assert.equal(calculate1RM(50, 0), 0);
});

test('conversión lbs → kg', () => {
    assert.ok(Math.abs(convertToKg(220.462, 'lbs') - 100) < 0.01);
    assert.equal(convertToKg(80, 'kg'), 80);
    assert.equal(convertToKg('abc', 'kg'), 0);
});

test('resolución de grupos musculares con alias y acentos', () => {
    assert.equal(resolveMuscleGroup('Bíceps'), 'Bicep');
    assert.equal(resolveMuscleGroup('Glúteos'), 'Pierna');
    assert.equal(resolveMuscleGroup('chest'), 'Pecho');
    assert.equal(resolveMuscleGroup('cardio'), null);
    assert.equal(resolveMuscleGroup(''), null);
});

test('pico de fuerza ignora drop sets', () => {
    const peak = getExercisePeakMetrics({
        sets: [
            { reps: 8, weight: 80, unit: 'kg' },
            { reps: 20, weight: 100, unit: 'kg', isDropSet: true }
        ]
    });
    assert.equal(peak.maxWeightKg, 80);
    assert.equal(peak.repsAtMax, 8);
});

test('progreso por ejercicio en orden cronológico y sin distinguir acentos', () => {
    const sessions = [
        { date: '2026-02-10', exercises: [{ name: 'Press Inclinado', muscle: 'Pecho', sets: [{ reps: 8, weight: 70, unit: 'kg' }] }] },
        { date: '2026-02-03', exercises: [{ name: 'press inclinado', muscle: 'Pecho', sets: [{ reps: 8, weight: 65, unit: 'kg' }] }] }
    ];
    const data = getExerciseProgressData(sessions, 'Press Inclinado');
    assert.deepEqual(data.maxWeightData, [65, 70]);
    assert.equal(data.labels.length, 2);
});

test('volumen semanal cuenta solo series efectivas de los últimos 7 días (fecha local)', () => {
    const sessions = [
        { date: daysAgo(0), exercises: [{ muscle: 'Pecho', sets: [{ reps: 8, weight: 60 }, { reps: 8, weight: 60 }, { reps: 12, weight: 40, isDropSet: true }] }] },
        { date: daysAgo(3), exercises: [{ muscle: 'Espalda', sets: [{ reps: 10, weight: 50 }] }] },
        { date: daysAgo(10), exercises: [{ muscle: 'Pierna', sets: [{ reps: 10, weight: 100 }] }] }
    ];
    const { counts, endDateStr } = calculateWeeklyVolume(sessions);
    assert.equal(counts.Pecho, 2);
    assert.equal(counts.Espalda, 1);
    assert.equal(counts.Pierna, 0);
    assert.equal(endDateStr, daysAgo(0));
});

test('mapa de recuperación', () => {
    const sessions = [
        { date: daysAgo(0), exercises: [{ muscle: 'Pecho', sets: [{ reps: 8, weight: 60 }] }] },
        { date: daysAgo(10), exercises: [{ muscle: 'Pierna', sets: [{ reps: 8, weight: 60 }] }] }
    ];
    const map = Object.fromEntries(calculateMuscleRecovery(sessions).map(r => [r.muscle, r.status]));
    assert.equal(map.Pecho, 'Fatigado');
    assert.equal(map.Pierna, 'Recuperado');
    assert.equal(map.Hombro, 'Sin datos');
});

test('sugerencias de sobrecarga progresiva', () => {
    const sessions = [{ date: daysAgo(1), exercises: [
        { name: 'Sentadilla', muscle: 'Pierna', sets: [{ reps: 12, weight: 100, unit: 'kg' }] },
        { name: 'Remo', muscle: 'Espalda', sets: [{ reps: 8, weight: 60, unit: 'kg' }] },
        { name: 'Press Militar', muscle: 'Hombro', sets: [{ reps: 4, weight: 50, unit: 'kg' }] }
    ] }];
    const byMuscle = Object.fromEntries(generateProgressiveOverloadSuggestions(sessions).map(s => [s.muscle, s]));
    assert.match(byMuscle.Pierna.suggestionText, /102\.5 kg/);
    assert.match(byMuscle.Espalda.suggestionText, /10 reps/);
    assert.match(byMuscle.Hombro.suggestionText, /Mantén/);
    assert.equal(generateProgressiveOverloadSuggestions([]).length, 0);
});

test('sanitización y escape HTML', () => {
    assert.equal(escapeHTML(`<img src=x onerror="a('b')">`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;');
    assert.equal(sanitizeText('  hola\u0007 mundo  '), 'hola mundo');
    assert.equal(sanitizeText('x'.repeat(300), 10).length, 10);
    assert.equal(normalizeExerciseName('  Curl Bíceps '), 'curl biceps');
});

test('validación de fechas y duraciones', () => {
    assert.equal(isValidDateString('2026-11-28'), true);
    assert.equal(isValidDateString('28/11/2026'), false);
    assert.equal(sanitizeDuration('1:15:00'), '1:15:00');
    assert.equal(sanitizeDuration('45'), '45:00');
    assert.equal(sanitizeDuration('abc'), null);
});

test('fechas de texto del Excel (DD/MM/AAAA y ISO)', () => {
    assert.equal(parseDateText('2026-03-05'), '2026-03-05');
    assert.equal(parseDateText('05/03/2026'), '2026-03-05');
    assert.equal(parseDateText('5-3-26'), '2026-03-05');
    assert.equal(parseDateText('99/99/2026'), null);
});

test('sanitizeExercises limita valores y normaliza unidades', () => {
    const [ex] = WorkoutsService.sanitizeExercises([{
        name: '', muscle: '', note: 'ok',
        sets: [{ reps: '9999', weight: '-5', unit: 'LBS', isDropSet: 1 }]
    }]);
    assert.equal(ex.name, 'Ejercicio sin nombre');
    assert.equal(ex.muscle, 'General');
    assert.deepEqual(ex.sets[0], { reps: 500, weight: 0, unit: 'lbs', isDropSet: true });
    assert.deepEqual(WorkoutsService.sanitizeExercises(null), []);
});

test('revisor: distingue duplicados de variantes reales', () => {
    const same = [['Press Inclinado', 'press inclinados'], ['Curl de bicep con mancuerna', 'Curl bíceps mancuernas'], ['Elevaciones laterales', 'Elevación lateral'], ['Jalon al pecho', 'Jalón pecho'], ['Press militar', 'Press miltar']];
    const maybe = [['Press Inclinado', 'Press inclinado con barra']];
    const different = [['Press inclinado', 'Press declinado'], ['Press', 'Press militar'], ['Aductor', 'Abductor'], ['Curl con barra', 'Curl con mancuerna'], ['Extensión de tríceps', 'Extensión de cuádriceps'], ['Sentadilla', 'Sentadilla hack']];
    same.forEach(p => assert.equal(compareExercises(...p), 'igual', p.join(' / ')));
    maybe.forEach(p => assert.equal(compareExercises(...p), 'posible', p.join(' / ')));
    different.forEach(p => assert.equal(compareExercises(...p), null, p.join(' / ')));
});

test('revisor: grupo sugerido por el nombre', () => {
    assert.equal(inferMuscle('Press militar con barra'), 'Hombro');
    assert.equal(inferMuscle('Press Inclinado'), 'Pecho');
    assert.equal(inferMuscle('Jalón al pecho en polea'), 'Espalda');
    assert.equal(inferMuscle('Curl femoral'), 'Pierna');
    assert.equal(inferMuscle('Press'), null);
});

test('revisor: unificar no muta la entrada, conserva series y actualiza la rutina', () => {
    const set = { reps: 8, weight: 20, unit: 'kg', isDropSet: false };
    const sessions = [{ date: '2026-01-01', exercises: [
        { name: 'Press militar', muscle: 'Pecho', sets: [set] },
        { name: 'Press miltar', muscle: 'Hombro', sets: [set], note: 'x' },
        { name: 'Remo', muscle: 'Espalda', sets: [set] }] }, { date: '2026-01-02', exercises: [{ name: 'Remo', muscle: 'Espalda', sets: [set] }] }];
    const routine = { active: [{ id: '1', day: 'Lunes', muscle: 'Pecho', name: 'press militar' }], archived: [] };
    const frozen = JSON.stringify([sessions, routine]);
    const issues = findIssues(sessions, routine);
    assert.ok(issues.some(i => i.keys.length === 2 && i.muscle === 'Hombro'));
    const r = unifyExercises(sessions, routine, ['press militar', 'press miltar'], 'Press militar', 'Hombro');
    assert.equal(JSON.stringify([sessions, routine]), frozen);
    assert.deepEqual(r.changedDates, ['2026-01-01']);
    assert.equal(r.sessions[0].exercises.length, 2);
    assert.equal(r.sessions[0].exercises[0].sets.length, 2);
    assert.equal(r.routine.active[0].muscle, 'Hombro');
    assert.equal(knownMuscle('PRESS MILITAR', r.sessions, r.routine), 'Hombro');
    assert.deepEqual(findIssues(r.sessions, r.routine), []);
});

test('Superadmin: el estado usa la señal más reciente (actividad, inicio de sesión o entreno)', () => {
    const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
    // Entrenó antes de que existiera la medición de uso: no es "Nunca entró"
    const veterano = { last_activity_at: null, last_sign_in_at: daysAgo(40), last_session: daysAgo(3).slice(0, 10), sessions_total: 20 };
    assert.equal(userStatus(veterano).id, 'activo');
    assert.equal(lastSeen(veterano).slice(0, 10), daysAgo(3).slice(0, 10));
    assert.equal(userStatus({ sessions_total: 0 }).id, 'nunca');
    assert.equal(userStatus({ last_sign_in_at: daysAgo(1), sessions_total: 0 }).id, 'sin_entrenar');
    assert.equal(userStatus({ last_sign_in_at: daysAgo(10), sessions_total: 2 }).id, 'riesgo');
    assert.equal(userStatus({ last_activity_at: daysAgo(45), sessions_total: 2 }).id, 'inactivo');
});
