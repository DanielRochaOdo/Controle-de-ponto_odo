# Gateway n8n para a API Flash

## Objetivo

Todas as chamadas para a API Flash devem sair pelo n8n hospedado na rede da empresa.

O egress da rede deve usar o IPv4 público estático homologado pela Flash.

A Vercel e o GitHub Actions não devem armazenar nem enviar a chave homologada da Flash.

## Fluxo

```text
Vercel / GitHub Actions
        |
        | HTTPS + Bearer FLASH_GATEWAY_TOKEN
        v
      n8n
        |
        | x-flash-auth: CHAVE_HOMOLOGADA
        v
   API Flash
        |
        v
egress pelo IP público fixo da empresa
```

## Variáveis no Sistema de Ponto

Configure em Vercel e GitHub Actions:

```text
FLASH_GATEWAY_URL=https://SEU_N8N/webhook/flash-api-gateway
FLASH_GATEWAY_TOKEN=<token exclusivo entre o sistema e o n8n>
```

A variável `FLASH_API_KEY` fica apenas como compatibilidade temporária para desenvolvimento ou rollback.

Depois da validação do gateway, remova `FLASH_API_KEY` da Vercel e das Secrets do GitHub.

## Credenciais no n8n

Crie duas credenciais separadas.

### 1. Autenticação do Sistema de Ponto

Use autenticação de cabeçalho no Webhook.

Cabeçalho:

```text
Authorization
```

Valor:

```text
Bearer <mesmo valor de FLASH_GATEWAY_TOKEN>
```

Use um token aleatório longo e exclusivo.

### 2. Autenticação da Flash

No node HTTP Request, use uma credencial de cabeçalho.

Cabeçalho:

```text
x-flash-auth
```

Valor:

```text
<nova chave homologada da Flash>
```

Não coloque a chave Flash em node Code, URL, query string ou resposta do webhook.

## Workflow do n8n

### Node 1 - Webhook

- Método: `POST`
- Path: `flash-api-gateway`
- Autenticação: Header Auth
- Response mode: usar node Respond to Webhook

O sistema envia:

```json
{
  "target": "core",
  "path": "employees",
  "query": {
    "page": "1",
    "limit": "100",
    "companyId": "..."
  }
}
```

`target` aceita somente:

- `core`
- `attendance`

### Node 2 - Code

Use o código abaixo para impedir que o webhook vire um proxy HTTP genérico.

```javascript
const body = $json.body ?? {};

const bases = {
  core: 'https://api.flashapp.services/core/v1/',
  attendance: 'https://api.flashapp.services/time-and-attendance/v1/',
};

const target = String(body.target || '');
const baseUrl = bases[target];
if (!baseUrl) {
  throw new Error('Target Flash inválido.');
}

const path = String(body.path || '').replace(/^\\/+/, '');
if (!path || !/^[A-Za-z0-9/_-]+$/.test(path)) {
  throw new Error('Path Flash inválido.');
}

const query = body.query && typeof body.query === 'object' && !Array.isArray(body.query)
  ? body.query
  : {};

const url = new URL(path, baseUrl);
for (const [key, value] of Object.entries(query)) {
  if (value === undefined || value === null || value === '') continue;
  url.searchParams.set(key, String(value));
}

return [{ json: { url: url.toString() } }];
```

### Node 3 - HTTP Request

- Método: `GET`
- URL: `={{ $json.url }}`
- Autenticação: credencial de Header Auth da Flash
- Cabeçalho Flash: `x-flash-auth`
- Resposta: JSON
- Habilite a opção para incluir status HTTP na saída.
- Configure o node para não interromper o workflow em respostas HTTP não-2xx, para que o status da Flash possa ser devolvido ao sistema.

### Node 4 - Respond to Webhook

Retorne o body recebido do HTTP Request.

Use o mesmo status HTTP retornado pela Flash.

O objetivo é que o gateway seja transparente para o código do Sistema de Ponto.

## Ordem segura de ativação

1. Homologue o IP público fixo com a Flash.
2. Crie o workflow no n8n.
3. Grave a nova chave Flash somente na credencial do HTTP Request.
4. Teste o workflow pelo editor do n8n.
5. Configure `FLASH_GATEWAY_URL` e `FLASH_GATEWAY_TOKEN` na Vercel.
6. Configure os mesmos dois valores nas Secrets do GitHub.
7. Faça uma importação manual de marcações no Sistema de Ponto.
8. Faça uma sincronização manual de estrutura.
9. Valide a sincronização automática.
10. Remova `FLASH_API_KEY` da Vercel e do GitHub.

## Rollback

Enquanto `FLASH_API_KEY` ainda existir no ambiente e as variáveis do gateway forem removidas, o código volta ao transporte direto.

Esse fallback é temporário. Ele não deve ser usado em produção depois que a Flash exigir o IP homologado.
