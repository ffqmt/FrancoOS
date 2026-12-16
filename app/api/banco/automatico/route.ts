import { aplicarAutomatico } from "@/lib/banco";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// Roda de novo as regras e o casamento com recebimentos/contas a pagar nos movimentos "a classificar".
export async function POST() {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  try {
    return Response.json({ classificados: await aplicarAutomatico(supabaseServico(), user.id) });
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
