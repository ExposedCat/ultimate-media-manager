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
    grouped AS
    (
        SELECT
            if(grouping(mode) = 1, 'TOTAL', mode) AS scope,
            countIf(action = 'sent') AS sent_count,
            uniqExactIf(chat_id, action = 'sent') AS unique_chats_sent,
            countIf(action = 'dismissed') AS dismissed_count,
            uniqExactIf(chat_id, action = 'dismissed') AS unique_chats_dismissed,
            countIf(action = 'dismissed' AND has_delay) AS measured_dismiss_count,
            minIf(delay_sec, action = 'dismissed' AND has_delay) AS raw_min_dismiss_sec,
            quantileExactInclusiveIf(0.5)(delay_sec, action = 'dismissed' AND has_delay) AS raw_median_dismiss_sec,
            quantileExactInclusiveIf(0.9)(delay_sec, action = 'dismissed' AND has_delay) AS raw_p90_dismiss_sec,
            avgIf(delay_sec, action = 'dismissed' AND has_delay) AS raw_avg_dismiss_sec,
            maxIf(delay_sec, action = 'dismissed' AND has_delay) AS raw_max_dismiss_sec
        FROM
        (
            SELECT
                attributes_string['mode'] AS mode,
                attributes_string['action'] AS action,
                attributes_string['chat_id'] AS chat_id,
                mapContains(attributes_number, 'dismiss_delay_ms') AS has_delay,
                attributes_number['dismiss_delay_ms'] / 1000.0 AS delay_sec
            FROM signoz_logs.distributed_logs_v2
            WHERE resource_fingerprint GLOBAL IN (
                SELECT fingerprint FROM __resource_filter
            )
              AND timestamp BETWEEN $start_timestamp_nano AND $end_timestamp_nano
              AND ts_bucket_start BETWEEN $start_timestamp - 1800 AND $end_timestamp
              AND scope_name = 'grammyjs-opentelemetry'
              AND attributes_string['notice'] = 'lifebox'
              AND attributes_string['action'] IN ('sent', 'dismissed')
        )
        GROUP BY GROUPING SETS ((mode), ())
    )
SELECT
    scope,
    sent_count,
    unique_chats_sent,
    dismissed_count,
    unique_chats_dismissed,
    if(sent_count > 0, round(100.0 * dismissed_count / sent_count, 2), NULL) AS dismiss_rate_pct,
    if(measured_dismiss_count > 0, round(raw_min_dismiss_sec, 2), NULL) AS min_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_median_dismiss_sec, 2), NULL) AS median_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_p90_dismiss_sec, 2), NULL) AS p90_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_avg_dismiss_sec, 2), NULL) AS avg_dismiss_sec,
    if(measured_dismiss_count > 0, round(raw_max_dismiss_sec, 2), NULL) AS max_dismiss_sec
FROM grouped
ORDER BY (scope = 'TOTAL') DESC, scope ASC;
