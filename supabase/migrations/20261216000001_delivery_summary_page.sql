-- Keep shop totals independent of the visible tab and page.
CREATE OR REPLACE FUNCTION public.delivery_summary_page(
  p_org uuid, p_archived boolean, p_offset integer, p_limit integer
) RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
WITH parcels AS (
  SELECT o.delivery_driver_id AS driver, o.status,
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
    sum(greatest(0, amount - deposit)) FILTER (WHERE status = 'delivered') AS owed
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
