-- Short-TTL response cache for repeat AI suggestion requests.
-- Keyed by SHA-256 hash of {tenantId,model,system,message}; TTL enforced
-- by the application layer (getCached checks created_at >= now()-TTL).
-- Opportunistic row cleanup happens on every putCached call.

create table if not exists ai_response_cache (
  cache_key varchar(64) primary key,
  tenant_id int references tenants(id) on delete set null,
  response  jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists ai_response_cache_tenant_idx    on ai_response_cache (tenant_id);
create index if not exists ai_response_cache_created_at_idx on ai_response_cache (created_at);
