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
    dismissals AS
    (
        SELECT
            attributes_string['mode'] AS mode,
            attributes_number['dismiss_delay_ms'] / 1000.0 AS delay_sec
        FROM signoz_logs.distributed_logs_v2
        WHERE resource_fingerprint GLOBAL IN (
            SELECT fingerprint FROM __resource_filter
        )
          AND timestamp BETWEEN $start_timestamp_nano AND $end_timestamp_nano
          AND ts_bucket_start BETWEEN $start_timestamp - 1800 AND $end_timestamp
          AND scope_name = 'grammyjs-opentelemetry'
          AND attributes_string['notice'] = 'lifebox'
          AND attributes_string['action'] = 'dismissed'
          AND mapContains(attributes_number, 'dismiss_delay_ms')
    ),
    bucketed AS
    (
        SELECT
            mode,
            multiIf(
                delay_sec < 5, 1,
                delay_sec < 15, 2,
                delay_sec < 60, 3,
                delay_sec < 300, 4,
                delay_sec < 1800, 5,
                delay_sec < 7200, 6,
                delay_sec < 86400, 7,
                8
            ) AS bucket_order,
            multiIf(
                delay_sec < 5, '< 5s',
                delay_sec < 15, '5-15s',
                delay_sec < 60, '15-60s',
                delay_sec < 300, '1-5m',
                delay_sec < 1800, '5-30m',
                delay_sec < 7200, '30m-2h',
                delay_sec < 86400, '2-24h',
                '> 24h'
            ) AS dismiss_speed_bucket
        FROM dismissals
    )
SELECT
    dismiss_speed_bucket,
    count() AS total_dismissed,
    countIf(mode = 'group') AS group_dismissed,
    countIf(mode = 'guest') AS guest_dismissed
FROM bucketed
GROUP BY bucket_order, dismiss_speed_bucket
ORDER BY bucket_order ASC;
