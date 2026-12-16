import { classificar, lembrarPagador, type Acao } from "@/lib/banco";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// Classifica um ou vários movimentos do banco.
// Corpo: { movIds: number[], acao, regra?: { padrao, tipo? }, pagadorCliente?: { clientId, nome } }
export async function POST(request: Request) {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  const corpo = (await request.json()) as {
    movIds: number[];
    acao: Acao;
    regra?: { padrao: string; tipo?: "C" | "D" | null };
    pagadorCliente?: { clientId: string; nome: string };
  };
  if (!corpo.movIds?.length || !corpo.acao?.classificacao) return Response.json({ erro: "Faltou o que classificar." }, { status: 400 });
  if (corpo.movIds.length > 1 && ["recebimento", "pagamento", "receita_avulsa", "despesa_empresa"].includes(corpo.acao.classificacao)) {
    return Response.json({ erro: "Recebimentos e pagamentos são um por vez." }, { status: 400 });
  }
  const db = supabaseServico();
  try {
    let regraId: number | undefined;
    if (corpo.regra?.padrao?.trim() && ["pessoal", "investimento", "transferencia", "ignorado", "despesa_empresa"].includes(corpo.acao.classificacao)) {
      const { data, error } = await db.from("os_banco_regras").insert({
        user_id: user.id,
        padrao: corpo.regra.padrao.trim().toLowerCase(),
        tipo: corpo.regra.tipo ?? null,
        classificacao: corpo.acao.classificacao,
        categoria: "categoria" in corpo.acao ? corpo.acao.categoria ?? null : null,
      }).select("id").single();
      if (error) throw error;
      regraId = data.id;
    }
    if (corpo.pagadorCliente?.clientId) await lembrarPagador(db, user.id, corpo.pagadorCliente.clientId, corpo.pagadorCliente.nome);
    for (const id of corpo.movIds) await classificar(db, user.id, id, corpo.acao, { regraId });
    return Response.json({ ok: true, classificados: corpo.movIds.length });
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
