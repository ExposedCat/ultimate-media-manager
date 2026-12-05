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
    )
SELECT
    dateTrunc(
        $bucket,
        fromUnixTimestamp64Nano(timestamp)
    ) AS ts,
    concat(
        attributes_string['mode'],
        ':',
        attributes_string['action']
    ) AS series,
    toFloat64(count()) AS value
FROM signoz_logs.distributed_logs_v2
WHERE resource_fingerprint GLOBAL IN (
    SELECT fingerprint FROM __resource_filter
)
  AND timestamp BETWEEN $start_timestamp_nano AND $end_timestamp_nano
  AND ts_bucket_start BETWEEN $start_timestamp - 1800 AND $end_timestamp
  AND scope_name = 'grammyjs-opentelemetry'
  AND attributes_string['notice'] = 'lifebox'
  AND attributes_string['action'] IN ('sent', 'dismissed')
GROUP BY ts, series
ORDER BY ts ASC, series ASC;
