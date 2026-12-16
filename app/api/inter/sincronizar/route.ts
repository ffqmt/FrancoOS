import { carregarIntegracao, sincronizarInter } from "@/lib/conciliacao";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// Botão "Sincronizar agora" do Financeiro > Banco. Corpo opcional: { dias: 1..89 }.
export async function POST(request: Request) {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  const corpo = (await request.json().catch(() => ({}))) as { dias?: number };
  const dias = Math.max(1, Math.min(89, Number(corpo.dias) || 30));
  const db = supabaseServico();
  const [integ] = await carregarIntegracao(db, user.id);
  if (!integ) return Response.json({ erro: "O Banco Inter ainda não foi ligado." }, { status: 404 });
  try {
    return Response.json(await sincronizarInter(db, integ, dias));
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
