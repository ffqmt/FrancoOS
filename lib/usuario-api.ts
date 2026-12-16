import { emailPermitido, supabaseServer } from "@/lib/supabase";

/** Usuário logado no painel (cookie do Supabase), ou null. */
export async function usuarioDoPainel() {
  const supa = await supabaseServer();
  const {
    data: { user },
  } = await supa.auth.getUser();
  return user && emailPermitido(user.email) ? user : null;
}
