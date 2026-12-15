import { carregarIntegracao, credenciais } from "@/lib/conciliacao";
import { cadastrarWebhookPix, consultarWebhookPix } from "@/lib/inter";
import { supabaseServico } from "@/lib/supabase";
import { usuarioDoPainel } from "@/lib/usuario-api";

// Cadastra no Inter a URL que recebe os Pix na hora (chave em os_banco_integracoes.chave_pix).
export async function POST(request: Request) {
  const user = await usuarioDoPainel();
  if (!user) return Response.json({ erro: "Entre no painel de novo." }, { status: 401 });
  const db = supabaseServico();
  const [integ] = await carregarIntegracao(db, user.id);
  if (!integ?.chave_pix) return Response.json({ erro: "Falta a chave Pix da integração." }, { status: 400 });
  const base = process.env.APP_URL || `https://${request.headers.get("host")}`;
  const url = `${base.replace(/\/$/, "")}/api/inter/webhook/${integ.webhook_token}`;
  try {
    const cred = await credenciais(db, integ);
    await cadastrarWebhookPix(cred, integ.chave_pix, url);
    return Response.json({ ok: true, cadastrado: await consultarWebhookPix(cred, integ.chave_pix) });
  } catch (e) {
    return Response.json({ erro: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
