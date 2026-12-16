-- Classificação dos movimentos do banco e regras automáticas. Aplicado pelo MCP do Supabase em 2026-12-16.
alter table public.os_banco_movimentos
  add column if not exists classificacao text check (classificacao in ('recebimento','pagamento','receita_avulsa','despesa_empresa','pessoal','investimento','transferencia','ignorado')),
  add column if not exists categoria text,
  add column if not exists observacao text,
  add column if not exists vinculos jsonb not null default '[]',   -- [{colecao, id, valor, baixa_id, criado}]
  add column if not exists regra_id bigint;

update public.os_banco_movimentos
   set classificacao = case when tipo = 'C' then 'recebimento' else 'pagamento' end,
       vinculos = jsonb_build_array(jsonb_build_object('colecao','fos_transactions','id',transacao_id,'baixa_id',baixa_id))
 where situacao = 'conciliado' and transacao_id is not null and classificacao is null;
update public.os_banco_movimentos set classificacao = 'ignorado' where situacao = 'ignorado' and classificacao is null;

-- "Quando o nome/histórico tiver este texto, classifique assim."
create table if not exists public.os_banco_regras (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  padrao text not null,
  tipo text check (tipo in ('C','D')),
  classificacao text not null check (classificacao in ('pessoal','investimento','transferencia','ignorado','despesa_empresa')),
  categoria text,
  ativo boolean not null default true,
  usos int not null default 0,
  criado_em timestamptz not null default now()
);
alter table public.os_banco_regras enable row level security;
create policy "os_banco_regras do proprio usuario" on public.os_banco_regras
  for all using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
