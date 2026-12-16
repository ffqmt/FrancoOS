import { conciliar, doPix, gravarMovimentos, type Integracao } from "@/lib/conciliacao";
import type { PixRecebido } from "@/lib/inter";
import { supabaseServico } from "@/lib/supabase";

// O Inter chama esta URL a cada Pix recebido na chave cadastrada (corpo { pix: [...] }).
// Alguns bancos acrescentam "/pix" ao fim da URL, por isso o [[...resto]].
// O token secreto no caminho identifica a integração; sem ele, 404.
export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const db = supabaseServico();
  const { data } = await db.from("os_banco_integracoes").select("*").eq("webhook_token", token).eq("ativo", true).maybeSingle();
  const integ = data as Integracao | null;
  if (!integ) return new Response("Não encontrado", { status: 404 });

  const corpo = (await request.json().catch(() => ({}))) as { pix?: PixRecebido[] };
  const pix = (corpo.pix ?? []).filter((p) => p?.endToEndId && p.valor);
  if (pix.length) {
    await gravarMovimentos(db, pix.map((p) => doPix(integ.user_id, p)));
    await conciliar(db, integ);
  }
  return Response.json({ ok: true, recebidos: pix.length });
}
