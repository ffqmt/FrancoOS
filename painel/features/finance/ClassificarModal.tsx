import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useStore } from '../../data/store';

export type Classificacao =
  | 'recebimento' | 'pagamento' | 'receita_avulsa' | 'despesa_empresa'
  | 'pessoal' | 'investimento' | 'transferencia' | 'ignorado';

export type Mov = {
  id: number;
  data: string;
  tipo: 'C' | 'D';
  valor: number;
  forma: string | null;
  descricao: string | null;
  pagador_nome: string | null;
  pagador_doc: string | null;
  situacao: string;
  classificacao: Classificacao | null;
  categoria: string | null;
  vinculos: { colecao: 'fos_transactions' | 'fos_payables'; id: string; valor?: number; baixa_id?: string | null; criado?: boolean }[];
  conciliado_automatico: boolean;
  regra_id: number | null;
};

export const ROTULO: Record<Classificacao, string> = {
  recebimento: 'Recebimento de cliente', receita_avulsa: 'Receita avulsa', pagamento: 'Conta a pagar',
  despesa_empresa: 'Despesa da empresa', pessoal: 'Pessoal', investimento: 'Investimento',
  transferencia: 'Entre contas', ignorado: 'Ignorado',
};
export const COR: Record<Classificacao, string> = {
  recebimento: 'badge-success', receita_avulsa: 'badge-success', pagamento: 'badge-danger', despesa_empresa: 'badge-danger',
  pessoal: 'badge-purple', investimento: 'badge-info', transferencia: 'badge-neutral', ignorado: 'badge-neutral',
};
const AJUDA: Record<Classificacao, string> = {
  recebimento: 'Baixa (ou liga, se já estava baixado) um ou mais recebimentos do painel.',
  receita_avulsa: 'Serviço que não estava previsto: cria o recebimento já pago.',
  pagamento: 'Baixa uma ou mais contas a pagar (Igor, Rosângela, Jenifer...).',
  despesa_empresa: 'Gasto da empresa que não estava lançado (ex.: computador, software): cria a conta já paga.',
  pessoal: 'Saída = retirada para uso pessoal. Entrada = estorno ou dinheiro pessoal que entrou (reduz a retirada).',
  investimento: 'Aplicação (saída) ou resgate (entrada), como o CDB que vira limite do cartão.',
  transferencia: 'Dinheiro passando entre contas suas, sem ser retirada nem investimento.',
  ignorado: 'Não entra em nenhuma conta do resumo.',
};
const CATEGORIAS: Partial<Record<Classificacao, string[]>> = {
  pessoal: ['Alimentação', 'Mercado', 'Casa (aluguel)', 'Casa (energia)', 'Casa (água)', 'Transporte', 'Saúde', 'Cartão de crédito', 'Família', 'Lazer', 'Compras', 'Estorno de compra pessoal', 'Transferência para mim'],
  investimento: ['CDB Inter (garantia do cartão)', 'Aplicação', 'Resgate'],
  despesa_empresa: ['Equipamentos', 'Ferramentas / Software', 'Impostos e taxas', 'Prestadores', 'Marketing', 'Tarifas bancárias', 'Despesas gerais'],
  transferencia: ['Entre minhas contas'],
};

const moeda = (v: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(v);
const dataBR = (iso?: string) => (iso ? iso.split('-').reverse().join('/') : '');
const dias = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const padraoDe = (m: Mov) => (m.pagador_nome ?? m.descricao ?? '').toLowerCase().replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');

type Corpo = {
  acao: Record<string, unknown> & { classificacao: Classificacao };
  regra?: { padrao: string; tipo?: 'C' | 'D' | null };
  pagadorCliente?: { clientId: string; nome: string };
};

export const ClassificarModal: React.FC<{ movs: Mov[]; onClose: () => void; onSalvar: (c: Corpo) => void }> = ({ movs, onClose, onSalvar }) => {
  const { transactions, accountsPayables, clients } = useStore();
  const varios = movs.length > 1;
  const m = movs[0];
  const total = movs.reduce((s, x) => s + (x.tipo === 'C' ? x.valor : -x.valor), 0);

  const inicial: Classificacao = m.classificacao ?? (varios ? 'pessoal' : m.tipo === 'C' ? 'recebimento' : 'pagamento');
  const [tipo, setTipo] = useState<Classificacao>(inicial);
  const [categoria, setCategoria] = useState(m.categoria ?? '');
  const [descricao, setDescricao] = useState('');
  const [clientId, setClientId] = useState('');
  const [favorecido, setFavorecido] = useState(m.pagador_nome ?? '');
  const [escolhidos, setEscolhidos] = useState<Record<string, number>>({});
  const [buscaItem, setBuscaItem] = useState('');
  const [lembrar, setLembrar] = useState(false);
  const [padrao, setPadrao] = useState(padraoDe(m));
  const [soLado, setSoLado] = useState(true);
  const [lembrarPagador, setLembrarPagador] = useState(true);

  const falta = (t: number, b?: { valor: number }[]) => Math.round((t - (b ?? []).reduce((s, x) => s + x.valor, 0)) * 100) / 100;

  // Recebimentos e contas a pagar candidatos: abertos ou quitados perto da data do banco.
  const candidatos = useMemo(() => {
    const nomeCli = (id?: string) => clients.find(c => c.id === id)?.name ?? 'Avulso';
    const base = tipo === 'recebimento'
      ? transactions.filter(t => t.type === 'income').map(t => ({
          id: t.id, quem: nomeCli(t.clientId), clientId: t.clientId, desc: t.description, venc: t.dueDate,
          total: t.amount, falta: falta(t.amount, t.baixas), pago: t.status === 'paid',
        }))
      : tipo === 'pagamento'
        ? accountsPayables.filter(p => p.status !== 'cancelado').map(p => ({
            id: p.id, quem: p.favorecido, clientId: undefined as string | undefined, desc: p.descricao, venc: p.vencimento,
            total: p.valor, falta: falta(p.valor, p.baixas), pago: p.status === 'pago',
          }))
        : [];
    const ja = new Set(m.vinculos?.map(v => v.id) ?? []);
    return base
      .filter(c => ja.has(c.id) || (c.pago || c.falta <= 0.005 ? Math.abs(dias(c.venc, m.data)) <= 75 : true))
      .filter(c => !buscaItem || `${c.quem} ${c.desc}`.toLowerCase().includes(buscaItem.toLowerCase()))
      .map(c => ({ ...c, valor: c.pago || c.falta <= 0.005 ? c.total : c.falta }))
      .sort((a, b) => {
        const ia = Math.abs(a.valor - m.valor) < 0.01 ? 0 : 1;
        const ib = Math.abs(b.valor - m.valor) < 0.01 ? 0 : 1;
        if (ia !== ib) return ia - ib;
        return Math.abs(dias(a.venc, m.data)) - Math.abs(dias(b.venc, m.data));
      })
      .slice(0, 60);
  }, [tipo, transactions, accountsPayables, clients, m, buscaItem]);

  const somaEscolhidos = Object.values(escolhidos).reduce((s, v) => s + v, 0);
  const alternar = (id: string, valor: number) => {
    const e = { ...escolhidos };
    if (id in e) delete e[id];
    else e[id] = Math.min(valor, Math.round((m.valor - somaEscolhidos) * 100) / 100) || valor;
    setEscolhidos(e);
  };

  const ligaItens = tipo === 'recebimento' || tipo === 'pagamento';
  const podeSalvar = !ligaItens || Object.keys(escolhidos).length > 0;
  const tipos: Classificacao[] = varios
    ? ['pessoal', 'investimento', 'transferencia', 'ignorado']
    : m.tipo === 'C'
      ? ['recebimento', 'receita_avulsa', 'pessoal', 'investimento', 'transferencia', 'ignorado']
      : ['pagamento', 'despesa_empresa', 'pessoal', 'investimento', 'transferencia', 'ignorado'];
  const umCliente = (() => {
    const ids = Object.keys(escolhidos).map(id => candidatos.find(c => c.id === id)?.clientId).filter(Boolean);
    return ids.length && new Set(ids).size === 1 ? (ids[0] as string) : '';
  })();
  const cliNome = clients.find(c => c.id === umCliente)?.name;
  const pagadorJaConhecido = !!umCliente && (clients.find(c => c.id === umCliente)?.pagadoresBanco ?? []).some(n => n.toLowerCase() === (m.pagador_nome ?? '').toLowerCase());

  const salvar = () => {
    let acao: Corpo['acao'];
    if (ligaItens) acao = { classificacao: tipo, itens: Object.entries(escolhidos).map(([id, valor]) => ({ id, valor })) };
    else if (tipo === 'receita_avulsa') acao = { classificacao: tipo, clientId: clientId || undefined, descricao: descricao || undefined };
    else if (tipo === 'despesa_empresa') acao = { classificacao: tipo, categoria: categoria || undefined, descricao: descricao || undefined, favorecido: favorecido || undefined };
    else acao = { classificacao: tipo, categoria: categoria || undefined };
    const corpo: Corpo = { acao };
    if (lembrar && !ligaItens && tipo !== 'receita_avulsa' && padrao.trim()) corpo.regra = { padrao: padrao.trim(), tipo: soLado ? m.tipo : null };
    if (tipo === 'recebimento' && lembrarPagador && umCliente && m.pagador_nome && !pagadorJaConhecido) corpo.pagadorCliente = { clientId: umCliente, nome: m.pagador_nome };
    onSalvar(corpo);
  };

  return (
    <div className="modal-overlay">
      <div className="modal-content" style={{ maxWidth: 720 }}>
        <div className="modal-header">
          <h3>{varios ? `${movs.length} lançamentos (${moeda(total)})` : `${m.tipo === 'C' ? 'Entrada' : 'Saída'} de ${moeda(m.valor)} em ${dataBR(m.data)}`}</h3>
          <button className="btn-icon" onClick={onClose}><X size={18} /></button>
        </div>
        <div className="modal-body">
          {!varios && <p className="text-muted" style={{ marginTop: 0 }}>{m.pagador_nome} · {m.descricao}</p>}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.5rem' }}>
            {tipos.map(t => (
              <button key={t} type="button" className={`btn ${tipo === t ? 'btn-primary' : 'btn-secondary'}`} onClick={() => { setTipo(t); setEscolhidos({}); }}>{ROTULO[t]}</button>
            ))}
          </div>
          <p className="text-muted" style={{ fontSize: '0.85em', marginTop: 0 }}>{AJUDA[tipo]}</p>

          {ligaItens && (
            <>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginBottom: '0.4rem' }}>
                <input className="form-control" placeholder="Buscar cliente, favorecido ou descrição" value={buscaItem} onChange={e => setBuscaItem(e.target.value)} />
                <span style={{ whiteSpace: 'nowrap' }} className={Math.abs(somaEscolhidos - m.valor) < 0.01 ? 'income-text fw-600' : 'text-muted'}>
                  {moeda(somaEscolhidos)} de {moeda(m.valor)}
                </span>
              </div>
              <div style={{ maxHeight: 300, overflowY: 'auto' }}>
                <table className="premium-table">
                  <tbody>
                    {candidatos.length === 0 && <tr><td className="text-muted">Nada encontrado. Use "{tipo === 'recebimento' ? 'Receita avulsa' : 'Despesa da empresa'}" se não estava lançado.</td></tr>}
                    {candidatos.map(c => {
                      const marcado = c.id in escolhidos;
                      const quitado = c.pago || c.falta <= 0.005;
                      return (
                        <tr key={c.id} onClick={() => alternar(c.id, c.valor)} style={{ cursor: 'pointer', background: marcado ? 'var(--bg-hover, rgba(60,200,245,0.08))' : undefined }}>
                          <td style={{ width: 24 }}><input type="checkbox" readOnly checked={marcado} /></td>
                          <td>
                            <div className="client-table-info">
                              <span className="client-table-name">{c.quem}</span>
                              <span className="text-muted" style={{ fontSize: '0.8em' }}>{c.desc}</span>
                            </div>
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>vence {dataBR(c.venc)}</td>
                          <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
                            {Math.abs(c.valor - m.valor) < 0.01 && <span className="badge badge-success" style={{ marginRight: 4 }}>mesmo valor</span>}
                            {quitado ? <span className="badge badge-neutral" title="Já estava baixado: só liga ao extrato">já baixado</span> : null} {moeda(c.valor)}
                          </td>
                          <td style={{ width: 110 }} onClick={e => e.stopPropagation()}>
                            {marcado && (
                              <input className="form-control" type="number" step="0.01" value={escolhidos[c.id]}
                                onChange={e => setEscolhidos({ ...escolhidos, [c.id]: Number(e.target.value) })} />
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {tipo === 'recebimento' && umCliente && m.pagador_nome && !pagadorJaConhecido && (
                <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', marginTop: '0.5rem' }}>
                  <input type="checkbox" checked={lembrarPagador} onChange={e => setLembrarPagador(e.target.checked)} />
                  Lembrar que “{m.pagador_nome}” paga por {cliNome} (os próximos entram sozinhos)
                </label>
              )}
            </>
          )}

          {tipo === 'receita_avulsa' && (
            <div className="form-row">
              <div className="form-group">
                <label>Cliente</label>
                <select className="form-control" value={clientId} onChange={e => setClientId(e.target.value)}>
                  <option value="">Sem cliente cadastrado</option>
                  {clients.slice().sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label>Descrição</label>
                <input className="form-control" placeholder="Ex.: Alteração contratual (outro CNPJ)" value={descricao} onChange={e => setDescricao(e.target.value)} />
              </div>
            </div>
          )}

          {tipo === 'despesa_empresa' && (
            <div className="form-row">
              <div className="form-group">
                <label>Favorecido</label>
                <input className="form-control" value={favorecido} onChange={e => setFavorecido(e.target.value)} />
              </div>
              <div className="form-group">
                <label>Descrição</label>
                <input className="form-control" placeholder="Ex.: Computador novo" value={descricao} onChange={e => setDescricao(e.target.value)} />
              </div>
            </div>
          )}

          {!ligaItens && tipo !== 'receita_avulsa' && tipo !== 'ignorado' && (
            <div className="form-group">
              <label>Categoria</label>
              <input className="form-control" list="categorias-banco" value={categoria} onChange={e => setCategoria(e.target.value)} placeholder="Escolha ou escreva" />
              <datalist id="categorias-banco">{(CATEGORIAS[tipo] ?? []).map(c => <option key={c} value={c} />)}</datalist>
            </div>
          )}

          {!ligaItens && tipo !== 'receita_avulsa' && (
            <div className="form-group" style={{ marginTop: '0.5rem' }}>
              <label style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <input type="checkbox" checked={lembrar} onChange={e => setLembrar(e.target.checked)} />
                Sempre classificar assim quando aparecer este texto:
              </label>
              {lembrar && (
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <input className="form-control" value={padrao} onChange={e => setPadrao(e.target.value)} />
                  <label style={{ whiteSpace: 'nowrap', display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
                    <input type="checkbox" checked={soLado} onChange={e => setSoLado(e.target.checked)} /> só nas {m.tipo === 'C' ? 'entradas' : 'saídas'}
                  </label>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={!podeSalvar} onClick={salvar}>Salvar</button>
        </div>
      </div>
    </div>
  );
};
