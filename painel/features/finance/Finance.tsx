import React, { useState } from 'react';
import { useStore } from '../../data/store';
import { BaixaModal } from './BaixaModal';
import { BancoInter } from './BancoInter';
import type { AccountsPayable, AcaoFinanceira } from '../../types';
import { 
  Plus, X, ArrowUpRight, ArrowDownRight, FileText, Check, 
  Clock, Mail, MessageSquare, Undo2, Search
} from 'lucide-react';

// --- Filtros inteligentes (Contas a Receber / Contas a Pagar) ---
type Periodo = 'aberto' | 'vencidos' | 'este_mes' | 'proximo_mes' | 'prox_90' | 'quitados' | 'todos';
const PERIODOS: { chave: Periodo; rotulo: string }[] = [
  { chave: 'aberto', rotulo: 'Em aberto' },
  { chave: 'vencidos', rotulo: 'Vencidos' },
  { chave: 'este_mes', rotulo: 'Este mês' },
  { chave: 'proximo_mes', rotulo: 'Próximo mês' },
  { chave: 'prox_90', rotulo: 'Próximos 90 dias' },
  { chave: 'quitados', rotulo: 'Quitados' },
  { chave: 'todos', rotulo: 'Todos' },
];

const mesDe = (data: string) => data.slice(0, 7);
const somaDias = (data: string, dias: number) => {
  const d = new Date(data + 'T12:00:00');
  d.setDate(d.getDate() + dias);
  return d.toISOString().split('T')[0];
};
const proximoMes = (hoje: string) => {
  const d = new Date(hoje.slice(0, 7) + '-01T12:00:00');
  d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 7);
};
const semAcento = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// --- Tipo do lançamento (filtro "Tipo") ---
const TIPO_POR_CATEGORIA_SERVICO: Record<string, string> = {
  contabilidade: 'Contabilidade', fiscal: 'Contabilidade', folha: 'Folha / DP',
  consultoria: 'Consultoria', automacao: 'Automação', produto_digital: 'Software',
};
const TIPO_POR_RELACIONAMENTO: Record<string, string> = {
  contabil: 'Contabilidade', fiscal: 'Contabilidade', folha: 'Folha / DP',
  consultoria: 'Consultoria', automacao: 'Automação', bpo: 'Consultoria',
};
const TIPO_POR_CATEGORIA_RECEITA: Record<string, string> = {
  mensalidade: 'Mensalidade', avulso: 'Avulso', comissao: 'Comissão', repasse: 'Repasse', outros: 'Outros',
};
/** Tipo da receita: pelo serviço do contrato; sem contrato, pelos contratos/relacionamento do cliente; senão pela categoria. */
function tipoDaReceita(
  t: { contractId?: string; clientId?: string; category: string; description: string },
  contratos: { id: string; clientId: string; serviceId: string }[],
  servicos: { id: string; name: string; category?: string }[],
  clientes: { id: string; relationshipType?: string }[],
) {
  const doServico = (serviceId?: string) => {
    if (!serviceId) return '';
    if (serviceId === 's_terceirizacao') return 'Terceirização';
    const sv = servicos.find(x => x.id === serviceId);
    return (sv?.category && TIPO_POR_CATEGORIA_SERVICO[sv.category]) || sv?.name || '';
  };
  if (semAcento(t.description).includes('terceiriza')) return 'Terceirização';
  const k = t.contractId ? contratos.find(c => c.id === t.contractId) : undefined;
  if (k) return doServico(k.serviceId) || 'Outros';
  if (t.clientId && t.category === 'mensalidade') {
    const tipos = [...new Set(contratos.filter(c => c.clientId === t.clientId).map(c => doServico(c.serviceId)).filter(Boolean))];
    if (tipos.length === 1) return tipos[0];
    const rel = clientes.find(c => c.id === t.clientId)?.relationshipType;
    if (rel && TIPO_POR_RELACIONAMENTO[rel]) return TIPO_POR_RELACIONAMENTO[rel];
  }
  return TIPO_POR_CATEGORIA_RECEITA[t.category] || 'Outros';
}
/** Tipo da conta a pagar: parceiros e repasses juntos, comissão à parte, o resto pelo tipo. */
function tipoDaDespesa(ap: { tipo: string; categoria?: string }) {
  if (ap.tipo === 'comissao') return 'Comissão';
  if (ap.tipo === 'repasse' || /parceir|repasse/i.test(ap.categoria ?? '')) return 'Parceiros / Repasse';
  const r: Record<string, string> = {
    prestador: 'Prestadores', fornecedor: 'Fornecedores', ferramenta: 'Ferramentas / Software',
    imposto: 'Impostos / Taxas', despesa: 'Outras despesas',
  };
  return r[ap.tipo] || 'Outras despesas';
}

/** Decide se um lançamento entra no período escolhido. quitado = pago/recebido; cancelado nunca aparece fora de "Todos". */
function noPeriodo(periodo: Periodo, venc: string, quitado: boolean, cancelado: boolean, hoje: string) {
  if (periodo === 'todos') return true;
  if (cancelado) return false;
  if (periodo === 'quitados') return quitado;
  if (quitado) return false;
  switch (periodo) {
    case 'aberto': return true;
    case 'vencidos': return venc < hoje;
    case 'este_mes': return mesDe(venc) === mesDe(hoje);
    case 'proximo_mes': return mesDe(venc) === proximoMes(hoje);
    case 'prox_90': return venc >= hoje && venc <= somaDias(hoje, 90);
  }
  return true;
}

const FiltrosBar: React.FC<{
  periodo: Periodo; setPeriodo: (p: Periodo) => void;
  contagem: Record<Periodo, number>;
  pessoa: string; setPessoa: (p: string) => void; pessoas: string[]; rotuloPessoa: string;
  tipo: string; setTipo: (t: string) => void; tipos: { nome: string; qtd: number }[];
  busca: string; setBusca: (b: string) => void;
  quitados: boolean;
  de: string; setDe: (d: string) => void; ate: string; setAte: (d: string) => void;
  total: number; qtd: number; formatCurrency: (v: number) => string; corTotal: string;
}> = ({ periodo, setPeriodo, contagem, pessoa, setPessoa, pessoas, rotuloPessoa, tipo, setTipo, tipos, busca, setBusca, quitados, de, setDe, ate, setAte, total, qtd, formatCurrency, corTotal }) => (
  <div className="fin-filtros">
    <div className="fin-filtros-chips">
      {PERIODOS.map(p => (
        <button key={p.chave} type="button" className={`fin-chip ${periodo === p.chave ? 'active' : ''} ${p.chave === 'vencidos' && contagem.vencidos > 0 ? 'alerta' : ''}`} onClick={() => setPeriodo(p.chave)}>
          {p.rotulo} <span className="fin-chip-n">{contagem[p.chave]}</span>
        </button>
      ))}
    </div>
    <div className="fin-filtros-linha">
      <select className="form-select" value={pessoa} onChange={e => setPessoa(e.target.value)} aria-label={rotuloPessoa}>
        <option value="">{rotuloPessoa}: todos</option>
        {pessoas.map(n => <option key={n} value={n}>{n}</option>)}
      </select>
      <select className="form-select" value={tipo} onChange={e => setTipo(e.target.value)} aria-label="Tipo">
        <option value="">Tipo: todos</option>
        {tipos.map(x => <option key={x.nome} value={x.nome}>{x.nome} ({x.qtd})</option>)}
      </select>
      <div className="fin-datas">
        <span className="text-muted">{quitados ? 'Pagamento de' : 'Vencimento de'}</span>
        <input type="date" className="form-control" value={de} onChange={e => setDe(e.target.value)} aria-label="Vencimento a partir de" />
        <span className="text-muted">até</span>
        <input type="date" className="form-control" value={ate} onChange={e => setAte(e.target.value)} aria-label="Vencimento até" />
        {(de || ate) && (
          <button type="button" className="btn-icon" onClick={() => { setDe(''); setAte(''); }} title="Limpar datas"><X size={14} /></button>
        )}
      </div>
      <div className="fin-busca">
        <Search size={14} />
        <input className="form-control" placeholder="Buscar descrição, valor, observação..." value={busca} onChange={e => setBusca(e.target.value)} />
      </div>
      <div className="fin-filtros-total">
        <span className="text-muted">{qtd} {qtd === 1 ? 'lançamento' : 'lançamentos'}</span>
        <strong className={corTotal}>{formatCurrency(total)}</strong>
      </div>
    </div>
  </div>
);

export const Finance: React.FC = () => {
  const { 
    transactions, invoices, accountsPayables, financialActions, clients, contracts, services,
    addTransaction, updateTransactionStatus, addInvoice,
    addAccountsPayable, updateAccountsPayableStatus,
    addFinancialAction, updateFinancialActionStatus
  } = useStore();

  const [activeSubTab, setActiveSubTab] = useState<'receivables' | 'payables' | 'invoices' | 'schedule' | 'banco'>('receivables');
  
  // Modals
  const [isAddReceivableOpen, setIsAddReceivableOpen] = useState(false);
  const [isAddPayableOpen, setIsAddPayableOpen] = useState(false);
  const [isAddInvoiceOpen, setIsAddInvoiceOpen] = useState(false);
  const [isAddActionOpen, setIsAddActionOpen] = useState(false);
  const [baixaAberta, setBaixaAberta] = useState<{ tipo: 'receber' | 'pagar'; id: string } | null>(null);

  // Form State Receivable (Transaction Income)
  const [recDesc, setRecDesc] = useState('');
  const [recAmount, setRecAmount] = useState(0);
  const [recDueDate, setRecDueDate] = useState('');
  const [recClientId, setRecClientId] = useState('');
  const [recCategory, setRecCategory] = useState<'mensalidade' | 'avulso' | 'outros'>('mensalidade');

  // Form State Payable (AccountsPayable)
  const [payFavorecido, setPayFavorecido] = useState('');
  const [payType, setPayType] = useState<AccountsPayable['tipo']>('fornecedor');
  const [payDesc, setPayDesc] = useState('');
  const [payAmount, setPayAmount] = useState(0);
  const [payDueDate, setPayDueDate] = useState('');
  const [payClientId, setPayClientId] = useState('');
  const [payContractId, setPayContractId] = useState('');
  const [payCategory, setPayCategory] = useState('infra');
  const [payNotes, setPayNotes] = useState('');

  // Form State Invoice
  const [invNumber, setInvNumber] = useState('');
  const [invClientId, setInvClientId] = useState('');
  const [invAmount, setInvAmount] = useState(0);
  const invDate = new Date().toISOString().split('T')[0];

  // Form State Action
  const [actType, setActType] = useState<AcaoFinanceira['tipo']>('enviar_lembrete');
  const [actDate, setActDate] = useState('');
  const [actResp, setActResp] = useState('');
  const [actClientId, setActClientId] = useState('');
  const [actContractId, setActContractId] = useState('');
  const [actCanal, setActCanal] = useState<AcaoFinanceira['canal']>('manual');
  const [actNotes, setActNotes] = useState('');

  const today = new Date().toISOString().split('T')[0];

  // Filtros
  const [recPeriodo, setRecPeriodo] = useState<Periodo>('aberto');
  const [recPessoa, setRecPessoa] = useState('');
  const [recBusca, setRecBusca] = useState('');
  const [payPeriodo, setPayPeriodo] = useState<Periodo>('aberto');
  const [payPessoa, setPayPessoa] = useState('');
  const [payBusca, setPayBusca] = useState('');
  const [recTipo, setRecTipo] = useState('');
  const [payTipo, setPayTipo] = useState('');
  const [recDe, setRecDe] = useState('');
  const [recAte, setRecAte] = useState('');
  const [payDe, setPayDe] = useState('');
  const [payAte, setPayAte] = useState('');
  const entreDatas = (venc: string, de: string, ate: string) => (!de || venc >= de) && (!ate || venc <= ate);

  // --- Calculations ---

  // KPIs do mês atual (projeções futuras não entram no total)
  const mesHoje = today.slice(0, 7);
  const recebido = (v: number, st: boolean, bx?: { valor: number }[]) => st ? v : (bx ?? []).reduce((s, b) => s + b.valor, 0);
  const recMes = transactions.filter(t => t.type === 'income' && t.dueDate.slice(0, 7) === mesHoje);
  const totalReceber = recMes.reduce((s, t) => s + t.amount - recebido(t.amount, t.status === 'paid', t.baixas), 0);
  const totalRecebidoMes = recMes.reduce((s, t) => s + recebido(t.amount, t.status === 'paid', t.baixas), 0);
  const totalVencidoReceber = transactions
    .filter(t => t.type === 'income' && t.status !== 'paid' && t.dueDate < today)
    .reduce((s, t) => s + t.amount - recebido(t.amount, false, t.baixas), 0);
  const recProximo = transactions
    .filter(t => t.type === 'income' && t.status !== 'paid' && t.dueDate.slice(0, 7) === proximoMes(today))
    .reduce((s, t) => s + t.amount, 0);

  const payMes = accountsPayables.filter(p => p.status !== 'cancelado' && p.vencimento.slice(0, 7) === mesHoje);
  const totalPagar = payMes.reduce((s, p) => s + p.valor - recebido(p.valor, p.status === 'pago', p.baixas), 0);
  const totalPagoMes = payMes.reduce((s, p) => s + recebido(p.valor, p.status === 'pago', p.baixas), 0);
  const totalVencidoPagar = accountsPayables
    .filter(p => p.status !== 'pago' && p.status !== 'cancelado' && p.vencimento < today)
    .reduce((s, p) => s + p.valor - recebido(p.valor, false, p.baixas), 0);
  const payProximo = accountsPayables
    .filter(p => p.status !== 'pago' && p.status !== 'cancelado' && p.vencimento.slice(0, 7) === proximoMes(today))
    .reduce((s, p) => s + p.valor, 0);
  const nomeMesHoje = new Date(mesHoje + '-01T12:00:00').toLocaleDateString('pt-BR', { month: 'long' });

  // Invoices & Actions
  const notasPendentes = invoices.filter(i => i.status === 'draft' || i.status === 'cancelled').length; // draft/cancelled/prevista count
  const acoesAgendadasAtrasadas = financialActions.filter(a => a.status === 'agendada' || a.status === 'atrasada' || a.status === 'pendente').length;

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(val);
  };

  // --- Listas filtradas ---
  const saldoAberto = (valor: number, baixas?: { valor: number }[]) => valor - (baixas ?? []).reduce((s, b) => s + b.valor, 0);
  const contem = (busca: string, ...campos: (string | number | undefined)[]) =>
    !busca.trim() || campos.some(c => c !== undefined && semAcento(String(c)).includes(semAcento(busca.trim())));

  const receitas = transactions
    .filter(t => t.type === 'income')
    .map(t => ({ t, pessoa: clients.find(c => c.id === t.clientId)?.name || 'Venda Geral', tipo: tipoDaReceita(t, contracts, services, clients) }));
  const recBase = receitas.filter(({ t, pessoa, tipo }) =>
    (!recPessoa || pessoa === recPessoa) && (!recTipo || tipo === recTipo) && entreDatas(recPeriodo === 'quitados' ? (t.paymentDate || t.dueDate) : t.dueDate, recDe, recAte) && contem(recBusca, t.description, t.category, pessoa, t.amount, t.dueDate));
  const recContagem = Object.fromEntries(PERIODOS.map(p => [p.chave,
    recBase.filter(({ t }) => noPeriodo(p.chave, t.dueDate, t.status === 'paid', false, today)).length])) as Record<Periodo, number>;
  const recLista = recBase
    .filter(({ t }) => noPeriodo(recPeriodo, t.dueDate, t.status === 'paid', false, today))
    .sort((a, b) => recPeriodo === 'quitados' ? b.t.dueDate.localeCompare(a.t.dueDate) : a.t.dueDate.localeCompare(b.t.dueDate));
  const recTotal = recLista.reduce((s, { t }) => s + (t.status === 'paid' ? t.amount : saldoAberto(t.amount, t.baixas)), 0);
  const recPessoas = [...new Set(receitas.map(r => r.pessoa))].sort((a, b) => a.localeCompare(b));
  const contarTipos = (nomes: string[]) => Object.entries(nomes.reduce<Record<string, number>>((m, n) => { m[n] = (m[n] ?? 0) + 1; return m; }, {}))
    .map(([nome, qtd]) => ({ nome, qtd })).sort((a, b) => a.nome.localeCompare(b.nome));
  const recTipos = contarTipos(receitas.map(r => r.tipo));

  const payBase = accountsPayables.filter(ap =>
    (!payPessoa || ap.favorecido === payPessoa) && (!payTipo || tipoDaDespesa(ap) === payTipo) && entreDatas(payPeriodo === 'quitados' ? (ap.dataPagamento || ap.vencimento) : ap.vencimento, payDe, payAte) && contem(payBusca, ap.descricao, ap.favorecido, ap.categoria, ap.observacoes, ap.valor, ap.vencimento));
  const payContagem = Object.fromEntries(PERIODOS.map(p => [p.chave,
    payBase.filter(ap => noPeriodo(p.chave, ap.vencimento, ap.status === 'pago', ap.status === 'cancelado', today)).length])) as Record<Periodo, number>;
  const payLista = payBase
    .filter(ap => noPeriodo(payPeriodo, ap.vencimento, ap.status === 'pago', ap.status === 'cancelado', today))
    .sort((a, b) => payPeriodo === 'quitados' ? b.vencimento.localeCompare(a.vencimento) : a.vencimento.localeCompare(b.vencimento));
  const payTotal = payLista.reduce((s, ap) => s + (ap.status === 'pago' ? ap.valor : ap.status === 'cancelado' ? 0 : saldoAberto(ap.valor, ap.baixas)), 0);
  const payPessoas = [...new Set(accountsPayables.map(ap => ap.favorecido))].sort((a, b) => a.localeCompare(b));
  const payTipos = contarTipos(accountsPayables.filter(ap => ap.status !== 'cancelado').map(tipoDaDespesa));

  // --- Form Handlers ---

  const handleAddReceivable = (e: React.FormEvent) => {
    e.preventDefault();
    if (!recDesc || !recAmount || !recDueDate) return;

    addTransaction({
      type: 'income',
      category: recCategory,
      description: recDesc,
      amount: Number(recAmount),
      dueDate: recDueDate,
      status: 'pending',
      clientId: recClientId || undefined
    });

    // Reset
    setRecDesc('');
    setRecAmount(0);
    setRecDueDate('');
    setRecClientId('');
    setIsAddReceivableOpen(false);
  };

  const handleAddPayable = (e: React.FormEvent) => {
    e.preventDefault();
    if (!payFavorecido || !payAmount || !payDueDate) return;

    addAccountsPayable({
      favorecido: payFavorecido,
      tipo: payType,
      descricao: payDesc || `Pagamento para ${payFavorecido}`,
      valor: Number(payAmount),
      vencimento: payDueDate,
      status: 'aberto',
      categoria: payCategory,
      clienteId: payClientId || undefined,
      contratoId: payContractId || undefined,
      observacoes: payNotes || undefined
    });

    setPayFavorecido('');
    setPayDesc('');
    setPayAmount(0);
    setPayDueDate('');
    setPayClientId('');
    setPayContractId('');
    setPayNotes('');
    setIsAddPayableOpen(false);
  };

  const handleAddInvoice = (e: React.FormEvent) => {
    e.preventDefault();
    if (!invNumber || !invClientId || !invAmount) return;

    addInvoice({
      number: invNumber,
      clientId: invClientId,
      amount: Number(invAmount),
      issueDate: invDate,
      status: 'issued' // Default to emitted for compatibility
    });

    // Auto-create income transaction
    const client = clients.find(c => c.id === invClientId);
    addTransaction({
      type: 'income',
      category: 'avulso',
      description: `NFS-e Faturada nº ${invNumber} - ${client?.name || 'Cliente'}`,
      amount: Number(invAmount),
      dueDate: invDate,
      status: 'paid',
      clientId: invClientId
    });

    setInvNumber('');
    setInvClientId('');
    setInvAmount(0);
    setIsAddInvoiceOpen(false);
  };

  const handleAddAction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!actDate || !actResp) return;

    addFinancialAction({
      tipo: actType,
      dataAgendada: actDate,
      responsavel: actResp,
      status: 'agendada',
      canal: actCanal,
      clienteId: actClientId || undefined,
      contratoId: actContractId || undefined,
      observacoes: actNotes || undefined
    });

    setActDate('');
    setActResp('');
    setActClientId('');
    setActContractId('');
    setActNotes('');
    setIsAddActionOpen(false);
  };

  const handleActionComplete = (id: string) => {
    updateFinancialActionStatus(id, 'concluida');
  };

  const getActionLabel = (type: string) => {
    switch (type) {
      case 'enviar_lembrete': return 'Enviar Lembrete';
      case 'enviar_cobranca': return 'Enviar Cobrança';
      case 'emitir_nota': return 'Emitir Nota';
      case 'enviar_nota': return 'Enviar Nota';
      case 'confirmar_recebimento': return 'Confirmar Recebimento';
      case 'liberar_comissao': return 'Liberar Comissão';
      case 'pagar_repasse': return 'Pagar Repasse';
      case 'enviar_comprovante': return 'Enviar Comprovante';
      case 'follow_up': return 'Follow-Up Financeiro';
      case 'cobrar_inadimplente': return 'Cobrar Inadimplente';
      default: return type;
    }
  };

  return (
    <div className="finance-container">
      {/* Cards de Métricas */}
      <div className="grid-cols-4" style={{ gap: '1rem', marginBottom: '1.5rem' }}>
        
        {/* Receitas */}
        <div className="glass-card" style={{ padding: '1.2rem' }}>
          <div className="kpi-header">
            <span className="kpi-title">A receber em {nomeMesHoje}</span>
            <div className="kpi-icon-wrapper green">
              <ArrowUpRight size={20} />
            </div>
          </div>
          <div className="kpi-value income-text">{formatCurrency(totalReceber)}</div>
          <div className="kpi-subtext" style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
            <span>Recebido no mês: {formatCurrency(totalRecebidoMes)}</span>
            {totalVencidoReceber > 0 && <span className="text-danger fw-600">Vencido: {formatCurrency(totalVencidoReceber)}</span>}
            <span className="text-muted">Próximo mês: {formatCurrency(recProximo)}</span>
          </div>
        </div>

        {/* Despesas / Pagar */}
        <div className="glass-card" style={{ padding: '1.2rem' }}>
          <div className="kpi-header">
            <span className="kpi-title">A pagar em {nomeMesHoje}</span>
            <div className="kpi-icon-wrapper red-icon">
              <ArrowDownRight size={20} />
            </div>
          </div>
          <div className="kpi-value expense-text">{formatCurrency(totalPagar)}</div>
          <div className="kpi-subtext" style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
            <span>Pago no mês: {formatCurrency(totalPagoMes)}</span>
            {totalVencidoPagar > 0 && <span className="text-danger fw-600">Vencido: {formatCurrency(totalVencidoPagar)}</span>}
            <span className="text-muted">Próximo mês: {formatCurrency(payProximo)}</span>
          </div>
        </div>

        {/* Notas */}
        <div className="glass-card" style={{ padding: '1.2rem' }}>
          <div className="kpi-header">
            <span className="kpi-title">Notas da Franco</span>
            <div className="kpi-icon-wrapper purple">
              <FileText size={20} />
            </div>
          </div>
          <div className="kpi-value text-primary">
            {invoices.length} NFS-e
          </div>
          <div className="kpi-subtext">
            <span className="text-warning fw-600">{notasPendentes} Notas pendentes de emissão</span>
          </div>
        </div>

        {/* Agenda */}
        <div className="glass-card" style={{ padding: '1.2rem' }}>
          <div className="kpi-header">
            <span className="kpi-title">Agenda Financeira</span>
            <div className="kpi-icon-wrapper orange">
              <Clock size={20} />
            </div>
          </div>
          <div className="kpi-value warning-text">
            {acoesAgendadasAtrasadas} Ações
          </div>
          <div className="kpi-subtext">
            <span>Ações de cobrança e notas pendentes</span>
          </div>
        </div>

      </div>

      {/* Navegação de Sub-Abas */}
      <div className="finance-tabs-nav">
        <button 
          className={`tab-btn ${activeSubTab === 'receivables' ? 'active' : ''}`}
          onClick={() => setActiveSubTab('receivables')}
        >
          Contas a Receber
        </button>
        <button 
          className={`tab-btn ${activeSubTab === 'payables' ? 'active' : ''}`}
          onClick={() => setActiveSubTab('payables')}
        >
          Contas a Pagar
        </button>
        <button 
          className={`tab-btn ${activeSubTab === 'invoices' ? 'active' : ''}`}
          onClick={() => setActiveSubTab('invoices')}
        >
          Notas da Franco
        </button>
        <button 
          className={`tab-btn ${activeSubTab === 'schedule' ? 'active' : ''}`}
          onClick={() => setActiveSubTab('schedule')}
        >
          Agenda Financeira
        </button>
        <button 
          className={`tab-btn ${activeSubTab === 'banco' ? 'active' : ''}`}
          onClick={() => setActiveSubTab('banco')}
        >
          Banco
        </button>
      </div>

      {/* Painéis */}
      <div className="glass-card mt-1">
        
        {/* ABA 1: CONTAS A RECEBER */}
        {activeSubTab === 'receivables' && (
          <div className="tab-pane">
            <div className="tab-pane-header">
              <h4>Lançamentos e Receitas de Clientes</h4>
              <button className="btn btn-primary" onClick={() => setIsAddReceivableOpen(true)}>
                <Plus size={14} /> Registrar Lançamento
              </button>
            </div>
            <FiltrosBar periodo={recPeriodo} setPeriodo={setRecPeriodo} contagem={recContagem}
              pessoa={recPessoa} setPessoa={setRecPessoa} pessoas={recPessoas} rotuloPessoa="Cliente"
              tipo={recTipo} setTipo={setRecTipo} tipos={recTipos}
              busca={recBusca} setBusca={setRecBusca} quitados={recPeriodo === 'quitados'} de={recDe} setDe={setRecDe} ate={recAte} setAte={setRecAte} total={recTotal} qtd={recLista.length}
              formatCurrency={formatCurrency} corTotal="income-text" />
            
            <div className="table-container mt-1">
              <table className="premium-table">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Descrição / Contrato</th>
                    <th>Forma Pgto</th>
                    <th>Vencimento</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {recLista.length === 0 && (
                    <tr><td colSpan={7} className="text-muted" style={{ textAlign: 'center', padding: '1.5rem' }}>Nada neste filtro.</td></tr>
                  )}
                  {recLista
                    .map(({ t: tr }) => {
                      const client = clients.find(c => c.id === tr.clientId);
                      const hasOverdue = tr.status !== 'paid' && tr.dueDate < today;
                      return (
                        <tr key={tr.id} className={hasOverdue ? 'row-overdue' : ''}>
                          <td className="fw-600">{client ? client.name : 'Venda Geral'}</td>
                          <td>
                            <div>
                              <span>{tr.description}</span>
                              <span className="client-sublabel" style={{ display: 'block', fontSize: '0.7rem' }}>
                                {tipoDaReceita(tr, contracts, services, clients)} · {tr.category}
                              </span>
                            </div>
                          </td>
                          <td>Pix / Boleto</td>
                          <td>{tr.dueDate}</td>
                          <td>
                            <span className="income-text fw-600">
                              + {formatCurrency(tr.amount)}
                            </span>
                          </td>
                          <td>
                            <span className={`badge ${
                              tr.status === 'paid' ? 'badge-success' : hasOverdue ? 'badge-danger' : 'badge-warning'
                            }`}>
                              {tr.status === 'paid' ? 'Recebido' : (tr.baixas?.length ?? 0) > 0 ? 'Parcial' : hasOverdue ? 'Vencida' : 'Aberta'}
                            </span>
                            {tr.status !== 'paid' && (tr.baixas?.length ?? 0) > 0 && (
                              <span className="client-sublabel" style={{ display: 'block', fontSize: '0.7rem' }}>
                                Falta {formatCurrency(tr.amount - (tr.baixas ?? []).reduce((s, b) => s + b.valor, 0))}
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'flex-end' }}>
                              {tr.status !== 'paid' ? (
                                <button className="btn btn-secondary btn-icon-text" onClick={() => setBaixaAberta({ tipo: 'receber', id: tr.id })} title="Registrar recebimento total ou parcial">
                                  <Check size={12} /> Receber
                                </button>
                              ) : (
                                <button className="btn btn-secondary btn-icon-text" onClick={() => setBaixaAberta({ tipo: 'receber', id: tr.id })} title="Ver baixas, nota ou desfazer">
                                  <Undo2 size={12} /> Detalhes
                                </button>
                              )}
                              {tr.invoiceId && invoices.find(i => i.id === tr.invoiceId)?.link && (
                                <a className="btn btn-secondary" style={{ padding: '0.2rem 0.4rem', fontSize: '0.75rem' }} href={invoices.find(i => i.id === tr.invoiceId)!.link} target="_blank" rel="noopener noreferrer">
                                  Ver nota
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ABA 2: CONTAS A PAGAR */}
        {activeSubTab === 'payables' && (
          <div className="tab-pane">
            <div className="tab-pane-header">
              <h4>Obrigações e Contas a Pagar</h4>
              <button className="btn btn-primary" onClick={() => setIsAddPayableOpen(true)}>
                <Plus size={14} /> Nova Conta a Pagar
              </button>
            </div>
            <FiltrosBar periodo={payPeriodo} setPeriodo={setPayPeriodo} contagem={payContagem}
              pessoa={payPessoa} setPessoa={setPayPessoa} pessoas={payPessoas} rotuloPessoa="Favorecido"
              tipo={payTipo} setTipo={setPayTipo} tipos={payTipos}
              busca={payBusca} setBusca={setPayBusca} quitados={payPeriodo === 'quitados'} de={payDe} setDe={setPayDe} ate={payAte} setAte={setPayAte} total={payTotal} qtd={payLista.length}
              formatCurrency={formatCurrency} corTotal="expense-text" />

            <div className="table-container mt-1">
              <table className="premium-table">
                <thead>
                  <tr>
                    <th>Favorecido / Tipo</th>
                    <th>Descrição</th>
                    <th>Origem / Vínculo</th>
                    <th>Vencimento</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {payLista.length === 0 && (
                    <tr><td colSpan={7} className="text-muted" style={{ textAlign: 'center', padding: '1.5rem' }}>Nada neste filtro.</td></tr>
                  )}
                  {payLista.map(ap => {
                    const client = ap.clienteId ? clients.find(c => c.id === ap.clienteId) : null;
                    const hasOverdue = ap.status !== 'pago' && ap.status !== 'cancelado' && ap.vencimento < today;
                    return (
                      <tr key={ap.id} className={hasOverdue ? 'row-overdue' : ''}>
                        <td>
                          <div className="client-table-info">
                            <span className="client-table-name">{ap.favorecido}</span>
                            <span className="badge badge-purple" style={{ alignSelf: 'flex-start', fontSize: '0.65rem', marginTop: '0.2rem' }}>
                              {tipoDaDespesa(ap).toUpperCase()}
                            </span>
                          </div>
                        </td>
                        <td>{ap.descricao}</td>
                        <td>
                          {ap.repasseId ? (
                            <span className="badge badge-info">Repasse Vínculo ({ap.repasseId})</span>
                          ) : client ? (
                            <span style={{ fontSize: '0.75rem' }}>Cliente: {client.name}</span>
                          ) : (
                            <span className="text-muted" style={{ fontSize: '0.75rem' }}>Geral Franco</span>
                          )}
                        </td>
                        <td>{ap.vencimento}</td>
                        <td>
                          <span className="expense-text fw-600">
                            - {formatCurrency(ap.valor)}
                          </span>
                        </td>
                        <td>
                          <span className={`badge ${
                            ap.status === 'pago' ? 'badge-success' : hasOverdue ? 'badge-danger' : ap.status === 'previsto' ? 'badge-purple' : 'badge-warning'
                          }`}>
                            {ap.status === 'pago' ? 'Pago' : ap.status === 'cancelado' ? 'Cancelado' : (ap.baixas?.length ?? 0) > 0 ? 'Parcial' : hasOverdue ? 'Vencido' : ap.status === 'previsto' ? 'Previsto' : 'Aberto'}
                          </span>
                          {ap.status !== 'pago' && (ap.baixas?.length ?? 0) > 0 && (
                            <span className="client-sublabel" style={{ display: 'block', fontSize: '0.7rem' }}>
                              Falta {formatCurrency(ap.valor - (ap.baixas ?? []).reduce((s, b) => s + b.valor, 0))}
                            </span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {ap.status !== 'cancelado' && (
                            <div style={{ display: 'flex', gap: '0.4rem', justifyContent: 'flex-end' }}>
                              <button className="btn btn-secondary btn-icon-text" onClick={() => setBaixaAberta({ tipo: 'pagar', id: ap.id })}>
                                {ap.status === 'pago' ? <><Undo2 size={12} /> Detalhes</> : <><Check size={12} /> Pagar</>}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ABA 3: NOTAS DA FRANCO */}
        {activeSubTab === 'invoices' && (
          <div className="tab-pane">
            <div className="tab-pane-header">
              <h4>Notas Emitidas pela Franco Tecnologia</h4>
              <button className="btn btn-primary" onClick={() => setIsAddInvoiceOpen(true)}>
                <Plus size={14} /> Emitir Nota da Franco
              </button>
            </div>

            <div className="table-container mt-1">
              <table className="premium-table">
                <thead>
                  <tr>
                    <th>Número</th>
                    <th>Cliente</th>
                    <th>Competência / Emissão</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map(inv => {
                    const client = clients.find(c => c.id === inv.clientId);
                    return (
                      <tr key={inv.id}>
                        <td>
                          <div className="contract-code-item">
                            <FileText size={14} className="contract-icon-ref" />
                            <span className="contract-ref">{inv.number}</span>
                          </div>
                        </td>
                        <td className="fw-600">{client ? client.name : 'Desconhecido'}</td>
                        <td>
                          <div>
                            <span>Emissão: {inv.issueDate}</span>
                            <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                              Competência: Julho/2026
                            </span>
                          </div>
                        </td>
                        <td>
                          <span className="fw-600">{formatCurrency(inv.amount)}</span>
                        </td>
                        <td>
                          <span className={`badge ${inv.status === 'issued' ? 'badge-success' : 'badge-warning'}`}>
                            {inv.status === 'issued' ? 'Emitida' : 'Cancelada'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: '0.3rem', justifyContent: 'flex-end' }}>
                            <button className="btn btn-secondary" style={{ padding: '0.2rem 0.4rem', fontSize: '0.75rem' }}>Visualizar PDF</button>
                            <button className="btn btn-secondary" style={{ padding: '0.2rem 0.4rem', fontSize: '0.75rem' }}>Enviar E-mail</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ABA 5: BANCO (Inter) */}
        {activeSubTab === 'banco' && <BancoInter />}

        {/* ABA 4: AGENDA FINANCEIRA */}
        {activeSubTab === 'schedule' && (
          <div className="tab-pane">
            <div className="tab-pane-header">
              <h4>Agenda Financeira e Ações Programadas</h4>
              <button className="btn btn-primary" onClick={() => setIsAddActionOpen(true)}>
                <Plus size={14} /> Agendar Nova Ação
              </button>
            </div>

            <div className="table-container mt-1">
              <table className="premium-table">
                <thead>
                  <tr>
                    <th>Ação</th>
                    <th>Canal</th>
                    <th>Data Agendada</th>
                    <th>Cliente Relacionado</th>
                    <th>Responsável</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right' }}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {financialActions.map(action => {
                    const client = action.clienteId ? clients.find(c => c.id === action.clienteId) : null;
                    const hasOverdue = action.status !== 'concluida' && action.status !== 'cancelada' && action.dataAgendada < today;
                    return (
                      <tr key={action.id} className={hasOverdue ? 'row-overdue' : ''}>
                        <td>
                          <div className="client-table-info">
                            <span className="client-table-name" style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                              {action.tipo === 'enviar_cobranca' ? <Mail size={12} className="text-primary" /> : <MessageSquare size={12} className="text-primary" />}
                              {getActionLabel(action.tipo)}
                            </span>
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{action.observacoes || 'Sem detalhes'}</span>
                          </div>
                        </td>
                        <td>
                          <span className="category-label">{action.canal.toUpperCase()}</span>
                        </td>
                        <td>{action.dataAgendada}</td>
                        <td className="fw-600">{client ? client.name : 'Geral'}</td>
                        <td>{action.responsavel}</td>
                        <td>
                          <span className={`badge ${
                            action.status === 'concluida' ? 'badge-success' : hasOverdue ? 'badge-danger' : 'badge-warning'
                          }`}>
                            {action.status === 'concluida' ? 'Concluída' : hasOverdue ? 'Atrasada' : 'Agendada'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {action.status !== 'concluida' && action.status !== 'cancelada' && (
                            <button 
                              className="btn btn-secondary btn-icon-text"
                              onClick={() => handleActionComplete(action.id)}
                            >
                              <Check size={12} /> Concluir Ação
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </div>

      {baixaAberta && (
        <BaixaModal tipo={baixaAberta.tipo} id={baixaAberta.id} onClose={() => setBaixaAberta(null)} />
      )}

      {/* MODAL 1: ADD RECEIVABLE */}
      {isAddReceivableOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3>Registrar Lançamento a Receber</h3>
              <button className="btn-icon" onClick={() => setIsAddReceivableOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddReceivable}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Descrição do Faturamento *</label>
                  <input type="text" className="form-control" value={recDesc} onChange={e => setRecDesc(e.target.value)} required />
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Valor (R$) *</label>
                    <input type="number" className="form-control" value={recAmount || ''} onChange={e => setRecAmount(Number(e.target.value))} required />
                  </div>
                  <div className="form-group">
                    <label>Vencimento *</label>
                    <input type="date" className="form-control" value={recDueDate} onChange={e => setRecDueDate(e.target.value)} required />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Cliente Vinculado</label>
                    <select className="form-select" value={recClientId} onChange={e => setRecClientId(e.target.value)}>
                      <option value="">Nenhum (Lançamento Avulso)</option>
                      {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Categoria</label>
                    <select className="form-select" value={recCategory} onChange={e => setRecCategory(e.target.value as any)}>
                      <option value="mensalidade">Mensalidade Recorrente</option>
                      <option value="avulso">Avulso / Setup</option>
                      <option value="outros">Outros</option>
                    </select>
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAddReceivableOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primary">Registrar</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ADD PAYABLE */}
      {isAddPayableOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3>Cadastrar Conta a Pagar</h3>
              <button className="btn-icon" onClick={() => setIsAddPayableOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddPayable}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Favorecido (Fornecedor/Parceiro) *</label>
                  <input type="text" className="form-control" placeholder="Ex: Hostgator, Carlos Indicador" value={payFavorecido} onChange={e => setPayFavorecido(e.target.value)} required />
                </div>
                <div className="form-group">
                  <label>Descrição da Obrigação *</label>
                  <input type="text" className="form-control" placeholder="Ex: Servidor AWS, Comissão indicação" value={payDesc} onChange={e => setPayDesc(e.target.value)} required />
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Valor (R$) *</label>
                    <input type="number" className="form-control" value={payAmount || ''} onChange={e => setPayAmount(Number(e.target.value))} required />
                  </div>
                  <div className="form-group">
                    <label>Vencimento *</label>
                    <input type="date" className="form-control" value={payDueDate} onChange={e => setPayDueDate(e.target.value)} required />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Tipo de Despesa</label>
                    <select className="form-select" value={payType} onChange={e => setPayType(e.target.value as any)}>
                      <option value="fornecedor">Fornecedor Geral</option>
                      <option value="ferramenta">Ferramenta / Licença / SaaS</option>
                      <option value="prestador">Prestador Terceirizado</option>
                      <option value="comissao">Comissão Comercial</option>
                      <option value="repasse">Repasse Operacional</option>
                      <option value="imposto">Imposto / Taxa</option>
                      <option value="despesa">Outras Despesas</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Categoria Custo</label>
                    <input type="text" className="form-control" placeholder="Ex: infra, comissão" value={payCategory} onChange={e => setPayCategory(e.target.value)} />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Cliente Vinculado (Opcional)</label>
                    <select className="form-select" value={payClientId} onChange={e => setPayClientId(e.target.value)}>
                      <option value="">Nenhum</option>
                      {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Contrato Vinculado (Opcional)</label>
                    <select className="form-select" value={payContractId} onChange={e => setPayContractId(e.target.value)}>
                      <option value="">Nenhum</option>
                      {contracts.map(c => {
                        const cl = clients.find(cl => cl.id === c.clientId);
                        return <option key={c.id} value={c.id}>{cl?.name || 'Cliente'} - {c.id.substring(0, 6)}</option>;
                      })}
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label>Observações</label>
                  <textarea className="form-control" value={payNotes} onChange={e => setPayNotes(e.target.value)} rows={2} />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAddPayableOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primary">Registrar Conta</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: EMIT INVOICE */}
      {isAddInvoiceOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3>Emitir Nota da Franco (NFS-e)</h3>
              <button className="btn-icon" onClick={() => setIsAddInvoiceOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddInvoice}>
              <div className="modal-body">
                <div className="form-group">
                  <label>Número do Documento NFS-e *</label>
                  <input type="text" className="form-control" placeholder="Ex: 20260005" value={invNumber} onChange={e => setInvNumber(e.target.value)} required />
                </div>
                <div className="form-group">
                  <label>Cliente Vinculado *</label>
                  <select className="form-select" value={invClientId} onChange={e => setInvClientId(e.target.value)} required>
                    <option value="">Selecione o Cliente</option>
                    {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Valor (R$) *</label>
                    <input type="number" className="form-control" value={invAmount || ''} onChange={e => setInvAmount(Number(e.target.value))} required />
                  </div>
                  <div className="form-group">
                    <label>Competência / Mês de Referência</label>
                    <input type="text" className="form-control" placeholder="Ex: Julho/2026" defaultValue="Julho/2026" />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAddInvoiceOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primary">Emitir NFS-e</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: ADD FINANCIAL ACTION (AGENDA) */}
      {isAddActionOpen && (
        <div className="modal-overlay">
          <div className="modal-content">
            <div className="modal-header">
              <h3>Agendar Nova Ação Financeira</h3>
              <button className="btn-icon" onClick={() => setIsAddActionOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <form onSubmit={handleAddAction}>
              <div className="modal-body">
                <div className="form-row">
                  <div className="form-group">
                    <label>Tipo de Ação *</label>
                    <select className="form-select" value={actType} onChange={e => setActType(e.target.value as any)}>
                      <option value="enviar_lembrete">Enviar Lembrete Vencimento</option>
                      <option value="enviar_cobranca">Enviar Fatura / Cobrança</option>
                      <option value="emitir_nota">Emitir Nota da Franco</option>
                      <option value="enviar_nota">Enviar Nota ao Cliente</option>
                      <option value="confirmar_recebimento">Confirmar Recebimento</option>
                      <option value="liberar_comissao">Liberar Comissão Parceiro</option>
                      <option value="pagar_repasse">Pagar Repasse Operacional</option>
                      <option value="enviar_comprovante">Enviar Comprovante de Repasse</option>
                      <option value="follow_up">Fazer Follow-up Financeiro</option>
                      <option value="cobrar_inadimplente">Cobrar Inadimplente</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Canal Comunicação</label>
                    <select className="form-select" value={actCanal} onChange={e => setActCanal(e.target.value as any)}>
                      <option value="manual">Manual / Telefone</option>
                      <option value="WhatsApp">WhatsApp Business</option>
                      <option value="e-mail">E-mail</option>
                      <option value="sistema">Notificação Interna (Sistema)</option>
                    </select>
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Data Programada *</label>
                    <input type="date" className="form-control" value={actDate} onChange={e => setActDate(e.target.value)} required />
                  </div>
                  <div className="form-group">
                    <label>Responsável *</label>
                    <input type="text" className="form-control" placeholder="Ex: Larissa Financeiro" value={actResp} onChange={e => setActResp(e.target.value)} required />
                  </div>
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label>Cliente Relacionado (Opcional)</label>
                    <select className="form-select" value={actClientId} onChange={e => setActClientId(e.target.value)}>
                      <option value="">Nenhum</option>
                      {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Contrato Relacionado (Opcional)</label>
                    <select className="form-select" value={actContractId} onChange={e => setActContractId(e.target.value)}>
                      <option value="">Nenhum</option>
                      {contracts.map(c => {
                        const cl = clients.find(cl => cl.id === c.clientId);
                        return <option key={c.id} value={c.id}>{cl?.name || 'Cliente'} - {c.id.substring(0, 6)}</option>;
                      })}
                    </select>
                  </div>
                </div>
                <div className="form-group">
                  <label>Instruções / Notas</label>
                  <textarea className="form-control" value={actNotes} onChange={e => setActNotes(e.target.value)} rows={2} placeholder="Ex: Enviar link Pix e PDF do contrato..." />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setIsAddActionOpen(false)}>Cancelar</button>
                <button type="submit" className="btn btn-primary">Agendar Ação</button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};
