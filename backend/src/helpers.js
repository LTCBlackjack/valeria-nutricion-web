const crypto = require('crypto');

const ALL_SLOTS = ['13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00'];
const HOLD_MINUTES = 15;
const MIN_ADVANCE_HOURS = 2;

const TARIFAS = {
  virtual: { primera: 650.0, seguimiento: 400.0, reset30: 1790.0, paquete3: 1050.0, paquete5: 1650.0 },
  presencial: { primera: 750.0, seguimiento: 750.0, reset30: 2190.0, paquete3: 1950.0, paquete5: 3100.0 },
};

const TYPES = {
  primera: 'Primera Consulta (Valoración Inicial)',
  seguimiento: 'Consulta de Seguimiento',
  reset30: 'Programa RESET 30 (1ª consulta + 2 seguimientos)',
  paquete3: 'Paquete de 3 Seguimientos',
  paquete5: 'Paquete de 5 Seguimientos',
};

const MODALITIES = {
  virtual: 'Virtual (Videollamada Google Meet)',
  presencial: 'Presencial en Consultorio',
};

const MONTH_NAMES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const DAY_NAMES = [
  'Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado',
];

function slotLabel(h) {
  const hr = parseInt(String(h || '13:00').split(':')[0], 10);
  const start = `${String(hr).padStart(2, '0')}:00`;
  const end = `${String(hr + 1).padStart(2, '0')}:00`;
  return `${start} – ${end}`;
}

function formatDateLabels(dateISO) {
  const clean = String(dateISO || '').slice(0, 10);
  const [yStr, mStr, dStr] = clean.split('-');
  const year = Number(yStr);
  const month = Number(mStr) - 1; // 0-indexed para coincidir con js/store.js
  const day = Number(dStr);
  const dow = new Date(year, month, day).getDay();
  const dateLabel = `${day} ${MONTH_NAMES[month].slice(0, 3)} ${year}`;
  const fullDateLabel = `${DAY_NAMES[dow]} ${day} de ${MONTH_NAMES[month]}, ${year}`;
  return { year, month, day, dateLabel, fullDateLabel };
}

function getDatePartsInMexicoCity(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(now)) {
    parts[p.type] = p.value;
  }
  const hour = Number(parts.hour === '24' ? 0 : parts.hour);
  return {
    year: Number(parts.year),
    month: Number(parts.month) - 1,
    day: Number(parts.day),
    hour,
    minute: Number(parts.minute),
    isoDate: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

function diffHoursFromNowMexicoCity(dateISO, horaStr) {
  const nowParts = getDatePartsInMexicoCity();
  const nowUtcMs = Date.UTC(nowParts.year, nowParts.month, nowParts.day, nowParts.hour, nowParts.minute, 0);
  const [y, m, d] = String(dateISO).slice(0, 10).split('-').map(Number);
  const [hh, mm] = String(horaStr || '13:00').split(':').map(Number);
  const apptUtcMs = Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0);
  return (apptUtcMs - nowUtcMs) / 3600000;
}

function generateFolio() {
  const num = crypto.randomInt(1000, 10000);
  return `VT-${num}`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mapSpecialtyRow(row) {
  const rawTag = String(row.etiqueta || 'hoja|Especialidad');
  const sepIdx = rawTag.indexOf('|');
  const icon = sepIdx >= 0 ? rawTag.slice(0, sepIdx) : 'hoja';
  const tag = sepIdx >= 0 ? rawTag.slice(sepIdx + 1) : rawTag;
  return {
    id: row.id,
    icon,
    tag,
    title: row.titulo,
    desc: row.descripcion,
    priceText: row.precio_texto,
    type: row.tipo_preseleccion || 'primera',
    visible: Boolean(row.activa),
  };
}

function mapBookingRow(row) {
  const dt = formatDateLabels(row.fecha_cita);
  const mod = row.modalidad === 'presencial' ? 'presencial' : 'virtual';
  const allowedTypes = ['primera', 'seguimiento', 'reset30', 'paquete3', 'paquete5'];
  const type = allowedTypes.includes(row.tipo_consulta) ? row.tipo_consulta : 'primera';

  let proposedReschedule = null;
  if (row.reprogramacion_estado === 'propuesta_pendiente' && row.fecha_propuesta && row.hora_propuesta) {
    const propDt = formatDateLabels(row.fecha_propuesta);
    proposedReschedule = {
      year: propDt.year,
      month: propDt.month,
      day: propDt.day,
      dateLabel: propDt.dateLabel,
      fullDateLabel: propDt.fullDateLabel,
      time: row.hora_propuesta,
      reason: row.motivo_reprogramacion || '',
      proposedAt: row.actualizado_en ? new Date(row.actualizado_en).toISOString() : new Date().toISOString(),
      status: 'pending',
    };
  }

  let rescheduleStatusLabel = '';
  if (row.reprogramacion_estado === 'propuesta_pendiente') {
    rescheduleStatusLabel = 'Propuesta enviada (esperando confirmación)';
  } else if (row.reprogramacion_estado === 'confirmada_paciente') {
    rescheduleStatusLabel = 'Nueva fecha confirmada por paciente';
  } else if (row.reprogramacion_estado === 'cambio_libre_habilitado') {
    rescheduleStatusLabel = 'Reprogramación habilitada para paciente';
  }

  return {
    folio: row.folio,
    patientName: row.paciente_nombre,
    patientEmail: String(row.paciente_email || '').toLowerCase(),
    patientPhone: row.paciente_telefono || '',
    patientGender: row.paciente_genero === 'masculino' ? 'masculino' : 'femenino',
    type,
    typeLabel: TYPES[type],
    modality: mod,
    modalityLabel: MODALITIES[mod],
    focus: row.enfoque_clinico || 'Valoración General',
    serviceName: row.servicio,
    year: dt.year,
    month: dt.month,
    day: dt.day,
    dateISO: String(row.fecha_cita).slice(0, 10),
    dateLabel: dt.dateLabel,
    fullDateLabel: dt.fullDateLabel,
    time: row.hora_cita,
    price: Number(row.monto_mxn || 0),
    notes: row.notas || '',
    status: row.estado_pago,
    questionnaireDone: Boolean(row.cuestionario_completado),
    proposedReschedule,
    rescheduleAllowed:
      row.reprogramacion_estado === 'propuesta_pendiente' ||
      row.reprogramacion_estado === 'cambio_libre_habilitado',
    emergencyReason: row.motivo_reprogramacion || '',
    previousDateLabel: row.fecha_anterior || '',
    rescheduleConfirmedByPatient: row.reprogramacion_estado === 'confirmada_paciente',
    rescheduleStatusLabel,
    completed: Boolean(row.consulta_terminada),
    clinicalNotes: row.indicaciones_clinicas || '',
    completedAt: row.terminada_en ? new Date(row.terminada_en).toISOString() : null,
    surveySentAt: row.terminada_en ? new Date(row.terminada_en).toISOString() : null,
    consentPrivacyAcceptedAt: row.consentimiento_privacidad_en
      ? new Date(row.consentimiento_privacidad_en).toISOString()
      : null,
    consentPoliciesAcceptedAt: row.consentimiento_politicas_en
      ? new Date(row.consentimiento_politicas_en).toISOString()
      : null,
    reminder24hSent: Boolean(row.recordatorio_24h_enviado),
    reminder2hSent: Boolean(row.recordatorio_2h_enviado),
    reminder24hSentAt: row.recordatorio_24h_enviado ? 'sent' : null,
    reminder2hSentAt: row.recordatorio_2h_enviado ? 'sent' : null,
    createdAt: row.creado_en ? new Date(row.creado_en).toISOString() : null,
  };
}

function mapSurveyRow(row) {
  return {
    id: `sv-${row.id}`,
    folio: row.folio_reserva,
    patientName: row.paciente_nombre,
    patientEmail: String(row.paciente_email || '').toLowerCase(),
    rating: Number(row.calificacion_general || 5),
    clarityRating: Number(row.calificacion_claridad || 5),
    nps: Number(row.nps ?? 10),
    improvementComment: row.area_mejora || '',
    reviewQuote: row.comentario_resena || '',
    allowPublish: Boolean(row.autoriza_publicar),
    submittedAt: row.enviado_en ? new Date(row.enviado_en).toISOString() : null,
  };
}

function mapResponseRow(row) {
  return {
    id: `resp-${row.id}`,
    folio: row.folio_reserva,
    patientEmail: String(row.paciente_email || '').toLowerCase(),
    patientName: row.paciente_nombre,
    answers: row.respuestas_json || {},
    healthDataConsentAt: row.consentimiento_salud_en
      ? new Date(row.consentimiento_salud_en).toISOString()
      : null,
    submittedAt: row.enviado_en ? new Date(row.enviado_en).toISOString() : null,
  };
}

function mapQuestionRow(row) {
  const meta = row.meta_json || {};
  return {
    id: row.codigo,
    label: row.etiqueta,
    type: row.tipo,
    options: row.opciones_json || undefined,
    required: Boolean(row.obligatoria),
    ...meta,
  };
}

function buildScheduleMaps({ weeklyRows, overrideRows, blockedRows, holdRows }) {
  const weeklyDays = weeklyRows.filter((r) => r.activo).map((r) => Number(r.dia_semana)).sort((a, b) => a - b);
  const dayOverrides = {};
  for (const r of overrideRows) {
    dayOverrides[String(r.fecha).slice(0, 10)] = Boolean(r.habilitado);
  }
  const blockedSlots = {};
  for (const r of blockedRows) {
    const dk = String(r.fecha).slice(0, 10);
    if (!blockedSlots[dk]) blockedSlots[dk] = [];
    if (!blockedSlots[dk].includes(r.hora)) blockedSlots[dk].push(r.hora);
  }
  const holds = {};
  for (const r of holdRows) {
    const dk = String(r.fecha).slice(0, 10);
    if (!holds[dk]) holds[dk] = [];
    holds[dk].push({
      time: r.hora,
      token: r.hold_token,
      expiresAt: new Date(r.expira_en).getTime(),
    });
  }
  return { weeklyDays, dayOverrides, blockedSlots, holds };
}

function isValidIsoDate(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

module.exports = {
  ALL_SLOTS,
  HOLD_MINUTES,
  MIN_ADVANCE_HOURS,
  TARIFAS,
  TYPES,
  MODALITIES,
  MONTH_NAMES,
  DAY_NAMES,
  slotLabel,
  formatDateLabels,
  getDatePartsInMexicoCity,
  diffHoursFromNowMexicoCity,
  generateFolio,
  escapeHtml,
  mapSpecialtyRow,
  mapBookingRow,
  mapSurveyRow,
  mapResponseRow,
  mapQuestionRow,
  buildScheduleMaps,
  isValidIsoDate,
};
