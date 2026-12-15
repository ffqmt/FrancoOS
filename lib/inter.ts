import https from "node:https";

// Cliente da API do Banco Inter (cdpj.partners.bancointer.com.br).
// Toda chamada usa mTLS com o certificado da integração criada no Internet Banking PJ
// (Soluções para sua empresa > Nova Integração). O token vale 1 hora e é guardado em memória.

const HOST = "cdpj.partners.bancointer.com.br";
const ESCOPOS = "extrato.read pix.read webhook.read webhook.write";

export type CredenciaisInter = {
  clientId: string;
  clientSecret: string;
  certificado: string; // PEM do .crt
  chave: string; // PEM do .key
  contaCorrente?: string | null;
};

type Resposta = { status: number; corpo: string };

function pedir(cred: CredenciaisInter, metodo: string, caminho: string, cabecalhos: Record<string, string>, corpo?: string) {
  return new Promise<Resposta>((resolver, rejeitar) => {
    const req = https.request(
      {
        host: HOST,
        path: caminho,
        method: metodo,
        cert: cred.certificado,
        key: cred.chave,
        headers: { ...cabecalhos, ...(corpo ? { "Content-Length": Buffer.byteLength(corpo).toString() } : {}) },
        timeout: 20000,
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on("data", (p) => partes.push(p));
        res.on("end", () => resolver({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes).toString("utf8") }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("Inter não respondeu em 20 s")));
    req.on("error", rejeitar);
    if (corpo) req.write(corpo);
    req.end();
  });
}

const tokens = new Map<string, { valor: string; expira: number }>();

async function token(cred: CredenciaisInter) {
  const guardado = tokens.get(cred.clientId);
  if (guardado && guardado.expira > Date.now() + 60_000) return guardado.valor;
  const corpo = new URLSearchParams({
    client_id: cred.clientId,
    client_secret: cred.clientSecret,
    grant_type: "client_credentials",
    scope: ESCOPOS,
  }).toString();
  const r = await pedir(cred, "POST", "/oauth/v2/token", { "Content-Type": "application/x-www-form-urlencoded" }, corpo);
  if (r.status !== 200) throw new Error(`Inter recusou o token (${r.status}): ${r.corpo.slice(0, 300)}`);
  const j = JSON.parse(r.corpo) as { access_token: string; expires_in?: number };
  tokens.set(cred.clientId, { valor: j.access_token, expira: Date.now() + (j.expires_in ?? 3600) * 1000 });
  return j.access_token;
}

async function api<T>(cred: CredenciaisInter, metodo: string, caminho: string, corpo?: unknown): Promise<T> {
  const cab: Record<string, string> = { Authorization: `Bearer ${await token(cred)}` };
  if (cred.contaCorrente) cab["x-conta-corrente"] = cred.contaCorrente;
  if (corpo !== undefined) cab["Content-Type"] = "application/json";
  const r = await pedir(cred, metodo, caminho, cab, corpo === undefined ? undefined : JSON.stringify(corpo));
  if (r.status < 200 || r.status >= 300) throw new Error(`Inter ${metodo} ${caminho.split("?")[0]} (${r.status}): ${r.corpo.slice(0, 300)}`);
  return (r.corpo ? JSON.parse(r.corpo) : {}) as T;
}

// --- Extrato completo (enriquecido): traz pagador, documento e endToEndId do Pix ---

export type TransacaoExtrato = {
  idTransacao?: string;
  dataInclusao?: string;
  dataTransacao: string;
  tipoTransacao?: string;
  tipoOperacao: "C" | "D";
  valor: string | number;
  titulo?: string;
  descricao?: string;
  detalhes?: Record<string, string | undefined>;
};

/** Período de no máximo 90 dias (limite do Inter). Datas em AAAA-MM-DD. */
export async function extratoCompleto(cred: CredenciaisInter, inicio: string, fim: string) {
  const todas: TransacaoExtrato[] = [];
  for (let pagina = 0; pagina < 50; pagina++) {
    const q = new URLSearchParams({ dataInicio: inicio, dataFim: fim, pagina: String(pagina), tamanhoPagina: "1000" });
    const r = await api<{ totalPaginas?: number; transacoes?: TransacaoExtrato[] }>(cred, "GET", `/banking/v2/extrato/completo?${q}`);
    todas.push(...(r.transacoes ?? []));
    if (!r.totalPaginas || pagina + 1 >= r.totalPaginas) break;
  }
  return todas;
}

export async function saldo(cred: CredenciaisInter) {
  return api<{ disponivel: number; bloqueadoCheque?: number; limite?: number }>(cred, "GET", "/banking/v2/saldo");
}

// --- Pix ---

export type PixRecebido = {
  endToEndId: string;
  txid?: string;
  valor: string;
  horario: string;
  infoPagador?: string;
  pagador?: { cpf?: string; cnpj?: string; nome?: string };
};

/** Cadastra (ou troca) a URL que o Inter chama a cada Pix recebido na chave. */
export async function cadastrarWebhookPix(cred: CredenciaisInter, chavePix: string, url: string) {
  return api<unknown>(cred, "PUT", `/pix/v2/webhook/${encodeURIComponent(chavePix)}`, { webhookUrl: url });
}

export async function consultarWebhookPix(cred: CredenciaisInter, chavePix: string) {
  return api<{ webhookUrl?: string; chave?: string; criacao?: string }>(cred, "GET", `/pix/v2/webhook/${encodeURIComponent(chavePix)}`);
}
