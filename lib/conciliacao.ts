import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { extratoCompleto, type CredenciaisInter, type PixRecebido, type TransacaoExtrato } from "@/lib/inter";

// Traz os movimentos do Inter para os_banco_movimentos e dá baixa sozinho nos recebimentos
// (os_registros / fos_transactions) quando não há dúvida:
//  1) o CPF/CNPJ de quem pagou é de um cliente (ou CNPJ dele) e há um recebimento em aberto com o mesmo valor; ou
//  2) só um recebimento em aberto tem aquele valor e o nome de quem pagou bate com o nome do cliente.
// O resto fica "novo" para a Fernanda escolher no painel (Financeiro > Banco).

export type Integracao = {
  user_id: string;
  client_id: string;
  conta_corrente: string | null;
  conta_financeira_id: string | null;
  chave_pix: string | null;
  webhook_token: string;
};

export type Movimento = {
  user_id: string;
  banco: "inter";
  chave: string;
  data: string;
  tipo: "C" | "D";
  valor: number;
  forma: string | null;
  descricao: string | null;
  pagador_nome: string | null;
  pagador_doc: string | null;
  end_to_end_id: string | null;
  dados: unknown;
};

const digitos = (v?: string | null) => (v ?? "").replace(/\D/g, "");
const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const PALAVRAS_VAZIAS = new Set(["ltda", "me", "mei", "eireli", "epp", "sa", "s/a", "ss", "s/s", "de", "da", "do", "das", "dos", "e", "comercio", "servicos", "pix", "recebido", "recebida", "transferencia", "ted", "doc", "credito", "pagamento", "boleto"]);
const palavras = (t?: string | null) =>
  semAcento(t ?? "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((p) => p.length > 2 && !PALAVRAS_VAZIAS.has(p));

export async function carregarIntegracao(db: SupabaseClient, userId?: string) {
  let q = db.from("os_banco_integracoes").select("*").eq("banco", "inter").eq("ativo", true);
  if (userId) q = q.eq("user_id", userId);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []) as Integracao[];
}

export async function credenciais(db: SupabaseClient, integ: Integracao): Promise<CredenciaisInter> {
  const { data, error } = await db.rpc("os_inter_segredos");
  if (error) throw error;
  const s = (data ?? {}) as Record<string, string>;
  if (!s.inter_client_secret || !s.inter_certificado || !s.inter_chave) {
    throw new Error("Faltam segredos do Inter no Vault (inter_client_secret, inter_certificado, inter_chave).");
  }
  return {
    clientId: integ.client_id,
    clientSecret: s.inter_client_secret,
    certificado: s.inter_certificado,
    chave: s.inter_chave,
    contaCorrente: integ.conta_corrente,
  };
}

function doExtrato(userId: string, t: TransacaoExtrato): Movimento {
  const d = t.detalhes ?? {};
  const e2e = d.endToEndId || null;
  const chave = e2e
    ? `pix:${e2e}`
    : t.idTransacao
      ? `ext:${t.idTransacao}`
      : `h:${createHash("sha1").update(JSON.stringify([t.dataTransacao, t.tipoOperacao, t.valor, t.titulo, t.descricao, d])).digest("hex")}`;
  return {
    user_id: userId,
    banco: "inter",
    chave,
    data: (t.dataTransacao || t.dataInclusao || "").slice(0, 10),
    tipo: t.tipoOperacao,
    valor: Math.round(Number(t.valor) * 100) / 100,
    forma: t.tipoTransacao ?? null,
    descricao: [t.titulo, t.descricao].filter(Boolean).join(" - ") || null,
    pagador_nome: d.nomePagador || d.nomeEmpresa || null,
    pagador_doc: digitos(d.cpfCnpjPagador) || null,
    end_to_end_id: e2e,
    dados: t,
  };
}

export function doPix(userId: string, p: PixRecebido): Movimento {
  return {
    user_id: userId,
    banco: "inter",
    chave: `pix:${p.endToEndId}`,
    data: p.horario.slice(0, 10),
    tipo: "C",
    valor: Math.round(Number(p.valor) * 100) / 100,
    forma: "PIX",
    descricao: ["Pix recebido", p.infoPagador].filter(Boolean).join(" - "),
    pagador_nome: p.pagador?.nome ?? null,
    pagador_doc: digitos(p.pagador?.cnpj ?? p.pagador?.cpf) || null,
    end_to_end_id: p.endToEndId,
    dados: p,
  };
}

export async function gravarMovimentos(db: SupabaseClient, movs: Movimento[]) {
  // Se o Pix chegou antes pelo webhook, o extrato não regrava a linha (mesma chave pix:<e2e>).
  for (let i = 0; i < movs.length; i += 500) {
    const { error } = await db
      .from("os_banco_movimentos")
      .upsert(movs.slice(i, i + 500), { onConflict: "user_id,banco,chave", ignoreDuplicates: true });
    if (error) throw error;
  }
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Lê o extrato dos últimos `dias` (máx. 90), grava e concilia. */
export async function sincronizarInter(db: SupabaseClient, integ: Integracao, dias = 7) {
  try {
    const cred = await credenciais(db, integ);
    const fim = new Date();
    const inicio = new Date(fim.getTime() - Math.min(dias, 89) * 86400000);
    const transacoes = await extratoCompleto(cred, iso(inicio), iso(fim));
    const movs = transacoes.map((t) => doExtrato(integ.user_id, t));
    await gravarMovimentos(db, movs);
    const conciliados = await conciliar(db, integ);
    await db
      .from("os_banco_integracoes")
      .update({ ultima_sincronizacao: new Date().toISOString(), ultimo_erro: null })
      .eq("user_id", integ.user_id)
      .eq("banco", "inter");
    return { lidos: movs.length, creditos: movs.filter((m) => m.tipo === "C").length, conciliados };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.from("os_banco_integracoes").update({ ultimo_erro: msg.slice(0, 500) }).eq("user_id", integ.user_id).eq("banco", "inter");
    throw e;
  }
}

type Registro = { colecao: string; id: string; dados: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
type BaixaLinha = { valor: number };

/** Dá baixa automática nos créditos "novos" que têm um recebimento óbvio. Devolve quantos conciliou. */
export async function conciliar(db: SupabaseClient, integ: Pick<Integracao, "user_id" | "conta_financeira_id">) {
  const { data: novos, error: e1 } = await db
    .from("os_banco_movimentos")
    .select("id, data, valor, forma, pagador_nome, pagador_doc, descricao")
    .eq("user_id", integ.user_id)
    .eq("tipo", "C")
    .eq("situacao", "novo")
    .order("data");
  if (e1) throw e1;
  if (!novos?.length) return 0;

  const { data: regs, error: e2 } = await db
    .from("os_registros")
    .select("colecao, id, dados")
    .eq("user_id", integ.user_id)
    .in("colecao", ["fos_transactions", "fos_clients", "fos_companies"])
    .neq("id", "__colecao");
  if (e2) throw e2;
  const linhas = (regs ?? []) as Registro[];

  // CPF/CNPJ -> clientes; e palavras do nome de cada cliente.
  const clientesDoDoc = new Map<string, Set<string>>();
  const nomes = new Map<string, Set<string>>();
  const ligar = (doc: string, cliente: string) => {
    if (doc.length < 11) return;
    if (!clientesDoDoc.has(doc)) clientesDoDoc.set(doc, new Set());
    clientesDoDoc.get(doc)!.add(cliente);
  };
  for (const l of linhas) {
    if (l.colecao === "fos_clients") {
      ligar(digitos(l.dados.cnpj), l.id);
      nomes.set(l.id, new Set([...palavras(l.dados.name), ...palavras(l.dados.corporateName)]));
    } else if (l.colecao === "fos_companies" && l.dados.clientId) {
      ligar(digitos(l.dados.cnpj), l.dados.clientId);
      const s = nomes.get(l.dados.clientId) ?? new Set<string>();
      [...palavras(l.dados.corporateName), ...palavras(l.dados.tradeName)].forEach((p) => s.add(p));
      nomes.set(l.dados.clientId, s);
    }
  }

  const restante = (d: Registro["dados"]) =>
    Math.round((Number(d.amount) - ((d.baixas ?? []) as BaixaLinha[]).reduce((s, b) => s + Number(b.valor), 0)) * 100) / 100;
  const abertos = linhas
    .filter((l) => l.colecao === "fos_transactions" && l.dados.type === "income" && l.dados.status !== "paid")
    .map((l) => ({ ...l, falta: restante(l.dados) }))
    .filter((l) => l.falta > 0.005)
    .sort((a, b) => String(a.dados.dueDate).localeCompare(String(b.dados.dueDate)));

  const usados = new Set<string>();
  let feitos = 0;
  for (const m of novos) {
    const valor = Number(m.valor);
    const mesmoValor = abertos.filter((t) => !usados.has(t.id) && Math.abs(t.falta - valor) < 0.01);
    if (!mesmoValor.length) continue;

    let escolhido: (typeof abertos)[number] | undefined;
    const doDoc = m.pagador_doc ? clientesDoDoc.get(m.pagador_doc) : undefined;
    if (doDoc?.size) {
      escolhido = mesmoValor.find((t) => doDoc.has(t.dados.clientId));
    } else if (m.pagador_nome) {
      const pag = new Set(palavras(m.pagador_nome));
      const batem = mesmoValor.filter((t) => [...(nomes.get(t.dados.clientId) ?? [])].some((p) => pag.has(p)));
      const clientes = new Set(batem.map((t) => t.dados.clientId));
      if (clientes.size === 1) escolhido = batem[0];
    }
    if (!escolhido) continue;

    const baixaId = `bx_inter_${m.id}`;
    const forma = m.forma === "PIX" ? "Pix" : m.forma?.includes("BOLETO") ? "Boleto" : m.forma ? "Transferência" : "Inter";
    const baixa = {
      id: baixaId,
      data: m.data,
      valor: valor,
      contaId: integ.conta_financeira_id || undefined,
      forma,
      observacao: `Banco Inter: ${m.pagador_nome ?? m.descricao ?? ""}`.trim(),
      registradaEm: new Date().toISOString(),
    };
    const d = escolhido.dados;
    const baixas = [...(d.baixas ?? []), baixa];
    const quitado = escolhido.falta - valor <= 0.005;
    const novo = {
      ...d,
      baixas,
      status: quitado ? "paid" : d.status,
      paymentDate: quitado ? m.data : d.paymentDate,
      financialAccountId: integ.conta_financeira_id || d.financialAccountId,
    };
    const { error: e3 } = await db
      .from("os_registros")
      .update({ dados: novo, atualizado_em: new Date().toISOString() })
      .eq("user_id", integ.user_id)
      .eq("colecao", "fos_transactions")
      .eq("id", escolhido.id);
    if (e3) throw e3;
    await db
      .from("os_banco_movimentos")
      .update({ situacao: "conciliado", transacao_id: escolhido.id, baixa_id: baixaId, conciliado_automatico: true, conciliado_em: new Date().toISOString() })
      .eq("id", m.id);
    usados.add(escolhido.id);
    feitos++;
  }
  return feitos;
}
