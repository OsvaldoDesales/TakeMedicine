/* Casos de prueba automatizados de TakeMedicine. Ejecutar: node tests/tests.js */
const assert = require('assert');
const TM = require('../src/core.js');
const M = TM.MIN;
const T0 = new Date(2026, 11, 21, 0, 0, 0).getTime();          // 21-dic-2026 00:00
const at = (h, m = 0) => T0 + h * 60 * M + m * M;

function fresh(times = ['08:00'], stock = 30) {
  const s = TM.createStore();
  const med = TM.addMedication(s, { name: 'Metformina', dose: '850 mg', times, stock }).med;
  TM.generateDosesForDay(s, T0);
  return { s, med, dose: s.doses[0] };
}
const results = [];
function test(id, req, desc, fn) {
  try { fn(); results.push({ id, req, desc, ok: true }); }
  catch (e) { results.push({ id, req, desc, ok: false, err: e.message }); }
}

// ---- Pruebas unitarias ----
test('CP01', 'RF02', 'Registrar medicamento válido', () => {
  const s = TM.createStore();
  const r = TM.addMedication(s, { name: 'Losartán', dose: '50 mg', times: ['08:00', '20:00'], stock: 60 });
  assert.ok(r.ok); assert.strictEqual(s.meds.length, 1); assert.deepStrictEqual(s.meds[0].times, ['08:00', '20:00']);
});
test('CP02', 'RF02', 'Rechazar medicamento sin nombre, dosis u horario inválido', () => {
  const s = TM.createStore();
  assert.ok(!TM.addMedication(s, { name: '', dose: '1', times: ['08:00'], stock: 1 }).ok);
  assert.ok(!TM.addMedication(s, { name: 'A', dose: '', times: ['08:00'], stock: 1 }).ok);
  assert.ok(!TM.addMedication(s, { name: 'A', dose: '1', times: ['25:70'], stock: 1 }).ok);
  assert.ok(!TM.addMedication(s, { name: 'A', dose: '1', times: [], stock: 1 }).ok);
  assert.ok(!TM.addMedication(s, { name: 'A', dose: '1', times: ['08:00'], stock: -3 }).ok);
  assert.strictEqual(s.meds.length, 0);
});
test('CP03', 'RF02', 'Editar y eliminar medicamento', () => {
  const { s, med } = fresh();
  assert.ok(TM.updateMedication(s, med.id, { dose: '1000 mg' }).ok);
  assert.strictEqual(s.meds[0].dose, '1000 mg');
  assert.ok(!TM.updateMedication(s, med.id, { times: ['99:99'] }).ok);
  assert.ok(TM.deleteMedication(s, med.id)); assert.strictEqual(s.meds.length, 0);
  assert.strictEqual(s.doses.filter(d => d.status === 'pending').length, 0);
});
test('CP04', 'RF03', 'Generar tomas del día sin duplicarlas', () => {
  const { s } = fresh(['08:00', '14:00', '20:00']);
  assert.strictEqual(s.doses.length, 3);
  assert.strictEqual(TM.generateDosesForDay(s, T0), 0);
});
test('CP05', 'RF03/RNF03', 'Alarma local sin internet (modo avión) con retraso < 1 min', () => {
  const { s, dose } = fresh();
  TM.setOnline(s, false, at(7));
  assert.strictEqual(TM.tick(s, at(7, 59)).length, 0);              // antes de la hora no suena
  const ev = TM.tick(s, at(8, 0));                                   // a la hora exacta
  assert.ok(ev.some(e => e.type === 'notification' && e.doseId === dose.id));
  assert.ok((at(8, 0) - dose.scheduledAt) / M < 1);
});
test('CP06', 'RF04', 'Confirmar toma descuenta existencias y se guarda en historial', () => {
  const { s, med, dose } = fresh(['08:00'], 30);
  TM.tick(s, at(8, 0)); assert.ok(TM.confirmDose(s, dose.id, at(8, 2)).ok);
  assert.strictEqual(med.stock, 29); assert.strictEqual(TM.history(s)[0].estado, 'taken');
  assert.ok(!TM.confirmDose(s, dose.id, at(8, 3)).ok);               // no se confirma dos veces
  assert.strictEqual(med.stock, 29);
});
test('CP07', 'RF04', 'Posponer reprograma la toma; omitir la cierra', () => {
  const { s, dose } = fresh(['08:00', '20:00']);
  const original = dose.scheduledAt;
  TM.postponeDose(s, dose.id, 15); assert.strictEqual(dose.scheduledAt, original + 15 * M);
  assert.strictEqual(dose.status, 'pending');
  TM.skipDose(s, s.doses[1].id); assert.strictEqual(s.doses[1].status, 'skipped');
});
test('CP08', 'RF06', 'Escalamiento: notificación, alarma a 10 min y aviso a 30 min', () => {
  const { s, dose } = fresh();
  const c = TM.inviteCaregiver(s, { name: 'Ana', relation: 'Hija' }).caregiver; TM.acceptInvitation(s, c.id, at(7));
  assert.deepStrictEqual(TM.tick(s, at(8, 0)).map(e => e.type), ['notification']);
  assert.strictEqual(TM.tick(s, at(8, 9)).length, 0);
  assert.deepStrictEqual(TM.tick(s, at(8, 10)).map(e => e.type), ['alarm']);
  assert.strictEqual(TM.tick(s, at(8, 29)).length, 0);
  const ev = TM.tick(s, at(8, 30)); assert.deepStrictEqual(ev.map(e => e.type), ['caregiver_alert']);
  assert.strictEqual(TM.tick(s, at(9, 0)).length, 0);                // no repite el aviso
});
test('CP09', 'RF06', 'Si el paciente confirma a tiempo no se avisa al cuidador', () => {
  const { s, dose } = fresh();
  const c = TM.inviteCaregiver(s, { name: 'Ana' }).caregiver; TM.acceptInvitation(s, c.id, at(7));
  TM.tick(s, at(8, 0)); TM.confirmDose(s, dose.id, at(8, 20));
  assert.strictEqual(TM.tick(s, at(8, 45)).length, 0); assert.strictEqual(s.alerts.filter(a => a.type === 'missed').length, 0);
});
test('CP10', 'RF05', 'Sin consentimiento (invitado) o revocado no hay avisos', () => {
  const { s } = fresh();
  const c = TM.inviteCaregiver(s, { name: 'Luis' }).caregiver;       // invitado, sin aceptar
  TM.tick(s, at(8, 30)); assert.strictEqual(s.alerts.filter(a => a.type === 'missed').length, 0);
  const r = fresh(); const c2 = TM.inviteCaregiver(r.s, { name: 'Eva' }).caregiver; TM.acceptInvitation(r.s, c2.id, at(7));
  TM.revokeCaregiver(r.s, c2.id); TM.tick(r.s, at(8, 30));
  assert.strictEqual(r.s.alerts.filter(a => a.type === 'missed').length, 0);
});
test('CP11', 'RF06', 'Sin internet el aviso al cuidador se encola y se entrega al reconectar', () => {
  const { s } = fresh();
  const c = TM.inviteCaregiver(s, { name: 'Ana' }).caregiver; TM.acceptInvitation(s, c.id, at(7));
  TM.setOnline(s, false, at(7, 30));
  const ev = TM.tick(s, at(8, 30)); assert.strictEqual(ev[ev.length - 1].type, 'caregiver_alert_queued');
  assert.strictEqual(s.alerts.filter(a => a.type === 'missed').length, 0); assert.strictEqual(s.pendingAlerts.length, 1);
  const delivered = TM.setOnline(s, true, at(9, 0));
  assert.strictEqual(delivered.length, 1); assert.strictEqual(s.pendingAlerts.length, 0);
});
test('CP12', 'RF08', 'Alerta de resurtido con existencias para 5 días o menos', () => {
  const { s, dose } = fresh(['08:00'], 6);
  TM.confirmDose(s, dose.id, at(8, 1));                              // quedan 5 pastillas = 5 días
  assert.strictEqual(s.alerts.filter(a => a.type === 'refill').length, 1);
  const r = fresh(['08:00'], 30); TM.confirmDose(r.s, r.dose.id, at(8, 1));
  assert.strictEqual(r.s.alerts.filter(a => a.type === 'refill').length, 0);
});
test('CP13', 'RF07', 'Exportar historial en CSV con encabezados y datos', () => {
  const { s, dose } = fresh(); TM.confirmDose(s, dose.id, at(8, 5));
  const csv = TM.exportCSV(s).split('\n');
  assert.strictEqual(csv[0], 'fecha,hora,medicamento,dosis,estado,confirmada');
  assert.ok(csv[1].includes('Metformina') && csv[1].includes('taken'));
  assert.strictEqual(TM.adherence(s), 100);
});
// ---- Rendimiento ----
test('CP14', 'RNF02', 'Procesar 2,000 tomas en un ciclo del motor en menos de 200 ms', () => {
  const s = TM.createStore();
  for (let i = 0; i < 100; i++) TM.addMedication(s, { name: 'Med' + i, dose: '1', times: Array.from({ length: 20 }, (_, k) => String(k).padStart(2, '0') + ':00'), stock: 999 });
  TM.generateDosesForDay(s, T0); assert.strictEqual(s.doses.length, 2000);
  const t = process.hrtime.bigint(); TM.tick(s, at(23, 59)); const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(ms < 200, 'tardó ' + ms.toFixed(1) + ' ms'); results.push({ note: ms.toFixed(1) });
});

const real = results.filter(r => r.id);
for (const r of real) console.log((r.ok ? 'PASS' : 'FAIL') + ' ' + r.id + ' [' + r.req + '] ' + r.desc + (r.err ? ' -> ' + r.err : ''));
const ok = real.filter(r => r.ok).length;
console.log(`\nResultado: ${ok}/${real.length} casos aprobados`);
const note = results.find(r => r.note); if (note) console.log('Tiempo CP14: ' + note.note + ' ms');
require('fs').writeFileSync(__dirname + '/resultados.json', JSON.stringify({ total: real.length, aprobados: ok, casos: real, cp14ms: note && note.note }, null, 2));
process.exit(ok === real.length ? 0 : 1);
