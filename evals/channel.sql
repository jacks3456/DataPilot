WITH totals AS (
  SELECT channel,
    sum(CASE WHEN day < '2025-06-01' THEN amount_fen ELSE 0 END) AS may,
    sum(CASE WHEN day >= '2025-06-01' THEN amount_fen ELSE 0 END) AS june
  FROM analytics.sales_events
  WHERE day >= '2025-05-01' AND day < '2025-07-01'
  GROUP BY GROUPING SETS ((channel), ())
)
SELECT coalesce(channel,'合计') AS channel, may, june, june-may AS delta_fen
FROM totals ORDER BY channel IS NULL, delta_fen;
