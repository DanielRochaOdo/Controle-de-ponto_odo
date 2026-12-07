# Gateway Flash cifrado (n8n 1.122.5)

## Protocolo e pré-requisitos

A PR é para validação, não para ativação imediata. HTTPS continua preferencial. Em HTTP, somente o envelope JWE A256GCM trafega; a chave de 32 bytes permanece nos servidores. HKDF separa as chaves de requisição e resposta. O status da Flash e o corpo retornam dentro do envelope autenticado. Não existe fallback para chamadas diretas ou Bearer.

No n8n 1.122.5 o node Code precisa ter acesso autorizado ao módulo `crypto` do Node.js e à variável de ambiente `FLASH_GATEWAY_KEY`. Não desabilitar isolamento ou proteções globais para contornar bloqueios. Caso indisponível, o administrador deve aprovar um meio seguro de injetar a chave ou atualizar o n8n para uma versão corrigida com suporte nativo. Não inserir chaves em código, parâmetros de nodes, JSON exportado ou logs.

1. Gerar localmente `openssl rand -hex 32`. Configurar a mesma chave, sem divulgá-la, no n8n, na Vercel e nas Secrets do GitHub como `FLASH_GATEWAY_KEY`.
2. Importar `docs/n8n/flash-api-gateway-secure.json` desativado, selecionar exclusivamente a credencial Flash existente no node HTTP Request e validar em rede controlada.
3. Usar o novo path `flash-api-gateway-secure` em `FLASH_GATEWAY_URL` (na Vercel e no GitHub). Não passar `Authorization` ou `x-flash-auth` para o gateway.
4. Verificar autenticação, adulteração, expiração, vínculo de resposta e sincronizações antes do merge. Desativar o webhook antigo em texto aberto; remover `FLASH_GATEWAY_TOKEN` e qualquer `FLASH_API_KEY` remanescente na Vercel e no GitHub. Preservar a chave Flash apenas na credencial do n8n.

O JSON externo é `{ "jwe": "<compact JWE>" }`. As requisições possuem validade de 60 segundos, identificador aleatório e IV de 96 bits. A resposta autenticada é vinculada ao identificador e contém `statusCode`, `payload` e opcionalmente `retryAfter`. Os endpoints são somente leitura. A janela de validade limita replays antigos, mas não impede todos os replays dentro da janela; não é substituto completo de TLS, controle de acesso de rede, proteção de disponibilidade ou atualizações de segurança. Não expor a interface administrativa do n8n. Não armazenar execuções com dados pessoais ou chaves. A API Flash continua sendo acessada por HTTPS pelo n8n.

Nenhuma migration ou function serverless nova.
