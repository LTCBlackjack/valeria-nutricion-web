<?php
/**
 * ============================================================================
 * CRON JOB: RECORDATORIOS AUTOMÁTICOS DE CITAS (24H Y 2H ANTES)
 * Alojamiento: Hostinger hPanel / cPanel (PHP 8+)
 * ============================================================================
 * Configurar en hPanel -> Avanzado -> Cron Jobs cada 30 minutos:
 *   /usr/bin/php /home/uXXXXXXXXX/domains/tudominio.com/public_html/api/cron-recordatorios.php
 */

date_default_timezone_set('America/Mexico_City');

$configFile = file_exists(__DIR__ . '/config.local.php')
    ? __DIR__ . '/config.local.php'
    : __DIR__ . '/config.example.php';
require_once $configFile;

$isCli = (php_sapi_name() === 'cli');
if (!$isCli) {
    header('Content-Type: application/json; charset=utf-8');
    $token = $_GET['token'] ?? '';
    $expected = defined('CRON_SECRET') ? CRON_SECRET : '';
    if ($expected === '' || !hash_equals($expected, $token)) {
        http_response_code(403);
        echo json_encode(['ok' => false, 'error' => 'Acceso restringido. Ejecuta este script por Cron Job en el servidor.']);
        exit;
    }
}

function sendReminderHtmlEmail(string $to, string $subject, string $htmlBody): bool {
    $senderEmail = defined('SENDER_EMAIL') ? SENDER_EMAIL : 'citas@tudominio.com';
    $senderName  = defined('SENDER_NAME') ? SENDER_NAME : 'Lic. Valeria de la Torre';
    $headers  = "MIME-Version: 1.0\r\n";
    $headers .= "Content-type: text/html; charset=UTF-8\r\n";
    $headers .= "From: {$senderName} <{$senderEmail}>\r\n";
    $headers .= "Reply-To: {$senderEmail}\r\n";
    return @mail($to, $subject, $htmlBody, $headers);
}

try {
    $pdo = getDbConnection();
    $now = new DateTimeImmutable('now');
    $sent24h = 0;
    $sent2h  = 0;

    $stmt = $pdo->query("
        SELECT id, folio, paciente_nombre, paciente_email, servicio, modalidad, fecha_cita, hora_cita,
               recordatorio_24h_enviado, recordatorio_2h_enviado
        FROM reservas
        WHERE estado_pago = 'pagado'
          AND consulta_terminada = 0
          AND fecha_cita >= CURDATE()
          AND fecha_cita <= DATE_ADD(CURDATE(), INTERVAL 2 DAY)
    ");
    $rows = $stmt->fetchAll();

    foreach ($rows as $row) {
        $hora = trim($row['hora_cita']);
        if (strlen($hora) === 5) {
            $hora .= ':00';
        }
        $apptDt = DateTimeImmutable::createFromFormat('Y-m-d H:i:s', $row['fecha_cita'] . ' ' . $hora);
        if (!$apptDt) {
            continue;
        }

        $diffHours = ($apptDt->getTimestamp() - $now->getTimestamp()) / 3600;
        if ($diffHours <= 0) {
            continue;
        }

        $pacienteNombre = htmlspecialchars($row['paciente_nombre'], ENT_QUOTES, 'UTF-8');
        $servicio       = htmlspecialchars($row['servicio'], ENT_QUOTES, 'UTF-8');
        $folio          = htmlspecialchars($row['folio'], ENT_QUOTES, 'UTF-8');
        $fechaLabel     = $apptDt->format('d/m/Y');
        $horaLabel      = substr($hora, 0, 5) . ' hrs';
        $modalidadLabel = $row['modalidad'] === 'presencial' ? 'Presencial en consultorio' : 'Virtual (Google Meet)';
        $portalUrl      = (defined('SITE_URL') ? rtrim(SITE_URL, '/') : '') . '/paciente.html';

        // Recordatorio 24 horas antes (ventana: entre 2 y 25 horas)
        if ((int)$row['recordatorio_24h_enviado'] === 0 && $diffHours <= 25.0 && $diffHours > 2.5) {
            $subject = "Recordatorio de tu consulta mañana ({$fechaLabel}) · Folio {$folio}";
            $body = "
                <div style='font-family: Georgia, serif; color: #2D382E; max-width: 560px; margin: 0 auto; padding: 24px; background: #FAF7F2; border-radius: 14px; border: 1px solid #E5DCCB;'>
                  <h2 style='margin-top:0; color:#2D382E;'>Tu consulta es mañana</h2>
                  <p>Hola <strong>{$pacienteNombre}</strong>,</p>
                  <p>Te recordamos tu próxima cita con la <strong>Lic. Valeria de la Torre</strong>:</p>
                  <ul style='line-height:1.7;'>
                    <li><strong>Folio:</strong> {$folio}</li>
                    <li><strong>Servicio:</strong> {$servicio}</li>
                    <li><strong>Modalidad:</strong> {$modalidadLabel}</li>
                    <li><strong>Fecha y horario:</strong> {$fechaLabel} a las {$horaLabel} (GMT-6)</li>
                  </ul>
                  <p style='font-size:13px; color:#555;'>Recuerda tener contestado tu cuestionario previo en tu portal para aprovechar al máximo el tiempo de tu sesión.</p>
                  <p style='margin-top:20px;'><a href='{$portalUrl}' style='display:inline-block; background:#3A4B3C; color:#FFFFFF; text-decoration:none; padding:10px 20px; border-radius:999px; font-family: sans-serif; font-size:13px;'>Ir a Mi Portal</a></p>
                </div>
            ";
            if (sendReminderHtmlEmail($row['paciente_email'], $subject, $body)) {
                $upd = $pdo->prepare('UPDATE reservas SET recordatorio_24h_enviado = 1 WHERE id = ?');
                $upd->execute([$row['id']]);
                $sent24h++;
            }
        }

        // Recordatorio 2 horas antes (ventana: entre 0.1 y 2.5 horas)
        if ((int)$row['recordatorio_2h_enviado'] === 0 && $diffHours <= 2.5 && $diffHours > 0.1) {
            $subject = "Tu consulta comienza en breve ({$horaLabel}) · Folio {$folio}";
            $body = "
                <div style='font-family: Georgia, serif; color: #2D382E; max-width: 560px; margin: 0 auto; padding: 24px; background: #FAF7F2; border-radius: 14px; border: 1px solid #E5DCCB;'>
                  <h2 style='margin-top:0; color:#2D382E;'>Tu cita es hoy en aproximadamente 2 horas</h2>
                  <p>Hola <strong>{$pacienteNombre}</strong>,</p>
                  <p>Todo está listo para tu sesión con la <strong>Lic. Valeria de la Torre</strong>:</p>
                  <ul style='line-height:1.7;'>
                    <li><strong>Folio:</strong> {$folio}</li>
                    <li><strong>Horario:</strong> Hoy {$fechaLabel} a las {$horaLabel} (GMT-6)</li>
                    <li><strong>Modalidad:</strong> {$modalidadLabel}</li>
                  </ul>
                  <p style='font-size:13px; color:#555;'>Te agradecemos conectarte o llegar con 5 minutos de anticipación (tolerancia máxima: 15 minutos).</p>
                  <p style='margin-top:20px;'><a href='{$portalUrl}' style='display:inline-block; background:#3A4B3C; color:#FFFFFF; text-decoration:none; padding:10px 20px; border-radius:999px; font-family: sans-serif; font-size:13px;'>Ver detalles en Mi Portal</a></p>
                </div>
            ";
            if (sendReminderHtmlEmail($row['paciente_email'], $subject, $body)) {
                $upd = $pdo->prepare('UPDATE reservas SET recordatorio_2h_enviado = 1 WHERE id = ?');
                $upd->execute([$row['id']]);
                $sent2h++;
            }
        }
    }

    echo json_encode([
        'ok' => true,
        'checked' => count($rows),
        'sent24h' => $sent24h,
        'sent2h' => $sent2h,
        'executedAt' => $now->format('Y-m-d H:i:s'),
    ]) . ($isCli ? PHP_EOL : '');
} catch (Throwable $e) {
    if (!$isCli) {
        http_response_code(500);
    }
    echo json_encode(['ok' => false, 'error' => $e->getMessage()]) . ($isCli ? PHP_EOL : '');
}
