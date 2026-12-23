#!/usr/bin/env node
/**
 * discriminar-turno.mjs — discriminador mecânico do estado de um turno (DEM-NEX-DEB-33).
 *
 * POR QUE ISTO EXISTE
 *   Em 2026-10-22 o coordenador abortou 12 turnos usando "completedAt=null +
 *   idade>20min + busy" como sinal de travamento. Três turnos tinham a tool
 *   `question` PENDENTE esperando resposta do humano — o abort converteu em
 *   MessageAbortedError e matou o seletor. O sinal de travamento não distingue
 *   "laço" de "espera por humano". Regra do operador: sessão parada NÃO é
 *   alvo de abort; abort é exceção em três casos apenas.
 *
 * CONTRATO DE ENTRADA (pinado no storage local do OpenCode, 2026-10-23)
 *   {
 *     parada?: { suspeita: boolean }        // suspeita de travamento (caller)
 *     messages: [
 *       {
 *         role: "assistant" | "user",
 *         parts: [                          // PARTS NO TOPO da mensagem — nunca
 *           { type: "text", text: "..." },  // dentro de `info`; se não estiver no
 *           {                               // topo, o dado é insuficiente — ver
 *             type: "tool",                 // `dados_insuficientes` abaixo.
 *             tool: "question",
 *             state: { status: "pending" | "running" | "completed" | "error", ... }
 *           },
 *         ],
 *       },
 *       ...
 *     ],
 *   }
 *
 * MATRIZ DE DECISÃO (≡ regra do operador)
 *   espera_humana        tool `question` com `state.status` pending/error na
 *                        ÚLTIMA mensagem assistant → NUNCA abortar, qualquer
 *                        que seja a idade. Espera por humano não é travamento.
 *   em_progresso         sem suspeita de parada → nada a fazer.
 *   dados_insuficientes  `parts` ausente do topo da última mensagem assistant →
 *                        re-ler a mensagem; nunca abortar com dado faltando.
 *   loop                 texto idêntico repetido na ÚLTIMA mensagem assistant
 *                        (mesma frase ≥3×) ou nas últimas 3 mensagens
 *                        assistant intercaladas → abort AUTORIZADO.
 *   falha_tecnica        ≥2 partes tool com `state.status` "error" na última
 *                        mensagem assistant → abort AUTORIZADO.
 *   parado               stalled sem question, sem loop, sem falha → orientar
 *                        OU mandar handoff; NUNCA abortar.
 *
 * USO CLI
 *   node scripts/discriminar-turno.mjs <messages.json | ->   # lê o JSON do arquivo ou stdin
 *
 * Regra de ouro: dúvida não autoriza abort. Só loop e falha técnica autorizam.
 */
import { readFileSync } from "node:fs";

export function discriminarTurno(entrada) {
  const msgs = Array.isArray(entrada?.messages) ? entrada.messages : [];
  const parada = entrada?.parada?.suspeita === true;
  const evidencia = [];

  const assistants = msgs.filter((m) => m && m.role === "assistant");
  const ultima = assistants[assistants.length - 1];

  if (!ultima)
    return {
      decisao: parada ? "dados_insuficientes" : "em_progresso",
      abortAutorizado: false,
      parada,
      evidencia: ["nenhuma mensagem assistant"],
    };

  // Contrato: parts NO TOPO. parts dentro de info é o defeito do incidente
  // (o diagnóstico lia info.parts, sempre vazio, e declarava inconclusivo).
  if (!Array.isArray(ultima.parts)) {
    const temArmadilha = ultima?.info && Array.isArray(ultima.info.parts);
    evidencia.push(
      temArmadilha
        ? "armadilha do incidente: parts está dentro de info, não no topo da mensagem"
        : "última mensagem assistant sem parts no topo"
    );
    return { decisao: "dados_insuficientes", abortAutorizado: false, parada, evidencia };
  }

  // Espera humana: question pendente/com-erro na última assistant — vale
  // independentemente de suspeita de parada, de idade ou de sessionStatus.
  const questionPendente = ultima.parts.find(
    (p) =>
      p?.type === "tool" &&
      p?.tool === "question" &&
      p?.state &&
      (p.state.status === "pending" || p.state.status === "error")
  );
  if (questionPendente) {
    evidencia.push(
      `tool question com state.status "${questionPendente.state.status}" na última mensagem assistant`
    );
    return {
      decisao: "espera_humana",
      abortAutorizado: false,
      parada,
      question: { tool: "question", status: questionPendente.state.status },
      evidencia,
    };
  }

  if (!parada) return { decisao: "em_progresso", abortAutorizado: false, parada, evidencia };

  // Loop: mesma frase ≥3× na mesma mensagem (o incidente descreveu isso).
  const textoUltima = ultima.parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => normalizar(p.text))
    .filter(Boolean)
    .join("\n");

  if (fraseRepetida(textoUltima)) {
    evidencia.push("mesma frase repetida ≥3× na última mensagem assistant");
    return { decisao: "loop", abortAutorizado: true, parada, evidencia };
  }

  // Loop entre mensagens: últimas 3 assistant com o MESMO texto normalizado.
  const ultimas3 = assistants
    .slice(-3)
    .map((m) => {
      if (!Array.isArray(m.parts)) return null;
      return m.parts
        .filter((p) => p?.type === "text" && typeof p.text === "string")
        .map((p) => normalizar(p.text))
        .filter(Boolean)
        .join("\n");
    })
    .filter(Boolean);

  if (
    ultimas3.length >= 3 &&
    ultimas3[0] === ultimas3[1] &&
    ultimas3[1] === ultimas3[2]
  ) {
    evidencia.push("3 mensagens assistant consecutivas com texto idêntico");
    return { decisao: "loop", abortAutorizado: true, parada, evidencia };
  }

  // Falha técnica: ≥2 tools em erro na última assistant (tool quebrada em série).
  const toolsEmErro = ultima.parts.filter(
    (p) => p?.type === "tool" && p?.state?.status === "error"
  );
  if (toolsEmErro.length >= 2) {
    evidencia.push(`${toolsEmErro.length} partes tool com state.status "error" na última mensagem assistant`);
    return { decisao: "falha_tecnica", abortAutorizado: true, parada, evidencia };
  }

  // Parado sem sinais: orientar ou handoff — nunca abortar.
  evidencia.push("parada sem question pendente, sem loop, sem falha em série");
  return { decisao: "parado", abortAutorizado: false, parada, evidencia };
}

function normalizar(texto) {
  return texto.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Mesma frase (≥ 24 chars após normalizar) repetida ≥3 vezes no mesmo texto. */
function fraseRepetida(texto) {
  if (!texto || texto.length < 24) return false;
  const frases = texto.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);
  const contagem = new Map();
  for (const f of frases) {
    if (f.length < 24) continue;
    contagem.set(f, (contagem.get(f) || 0) + 1);
  }
  for (const n of contagem.values()) if (n >= 3) return true;
  return false;
}

// CLI: lê JSON de arquivo ou stdin, imprime a classificação.
if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    try {
      const src = process.argv[2];
      const raw =
        src && src !== "-"
          ? readFileSync(src, "utf8")
          : await new Promise((resolve, reject) => {
              const chunks = [];
              process.stdin.on("data", (c) => chunks.push(c));
              process.stdin.on("end", () => resolve(chunks.join("")));
              process.stdin.on("error", reject);
            });
      console.log(JSON.stringify(discriminarTurno(JSON.parse(raw)), null, 2));
    } catch (e) {
      console.error(`uso: node scripts/discriminar-turno.mjs <file.json | - : ${e.message}`);
      process.exit(2);
    }
  })();
}
