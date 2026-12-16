import type { SupabaseClient } from "@supabase/supabase-js";

// Classificação de cada movimento do banco (os_banco_movimentos):
//  - recebimento / pagamento: liga a um ou mais itens do painel (fos_transactions / fos_payables).
//    Item em aberto ganha uma baixa; item que já estava quitado sem extrato só fica ligado.
//  - receita_avulsa / despesa_empresa: cria o item já quitado (ex.: serviço avulso, compra de computador).
//  - pessoal / investimento / transferencia / ignorado: só marca (não mexe no financeiro da empresa).
// O automático aplica primeiro as regras (os_banco_regras) e depois procura recebimento/conta a pagar
// de mesmo valor, do mesmo cliente/favorecido e com vencimento perto da data do banco.

export type Classificacao =
  | "recebimento" | "pagamento" | "receita_avulsa" | "despesa_empresa"
  | "pessoal" | "investimento" | "transferencia" | "ignorado";

export type Vinculo = { colecao: "fos_transactions" | "fos_payables"; id: string; valor?: number; baixa_id?: string | null; criado?: boolean };

export type Acao =
  | { classificacao: "recebimento" | "pagamento"; itens: { id: string; valor?: number }[] }
  | { classificacao: "receita_avulsa"; clientId?: string; descricao?: string; categoria?: string }
  | { classificacao: "despesa_empresa"; favorecido?: string; descricao?: string; categoria?: string; tipoDespesa?: string }
  | { classificacao: "pessoal" | "investimento" | "transferencia" | "ignorado"; categoria?: string };

type Mov = {
  id: number; user_id: string; data: string; tipo: "C" | "D"; valor: number; forma: string | null;
  descricao: string | null; pagador_nome: string | null; pagador_doc: string | null;
  situacao: string; classificacao: Classificacao | null; vinculos: Vinculo[];
};
type Dados = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Item = { colecao: string; id: string; dados: Dados };

const r2 = (v: number) => Math.round(v * 100) / 100;
const digitos = (v?: string | null) => (v ?? "").replace(/\D/g, "");
const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const VAZIAS = new Set([
  "ltda", "me", "mei", "eireli", "epp", "sa", "ss", "de", "da", "do", "das", "dos", "e", "comercio", "servicos",
  "pix", "recebido", "recebida", "enviado", "transferencia", "ted", "doc", "credito", "pagamento", "boleto",
  "sociedade", "individual", "empreendimentos", "participacoes", "tecnologia", "brasil", "grupo",
]);
export const palavras = (t?: string | null) =>
  semAcento(t ?? "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((p) => p.length > 2 && !VAZIAS.has(p));
const forma = (m: Pick<Mov, "forma">) =>
  m.forma === "PIX" ? "Pix" : m.forma?.includes("BOLETO") ? "Boleto" : m.forma === "PAYMENT" ? "Débito" : "Transferência";
const somaBaixas = (d: Dados) => ((d.baixas ?? []) as { valor: number }[]).reduce((s, b) => s + Number(b.valor), 0);
const totalDe = (colecao: string, d: Dados) => Number(colecao === "fos_payables" ? d.valor : d.amount);
const diasEntre = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
const agora = () => new Date().toISOString();

async function lerItens(db: SupabaseClient, userId: string, colecoes: string[]) {
  const { data, error } = await db.from("os_registros").select("colecao, id, dados")
    .eq("user_id", userId).in("colecao", colecoes).neq("id", "__colecao");
  if (error) throw error;
  return (data ?? []) as Item[];
}

async function gravarItem(db: SupabaseClient, userId: string, colecao: string, id: string, dados: Dados) {
  const { error } = await db.from("os_registros")
    .upsert({ user_id: userId, colecao, id, dados, atualizado_em: agora() }, { onConflict: "user_id,colecao,id" });
  if (error) throw error;
}

function comBaixa(colecao: string, d: Dados, baixa: Dados) {
  const baixas = [...(d.baixas ?? []), baixa];
  const quitado = baixas.reduce((s, b) => s + Number(b.valor), 0) >= totalDe(colecao, d) - 0.005;
  if (colecao === "fos_payables") {
    return { ...d, baixas, status: quitado ? "pago" : d.status, dataPagamento: quitado ? baixa.data : d.dataPagamento, financialAccountId: baixa.contaId || d.financialAccountId };
  }
  return { ...d, baixas, status: quitado ? "paid" : d.status, paymentDate: quitado ? baixa.data : d.paymentDate, financialAccountId: baixa.contaId || d.financialAccountId };
}

function semBaixa(colecao: string, d: Dados, baixaId: string) {
  const baixas = (d.baixas ?? []).filter((b: Dados) => b.id !== baixaId);
  const quitado = baixas.length > 0 && baixas.reduce((s: number, b: Dados) => s + Number(b.valor), 0) >= totalDe(colecao, d) - 0.005;
  if (quitado) return { ...d, baixas };
  const hoje = new Date().toISOString().slice(0, 10);
  if (colecao === "fos_payables") {
    return { ...d, baixas, status: d.vencimento < hoje ? "vencido" : "aberto", dataPagamento: undefined };
  }
  return { ...d, baixas, status: d.dueDate < hoje ? "overdue" : "pending", paymentDate: undefined };
}

async function contaFinanceira(db: SupabaseClient, userId: string) {
  const { data } = await db.from("os_banco_integracoes").select("conta_financeira_id").eq("user_id", userId).maybeSingle();
  return (data?.conta_financeira_id as string | null) ?? undefined;
}

/** Itens já ligados a algum movimento (para não ligar o mesmo item duas vezes). */
async function itensLigados(db: SupabaseClient, userId: string) {
  const { data } = await db.from("os_banco_movimentos").select("vinculos").eq("user_id", userId).neq("vinculos", "[]");
  const s = new Set<string>();
  for (const l of data ?? []) for (const v of (l.vinculos ?? []) as Vinculo[]) s.add(`${v.colecao}:${v.id}`);
  return s;
}

/** "Este pagador é este cliente": guarda o nome do banco no cadastro do cliente para os próximos. */
export async function lembrarPagador(db: SupabaseClient, userId: string, clientId: string, nomeNoBanco: string) {
  const [cli] = (await lerItens(db, userId, ["fos_clients"])).filter((c) => c.id === clientId);
  if (!cli || !nomeNoBanco.trim()) return;
  const lista = new Set<string>((cli.dados.pagadoresBanco ?? []) as string[]);
  lista.add(nomeNoBanco.trim());
  await gravarItem(db, userId, "fos_clients", clientId, { ...cli.dados, pagadoresBanco: [...lista] });
}

export async function classificar(db: SupabaseClient, userId: string, movId: number, acao: Acao, opcoes: { automatico?: boolean; regraId?: number } = {}) {
  const { data: m, error } = await db.from("os_banco_movimentos").select("*").eq("id", movId).eq("user_id", userId).single();
  if (error) throw error;
  const mov = { ...(m as Mov), valor: Number(m.valor) };
  if (mov.classificacao) await desfazer(db, userId, movId);

  const contaId = await contaFinanceira(db, userId);
  const vinculos: Vinculo[] = [];
  const obs = `Banco: ${mov.pagador_nome ?? mov.descricao ?? ""}`.trim();
  let categoria: string | null = "categoria" in acao ? acao.categoria ?? null : null;

  if (acao.classificacao === "recebimento" || acao.classificacao === "pagamento") {
    const colecao = acao.classificacao === "recebimento" ? "fos_transactions" : "fos_payables";
    const itens = await lerItens(db, userId, [colecao]);
    let resta = mov.valor;
    for (const [i, alvo] of acao.itens.entries()) {
      const it = itens.find((x) => x.id === alvo.id);
      if (!it) continue;
      const falta = r2(totalDe(colecao, it.dados) - somaBaixas(it.dados));
      const quitadoSemExtrato = falta <= 0.005;
      if (quitadoSemExtrato) {
        // Já estava baixado à mão (ex.: tudo de novembro): só liga, sem baixa nova.
        const valor = r2(alvo.valor ?? Math.min(resta, totalDe(colecao, it.dados)));
        vinculos.push({ colecao, id: it.id, valor, baixa_id: null });
        resta = r2(resta - valor);
        continue;
      }
      const valor = r2(Math.min(alvo.valor ?? resta, falta, resta));
      if (valor <= 0) continue;
      const baixaId = `bx_banco_${mov.id}_${i}`;
      const baixa = { id: baixaId, data: mov.data, valor, contaId, forma: forma(mov), observacao: obs, registradaEm: agora() };
      await gravarItem(db, userId, colecao, it.id, comBaixa(colecao, it.dados, baixa));
      vinculos.push({ colecao, id: it.id, valor, baixa_id: baixaId });
      resta = r2(resta - valor);
    }
  } else if (acao.classificacao === "receita_avulsa") {
    const id = `tx_banco_${mov.id}`;
    const baixaId = `bx_banco_${mov.id}_0`;
    await gravarItem(db, userId, "fos_transactions", id, {
      id, type: "income", category: "avulso", description: acao.descricao || `Recebimento avulso: ${mov.pagador_nome ?? ""}`.trim(),
      amount: mov.valor, dueDate: mov.data, paymentDate: mov.data, status: "paid", clientId: acao.clientId || undefined,
      financialAccountId: contaId, notaQuando: "sem_nota",
      baixas: [{ id: baixaId, data: mov.data, valor: mov.valor, contaId, forma: forma(mov), observacao: obs, registradaEm: agora() }],
    });
    vinculos.push({ colecao: "fos_transactions", id, valor: mov.valor, baixa_id: baixaId, criado: true });
  } else if (acao.classificacao === "despesa_empresa") {
    const id = `ap_banco_${mov.id}`;
    const baixaId = `bx_banco_${mov.id}_0`;
    await gravarItem(db, userId, "fos_payables", id, {
      id, favorecido: acao.favorecido || mov.pagador_nome || "—", tipo: acao.tipoDespesa || "despesa",
      descricao: acao.descricao || categoria || "Despesa da empresa", valor: mov.valor, vencimento: mov.data, dataPagamento: mov.data,
      status: "pago", categoria: categoria || "Despesas gerais", financialAccountId: contaId,
      baixas: [{ id: baixaId, data: mov.data, valor: mov.valor, contaId, forma: forma(mov), observacao: obs, registradaEm: agora() }],
    });
    vinculos.push({ colecao: "fos_payables", id, valor: mov.valor, baixa_id: baixaId, criado: true });
  }

  if (!categoria && acao.classificacao === "investimento") categoria = "Investimentos";
  const { error: e2 } = await db.from("os_banco_movimentos").update({
    situacao: acao.classificacao === "ignorado" ? "ignorado" : "conciliado",
    classificacao: acao.classificacao,
    categoria,
    vinculos,
    transacao_id: vinculos[0]?.id ?? null,
    baixa_id: vinculos[0]?.baixa_id ?? null,
    conciliado_automatico: !!opcoes.automatico,
    regra_id: opcoes.regraId ?? null,
    conciliado_em: agora(),
  }).eq("id", movId);
  if (e2) throw e2;
  return vinculos;
}

/** Volta o movimento para "a classificar", tirando as baixas que ele deu e apagando o que ele criou. */
export async function desfazer(db: SupabaseClient, userId: string, movId: number) {
  const { data: m, error } = await db.from("os_banco_movimentos").select("vinculos").eq("id", movId).eq("user_id", userId).single();
  if (error) throw error;
  const vinculos = (m.vinculos ?? []) as Vinculo[];
  if (vinculos.length) {
    const itens = await lerItens(db, userId, [...new Set(vinculos.map((v) => v.colecao))]);
    for (const v of vinculos) {
      if (v.criado) {
        await db.from("os_registros").delete().eq("user_id", userId).eq("colecao", v.colecao).eq("id", v.id);
        continue;
      }
      const it = itens.find((x) => x.colecao === v.colecao && x.id === v.id);
      if (it && v.baixa_id) await gravarItem(db, userId, v.colecao, v.id, semBaixa(v.colecao, it.dados, v.baixa_id));
    }
  }
  await db.from("os_banco_movimentos").update({
    situacao: "novo", classificacao: null, categoria: null, vinculos: [], transacao_id: null, baixa_id: null,
    conciliado_automatico: false, regra_id: null, conciliado_em: null,
  }).eq("id", movId);
}

type Regra = { id: number; padrao: string; tipo: "C" | "D" | null; classificacao: Classificacao; categoria: string | null; usos?: number };

export function regraQueServe(regras: Regra[], m: Pick<Mov, "tipo" | "pagador_nome" | "descricao">) {
  const texto = semAcento(`${m.pagador_nome ?? ""} ${m.descricao ?? ""}`);
  return regras.find((r) => (!r.tipo || r.tipo === m.tipo) && texto.includes(semAcento(r.padrao)));
}

/**
 * Classifica sozinho os movimentos "novos": regras primeiro, depois recebimento/conta a pagar óbvio.
 * Óbvio = mesmo valor (ou a soma de até 3 contas do mesmo cliente/favorecido), o CPF/CNPJ ou o nome batendo,
 * e vencimento de 45 dias antes a 20 dias depois da data do banco. Também liga ao que já foi baixado à mão
 * sem extrato. Devolve quantos classificou.
 */
export async function aplicarAutomatico(db: SupabaseClient, userId: string) {
  const { data: novos, error } = await db.from("os_banco_movimentos").select("*")
    .eq("user_id", userId).eq("situacao", "novo").order("data");
  if (error) throw error;
  if (!novos?.length) return 0;

  const { data: rs } = await db.from("os_banco_regras").select("*").eq("user_id", userId).eq("ativo", true).order("id");
  const regras = (rs ?? []) as Regra[];
  const itens = await lerItens(db, userId, ["fos_transactions", "fos_payables", "fos_clients", "fos_companies", "fos_partners"]);
  const ligados = await itensLigados(db, userId);

  // Quem é cada cliente/favorecido: CPF/CNPJ e palavras do nome.
  const docs = new Map<string, Set<string>>();
  const nomes = new Map<string, Set<string>>();
  const juntar = (chave: string, ps: string[]) => {
    const s = nomes.get(chave) ?? new Set<string>();
    ps.forEach((p) => s.add(p));
    nomes.set(chave, s);
  };
  for (const it of itens) {
    const d = it.dados;
    if (it.colecao === "fos_clients") {
      const doc = digitos(d.cnpj);
      if (doc.length >= 11) docs.set(doc, (docs.get(doc) ?? new Set()).add(it.id));
      juntar(it.id, [...palavras(d.name), ...palavras(d.corporateName), ...((d.pagadoresBanco ?? []) as string[]).flatMap((x) => palavras(x))]);
    } else if (it.colecao === "fos_companies" && d.clientId) {
      const doc = digitos(d.cnpj);
      if (doc.length >= 11) docs.set(doc, (docs.get(doc) ?? new Set()).add(d.clientId));
      juntar(d.clientId, [...palavras(d.corporateName), ...palavras(d.tradeName)]);
    }
  }

  type Cand = { colecao: "fos_transactions" | "fos_payables"; id: string; quem: string; venc: string; falta: number; total: number; quitado: boolean; nomesQuem: Set<string> };
  const cands: Cand[] = [];
  for (const it of itens) {
    const d = it.dados;
    if (it.colecao === "fos_transactions" && d.type === "income") {
      const total = Number(d.amount);
      const falta = r2(total - somaBaixas(d));
      cands.push({ colecao: "fos_transactions", id: it.id, quem: d.clientId ?? "", venc: d.dueDate, falta, total, quitado: d.status === "paid" || falta <= 0.005, nomesQuem: nomes.get(d.clientId) ?? new Set() });
    } else if (it.colecao === "fos_payables" && d.status !== "cancelado") {
      const total = Number(d.valor);
      const falta = r2(total - somaBaixas(d));
      cands.push({ colecao: "fos_payables", id: it.id, quem: semAcento(d.favorecido ?? ""), venc: d.vencimento, falta, total, quitado: d.status === "pago" || falta <= 0.005, nomesQuem: new Set(palavras(d.favorecido)) });
    }
  }
  cands.sort((a, b) => String(a.venc).localeCompare(String(b.venc)));

  let feitos = 0;
  for (const n of novos as Mov[]) {
    const mov = { ...n, valor: Number(n.valor) };
    const regra = regraQueServe(regras, mov);
    if (regra) {
      await classificar(db, userId, mov.id, { classificacao: regra.classificacao as "pessoal", categoria: regra.categoria ?? undefined }, { automatico: true, regraId: regra.id });
      regra.usos = (regra.usos ?? 0) + 1;
      await db.from("os_banco_regras").update({ usos: regra.usos }).eq("id", regra.id);
      feitos++;
      continue;
    }

    const colecao = mov.tipo === "C" ? "fos_transactions" : "fos_payables";
    const pag = new Set(palavras(mov.pagador_nome));
    const pagJunto = [...pag].join("");
    // "Estacao 24h" no banco x "Estação24h" no cadastro: compara também sem espaços.
    const nomeBate = (ns: Set<string>) =>
      [...ns].some((p) => pag.has(p) || (p.length >= 5 && pagJunto.includes(p)) || [...pag].some((q) => q.length >= 5 && p.includes(q)));
    const doDoc = mov.pagador_doc ? docs.get(mov.pagador_doc) : undefined;
    const doQuem = (c: Cand) =>
      colecao === "fos_transactions" && doDoc?.size ? doDoc.has(c.quem) : nomeBate(c.nomesQuem);
    const livres = cands.filter((c) => c.colecao === colecao && !ligados.has(`${c.colecao}:${c.id}`) && doQuem(c)
      && diasEntre(c.venc, mov.data) >= -45 && diasEntre(c.venc, mov.data) <= 20);
    const valorDe = (c: Cand) => (c.quitado ? c.total : c.falta);

    // 1) Um item com o mesmo valor (em aberto primeiro, depois quitado sem extrato).
    let escolha: Cand[] | undefined;
    const iguais = livres.filter((c) => Math.abs(valorDe(c) - mov.valor) < 0.01);
    const abertosIguais = iguais.filter((c) => !c.quitado);
    const pool = abertosIguais.length ? abertosIguais : iguais;
    if (pool.length && new Set(pool.map((c) => c.quem)).size === 1) {
      // Mais próximo da data do banco.
      escolha = [pool.slice().sort((a, b) => Math.abs(diasEntre(a.venc, mov.data)) - Math.abs(diasEntre(b.venc, mov.data)))[0]];
    }
    // 2) Soma de 2 ou 3 itens em aberto do mesmo cliente/favorecido (ex.: Igor 767 + 640).
    if (!escolha) {
      const porQuem = new Map<string, Cand[]>();
      for (const c of livres.filter((x) => !x.quitado)) porQuem.set(c.quem, [...(porQuem.get(c.quem) ?? []), c]);
      const achados: Cand[][] = [];
      for (const lista of porQuem.values()) {
        for (let i = 0; i < lista.length; i++) for (let j = i + 1; j < lista.length; j++) {
          if (Math.abs(lista[i].falta + lista[j].falta - mov.valor) < 0.01) achados.push([lista[i], lista[j]]);
          for (let k = j + 1; k < lista.length; k++)
            if (Math.abs(lista[i].falta + lista[j].falta + lista[k].falta - mov.valor) < 0.01) achados.push([lista[i], lista[j], lista[k]]);
        }
      }
      // Mesma pessoa e o grupo mais antigo; se houver dúvida entre pessoas, não arrisca.
      if (achados.length && new Set(achados.map((g) => g[0].quem)).size === 1) escolha = achados[0];
    }
    if (!escolha) continue;

    await classificar(db, userId, mov.id, {
      classificacao: mov.tipo === "C" ? "recebimento" : "pagamento",
      itens: escolha.map((c) => ({ id: c.id, valor: valorDe(c) })),
    }, { automatico: true });
    escolha.forEach((c) => ligados.add(`${c.colecao}:${c.id}`));
    feitos++;
  }
  return feitos;
}
