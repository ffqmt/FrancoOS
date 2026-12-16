import { createHash } from "node:crypto";
import { conciliar, gravarMovimentos, type Movimento } from "@/lib/conciliacao";
import { documentoNoTexto, lerOfx } from "@/lib/ofx";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// "Pix recebido" no NAME é genérico: o nome vem no MEMO, depois de "Cp :<ispb>-".
function quemPagou(nome: string, memo: string) {
  const generico = !nome || /^(pix|ted|doc|boleto|transfer|cr[eé]dito|dep[oó]sito)/i.test(nome);
  if (!generico) return nome;
  const m = memo.match(/Cp\s*:\s*\d+-(.+)$/i);
  return (m ? m[1] : memo).trim() || null;
}

// Importa o extrato OFX baixado no app do banco (Inter MEI não tem API) e concilia como o resto.
// Reimportar o mesmo período não duplica: a chave é o FITID do banco.
export async function POST(request: Request) {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  const texto = await request.text();
  if (texto.length > 5_000_000) return Response.json({ erro: "Arquivo grande demais." }, { status: 413 });
  const linhas = lerOfx(texto);
  if (!linhas.length) return Response.json({ erro: "Não achei lançamentos. O arquivo é um OFX?" }, { status: 400 });

  const movs: Movimento[] = linhas.map((l) => {
    const historico = [l.nome, l.memo].filter(Boolean).join(" - ");
    return {
      user_id: user.id,
      banco: "inter",
      chave: `ofx:${l.fitid || createHash("sha1").update(JSON.stringify(l)).digest("hex")}`,
      data: l.data,
      tipo: l.valor >= 0 ? "C" : "D",
      valor: Math.abs(l.valor),
      forma: /pix/i.test(historico) ? "PIX" : /boleto/i.test(historico) ? "BOLETO" : l.tipo || null,
      descricao: historico || null,
      pagador_nome: quemPagou(l.nome, l.memo),
      pagador_doc: documentoNoTexto(historico),
      end_to_end_id: null,
      dados: l,
    };
  });

  const db = supabaseServico();
  await gravarMovimentos(db, movs);
  const { data: integ } = await db.from("os_banco_integracoes").select("conta_financeira_id").eq("user_id", user.id).maybeSingle();
  const conciliados = await conciliar(db, { user_id: user.id, conta_financeira_id: integ?.conta_financeira_id ?? null });
  const creditos = movs.filter((m) => m.tipo === "C");
  return Response.json({
    lidos: movs.length,
    creditos: creditos.length,
    periodo: [movs.map((m) => m.data).sort()[0], movs.map((m) => m.data).sort().at(-1)],
    conciliados,
  });
}
