<?php
/**
 * ============================================================================
 * ENDPOINT 1: CREAR PREFERENCIA DE PAGO EN MERCADO PAGO (CHECKOUT PRO)
 * Alojamiento: Neubox cPanel (PHP 8+)
 * ============================================================================
 * Registra la solicitud de cita como "pendiente" (sin bloquear aún la hora en
 * el calendario definitivo) y devuelve el enlace de pago de Mercado Pago.
 */

header('Content-Type: application/json; charset=utf-8');

$configFile = file_exists(__DIR__ . '/config.local.php')
    ? __DIR__ . '/config.local.php'
    : __DIR__ . '/config.example.php';
require_once $configFile;

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['ok' => false, 'error' => 'Método no permitido']);
    exit;
}

$input = json_decode(file_get_contents('php://input'), true);
if (!$input) {
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => 'JSON inválido']);
    exit;
}

$folio           = 'VT-' . random_int(1000, 9999);
$pacienteNombre  = trim($input['patientName'] ?? '');
$pacienteEmail   = trim($input['patientEmail'] ?? '');
$pacienteTel     = trim($input['patientPhone'] ?? '');
$rawGender       = strtolower(trim($input['patientGender'] ?? 'femenino'));
$pacienteGenero  = $rawGender === 'masculino' ? 'masculino' : 'femenino';
$allowedTypes    = ['primera', 'seguimiento', 'reset30', 'paquete3', 'paquete5'];
$rawType         = $input['type'] ?? 'primera';
$tipoConsulta    = in_array($rawType, $allowedTypes, true) ? $rawType : 'primera';
$modalidadKey    = ($input['modality'] ?? 'virtual') === 'presencial' ? 'presencial' : 'virtual';
$enfoqueClinico  = trim($input['focus'] ?? 'Valoración General');

// Tarifas oficiales: Virtual y Presencial (consultas, RESET 30 y paquetes de seguimiento)
$tarifas = [
    'virtual'    => ['primera' => 650.00, 'seguimiento' => 400.00, 'reset30' => 1790.00, 'paquete3' => 1050.00, 'paquete5' => 1650.00],
    'presencial' => ['primera' => 750.00, 'seguimiento' => 750.00, 'reset30' => 2190.00, 'paquete3' => 1950.00, 'paquete5' => 3100.00],
];
$serviceNames = [
    'primera'     => 'Primera Consulta (Valoración Inicial)',
    'seguimiento' => 'Consulta de Seguimiento',
    'reset30'     => 'Programa RESET 30 (1ª consulta + 2 seguimientos)',
    'paquete3'    => 'Paquete de 3 Seguimientos',
    'paquete5'    => 'Paquete de 5 Seguimientos',
];
$monto           = $tarifas[$modalidadKey][$tipoConsulta];
$servicio        = $serviceNames[$tipoConsulta] . ' (' . ucfirst($modalidadKey) . ')';
$modalidad       = $modalidadKey;
$fechaCita       = trim($input['dateISO'] ?? date('Y-m-d'));
$horaCita        = trim($input['timeSlot'] ?? '13:00');
$notas           = trim($input['notes'] ?? '');
$holdToken       = trim($input['holdToken'] ?? '');
if ($holdToken === '') {
    $holdToken = bin2hex(random_bytes(16));
}
$consentPrivacidad = !empty($input['consentPrivacyAcceptedAt']) ? date('Y-m-d H:i:s', strtotime($input['consentPrivacyAcceptedAt'])) : date('Y-m-d H:i:s');
$consentPoliticas  = !empty($input['consentPoliciesAcceptedAt']) ? date('Y-m-d H:i:s', strtotime($input['consentPoliciesAcceptedAt'])) : date('Y-m-d H:i:s');

try {
    $pdo = getDbConnection();

    // 0. Limpiar bloqueos temporales expirados (> 15 min)
    $pdo->exec('DELETE FROM horarios_bloqueo_temporal WHERE expira_en < NOW()');

    // 1. Verificar que ese horario no esté ya ocupado/pagado ni apartado temporalmente por otra sesión
    $stmtCheck = $pdo->prepare('SELECT COUNT(*) FROM horarios_bloqueados WHERE fecha = ? AND hora = ?');
    $stmtCheck->execute([$fechaCita, $horaCita]);
    if ($stmtCheck->fetchColumn() > 0) {
        http_response_code(409);
        echo json_encode([
            'ok' => false,
            'error' => 'Este horario acaba de ser reservado por otra paciente. Por favor elige otro horario.'
        ]);
        exit;
    }

    $stmtCheckHold = $pdo->prepare('SELECT COUNT(*) FROM horarios_bloqueo_temporal WHERE fecha = ? AND hora = ? AND expira_en >= NOW() AND hold_token <> ?');
    $stmtCheckHold->execute([$fechaCita, $horaCita, $holdToken]);
    if ($stmtCheckHold->fetchColumn() > 0) {
        http_response_code(409);
        echo json_encode([
            'ok' => false,
            'error' => 'Este horario está siendo pagado en este momento por otra paciente. Por favor intenta en unos minutos o elige otro horario.'
        ]);
        exit;
    }

    // 1b. Registrar / renovar bloqueo temporal de 15 minutos durante Checkout Pro
    $expiraEn = date('Y-m-d H:i:s', strtotime('+15 minutes'));
    $stmtHold = $pdo->prepare('
        INSERT INTO horarios_bloqueo_temporal (fecha, hora, hold_token, folio_pendiente, expira_en)
        VALUES (?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE hold_token = VALUES(hold_token), folio_pendiente = VALUES(folio_pendiente), expira_en = VALUES(expira_en)
    ');
    $stmtHold->execute([$fechaCita, $horaCita, $holdToken, $folio, $expiraEn]);

    // 2. Armar la Preferencia de Mercado Pago Checkout Pro
    $preferenceData = [
        'items' => [
            [
                'id' => $folio,
                'title' => $servicio . ' — Lic. Valeria de la Torre',
                'description' => "Cita: $fechaCita a las $horaCita ($modalidad)",
                'quantity' => 1,
                'currency_id' => 'MXN',
                'unit_price' => $monto
            ]
        ],
        'payer' => [
            'name' => $pacienteNombre,
            'email' => $pacienteEmail
        ],
        'external_reference' => $folio,
        'back_urls' => [
            'success' => SITE_URL . '/index.html?pago=aprobado&folio=' . urlencode($folio),
            'failure' => SITE_URL . '/index.html?pago=rechazado&folio=' . urlencode($folio),
            'pending' => SITE_URL . '/index.html?pago=pendiente&folio=' . urlencode($folio)
        ],
        'auto_return' => 'approved',
        'notification_url' => SITE_URL . '/api/webhook-mercadopago.php'
    ];

    $ch = curl_init('https://api.mercadopago.com/checkout/preferences');
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json',
            'Authorization: Bearer ' . MP_ACCESS_TOKEN
        ],
        CURLOPT_POSTFIELDS => json_encode($preferenceData)
    ]);
    $mpResponse = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    $mpData = json_decode($mpResponse, true);
    $preferenceId = $mpData['id'] ?? null;
    $initPoint    = $mpData['init_point'] ?? null;

    // 3. Guardar la pre-reserva como "pendiente" en MySQL (el horario queda apartado 15 min en horarios_bloqueo_temporal hasta que Mercado Pago confirme)
    $stmtInsert = $pdo->prepare('
        INSERT INTO reservas
        (folio, paciente_nombre, paciente_email, paciente_telefono, paciente_genero, tipo_consulta, modalidad, enfoque_clinico, servicio, fecha_cita, hora_cita, monto_mxn, notas, estado_pago, mp_preference_id, consentimiento_privacidad_en, consentimiento_politicas_en)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "pendiente", ?, ?, ?)
    ');
    $stmtInsert->execute([
        $folio, $pacienteNombre, $pacienteEmail, $pacienteTel, $pacienteGenero,
        $tipoConsulta, $modalidad, $enfoqueClinico, $servicio,
        $fechaCita, $horaCita, $monto, $notas, $preferenceId,
        $consentPrivacidad, $consentPoliticas
    ]);

    echo json_encode([
        'ok' => true,
        'folio' => $folio,
        'preferenceId' => $preferenceId,
        'initPoint' => $initPoint,
        'init_point' => $initPoint,
        'holdToken' => $holdToken,
        'holdExpiresAt' => $expiraEn,
        'httpCode' => $httpCode
    ]);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['ok' => false, 'error' => $e->getMessage()]);
}
