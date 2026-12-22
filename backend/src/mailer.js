const nodemailer = require('nodemailer');

let smtpTransporter = null;

function getSmtpTransporter() {
  if (smtpTransporter) return smtpTransporter;
  if (!process.env.SMTP_HOST) return null;

  const port = Number(process.env.SMTP_PORT || 587);
  smtpTransporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER
      ? {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS || '',
        }
      : undefined,
  });
  return smtpTransporter;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendMail({ to, subject, html, replyTo }) {
  const senderEmail = process.env.SENDER_EMAIL || 'citas@tudominio.com';
  const senderName = process.env.SENDER_NAME || 'Lic. Valeria de la Torre · Nutrición Hormonal';
  const defaultReplyTo = replyTo || process.env.NUTRIOLOGA_EMAIL || senderEmail;
  const fromFormatted = `${senderName} <${senderEmail}>`;

  if (!to) {
    return { sent: false, mode: 'skip', reason: 'missing_recipient' };
  }

  // Opción A: Resend HTTP API (recomendado en Render)
  if (process.env.RESEND_API_KEY) {
    try {
      const resp = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromFormatted,
          to: Array.isArray(to) ? to : [to],
          reply_to: defaultReplyTo,
          subject,
          html,
        }),
      });
      if (!resp.ok) {
        const text = await resp.text();
        console.error('[MAIL/RESEND] Error:', resp.status, text);
        return { sent: false, mode: 'resend', error: text };
      }
      return { sent: true, mode: 'resend' };
    } catch (err) {
      console.error('[MAIL/RESEND] Exception:', err.message);
      return { sent: false, mode: 'resend', error: err.message };
    }
  }

  // Opción B: SMTP tradicional con Nodemailer
  const transporter = getSmtpTransporter();
  if (transporter) {
    try {
      await transporter.sendMail({
        from: fromFormatted,
        to,
        replyTo: defaultReplyTo,
        subject,
        html,
      });
      return { sent: true, mode: 'smtp' };
    } catch (err) {
      console.error('[MAIL/SMTP] Exception:', err.message);
      return { sent: false, mode: 'smtp', error: err.message };
    }
  }

  // Sin credenciales aún: no rompe el flujo, deja constancia en logs de Render
  console.log(`[MAIL/LOG] Para: ${to} | Asunto: ${subject}`);
  return { sent: false, mode: 'log' };
}

function getSiteUrl() {
  return (process.env.SITE_URL || 'https://ltcblackjack.github.io/valeria-nutricion-web').replace(/\/+$/, '');
}

function buildGcalUrl(reserva) {
  const cleanDate = String(reserva.fecha_cita).replace(/-/g, '');
  const hourStr = String(reserva.hora_cita || '13:00').slice(0, 2);
  const startH = hourStr.padStart(2, '0');
  const endH = String(Math.min(23, Number(hourStr) + 1)).padStart(2, '0');
  const title = encodeURIComponent(`${reserva.servicio} - Lic. Valeria de la Torre`);
  const details = encodeURIComponent(
    `Reserva Pagada (${reserva.folio})\nPaciente: ${reserva.paciente_nombre}\nTeléfono: ${reserva.paciente_telefono}\nModalidad: ${reserva.modalidad}`
  );
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${cleanDate}T${startH}0000/${cleanDate}T${endH}0000&ctz=America/Mexico_City&details=${details}`;
}

async function sendBookingConfirmationEmails(reserva) {
  const portalUrl = `${getSiteUrl()}/paciente.html?email=${encodeURIComponent(reserva.paciente_email)}&folio=${encodeURIComponent(reserva.folio)}`;
  const gcalUrl = buildGcalUrl(reserva);
  const folio = escapeHtml(reserva.folio);
  const nombre = escapeHtml(reserva.paciente_nombre);
  const servicio = escapeHtml(reserva.servicio);
  const fecha = escapeHtml(reserva.fecha_cita);
  const hora = escapeHtml(reserva.hora_cita);
  const modalidad = reserva.modalidad === 'presencial' ? 'Presencial en consultorio' : 'Virtual (Google Meet)';
  const monto = Number(reserva.monto_mxn || 0).toFixed(2);

  const htmlPaciente = `
    <div style="font-family: Georgia, serif; max-width: 600px; margin: 0 auto; background: #FEFAFA; border: 1px solid #DEB074; border-radius: 16px; padding: 28px; color: #253B2E;">
      <h2 style="color: #A77237; margin-top: 0;">Tu reserva está pagada y confirmada</h2>
      <p>Hola <strong>${nombre}</strong>,</p>
      <p>Tu pago de <strong>$${monto} MXN</strong> mediante Mercado Pago fue acreditado exitosamente (Folio: <strong>${folio}</strong>).</p>
      <div style="background: #FAF6F0; border-left: 4px solid #3D5540; padding: 16px; margin: 20px 0;">
        <p style="margin: 4px 0;"><strong>Especialista:</strong> Lic. Valeria de la Torre</p>
        <p style="margin: 4px 0;"><strong>Consulta:</strong> ${servicio}</p>
        <p style="margin: 4px 0;"><strong>Fecha y Hora:</strong> ${fecha} · ${hora} hrs (GMT-6)</p>
        <p style="margin: 4px 0;"><strong>Modalidad:</strong> ${modalidad}</p>
      </div>
      <p style="font-size: 13px; color: #4A5B4F;">Antes de tu consulta, ingresa a tu portal para contestar tu cuestionario previo y que aprovechemos al máximo el tiempo de tu sesión:</p>
      <p style="text-align: center; margin: 22px 0;">
        <a href="${portalUrl}" style="background: #3D5540; color: #FFFFFF; text-decoration: none; padding: 12px 24px; border-radius: 999px; font-family: Arial, sans-serif; font-size: 14px; font-weight: bold; display: inline-block; margin-bottom: 10px;">Ir a Mi Portal y Cuestionario</a><br>
        <a href="${gcalUrl}" style="color: #A77237; font-family: Arial, sans-serif; font-size: 13px;">Agregar invitación a Google Calendar →</a>
      </p>
    </div>`;

  const htmlNutri = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #FFFFFF; border: 1px solid #3D5540; border-radius: 16px; padding: 28px; color: #253B2E;">
      <h2 style="color: #3D5540; margin-top: 0;">Nueva consulta pagada en Mercado Pago</h2>
      <p>Se confirmó el pago de una nueva reserva:</p>
      <ul style="line-height: 1.7;">
        <li><strong>Folio:</strong> ${folio} ($${monto} MXN - PAGADO)</li>
        <li><strong>ID Pago MP:</strong> ${escapeHtml(reserva.mp_payment_id || '')}</li>
        <li><strong>Paciente:</strong> ${nombre}</li>
        <li><strong>Correo:</strong> ${escapeHtml(reserva.paciente_email)}</li>
        <li><strong>WhatsApp / Teléfono:</strong> ${escapeHtml(reserva.paciente_telefono)}</li>
        <li><strong>Consulta:</strong> ${servicio} (${modalidad})</li>
        <li><strong>Fecha y Hora:</strong> ${fecha} a las ${hora} hrs</li>
      </ul>
      <p style="margin-top: 20px;">
        <a href="${gcalUrl}" style="background: #A77237; color: #FFFFFF; text-decoration: none; padding: 10px 20px; border-radius: 999px; font-size: 13px; font-weight: bold;">Guardar en Google Calendar</a>
      </p>
    </div>`;

  const nutriEmail = process.env.NUTRIOLOGA_EMAIL || process.env.ADMIN_EMAIL || '';
  const [resPatient, resNutri] = await Promise.all([
    sendMail({
      to: reserva.paciente_email,
      subject: `Confirmación de tu Consulta (${reserva.folio}) — Lic. Valeria de la Torre`,
      html: htmlPaciente,
    }),
    nutriEmail
      ? sendMail({
          to: nutriEmail,
          subject: `Nueva Reserva Pagada (${reserva.folio}): ${reserva.paciente_nombre} (${reserva.fecha_cita} · ${reserva.hora_cita})`,
          html: htmlNutri,
        })
      : Promise.resolve({ sent: false, mode: 'skip' }),
  ]);

  return { patient: resPatient, nutritionist: resNutri };
}

async function sendRescheduleEmail({ mode, reserva, reason, newDateLabel, newTimeLabel, portalUrl }) {
  const folio = escapeHtml(reserva.folio);
  const nombre = escapeHtml(reserva.paciente_nombre);
  const reasonSafe = escapeHtml(reason || 'Ajuste imprevisto en la agenda de la Lic. Valeria de la Torre.');
  const url = escapeHtml(portalUrl || `${getSiteUrl()}/paciente.html`);

  let subject;
  let html;

  if (mode === 'proposal') {
    subject = `Propuesta de nueva fecha para tu consulta (${reserva.folio}) — Lic. Valeria de la Torre`;
    html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #FAF6F0; padding: 28px; border-radius: 18px; border: 1px solid #DEB074; color: #253B2E;">
        <h2 style="margin-top: 0;">Propuesta de cambio de fecha (${folio})</h2>
        <p>Hola <strong>${nombre}</strong>,</p>
        <p><strong>Motivo:</strong> ${reasonSafe}</p>
        <div style="background: #FFFFFF; padding: 16px 20px; border-radius: 12px; border-left: 4px solid #3D5540; margin: 18px 0;">
          <strong>Nueva Fecha Sugerida:</strong> ${escapeHtml(newDateLabel)}<br>
          <strong>Nuevo Horario Sugerido:</strong> ${escapeHtml(newTimeLabel)} hrs (Sesión de 1 hora)
        </div>
        <p>Desde tu Portal de Paciente puedes confirmar esta sugerencia con un clic o elegir otra fecha disponible sin costo adicional:</p>
        <p style="margin: 22px 0;">
          <a href="${url}" style="background: #253B2E; color: #FEFAFA; text-decoration: none; padding: 13px 26px; border-radius: 999px; font-weight: bold; display: inline-block;">Confirmar fecha o elegir otra →</a>
        </p>
      </div>`;
  } else {
    subject = `Aviso importante: elige el nuevo día de tu consulta (${reserva.folio}) — Lic. Valeria de la Torre`;
    html = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #FAF6F0; padding: 28px; border-radius: 18px; border: 1px solid #DEB074; color: #253B2E;">
        <h2 style="color: #8C5820; margin-top: 0;">Aviso sobre tu consulta (${folio})</h2>
        <p>Hola <strong>${nombre}</strong>,</p>
        <p>${reasonSafe}</p>
        <p>Hemos habilitado en tu Portal de Paciente un selector para que elijas sin costo adicional el nuevo día y horario que mejor te acomode:</p>
        <p style="margin: 22px 0;">
          <a href="${url}" style="background: #A77237; color: #FEFAFA; text-decoration: none; padding: 14px 28px; border-radius: 999px; font-weight: bold; display: inline-block;">Elegir mi nuevo día y horario →</a>
        </p>
      </div>`;
  }

  return sendMail({ to: reserva.paciente_email, subject, html });
}

async function sendSurveyInviteEmail(reserva) {
  const portalUrl = `${getSiteUrl()}/paciente.html?email=${encodeURIComponent(reserva.paciente_email)}&folio=${encodeURIComponent(reserva.folio)}`;
  const html = `
    <div style="font-family: Georgia, serif; max-width: 600px; margin: 0 auto; background: #FAF6F0; padding: 28px; border-radius: 18px; border: 1px solid #DEB074; color: #253B2E;">
      <h2 style="margin-top: 0;">Gracias por tu consulta, ${escapeHtml(reserva.paciente_nombre)}</h2>
      <p>Tu consulta (Folio: <strong>${escapeHtml(reserva.folio)}</strong>) ha sido marcada como finalizada.</p>
      <p>Nos encantaría conocer tu experiencia a través de una breve encuesta de satisfacción. Además, en tu portal ya se habilitó la opción para agendar tu <strong>consulta de seguimiento</strong> cuando lo desees.</p>
      <p style="margin: 22px 0; text-align: center;">
        <a href="${portalUrl}" style="background: #3D5540; color: #FFFFFF; text-decoration: none; padding: 12px 24px; border-radius: 999px; font-family: Arial, sans-serif; font-size: 14px; font-weight: bold; display: inline-block;">Responder Encuesta y Ver Seguimiento →</a>
      </p>
    </div>`;

  return sendMail({
    to: reserva.paciente_email,
    subject: `Cuéntanos cómo te sentiste en tu consulta (${reserva.folio}) — Lic. Valeria de la Torre`,
    html,
  });
}

async function sendReminderEmail(reserva, type = '24h') {
  const portalUrl = `${getSiteUrl()}/paciente.html`;
  const folio = escapeHtml(reserva.folio);
  const nombre = escapeHtml(reserva.paciente_nombre);
  const servicio = escapeHtml(reserva.servicio);
  const fecha = escapeHtml(reserva.fecha_cita);
  const hora = escapeHtml(String(reserva.hora_cita || '').slice(0, 5)) + ' hrs';
  const modalidad = reserva.modalidad === 'presencial' ? 'Presencial en consultorio' : 'Virtual (Google Meet)';

  const is2h = type === '2h';
  const title = is2h ? 'Tu cita es hoy en aproximadamente 2 horas' : 'Tu consulta es mañana';
  const subject = is2h
    ? `Tu consulta comienza en breve (${hora}) · Folio ${reserva.folio}`
    : `Recordatorio de tu consulta mañana (${reserva.fecha_cita}) · Folio ${reserva.folio}`;
  const note = is2h
    ? 'Te agradecemos conectarte o llegar con 5 minutos de anticipación (tolerancia máxima: 15 minutos).'
    : 'Recuerda tener contestado tu cuestionario previo en tu portal para aprovechar al máximo el tiempo de tu sesión.';

  const html = `
    <div style="font-family: Georgia, serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #FAF7F2; border-radius: 14px; border: 1px solid #E5DCCB; color: #2D382E;">
      <h2 style="margin-top: 0;">${title}</h2>
      <p>Hola <strong>${nombre}</strong>,</p>
      <p>Te recordamos tu próxima cita con la <strong>Lic. Valeria de la Torre</strong>:</p>
      <ul style="line-height: 1.7;">
        <li><strong>Folio:</strong> ${folio}</li>
        <li><strong>Servicio:</strong> ${servicio}</li>
        <li><strong>Modalidad:</strong> ${modalidad}</li>
        <li><strong>Fecha y horario:</strong> ${fecha} a las ${hora} (GMT-6)</li>
      </ul>
      <p style="font-size: 13px; color: #555;">${note}</p>
      <p style="margin-top: 20px;">
        <a href="${portalUrl}" style="display: inline-block; background: #3A4B3C; color: #FFFFFF; text-decoration: none; padding: 10px 20px; border-radius: 999px; font-family: Arial, sans-serif; font-size: 13px;">Ir a Mi Portal</a>
      </p>
    </div>`;

  return sendMail({ to: reserva.paciente_email, subject, html });
}

module.exports = {
  sendMail,
  sendBookingConfirmationEmails,
  sendRescheduleEmail,
  sendSurveyInviteEmail,
  sendReminderEmail,
  getSiteUrl,
};
