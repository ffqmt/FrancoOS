import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Check, Undo2, EyeOff, Landmark, Upload } from 'lucide-react';
import { useStore } from '../../data/store';
import { supabaseNavegador } from '@/lib/supabase-navegador';

// Financeiro > Banco: o que entrou na conta do Inter e em qual recebimento virou baixa.
// O servidor concilia sozinho quando não há dúvida (CPF/CNPJ do cliente + mesmo valor);
// aqui a Fernanda escolhe o recebimento do resto, ignora o que não é cliente ou desfaz.

type Movimento = {
  id: number;
  data: string;
  tipo: 'C' | 'D';
  valor: number;
  forma: string | null;
  descricao: string | null;
  pagador_nome: string | null;
  pagador_doc: string | null;
  situacao: 'novo' | 'conciliado' | 'ignorado';
  transacao_id: string | null;
  baixa_id: string | null;
  conciliado_automatico: boolean;
};
type Integracao = { conta_financeira_id: string | null; ultima_sincronizacao: string | null; ultimo_erro: string | null; chave_pix: string | null };
type Filtro = 'novo' | 'conciliado' | 'ignorado' | 'todos';

const moeda = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
const dataBR = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
const doc = (d?: string | null) =>
  !d ? '' : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');

export const BancoInter: React.FC = () => {
  const { transactions, clients, registrarBaixa, desfazerBaixa, recarregar } = useStore();
  const supa = useMemo(() => supabaseNavegador(), []);
  const [integ, setInteg] = useState<Integracao | null | undefined>(undefined);
  const [movs, setMovs] = useState<Movimento[]>([]);
  const [filtro, setFiltro] = useState<Filtro>('novo');
  const [sincronizando, setSincronizando] = useState(false);
  const [aviso, setAviso] = useState('');
  const [escolha, setEscolha] = useState<Record<number, string>>({});

  const carregar = useCallback(async () => {
    const [{ data: i }, { data: m }] = await Promise.all([
      supa.from('os_banco_integracoes').select('conta_financeira_id, ultima_sincronizacao, ultimo_erro, chave_pix').eq('banco', 'inter').maybeSingle(),
      supa.from('os_banco_movimentos').select('*').eq('tipo', 'C').order('data', { ascending: false }).order('id', { ascending: false }).limit(300),
    ]);
    setInteg((i as Integracao) ?? null);
    setMovs(((m ?? []) as Movimento[]).map(x => ({ ...x, valor: Number(x.valor) })));
  }, [supa]);

  useEffect(() => { carregar(); }, [carregar]);

  const sincronizar = async () => {
    setSincronizando(true);
    setAviso('');
    try {
      const r = await fetch('/api/inter/sincronizar', { method: 'POST', body: JSON.stringify({ dias: 30 }) });
      const j = await r.json();
      if (!r.ok) setAviso(j.erro ?? 'Não deu para ler o Inter.');
      else setAviso(`${j.creditos} entradas lidas nos últimos 30 dias, ${j.conciliados} baixas automáticas.`);
      await Promise.all([carregar(), recarregar()]);
    } finally {
      setSincronizando(false);
    }
  };

  const importar = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const arquivo = e.target.files?.[0];
    e.target.value = '';
    if (!arquivo) return;
    setSincronizando(true);
    setAviso('');
    try {
      const r = await fetch('/api/banco/importar', { method: 'POST', body: await arquivo.text() });
      const j = await r.json();
      if (!r.ok) setAviso(j.erro ?? 'Não deu para ler o arquivo.');
      else setAviso(`Extrato de ${dataBR(j.periodo?.[0])} a ${dataBR(j.periodo?.[1])}: ${j.creditos} entradas, ${j.conciliados} baixas automáticas.`);
      await Promise.all([carregar(), recarregar()]);
    } finally {
      setSincronizando(false);
    }
  };

  const nomeCliente = (id?: string) => clients.find(c => c.id === id)?.name ?? 'Venda geral';
  const falta = (t: (typeof transactions)[number]) =>
    Math.round((t.amount - (t.baixas ?? []).reduce((s, b) => s + b.valor, 0)) * 100) / 100;
  const abertos = transactions
    .filter(t => t.type === 'income' && t.status !== 'paid' && falta(t) > 0.005)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  // Primeiro os de mesmo valor, depois o resto.
  const opcoes = (m: Movimento) => {
    const iguais = abertos.filter(t => Math.abs(falta(t) - m.valor) < 0.01);
    return [...iguais, ...abertos.filter(t => !iguais.includes(t))];
  };

  const atualizarMov = async (id: number, campos: Partial<Movimento> & { conciliado_em?: string | null }) => {
    await supa.from('os_banco_movimentos').update(campos).eq('id', id);
    await carregar();
  };

  const darBaixa = async (m: Movimento) => {
    const trId = escolha[m.id] ?? opcoes(m)[0]?.id;
    const t = transactions.find(x => x.id === trId);
    if (!t) return;
    const valor = Math.min(m.valor, falta(t));
    registrarBaixa('receber', t.id, {
      data: m.data,
      valor,
      contaId: integ?.conta_financeira_id || undefined,
      forma: m.forma === 'PIX' ? 'Pix' : m.forma?.includes('BOLETO') ? 'Boleto' : 'Transferência',
      observacao: `Banco Inter: ${m.pagador_nome ?? m.descricao ?? ''}`.trim(),
    });
    await atualizarMov(m.id, { situacao: 'conciliado', transacao_id: t.id, baixa_id: null, conciliado_automatico: false, conciliado_em: new Date().toISOString() });
  };

  const desfazer = async (m: Movimento) => {
    if (m.transacao_id) {
      const t = transactions.find(x => x.id === m.transacao_id);
      // Baixa manual não guarda o id: desfaz a baixa desta data e valor.
      const bx = m.baixa_id ?? t?.baixas?.find(b => b.data === m.data && Math.abs(b.valor - m.valor) < 0.01)?.id;
      if (t && bx) desfazerBaixa('receber', t.id, bx);
    }
    await atualizarMov(m.id, { situacao: 'novo', transacao_id: null, baixa_id: null, conciliado_automatico: false, conciliado_em: null });
  };

  const lista = movs.filter(m => filtro === 'todos' || m.situacao === filtro);
  const contagem = (f: Filtro) => movs.filter(m => f === 'todos' || m.situacao === f).length;

  if (integ === undefined) return <div className="tab-pane"><p className="text-muted">Carregando…</p></div>;

  return (
    <div className="tab-pane">
      <div className="tab-pane-header">
        <h4 style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}><Landmark size={16} /> Banco: o que entrou na conta</h4>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <label className="btn btn-secondary" style={{ cursor: sincronizando ? 'wait' : 'pointer' }}>
            <Upload size={14} /> Importar extrato (OFX)
            <input type="file" accept=".ofx,.OFX" onChange={importar} disabled={sincronizando} style={{ display: 'none' }} />
          </label>
          {integ && (
            <button className="btn btn-primary" onClick={sincronizar} disabled={sincronizando}>
              <RefreshCw size={14} /> {sincronizando ? 'Lendo o banco…' : 'Sincronizar agora'}
            </button>
          )}
        </div>
      </div>

      {aviso && <p className="fw-600">{aviso}</p>}
      {!integ && (
        <p className="text-muted" style={{ marginTop: 0 }}>
          Baixe o extrato em OFX no app do Inter (Extrato &gt; Exportar &gt; OFX) e importe aqui. Pode repetir o mesmo período: nada é duplicado.
        </p>
      )}
      {(integ || movs.length > 0) && (
        <>
          {integ && <p className="text-muted" style={{ marginTop: 0 }}>
            Última leitura: {integ.ultima_sincronizacao ? new Date(integ.ultima_sincronizacao).toLocaleString('pt-BR') : 'ainda não'}
            {integ.chave_pix ? ' · Pix chegam na hora' : ''} · leitura automática todo dia de manhã.
            {integ.ultimo_erro && <><br /><span style={{ color: 'var(--danger, #e5484d)' }}>Último erro: {integ.ultimo_erro}</span></>}
          </p>}

          <div className="finance-tabs-nav" style={{ marginBottom: '0.75rem' }}>
            {(['novo', 'conciliado', 'ignorado', 'todos'] as Filtro[]).map(f => (
              <button key={f} className={`tab-btn ${filtro === f ? 'active' : ''}`} onClick={() => setFiltro(f)}>
                {{ novo: 'A conciliar', conciliado: 'Com baixa', ignorado: 'Ignorados', todos: 'Todos' }[f]} ({contagem(f)})
              </button>
            ))}
          </div>

          <div className="table-container">
            <table className="premium-table">
              <thead>
                <tr><th>Data</th><th>Quem pagou</th><th>Valor</th><th>Recebimento</th><th></th></tr>
              </thead>
              <tbody>
                {lista.length === 0 && <tr><td colSpan={5} className="text-muted">Nada aqui.</td></tr>}
                {lista.map(m => {
                  const t = m.transacao_id ? transactions.find(x => x.id === m.transacao_id) : undefined;
                  const ops = m.situacao === 'novo' ? opcoes(m) : [];
                  return (
                    <tr key={m.id}>
                      <td>{dataBR(m.data)}</td>
                      <td>
                        <div className="client-table-info">
                          <span className="client-table-name">{m.pagador_nome || m.descricao || '—'}</span>
                          <span className="text-muted" style={{ fontSize: '0.8em' }}>{[m.forma, doc(m.pagador_doc)].filter(Boolean).join(' · ')}</span>
                        </div>
                      </td>
                      <td className="fw-600">{moeda(m.valor)}</td>
                      <td>
                        {m.situacao === 'conciliado' && (
                          <span>{t ? `${nomeCliente(t.clientId)} · ${t.description}` : 'recebimento apagado'}{m.conciliado_automatico ? ' (automático)' : ''}</span>
                        )}
                        {m.situacao === 'ignorado' && <span className="text-muted">Ignorado (não é recebimento de cliente)</span>}
                        {m.situacao === 'novo' && (
                          ops.length ? (
                            <select value={escolha[m.id] ?? ops[0].id} onChange={e => setEscolha({ ...escolha, [m.id]: e.target.value })} style={{ maxWidth: 320 }}>
                              {ops.map(o => (
                                <option key={o.id} value={o.id}>
                                  {Math.abs(falta(o) - m.valor) < 0.01 ? '✓ ' : ''}{nomeCliente(o.clientId)} · {o.description} · vence {dataBR(o.dueDate)} · falta {moeda(falta(o))}
                                </option>
                              ))}
                            </select>
                          ) : <span className="text-muted">Nenhum recebimento em aberto</span>
                        )}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {m.situacao === 'novo' && (
                          <>
                            {ops.length > 0 && <button className="btn btn-primary" onClick={() => darBaixa(m)}><Check size={14} /> Dar baixa</button>}{' '}
                            <button className="btn-icon" title="Ignorar" onClick={() => atualizarMov(m.id, { situacao: 'ignorado' })}><EyeOff size={16} /></button>
                          </>
                        )}
                        {m.situacao !== 'novo' && (
                          <button className="btn-icon" title="Desfazer" onClick={() => desfazer(m)}><Undo2 size={16} /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
