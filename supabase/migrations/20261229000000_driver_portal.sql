-- Historical deliveries were all external.
ALTER TABLE public.delivery_drivers ADD COLUMN is_internal boolean NOT NULL DEFAULT false;
ALTER TABLE public.orders ADD COLUMN internal_delivery boolean NOT NULL DEFAULT false;
CREATE INDEX driver_portal_orders_idx ON public.orders(organization_id,delivery_driver_id,status,delivery_date,id);

CREATE TABLE public.driver_access (
 driver_id uuid PRIMARY KEY REFERENCES public.delivery_drivers(id) ON DELETE CASCADE,
 link_hash text UNIQUE NOT NULL,
 pin_hash text NOT NULL,
 attempts int NOT NULL DEFAULT 0,
 window_start timestamptz NOT NULL DEFAULT now(),
 session_hash text UNIQUE,
 expires_at timestamptz
);
CREATE TABLE public.driver_confirmations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL,
 driver_id uuid NOT NULL,
 order_id uuid NOT NULL,
 confirmed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.driver_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.driver_access, public.driver_confirmations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.driver_access, public.driver_confirmations TO service_role;

CREATE FUNCTION public.snapshot_driver_type() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status IN ('delivered','returned','cancelled') AND NEW.status IN ('delivered','returned','cancelled') THEN
   NEW.internal_delivery := OLD.internal_delivery;
 ELSE
   SELECT is_internal INTO NEW.internal_delivery FROM delivery_drivers
    WHERE id=NEW.delivery_driver_id AND organization_id=NEW.organization_id FOR SHARE;
   NEW.internal_delivery := coalesce(NEW.internal_delivery,false);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER snapshot_driver_type BEFORE INSERT OR UPDATE OF delivery_driver_id,status,internal_delivery ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.snapshot_driver_type();

CREATE FUNCTION public.sync_driver_settings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
 IF NOT NEW.is_active THEN DELETE FROM driver_access WHERE driver_id=NEW.id; END IF;
 IF NEW.is_internal <> OLD.is_internal THEN
  UPDATE orders SET internal_delivery=NEW.is_internal
   WHERE delivery_driver_id=NEW.id AND organization_id=NEW.organization_id AND status NOT IN ('delivered','cancelled','returned');
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sync_driver_settings AFTER UPDATE OF is_internal,is_active ON public.delivery_drivers
 FOR EACH ROW EXECUTE FUNCTION public.sync_driver_settings();

-- Reserve an attempt before doing the expensive PIN comparison, even under concurrent requests.
CREATE FUNCTION public.driver_login_attempt(p_link text) RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path=public AS $$
 UPDATE driver_access a SET
   attempts=CASE WHEN window_start < now()-interval '15 minutes' THEN 1 ELSE attempts+1 END,
   window_start=CASE WHEN window_start < now()-interval '15 minutes' THEN now() ELSE window_start END
 FROM delivery_drivers d WHERE a.driver_id=d.id AND d.is_active AND a.link_hash=p_link
 AND (a.attempts<5 OR a.window_start < now()-interval '15 minutes') RETURNING a.pin_hash;
$$;

CREATE FUNCTION public.confirm_driver_delivery(p_session text,p_order uuid,p_version timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=public AS $$
DECLARE d delivery_drivers%ROWTYPE; item orders%ROWTYPE;
BEGIN
 SELECT driver.* INTO d FROM delivery_drivers driver JOIN driver_access a ON a.driver_id=driver.id
 WHERE a.session_hash=p_session AND a.expires_at>now() AND driver.is_active FOR SHARE OF driver,a;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT * INTO item FROM orders WHERE id=p_order AND organization_id=d.organization_id AND delivery_driver_id=d.id FOR UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF item.status='delivered' THEN RETURN true; END IF;
 IF item.status NOT IN ('confirmed','in_progress') OR item.updated_at IS DISTINCT FROM p_version THEN RETURN false; END IF;
 UPDATE orders SET status='delivered',delivered_at=now(),updated_at=now(),
  delivery_date=coalesce(delivery_date,(now() AT TIME ZONE 'Africa/Abidjan')::date) WHERE id=item.id;
 INSERT INTO driver_confirmations(organization_id,driver_id,order_id) VALUES(d.organization_id,d.id,item.id);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.driver_login_attempt(text), public.confirm_driver_delivery(text,uuid,timestamptz),
 public.snapshot_driver_type(), public.sync_driver_settings() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.driver_login_attempt(text), public.confirm_driver_delivery(text,uuid,timestamptz) TO service_role;

DROP TRIGGER orders_record_delivery_day ON public.orders;
CREATE TRIGGER orders_record_delivery_day AFTER INSERT OR UPDATE OF delivery_driver_id,delivery_date,status,confirmation_amount,delivery_fee,internal_delivery ON public.orders
 FOR EACH ROW EXECUTE FUNCTION public.record_delivery_day();
CREATE OR REPLACE FUNCTION public.record_delivery_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_amount numeric; v_collected numeric;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF OLD.delivery_date IS NOT NULL AND OLD.delivery_driver_id IS NOT NULL
      AND (NEW.delivery_date IS DISTINCT FROM OLD.delivery_date OR NEW.delivery_driver_id IS DISTINCT FROM OLD.delivery_driver_id) THEN
      UPDATE public.order_delivery_assignments SET status='postponed'
        WHERE order_id=OLD.id AND driver_id=OLD.delivery_driver_id AND assignment_date=OLD.delivery_date AND status NOT IN ('delivered','cancelled');
    END IF;
  END IF;
  IF NEW.delivery_date IS NULL OR NEW.delivery_driver_id IS NULL THEN RETURN NEW; END IF;
  SELECT GREATEST(0,COALESCE(SUM(line_total),0)-NEW.confirmation_amount) INTO v_amount
    FROM public.order_lines WHERE order_id=NEW.id;
  SELECT GREATEST(0,COALESCE(SUM(line_total),0)+NEW.delivery_fee-NEW.confirmation_amount) INTO v_collected FROM public.order_lines WHERE order_id=NEW.id;
  IF NEW.internal_delivery THEN v_amount:=v_collected; END IF;
  INSERT INTO public.order_delivery_assignments(organization_id,order_id,driver_id,assignment_date,status,remittable_amount,collected_amount)
    VALUES(NEW.organization_id,NEW.id,NEW.delivery_driver_id,NEW.delivery_date,
      CASE WHEN NEW.status IN ('received','confirmed') THEN 'in_progress' WHEN NEW.status='returned' THEN 'cancelled' ELSE NEW.status END,v_amount,v_collected)
    ON CONFLICT(order_id,driver_id,assignment_date) DO UPDATE SET driver_id=excluded.driver_id,status=excluded.status,remittable_amount=excluded.remittable_amount,collected_amount=excluded.collected_amount;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_delivery_day() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.refresh_delivery_day_amount() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_order uuid;
BEGIN
  v_order:=CASE WHEN TG_OP='DELETE' THEN OLD.order_id ELSE NEW.order_id END;
  UPDATE public.order_delivery_assignments a
    SET collected_amount=GREATEST(0,(SELECT COALESCE(SUM(l.line_total),0) FROM public.order_lines l WHERE l.order_id=v_order)+o.delivery_fee-o.confirmation_amount),
      remittable_amount=GREATEST(0,(SELECT COALESCE(SUM(l.line_total),0) FROM public.order_lines l WHERE l.order_id=v_order)+CASE WHEN o.internal_delivery THEN o.delivery_fee ELSE 0 END-o.confirmation_amount)
    FROM public.orders o WHERE o.id=v_order AND a.order_id=o.id AND a.driver_id=o.delivery_driver_id AND a.assignment_date=o.delivery_date;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_delivery_day_amount() FROM PUBLIC,anon,authenticated;
-- Keep shop totals independent of the visible tab and page.
CREATE OR REPLACE FUNCTION public.delivery_summary_page(
  p_org uuid, p_archived boolean, p_offset integer, p_limit integer
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
WITH parcels AS (
  SELECT o.delivery_driver_id AS driver, o.status, o.internal_delivery,
    greatest(0, o.confirmation_amount) AS deposit,
    greatest(0, o.delivery_fee) AS fee,
    CASE WHEN o.status = 'delivered' THEN coalesce((
      SELECT sum(coalesce(l.line_total, l.unit_price * l.quantity))
      FROM order_lines l WHERE l.order_id = o.id
    ), 0) ELSE 0 END AS amount
  FROM orders o WHERE o.organization_id = p_org AND o.delivery_driver_id IS NOT NULL
), packages AS (
  SELECT driver, count(*) AS assigned,
    count(*) FILTER (WHERE status IN ('received','confirmed','in_progress')) AS pending,
    count(*) FILTER (WHERE status = 'delivered') AS delivered,
    count(*) FILTER (WHERE status = 'cancelled') AS cancelled,
    sum(greatest(0, amount + fee - deposit)) FILTER (WHERE status = 'delivered') AS collected,
    sum(greatest(0, amount + CASE WHEN internal_delivery THEN fee ELSE 0 END - deposit)) FILTER (WHERE status = 'delivered') AS owed
  FROM parcels GROUP BY driver
), paid AS (
  SELECT delivery_driver_id AS driver, sum(amount) AS remitted
  FROM delivery_settlements WHERE organization_id = p_org GROUP BY delivery_driver_id
), summaries AS (
  SELECT d.*, coalesce(p.assigned,0) AS packages_assigned, coalesce(p.pending,0) AS packages_in_progress,
    coalesce(p.delivered,0) AS packages_delivered, coalesce(p.cancelled,0) AS packages_cancelled,
    coalesce(round(100.0 * p.delivered / nullif(p.delivered + p.cancelled,0)),0) AS success_rate,
    coalesce(p.collected,0) AS amount_collected, greatest(0,p.collected-p.owed) AS amount_delivery_fees,
    coalesce(s.remitted,0) AS amount_remitted, greatest(0,p.owed-coalesce(s.remitted,0)) AS amount_due
  FROM delivery_drivers d LEFT JOIN packages p ON p.driver=d.id LEFT JOIN paid s ON s.driver=d.id
  WHERE d.organization_id=p_org
), visible AS (
  SELECT * FROM summaries WHERE p_archived IS NULL OR is_active <> p_archived
  ORDER BY name,id OFFSET p_offset LIMIT p_limit
)
SELECT jsonb_build_object(
  'rows', coalesce((SELECT jsonb_agg(v ORDER BY name,id) FROM visible v),'[]'::jsonb),
  'counts', jsonb_build_object('active',count(*) FILTER (WHERE is_active),'archived',count(*) FILTER (WHERE NOT is_active)),
  'totals', jsonb_build_object('active',coalesce(sum(packages_in_progress),0),
    'delivered',coalesce(sum(packages_delivered),0),'due',coalesce(sum(amount_due),0))
) FROM summaries;
$$;
REVOKE ALL ON FUNCTION public.delivery_summary_page(uuid,boolean,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delivery_summary_page(uuid,boolean,integer,integer) TO service_role;

CREATE OR REPLACE FUNCTION build_period_snapshot(p_org UUID,p_start DATE,p_end DATE)
RETURNS JSONB LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
WITH delivered AS (
  SELECT ord.id,ord.seller_id,ord.live_session_id,ord.channel,
    CASE WHEN ord.internal_delivery THEN ord.delivery_fee ELSE 0 END delivery_income,
    SUM(ol.line_total)+CASE WHEN ord.internal_delivery THEN ord.delivery_fee ELSE 0 END revenue,SUM(ol.total_cost) cost
  FROM orders ord JOIN order_lines ol ON ol.order_id=ord.id
  WHERE ord.organization_id=p_org AND ord.status='delivered'
    AND (ord.delivered_at AT TIME ZONE 'Africa/Abidjan')::date BETWEEN p_start AND p_end
  GROUP BY ord.id
), totals AS (
  SELECT COUNT(*) delivered_orders,COALESCE(SUM(delivery_income),0) delivery_income,COALESCE(SUM(revenue),0) revenue,COALESCE(SUM(cost),0) cost FROM delivered
), exp AS (
  SELECT COALESCE(SUM(amount) FILTER(WHERE category<>'stock'),0) operating,
    COALESCE(SUM(amount) FILTER(WHERE category='stock'),0) stock,
    COALESCE(SUM(amount) FILTER(WHERE category IN('salary','rent','internet','electricity')),0) fixed,
    COALESCE(SUM(amount) FILTER(WHERE category NOT IN('stock','salary','rent','internet','electricity')),0) other
  FROM expenses WHERE organization_id=p_org AND expense_date BETWEEN p_start AND p_end
)
SELECT jsonb_build_object(
  'deliveryIncome',t.delivery_income,'revenue',t.revenue,'costOfGoods',t.cost,'stockPurchases',e.stock,'fixedExpenses',e.fixed,
  'otherExpenses',e.other,'expenses',e.operating,'estimatedProfit',t.revenue-t.cost-e.operating,
  'orders',(SELECT COUNT(*) FROM orders WHERE organization_id=p_org AND order_date BETWEEN p_start AND p_end),
  'deliveredOrders',t.delivered_orders,
  'cancelledOrders',(SELECT COUNT(*) FROM orders WHERE organization_id=p_org AND status='cancelled' AND order_date BETWEEN p_start AND p_end),
  'averageBasket',CASE WHEN t.delivered_orders=0 THEN 0 ELSE t.revenue/t.delivered_orders END,
  'topProducts',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
    SELECT pr.name,SUM(ol.quantity) quantity,SUM(ol.line_total) revenue
    FROM orders ord JOIN order_lines ol ON ol.order_id=ord.id JOIN products pr ON pr.id=ol.product_id
    WHERE ord.organization_id=p_org AND ord.status='delivered' AND (ord.delivered_at AT TIME ZONE 'Africa/Abidjan')::date BETWEEN p_start AND p_end
    GROUP BY pr.id,pr.name ORDER BY SUM(ol.quantity) DESC,pr.name LIMIT 10) x),'[]'::jsonb),
  'sellers',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
    SELECT sp.full_name name,COUNT(*) orders,SUM(d.revenue) revenue FROM delivered d
    JOIN sales_people sp ON sp.id=d.seller_id GROUP BY sp.id,sp.full_name ORDER BY SUM(d.revenue) DESC,sp.full_name) x),'[]'::jsonb),
  'lives',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
    SELECT COALESCE(ls.name,'Live') name,ls.slot,COUNT(*) orders,SUM(d.revenue) revenue FROM delivered d
    JOIN live_sessions ls ON ls.id=d.live_session_id GROUP BY ls.id,ls.name,ls.slot ORDER BY SUM(d.revenue) DESC) x),'[]'::jsonb),
  'channels',COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
    SELECT d.channel,COUNT(*) orders,SUM(d.revenue) revenue FROM delivered d GROUP BY d.channel ORDER BY SUM(d.revenue) DESC) x),'[]'::jsonb)
) FROM totals t CROSS JOIN exp e;
$$;

CREATE FUNCTION public.driver_balance(p_org uuid, p_driver uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=public AS $$
 WITH amounts AS (
   SELECT greatest(0, coalesce(sum(coalesce(l.line_total,l.quantity*l.unit_price)),0)
     + CASE WHEN o.internal_delivery THEN o.delivery_fee ELSE 0 END - o.confirmation_amount) AS due
   FROM orders o LEFT JOIN order_lines l ON l.order_id=o.id
   WHERE o.organization_id=p_org AND o.delivery_driver_id=p_driver AND o.status='delivered'
   GROUP BY o.id
 )
 SELECT greatest(0,coalesce(sum(due),0) - coalesce((SELECT sum(amount) FROM delivery_settlements
   WHERE organization_id=p_org AND delivery_driver_id=p_driver),0)) FROM amounts;
$$;
REVOKE ALL ON FUNCTION public.driver_balance(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.driver_balance(uuid,uuid) TO service_role;
