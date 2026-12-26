-- Run as the demo owner. Fixtures are rolled back even on success.
BEGIN;
SET LOCAL TIME ZONE 'UTC';
INSERT INTO raw.orders VALUES
 (-1,'测试','华东','2025-05-31 15:59Z',10000),
 (-2,'测试','华东',NULL,0);
INSERT INTO raw.order_items VALUES (-1,1,1),(-1,2,1);
INSERT INTO raw.refunds VALUES
 (-1,1,'2025-05-31 16:00Z',1000),(-1,2,'2025-06-02 12:00Z',2000);

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM raw.orders WHERE id>0)=100000;
  ASSERT (SELECT count(*) FROM analytics.paid_orders WHERE order_id=-1)=1;
  ASSERT NOT EXISTS (SELECT FROM analytics.sales_events WHERE order_id=-2);
  ASSERT (SELECT count(*) FROM analytics.sales_events WHERE order_id=-1)=3;
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events WHERE order_id=-1 AND day='2025-05-31')=10000;
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events WHERE order_id=-1 AND day='2025-06-01')=-1000;
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events WHERE order_id=-1 AND day>='2025-06-01')=-3000;
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events WHERE order_id=-1)=7000;
  ASSERT (SELECT avg(paid_fen) FROM analytics.paid_orders WHERE channel='测试')=10000;
  ASSERT NOT EXISTS (SELECT FROM analytics.sales_events WHERE day<'2025-01-01');
  ASSERT NOT EXISTS (
    SELECT order_id FROM raw.refunds JOIN raw.orders ON id=order_id
    GROUP BY order_id,paid_fen HAVING sum(amount_fen)>paid_fen);
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events WHERE order_id>0)
    = (SELECT sum(paid_fen) FROM raw.orders WHERE id>0)
      - (SELECT sum(amount_fen) FROM raw.refunds WHERE order_id>0);
  ASSERT (SELECT sum(amount_fen) FROM analytics.sales_events
          WHERE day >= '2025-06-01' AND day < '2025-07-01' AND order_id>0)=115020339;
END $$;
SET LOCAL ROLE datapilot_reader;
DO $$
BEGIN
  ASSERT (SELECT count(*) FROM analytics.paid_orders)>0;
  BEGIN
    PERFORM 1 FROM raw.orders LIMIT 1;
    RAISE EXCEPTION 'reader can access raw orders';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM analytics.paid_orders WHERE false;
    RAISE EXCEPTION 'reader can delete';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
ROLLBACK;
