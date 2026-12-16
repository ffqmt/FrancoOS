import { desfazer } from "@/lib/banco";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// Volta movimentos para "a classificar" (tira as baixas que deram e apaga o que criaram).
export async function POST(request: Request) {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  const { movIds } = (await request.json()) as { movIds: number[] };
  const db = supabaseServico();
  try {
    for (const id of movIds ?? []) await desfazer(db, user.id, id);
    return Response.json({ ok: true });
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
