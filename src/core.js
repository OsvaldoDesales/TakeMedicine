/* TakeMedicine - Núcleo de lógica (independiente de la interfaz).
 * Funciona en navegador (window.TM) y en Node (module.exports). */
(function (root) {
  'use strict';
  const MIN = 60 * 1000;
  const CFG = { REPEAT_ALARM_MIN: 10, ALERT_CAREGIVER_MIN: 30, REFILL_DAYS: 5 };

  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;

  function createStore() {
    return { meds: [], caregivers: [], doses: [], alerts: [], pendingAlerts: [], log: [], online: true, seq: 1 };
  }
  const nid = (s, p) => p + (s.seq++);

  // ---------- Medicamentos (RF02) ----------
  function validateMedication(m) {
    const errors = [];
    if (!m || !m.name || !String(m.name).trim()) errors.push('El nombre es obligatorio');
    if (!m || !m.dose || !String(m.dose).trim()) errors.push('La dosis es obligatoria');
    if (!m || !Array.isArray(m.times) || m.times.length === 0) errors.push('Se requiere al menos un horario');
    else if (m.times.some(t => !timeRe.test(t))) errors.push('Horario con formato inválido (HH:MM)');
    if (m && (!Number.isInteger(m.stock) || m.stock < 0)) errors.push('Las existencias deben ser un entero >= 0');
    if (m && m.pillsPerDose !== undefined && (!Number.isInteger(m.pillsPerDose) || m.pillsPerDose < 1)) errors.push('Unidades por toma inválidas');
    return errors;
  }
  function addMedication(s, m) {
    const errors = validateMedication(m);
    if (errors.length) return { ok: false, errors };
    const med = { id: nid(s, 'm'), name: m.name.trim(), dose: m.dose.trim(), stock: m.stock,
      pillsPerDose: m.pillsPerDose || 1, times: [...new Set(m.times)].sort(), active: true };
    s.meds.push(med);
    return { ok: true, med };
  }
  function updateMedication(s, id, patch) {
    const med = s.meds.find(x => x.id === id);
    if (!med) return { ok: false, errors: ['Medicamento no encontrado'] };
    const merged = Object.assign({}, med, patch);
    const errors = validateMedication(merged);
    if (errors.length) return { ok: false, errors };
    Object.assign(med, merged, { times: [...new Set(merged.times)].sort() });
    return { ok: true, med };
  }
  function deleteMedication(s, id) {
    const i = s.meds.findIndex(x => x.id === id);
    if (i < 0) return false;
    s.meds.splice(i, 1);
    s.doses = s.doses.filter(d => d.medId !== id || d.status !== 'pending');
    return true;
  }

  // ---------- Tomas programadas (RF03) ----------
  function dayStart(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function generateDosesForDay(s, ts) {
    const base = dayStart(ts);
    let created = 0;
    for (const med of s.meds) {
      if (!med.active) continue;
      for (const t of med.times) {
        const [h, m] = t.split(':').map(Number);
        const at = base + h * 60 * MIN + m * MIN;
        if (s.doses.some(d => d.medId === med.id && d.scheduledAt === at)) continue;
        s.doses.push({ id: nid(s, 'd'), medId: med.id, scheduledAt: at, status: 'pending',
          confirmedAt: null, notified: false, alarmRepeated: false, caregiverAlerted: false });
        created++;
      }
    }
    return created;
  }

  // ---------- Cuidadores y consentimiento (RF05) ----------
  function inviteCaregiver(s, { name, relation }) {
    if (!name || !name.trim()) return { ok: false, errors: ['El nombre del cuidador es obligatorio'] };
    const c = { id: nid(s, 'c'), name: name.trim(), relation: relation || '', status: 'invited', consentAt: null };
    s.caregivers.push(c);
    return { ok: true, caregiver: c };
  }
  function acceptInvitation(s, id, now) {
    const c = s.caregivers.find(x => x.id === id);
    if (!c || c.status !== 'invited') return false;
    c.status = 'active'; c.consentAt = now; return true;
  }
  function revokeCaregiver(s, id) {
    const c = s.caregivers.find(x => x.id === id);
    if (!c) return false;
    c.status = 'revoked';
    s.pendingAlerts = s.pendingAlerts.filter(a => a.caregiverId !== id);
    return true;
  }
  const activeCaregivers = s => s.caregivers.filter(c => c.status === 'active');

  // ---------- Confirmación (RF04) ----------
  function findDose(s, id) { return s.doses.find(d => d.id === id); }
  function confirmDose(s, id, now) {
    const d = findDose(s, id);
    if (!d || d.status === 'taken') return { ok: false };
    d.status = 'taken'; d.confirmedAt = now;
    const med = s.meds.find(m => m.id === d.medId);
    if (med) {
      med.stock = Math.max(0, med.stock - med.pillsPerDose);
      checkRefill(s, med, now);
    }
    return { ok: true, dose: d };
  }
  function skipDose(s, id) {
    const d = findDose(s, id);
    if (!d || d.status === 'taken') return { ok: false };
    d.status = 'skipped'; return { ok: true, dose: d };
  }
  function postponeDose(s, id, minutes) {
    const d = findDose(s, id);
    if (!d || d.status === 'taken' || d.status === 'skipped') return { ok: false };
    d.scheduledAt += (minutes || 15) * MIN;
    d.status = 'pending'; d.notified = false; d.alarmRepeated = false; d.caregiverAlerted = false;
    return { ok: true, dose: d };
  }

  // ---------- Resurtido (RF08) ----------
  function daysOfStock(med) {
    const perDay = med.times.length * med.pillsPerDose;
    return perDay === 0 ? Infinity : Math.floor(med.stock / perDay);
  }
  function checkRefill(s, med, now) {
    if (daysOfStock(med) <= CFG.REFILL_DAYS && !s.alerts.some(a => a.type === 'refill' && a.medId === med.id && !a.resolved)) {
      s.alerts.push({ id: nid(s, 'a'), type: 'refill', medId: med.id, at: now,
        text: `Quedan existencias para ${daysOfStock(med)} día(s) de ${med.name}` });
      return true;
    }
    return false;
  }

  // ---------- Motor de escalamiento (RF03, RF06) ----------
  // Se invoca periódicamente con la hora actual. No requiere internet para la alarma local.
  function tick(s, now) {
    const events = [];
    for (const d of s.doses) {
      if (d.status !== 'pending') continue;
      const elapsed = (now - d.scheduledAt) / MIN;
      const med = s.meds.find(m => m.id === d.medId);
      if (!med || elapsed < 0) continue;
      if (!d.notified) { d.notified = true; events.push({ type: 'notification', doseId: d.id, med: med.name }); s.log.push({ at: now, type: 'notification', doseId: d.id }); }
      if (elapsed >= CFG.REPEAT_ALARM_MIN && !d.alarmRepeated) { d.alarmRepeated = true; events.push({ type: 'alarm', doseId: d.id, med: med.name }); s.log.push({ at: now, type: 'alarm', doseId: d.id }); }
      if (elapsed >= CFG.ALERT_CAREGIVER_MIN && !d.caregiverAlerted) {
        d.caregiverAlerted = true;
        for (const c of activeCaregivers(s)) {
          const alert = { id: nid(s, 'a'), type: 'missed', caregiverId: c.id, doseId: d.id, medId: med.id,
            createdAt: now, delivered: false,
            text: `${med.name} (${med.dose}) programado a las ${fmt(d.scheduledAt)} sin confirmar` };
          if (s.online) { alert.delivered = true; alert.deliveredAt = now; s.alerts.push(alert); events.push({ type: 'caregiver_alert', alert }); }
          else { s.pendingAlerts.push(alert); events.push({ type: 'caregiver_alert_queued', alert }); }
        }
      }
    }
    return events;
  }
  function setOnline(s, online, now) {
    s.online = online;
    const delivered = [];
    if (online) {
      while (s.pendingAlerts.length) {
        const a = s.pendingAlerts.shift();
        a.delivered = true; a.deliveredAt = now; s.alerts.push(a); delivered.push(a);
      }
    }
    return delivered;
  }

  // ---------- Historial (RF07) ----------
  function history(s) {
    return s.doses.filter(d => d.status !== 'pending').sort((a, b) => a.scheduledAt - b.scheduledAt).map(d => {
      const med = s.meds.find(m => m.id === d.medId) || { name: '(eliminado)', dose: '' };
      return { fecha: fmtDate(d.scheduledAt), hora: fmt(d.scheduledAt), medicamento: med.name, dosis: med.dose,
        estado: d.status, confirmada: d.confirmedAt ? fmt(d.confirmedAt) : '' };
    });
  }
  function exportCSV(s) {
    const rows = history(s);
    const head = ['fecha', 'hora', 'medicamento', 'dosis', 'estado', 'confirmada'];
    const esc = v => '"' + String(v).replace(/"/g, '""') + '"';
    return [head.join(',')].concat(rows.map(r => head.map(h => esc(r[h])).join(','))).join('\n');
  }
  function adherence(s) {
    const done = s.doses.filter(d => d.status !== 'pending');
    if (!done.length) return null;
    return Math.round(100 * done.filter(d => d.status === 'taken').length / done.length);
  }

  function pad(n) { return String(n).padStart(2, '0'); }
  function fmt(ts) { const d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function fmtDate(ts) { const d = new Date(ts); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  const api = { CFG, MIN, createStore, validateMedication, addMedication, updateMedication, deleteMedication,
    generateDosesForDay, inviteCaregiver, acceptInvitation, revokeCaregiver, confirmDose, skipDose, postponeDose,
    daysOfStock, tick, setOnline, history, exportCSV, adherence, fmt, fmtDate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TM = api;
})(typeof window !== 'undefined' ? window : globalThis);
