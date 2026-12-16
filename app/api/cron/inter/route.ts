import { carregarIntegracao, sincronizarInter } from "@/lib/conciliacao";
import { supabaseServico } from "@/lib/supabase";

// Roda todo dia (vercel.json): relê o extrato do Inter dos últimos 7 dias e dá baixa no que bater.
// O Pix chega na hora pelo webhook; isto pega boletos, TED e qualquer Pix que o webhook tenha perdido.
export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Não autorizado", { status: 401 });
  }
  const db = supabaseServico();
  const resultado: Record<string, unknown>[] = [];
  for (const integ of await carregarIntegracao(db)) {
    try {
      resultado.push({ user: integ.user_id, ...(await sincronizarInter(db, integ, 7)) });
    } catch (e) {
      resultado.push({ user: integ.user_id, erro: e instanceof Error ? e.message : String(e) });
    }
  }
  return Response.json({ resultado });
}
