-- Studio queue. Scope before filtering, then paginate. Never return job payloads or Drive links.
BEGIN;
CREATE INDEX suno_studio_staff_queue ON public.suno_studio_orders(assignee_id,page_id,updated_at DESC,id);

-- Both the selector and the write use the same eligibility criteria. No amounts or evidence are returned.
CREATE FUNCTION app_private.suno_studio_linkable(o public.suno_studio_orders, p_tenant uuid)
RETURNS TABLE(sale_id uuid, created_at timestamptz) LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
 SELECT s.id,s.created_at FROM suno_sales s JOIN suno_sale_charges ch ON ch.sale_id=s.id AND ch.kind='song'
 WHERE o.stage='staff' AND o.sale_id IS NULL AND s.tenant_id=p_tenant AND s.page_id=o.page_id
   AND s.contact_id=o.contact_id AND s.payee_id=o.assignee_id AND s.currency='PHP'
   AND s.created_at>=o.created_at AND ch.amount_minor=(o.data->>'amountMinor')::bigint
   AND NOT EXISTS(SELECT FROM suno_studio_orders linked WHERE linked.sale_id=s.id)
 ORDER BY s.created_at DESC,s.id LIMIT 20
$$;
REVOKE ALL ON FUNCTION app_private.suno_studio_linkable(public.suno_studio_orders,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.suno_studio_report(
 p_actor uuid,p_page uuid,p_payment text,p_preview text,p_final text,p_handoff text,p_offset integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE scope jsonb:=veo_scope(p_actor); result jsonb;
BEGIN
 IF scope->>'launch_at' IS NULL OR (p_page IS NOT NULL AND NOT coalesce(veo_can_page(p_actor,p_page),false)) THEN
  RAISE EXCEPTION 'Workspace and Page access required' USING ERRCODE='42501';
 END IF;
 IF p_payment IS NULL OR p_payment NOT IN ('all','paid','unpaid','unbilled')
    OR p_preview IS NULL OR p_preview NOT IN ('all','sent','pending')
    OR p_final IS NULL OR p_final NOT IN ('all','delivered','pending','automatic','staff')
    OR p_handoff IS NULL OR p_handoff NOT IN ('all','staff','verification','active')
    OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 10000000 THEN
  RAISE EXCEPTION 'Invalid Studio filters' USING ERRCODE='22023';
 END IF;
 WITH scoped AS MATERIALIZED (
  SELECT o.id,o.page_id,o.contact_id,o.stage,o.version,o.sale_id,o.updated_at,
   c.name contact_name,p.name page_name,u.name assignee_name,
   coalesce(o.lease_until>now(),false) busy,
   CASE WHEN o.stage='staff' AND o.sale_id IS NULL THEN
      coalesce((SELECT jsonb_agg(to_jsonb(candidate) ORDER BY candidate.created_at DESC,candidate.sale_id)
        FROM app_private.suno_studio_linkable(o,(scope->>'tenant_id')::uuid) candidate),'[]'::jsonb)
   ELSE '[]'::jsonb END matching_sales,
   CASE WHEN o.data->>'songId' ~ '^SG-[A-F0-9]{8,12}$' THEN o.data->>'songId' END song_id,
   CASE WHEN o.data->>'jobId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN o.data->>'jobId' END job_id,
   CASE WHEN o.data->>'jobKind' IN ('Start','Send','SunoSubmit','SunoCollect','Progress','DrivePlan','DriveSync','OrderDraft','OrderProduce')
        THEN o.data->>'jobKind' END job_kind,
   CASE WHEN o.sale_id IS NULL THEN 'unbilled'
        WHEN app_private.suno_studio_paid(o.sale_id) THEN 'paid' ELSE 'unpaid' END payment,
   nullif(o.data->>'previewSentAt','') preview_at,
   coalesce(o.data->>'orderApi'='true' AND o.data->>'approvedPreviewId'=o.data->>'previewId',false) approved_export,
   nullif(o.data->>'deliveredAt','') delivered_at,
   CASE WHEN nullif(o.data->>'deliveredAt','') IS NULL THEN 'pending'
        WHEN o.data->>'deliverySource'='staff' THEN 'staff' ELSE 'automatic' END delivery,
   CASE WHEN o.data->>'handoffReason' ~ '^[a-zA-Z0-9_ -]{1,100}$' THEN o.data->>'handoffReason' END handoff_reason,
   coalesce((o.data->>'reminderCount')::integer,0) reminders,
   coalesce((o.data->>'lyricsRevision')::integer,0) lyrics_revisions,
   coalesce((o.data->>'songRevision')::integer,0) song_revisions
  FROM suno_studio_orders o
  JOIN pages p ON p.id=o.page_id AND p.veo_tenant_id=(scope->>'tenant_id')::uuid
  JOIN contacts c ON c.id=o.contact_id AND c.page_id=o.page_id
  JOIN users u ON u.id=o.assignee_id
  WHERE veo_can_page(p_actor,o.page_id)
   AND o.assignee_id IN (SELECT value::uuid FROM jsonb_array_elements_text(scope->'worker_ids'))
   AND (p_page IS NULL OR o.page_id=p_page)
 ), matching AS (
  SELECT * FROM scoped
  WHERE (p_payment='all' OR payment=p_payment)
   AND (p_preview='all' OR (preview_at IS NOT NULL)=(p_preview='sent'))
   AND (p_final='all' OR delivery=p_final OR (p_final='delivered' AND delivery<>'pending'))
   AND (p_handoff='all' OR stage=p_handoff OR (p_handoff='active' AND stage NOT IN ('staff','verification','delivered')))
 )
 SELECT jsonb_build_object('total',(SELECT count(*) FROM matching),'items',
  coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY updated_at DESC,id) FROM (
   SELECT * FROM matching ORDER BY updated_at DESC,id LIMIT 25 OFFSET p_offset
  ) x),'[]'::jsonb)) INTO result;
 RETURN result;
END $$;

-- Single paid order only. The server rechecks these IDs with Studio before showing a link.
CREATE FUNCTION public.suno_studio_delivery(p_actor uuid,p_order uuid,p_version integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE scope jsonb:=veo_scope(p_actor); result jsonb;
BEGIN
 SELECT jsonb_build_object('page',o.page_id,'version',o.version,'data',
  (SELECT jsonb_object_agg(k,v) FROM jsonb_each(o.data) x(k,v)
    WHERE k IN ('songId','jobId','reviewId','revision','draft','takeId','cut','previewId','previewHash','fullId','fullVideoId','pageId','pageName')))
 INTO result FROM suno_studio_orders o
 JOIN pages p ON p.id=o.page_id AND p.veo_tenant_id=(scope->>'tenant_id')::uuid
 JOIN suno_sales s ON s.id=o.sale_id AND s.page_id=o.page_id AND s.contact_id=o.contact_id AND s.tenant_id=p.veo_tenant_id
 WHERE o.id=p_order AND o.version=p_version AND o.stage IN ('staff','delivered')
  AND scope->>'launch_at' IS NOT NULL AND veo_can_page(p_actor,o.page_id)
  AND o.assignee_id IN (SELECT value::uuid FROM jsonb_array_elements_text(scope->'worker_ids'))
  AND o.data->>'orderApi'='true' AND o.data->>'approvalMid' IS NOT NULL
  AND o.data->>'approvedPreviewId'=o.data->>'previewId' AND app_private.suno_studio_paid(o.sale_id);
 IF result IS NULL THEN RAISE EXCEPTION 'Paid order access required' USING ERRCODE='42501'; END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.suno_studio_delivery(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.suno_studio_delivery(uuid,uuid,integer) TO service_role;

-- A takeover cancels future work. Manual delivery records a staff attestation only.
CREATE FUNCTION public.suno_studio_staff_action(
 p_actor uuid,p_order uuid,p_version integer,p_action text,p_reason text,p_sale uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE scope jsonb:=veo_scope(p_actor); item suno_studio_orders; previous jsonb; result jsonb;
BEGIN
 IF p_action IS NULL OR p_action NOT IN ('takeover','delivered','link_sale')
    OR (p_action='link_sale')<>(p_sale IS NOT NULL)
    OR p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 3 AND 500 THEN
  RAISE EXCEPTION 'Choose a Studio action and reason' USING ERRCODE='22023';
 END IF;
 SELECT o.* INTO item FROM suno_studio_orders o
 JOIN pages p ON p.id=o.page_id AND p.veo_tenant_id=(scope->>'tenant_id')::uuid
 WHERE o.id=p_order AND scope->>'launch_at' IS NOT NULL AND veo_can_page(p_actor,o.page_id)
  AND o.assignee_id IN (SELECT value::uuid FROM jsonb_array_elements_text(scope->'worker_ids'))
 FOR UPDATE OF o;
 IF NOT FOUND THEN RAISE EXCEPTION 'Studio assignment required' USING ERRCODE='42501'; END IF;
 IF item.version IS DISTINCT FROM p_version OR item.lease_until>clock_timestamp() THEN
  RAISE EXCEPTION 'Order changed or worker active' USING ERRCODE='40001';
 END IF;
 IF item.stage='delivered' OR nullif(item.data->>'deliveredAt','') IS NOT NULL
    OR (p_action='takeover' AND item.stage='staff')
    OR (p_action IN ('delivered','link_sale') AND item.stage<>'staff') THEN
  RAISE EXCEPTION 'Invalid Studio transition' USING ERRCODE='22023';
 END IF;
 previous:=jsonb_build_object('stage',item.stage,'version',item.version,'sale_id',item.sale_id);
 IF p_action='link_sale' THEN
  PERFORM 1 FROM suno_sales s JOIN app_private.suno_studio_linkable(item,(scope->>'tenant_id')::uuid) m
   ON m.sale_id=s.id WHERE s.id=p_sale FOR UPDATE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'No eligible matching sale' USING ERRCODE='22023'; END IF;
  item.sale_id:=p_sale;
 ELSIF p_action='delivered' THEN
  -- Serialize against the sale lock used by verified payments and refunds.
  PERFORM 1 FROM suno_sales s WHERE s.id=item.sale_id AND s.tenant_id=(scope->>'tenant_id')::uuid
   AND s.contact_id=item.contact_id AND s.page_id=item.page_id FOR UPDATE;
  IF NOT FOUND OR app_private.suno_studio_paid(item.sale_id) IS NOT TRUE THEN
   RAISE EXCEPTION 'Verified payment required' USING ERRCODE='22023';
  END IF;
  IF item.data->>'orderApi'='true' AND (item.data->>'previewId' IS NULL OR
     item.data->>'approvedPreviewId' IS DISTINCT FROM item.data->>'previewId') THEN
   RAISE EXCEPTION 'Approved preview required' USING ERRCODE='22023';
  END IF;
  item.stage:='delivered';
  item.data:=item.data||jsonb_build_object('deliveredAt',clock_timestamp(),'deliverySource','staff');
 ELSE
  item.stage:='staff';
  item.data:=item.data||jsonb_build_object('handoffReason','staff_takeover');
 END IF;
 UPDATE app_private.suno_studio_inbox SET payload=NULL WHERE order_id=item.id AND payload IS NOT NULL;
 UPDATE suno_studio_orders SET stage=item.stage,data=item.data,sale_id=item.sale_id,next_at=NULL,lease=NULL,lease_until=NULL,
  version=version+1,updated_at=clock_timestamp() WHERE id=item.id RETURNING * INTO item;
 result:=jsonb_build_object('stage',item.stage,'version',item.version);
 IF p_action='link_sale' THEN result:=result||jsonb_build_object('sale_id',item.sale_id); END IF;
 INSERT INTO app_private.suno_studio_history(order_id,version,stage,recorded_at,evidence)
 VALUES(item.id,item.version,item.stage,item.updated_at,jsonb_build_object('actor',p_actor,'action',p_action,'sale_id',item.sale_id));
 INSERT INTO veo_audit(tenant_id,actor_id,action,entity_id,before_value,after_value,reason)
 VALUES((scope->>'tenant_id')::uuid,p_actor,'suno_studio_'||p_action,item.id,previous,result,btrim(p_reason));
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.suno_studio_report(uuid,uuid,text,text,text,text,integer),
 public.suno_studio_staff_action(uuid,uuid,integer,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.suno_studio_report(uuid,uuid,text,text,text,text,integer),
 public.suno_studio_staff_action(uuid,uuid,integer,text,text,uuid) TO service_role;
INSERT INTO app_private.schema_migrations(version,description)
 VALUES('202612290102','Scoped Studio queue and audited staff takeover and delivery');
NOTIFY pgrst,'reload schema';
COMMIT;
