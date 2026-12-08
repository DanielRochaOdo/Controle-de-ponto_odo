# Sincronização Flash sem aguardar a Vercel

O botão por empresa chama a função existente /api/sync-flash-structure com target=all. A função valida a sessão de administrador, adquire o bloqueio global, registra uma solicitação no histórico e despacha o workflow existente do GitHub Actions na main. Responde HTTP 202, não espera a Flash. O runner valida o ID, a empresa, o administrador e a reserva antes de executar. Os três recursos mantêm seus históricos; os horários são gravados por lotes de até cinco funcionários. A página consulta o estado do servidor e o histórico. A rotina automática mantém a configuração existente. Não são necessárias migrations ou alterações no n8n.

## Configuração antes do merge

Crie um token fine-grained em https://github.com/settings/personal-access-tokens/new com acesso somente a DanielRochaOdo/Controle-de-ponto_odo e permissão de repositório Actions: Read and write (Metadata: Read é automática). Use uma validade apropriada e nunca publique o token. Cadastre somente na Vercel Production, variável sensível FLASH_GITHUB_DISPATCH_TOKEN. Não inclua prefixo VITE_, não copie o token para logs, código ou GitHub Secrets. O workflow usa as Secrets do gateway e Supabase existentes. A referência é fixada em main. Sem token o endpoint retorna erro de configuração antes de adquirir o bloqueio.

A solicitação aguardando runner expira em 10 minutos; execução no runner tem limite de 180 min e o bloqueio expira em 4 horas, com compare-and-set para impedir concorrência. O status manual não altera a última sincronização automática. Se uma falha ocorrer durante horários, os lotes já gravados são preservados; uma nova sincronização completa ainda refaz as consultas históricas.

## Validar consulta coletiva

A documentação pública não confirmou a completude de timetables/allocations sem filtro de funcionário. Execute scripts/probe-flash-schedule-bulk.mjs com COMPANY_ID e AAAA-MM, usando FLASH_GATEWAY_KEY e FLASH_GATEWAY_URL no ambiente local. O script compara todas as alocações individuais de um mês com a consulta coletiva e imprime somente contagens e tempos. Valide mais de uma empresa/mês antes de habilitar a estratégia coletiva; um HTTP 200 sozinho não é prova de completude. Até essa validação, a rotina mantém as consultas por funcionário e mês e a concorrência de cinco.
