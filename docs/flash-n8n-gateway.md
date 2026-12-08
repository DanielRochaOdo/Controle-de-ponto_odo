# Gateway Flash cifrado — n8n 2.50.8

## Preparação

A PR permanece draft até a validação na instância real. Não alterar Docker, liberar módulos Code ou usar variáveis de ambiente do n8n. O node Crypto v2 nativo guarda os segredos como credenciais. O HTTP Request utiliza a credencial Flash API - Produção já existente. O novo endpoint utiliza somente operações de leitura.

Gere localmente a chave mestre e as três credenciais derivadas utilizando Node.js:

```js
const {randomBytes,hkdfSync} = require('node:crypto');
const master = randomBytes(32);
const derive = label => Buffer.from(hkdfSync('sha256',master,Buffer.from('flash-gateway-native-v2'),Buffer.from(label),32)).toString('hex');
console.log('FLASH_GATEWAY_KEY='+master.toString('hex'));
console.log('ENTRADA_PASSPHRASE='+derive('request'));
console.log('ENTRADA_HMAC='+derive('auth'));
console.log('SAIDA_PASSPHRASE='+derive('response'));
```

Nunca enviar os valores pelo chat, logs ou Git. Configurar as credenciais pelo console local da VM ou por um canal administrativo protegido, não pelo painel HTTP público.

1. Importar `docs/n8n/flash-api-gateway-secure.json`, sem publicar. Criar credencial Crypto `Flash Gateway - Entrada`: Encryption Passphrase = ENTRADA_PASSPHRASE, Hmac Secret = ENTRADA_HMAC. Selecionar nos nodes HMAC da requisição e Descriptografar requisição.
2. Criar credencial Crypto `Flash Gateway - Saída`: Encryption Passphrase = SAIDA_PASSPHRASE. Selecionar no node Criptografar resposta.
3. Selecionar a credencial Flash API - Produção no HTTP Request. Manter desativado o salvamento de execuções do gateway. Não permitir redirecionamentos da Flash.
4. Usar `docs/n8n/flash-gateway-preflight.json` para validar o Crypto nativo sem chamar a Flash. Selecionar a mesma credencial Crypto nos dois nodes de teste.
5. Validar o novo webhook em rede controlada com `node scripts/test-flash-gateway.mjs` (variáveis FLASH_GATEWAY_KEY e FLASH_GATEWAY_URL apenas no ambiente local). O teste rejeita MAC inválido e autentica uma consulta deliberadamente proibida, sem acessar a Flash. Avaliar latência/CPU/memória e validar as sincronizações antes da publicação do sistema.
6. Configurar FLASH_GATEWAY_KEY (chave mestre) e FLASH_GATEWAY_URL (path /webhook/flash-api-gateway-secure) nas Secrets do GitHub e na Vercel. Não cadastrar chave Flash nem Bearer. Despublicar o gateway antigo em texto aberto e remover FLASH_GATEWAY_TOKEN e eventual FLASH_API_KEY remanescente. Não fazer merge até concluir as validações.

## Protocolo

A requisição JSON contém version=2, issuedAt (epoch em milissegundos), ciphertext (base64 nativo do Crypto v2) e mac (HMAC-SHA256 hexadecimal). O MAC cobre prefixo flash-gateway-v2, quebra de linha, timestamp, quebra de linha e ciphertext. Antes do scrypt, o gateway valida limites, timestamp e HMAC. O payload cifrado contém versão, UUID da requisição, prazo de 60s, target, path e query.

O Crypto v2 da versão 2.50.8 utiliza scrypt N=65536, r=8, p=1, maxmem=128 MiB e o layout binário version=1 + salt 16 + IV 12 + tag 16 + ciphertext, codificado em base64. As passphrases direcionais e a chave HMAC são derivadas por HKDF-SHA256 de uma chave mestre aleatória. O status upstream e o conteúdo da resposta ficam cifrados e vinculados ao UUID. Respostas sem autenticação são rejeitadas; não há fallback.

Fonte do formato: https://github.com/n8n-io/n8n/blob/n8n@2.50.8/packages/nodes-base/nodes/Crypto/v2/CryptoV2.node.ts

## Limitações e segurança

HTTPS permanece preferencial. A cifra protege conteúdo e integridade, não metadados HTTP, disponibilidade nem o painel administrativo público. A janela de validade limita replay antigo, mas não impede repetição dentro da janela. O gateway é somente leitura. Rate limit de rede, proteção do editor e atualização de segurança continuam necessários. O scrypt consome cerca de 64 MiB por derivação e deve ser medido sob concorrência real. Não salvar dados pessoais nos logs ou execuções; não ativar transporte em texto aberto. Nenhuma migration ou function serverless nova.
