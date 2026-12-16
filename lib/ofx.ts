// Lê um extrato OFX (SGML ou XML), como o que o app do Inter e outros bancos exportam.

export type LinhaOfx = {
  fitid: string;
  data: string; // AAAA-MM-DD
  valor: number; // positivo = entrada
  tipo: string; // TRNTYPE (CREDIT, DEBIT, PIX...)
  nome: string;
  memo: string;
};

function campo(bloco: string, tag: string) {
  const m = bloco.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"));
  return m ? m[1].trim() : "";
}

export function lerOfx(texto: string): LinhaOfx[] {
  const linhas: LinhaOfx[] = [];
  const blocos = texto.split(/<STMTTRN>/i).slice(1);
  for (const b of blocos) {
    const bloco = b.split(/<\/STMTTRN>/i)[0];
    const dt = campo(bloco, "DTPOSTED");
    const valor = Number(campo(bloco, "TRNAMT").replace(",", "."));
    if (!/^\d{8}/.test(dt) || !Number.isFinite(valor)) continue;
    linhas.push({
      fitid: campo(bloco, "FITID"),
      data: `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`,
      valor: Math.round(valor * 100) / 100,
      tipo: campo(bloco, "TRNTYPE"),
      nome: campo(bloco, "NAME"),
      memo: campo(bloco, "MEMO"),
    });
  }
  return linhas;
}

/** CPF/CNPJ que alguns bancos põem no histórico (formatado ou só dígitos). */
export function documentoNoTexto(t: string) {
  const m = t.match(/\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}/);
  return m ? m[0].replace(/\D/g, "") : null;
}
