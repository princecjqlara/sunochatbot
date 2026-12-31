-- Additive. Existing customers and sales are never enrolled by this migration.
begin;
create table public.suno_studio_orders (
 id uuid primary key default gen_random_uuid(), page_id uuid not null references pages(id),
 contact_id uuid not null references contacts(id), assignee_id uuid not null references veo_accounts(user_id),
 sale_id uuid unique references suno_sales(id), stage text not null, data jsonb not null,
 version integer not null default 1, next_at timestamptz, lease_until timestamptz, lease uuid,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index suno_studio_active on suno_studio_orders(page_id,contact_id) where stage <> 'delivered';
create unique index suno_studio_project on suno_studio_orders((data->>'songId'));
create index suno_studio_due on suno_studio_orders(next_at) where next_at is not null;
alter table suno_studio_orders enable row level security;
revoke all on suno_studio_orders from public,anon,authenticated,service_role;
create table app_private.suno_studio_inbox (
 page_id uuid not null, mid text not null, order_id uuid not null references suno_studio_orders(id),
 at_time timestamptz not null, payload jsonb, primary key(page_id,mid)
);
create index suno_studio_pending on app_private.suno_studio_inbox(order_id,at_time) where payload is not null;
create table app_private.suno_studio_history (
 order_id uuid not null references suno_studio_orders(id), version integer not null, stage text not null,
 recorded_at timestamptz not null default now(), evidence jsonb not null, primary key(order_id,version)
);
revoke all on app_private.suno_studio_inbox,app_private.suno_studio_history from public,anon,authenticated,service_role;

create function app_private.suno_studio_paid(p_sale uuid) returns boolean language sql stable
set search_path=public,pg_temp as $$
 select exists(select 1 from suno_sale_charges c where c.sale_id=p_sale and c.kind='song' and
   c.amount_minor <= (select coalesce(sum(case when p.kind='refund' then -p.amount_minor else p.amount_minor end),0)
   from suno_sale_payments p where p.sale_id=c.sale_id and p.charge_id=c.id and p.basis='song'))
$$;
revoke all on function app_private.suno_studio_paid(uuid) from public,anon,authenticated,service_role;

create function public.suno_studio_enqueue(p_event jsonb,p_setup jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare pgid uuid:=(p_event->>'pageId')::uuid; cid uuid:=(p_event->>'contactId')::uuid;
 assignee uuid:=(p_setup->>'assigneeId')::uuid; stamp timestamptz:=(p_event->>'at')::timestamptz;
 o suno_studio_orders; source_id text; customer text;
begin
 perform pg_advisory_xact_lock(hashtextextended(cid::text,2901));
 if exists(select from app_private.suno_studio_inbox where page_id=pgid and mid=p_event->>'mid') then return; end if;
 select * into o from suno_studio_orders where page_id=pgid and contact_id=cid order by created_at desc limit 1 for update;
 if o.stage='staff' then return; end if;
 if o.id is null or o.stage='delivered' then
   if stamp<=o.updated_at or jsonb_typeof(p_event->'details') is distinct from 'object' or p_event->'details'='{}'::jsonb then return; end if;
   select p.fb_page_id,c.name into source_id,customer from contacts c join pages p on p.id=c.page_id
    where c.id=cid and c.page_id=pgid;
   if source_id is null or not coalesce(veo_can_page(assignee,pgid),false) then
     raise exception 'Invalid Studio scope' using errcode='42501'; end if;
   insert into suno_studio_orders(page_id,contact_id,assignee_id,stage,data,next_at)
    values(pgid,cid,assignee,'offer',jsonb_build_object(
     'orderApi',coalesce((p_setup->>'orderApi')::boolean,false),
     'newClient',o.id is null,
     'songId',case when p_setup->>'orderApi'='true' then null else 'SG-'||upper(left(replace(gen_random_uuid()::text,'-',''),12)) end,
     'clientId','C-'||upper(replace(cid::text,'-','')), 'pageName',p_setup->>'pageName',
     'pageId',source_id,'client',customer,'details',p_event->'details','amountMinor',(p_setup->>'amountMinor')::bigint,
     'lyricsRevision',0,'songRevision',0,'reminderCount',0),now()) returning * into o;
   insert into app_private.suno_studio_inbox values(pgid,p_event->>'mid',o.id,stamp,null);
 else
   insert into app_private.suno_studio_inbox values(pgid,p_event->>'mid',o.id,stamp,p_event-'details');
   update suno_studio_orders set next_at=now() where id=o.id;
 end if;
end $$;

create function public.suno_studio_claim(p_pages uuid[],p_desk boolean,p_limit integer) returns setof jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare o suno_studio_orders; incoming jsonb;
begin
 for o in select s.* from suno_studio_orders s where s.page_id=any(p_pages)
   and s.stage not in ('staff','delivered') and s.next_at<=now() and (s.lease_until is null or s.lease_until<now())
   and ((s.stage in ('enroll','local_approval') and not exists(select from app_private.suno_studio_inbox i
        where i.order_id=s.id and i.payload is not null))=p_desk)
   order by s.next_at,s.id limit least(p_limit,10) for update skip locked
 loop
   select payload into incoming from app_private.suno_studio_inbox where order_id=o.id and payload is not null order by at_time,mid limit 1;
   update suno_studio_orders set lease=gen_random_uuid(),lease_until=now()+interval '4 minutes' where id=o.id returning * into o;
   return next to_jsonb(o)||jsonb_build_object('incoming',incoming,'paid',app_private.suno_studio_paid(o.sale_id));
 end loop;
end $$;

-- A newer inbound during processing preempts external effects, including a stop or receipt.
create function public.suno_studio_current(p_id uuid,p_lease uuid,p_mid text,p_paid boolean) returns boolean
language sql security definer set search_path=public,pg_temp as $$
 select exists(select from suno_studio_orders o where id=p_id and lease=p_lease and lease_until>now()
  and stage not in ('staff','delivered') and coalesce(veo_can_page(assignee_id,page_id),false)
  and (p_paid is null or app_private.suno_studio_paid(sale_id)=p_paid)
  and not exists(select from app_private.suno_studio_inbox i where i.order_id=o.id and i.payload is not null
    and i.mid is distinct from p_mid))
$$;

create function public.suno_studio_finish(p_id uuid,p_lease uuid,p_mid text,p_stage text,p_data jsonb,p_next timestamptz)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare o suno_studio_orders; result jsonb;
begin
 select * into o from suno_studio_orders where id=p_id and lease=p_lease and lease_until>now() for update;
 if not found or o.stage in ('staff','delivered') then raise exception 'Expired Studio claim' using errcode='40001'; end if;
 if p_stage='invoice' and o.sale_id is null then
   if o.stage<>'preview_review' or p_data->>'approvedPreviewId' is distinct from o.data->>'previewId'
      or o.data->>'previewId' is null then raise exception 'Preview approval required'; end if;
   result:=suno_sale_action(o.assignee_id,'sale',jsonb_build_object('request_id',o.id,'page_id',o.page_id,
    'contact_id',o.contact_id,'payee_id',o.assignee_id,'currency','PHP','amount_minor',o.data->'amountMinor',
    'description','Studio song '||(o.data->>'songId')));
   o.sale_id:=(result->>'sale_id')::uuid;
   if o.sale_id is null then raise exception 'Missing sale'; end if;
 end if;
 update app_private.suno_studio_inbox set payload=null where order_id=o.id and (mid=p_mid or p_stage in ('staff','delivered'));
 if exists(select from app_private.suno_studio_inbox where order_id=o.id and payload is not null) then p_next:=now(); end if;
 -- Idle checks must not churn the staff list or write an audit row every minute.
 if p_mid is null and p_stage=o.stage and p_data=o.data then
   update suno_studio_orders set next_at=p_next,lease=null,lease_until=null where id=o.id;
   return;
 end if;
 update suno_studio_orders set stage=p_stage,data=p_data,version=version+1,updated_at=clock_timestamp(),
   sale_id=o.sale_id,next_at=p_next,lease=null,lease_until=null where id=o.id returning * into o;
 insert into app_private.suno_studio_history values(o.id,o.version,o.stage,o.updated_at,
   jsonb_strip_nulls(jsonb_build_object('mid',p_mid,'job',p_data->'jobId','lyrics',p_data->'lyricsRevision',
    'revision',p_data->'songRevision','reminders',p_data->'reminderCount','ack',p_data->'ack',
    'reason',p_data->'handoffReason','approved',p_data->'approvedPreviewId','review',p_data->'reviewId')));
end $$;

create function public.suno_studio_desk_finish(p_id uuid,p_lease uuid,p_ok boolean,p_revision integer,p_draft integer,p_review text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare o suno_studio_orders; target text;
begin
 select * into o from suno_studio_orders where id=p_id and lease=p_lease and lease_until>now()
   and stage in ('enroll','local_approval') for update;
 if not found then raise exception 'Expired Studio task' using errcode='40001'; end if;
 if p_ok is not true then
   target:='staff'; o.data:=o.data||'{"handoffReason":"desktop_failed"}'::jsonb;
 elsif o.stage='enroll' then target:='start';
 else
   if p_revision is distinct from coalesce((o.data->>'revision')::integer,0)+1
     or p_draft is null or p_draft not between 1 and 999 or coalesce(p_review,'')!~'^[A-F0-9]{16}$'
     or o.data->>'approvalMid' is null then raise exception 'Invalid approved draft'; end if;
   target:='submit';
   o.data:=o.data||jsonb_build_object('revision',p_revision,'draft',p_draft,'reviewId',p_review);
 end if;
 perform suno_studio_finish(p_id,p_lease,null,target,o.data,case when target<>'staff' then now() end);
end $$;

do $$ declare fn regprocedure;
begin
 foreach fn in array array['suno_studio_enqueue(jsonb,jsonb)'::regprocedure,'suno_studio_claim(uuid[],boolean,integer)'::regprocedure,
 'suno_studio_current(uuid,uuid,text,boolean)'::regprocedure,'suno_studio_finish(uuid,uuid,text,text,jsonb,timestamptz)'::regprocedure,
 'suno_studio_desk_finish(uuid,uuid,boolean,integer,integer,text)'::regprocedure]
 loop
 execute format('revoke all on function %s from public,anon,authenticated',fn);
 execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
insert into app_private.schema_migrations(version,description)
 values('202612290101','Studio service orders, inbox, workflow claims and verified song balance');
notify pgrst,'reload schema';
commit;
