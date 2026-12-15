-- Banco Inter: movimentos do extrato e Pix recebidos, para dar baixa nos recebimentos do painel.
-- As credenciais (client secret, certificado e chave) ficam no Vault, nunca nesta tabela.

-- Uma integração por usuário e banco. Só o que não é segredo.
create table if not exists public.os_banco_integracoes (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  banco text not null check (banco in ('inter')),
  client_id text not null,
  conta_corrente text,                 -- só se a integração enxerga mais de uma conta
  conta_financeira_id text,            -- FinancialAccount do painel (fos_financial_accounts) que recebe as baixas
  chave_pix text,                      -- chave em que o webhook de Pix fica cadastrado
  webhook_token text not null default encode(extensions.gen_random_bytes(24), 'hex'),
  ativo boolean not null default true,
  ultima_sincronizacao timestamptz,
  ultimo_erro text,
  criado_em timestamptz not null default now(),
  primary key (user_id, banco)
);

alter table public.os_banco_integracoes enable row level security;
create policy "os_banco_integracoes do proprio usuario" on public.os_banco_integracoes
  for select using ((select auth.uid()) = user_id);

-- Cada linha do extrato (crédito ou débito). chave = id do banco, para não duplicar.
create table if not exists public.os_banco_movimentos (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  banco text not null default 'inter',
  chave text not null,
  data date not null,
  tipo text not null check (tipo in ('C', 'D')),
  valor numeric(14, 2) not null,
  forma text,                          -- PIX, BOLETO_COBRANCA, TED...
  descricao text,
  pagador_nome text,
  pagador_doc text,                    -- só dígitos
  end_to_end_id text,
  situacao text not null default 'novo' check (situacao in ('novo', 'conciliado', 'ignorado')),
  transacao_id text,                   -- id do recebimento (fos_transactions) que recebeu a baixa
  baixa_id text,
  conciliado_automatico boolean not null default false,
  conciliado_em timestamptz,
  dados jsonb not null default '{}',
  criado_em timestamptz not null default now(),
  unique (user_id, banco, chave)
);

create index if not exists os_banco_movimentos_data on public.os_banco_movimentos (user_id, data desc);
create index if not exists os_banco_movimentos_e2e on public.os_banco_movimentos (user_id, end_to_end_id);

alter table public.os_banco_movimentos enable row level security;
create policy "os_banco_movimentos do proprio usuario" on public.os_banco_movimentos
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Segredos do Inter no Vault: inter_client_secret, inter_certificado, inter_chave (PEM).
-- Só o servidor (service_role) lê.
create or replace function public.os_inter_segredos()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb)
  from vault.decrypted_secrets
  where name in ('inter_client_secret', 'inter_certificado', 'inter_chave');
$$;

revoke all on function public.os_inter_segredos() from public, anon, authenticated;
grant execute on function public.os_inter_segredos() to service_role;
