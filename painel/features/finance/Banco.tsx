import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Undo2, Landmark, Upload, Wand2, Tag, Trash2, ChevronLeft, ChevronRight } from 'lucide-react';
import { useStore } from '../../data/store';
import { supabaseNavegador } from '@/lib/supabase-navegador';
import { ClassificarModal, ROTULO, COR, type Mov, type Classificacao } from './ClassificarModal';

// Financeiro > Banco: tudo que entrou e saiu da conta, separado em empresa, pessoal e investimento.
// A conta do Inter é usada para a empresa e para a vida pessoal, então o resumo do mês mostra
// o resultado da empresa, quanto foi retirado para uso pessoal e quanto foi para investimento.

type Integracao = { conta_financeira_id: string | null; ultima_sincronizacao: string | null; ultimo_erro: string | null; chave_pix: string | null };
type Regra = { id: number; padrao: string; tipo: 'C' | 'D' | null; classificacao: Classificacao; categoria: string | null; ativo: boolean; usos: number };
type Filtro = 'novo' | 'empresa' | 'pessoal' | 'investimento' | 'todos';

const moeda = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
const dataBR = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const nomeMes = (m: string) => new Date(m + '-15T12:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
const somaMes = (m: string, n: number) => {
  const d = new Date(m + '-15T12:00:00');
  d.setMonth(d.getMonth() + n);
  return d.toISOString().slice(0, 7);
};
const EMPRESA = new Set<Classificacao>(['recebimento', 'receita_avulsa', 'pagamento', 'despesa_empresa']);

async function chamar(url: string, corpo?: unknown) {
  const r = await fetch(url, { method: 'POST', body: corpo === undefined ? undefined : JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.erro ?? 'Não deu certo.');
  return j;
}

export const Banco: React.FC = () => {
  const { transactions, accountsPayables, clients, recarregar } = useStore();
  const supa = useMemo(() => supabaseNavegador(), []);
  const [integ, setInteg] = useState<Integracao | null | undefined>(undefined);
  const [movs, setMovs] = useState<Mov[]>([]);
  const [regras, setRegras] = useState<Regra[]>([]);
  const [mes, setMes] = useState(new Date().toISOString().slice(0, 7));
  const [filtro, setFiltro] = useState<Filtro>('novo');
  const [lado, setLado] = useState<'todos' | 'C' | 'D'>('todos');
  const [busca, setBusca] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState('');
  const [abrir, setAbrir] = useState<Mov[] | null>(null);
  const [marcados, setMarcados] = useState<Set<number>>(new Set());
  const [verRegras, setVerRegras] = useState(false);

  const carregar = useCallback(async () => {
    const [{ data: i }, { data: m }, { data: r }] = await Promise.all([
      supa.from('os_banco_integracoes').select('conta_financeira_id, ultima_sincronizacao, ultimo_erro, chave_pix').eq('banco', 'inter').maybeSingle(),
      supa.from('os_banco_movimentos')
        .select('id, data, tipo, valor, forma, descricao, pagador_nome, pagador_doc, situacao, classificacao, categoria, vinculos, conciliado_automatico, regra_id')
        .order('data', { ascending: false }).order('id', { ascending: false }).limit(3000),
      supa.from('os_banco_regras').select('*').order('id'),
    ]);
    setInteg((i as Integracao) ?? null);
    setMovs(((m ?? []) as Mov[]).map(x => ({ ...x, valor: Number(x.valor) })));
    setRegras((r ?? []) as Regra[]);
  }, [supa]);

  useEffect(() => { carregar(); }, [carregar]);

  const rodar = async (fn: () => Promise<string | void>) => {
    setOcupado(true);
    setAviso('');
    try {
      const msg = await fn();
      if (msg) setAviso(msg);
    } catch (e) {
      setAviso(e instanceof Error ? e.message : String(e));
    } finally {
      await Promise.all([carregar(), recarregar()]);
      setMarcados(new Set());
      setOcupado(false);
    }
  };

  const importar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    e.target.value = '';
    if (!arquivo) return;
    rodar(async () => {
      const r = await fetch('/api/banco/importar', { method: 'POST', body: await arquivo.text() });
      const j = await r.json();
      if (!r.ok) throw new Error(j.erro ?? 'Não deu para ler o arquivo.');
      return `Extrato de ${dataBR(j.periodo?.[0])} a ${dataBR(j.periodo?.[1])}: ${j.lidos} lançamentos, ${j.conciliados} classificados sozinhos.`;
    });
  };

  // ---------- Resumo do mês ----------
  const doMes = movs.filter(m => m.data.startsWith(mes));
  const soma = (f: (m: Mov) => boolean) => doMes.filter(f).reduce((s, m) => s + m.valor, 0);
  const entradasEmpresa = soma(m => m.tipo === 'C' && (m.classificacao === 'recebimento' || m.classificacao === 'receita_avulsa'));
  const saidasEmpresa = soma(m => m.tipo === 'D' && (m.classificacao === 'pagamento' || m.classificacao === 'despesa_empresa'));
  const resultado = entradasEmpresa - saidasEmpresa;
  const retiradas = soma(m => m.tipo === 'D' && m.classificacao === 'pessoal') - soma(m => m.tipo === 'C' && m.classificacao === 'pessoal');
  const investido = soma(m => m.tipo === 'D' && m.classificacao === 'investimento') - soma(m => m.tipo === 'C' && m.classificacao === 'investimento');
  const ficou = resultado - retiradas;
  const pendentes = doMes.filter(m => !m.classificacao);
  const porCategoria = Object.entries(
    doMes.filter(m => m.classificacao === 'pessoal').reduce<Record<string, number>>((acc, m) => {
      const k = m.categoria || 'Sem categoria';
      acc[k] = (acc[k] ?? 0) + (m.tipo === 'D' ? m.valor : -m.valor);
      return acc;
    }, {}),
  ).filter(([, v]) => Math.abs(v) > 0.005).sort((a, b) => b[1] - a[1]);

  // Próximos 30 dias: o que a empresa ainda tem a receber e a pagar.
  const hoje = new Date().toISOString().slice(0, 10);
  const em30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const falta = (total: number, b?: { valor: number }[]) => total - (b ?? []).reduce((s, x) => s + x.valor, 0);
  const aReceber30 = transactions.filter(t => t.type === 'income' && t.status !== 'paid' && t.dueDate <= em30).reduce((s, t) => s + Math.max(0, falta(t.amount, t.baixas)), 0);
  const aPagar30 = accountsPayables.filter(p => !['pago', 'cancelado'].includes(p.status) && p.vencimento <= em30).reduce((s, p) => s + Math.max(0, falta(p.valor, p.baixas)), 0);
  const vencidosPagar = accountsPayables.filter(p => !['pago', 'cancelado'].includes(p.status) && p.vencimento < hoje);

  // ---------- Lista ----------
  const texto = (m: Mov) => `${m.pagador_nome ?? ''} ${m.descricao ?? ''} ${m.categoria ?? ''}`.toLowerCase();
  const lista = movs.filter(m => {
    if (filtro !== 'novo' && !m.data.startsWith(mes)) return false;
    if (filtro === 'novo' && m.classificacao) return false;
    if (filtro === 'empresa' && !(m.classificacao && EMPRESA.has(m.classificacao))) return false;
    if (filtro === 'pessoal' && m.classificacao !== 'pessoal') return false;
    if (filtro === 'investimento' && !['investimento', 'transferencia'].includes(m.classificacao ?? '')) return false;
    if (lado !== 'todos' && m.tipo !== lado) return false;
    if (busca && !texto(m).includes(busca.toLowerCase())) return false;
    return true;
  });
  const contaFiltro = (f: Filtro) => movs.filter(m =>
    f === 'novo' ? !m.classificacao
      : !m.data.startsWith(mes) ? false
      : f === 'todos' ? true
      : f === 'empresa' ? !!m.classificacao && EMPRESA.has(m.classificacao)
      : f === 'pessoal' ? m.classificacao === 'pessoal'
      : ['investimento', 'transferencia'].includes(m.classificacao ?? '')).length;

  const descreverVinculos = (m: Mov) => (m.vinculos ?? []).map(v => {
    if (v.colecao === 'fos_transactions') {
      const t = transactions.find(x => x.id === v.id);
      return t ? `${clients.find(c => c.id === t.clientId)?.name ?? 'Avulso'} · ${t.description}` : 'recebimento apagado';
    }
    const p = accountsPayables.find(x => x.id === v.id);
    return p ? `${p.favorecido} · ${p.descricao}` : 'conta apagada';
  }).join(' + ');

  const marcar = (id: number) => {
    const s = new Set(marcados);
    if (s.has(id)) s.delete(id); else s.add(id);
    setMarcados(s);
  };
  const selecionados = movs.filter(m => marcados.has(m.id));

  if (integ === undefined) return <div className="tab-pane"><p className="text-muted">Carregando…</p></div>;

  const Kpi = ({ titulo, valor, sub, classe }: { titulo: string; valor: number; sub?: string; classe?: string }) => (
    <div className="glass-card" style={{ padding: '1rem' }}>
      <div className="kpi-title">{titulo}</div>
      <div className={`kpi-value ${classe ?? ''}`} style={{ fontSize: '1.35rem' }}>{moeda(valor)}</div>
      {sub && <div className="kpi-subtext">{sub}</div>}
    </div>
  );

  return (
    <div className="tab-pane">
      <div className="tab-pane-header">
        <h4 style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><Landmark size={16} /> Banco: empresa, pessoal e investimentos</h4>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <label className="btn btn-secondary" style={{ cursor: ocupado ? 'wait' : 'pointer' }}>
            <Upload size={14} /> Importar extrato (OFX)
            <input type="file" accept=".ofx,.OFX" onChange={importar} disabled={ocupado} style={{ display: 'none' }} />
          </label>
          <button className="btn btn-secondary" disabled={ocupado} onClick={() => rodar(async () => {
            const j = await chamar('/api/banco/automatico');
            return `${j.classificados} lançamentos classificados pelas regras e pelos vencimentos.`;
          })}><Wand2 size={14} /> Classificar sozinho</button>
          {integ && (
            <button className="btn btn-primary" disabled={ocupado} onClick={() => rodar(async () => {
              const j = await chamar('/api/inter/sincronizar', { dias: 30 });
              return `${j.lidos} lançamentos lidos, ${j.conciliados} classificados.`;
            })}><RefreshCw size={14} /> Sincronizar</button>
          )}
        </div>
      </div>
      {aviso && <p className="fw-600" style={{ marginTop: 0 }}>{aviso}</p>}

      {/* Resumo do mês */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', margin: '0.25rem 0 0.75rem' }}>
        <button className="btn-icon" onClick={() => setMes(somaMes(mes, -1))}><ChevronLeft size={16} /></button>
        <strong style={{ textTransform: 'capitalize', minWidth: 150, textAlign: 'center' }}>{nomeMes(mes)}</strong>
        <button className="btn-icon" onClick={() => setMes(somaMes(mes, 1))}><ChevronRight size={16} /></button>
        {pendentes.length > 0 && <span className="badge badge-warning">{pendentes.length} sem classificação neste mês ({moeda(pendentes.reduce((s, m) => s + (m.tipo === 'C' ? m.valor : -m.valor), 0))})</span>}
      </div>
      <div className="grid-cols-4" style={{ gap: '0.75rem', marginBottom: '0.75rem' }}>
        <Kpi titulo="Resultado da empresa" valor={resultado} classe={resultado >= 0 ? 'income-text' : 'expense-text'}
          sub={`Entrou ${moeda(entradasEmpresa)} · saiu ${moeda(saidasEmpresa)}`} />
        <Kpi titulo="Retiradas pessoais (líquido)" valor={retiradas} classe="expense-text"
          sub="Gastos pessoais menos estornos e dinheiro que entrou para você" />
        <Kpi titulo={ficou >= 0 ? 'Ficou na empresa' : 'Retirou além do resultado'} valor={Math.abs(ficou)} classe={ficou >= 0 ? 'income-text' : 'expense-text'}
          sub={ficou >= 0 ? 'Resultado menos retiradas: dá para guardar ou investir' : 'Saiu mais para uso pessoal do que a empresa gerou'} />
        <Kpi titulo="Investimentos no mês" valor={investido}
          sub={investido >= 0 ? 'Aplicado menos resgatado (CDB do cartão etc.)' : 'Resgatou mais do que aplicou'} />
      </div>
      <div className="grid-cols-2" style={{ gap: '0.75rem', marginBottom: '1rem' }}>
        <div className="glass-card" style={{ padding: '1rem' }}>
          <div className="kpi-title">Próximos 30 dias (empresa)</div>
          <div style={{ display: 'flex', gap: '1.5rem', marginTop: '0.4rem', flexWrap: 'wrap' }}>
            <span>A receber <strong className="income-text">{moeda(aReceber30)}</strong></span>
            <span>A pagar <strong className="expense-text">{moeda(aPagar30)}</strong></span>
            <span>Sobra prevista <strong>{moeda(aReceber30 - aPagar30)}</strong></span>
          </div>
          {vencidosPagar.length > 0 && (
            <div className="text-muted" style={{ fontSize: '0.85em', marginTop: '0.4rem' }}>
              Contas a pagar vencidas: {vencidosPagar.map(p => `${p.favorecido.split(' ')[0]} ${moeda(falta(p.valor, p.baixas))}`).join(', ')}
            </div>
          )}
        </div>
        <div className="glass-card" style={{ padding: '1rem' }}>
          <div className="kpi-title">Para onde foram as retiradas</div>
          {porCategoria.length === 0 ? <div className="text-muted" style={{ marginTop: '0.4rem' }}>Nada classificado como pessoal neste mês.</div> : (
            <div style={{ display: 'flex', gap: '0.4rem 1rem', flexWrap: 'wrap', marginTop: '0.4rem', fontSize: '0.9em' }}>
              {porCategoria.slice(0, 8).map(([k, v]) => <span key={k}>{k} <strong>{moeda(v)}</strong></span>)}
            </div>
          )}
        </div>
      </div>

      {/* Filtros */}
      <div className="finance-tabs-nav" style={{ marginBottom: '0.5rem', flexWrap: 'wrap' }}>
        {(['novo', 'empresa', 'pessoal', 'investimento', 'todos'] as Filtro[]).map(f => (
          <button key={f} className={`tab-btn ${filtro === f ? 'active' : ''}`} onClick={() => setFiltro(f)}>
            {{ novo: 'A classificar (todos os meses)', empresa: 'Empresa', pessoal: 'Pessoal', investimento: 'Investimentos', todos: 'Tudo do mês' }[f]} ({contaFiltro(f)})
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
        <select className="form-control" style={{ width: 'auto' }} value={lado} onChange={e => setLado(e.target.value as typeof lado)}>
          <option value="todos">Entradas e saídas</option>
          <option value="C">Só entradas</option>
          <option value="D">Só saídas</option>
        </select>
        <input className="form-control" style={{ maxWidth: 260 }} placeholder="Buscar nome, histórico ou categoria" value={busca} onChange={e => setBusca(e.target.value)} />
        <button className="btn btn-secondary" onClick={() => setVerRegras(!verRegras)}><Tag size={14} /> Regras ({regras.length})</button>
        {selecionados.length > 0 && (
          <>
            <span className="text-muted">{selecionados.length} selecionados:</span>
            <button className="btn btn-primary" disabled={ocupado} onClick={() => setAbrir(selecionados)}>Classificar juntos</button>
            <button className="btn btn-secondary" disabled={ocupado} onClick={() => setMarcados(new Set())}>Limpar</button>
          </>
        )}
      </div>

      {verRegras && (
        <div className="glass-card" style={{ padding: '0.75rem', marginBottom: '0.75rem' }}>
          <div className="text-muted" style={{ fontSize: '0.85em', marginBottom: '0.4rem' }}>
            Quando o nome ou o histórico do banco tem o texto, o lançamento é classificado sozinho. Crie novas ao classificar (opção "sempre que aparecer").
          </div>
          <table className="premium-table">
            <tbody>
              {regras.map(r => (
                <tr key={r.id} style={{ opacity: r.ativo ? 1 : 0.5 }}>
                  <td>“{r.padrao}”</td>
                  <td>{r.tipo === 'C' ? 'entradas' : r.tipo === 'D' ? 'saídas' : 'entradas e saídas'}</td>
                  <td><span className={`badge ${COR[r.classificacao]}`}>{ROTULO[r.classificacao]}</span> {r.categoria}</td>
                  <td className="text-muted">{r.usos} usos</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <button className="btn-icon" title={r.ativo ? 'Pausar' : 'Ativar'} onClick={async () => { await supa.from('os_banco_regras').update({ ativo: !r.ativo }).eq('id', r.id); carregar(); }}>{r.ativo ? '⏸' : '▶'}</button>
                    <button className="btn-icon" title="Apagar" onClick={async () => { await supa.from('os_banco_regras').delete().eq('id', r.id); carregar(); }}><Trash2 size={14} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!integ && movs.length === 0 && (
        <p className="text-muted">Baixe o extrato em OFX no app do Inter (Extrato &gt; Exportar &gt; OFX) e importe aqui. Pode repetir o mesmo período: nada é duplicado.</p>
      )}

      <div className="table-container">
        <table className="premium-table">
          <thead>
            <tr><th style={{ width: 28 }}></th><th>Data</th><th>Quem</th><th style={{ textAlign: 'right' }}>Valor</th><th>Classificação</th><th></th></tr>
          </thead>
          <tbody>
            {lista.length === 0 && <tr><td colSpan={6} className="text-muted">Nada aqui.</td></tr>}
            {lista.map(m => (
              <tr key={m.id}>
                <td><input type="checkbox" checked={marcados.has(m.id)} onChange={() => marcar(m.id)} /></td>
                <td style={{ whiteSpace: 'nowrap' }}>{dataBR(m.data)}</td>
                <td>
                  <div className="client-table-info">
                    <span className="client-table-name">{m.pagador_nome || m.descricao || '—'}</span>
                    <span className="text-muted" style={{ fontSize: '0.8em' }}>{(m.descricao ?? '').replace(m.pagador_nome ?? '', '').replace(/^\s*-\s*/, '').slice(0, 70)}</span>
                  </div>
                </td>
                <td className={`fw-600 ${m.tipo === 'C' ? 'income-text' : 'expense-text'}`} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {m.tipo === 'C' ? '+' : '−'} {moeda(m.valor)}
                </td>
                <td>
                  {m.classificacao ? (
                    <div className="client-table-info">
                      <span><span className={`badge ${COR[m.classificacao]}`}>{ROTULO[m.classificacao]}</span> {m.categoria}{m.conciliado_automatico ? <span className="text-muted" style={{ fontSize: '0.8em' }}> · automático</span> : null}</span>
                      {(m.vinculos ?? []).length > 0 && <span className="text-muted" style={{ fontSize: '0.8em' }}>{descreverVinculos(m)}</span>}
                    </div>
                  ) : <span className="text-muted">—</span>}
                </td>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button className="btn btn-secondary" disabled={ocupado} onClick={() => setAbrir([m])}>{m.classificacao ? 'Mudar' : 'Classificar'}</button>{' '}
                  {m.classificacao && (
                    <button className="btn-icon" title="Desfazer" disabled={ocupado} onClick={() => rodar(async () => { await chamar('/api/banco/desfazer', { movIds: [m.id] }); })}><Undo2 size={16} /></button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {abrir && (
        <ClassificarModal
          movs={abrir}
          onClose={() => setAbrir(null)}
          onSalvar={(corpo) => {
            setAbrir(null);
            rodar(async () => { await chamar('/api/banco/classificar', { movIds: abrir.map(x => x.id), ...corpo }); });
          }}
        />
      )}
    </div>
  );
};
