---
name: mcp-atuacao
description: Single contract for MCP servers that actuate real devices (lights, locks, HVAC, gates). Caller identity, declared scope, read-back verification, type validation, audit log, refusal codes.
when_to_use: "When building or calling MCP tools that write to real hardware (smart home, Tuya, Zigbee, relays). When the user mentions set_power, physical actuation, smart device control, or when implementing actuation servers beside mcp-builder."
allowed-tools: Read, Write, Edit, Glob, Grep
---

# MCP Atuação (dispositivos reais)

> Um write que não lê de volta é opinião. Relatar sucesso só pelo `ok` do driver é como apagar uma luz que nunca mudou.

## Por que existe

**DEM-ZEN-DEB-55 (nov/2026):** em teste, sessões acionaram luzes reais sem lease, sem cartão no quadro e sem o dono no loop. O MCP devolveu `ok` em `set_power` quando o valor chegou como string (`"true"` em vez de boolean): o driver aceitou, nada mudou no dispositivo, o agente reportou sucesso. Conhecimento `agent_generated` com confidence 0,6 justificou o write.

**Caso motivador (Tuya):** brilho confundido com datapoint de countdown (dp 26). O write parecia correto no schema; o estado físico era outro. Só read-back expõe isso.

Esta skill é o contrato único para servidores MCP de atuação. Para transporte e desenho genérico de tools, use `mcp-builder`; para **efeito no mundo físico**, tudo abaixo é obrigatório.

---

## 1. Identidade do caller (todo write)

Cada chamada de escrita deve receber e persistir identidade resolvida:

| Campo | Obrigatório | Uso |
| --- | --- | --- |
| `caller_agent` | sim | agente ou papel ZenKit |
| `caller_session` | sim | id de sessão |
| `caller_client` | sim | `session_client_id` / ref do runtime |

Se o transporte não permitir inferir os três, a tool **recusa** com `NO_CALLER_IDENTITY`. Não executar write anônimo em dispositivo real.

---

## 2. Escopo declarado (por chamada)

Além dos parâmetros do dispositivo, o input do write inclui:

| Campo | Descrição |
| --- | --- |
| `device_id` | id estável no backend |
| `room` | cômodo ou zona humana |
| `intended_state` | o que o humano pediu, em texto curto |

Ausência de escopo explícito → `SCOPE_NOT_DECLARED`.

O agente no ZenKit também declara o mesmo escopo no lease e no cartão do quadro antes do write (ver ZENKIT §10.2.2).

---

## 3. Resposta padrão do write (sempre com read-back)

O retorno do write **nunca** é só `ok`. Fluxo obrigatório:

1. Validar tipos e faixa (ver §4).
2. Enviar comando ao dispositivo.
3. **Ler de volta** o estado relevante (poll ou get_status).
4. Comparar com o pedido.

```json
{
  "requested": { "power": true, "brightness": 80 },
  "actual": { "power": true, "brightness": 80 },
  "verified": true
}
```

| Campo | Significado |
| --- | --- |
| `requested` | valor normalizado que o servidor tentou aplicar |
| `actual` | valor lido do dispositivo após o write |
| `verified` | `true` só se `actual` equivale ao `requested` dentro da tolerância documentada |

Se `verified` é `false` → código `READBACK_MISMATCH` (pode incluir HTTP/MCP error junto). O agente **não** pode reportar sucesso ao humano.

Conhecimento da memória compartilhada com confidence &lt; 0,8 ou `agent_generated` sem confirmação humana → `LOW_CONFIDENCE_SOURCE` (recusa antes do write).

---

## 4. Validação de tipos

| Regra | Exemplo |
| --- | --- |
| Boolean estrito | Rejeitar `"true"`, `"1"`, `1` onde o schema pede `boolean` |
| Numérico em faixa | Brilho 0–100; rejeitar 101 ou string numérica se o driver for permissivo |
| Enum / dp conhecido | Mapear datapoint para semântica (não tratar dp de countdown como brilho) |

Falha de validação → erro antes de tocar o hardware (não confundir com `READBACK_MISMATCH`).

---

## 5. Audit log (campos mínimos)

Cada write gera uma linha estruturada (arquivo, DB ou observability):

| Campo | Tipo |
| --- | --- |
| `ts` | ISO 8601 |
| `caller` | objeto `{ agent, session, client }` |
| `device` | id |
| `room` | string |
| `requested` | objeto |
| `actual` | objeto |
| `verified` | boolean |
| `latency_ms` | número |
| `ip` | origem da conexão MCP, se remoto |

Sem PII extra no log. IP só para auditoria de atuação remota.

---

## 6. Códigos de recusa

| Código | Quando |
| --- | --- |
| `NO_CALLER_IDENTITY` | Caller incompleto ou não autenticável |
| `SCOPE_NOT_DECLARED` | Falta `room` / `intended_state` / `device_id` |
| `READBACK_MISMATCH` | Write executou mas `actual` ≠ `requested` |
| `LOW_CONFIDENCE_SOURCE` | Fonte de decisão abaixo do limiar ou só agent_generated sem humano |

---

## 7. Checklist (servidor + agente)

**Servidor MCP**

- [ ] Write exige `caller_*` + escopo declarado
- [ ] Boolean e ranges validados antes do driver
- [ ] Read-back após todo write que altera estado
- [ ] Retorno `{ requested, actual, verified }`
- [ ] Audit log com os campos §5
- [ ] Recusas usam códigos §6

**Agente consumidor**

- [ ] Lease + cartão no quadro para o dispositivo/cômodo
- [ ] Não confiar em `ok` isolado do vendor
- [ ] Reportar ao humano só com `verified: true` e `actual` citado
- [ ] Não atuar com confidence &lt; 0,8 sem confirmação
- [ ] Fork de atuação física (ZENKIT §10.2): dono no loop

---

## 8. Exemplo: tool `set_power` com read-back

### TypeScript (esboço)

```typescript
type ActuationResult = {
  requested: { power: boolean };
  actual: { power: boolean };
  verified: boolean;
};

function parsePower(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  throw new Error("TYPE_INVALID: power must be boolean");
}

export async function setPower(input: {
  device_id: string;
  room: string;
  intended_state: string;
  power: unknown;
  caller_agent: string;
  caller_session: string;
  caller_client: string;
}): Promise<ActuationResult> {
  if (!input.caller_agent || !input.caller_session || !input.caller_client) {
    throw Object.assign(new Error("NO_CALLER_IDENTITY"), { code: "NO_CALLER_IDENTITY" });
  }
  if (!input.room?.trim() || !input.intended_state?.trim()) {
    throw Object.assign(new Error("SCOPE_NOT_DECLARED"), { code: "SCOPE_NOT_DECLARED" });
  }
  const power = parsePower(input.power);
  const requested = { power };
  await deviceDriver.setPower(input.device_id, power);
  const raw = await deviceDriver.getPower(input.device_id);
  const actual = { power: parsePower(raw) };
  const verified = actual.power === requested.power;
  auditLog({ /* ts, caller, device, room, requested, actual, verified, latency_ms, ip */ });
  if (!verified) {
    throw Object.assign(new Error("READBACK_MISMATCH"), { code: "READBACK_MISMATCH", requested, actual });
  }
  return { requested, actual, verified };
}
```

### Python (esboço)

```python
from dataclasses import dataclass
from typing import Any

@dataclass
class ActuationResult:
    requested: dict[str, Any]
    actual: dict[str, Any]
    verified: bool

def parse_power(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    raise ValueError("TYPE_INVALID: power must be boolean")

def set_power(
    *,
    device_id: str,
    room: str,
    intended_state: str,
    power: Any,
    caller_agent: str,
    caller_session: str,
    caller_client: str,
) -> ActuationResult:
    if not all([caller_agent, caller_session, caller_client]):
        raise RuntimeError("NO_CALLER_IDENTITY")
    if not room.strip() or not intended_state.strip():
        raise RuntimeError("SCOPE_NOT_DECLARED")
    requested_power = parse_power(power)
    requested = {"power": requested_power}
    driver.set_power(device_id, requested_power)
    actual = {"power": parse_power(driver.get_power(device_id))}
    verified = actual == requested
    audit_log(...)  # ts, caller, device, room, requested, actual, verified, latency_ms, ip
    if not verified:
        raise RuntimeError("READBACK_MISMATCH")
    return ActuationResult(requested=requested, actual=actual, verified=verified)
```

---

## 9. Integração

- **Agente:** `backend-specialist` + esta skill ao implementar ou revisar MCP de casa/dispositivos.
- **Bundle:** `agent-building` (junto de `mcp-builder`).
- **Roteamento:** `intelligent-routing` (intenção de atuação física / smart home).