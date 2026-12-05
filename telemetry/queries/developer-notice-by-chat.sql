WITH
    __resource_filter AS
    (
        SELECT fingerprint
        FROM signoz_logs.distributed_logs_v2_resource
        WHERE simpleJSONExtractString(labels, 'service.name') =
              'ultimate-media-manager'
          AND seen_at_ts_bucket_start
              BETWEEN $start_timestamp - 1800 AND $end_timestamp
        GROUP BY fingerprint
    ),
    per_chat AS
    (
        SELECT
            attributes_string['chat_id'] AS chat_id,
            argMaxIf(
                attributes_string['chat_title'],
                timestamp,
                notEmpty(attributes_string['chat_title'])
            ) AS chat_title,
            argMax(attributes_string['mode'], timestamp) AS mode,
            argMax(attributes_string['chat_type'], timestamp) AS chat_type,
            countIf(attributes_string['action'] = 'sent') AS sent_count,
            countIf(attributes_string['action'] = 'dismissed') AS dismissed_count,
            countIf(
                attributes_string['action'] = 'dismissed'
                AND mapContains(attributes_number, 'dismiss_delay_ms')
            ) AS measured_dismiss_count,
            minIf(
                attributes_number['dismiss_delay_ms'] / 1000.0,
                attributes_string['action'] = 'dismissed'
                AND mapContains(attributes_number, 'dismiss_delay_ms')
            ) AS raw_min_dismiss_sec,
            quantileExactInclusiveIf(0.5)(
                attributes_number['dismiss_delay_ms'] / 1000.0,
                attributes_string['action'] = 'dismissed'
                AND mapContains(attributes_number, 'dismiss_delay_ms')
            ) AS raw_median_dismiss_sec,
            quantileExactInclusiveIf(0.9)(
                attributes_number['dismiss_delay_ms'] / 1000.0,
                attributes_string['action'] = 'dismissed'
                AND mapContains(attributes_number, 'dismiss_delay_ms')
            ) AS raw_p90_dismiss_sec,
            avgIf(
                attributes_number['dismiss_delay_ms'] / 1000.0,
                attributes_string['action'] = 'dismissed'
                AND mapContains(attributes_number, 'dismiss_delay_ms')
            ) AS raw_avg_dismiss_sec,
            maxIf(
                fromUnixTimestamp64Nano(timestamp),
                attributes_string['action'] = 'sent'
            ) AS last_sent_at
        FROM signoz_logs.distributed_logs_v2
        WHERE resource_fingerprint GLOBAL IN (
            SELECT fingerprint FROM __resource_filter
        )
          AND timestamp BETWEEN $start_timestamp_nano AND $end_timestamp_nano
          AND ts_bucket_start BETWEEN $start_timestamp - 1800 AND $end_timestamp
          AND scope_name = 'grammyjs-opentelemetry'
          AND attributes_string['notice'] = 'lifebox'
          AND attributes_string['action'] IN ('sent', 'dismissed')
        GROUP BY chat_id
    )
SELECT
    chat_id,
    chat_title,
    mode,
    chat_type,
    sent_count,
    dismissed_count,
    if(sent_count > 0, round(100.0 * dismissed_count / sent_count, 2), NULL) AS dismiss_rate_pct,
    if(measured_dismiss_count > 0, round(raw_min_dismiss_sec, 2), NULL) AS min_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_median_dismiss_sec, 2), NULL) AS median_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_p90_dismiss_sec, 2), NULL) AS p90_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_avg_dismiss_sec, 2), NULL) AS avg_dismiss_sec,
    last_sent_at
FROM per_chat
ORDER BY sent_count DESC, dismissed_count DESC, chat_id ASC;
