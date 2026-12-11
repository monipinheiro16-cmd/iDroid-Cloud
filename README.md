# iDroid Cloud

Ecossistema próprio para contas iDroid, ativação de dispositivos, armazenamento, backups, sincronização, notificações e distribuição de aplicativos. O projeto usa protocolos e infraestrutura próprios; não depende nem declara compatibilidade com serviços proprietários da Apple e não contorna Activation Lock.

## Funcionalidades

- **iDroid ID:** cadastro e login, senhas com bcrypt, JWT de curta duração, sessões revogáveis, rotação de refresh tokens, verificação de e-mail e recuperação de senha.
- **iDroid Activation / Devices:** ativação independente, associação à conta, estado do dispositivo e histórico de atividades.
- **iDroid Cloud:** pastas, upload/download autenticado, quota, lixeira e recuperação; arquivos persistidos em volume local.
- **iDroid Backup:** snapshots com histórico, manifesto e hashes SHA-256 por arquivo, download como `.tar.gz` e restauração validada.
- **iDroid Sync:** dados JSON por chave, revisão obrigatória ao atualizar, conflitos `409` e histórico de versões.
- **iDroid Push:** inscrições Web Push, permissão do navegador, VAPID e expurgo de inscrições expiradas.
- **iDroid Store:** catálogo, publicação, histórico de versões, download autenticado e verificação SHA-256 dos pacotes.
- **Painel responsivo:** conta, dispositivos, cloud/lixeira, backups, sync, notificações, loja e sessões da conta.
- **SDK:** cliente TypeScript em `packages/sdk`.

## Stack e requisitos

- Node.js **22.13+** e npm
- PostgreSQL 16
- Docker com Docker Compose para a opção local
- GitHub Codespaces para executar pelo navegador de um celular; não é necessário instalar Docker no Android

API: Express 5, Prisma 7 com adapter PostgreSQL, validação Zod, Helmet, CORS restrito e rate limiting. Web: React, TypeScript e Vite.

## Usar pelo Android com GitHub Codespaces

O repositório inclui `.devcontainer/` com PostgreSQL persistente no Codespace, instalação/migração automáticas e portas privadas:

1. Abra este repositório no navegador do celular e entre no GitHub.
2. No botão **Code**, selecione **Codespaces** → **Create codespace**. Escolha a branch de correção quando ela estiver disponível no GitHub.
3. Aguarde a configuração terminar. O Codespace gera um `.env` privado, instala as dependências, aplica as migrations e inicia API e painel.
4. Abra a aba **Ports** do Codespace e toque em **iDroid Cloud panel** (porta `5173`). A URL encaminhada abre o painel em HTTPS no navegador Android.
5. Para verificar a API, abra a URL encaminhada da porta `4000` seguida de `/health`. Deve retornar `{"status":"ok",...}`.

As portas `5173` e `4000` são configuradas como **Private**. O PostgreSQL fica somente na rede interna do Codespace e seus dados usam um volume persistente enquanto o Codespace existir. A criação do Codespace exige acesso à conta GitHub e disponibilidade/cota de Codespaces.

Para reiniciar os serviços no terminal do Codespace:

```bash
npm run codespaces
```

O painel usa a API por proxy Vite; não é necessário configurar manualmente uma URL de API no telefone.

## Executar localmente com Docker Compose

```bash
npm ci
npm run setup
docker compose up --build
```

`npm run setup` cria `.env` com senha PostgreSQL e `JWT_SECRET` aleatórios, sem sobrescrever um `.env` existente. O arquivo está ignorado pelo Git e é criado com permissão restrita. Não publique esse arquivo.

- Painel: `http://localhost:8080`
- API: `http://localhost:4000`
- Saúde: `http://localhost:4000/health`

As portas locais são vinculadas a `127.0.0.1`; o PostgreSQL não publica porta no host. Os volumes `postgres_data` e `storage_data` preservam banco e arquivos em reinícios/recriações dos contêineres. **Não use `docker compose down -v`** se quiser manter os dados.

## Desenvolvimento sem executar o stack completo

Com PostgreSQL disponível em `localhost:5432`, crie `.env` e gere/aplique o schema:

```bash
npm ci
npm run setup
npm run db:generate
npm run db:deploy
npm run codespaces
```

`npm run codespaces` inicia API e Vite juntos. Para desenvolvimento separado, use `npm run dev` e `npm run web:dev`.

## Variáveis de ambiente

O arquivo `.env.example` documenta as variáveis. Gere credenciais aleatórias com `npm run setup`; não reutilize valores de exemplo em produção.

| Variável | Uso |
|---|---|
| `JWT_SECRET` | Segredo aleatório de pelo menos 32 caracteres e alta diversidade; obrigatório para assinar tokens |
| `POSTGRES_PASSWORD` | Senha gerada do PostgreSQL no Docker Compose local |
| `DATABASE_URL` | Conexão PostgreSQL; no Codespaces é fornecida pelo serviço privado |
| `APP_URL` | URL pública/encaminhada do painel usada em links de e-mail |
| `PORT`, `STORAGE_DIR` | Porta da API e diretório persistente de arquivos |
| `CORS_ORIGIN` | Origens web autorizadas, separadas por vírgula |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | Provedor de verificação e recuperação de conta |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Envio Web Push |
| `PUSH_ALLOWED_HOSTS` | Domínios push HTTPS permitidos, para limitar SSRF |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL_DAYS` | Duração de acesso e sessão |

Sem SMTP, o cadastro continua disponível, mas a API informa que o e-mail não foi enviado; ela **não** escreve links ou tokens em logs. Configure SMTP para verificar endereços e recuperar senhas. Gere chaves VAPID para push:

```bash
npx web-push generate-vapid-keys
```

As chaves são segredos de implantação e devem ser configuradas apenas no ambiente do servidor/Codespace, nunca no bundle web ou no Git.

## Banco, API e SDK

Migrations Prisma: `apps/api/prisma/migrations/`; configuração: `prisma.config.ts`.

```bash
npm run db:generate
npm run db:migrate  # desenvolvimento: cria migration para mudança de schema
npm run db:deploy   # aplica migrations existentes
npm run db:seed     # não cria usuários ou registros de demonstração
```

Especificação OpenAPI: [`apps/api/openapi.yaml`](apps/api/openapi.yaml). Rotas privadas exigem `Authorization: Bearer <accessToken>`. O endpoint de refresh roda em `POST /api/auth/refresh` e retorna access e refresh tokens rotacionados. Downloads também usam o header Authorization; tokens de acesso não são aceitos em query strings.

SDK:

```ts
import { IDroidCloudClient } from "@idroid-cloud/sdk";

const client = new IDroidCloudClient({ baseUrl: "https://api.example.com" });
const session = await client.login({ email: "voce@example.com", password: "uma-senha-forte" });
client.setAccessToken(session.accessToken);
const devices = await client.devices();
```

## Testes, lint e build

Os testes de integração precisam de um PostgreSQL acessível em `DATABASE_URL` e de migrations aplicadas:

```bash
npm run db:deploy
npm test
npm run lint
npm run build
npm audit
```

O workflow `.github/workflows/ci.yml` inicia PostgreSQL efêmero, aplica migrations e executa testes, lint e build.

## Limitações e preparação para produção

- O armazenamento é filesystem persistente (volume local/Codespaces), não um serviço de objetos gerenciado. Backups no mesmo volume não substituem cópia externa de desastre.
- Uploads têm limite atual de 100 MiB por arquivo.
- SMTP e VAPID precisam de credenciais próprias para entrega real. Não há provedor de e-mail/push embutido.
- Pacotes Store são verificados por SHA-256; ainda não há análise antimalware nem validação de assinatura do APK.
- O Codespace é para desenvolvimento/teste privado, não hospedagem 24/7. Seu volume dura enquanto o Codespace estiver disponível.
- Antes de produção, configure TLS em proxy confiável, domínio e `APP_URL`/CORS corretos, secrets em secret manager, SMTP/VAPID, armazenamento externo redundante, retenção/monitoramento e processo de restauração testado. Não exponha API/PostgreSQL em HTTP público.
- Este produto não oferece Activation Lock da Apple nem integração com contas/servidores Apple.
