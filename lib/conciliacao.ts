import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { aplicarAutomatico } from "@/lib/banco";
import { extratoCompleto, type CredenciaisInter, type PixRecebido, type TransacaoExtrato } from "@/lib/inter";

// Traz os movimentos do Inter (API) para os_banco_movimentos e classifica o que for óbvio (lib/banco.ts).
// O resto fica "a classificar" no painel (Financeiro > Banco).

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

/** Classifica sozinho o que for óbvio (regras, recebimentos e contas a pagar). Ver lib/banco.ts. */
export async function conciliar(db: SupabaseClient, integ: Pick<Integracao, "user_id" | "conta_financeira_id">) {
  return aplicarAutomatico(db, integ.user_id);
}
