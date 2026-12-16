-- The default orders view selects one shop and one day, newest first.
CREATE INDEX IF NOT EXISTS orders_shop_day_created_idx
  ON public.orders (organization_id, order_date, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS order_lines_order_id_idx
  ON public.order_lines (order_id);
