require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const { query, withTransaction, initDb } = require('./db');
const {
  signToken,
  requireAdmin,
  requirePatient,
  loginLimiter,
  apiLimiter,
} = require('./auth');
const {
  ALL_SLOTS,
  HOLD_MINUTES,
  MIN_ADVANCE_HOURS,
  TARIFAS,
  TYPES,
  formatDateLabels,
  diffHoursFromNowMexicoCity,
  generateFolio,
  mapSpecialtyRow,
  mapBookingRow,
  mapSurveyRow,
  mapResponseRow,
  mapQuestionRow,
  buildScheduleMaps,
  isValidIsoDate,
  slotLabel,
} = require('./helpers');
const {
  sendBookingConfirmationEmails,
  sendRescheduleEmail,
  sendSurveyInviteEmail,
  getSiteUrl,
} = require('./mailer');

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.set('trust proxy', 1);
app.use(helmet());

const corsOriginsRaw = (process.env.CORS_ORIGIN || '').trim();
const allowedOrigins = corsOriginsRaw
  ? corsOriginsRaw.split(',').map((s) => s.trim()).filter(Boolean)
  : [];

app.use(
  cors({
    origin(origin, cb) {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        return cb(null, true);
      }
      return cb(new Error('Origen no permitido por CORS'));
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '2mb' }));
app.use('/api', apiLimiter);

async function pruneExpiredHolds(clientOrDb = { query }) {
  await clientOrDb.query('DELETE FROM horarios_bloqueo_temporal WHERE expira_en < NOW()');
}

async function fetchScheduleState() {
  await pruneExpiredHolds();
  const [weeklyRes, overrideRes, blockedRes, holdRes] = await Promise.all([
    query('SELECT dia_semana, activo FROM horario_semanal_base ORDER BY dia_semana ASC'),
    query('SELECT fecha, habilitado FROM dias_excepcion ORDER BY fecha ASC'),
    query('SELECT fecha, hora FROM horarios_bloqueados ORDER BY fecha ASC, hora ASC'),
    query('SELECT fecha, hora, hold_token, expira_en FROM horarios_bloqueo_temporal WHERE expira_en >= NOW() ORDER BY fecha ASC, hora ASC'),
  ]);
  return buildScheduleMaps({
    weeklyRows: weeklyRes.rows,
    overrideRows: overrideRes.rows,
    blockedRows: blockedRes.rows,
    holdRows: holdRes.rows,
  });
}

async function isDayEnabledInDb(dateISO) {
  const excRes = await query(
    'SELECT habilitado FROM dias_excepcion WHERE fecha = $1 LIMIT 1',
    [dateISO]
  );
  if (excRes.rows.length > 0) {
    return Boolean(excRes.rows[0].habilitado);
  }
  const [y, m, d] = String(dateISO).slice(0, 10).split('-').map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  const baseRes = await query(
    'SELECT activo FROM horario_semanal_base WHERE dia_semana = $1 LIMIT 1',
    [dow]
  );
  if (baseRes.rows.length > 0) {
    return Boolean(baseRes.rows[0].activo);
  }
  return [2, 4, 5].includes(dow);
}

async function createUniqueFolio(clientOrDb = { query }) {
  for (let i = 0; i < 8; i += 1) {
    const candidate = generateFolio();
    const res = await clientOrDb.query('SELECT 1 FROM reservas WHERE folio = $1 LIMIT 1', [candidate]);
    if (res.rows.length === 0) return candidate;
  }
  return `VT-${Date.now().toString().slice(-6)}`;
}

// ============================================================================
// HEALTHCHECK & BOOTSTRAP PÚBLICO
// ============================================================================
app.get('/api/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    return res.json({ ok: true, status: 'healthy', db: 'connected', ts: new Date().toISOString() });
  } catch (err) {
    return res.status(500).json({ ok: false, status: 'error', error: err.message });
  }
});

app.get('/api/public/bootstrap', async (_req, res) => {
  try {
    const [schedule, specRes, qRes] = await Promise.all([
      fetchScheduleState(),
      query('SELECT * FROM especialidades ORDER BY orden ASC, id ASC'),
      query('SELECT * FROM cuestionario_preguntas WHERE activa = TRUE ORDER BY orden ASC, codigo ASC'),
    ]);
    return res.json({
      ok: true,
      schedule,
      specialties: specRes.rows.map(mapSpecialtyRow),
      customQuestionnaire: qRes.rows.length > 0 ? qRes.rows.map(mapQuestionRow) : null,
      holdMinutes: HOLD_MINUTES,
    });
  } catch (err) {
    console.error('[BOOTSTRAP]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo cargar la configuración.' });
  }
});

// ============================================================================
// BLOQUEO TEMPORAL DE HORARIOS (15 MINUTOS)
// ============================================================================
app.post('/api/holds', async (req, res) => {
  try {
    const dateISO = String(req.body.dateISO || '').trim();
    const timeSlot = String(req.body.timeSlot || '').trim();
    const holdToken = String(req.body.holdToken || '').trim() || crypto.randomBytes(16).toString('hex');

    if (!isValidIsoDate(dateISO) || !ALL_SLOTS.includes(timeSlot)) {
      return res.status(400).json({ ok: false, error: 'Fecha u horario no válido.' });
    }
    if (!(await isDayEnabledInDb(dateISO))) {
      return res.status(409).json({
        ok: false,
        error: 'Este día no está habilitado en la agenda de la Lic. Valeria. Por favor elige otro día.',
      });
    }
    if (diffHoursFromNowMexicoCity(dateISO, timeSlot) < MIN_ADVANCE_HOURS) {
      return res.status(400).json({ ok: false, error: 'El horario debe tener al menos 2 horas de anticipación.' });
    }

    await pruneExpiredHolds();

    const blockedRes = await query(
      'SELECT 1 FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2 LIMIT 1',
      [dateISO, timeSlot]
    );
    if (blockedRes.rows.length > 0) {
      return res.status(409).json({ ok: false, error: 'Este horario ya fue ocupado. Por favor elige otro.' });
    }

    const otherHoldRes = await query(
      'SELECT 1 FROM horarios_bloqueo_temporal WHERE fecha = $1 AND hora = $2 AND expira_en >= NOW() AND hold_token <> $3 LIMIT 1',
      [dateISO, timeSlot, holdToken]
    );
    if (otherHoldRes.rows.length > 0) {
      return res.status(409).json({
        ok: false,
        error: 'Otra paciente está completando su pago en este horario. Intenta en unos minutos o elige otro.',
      });
    }

    // Liberar cualquier hold previo de esta misma sesión antes de apartar el nuevo
    await query('DELETE FROM horarios_bloqueo_temporal WHERE hold_token = $1', [holdToken]);

    const expiresAt = new Date(Date.now() + HOLD_MINUTES * 60 * 1000);
    await query(
      `INSERT INTO horarios_bloqueo_temporal (fecha, hora, hold_token, expira_en)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (fecha, hora)
       DO UPDATE SET hold_token = EXCLUDED.hold_token, expira_en = EXCLUDED.expira_en`,
      [dateISO, timeSlot, holdToken, expiresAt.toISOString()]
    );

    return res.json({
      ok: true,
      holdToken,
      dateISO,
      timeSlot,
      expiresAt: expiresAt.getTime(),
      expiresAtISO: expiresAt.toISOString(),
    });
  } catch (err) {
    console.error('[HOLDS/POST]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo apartar el horario.' });
  }
});

app.delete('/api/holds/:holdToken', async (req, res) => {
  try {
    const holdToken = String(req.params.holdToken || '').trim();
    if (holdToken) {
      await query('DELETE FROM horarios_bloqueo_temporal WHERE hold_token = $1', [holdToken]);
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error('[HOLDS/DELETE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo liberar el apartado.' });
  }
});

// ============================================================================
// MERCADO PAGO CHECKOUT PRO + WEBHOOK
// ============================================================================
app.post('/api/checkout/preferencia', async (req, res) => {
  try {
    const body = req.body || {};
    const patientName = String(body.patientName || '').trim();
    const patientEmail = String(body.patientEmail || '').trim().toLowerCase();
    const patientPhone = String(body.patientPhone || '').trim();
    const patientGender = String(body.patientGender || '').trim().toLowerCase() === 'masculino' ? 'masculino' : 'femenino';
    const allowedTypes = ['primera', 'seguimiento', 'reset30', 'paquete3', 'paquete5'];
    const type = allowedTypes.includes(body.type) ? body.type : 'primera';
    const modality = body.modality === 'presencial' ? 'presencial' : 'virtual';
    const focus = String(body.focus || 'Valoración General').trim();
    const dateISO = String(body.dateISO || '').trim();
    const timeSlot = String(body.timeSlot || '').trim();
    const notes = String(body.notes || '').trim();
    const holdToken = String(body.holdToken || '').trim() || crypto.randomBytes(16).toString('hex');
    const consentPrivacy = body.consentPrivacyAcceptedAt ? new Date(body.consentPrivacyAcceptedAt) : new Date();
    const consentPolicies = body.consentPoliciesAcceptedAt ? new Date(body.consentPoliciesAcceptedAt) : new Date();

    if (!patientName || !patientEmail || !patientPhone) {
      return res.status(400).json({ ok: false, error: 'Completa nombre, correo electrónico y teléfono.' });
    }
    if (!isValidIsoDate(dateISO) || !ALL_SLOTS.includes(timeSlot)) {
      return res.status(400).json({ ok: false, error: 'Selecciona una fecha y horario válidos.' });
    }
    if (!(await isDayEnabledInDb(dateISO))) {
      return res.status(409).json({
        ok: false,
        error: 'Este día no está habilitado en la agenda de la Lic. Valeria. Por favor elige otro día.',
      });
    }

    // Regla de seguimiento: exigir consulta previa finalizada con indicaciones
    if (type === 'seguimiento') {
      const prevRes = await query(
        `SELECT folio, consulta_terminada, indicaciones_clinicas
         FROM reservas
         WHERE LOWER(paciente_email) = $1 AND estado_pago = 'pagado'
         ORDER BY id ASC`,
        [patientEmail]
      );
      if (prevRes.rows.length === 0) {
        return res.status(403).json({
          ok: false,
          error: 'Primero necesitas haber tomado una Primera Consulta para agendar un seguimiento.',
        });
      }
      const pending = prevRes.rows.find((r) => !r.consulta_terminada || !String(r.indicaciones_clinicas || '').trim());
      if (pending) {
        return res.status(403).json({
          ok: false,
          error: 'Tu consulta anterior aún no ha sido finalizada con indicaciones por la Lic. Valeria.',
        });
      }
    }

    await pruneExpiredHolds();

    const blockedRes = await query(
      'SELECT 1 FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2 LIMIT 1',
      [dateISO, timeSlot]
    );
    if (blockedRes.rows.length > 0) {
      return res.status(409).json({
        ok: false,
        error: 'Este horario acaba de ser reservado por otra paciente. Por favor elige otro.',
      });
    }

    const otherHoldRes = await query(
      'SELECT 1 FROM horarios_bloqueo_temporal WHERE fecha = $1 AND hora = $2 AND expira_en >= NOW() AND hold_token <> $3 LIMIT 1',
      [dateISO, timeSlot, holdToken]
    );
    if (otherHoldRes.rows.length > 0) {
      return res.status(409).json({
        ok: false,
        error: 'Este horario está siendo pagado en este momento por otra paciente.',
      });
    }

    const folio = await createUniqueFolio();
    const monto = TARIFAS[modality][type];
    const servicio = `${TYPES[type]} (${modality === 'presencial' ? 'Presencial' : 'Virtual'})`;
    const expiraEn = new Date(Date.now() + HOLD_MINUTES * 60 * 1000);

    await query(
      `INSERT INTO horarios_bloqueo_temporal (fecha, hora, hold_token, folio_pendiente, expira_en)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (fecha, hora)
       DO UPDATE SET hold_token = EXCLUDED.hold_token, folio_pendiente = EXCLUDED.folio_pendiente, expira_en = EXCLUDED.expira_en`,
      [dateISO, timeSlot, holdToken, folio, expiraEn.toISOString()]
    );

    const mpToken = (process.env.MP_ACCESS_TOKEN || '').trim();
    const isRealMp = mpToken && !mpToken.includes('0000000000000000');
    const siteUrl = getSiteUrl();
    const apiBaseUrl = `${req.protocol}://${req.get('host')}`;

    let preferenceId = null;
    let initPoint = null;

    if (isRealMp) {
      const preferenceData = {
        items: [
          {
            id: folio,
            title: `${servicio} — Lic. Valeria de la Torre`,
            description: `Cita: ${dateISO} a las ${timeSlot} hrs (${modality})`,
            quantity: 1,
            currency_id: 'MXN',
            unit_price: monto,
          },
        ],
        payer: {
          name: patientName,
          email: patientEmail,
        },
        external_reference: folio,
        back_urls: {
          success: `${siteUrl}/index.html?pago=aprobado&folio=${encodeURIComponent(folio)}`,
          failure: `${siteUrl}/index.html?pago=rechazado&folio=${encodeURIComponent(folio)}`,
          pending: `${siteUrl}/index.html?pago=pendiente&folio=${encodeURIComponent(folio)}`,
        },
        auto_return: 'approved',
        notification_url: `${apiBaseUrl}/api/webhooks/mercadopago`,
      };

      const mpResp = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${mpToken}`,
        },
        body: JSON.stringify(preferenceData),
      });

      const mpData = await mpResp.json().catch(() => ({}));
      const isTestMp = mpToken.startsWith('TEST-');
      const resolvedInitPoint = isTestMp
        ? (mpData.sandbox_init_point || mpData.init_point)
        : mpData.init_point;
      if (!mpResp.ok || !resolvedInitPoint) {
        console.error('[MP/PREFERENCE] Error:', mpResp.status, mpData);
        return res.status(502).json({
          ok: false,
          error: 'No se pudo generar el enlace de Mercado Pago en este momento. Intenta de nuevo.',
        });
      }
      preferenceId = mpData.id || null;
      initPoint = resolvedInitPoint;
    }

    const inserted = await query(
      `INSERT INTO reservas
       (folio, paciente_nombre, paciente_email, paciente_telefono, paciente_genero, tipo_consulta, modalidad, enfoque_clinico, servicio, fecha_cita, hora_cita, monto_mxn, notas, estado_pago, mp_preference_id, consentimiento_privacidad_en, consentimiento_politicas_en)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING *`,
      [
        folio,
        patientName,
        patientEmail,
        patientPhone,
        patientGender,
        type,
        modality,
        focus,
        servicio,
        dateISO,
        timeSlot,
        monto,
        notes,
        isRealMp ? 'pendiente' : 'pagado',
        preferenceId,
        consentPrivacy.toISOString(),
        consentPolicies.toISOString(),
      ]
    );

    const reservaRow = inserted.rows[0];

    // Si MP aún no está configurado en entorno de pruebas, confirmar reserva localmente en BD
    if (!isRealMp) {
      await query(
        `INSERT INTO horarios_bloqueados (fecha, hora, motivo)
         VALUES ($1, $2, $3)
         ON CONFLICT (fecha, hora) DO NOTHING`,
        [dateISO, timeSlot, `Cita (${folio}) - ${patientName}`]
      );
      await query('DELETE FROM horarios_bloqueo_temporal WHERE hold_token = $1', [holdToken]);
    }

    return res.json({
      ok: true,
      folio,
      preferenceId,
      initPoint,
      init_point: initPoint,
      holdToken,
      holdExpiresAt: expiraEn.toISOString(),
      mpMode: isRealMp ? (mpToken.startsWith('TEST-') ? 'sandbox' : 'production') : 'simulated',
      simulated: !isRealMp,
      booking: mapBookingRow(reservaRow),
    });
  } catch (err) {
    console.error('[CHECKOUT/PREFERENCIA]', err);
    return res.status(500).json({ ok: false, error: 'Error al procesar la reserva.' });
  }
});

app.get('/api/checkout/status/:folio', async (req, res) => {
  try {
    const folio = String(req.params.folio || '').trim().toUpperCase();
    const result = await query('SELECT * FROM reservas WHERE UPPER(folio) = $1 LIMIT 1', [folio]);
    if (result.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    return res.json({ ok: true, booking: mapBookingRow(result.rows[0]) });
  } catch (err) {
    console.error('[CHECKOUT/STATUS]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo consultar el estado de la reserva.' });
  }
});

async function handleMercadoPagoWebhook(req, res) {
  try {
    const paymentId = req.query.data_id || req.query.id || (req.body && req.body.data && req.body.data.id) || null;
    if (!paymentId) {
      return res.json({ ok: true, msg: 'Webhook recibido sin paymentId' });
    }

    const mpToken = (process.env.MP_ACCESS_TOKEN || '').trim();
    if (!mpToken) {
      return res.status(200).json({ ok: false, msg: 'MP_ACCESS_TOKEN no configurado.' });
    }

    const mpResp = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(String(paymentId))}`, {
      headers: { Authorization: `Bearer ${mpToken}` },
    });
    const paymentInfo = await mpResp.json().catch(() => ({}));
    const status = paymentInfo.status || '';
    const folio = paymentInfo.external_reference || '';

    if (status !== 'approved' || !folio) {
      return res.json({ ok: false, msg: `Pago aún no aprobado (status: ${status}).` });
    }

    const updatedReserva = await withTransaction(async (client) => {
      const r = await client.query('SELECT * FROM reservas WHERE folio = $1 FOR UPDATE', [folio]);
      if (r.rows.length === 0) return null;
      const cur = r.rows[0];
      if (cur.estado_pago === 'pagado' && cur.correos_enviados) {
        return { alreadyProcessed: true, row: cur };
      }

      const upd = await client.query(
        `UPDATE reservas
         SET estado_pago = 'pagado',
             mp_payment_id = $1,
             calendario_sincronizado = TRUE,
             correos_enviados = TRUE,
             actualizado_en = NOW()
         WHERE id = $2
         RETURNING *`,
        [String(paymentId), cur.id]
      );
      await client.query(
        `INSERT INTO horarios_bloqueados (fecha, hora, motivo)
         VALUES ($1, $2, $3)
         ON CONFLICT (fecha, hora) DO NOTHING`,
        [cur.fecha_cita, cur.hora_cita, `Cita Pagada (${folio}) - ${cur.paciente_nombre}`]
      );
      await client.query(
        'DELETE FROM horarios_bloqueo_temporal WHERE fecha = $1 AND hora = $2',
        [cur.fecha_cita, cur.hora_cita]
      );
      return { alreadyProcessed: false, row: upd.rows[0] };
    });

    if (!updatedReserva) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    if (!updatedReserva.alreadyProcessed) {
      await sendBookingConfirmationEmails(updatedReserva.row);
    }
    return res.json({ ok: true, folio, status: 'pagado_y_agendado' });
  } catch (err) {
    console.error('[WEBHOOK/MP]', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
}

app.post('/api/webhooks/mercadopago', handleMercadoPagoWebhook);
app.get('/api/webhooks/mercadopago', handleMercadoPagoWebhook);

// ============================================================================
// PORTAL DE PACIENTES
// ============================================================================
async function fetchPatientBundle(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const [bookingsRes, respRes, surveysRes, schedule] = await Promise.all([
    query(
      `SELECT * FROM reservas
       WHERE LOWER(paciente_email) = $1 AND estado_pago = 'pagado'
       ORDER BY fecha_cita ASC, hora_cita ASC, id ASC`,
      [cleanEmail]
    ),
    query(
      'SELECT * FROM cuestionario_respuestas WHERE LOWER(paciente_email) = $1 ORDER BY enviado_en DESC',
      [cleanEmail]
    ),
    query(
      'SELECT * FROM encuestas_satisfaccion WHERE LOWER(paciente_email) = $1 ORDER BY enviado_en DESC',
      [cleanEmail]
    ),
    fetchScheduleState(),
  ]);
  return {
    bookings: bookingsRes.rows.map(mapBookingRow),
    responses: respRes.rows.map(mapResponseRow),
    surveys: surveysRes.rows.map(mapSurveyRow),
    schedule,
  };
}

app.post('/api/patient/login', loginLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const folio = String(req.body.folio || '').trim().toUpperCase();
    if (!email || !folio) {
      return res.status(400).json({ ok: false, error: 'Ingresa tu correo y tu folio.' });
    }

    const r = await query(
      `SELECT * FROM reservas
       WHERE LOWER(paciente_email) = $1 AND UPPER(folio) = $2 AND estado_pago = 'pagado'
       LIMIT 1`,
      [email, folio]
    );
    if (r.rows.length === 0) {
      return res.status(401).json({ ok: false, error: 'No encontramos una reserva pagada con ese correo y folio.' });
    }

    const match = r.rows[0];
    const token = signToken({ role: 'patient', email, folio: match.folio, name: match.paciente_nombre }, '30m');
    const bundle = await fetchPatientBundle(email);

    return res.json({
      ok: true,
      token,
      session: { email, name: match.paciente_nombre, folio: match.folio },
      ...bundle,
    });
  } catch (err) {
    console.error('[PATIENT/LOGIN]', err);
    return res.status(500).json({ ok: false, error: 'Error al iniciar sesión.' });
  }
});

app.get('/api/patient/me', requirePatient, async (req, res) => {
  try {
    const bundle = await fetchPatientBundle(req.patient.email);
    return res.json({
      ok: true,
      session: { email: req.patient.email, name: req.patient.name, folio: req.patient.folio },
      ...bundle,
    });
  } catch (err) {
    console.error('[PATIENT/ME]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo sincronizar tu portal.' });
  }
});

app.post('/api/patient/questionnaire', requirePatient, async (req, res) => {
  try {
    const folio = String(req.body.folio || req.patient.folio || '').trim().toUpperCase();
    const answers = req.body.answers || {};
    const healthDataConsentAt = req.body.healthDataConsentAt ? new Date(req.body.healthDataConsentAt) : new Date();

    const bookingCheck = await query(
      'SELECT * FROM reservas WHERE UPPER(folio) = $1 AND LOWER(paciente_email) = $2 LIMIT 1',
      [folio, req.patient.email]
    );
    if (bookingCheck.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    const booking = bookingCheck.rows[0];

    await withTransaction(async (client) => {
      await client.query(
        'DELETE FROM cuestionario_respuestas WHERE UPPER(folio_reserva) = $1 AND LOWER(paciente_email) = $2',
        [folio, req.patient.email]
      );
      await client.query(
        `INSERT INTO cuestionario_respuestas (folio_reserva, paciente_email, paciente_nombre, respuestas_json, consentimiento_salud_en)
         VALUES ($1, $2, $3, $4::jsonb, $5)`,
        [booking.folio, req.patient.email, booking.paciente_nombre, JSON.stringify(answers), healthDataConsentAt.toISOString()]
      );
      await client.query(
        'UPDATE reservas SET cuestionario_completado = TRUE, actualizado_en = NOW() WHERE id = $1',
        [booking.id]
      );
    });

    const bundle = await fetchPatientBundle(req.patient.email);
    return res.json({ ok: true, ...bundle });
  } catch (err) {
    console.error('[PATIENT/QUESTIONNAIRE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo guardar el cuestionario.' });
  }
});

app.post('/api/patient/reschedule/accept', requirePatient, async (req, res) => {
  try {
    const folio = String(req.body.folio || '').trim().toUpperCase();

    const updated = await withTransaction(async (client) => {
      const r = await client.query(
        'SELECT * FROM reservas WHERE UPPER(folio) = $1 AND LOWER(paciente_email) = $2 FOR UPDATE',
        [folio, req.patient.email]
      );
      if (r.rows.length === 0) return { error: 'Reserva no encontrada.', status: 404 };
      const cur = r.rows[0];
      if (cur.reprogramacion_estado !== 'propuesta_pendiente' || !cur.fecha_propuesta || !cur.hora_propuesta) {
        return { error: 'No hay propuesta pendiente para esta cita.', status: 400 };
      }

      const oldDt = formatDateLabels(cur.fecha_cita);
      const prevLabel = `${oldDt.dateLabel} (${slotLabel(cur.hora_cita)})`;

      const conflict = await client.query(
        'SELECT 1 FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2 LIMIT 1',
        [cur.fecha_propuesta, cur.hora_propuesta]
      );
      if (conflict.rows.length > 0 && !(cur.fecha_propuesta === cur.fecha_cita && cur.hora_propuesta === cur.hora_cita)) {
        return { error: 'El horario propuesto ya fue ocupado. Por favor elige otra fecha.', status: 409 };
      }

      await client.query('DELETE FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2', [cur.fecha_cita, cur.hora_cita]);
      await client.query(
        `INSERT INTO horarios_bloqueados (fecha, hora, motivo)
         VALUES ($1, $2, $3)
         ON CONFLICT (fecha, hora) DO NOTHING`,
        [cur.fecha_propuesta, cur.hora_propuesta, `Cita Confirmada (${cur.folio}) - ${cur.paciente_nombre}`]
      );

      const upd = await client.query(
        `UPDATE reservas
         SET fecha_anterior = $1,
             fecha_cita = $2,
             hora_cita = $3,
             fecha_propuesta = NULL,
             hora_propuesta = NULL,
             reprogramacion_estado = 'confirmada_paciente',
             recordatorio_24h_enviado = FALSE,
             recordatorio_2h_enviado = FALSE,
             actualizado_en = NOW()
         WHERE id = $4
         RETURNING *`,
        [prevLabel, cur.fecha_propuesta, cur.hora_propuesta, cur.id]
      );
      return { row: upd.rows[0] };
    });

    if (updated.error) {
      return res.status(updated.status).json({ ok: false, error: updated.error });
    }
    const bundle = await fetchPatientBundle(req.patient.email);
    return res.json({ ok: true, booking: mapBookingRow(updated.row), ...bundle });
  } catch (err) {
    console.error('[PATIENT/RESCHEDULE/ACCEPT]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo confirmar la fecha sugerida.' });
  }
});

app.post('/api/patient/reschedule/pick', requirePatient, async (req, res) => {
  try {
    const folio = String(req.body.folio || '').trim().toUpperCase();
    const dateISO = String(req.body.dateISO || '').trim();
    const timeSlot = String(req.body.timeSlot || '').trim();

    if (!isValidIsoDate(dateISO) || !ALL_SLOTS.includes(timeSlot)) {
      return res.status(400).json({ ok: false, error: 'Fecha u horario inválido.' });
    }
    if (diffHoursFromNowMexicoCity(dateISO, timeSlot) < MIN_ADVANCE_HOURS) {
      return res.status(400).json({ ok: false, error: 'Elige un horario con al menos 2 horas de anticipación.' });
    }

    const updated = await withTransaction(async (client) => {
      const r = await client.query(
        'SELECT * FROM reservas WHERE UPPER(folio) = $1 AND LOWER(paciente_email) = $2 FOR UPDATE',
        [folio, req.patient.email]
      );
      if (r.rows.length === 0) return { error: 'Reserva no encontrada.', status: 404 };
      const cur = r.rows[0];
      if (!['propuesta_pendiente', 'cambio_libre_habilitado'].includes(cur.reprogramacion_estado)) {
        return { error: 'La reprogramación no está habilitada para esta cita.', status: 403 };
      }

      const conflict = await client.query(
        'SELECT 1 FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2 LIMIT 1',
        [dateISO, timeSlot]
      );
      if (conflict.rows.length > 0 && !(dateISO === cur.fecha_cita && timeSlot === cur.hora_cita)) {
        return { error: 'Ese horario acaba de ocuparse. Por favor elige otro.', status: 409 };
      }

      const oldDt = formatDateLabels(cur.fecha_cita);
      const prevLabel = `${oldDt.dateLabel} (${slotLabel(cur.hora_cita)})`;

      await client.query('DELETE FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2', [cur.fecha_cita, cur.hora_cita]);
      await client.query(
        `INSERT INTO horarios_bloqueados (fecha, hora, motivo)
         VALUES ($1, $2, $3)
         ON CONFLICT (fecha, hora) DO NOTHING`,
        [dateISO, timeSlot, `Cita Reprogramada (${cur.folio}) - ${cur.paciente_nombre}`]
      );

      const upd = await client.query(
        `UPDATE reservas
         SET fecha_anterior = $1,
             fecha_cita = $2,
             hora_cita = $3,
             fecha_propuesta = NULL,
             hora_propuesta = NULL,
             reprogramacion_estado = 'confirmada_paciente',
             recordatorio_24h_enviado = FALSE,
             recordatorio_2h_enviado = FALSE,
             actualizado_en = NOW()
         WHERE id = $4
         RETURNING *`,
        [prevLabel, dateISO, timeSlot, cur.id]
      );
      return { row: upd.rows[0] };
    });

    if (updated.error) {
      return res.status(updated.status).json({ ok: false, error: updated.error });
    }
    const bundle = await fetchPatientBundle(req.patient.email);
    return res.json({ ok: true, booking: mapBookingRow(updated.row), ...bundle });
  } catch (err) {
    console.error('[PATIENT/RESCHEDULE/PICK]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo reprogramar la cita.' });
  }
});

app.post('/api/patient/survey', requirePatient, async (req, res) => {
  try {
    const folio = String(req.body.folio || '').trim().toUpperCase();
    const rating = Math.min(5, Math.max(1, Number(req.body.rating || 5)));
    const clarityRating = Math.min(5, Math.max(1, Number(req.body.clarityRating || 5)));
    const nps = Math.min(10, Math.max(0, Number(req.body.nps ?? 10)));
    const improvementComment = String(req.body.improvementComment || '').trim();
    const reviewQuote = String(req.body.reviewQuote || '').trim();
    const allowPublish = Boolean(req.body.allowPublish);

    const r = await query(
      'SELECT * FROM reservas WHERE UPPER(folio) = $1 AND LOWER(paciente_email) = $2 LIMIT 1',
      [folio, req.patient.email]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    const booking = r.rows[0];

    const saved = await query(
      `INSERT INTO encuestas_satisfaccion
       (folio_reserva, paciente_nombre, paciente_email, calificacion_general, calificacion_claridad, nps, area_mejora, comentario_resena, autoriza_publicar)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (folio_reserva) DO UPDATE SET
         calificacion_general = EXCLUDED.calificacion_general,
         calificacion_claridad = EXCLUDED.calificacion_claridad,
         nps = EXCLUDED.nps,
         area_mejora = EXCLUDED.area_mejora,
         comentario_resena = EXCLUDED.comentario_resena,
         autoriza_publicar = EXCLUDED.autoriza_publicar,
         enviado_en = NOW()
       RETURNING *`,
      [booking.folio, booking.paciente_nombre, req.patient.email, rating, clarityRating, nps, improvementComment, reviewQuote, allowPublish]
    );

    return res.json({ ok: true, survey: mapSurveyRow(saved.rows[0]) });
  } catch (err) {
    console.error('[PATIENT/SURVEY]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo guardar tu encuesta.' });
  }
});

// ============================================================================
// PANEL ADMINISTRATIVO DE LA NUTRIÓLOGA
// ============================================================================
app.post('/api/admin/login', loginLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) {
      return res.status(400).json({ ok: false, error: 'Ingresa tu correo y contraseña.' });
    }

    const r = await query('SELECT * FROM admin_usuarios WHERE LOWER(email) = $1 LIMIT 1', [email]);
    if (r.rows.length === 0) {
      return res.status(401).json({ ok: false, error: 'Credenciales inválidas.' });
    }
    const admin = r.rows[0];
    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) {
      return res.status(401).json({ ok: false, error: 'Credenciales inválidas.' });
    }

    const token = signToken({ role: 'admin', id: admin.id, email: admin.email, name: admin.nombre }, '30m');
    return res.json({ ok: true, token, email: admin.email, name: admin.nombre });
  } catch (err) {
    console.error('[ADMIN/LOGIN]', err);
    return res.status(500).json({ ok: false, error: 'Error al validar credenciales.' });
  }
});

app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || '');
    const newEmail = String(req.body.newEmail || '').trim().toLowerCase();
    const newPassword = String(req.body.newPassword || '');

    if (!currentPassword) {
      return res.status(400).json({ ok: false, error: 'Ingresa tu contraseña actual.' });
    }
    if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
      return res.status(400).json({ ok: false, error: 'Ingresa un correo electrónico válido.' });
    }
    if (newPassword && newPassword.length < 8) {
      return res.status(400).json({ ok: false, error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
    }

    const r = await query('SELECT * FROM admin_usuarios WHERE id = $1 LIMIT 1', [req.admin.id]);
    if (r.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Usuario no encontrado.' });
    }
    const admin = r.rows[0];
    const valid = await bcrypt.compare(currentPassword, admin.password_hash);
    if (!valid) {
      return res.status(401).json({ ok: false, error: 'La contraseña actual es incorrecta.' });
    }

    const targetEmail = newEmail || String(admin.email).toLowerCase();
    if (targetEmail === String(admin.email).toLowerCase() && !newPassword) {
      return res.status(400).json({ ok: false, error: 'Ingresa un nuevo correo o una nueva contraseña.' });
    }

    if (targetEmail !== String(admin.email).toLowerCase()) {
      const dup = await query(
        'SELECT id FROM admin_usuarios WHERE LOWER(email) = $1 AND id <> $2 LIMIT 1',
        [targetEmail, admin.id]
      );
      if (dup.rows.length > 0) {
        return res.status(409).json({ ok: false, error: 'Ese correo ya está registrado en otra cuenta administrativa.' });
      }
    }

    const nextHash = newPassword ? await bcrypt.hash(newPassword, 10) : admin.password_hash;
    await query(
      'UPDATE admin_usuarios SET email = $1, password_hash = $2, actualizado_en = NOW() WHERE id = $3',
      [targetEmail, nextHash, admin.id]
    );

    const token = signToken({
      role: 'admin',
      id: admin.id,
      email: targetEmail,
      nombre: admin.nombre,
    });
    return res.json({ ok: true, email: targetEmail, token });
  } catch (err) {
    console.error('[ADMIN/CHANGE-PASSWORD]', err);
    return res.status(500).json({ ok: false, error: 'No se pudieron actualizar las credenciales.' });
  }
});

app.get('/api/admin/dashboard', requireAdmin, async (_req, res) => {
  try {
    const [bookingsRes, respRes, surveysRes, specRes, qRes, schedule, analyticsRes] = await Promise.all([
      query("SELECT * FROM reservas WHERE estado_pago = 'pagado' ORDER BY fecha_cita DESC, hora_cita DESC, id DESC"),
      query('SELECT * FROM cuestionario_respuestas ORDER BY enviado_en DESC'),
      query('SELECT * FROM encuestas_satisfaccion ORDER BY enviado_en DESC'),
      query('SELECT * FROM especialidades ORDER BY orden ASC, id ASC'),
      query('SELECT * FROM cuestionario_preguntas WHERE activa = TRUE ORDER BY orden ASC, codigo ASC'),
      fetchScheduleState(),
      query('SELECT * FROM analitica_eventos ORDER BY creado_en DESC LIMIT 500'),
    ]);

    return res.json({
      ok: true,
      bookings: bookingsRes.rows.map(mapBookingRow),
      responses: respRes.rows.map(mapResponseRow),
      surveys: surveysRes.rows.map(mapSurveyRow),
      specialties: specRes.rows.map(mapSpecialtyRow),
      customQuestionnaire: qRes.rows.length > 0 ? qRes.rows.map(mapQuestionRow) : null,
      schedule,
      analyticsCount: analyticsRes.rows.length,
    });
  } catch (err) {
    console.error('[ADMIN/DASHBOARD]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo cargar el panel.' });
  }
});

app.put('/api/admin/schedule/weekly', requireAdmin, async (req, res) => {
  try {
    const weeklyDays = Array.isArray(req.body.weeklyDays)
      ? req.body.weeklyDays.map(Number).filter((n) => n >= 0 && n <= 6)
      : [];

    await withTransaction(async (client) => {
      for (let dow = 0; dow <= 6; dow += 1) {
        await client.query(
          `INSERT INTO horario_semanal_base (dia_semana, activo, actualizado_en)
           VALUES ($1, $2, NOW())
           ON CONFLICT (dia_semana) DO UPDATE SET activo = EXCLUDED.activo, actualizado_en = NOW()`,
          [dow, weeklyDays.includes(dow)]
        );
      }
    });

    const schedule = await fetchScheduleState();
    return res.json({ ok: true, schedule });
  } catch (err) {
    console.error('[ADMIN/SCHEDULE/WEEKLY]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo guardar el horario semanal.' });
  }
});

app.put('/api/admin/schedule/override', requireAdmin, async (req, res) => {
  try {
    const dateISO = String(req.body.dateISO || '').trim();
    const enabled = Boolean(req.body.enabled);
    if (!isValidIsoDate(dateISO)) {
      return res.status(400).json({ ok: false, error: 'Fecha inválida.' });
    }
    await query(
      `INSERT INTO dias_excepcion (fecha, habilitado, actualizado_en)
       VALUES ($1, $2, NOW())
       ON CONFLICT (fecha) DO UPDATE SET habilitado = EXCLUDED.habilitado, actualizado_en = NOW()`,
      [dateISO, enabled]
    );
    const schedule = await fetchScheduleState();
    return res.json({ ok: true, schedule });
  } catch (err) {
    console.error('[ADMIN/SCHEDULE/OVERRIDE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo actualizar la excepción de fecha.' });
  }
});

app.post('/api/admin/schedule/slot-toggle', requireAdmin, async (req, res) => {
  try {
    const dateISO = String(req.body.dateISO || '').trim();
    const timeSlot = String(req.body.timeSlot || '').trim();
    if (!isValidIsoDate(dateISO) || !ALL_SLOTS.includes(timeSlot)) {
      return res.status(400).json({ ok: false, error: 'Fecha u horario inválido.' });
    }

    const exists = await query(
      'SELECT id FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2 LIMIT 1',
      [dateISO, timeSlot]
    );
    let status;
    if (exists.rows.length > 0) {
      await query('DELETE FROM horarios_bloqueados WHERE id = $1', [exists.rows[0].id]);
      status = 'liberado';
    } else {
      await query(
        'INSERT INTO horarios_bloqueados (fecha, hora, motivo) VALUES ($1, $2, $3) ON CONFLICT (fecha, hora) DO NOTHING',
        [dateISO, timeSlot, 'Bloqueado por Nutrióloga']
      );
      status = 'bloqueado';
    }

    const schedule = await fetchScheduleState();
    return res.json({ ok: true, status, schedule });
  } catch (err) {
    console.error('[ADMIN/SCHEDULE/SLOT-TOGGLE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo actualizar el horario.' });
  }
});

app.post('/api/admin/schedule/day-preset', requireAdmin, async (req, res) => {
  try {
    const dateISO = String(req.body.dateISO || '').trim();
    const preset = String(req.body.preset || 'all');
    if (!isValidIsoDate(dateISO)) {
      return res.status(400).json({ ok: false, error: 'Fecha inválida.' });
    }

    await withTransaction(async (client) => {
      const paidRes = await client.query(
        `SELECT hora_cita FROM reservas WHERE fecha_cita = $1 AND estado_pago = 'pagado'`,
        [dateISO]
      );
      const paidHours = new Set(paidRes.rows.map((r) => r.hora_cita));

      await client.query(
        `INSERT INTO dias_excepcion (fecha, habilitado, actualizado_en)
         VALUES ($1, $2, NOW())
         ON CONFLICT (fecha) DO UPDATE SET habilitado = EXCLUDED.habilitado, actualizado_en = NOW()`,
        [dateISO, preset !== 'closed']
      );

      let toBlock = [];
      if (preset === 'early') toBlock = ['17:00', '18:00', '19:00', '20:00'];
      else if (preset === 'late') toBlock = ['13:00', '14:00', '15:00', '16:00'];
      else if (preset === 'closed') toBlock = ALL_SLOTS;

      // Limpiar bloqueos manuales que no sean citas pagadas
      const existing = await client.query('SELECT id, hora FROM horarios_bloqueados WHERE fecha = $1', [dateISO]);
      for (const row of existing.rows) {
        if (!paidHours.has(row.hora)) {
          await client.query('DELETE FROM horarios_bloqueados WHERE id = $1', [row.id]);
        }
      }
      for (const h of toBlock) {
        await client.query(
          'INSERT INTO horarios_bloqueados (fecha, hora, motivo) VALUES ($1, $2, $3) ON CONFLICT (fecha, hora) DO NOTHING',
          [dateISO, h, `Preset (${preset})`]
        );
      }
    });

    const schedule = await fetchScheduleState();
    return res.json({ ok: true, schedule });
  } catch (err) {
    console.error('[ADMIN/SCHEDULE/DAY-PRESET]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo aplicar la plantilla del día.' });
  }
});

app.post('/api/admin/bookings/:folio/complete', requireAdmin, async (req, res) => {
  try {
    const folio = String(req.params.folio || '').trim().toUpperCase();
    const clinicalNotes = String(req.body.clinicalNotes || '').trim();
    if (!clinicalNotes) {
      return res.status(400).json({ ok: false, error: 'Escribe las indicaciones clínicas antes de finalizar.' });
    }

    const upd = await query(
      `UPDATE reservas
       SET consulta_terminada = TRUE,
           indicaciones_clinicas = $1,
           terminada_en = COALESCE(terminada_en, NOW()),
           actualizado_en = NOW()
       WHERE UPPER(folio) = $2
       RETURNING *`,
      [clinicalNotes, folio]
    );
    if (upd.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }

    const reserva = upd.rows[0];
    const mailResult = await sendSurveyInviteEmail(reserva);
    return res.json({ ok: true, booking: mapBookingRow(reserva), mailResult });
  } catch (err) {
    console.error('[ADMIN/BOOKINGS/COMPLETE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo finalizar la consulta.' });
  }
});

app.post('/api/admin/bookings/:folio/reschedule', requireAdmin, async (req, res) => {
  try {
    const folio = String(req.params.folio || '').trim().toUpperCase();
    const mode = req.body.mode === 'proposal' ? 'proposal' : 'emergency';
    const reason = String(req.body.reason || '').trim();
    const newDateISO = isValidIsoDate(req.body.newDateISO) ? req.body.newDateISO : null;
    const newTime = ALL_SLOTS.includes(req.body.newTime) ? req.body.newTime : null;

    const r = await query('SELECT * FROM reservas WHERE UPPER(folio) = $1 LIMIT 1', [folio]);
    if (r.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    const cur = r.rows[0];

    let upd;
    let newDateLabel = '';
    let newTimeLabel = '';

    if (mode === 'proposal') {
      if (!newDateISO || !newTime) {
        return res.status(400).json({ ok: false, error: 'Indica nueva fecha y horario sugeridos.' });
      }
      const dt = formatDateLabels(newDateISO);
      newDateLabel = dt.fullDateLabel;
      newTimeLabel = slotLabel(newTime);
      upd = await query(
        `UPDATE reservas
         SET reprogramacion_estado = 'propuesta_pendiente',
             fecha_propuesta = $1,
             hora_propuesta = $2,
             motivo_reprogramacion = $3,
             actualizado_en = NOW()
         WHERE id = $4
         RETURNING *`,
        [newDateISO, newTime, reason, cur.id]
      );
    } else {
      await query('DELETE FROM horarios_bloqueados WHERE fecha = $1 AND hora = $2', [cur.fecha_cita, cur.hora_cita]);
      upd = await query(
        `UPDATE reservas
         SET reprogramacion_estado = 'cambio_libre_habilitado',
             fecha_propuesta = NULL,
             hora_propuesta = NULL,
             motivo_reprogramacion = $1,
             actualizado_en = NOW()
         WHERE id = $2
         RETURNING *`,
        [reason, cur.id]
      );
    }

    const portalUrl =
      req.body.portalUrl ||
      `${getSiteUrl()}/paciente.html?email=${encodeURIComponent(cur.paciente_email)}&folio=${encodeURIComponent(cur.folio)}&reprogramar=1`;

    const mailResult = await sendRescheduleEmail({
      mode,
      reserva: upd.rows[0],
      reason,
      newDateLabel,
      newTimeLabel,
      portalUrl,
    });

    return res.json({ ok: true, booking: mapBookingRow(upd.rows[0]), mailResult });
  } catch (err) {
    console.error('[ADMIN/BOOKINGS/RESCHEDULE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo procesar la reprogramación.' });
  }
});

app.post('/api/admin/bookings/:folio/reminder', requireAdmin, async (req, res) => {
  try {
    const folio = String(req.params.folio || '').trim().toUpperCase();
    const type = req.body.type === '2h' ? '2h' : '24h';
    const col = type === '2h' ? 'recordatorio_2h_enviado' : 'recordatorio_24h_enviado';
    const upd = await query(
      `UPDATE reservas SET ${col} = TRUE, actualizado_en = NOW() WHERE UPPER(folio) = $1 RETURNING *`,
      [folio]
    );
    if (upd.rows.length === 0) {
      return res.status(404).json({ ok: false, error: 'Reserva no encontrada.' });
    }
    return res.json({ ok: true, booking: mapBookingRow(upd.rows[0]) });
  } catch (err) {
    console.error('[ADMIN/BOOKINGS/REMINDER]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo actualizar el recordatorio.' });
  }
});

app.put('/api/admin/specialties', requireAdmin, async (req, res) => {
  try {
    const specialties = Array.isArray(req.body.specialties) ? req.body.specialties : [];
    await withTransaction(async (client) => {
      await client.query('DELETE FROM especialidades');
      for (let i = 0; i < specialties.length; i += 1) {
        const sp = specialties[i];
        await client.query(
          `INSERT INTO especialidades (id, etiqueta, titulo, descripcion, precio_texto, tipo_preseleccion, orden, activa, actualizado_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
          [
            String(sp.id || `sp${i + 1}`),
            `${sp.icon || 'hoja'}|${sp.tag || 'Especialidad'}`,
            String(sp.title || ''),
            String(sp.desc || ''),
            String(sp.priceText || 'Desde $650 MXN'),
            sp.type === 'seguimiento' ? 'seguimiento' : 'primera',
            i + 1,
            sp.visible !== false,
          ]
        );
      }
    });
    const specRes = await query('SELECT * FROM especialidades ORDER BY orden ASC, id ASC');
    return res.json({ ok: true, specialties: specRes.rows.map(mapSpecialtyRow) });
  } catch (err) {
    console.error('[ADMIN/SPECIALTIES]', err);
    return res.status(500).json({ ok: false, error: 'No se pudieron guardar las especialidades.' });
  }
});

app.put('/api/admin/questionnaire', requireAdmin, async (req, res) => {
  try {
    const questions = Array.isArray(req.body.questions) ? req.body.questions : [];
    await withTransaction(async (client) => {
      await client.query('DELETE FROM cuestionario_preguntas');
      for (let i = 0; i < questions.length; i += 1) {
        const qItem = questions[i];
        const { id, label, type, options, required, ...meta } = qItem;
        await client.query(
          `INSERT INTO cuestionario_preguntas (codigo, etiqueta, tipo, opciones_json, meta_json, obligatoria, orden, activa, actualizado_en)
           VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,TRUE,NOW())`,
          [
            String(id || `q_${i + 1}`),
            String(label || ''),
            String(type || 'text'),
            options ? JSON.stringify(options) : null,
            JSON.stringify(meta || {}),
            required !== false,
            i + 1,
          ]
        );
      }
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[ADMIN/QUESTIONNAIRE]', err);
    return res.status(500).json({ ok: false, error: 'No se pudo guardar el cuestionario.' });
  }
});

// ============================================================================
// ANALÍTICA
// ============================================================================
app.post('/api/analytics/event', async (req, res) => {
  try {
    const b = req.body || {};
    await query(
      `INSERT INTO analitica_eventos (tipo_evento, seccion, elemento, x_pct, y_pct, duracion_ms)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        b.type === 'vista_seccion' ? 'vista_seccion' : 'click',
        String(b.section || 'general').slice(0, 60),
        b.element ? String(b.element).slice(0, 140) : null,
        b.xPct !== undefined ? Number(b.xPct) : null,
        b.yPct !== undefined ? Number(b.yPct) : null,
        b.durationMs !== undefined ? Number(b.durationMs) : null,
      ]
    );
    return res.json({ ok: true });
  } catch (err) {
    return res.status(200).json({ ok: false });
  }
});

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`[API] Valeria Nutrición API activa en puerto ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[API/INIT] Error fatal al inicializar PostgreSQL:', err);
    process.exit(1);
  });
