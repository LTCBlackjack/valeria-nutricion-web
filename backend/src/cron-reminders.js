require('dotenv').config();

const { pool, query, initDb } = require('./db');
const { diffHoursFromNowMexicoCity } = require('./helpers');
const { sendReminderEmail } = require('./mailer');

async function runReminders() {
  await initDb();

  const res = await query(`
    SELECT id, folio, paciente_nombre, paciente_email, servicio, modalidad,
           fecha_cita, hora_cita, recordatorio_24h_enviado, recordatorio_2h_enviado
    FROM reservas
    WHERE estado_pago = 'pagado'
      AND consulta_terminada = FALSE
      AND fecha_cita >= CURRENT_DATE
      AND fecha_cita <= CURRENT_DATE + INTERVAL '2 days'
  `);

  let sent24h = 0;
  let sent2h = 0;

  for (const row of res.rows) {
    const diffHours = diffHoursFromNowMexicoCity(row.fecha_cita, row.hora_cita);
    if (diffHours <= 0) continue;

    // Ventana 24h antes (entre 2.5h y 25h)
    if (!row.recordatorio_24h_enviado && diffHours <= 25 && diffHours > 2.5) {
      const mailRes = await sendReminderEmail(row, '24h');
      if (mailRes.sent || mailRes.mode === 'log') {
        await query('UPDATE reservas SET recordatorio_24h_enviado = TRUE, actualizado_en = NOW() WHERE id = $1', [row.id]);
        sent24h += 1;
      }
    }

    // Ventana 2h antes (entre 0.1h y 2.5h)
    if (!row.recordatorio_2h_enviado && diffHours <= 2.5 && diffHours > 0.1) {
      const mailRes = await sendReminderEmail(row, '2h');
      if (mailRes.sent || mailRes.mode === 'log') {
        await query('UPDATE reservas SET recordatorio_2h_enviado = TRUE, actualizado_en = NOW() WHERE id = $1', [row.id]);
        sent2h += 1;
      }
    }
  }

  console.log(
    JSON.stringify({
      ok: true,
      checked: res.rows.length,
      sent24h,
      sent2h,
      executedAt: new Date().toISOString(),
    })
  );
}

runReminders()
  .catch((err) => {
    console.error('[CRON/REMINDERS] Error:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end().catch(() => {});
  });
